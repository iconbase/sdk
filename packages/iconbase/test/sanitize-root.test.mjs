import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * 根标签上的属性 —— 第 3 轮 review 查出来的洞。
 *
 * 以前消毒**只动正文**(`src.body`)⇒ 根标签 `<svg onload="…">` 上的事件属性与
 * 外链 `href` **原样留在产物里** ⇒ 对外的公开 API(`/api/icons.json`)回显它
 * ⇒ 外部消费方把返回值内联进 HTML 就是存储型 XSS。
 *
 * ⚠️ `/draw/icon` 那条路当时是安全的(引擎只拿 body 重建 SVG,根标签整个丢掉)
 * ⇒ 但那是**巧合**,不是设计 —— 将来新增的图标源就会漏。
 *
 * ⇒ 现在消毒覆盖**根标签的属性 + 正文**,而几何与命名空间那些属性
 * (`xmlns` / `viewBox` / `width` / `height` / `fill` / `stroke`)**一个字都不动**
 * —— currentColor 那套线稿图标靠根标签的 fill/stroke 取色,动了就画错。
 */
const { sanitizeSvgDoc, sanitizeDataUri, parseIconSvg } = await import('../src/engine/index.ts');

/** 一个 data URI(SVG)过一遍消毒,再解回来 —— 看看到底留下了什么 */
function throughDataUri(svgText) {
  const uri = `data:image/svg+xml;base64,${Buffer.from(svgText, 'utf8').toString('base64')}`;
  const out = sanitizeDataUri(uri);
  assert.ok(out, '消毒后不该是 null');
  const body = out.slice(out.indexOf(',') + 1);
  return Buffer.from(body, 'base64').toString('utf8');
}

test('根标签上的事件属性要挡住 —— onload / onfocus / onclick', () => {
  for (const attr of ['onload="alert(1)"', 'onfocus="alert(2)"', 'onclick="alert(3)"']) {
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${attr}><rect/></svg>`;
    const clean = throughDataUri(evil);
    assert.ok(!/\son[a-z]+\s*=/i.test(clean), `${attr} 不该留在根标签上`);
    assert.ok(!/alert\(\d\)/.test(clean), `${attr} 的载荷不该在`);
  }
});

test('根标签上的事件属性:不带引号的写法也要挡', () => {
  const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload=alert(1)><rect/></svg>';
  const clean = throughDataUri(evil);
  assert.ok(!/\son[a-z]+\s*=/i.test(clean), '不带引号的事件属性不该留着');
  assert.ok(!/alert\(1\)/.test(clean), '载荷不该在');
});

test('根标签上的外链 href 要挡住 —— javascript: 与外链地址', () => {
  for (const h of [
    'href="javascript:alert(1)"',
    "href='javascript:alert(1)'",
    'href="https://evil.example/x"',
    'xlink:href="https://evil.example/x"',
  ]) {
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${h}><rect/></svg>`;
    const clean = throughDataUri(evil);
    assert.ok(!/evil\.example/.test(clean), `${h} —— 那个地址不该留着`);
    assert.ok(!/javascript:/i.test(clean), `${h} —— javascript: 不该留着`);
  }
});

test('根标签上的 src= 也要挡 —— 外链一律不留', () => {
  const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" src="https://evil.example/x.png"><rect/></svg>';
  const clean = throughDataUri(evil);
  assert.ok(!/evil\.example/.test(clean), '那个地址不该留着');
});

test('根标签上 style 里的外链 url() 也要挡', () => {
  const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" style="fill:url(https://evil.example/x)"><rect/></svg>';
  const clean = throughDataUri(evil);
  assert.ok(!/evil\.example/.test(clean), '那个地址不该留着');
});

test('根标签上 SMIL 的 to= / from= / by= / values= 也要挡', () => {
  for (const a of [
    'to="https://evil.example/x"',
    'from="https://evil.example/x"',
    'by="https://evil.example/x"',
    'values="javascript:alert(1)"',
  ]) {
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${a}><rect/></svg>`;
    const clean = throughDataUri(evil);
    assert.ok(!/evil\.example/.test(clean), `${a} —— 那个地址不该留着`);
  }
});

test('根标签上页内的锚点要留着 —— href="#g"', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" href="#g"><rect/></svg>';
  assert.match(throughDataUri(svg), /href="#g"/, '页内锚点不能被剥掉');
});

test('根标签上页内的 url(#g) 要留着 —— style 属性里的', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" style="fill:url(#g)"><rect/></svg>';
  assert.match(throughDataUri(svg), /url\(#g\)/, '页内引用不能被剥掉');
});

test('根标签的几何与命名空间属性一个字都不能变', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
    'viewBox="0 0 24 24" width="24" height="24" fill="currentColor" stroke="currentColor" ' +
    'role="img" aria-label="某" class="bi bi-x" data-inner="3 3 18 12.4"><rect/></svg>';
  const clean = throughDataUri(svg);
  for (const frag of [
    'xmlns="http://www.w3.org/2000/svg"',
    'xmlns:xlink="http://www.w3.org/1999/xlink"',
    'viewBox="0 0 24 24"',
    'width="24"',
    'height="24"',
    'fill="currentColor"',
    'stroke="currentColor"',
    'role="img"',
    'aria-label="某"',
    'class="bi bi-x"',
    'data-inner="3 3 18 12.4"',
  ]) {
    assert.ok(clean.includes(frag), `${frag} 一个字都不能变`);
  }
});

test('根标签干净的时候:输出逐字节不变', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><rect/></svg>';
  assert.equal(throughDataUri(svg), svg, '干净的图标不该被改动一个字节');
});

test('消毒了根标签之后,外壳整个还在 —— 以前只发正文(根标签整个丢了)', () => {
  const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)"><rect/></svg>';
  const clean = throughDataUri(evil);
  assert.match(clean, /<svg[\s>]/, '根标签要还在');
  assert.match(clean, /viewBox="0 0 24 24"/, 'viewBox 要还在');
  assert.match(clean, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, 'xmlns 要还在');
  assert.match(clean, /<rect\/>/, '正文要还在');
});

test('sanitizeSvgDoc 是同一套规则 —— 根标签与正文都过', () => {
  const evil =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)">' +
    '<script>alert(2)</script><rect/></svg>';
  const clean = sanitizeSvgDoc(evil);
  assert.ok(!/\son[a-z]+\s*=/i.test(clean), '根标签上的事件属性不该留着');
  assert.ok(!/<script/i.test(clean), '脚本不该留着');
  assert.match(clean, /<rect\/>/, '正文要还在');
});

test('消毒是幂等的 —— 根标签那层也是', () => {
  const evil =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)" ' +
    'href="https://evil.example/x"><script>alert(2)</script><rect/></svg>';
  const once = sanitizeSvgDoc(evil);
  assert.equal(sanitizeSvgDoc(once), once, '跑第二遍不该再变');
});

test('parseIconSvg 把根标签的属性带出来 —— 消毒够得着它们', () => {
  const src = parseIconSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)"><rect/></svg>',
  );
  assert.ok(src, '认得出来');
  assert.match(src.rootAttrs || '', /onload="alert\(1\)"/, '根标签的属性要带出来');
});

test('不是 SVG 的 data URI ⇒ null(调用方该跳过它)', () => {
  assert.equal(sanitizeDataUri('data:image/svg+xml;base64,'), null, '空的 ⇒ null');
  assert.equal(sanitizeDataUri('data:image/svg+xml;base64,!!!不是 base64!!!'), null, '坏 base64 ⇒ null');
});

// ---------------------------------------------------------------- XML Events 与 xml:base
//
// ⚠️ **今天不可利用**:`handler` / `listener` 是 XML Events ——
//   Chrome/Blink 从未实现;Firefox 的 XML Events 已随 XBL 清理删除;SVG 2 不再含该元素
//   ⇒ 今天的浏览器都不执行它们(审查方起真 Chrome 实测过)。
// ⇒ 但过滤器不完整就是缺口:将来某个浏览器实现了就是洞 ⇒ 零代价地挡掉。
test('handler / listener 要挡住', () => {
  for (const tag of ['handler', 'listener']) {
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><${tag} type="text/javascript">alert(document.domain)</${tag}><rect/></svg>`;
    const clean = throughDataUri(evil);
    assert.ok(!new RegExp(`<${tag}`, 'i').test(clean), `${tag} 不该留在产物里`);
    assert.ok(!/alert\(document\.domain\)/.test(clean), '载荷不该在');
  }
});

test('xml:base 要剥掉 —— 它会改相对地址的解析基准', () => {
  const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" xml:base="javascript:alert(1)"><rect/></svg>';
  const clean = throughDataUri(evil);
  assert.ok(!/xml:base/.test(clean), 'xml:base 不该留着');
});

// ---------------------------------------------------------------- `/` 分隔的属性
//
// ⚠️ **第 5 轮 review 查出来的洞**(浏览器实测过,不是猜的):
//   HTML 分词器把 `/` 当**属性分隔符** ⇒ `<svg …/onload="alert(1)">` 里的
//   `onload` **是真属性** —— Chrome 里 root svg 的 load 事件**自动触发**
//   (不需要任何用户交互)⇒ 公开 API 回显它 = 存储型 XSS。
//   ⇒ 以前属性名扫描把 `/` 吃进了名字(`/onload`)⇒ 「名字以 on 开头」的判据落空。
//
// ⚠️ **正文里也一样**:`<a/onclick=…>` / `<animate/onbegin="alert(1)" …>`
//   —— 正文那几条正则要求属性前面是**空白**,`/` 不是空白 ⇒ 漏。
test('根标签:`/` 分隔的事件属性要挡住', () => {
  for (const frag of [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/onload="alert(1)"><rect/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" /onload="alert(1)"><rect/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/onload=alert(1)><rect/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/onclick="alert(1)"><rect/></svg>',
  ]) {
    const clean = throughDataUri(frag);
    assert.ok(!/\son[a-z]+\s*=/i.test(clean), `不该留下事件属性:${frag}`);
    assert.ok(!/alert\(1\)/.test(clean), `载荷不该在:${frag}`);
  }
});

test('根标签:`/` 分隔的外链 href 也要挡', () => {
  const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/href="https://evil.example/x"><rect/></svg>';
  const clean = throughDataUri(evil);
  assert.ok(!/evil\.example/.test(clean), '那个地址不该留着');
  assert.ok(!/javascript:/i.test(clean), 'javascript: 不该留着');
});

test('正文:`/` 分隔的事件属性要挡住', () => {
  for (const frag of [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><a/onclick="alert(1)">x</a></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><animate/onbegin="alert(1)" attributeName="opacity" dur="1s"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect onclick="alert(1)"/></svg>',
  ]) {
    const clean = throughDataUri(frag);
    assert.ok(!/onclick|onbegin/i.test(clean), `不该留下事件属性:${frag}`);
    assert.ok(!/alert\(1\)/.test(clean), `载荷不该在:${frag}`);
  }
});

test('`/` 分隔的写法不能误伤:属性值里的斜杠与文本都不动', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    '<rect title="a/onload=1" fill="currentColor"/><text>路径 /onload=2 不是属性</text></svg>';
  const clean = throughDataUri(svg);
  assert.match(clean, /title="a\/onload=1"/, '属性值里的斜杠不该被动');
  assert.match(clean, /\/onload=2 不是属性/, '正文里的斜杠不该被动');
});

// ---------------------------------------------------------------- 命名空间前缀
//
// ⚠️ **第 5 轮 review 查出来的洞**:`<svg:script>` —— 元素名绑到 SVG 命名空间
//   ⇒ 它**仍是脚本元素**(Chrome 以 XML 解析该 SVG 时实测执行了)
//   ⇒ 黑名单只认字面名 `<script>` 的话,加个前缀就绕开了。
test('命名空间前缀的元素要挡住 —— svg:script / s:script', () => {
  for (const tag of ['svg:script', 's:script', 'svg:foreignObject', 's:iframe', 'svg:handler']) {
    const evil =
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg" ` +
      `xmlns:s="http://www.w3.org/2000/svg" viewBox="0 0 24 24">` +
      `<${tag}>alert(1)</${tag}><rect/></svg>`;
    const clean = throughDataUri(evil);
    assert.ok(!new RegExp(`<${tag.split(':')[1]}`, 'i').test(clean), `${tag} 不该留在产物里`);
    assert.ok(!/alert\(1\)/.test(clean), `${tag} 的载荷不该在`);
  }
});

test('命名空间前缀挡掉之后,普通标签一个字都不动', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    '<svg:rect x="1" y="1" width="20" height="20"/></svg>';
  const clean = throughDataUri(svg);
  assert.match(clean, /<svg:rect/, '带前缀的正常元素要留着');
  assert.match(clean, /x="1"/, '它的属性也要留着');
});
