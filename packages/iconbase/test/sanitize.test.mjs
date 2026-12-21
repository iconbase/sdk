// 图标的消毒 —— 产物是别人会打开的文档,里面的东西不能信。
//
// 两条要紧的:
//   1. **所有图标源都要过消毒** —— 库里的 id、上传的 data URI、合成表达式。
//      以前只在上传那条路上消毒,库里的图标原样进产物 ⇒ `<script>` 就在里头。
//   2. 消毒要挡全 —— 外链、事件属性、脚本类元素;
//      还要挡**不带引号的 href** 与 **style 属性里的外链 url()**。
//
// 另外:消毒不能改掉正常图标的输出 —— 库里真图标用 `style="fill:url(#渐变)"`,
// 整个 style 属性剥掉会把图标画坏(那正是金标准里「单枚-位图集」那条)。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { renderDraw, parseIconSvg } = await import('../src/engine/index.ts');

/** 拿一枚图标(内容就是给定的 SVG 原文)走一遍合成,看产物里还剩什么 */
async function compose(body, params = {}) {
  const getIcon = async () => parseIconSvg(body);
  return renderDraw('icon', new URLSearchParams({ icon: 'evil:one', ...params }), getIcon);
}

// ---------------------------------------------------------------- 库里的图标

test('库里的图标也要消毒 —— <script> 不能进产物', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><script>alert(1)</script><rect x="1" y="1" width="20" height="20"/></svg>',
  );
  assert.ok(!/<script/i.test(svg), '产物里不该有 script');
  assert.ok(!/alert\(1\)/.test(svg), '脚本的内容不该在');
});

test('库里的图标也要消毒 —— 事件属性不能进产物', async () => {
  for (const attr of ['onload="alert(1)"', "onclick='alert(1)'", 'onload=alert(1)']) {
    const svg = await compose(
      `<svg viewBox="0 0 24 24"><rect x="1" y="1" width="20" height="20" ${attr}/></svg>`,
    );
    assert.ok(!/\son[a-z]+\s*=/i.test(svg), `${attr} 不该留在产物里`);
  }
});

test('库里的图标也要消毒 —— 外链不能进产物', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><image href="https://evil.example/x.png" width="24" height="24"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '产物不该引第三方');
});

test('引擎自己的 <style> 要留着 —— 主题靠它', async () => {
  const svg = await compose('<svg viewBox="0 0 24 24"><rect x="1" y="1" width="20" height="20"/></svg>');
  assert.match(svg, /<style>/, '主题的 style 不能被剥掉');
  assert.match(svg, /ib-draw/, '主题的类名要在');
});

// ---------------------------------------------------------------- 漏掉的两种

test('不带引号的 href 也要挡住 —— 产物不能向第三方发请求', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><image href=https://evil.example/x.png width="24" height="24"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '产物不该引第三方');
  assert.ok(!/\shref\s*=\s*https/i.test(svg), 'href 属性不该留着');
});

test('style 属性里的外链 url() 也要挡住', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" style="background:url(https://evil.example/x)"/></svg>',
  );
  assert.ok(!/evil\.example/.test(svg), '产物不该引第三方');
});

test('带引号的 javascript: href 照样挡住', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><image href="javascript:alert(1)" width="24" height="24"/></svg>',
  );
  assert.ok(!/javascript:/i.test(svg), '产物不该有 javascript:');
});

test('xlink:href 的外链也要挡住', async () => {
  for (const h of ['xlink:href="https://evil.example/x"', "xlink:href='https://evil.example/x'"]) {
    const svg = await compose(`<svg viewBox="0 0 24 24"><use ${h}/></svg>`);
    assert.ok(!/evil\.example/.test(svg), `${h} 不该留在产物里`);
  }
});

// ---------------------------------------------------------------- SMIL 动画
//
// ⚠️ **这一组是第 2 轮 review 查出来的** —— 以前消毒只挡了 `href` /
// `xlink:href` / 不带引号的 href / `style` / `values=`,
// **SMIL 的 `to=` / `from=` / `by=` 与 `src=` 整个漏了** ⇒ 载荷原样进产物。
//
// ⚠️ **今天在 Chrome 里不可直接利用**(审查方实测):
//   `<set attributeName="href">` 不生效;
//   `<image src=外链>` 在 img 与独立文档上下文里都没发请求。
// 但 ① 违反代码自己的白名单规矩(外链一律去掉);
//   ② 载荷字符串被**原样回显给外部 API 消费方**(/api/icons.json 与 /draw/);
//   ③ 换个渲染端、或将来加了 CSP,就会活起来 ⇒ 该挡。
//
// ⇒ 修法:`to=` / `from=` / `by=` 跟 `values=` 一样**整条属性去掉**
// (SMIL 动画对图标没有意义);`src=` 也加进外链过滤。

test('SMIL 的 to= / from= / by= 要整个去掉 —— 外链从这儿走', async () => {
  const cases = [
    '<set attributeName="href" to="https://evil.example/x"/>',
    '<animate attributeName="href" to="https://evil.example/x"/>',
    '<animateTransform attributeName="href" to="https://evil.example/x"/>',
    '<animateMotion attributeName="href" to="https://evil.example/x"/>',
    '<animate attributeName="href" from="https://evil.example/x"/>',
    '<animate attributeName="href" by="https://evil.example/x"/>',
    '<set attributeName="href" to="javascript:alert(1)"/>',
  ];
  for (const frag of cases) {
    const svg = await compose(`<svg viewBox="0 0 24 24">${frag}</svg>`);
    assert.ok(!/evil\.example/.test(svg), `${frag} —— 产物不该有那个地址`);
    assert.ok(!/javascript:/i.test(svg), `${frag} —— 产物不该有 javascript:`);
    assert.ok(!/\s(?:to|from|by)\s*=/i.test(svg), `${frag} —— 那条属性不该留着`);
  }
});

test('SMIL 的 to= / from= / by= 不带引号的写法也要挡', async () => {
  const cases = [
    '<set attributeName="href" to=https://evil.example/x/>',
    '<animate attributeName="href" from=https://evil.example/x/>',
    '<animate attributeName="href" by=https://evil.example/x/>',
  ];
  for (const frag of cases) {
    const svg = await compose(`<svg viewBox="0 0 24 24">${frag}</svg>`);
    assert.ok(!/evil\.example/.test(svg), `${frag} —— 产物不该有那个地址`);
    assert.ok(!/\s(?:to|from|by)\s*=/i.test(svg), `${frag} —— 那条属性不该留着`);
  }
});

test('image 的 src= 外链也要挡住 —— 产物不能引外部资源', async () => {
  const cases = [
    '<image src="https://evil.example/track.png" width="24" height="24"/>',
    "<image src='https://evil.example/track.png' width='24' height='24'/>",
    '<image src=https://evil.example/track.png width="24" height="24"/>',
  ];
  for (const frag of cases) {
    const svg = await compose(`<svg viewBox="0 0 24 24">${frag}</svg>`);
    assert.ok(!/evil\.example/.test(svg), `${frag} —— 产物不该有那个地址`);
    assert.ok(!/\ssrc\s*=/i.test(svg), `${frag} —— src 属性不该留着`);
  }
});

test('SMIL 的整条动画元素也不能留着载荷 —— sanitizeSvgBody 是同一套规则', async () => {
  const { sanitizeSvgBody } = await import('../src/engine/index.ts');
  const body =
    '<set attributeName="href" to="https://evil.example/x"/>' +
    '<animate attributeName="href" from="https://evil.example/y"/>' +
    '<image src="https://evil.example/track.png"/>';
  const clean = sanitizeSvgBody(body);
  assert.ok(!/evil\.example/.test(clean), '消毒后的正文不该有那个地址');
  assert.ok(!/\s(?:to|from|by|src)\s*=/i.test(clean), '那几条属性不该留着');
});

test('消毒是幂等的 —— 跑两遍结果一样', async () => {
  const { sanitizeSvgBody } = await import('../src/engine/index.ts');
  const body =
    '<set attributeName="href" to="https://evil.example/x"/>' +
    '<image src="https://evil.example/track.png"/>' +
    '<rect x="1" y="1" width="20" height="20"/>';
  const once = sanitizeSvgBody(body);
  assert.equal(sanitizeSvgBody(once), once, '跑第二遍不该再变');
});

// ---------------------------------------------------------------- 不能误伤

test('页内的 url(#渐变) 要留着 —— 库里真图标在用', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><linearGradient id="g"><stop offset="0" stop-color="#757575"/></linearGradient>' +
      '<path style="fill:url(#g);" d="M1 1h10v10H1z"/></svg>',
  );
  assert.match(svg, /url\(#g\)/, '页内的渐变引用不能被剥掉');
});

test('页内的 href(#id) 要留着', async () => {
  const svg = await compose(
    '<svg viewBox="0 0 24 24"><defs><rect id="r" x="1" y="1" width="4" height="4"/></defs><use href="#r"/></svg>',
  );
  assert.match(svg, /href="#r"/, '页内引用不能被剥掉');
});

test('干净的图标:消毒不改变它的样子', async () => {
  const clean = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2" fill="#334155"/></svg>';
  const svg = await compose(clean);
  assert.match(svg, /<rect x="4" y="4" width="16" height="16" rx="2" fill="#334155"\/>/);
});

test('上传的 data URI 也要消毒 —— 两条路都得干净', async () => {
  const evil =
    '<svg viewBox="0 0 24 24"><script>alert(1)</script><rect x="1" y="1" width="20" height="20"/></svg>';
  const uri = `data:image/svg+xml;utf8,${encodeURIComponent(evil)}`;
  const svg = await renderDraw('icon', new URLSearchParams({ icon: uri }), async () => null);
  assert.ok(!/<script/i.test(svg), '产物里不该有 script');
});
