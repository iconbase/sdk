// 上传的 data URI 不能把 Worker 打成未捕获异常。
//
// 以前 `String.fromCharCode(...bytes)` 把每个字节都变成**一个实参** ⇒
// 十几万个字节就是十几万个参数 ⇒ V8 的参数上限一撞就
// `RangeError: Maximum call stack size exceeded`(实测 125000 字节就炸)。
// 那个错**不是 DrawError** ⇒ 会一路冒到 Worker 顶上去 ⇒ 整次请求 1101。
//
// ⚠️ **长度闸拦不住**:`resolveIcon` 那道 `raw.length > 200000` 是按**字符**算的,
// 而 20 万字符的 base64 解出来是 15 万字节 —— 早过了 125000 那个门槛。
// ⇒ 「不炸栈」与「长度闸」是两件事,得各自成立。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { renderDraw } = await import('../src/engine/index.ts');

/** 造一张 n 字节的假 PNG(base64 编码) */
function pngDataUri(nBytes) {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const buf = Buffer.concat([head, Buffer.alloc(nBytes, 0)]);
  return 'data:image/png;base64,' + buf.toString('base64');
}

/** 旧实现会炸的那个门槛(实测:V8 的实参上限在 12.5 万个字节附近) */
const CRASH_BYTES = 125000;

test('刚好在旧实现的崩溃门槛之上:不能抛 RangeError', async () => {
  const uri = pngDataUri(CRASH_BYTES);
  assert.ok(uri.length > 165153, `base64 长度 ${uri.length} —— 得比旧版的崩溃点大`);
  const svg = await renderDraw('icon', new URLSearchParams({ icon: uri }), async () => null);
  assert.match(svg, /^<svg/, '还是要出图');
  assert.match(svg, /<image href="data:image\/png;base64,/, '位图要进 <image>');
});

test('base64 长度 19 万(在长度闸之下):也不能炸', async () => {
  const uri = pngDataUri(Math.floor((190000 * 3) / 4));
  assert.ok(uri.length < 200000, `base64 长度 ${uri.length} —— 得在长度闸之下`);
  const svg = await renderDraw('icon', new URLSearchParams({ icon: uri }), async () => null);
  assert.match(svg, /^<svg/);
});

test('旧实现真的会炸(钉住这个前提,免得测试变成空断言)', () => {
  // 这一条断言的是**旧实现**的行为 —— 提醒「这个门槛是真的」
  const bytes = new Uint8Array(CRASH_BYTES + 10000);
  let msg = '';
  try {
    String.fromCharCode(...bytes);
  } catch (e) {
    msg = e && e.message ? e.message : String(e);
  }
  assert.match(msg, /Maximum call stack size exceeded/, '旧实现在这个规模上确实会炸');
});

test('超过长度闸的:报的是清楚的错(不是栈溢出)', async () => {
  // 长度闸还在 —— 只是它不再**是**唯一的防线
  const uri = pngDataUri(300000); // base64 后 40 万字符 > 20 万门槛
  let msg = '';
  try {
    await renderDraw('icon', new URLSearchParams({ icon: uri }), async () => null);
  } catch (e) {
    msg = e && e.message ? e.message : String(e);
  }
  assert.match(msg, /太大了/, `报的是:${msg}`);
  assert.ok(!/Maximum call stack/.test(msg), '不该是栈溢出');
});
