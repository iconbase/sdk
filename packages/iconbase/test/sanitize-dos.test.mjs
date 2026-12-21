// 消毒层的两件要紧事:
//   1. **不能被畸形输入卡死** —— 上一版新加的 `url()` 正则是二次方的
//      (一个请求能烧掉 21.7 秒 CPU ⇒ Cloudflare 的 30 秒上限,1~2 个并发就打满)
//      注释那条正则也是(老问题)
//   2. **不能漏** —— 未闭合的 `url(`、`values=` 属性(审查方 33 个对抗载荷里漏的 3 个)
//
// 这条测试把「时限」与「漏网」两样都钉住。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { renderDraw, parseIconSvg } = await import('../src/engine/index.ts');

/** 拿一枚图标(内容就是给定的 SVG 原文)走一遍合成,看产物里还剩什么 */
async function compose(body, params = {}) {
  const getIcon = async () => parseIconSvg(body);
  return renderDraw('icon', new URLSearchParams({ icon: 'evil:one', ...params }), getIcon);
}

// ---------------------------------------------------------------- 时限

test('没闭合的 url( 重复几千次:合成要在时限内回来', async () => {
  // 上一版的正则 `/url\(\s*(['"]?)(?!#)[^)'"]*\1\s*\)/gi` 在这上面是 O(n²):
  // 引号捕获拿去当反向引用,遇到没闭合的 `url(` 就回溯爆炸。
  const body = '<svg viewBox="0 0 24 24">' + 'url('.repeat(5000) + '</svg>';
  const t = Date.now();
  const svg = await compose(body);
  const ms = Date.now() - t;
  assert.match(svg, /^<svg/, '还是要出图');
  assert.ok(ms < 500, `花了 ${ms}ms —— 超过 500ms 了(旧的正则是二次方的,5000 个就要 340ms)`);
});

test('没闭合的 url( 后跟一大段文字:也要在时限内', async () => {
  const body = '<svg viewBox="0 0 24 24"><rect style="fill:url(' + 'a'.repeat(100000) + '</svg>';
  const t = Date.now();
  await compose(body);
  const ms = Date.now() - t;
  assert.ok(ms < 500, `花了 ${ms}ms —— 超过 500ms 了`);
});

test('没闭合的注释重复几万次:也要在时限内', async () => {
  // 注释那条正则 `/<!--[\s\S]*?-->/g` 也是二次方的(100 KB ⇒ 682 ms)
  const body = '<svg viewBox="0 0 24 24">' + '<!--'.repeat(25000) + '</svg>';
  const t = Date.now();
  await compose(body);
  const ms = Date.now() - t;
  assert.ok(ms < 500, `花了 ${ms}ms —— 超过 500ms 了(旧的是二次方的,100 KB 就要 682ms)`);
});

test('一整页大的正常 SVG:也要在时限内', async () => {
  const body = '<svg viewBox="0 0 24 24">' + '<rect x="1" y="1" width="20" height="20"/>'.repeat(5000) + '</svg>';
  const t = Date.now();
  await compose(body);
  const ms = Date.now() - t;
  assert.ok(ms < 1000, `花了 ${ms}ms —— 超过 1 秒了`);
});

// ---------------------------------------------------------------- 漏网(审查方的三个载荷)

test('未闭合的 url( 里的外链要挡掉 —— 产物不能留那个地址', async () => {
  // 载荷:<rect style="fill:url(https://evil.example/x"/>
  // 旧实现要求闭合括号 ⇒ 整个外链留在产物里 ⇒
  // 打开 /draw/… 那个 SVG **独立文档**时,浏览器会向 evil.example 发请求
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><rect style="fill:url(https://evil.example/x"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '产物不该留那个外链地址');
});

test('未闭合的 url( 后面的乱码也不能留', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><rect style="fill:url(https://evil.example/x"/>' +
      '<path d="M1 1h2"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '产物不该留那个外链地址');
  // 那个没闭合的 url( 本身要换成空的 url() —— 残骸不能留
  assert.ok(!/url\([^)]*evil/.test(svg), '不该留 url( 的残骸');
  // 后面的正常内容要留着
  assert.match(svg, /<path d="M1 1h2"\/>/, '后面的内容要留着');
});

test('values= 属性不在白名单里 —— 外链不能从那儿走', async () => {
  // 载荷:<animate attributeName="href" values="javascript:alert(1)"/>
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><animate attributeName="href" values="javascript:alert(1)"/></svg>',
  );
  assert.ok(!/javascript:/i.test(svg), '产物不该有 javascript:');
  assert.ok(!/values=/i.test(svg), 'values= 属性不该留着');
});

test('animate 的 values= 指向外链:也不能留', async () => {
  // 载荷:<animate xlink:href="#x" values="https://evil.example"/>
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><animate xlink:href="#x" values="https://evil.example"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '产物不该引第三方');
  assert.ok(!/values=/i.test(svg), 'values= 属性不该留着');
});

// ---------------------------------------------------------------- 不能误伤

test('页内的 url(#渐变) 还要留着 —— 库里 IconPark 的图标在用', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><clipPath id="clip0_1"><rect x="1" y="1" width="20" height="20"/></clipPath>' +
      '<path style="fill:url(#clip0_1);" d="M1 1h10v10H1z"/></svg>',
  );
  assert.match(svg, /url\(#clip0_1\)/, '页内的引用不能被剥掉');
});

test('页内的 url(#渐变) 带引号也留着', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><linearGradient id="g"><stop offset="0" stop-color="#757575"/></linearGradient>' +
      '<path style="fill:url(\'#g\');" d="M1 1h10v10H1z"/></svg>',
  );
  assert.match(svg, /url\('#g'\)|url\(#g\)/, '页内的引用不能被剥掉');
});

test('页内的 url(#id) 在 fill= 属性里也留着', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><linearGradient id="g"><stop offset="0" stop-color="#757575"/></linearGradient>' +
      '<rect fill="url(#g)" x="1" y="1" width="20" height="20"/></svg>',
  );
  assert.match(svg, /url\(#g\)/, '页内的引用不能被剥掉');
});

test('大写的 URL( 也要挡 —— 旧实现有 i 标志,不能退步', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><rect style="fill:URL(https://evil.example/x)"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '大写的 URL( 也要挡');
});

test('url( 后面带空白、带引号的:都要挡', async () => {
  for (const u of ['url(  https://evil.example/x)', 'url("https://evil.example/x")', "url('https://evil.example/x')"]) {
    const svg = await compose(
      `<svg viewBox="0 0 24 24"><rect style="fill:${u}"/></svg>`,
    );
    assert.ok(!/evil\.example/.test(svg), `${u} 也要挡`);
  }
});

test('大写的页内 URL(#g) 还要留着', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><linearGradient id="g"><stop offset="0" stop-color="#757575"/></linearGradient>' +
      '<rect fill="URL(#g)" x="1" y="1" width="20" height="20"/></svg>',
  );
  assert.match(svg, /url\(#g\)|URL\(#g\)/i, '页内的引用不能被剥掉');
});

test('闭合的外链 url() 照旧要挡', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" style="background:url(https://evil.example/x)"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '产物不该引第三方');
});

test('注释照旧要剥掉', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><!-- <script>alert(1)</script> --><rect x="1" y="1" width="20" height="20"/></svg>',
  );
  assert.ok(!/alert\(1\)/.test(svg), '注释里的东西不该在产物里');
});

test('闭合的注释要剥掉,后面的内容要留着', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><!-- 注释 --><rect x="1" y="1" width="20" height="20"/></svg>',
  );
  assert.match(svg, /<rect x="1" y="1" width="20" height="20"\/>/, '注释后面的内容要留着');
  assert.ok(!/注释/.test(svg), '注释本身不该在');
});

// ---------------------------------------------------------------- data URI 那条路

test('sanitizeDataUri:SVG 里的脚本要剥掉', async () => {
  const { sanitizeDataUri } = await import('../src/engine/index.ts');
  const evil =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>alert(1)</script></svg>';
  const uri = `data:image/svg+xml;base64,${Buffer.from(evil, 'utf8').toString('base64')}`;
  const out = sanitizeDataUri(uri);
  assert.ok(out, '该给回一个消毒过的');
  const body = Buffer.from(out.split(',')[1], 'base64').toString('utf8');
  assert.ok(!/<script/i.test(body), '脚本不该在');
});

test('sanitizeDataUri:干净的 SVG 原样回显(形状不变)', async () => {
  const { sanitizeDataUri } = await import('../src/engine/index.ts');
  const clean =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="4" height="4"/></svg>';
  const uri = `data:image/svg+xml;base64,${Buffer.from(clean, 'utf8').toString('base64')}`;
  assert.equal(sanitizeDataUri(uri), uri, '不该变');
});

test('sanitizeDataUri:位图原样回显', async () => {
  const { sanitizeDataUri } = await import('../src/engine/index.ts');
  const uri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal(sanitizeDataUri(uri), uri, '位图不该变');
});

test('sanitizeDataUri:⚠️ 不是图片的 ⇒ null(不是原样返回!)', async () => {
  const { sanitizeDataUri } = await import('../src/engine/index.ts');
  // ⚠️ `data:text/html,<script>…` **根本不是图标**,却是**能直接跑脚本**的
  // (比 SVG 那个还直接 —— 浏览器把它当 HTML 文档)
  // ⇒ 原样返回不是中性的:那是把攻击载荷原封不动地递出去
  assert.equal(sanitizeDataUri('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeDataUri('data:application/javascript,alert(1)'), null);
  assert.equal(sanitizeDataUri('data:text/plain,<script>alert(1)</script>'), null);
});

test('sanitizeDataUri:解不开的 ⇒ null', async () => {
  const { sanitizeDataUri } = await import('../src/engine/index.ts');
  assert.equal(sanitizeDataUri('data:image/svg+xml;base64,!!!不是 base64!!!'), null);
  assert.equal(sanitizeDataUri('data:image/svg+xml;base64,'), null);
});

test('sanitizeDataUri:不是 data URI 的 ⇒ null', async () => {
  const { sanitizeDataUri } = await import('../src/engine/index.ts');
  assert.equal(sanitizeDataUri('infra:server'), null);
  assert.equal(sanitizeDataUri(''), null);
});
