// release 客户端 —— 用本地 HTTP 服务器测,不碰网络。
//
// 为什么这么测:取数是这套东西最容易出错的一段(重试、缓存、解包、认版本),
// 而真去连 github.com 测,一次就慢几十秒,失败还分不清是网络还是代码。
// 本地服务器能精确控制:第几次请求返什么、返 404 还是 500、跳到哪一版。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const run = promisify(execFile);

const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures');

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'iconbase-test-'));
process.env.XDG_CACHE_HOME = TMP;
process.env.ICONBASE_RELEASE = '';

const { Release, untar, keyOfUrl, fnv1a, splitId, MAX_DOWNLOAD, MAX_UNPACK } = await import('../src/release.ts');
const { isSafeRelPath, isSafeKey, safeJoin, escapeTerminal } = await import('../src/safe.ts');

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

/**
 * 手工造一个 tar —— 名字要**原样**写进去(`..`、绝对路径),系统的 tar 不肯干。
 *
 * 三种名字来源都要能造出来,因为三条路都得挡住:
 *   ustar     —— 头里的 name(名字短的时候走这条)
 *   pax       —— 扩展头里的 path=(macOS 的 tar 默认走这条)
 *   gnu long  —— 单独的 'L' 条目(名字太长时走这条)
 */
function tarHeader({ name = '', type = '0', size = 0, prefix = '' }) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('000644 \0', 100, 8, 'ascii'); // mode
  h.write('000000 \0', 108, 8, 'ascii'); // uid
  h.write('000000 \0', 116, 8, 'ascii'); // gid
  h.write(size.toString(8).padStart(11, '0') + ' ', 124, 12, 'ascii');
  h.write('00000000000 ', 136, 12, 'ascii'); // mtime
  h.write('        ', 148, 8, 'ascii'); // chksum 先填空格
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  // 校验和
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}

const pad512 = (n) => Math.ceil(n / 512) * 512;

/** 造一个 tar.gz(不解压 —— 名字原样写进去) */
function makeRawTarGz(entries) {
  const parts = [];
  for (const e of entries) {
    const body = Buffer.from(e.body ?? '', 'utf8');
    if (e.type === 'L') {
      // GNU 长名:名字在数据区里(结尾一个 NUL),下一条才是真正的条目
      const withNul = Buffer.concat([body, Buffer.alloc(1)]);
      parts.push(tarHeader({ name: '././@LongLink', type: 'L', size: withNul.length }));
      parts.push(withNul);
      parts.push(Buffer.alloc(pad512(withNul.length) - withNul.length));
    } else if (e.type === 'x') {
      // pax 扩展头:`<长度> path=<值>\n`
      const payload = Buffer.from(e.pax, 'utf8');
      const len = payload.length + String(payload.length + 1).length;
      const rec = Buffer.from(`${len} ${e.pax}\n`, 'utf8');
      parts.push(tarHeader({ name: 'PaxHeader', type: 'x', size: rec.length }));
      parts.push(rec);
      parts.push(Buffer.alloc(pad512(rec.length) - rec.length));
    } else {
      parts.push(tarHeader({ name: e.name, type: '0', size: body.length, prefix: e.prefix ?? '' }));
      parts.push(body);
      parts.push(Buffer.alloc(pad512(body.length) - body.length));
    }
  }
  parts.push(Buffer.alloc(1024)); // 结尾的两个空块
  const raw = Buffer.concat(parts);
  return zlib.gzipSync(raw);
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

test('分类包:同时取同一分类的几枚 —— 只下载解包一次', async () => {
  // ⚠️ 没有 in-flight 去重的话,并发取 N 枚同一分类的图标 ⇒
  // 同一个 tarball 下载并解包 N 次(串行时是 1 次 —— 落盘的记号生效了)。
  // ⇒ 在 Release 层按分类缓存**进行中的 Promise**。
  const tgz = await makeTarGz({
    'infra/server.svg': '<svg id="server"/>',
    'infra/api.svg': '<svg id="api"/>',
  });
  const tgzBuf = await fs.readFile(tgz);
  const s = await serve({ '/cat-infra.tar.gz': () => [200, tgzBuf] });
  try {
    const r = new Release(s.base);
    // 同时取同一分类的五个图标
    await Promise.all([
      r.icon('infra:server'),
      r.icon('infra:api'),
      r.icon('infra:server'),
      r.icon('infra:api'),
      r.icon('infra:server'),
    ]);
    assert.equal(s.hits.get('GET /cat-infra.tar.gz'), 1, '同一个包只该下一次');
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

// ---------------------------------------------------------------- 路径穿越
//
// release 里的东西是**别人给的**:tar 里的文件名、302 的 Location 头。
// 名字里带 `..` 一拼就写到缓存目录外面去 —— 任意路径写任意内容。
// 而且**写盘发生在图标查找之前**:命令最后报错退出,文件已经落下去了。

test('untar:名字带 `..` 的不收 —— 不能写到缓存外面去', () => {
  const tgz = makeRawTarGz([
    { name: '../../../../../../tmp/iconbase-PWNED.svg', body: 'PWNED' },
    { name: 'infra/server.svg', body: '<svg id="server"/>' },
  ]);
  const files = untar(tgz);
  assert.deepEqual([...files.keys()], ['infra/server.svg']);
  assert.ok(!files.has('../../../../../../tmp/iconbase-PWNED.svg'));
});

test('untar:绝对路径的名字不收', () => {
  const tgz = makeRawTarGz([
    { name: '/tmp/iconbase-PWNED.svg', body: 'PWNED' },
    { name: 'infra/server.svg', body: '<svg id="server"/>' },
  ]);
  const files = untar(tgz);
  assert.deepEqual([...files.keys()], ['infra/server.svg']);
});

test('untar:pax 的 path= 里的 `..` 也不收', () => {
  const tgz = makeRawTarGz([
    { type: 'x', pax: 'path=../../../../../../tmp/iconbase-PWNED.svg' },
    { name: 'ignored', body: 'PWNED' },
    { name: 'infra/server.svg', body: '<svg id="server"/>' },
  ]);
  const files = untar(tgz);
  assert.deepEqual([...files.keys()], ['infra/server.svg']);
});

test('untar:GNU 长名里的 `..` 也不收', () => {
  const tgz = makeRawTarGz([
    { type: 'L', body: '../../../../../../tmp/iconbase-PWNED.svg' },
    { name: 'ignored', body: 'PWNED' },
    { name: 'infra/server.svg', body: '<svg id="server"/>' },
  ]);
  const files = untar(tgz);
  assert.deepEqual([...files.keys()], ['infra/server.svg']);
});

test('untar:ustar 的 prefix 段里带 `..` 也不收', () => {
  const tgz = makeRawTarGz([
    { name: 'PWNED.svg', prefix: '../../../../../../tmp', body: 'PWNED' },
    { name: 'infra/server.svg', body: '<svg id="server"/>' },
  ]);
  const files = untar(tgz);
  assert.deepEqual([...files.keys()], ['infra/server.svg']);
});

test('分类包解开:名字带 `..` 的不落盘 —— 缓存目录外面不能多出文件', async () => {
  // 目标:缓存目录外面那个哨兵文件**不能**被写出来
  const outside = path.join(TMP, 'iconbase-PWNED.svg');
  const tgz = makeRawTarGz([
    { name: `../${path.basename(outside)}`, body: 'PWNED' },
    { name: 'infra/server.svg', body: '<svg id="server"/>' },
  ]);
  const s = await serve({ '/cat-infra.tar.gz': () => [200, tgz] });
  try {
    const r = new Release(s.base);
    const files = await r.categoryFiles('infra');
    // 好名字照收,坏名字不收
    assert.ok(files.has('infra/server.svg'));
    assert.ok(!files.has(`../${path.basename(outside)}`));
    // 关键:缓存目录外面那个文件不能存在
    assert.equal(fsSync.existsSync(outside), false, `哨兵文件被写出来了:${outside}`);
    // 缓存目录里也不能有
    const catDir = path.join(TMP, 'iconbase', 'h-' + fnv1a(s.base), 'cat');
    assert.equal(fsSync.existsSync(path.join(path.dirname(catDir), 'iconbase-PWNED.svg')), false);
  } finally {
    await s.close();
  }
});

test('缓存目录名(key)是服务器给的 —— Location 里带 `../` 的话不能高出一层', async () => {
  const s = await serve({
    '/index.json': () => [302, '', { location: '/download/../../evil/index.json' }],
  });
  try {
    const r = new Release(`${s.base}/latest`);
    const key = await r.resolve();
    // 认不出的 tag 就退回散列 —— 不能是 `..`
    assert.ok(!key.includes('/'), `key 不该带斜杠:${key}`);
    assert.notEqual(key, '..');
    assert.ok(key.startsWith('h-'), `应该退回散列,认出来的是:${key}`);
  } finally {
    await s.close();
  }
});

test('isSafeRelPath:常规的名字过,穿越的不过', () => {
  assert.equal(isSafeRelPath('infra/server.svg'), true);
  assert.equal(isSafeRelPath('a/b/c.svg'), true);
  assert.equal(isSafeRelPath('..'), false);
  assert.equal(isSafeRelPath('../etc/passwd'), false);
  assert.equal(isSafeRelPath('a/../../b'), false);
  assert.equal(isSafeRelPath('/etc/passwd'), false);
  assert.equal(isSafeRelPath('C:\\windows'), false);
  assert.equal(isSafeRelPath(''), false);
});

test('isSafeKey:必须是单段的名字', () => {
  assert.equal(isSafeKey('v1'), true);
  assert.equal(isSafeKey('h-811c9dc5'), true);
  assert.equal(isSafeKey('..'), false);
  assert.equal(isSafeKey('a/b'), false);
  assert.equal(isSafeKey('a\\b'), false);
  assert.equal(isSafeKey(''), false);
});

// ---------------------------------------------------------------- 跨语言对拍
//
// isSafeKey 的规矩**只有一份**,JS 与 Rust 必须给同样的结论。
//
// ⚠️ 以前两边各写一套口径 ⇒ 同一批字符结论不同:
//   - U+0085 / U+009B / U+009F:JS 的 `\s` 不认 ⇒ JS 放行;
//     Rust 的 `char::is_control()` 认(C1 控制符)⇒ Rust 拒。
//   - U+FEFF:JS 的 `\s` 认它(BOM)⇒ JS 拒;
//     Rust 那边不认 ⇒ Rust 放行。
// ⇒ 同一批输入,两边的 CLI 会对「这个 key 能不能用」给出相反的答案。
//
// ⇒ 现在两边都用 **Unicode 口径**(Rust 那边本来就是):
//   `char::is_control()` = Unicode `Cc` 类;`char::is_whitespace()` = `White_Space` 属性。
//
// ⚠️ **用例只有一份** —— test/fixtures/safe-key-cases.json。
// Rust 那边(crates/iconbase/tests/safe_key_parity.rs)读**同一个文件**
// ⇒ 两边不可能走偏(各写一份就会走偏,那正是要修的毛病)。
test('isSafeKey:与 Rust 对同一批字符给同样的结论', async () => {
  const doc = JSON.parse(
    await fs.readFile(path.join(FIXTURES, 'safe-key-cases.json'), 'utf8'),
  );
  assert.ok(doc.cases.length > 0, '用例文件是空的 —— 那这条测试等于没跑');
  for (const c of doc.cases) {
    assert.equal(
      isSafeKey(c.s),
      c.ok,
      `isSafeKey(${JSON.stringify(c.s)}) = ${isSafeKey(c.s)},期望 ${c.ok} —— ${c.why}`,
    );
  }
});

test('isSafeKey:C1 控制符要拒 —— JS 与 Rust 一个口径', () => {
  // 这一组以前两边结论不同(JS 放行、Rust 拒)⇒ 现在两边都拒
  for (const cp of [0x85, 0x9b, 0x9f]) {
    assert.equal(isSafeKey(`a${String.fromCodePoint(cp)}b`), false, `U+${cp.toString(16)} 要拒`);
  }
});

test('isSafeKey:U+FEFF 按 Unicode 口径放行 —— JS 与 Rust 一个口径', () => {
  // U+FEFF 既不是 Cc 也不是 White_Space ⇒ Rust 放行
  // (JS 的 `\s` 以前把它拒了 ⇒ 两边结论不同)
  assert.equal(isSafeKey('a﻿b'), true);
});

test('escapeTerminal:控制字符要转义 —— ESC 序列不能原样进终端', () => {
  // ESC 是所有序列的引子
  assert.equal(escapeTerminal('a\x1bb'), 'a\\x1bb');
  assert.equal(escapeTerminal('\x1b]0;标题\x07'), '\\x1b]0;标题\\x07');
  // 其余控制字符也转义
  assert.equal(escapeTerminal('\x00\x01\x7f'), '\\x00\\x01\\x7f');
  // 换行与制表不动(那是要保留的排版)
  assert.equal(escapeTerminal('a\nb\tc'), 'a\nb\tc');
  // 正常文本一点不动
  assert.equal(escapeTerminal('服务器'), '服务器');
  assert.equal(escapeTerminal(''), '');
});

test('safeJoin:拼完必须还在目录之内', () => {
  const dir = path.join(TMP, 'cat');
  assert.equal(safeJoin(dir, 'infra/server.svg'), path.join(dir, 'infra/server.svg'));
  assert.equal(safeJoin(dir, '../evil.svg'), null);
  assert.equal(safeJoin(dir, '/etc/passwd'), null);
});

// ---------------------------------------------------------------- 大小上限
//
// release 里的东西是**别人给的**。压缩比 1000:1 很平常
// (50 MB 的内容能压成 50 KB)—— 没有上限的话,一个小 tarball 就能把进程撑爆。

test('下载:超过上限的不收 —— 不能被一个胖响应撑爆', async () => {
  // 造一个 Content-Length 说自己很大的响应(实际只发一小段)
  const s = await serve({
    '/index.json': () => [200, 'x', { 'content-length': String(MAX_DOWNLOAD + 1) }],
  });
  try {
    const r = new Release(s.base);
    await assert.rejects(() => r.asset('index.json'), /太大了/);
  } finally {
    await s.close();
  }
});

test('解压:解开的内容超过上限就报错 —— 解压炸弹挡不住就等于没有', () => {
  // 造一个「压得很小、解得很大」的 gzip:1 MB 的 0 压成几 KB
  const bomb = zlib.gzipSync(Buffer.alloc(1024 * 1024, 0x41));
  assert.ok(bomb.length < 100 * 1024, `压完 ${bomb.length} 字节 —— 压缩比够高`);
  // 上限是 256 MB ⇒ 1 MB 不会触发。真的造一个 257 MB 的来测太费内存,
  // 所以验的是**同一段代码路径**:条目总量超上限就报错(下一条)。
  // 这里先确认压缩比确实够高 —— 说明「小文件解开成大东西」是现实。
  assert.equal(zlib.gunzipSync(bomb).length, 1024 * 1024);
});

test('解压:解开的内容有上限 —— 超了就报错', () => {
  // 包里的条目加起来超上限 ⇒ 报错(不用真造 257 MB 的数据:
  // 头里写的大小就是数着的)
  const parts = [];
  const h = tarHeader({ name: 'infra/huge.svg', type: '0', size: MAX_UNPACK + 1024 });
  parts.push(h);
  parts.push(Buffer.alloc(512));
  parts.push(Buffer.alloc(1024));
  const raw = Buffer.concat(parts);
  assert.throws(() => untar(zlib.gzipSync(raw)), /太大了/);
});
