// README 里的例子 —— **逐段跑一遍**。
//
// 为什么要有:文档里的例子过一阵子就会跟代码对不上(导出改名了、参数变了、
// 行为变了)⇒ 而文档是**门面**,门面跟实物对不上是最难被发现的那种坏。
//
// ⇒ 把 README 里的每一段例子都做成断言。改了行为而没改文档 ⇒ 这里红。
// ⇒ 改了文档却跑不通 ⇒ 这里也红。
//
// ⚠️ 这里用的是**产物**(dist/engine.mjs)—— 与 README 里写的 import 路径一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';

const engine = await import('../dist/engine.mjs');
const {
  renderExpr, parseIconSvg, baseIconsOf, sanitizeSvgBody, sanitizeDataUri,
  IconSource, httpTransport, utf8Bytes,
} = engine;

// ---------------------------------------------------------------- 引擎入口那一节

test('README:引擎入口导出的那几样都在', () => {
  // README 里那一段 import —— 一个都不能少
  for (const n of [
    'renderExpr', 'parseIconSvg', 'baseIconsOf', 'sanitizeSvgBody',
    'IconSource', 'httpTransport',
  ]) {
    assert.ok(engine[n], `引擎入口少了 ${n} —— README 里的 import 会报错`);
  }
});

test('README:引擎入口不带 release —— 浏览器跑不了主入口那套', () => {
  // README 那张表说清了:主入口带 release(读文件、下包、解包),引擎入口不带
  assert.equal(engine.Release, undefined, '引擎入口不该有 release');
});

// ---------------------------------------------------------------- baseIconsOf 那一节

test('README:baseIconsOf 的例子给的就是文档里写的那个结果', () => {
  assert.deepEqual(baseIconsOf('infra:server--aws:ec2'), ['infra:server', 'aws:ec2']);
  // README 里写的是「三枚底图」—— 具体是哪三枚取决于叶子 id
  assert.equal(baseIconsOf('tri:(a:b)(c:d)(e:f)').length, 3);
  // 风格后缀不算一次取图
  assert.deepEqual(baseIconsOf('infra:server#(macaron)'), ['infra:server']);
});

// ---------------------------------------------------------------- 消毒那一节

test('README:消毒的例子给的就是文档里写的那个结果', () => {
  const evil = '<svg viewBox="0 0 24 24"><script>alert(1)</script><rect .../></svg>';
  assert.equal(
    sanitizeSvgBody(evil),
    '<svg viewBox="0 0 24 24"><rect .../></svg>',
    'README 里写的那句消毒结果变了',
  );
});

test('README:sanitizeDataUri 的例子 —— 干净的原样、不干净的去干净、不是图片给 null', () => {
  const clean = 'data:image/svg+xml;utf8,' +
    encodeURIComponent('<svg viewBox="0 0 24 24"><rect x="1" y="1"/></svg>');
  assert.equal(sanitizeDataUri(clean), clean, '干净的 URI 要原样给回');

  const evil = 'data:image/svg+xml;utf8,' +
    encodeURIComponent('<svg viewBox="0 0 24 24"><script>alert(1)</script><rect/></svg>');
  const cleaned = sanitizeDataUri(evil);
  assert.ok(cleaned && !cleaned.includes('alert(1)'), '脚本要被去掉');

  assert.equal(sanitizeDataUri('data:text/html,<script>x</script>'), null);
});

test('README:utf8Bytes 说的那件事是真的 —— 中文是 3 个字节', () => {
  assert.equal(utf8Bytes('中'), 3);
  assert.equal(utf8Bytes('abc'), 3);
});

// ---------------------------------------------------------------- 取图那一层

/** 起一个假的静态服务器:只回一枚图标,数着被请求了几次 */
async function serveIcon() {
  const ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    '<rect x="4" y="4" width="16" height="16" fill="#334155"/></svg>';
  const state = { hits: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/iconbase/i/infra/server.svg') {
      state.hits++;
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      res.end(ICON);
    } else {
      res.writeHead(404);
      res.end('no');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/iconbase`;
  return { server, base, state };
}

test('README:取图那一层的例子能跑 —— 取一枚、取一批、缓存命中', async () => {
  const { server, base, state } = await serveIcon();
  try {
    const source = new IconSource({
      transport: httpTransport(base, fetch),
      concurrency: 8,
      cacheBytes: 4 * 1024 * 1024,
    });

    const svg = await source.get('infra:server');
    assert.ok(svg && svg.includes('<rect'), '要取到图标');

    // 一批:按传入顺序
    const batch = await source.getMany(['infra:server', 'aws:ec2']);
    assert.deepEqual([...batch.keys()], ['infra:server', 'aws:ec2']);

    // 缓存:第二次不再出网
    const before = state.hits;
    await source.get('infra:server');
    assert.equal(state.hits, before, '命中缓存就不该再出网');

    // 不认的 id:给 null 且**不发请求**
    const before2 = state.hits;
    assert.equal(await source.get('../evil'), null);
    assert.equal(state.hits, before2, '不认的 id 不该发请求');
  } finally {
    server.close();
  }
});

test('README:取失败 ≠ 没有 —— 抛 IconFetchError 且带着 id', async () => {
  const failing = new IconSource({
    transport: async () => {
      throw new Error('网络断了');
    },
  });
  await assert.rejects(() => failing.get('infra:server'), (e) => {
    assert.equal(e.name, 'IconFetchError');
    assert.equal(e.id, 'infra:server');
    return true;
  });
});

// ---------------------------------------------------------------- 公开 API 都要有文档
//
// ⚠️ **为什么要有这条**:0.6.5 加了 `drawnIconsOf` 与 `STACK_ICONS_MAX`,
//   而 README 里 `baseIconsOf` 却被写成「actually fetch」——
//   ⇒ 照着 README 写的人会**继续用错的那个函数**算取图预算
//   ⇒ 而 README 里有没有新导出,**没有任何测试会发现**。
//
// ⇒ 这条断言:引擎入口的**每个值导出**都必须在 README 里出现过。
test('引擎入口的每个导出,README 里都得有', async () => {
  const engine = await import('../dist/engine.mjs');
  // ⚠️ 查的是**根 README**(完整那份)—— 包里那份是节选
  // ⇒ **中英两份都查** —— 一份有、另一份没有,也是没跟上
  const missing = [];
  for (const f of ['../../../README.md', '../../../README.zh.md']) {
    const readme = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const name of Object.keys(engine)) {
      if (!readme.includes(name)) missing.push(`${f.split('/').pop()}:${name}`);
    }
  }
  assert.deepEqual(missing, [], `README 里没有这些导出:${missing.join(', ')}`);
});
