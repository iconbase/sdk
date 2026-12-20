// 引擎不能被畸形图标卡死 ——
//
// 以前量面积与量墨迹都用一条带回溯的懒惰正则:
//   `<(defs|title|desc|clipPath|mask|pattern|marker)\b[\s\S]*?<\/\1>`
// 开标签没有配对闭合时,每个起点都往后扫到文末 ⇒ O(n²)。
// 几万个 `<defs>` 的图标(300 KB)端到端要 2927 ms,
// 二十万个(1.2 MB)要 53 秒 —— 那是能被拿来打的服务。
//
// 现在改成单遍扫描(栈配对),时间 O(n)。这条测试把时限钉住。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { renderDraw, parseIconSvg } = await import('../src/engine/index.ts');

/** 造一个畸形图标:一堆没配对闭合的 `<defs>` */
function evilBody(n) {
  return '<svg viewBox="0 0 24 24">' + '<defs>'.repeat(n) + '<rect x="1" y="1" width="20" height="20"/></svg>';
}

test('几万个没闭合的 <defs>:合成要在时限内回来', async () => {
  const src = evilBody(50000); // 300 KB
  const getIcon = async () => parseIconSvg(src);
  const t = Date.now();
  const svg = await renderDraw('badge', new URLSearchParams({ icon: 'e:x', text: 'hi' }), getIcon);
  const ms = Date.now() - t;
  assert.match(svg, /^<svg/, '还是要出图');
  assert.ok(ms < 1000, `花了 ${ms}ms —— 超过 1 秒了(旧的正则是 O(n²),几万个就要好几秒)`);
});

test('二十万个没闭合的 <defs>:还是要在时限内', async () => {
  const src = evilBody(200000); // 1.2 MB
  const getIcon = async () => parseIconSvg(src);
  const t = Date.now();
  const svg = await renderDraw('badge', new URLSearchParams({ icon: 'e:x', text: 'hi' }), getIcon);
  const ms = Date.now() - t;
  assert.match(svg, /^<svg/);
  assert.ok(ms < 1000, `花了 ${ms}ms —— 超过 1 秒了`);
});

test('配对好的 <defs> 照旧能剥掉 —— 剥掉的是「量」的时候', async () => {
  // <defs> 在产物里要留着(浏览器靠它渲染渐变)——
  // 剥掉只发生在「量面积 / 量墨迹」那一步:非渲染的内容不算进颜色与墨迹。
  const src =
    '<svg viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="#757575"/></linearGradient></defs>' +
    '<rect x="1" y="1" width="20" height="20" fill="#334155"/></svg>';
  const getIcon = async () => parseIconSvg(src);
  const svg = await renderDraw('icon', new URLSearchParams({ icon: 'e:x' }), getIcon);
  // 渐变里的色标没有被当成图标的「主色」——
  // 主色是这个矩形的 #334155(它是被填出来的面积)
  assert.match(svg, /#334155/, '矩形要在');
  // 渐变块原样留着(浏览器靠它渲染),但它不参与取色
  assert.match(svg, /<linearGradient/, '渐变块要留着');
});
