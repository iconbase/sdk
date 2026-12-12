// release 客户端 —— 用本地 HTTP 服务器测,不碰网络。
//
// 为什么这么测:取数是这套东西最容易出错的一段(重试、缓存、解包、认版本),
// 而真去连 github.com 测,一次就慢几十秒,失败还分不清是网络还是代码。
// 本地服务器能精确控制:第几次请求返什么、返 404 还是 500、跳到哪一版。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'iconbase-test-'));
process.env.XDG_CACHE_HOME = TMP;
process.env.ICONBASE_RELEASE = '';

const { Release, untar, keyOfUrl, fnv1a, splitId } = await import('../src/release.ts');

/** 起一个服务器:routes 是 { 路径: (次数) => [状态, 字节, 头?] } */
async function serve(routes) {
  const hits = new Map();
  const server = http.createServer((req, res) => {
    const k = `${req.method} ${req.url}`;
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    const fn = routes[req.url];
    if (!fn) {
      res.writeHead(404).end('no such asset');
      return;
    }
    const [status, body, headers] = fn(n);
    res.writeHead(status, headers || {}).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, hits, close: () => new Promise((r) => server.close(r)) };
}

/** 用系统的 tar 造一个真的 tar.gz —— 解包的对错要拿真 tar 当标准 */
async function makeTarGz(entries) {
  const stage = path.join(TMP, 'stage-' + Math.random().toString(36).slice(2));
  await fs.mkdir(stage, { recursive: true });
  for (const [name, body] of Object.entries(entries)) {
    const to = path.join(stage, name);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.writeFile(to, body);
  }
  const tgz = path.join(TMP, 'fixture-' + Math.random().toString(36).slice(2) + '.tar.gz');
  // COPYFILE_DISABLE=1:不然 macOS 的 tar 会塞一堆 ._ 伴生文件进来
  await run('tar', ['czf', tgz, '-C', stage, ...Object.keys(entries)], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  return tgz;
}

test('untar 解的是真 tar 造出来的包', async () => {
  const tgz = await makeTarGz({
    'infra/server.svg': '<svg id="server"/>',
    'infra/api.svg': '<svg id="api"/>',
    'db/redis.svg': '<svg id="redis"/>',
  });
  const files = untar(await fs.readFile(tgz));
  assert.deepEqual([...files.keys()].sort(), ['db/redis.svg', 'infra/api.svg', 'infra/server.svg']);
  assert.equal(files.get('infra/server.svg').toString(), '<svg id="server"/>');
});

test('untar:名字超过 100 字符的,不能被截断', async () => {
  const long = 'infra/' + 'x'.repeat(140) + '.svg';
  const tgz = await makeTarGz({ [long]: '<svg/>' });
  const files = untar(await fs.readFile(tgz));
  assert.deepEqual([...files.keys()], [long]);
});

test('untar:macOS 那些伴生文件不是图标,别混进来', async () => {
  const tgz = await makeTarGz({
    'infra/server.svg': '<svg id="server"/>',
    'infra/._server.svg': 'junk',
    '__MACOSX/infra/._x': 'junk',
  });
  const files = untar(await fs.readFile(tgz));
  assert.deepEqual([...files.keys()], ['infra/server.svg']);
});

test('认版本:地址里有 download/<tag> 就是那一版', () => {
  assert.equal(keyOfUrl('https://github.com/iconbase/iconbase/releases/download/ce44e78d3d43/index.json'), 'ce44e78d3d43');
  assert.equal(keyOfUrl('https://github.com/iconbase/iconbase/releases/tag/v0.1.0'), 'v0.1.0');
  assert.equal(keyOfUrl('https://example.com/assets/index.json'), null);
});

test('splitId:版本化的 id 也拆得对', () => {
  assert.deepEqual(splitId('infra:server'), { cat: 'infra', concept: 'server' });
  assert.deepEqual(splitId('infra/v0:server'), { cat: 'infra', concept: 'server' });
  assert.deepEqual(splitId('infra'), { cat: 'infra', concept: '' });
});

test('取资产:服务器返 500 两次再返 200,退避重试能拿到', async () => {
  const s = await serve({
    '/index.json': (n) => (n < 3 ? [500, 'boom'] : [200, '{"cats":[]}']),
  });
  try {
    const r = new Release(s.base);
    const buf = await r.asset('index.json');
    assert.equal(buf.toString(), '{"cats":[]}');
    assert.equal(s.hits.get('GET /index.json'), 3);
  } finally {
    await s.close();
  }
});

test('取资产:404 不重试 —— 直接失败,不白等', async () => {
  const s = await serve({});
  try {
    const r = new Release(s.base);
    await assert.rejects(() => r.asset('nope.json'), /HTTP 404/);
    assert.equal(s.hits.get('GET /nope.json'), 1);
  } finally {
    await s.close();
  }
});

test('取资产:下过一次就不再出网', async () => {
  const s = await serve({ '/index.json': () => [200, '{"cats":[]}'] });
  try {
    const r = new Release(s.base);
    await r.asset('index.json');
    await r.asset('index.json');
    await r.asset('index.json');
    // 认版本探了一次(HEAD),取了一次(GET)—— 之后就不出网了
    assert.equal(s.hits.get('GET /index.json'), 1);
    assert.equal(s.hits.get('HEAD /index.json'), 1);
  } finally {
    await s.close();
  }
});

test('缓存跟着 release 走:库发了新版,要能取到新的那份', async () => {
  let tag = 'v1';
  const body = () => Buffer.from(JSON.stringify({ tag }));
  const s = await serve({
    // 「latest」跳到当前那一版 —— 跟 github 的做法一样
    '/latest/index.json': () => [302, '', { location: `/download/${tag}/index.json` }],
    '/download/v1/index.json': () => [200, body()],
    '/download/v2/index.json': () => [200, body()],
  });
  try {
    const r = new Release(`${s.base}/latest`);
    const r2 = new Release(`${s.base}/latest`);
    assert.equal((await r.asset('index.json')).toString(), '{"tag":"v1"}');
    // 库发了新版
    tag = 'v2';
    // 认版本的记号过期了(TTL 归零 = 每次都认)
    process.env.ICONBASE_CACHE_TTL = '0';
    const r3 = new Release(`${s.base}/latest`);
    assert.equal((await r3.asset('index.json')).toString(), '{"tag":"v2"}');
    delete process.env.ICONBASE_CACHE_TTL;
    void r2;
  } finally {
    await s.close();
  }
});

test('两个基址不共用缓存 —— 换一个 release 就是换一份数据', async () => {
  const a = await serve({ '/index.json': () => [200, '{"which":"a"}'] });
  const b = await serve({ '/index.json': () => [200, '{"which":"b"}'] });
  try {
    assert.equal((await new Release(a.base).asset('index.json')).toString(), '{"which":"a"}');
    assert.equal((await new Release(b.base).asset('index.json')).toString(), '{"which":"b"}');
  } finally {
    await a.close();
    await b.close();
  }
});

test('分类包解开:键是 <分类>/<概念>.svg,第二次走缓存', async () => {
  const tgz = await makeTarGz({
    'infra/server.svg': '<svg id="server"/>',
    'infra/api.svg': '<svg id="api"/>',
  });
  const tgzBuf = await fs.readFile(tgz);
  const s = await serve({ '/cat-infra.tar.gz': () => [200, tgzBuf] });
  try {
    const r = new Release(s.base);
    const files = await r.categoryFiles('infra');
    assert.deepEqual([...files.keys()].sort(), ['infra/api.svg', 'infra/server.svg']);
    await r.categoryFiles('infra');
    assert.equal(s.hits.get('GET /cat-infra.tar.gz'), 1);
  } finally {
    await s.close();
  }
});

test('取图标:版本化的 id 也能取到', async () => {
  const tgz = await makeTarGz({ 'infra/server.svg': '<svg id="server"/>' });
  const tgzBuf = await fs.readFile(tgz);
  const s = await serve({ '/cat-infra.tar.gz': () => [200, tgzBuf] });
  try {
    const r = new Release(s.base);
    assert.equal(await r.icon('infra:server'), '<svg id="server"/>');
    assert.equal(await r.icon('infra/v0:server'), '<svg id="server"/>');
    await assert.rejects(() => r.icon('infra:nope'), /release 里没有这枚图标/);
  } finally {
    await s.close();
  }
});

test('取图标:id 里没有冒号 —— 报错,不是崩', async () => {
  const tgz = await makeTarGz({ 'infra/server.svg': '<svg id="server"/>' });
  const tgzBuf = await fs.readFile(tgz);
  const s = await serve({ '/cat-infra.tar.gz': () => [200, tgzBuf] });
  try {
    const r = new Release(s.base);
    await assert.rejects(
      () => r.icon('infra'),
      (e) => {
        assert.ok(e instanceof Error, '应该是 Error,不是 TypeError');
        assert.match(e.message, /release 里没有这枚图标/);
        return true;
      },
    );
  } finally {
    await s.close();
  }
});

// 库的报错文案跟系统 locale 走 —— 这些断言看的是中文,先把语言钉住
process.env.ICONBASE_LANG = 'zh';

test('服务器整个不在:报的是取不到,不是别的东西', async () => {
  const s = await serve({});
  await s.close();
  const r = new Release(s.base);
  await assert.rejects(() => r.asset('index.json'), /取不到/);
});
