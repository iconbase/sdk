// 消毒在**真图标**上不能改任何东西 —— 加一条小样本的回归测试。
//
// 为什么要有:消毒层每一轮都在加规则(`values=` / `to=` / `from=` / `by=` /
// `src=`……)⇒ 每加一条就要确认「真图标没被误伤」。
// 全库 18,795 枚跑一遍要几十秒,不适合放进测试 ⇒ 这里取一小撮**有代表性的**
// 样本(带渐变的、带 `url(#…)` 的、带 `xlink:href` 的……),秒级跑完。
//
// ⚠️ **全量比对是另一件事**(它跑在仓外,不是测试):
//   全库 18,795 枚逐枚跑 sanitizeSvgBody ⇒ 改动前后**零差异**、**幂等**。
//   每次改消毒规则都要在仓外跑一遍那件事。
//
// ⚠️ **别误伤真图标**:库里真图标里 `to=` / `from=` / `by=` / `src=`
// **一次都没出现过**(也没有 `<animate>` / `<set>` / `<image>` 元素)
// ⇒ 那几条规则对真图标是零代价的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { sanitizeSvgBody } = await import('../src/engine/index.ts');

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'icons');

/** 取样本的正文(剥掉 <svg> 外壳 —— 引擎的 sanitizeSvgBody 吃的是正文) */
function bodyOf(file) {
  const raw = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
  const i = raw.indexOf('>');
  const j = raw.lastIndexOf('</svg>');
  return j > i ? raw.slice(i + 1, j) : raw;
}

const SAMPLES = [
  'noto-0023.svg',          // 带 linearGradient + style="stop-color:…"
  'iconpark-pad.svg',       // IconPark:带 style="fill:url(#clip0_…)"(页内渐变)
  'iconpark-croissant.svg', // IconPark:带 clip-path="url(#clip0_…)"(页内裁剪)
  'infra-server.svg',
  'si-github.svg',
  'frame-whiteboard.svg',
  'travel-castle.svg',
  'people-adult.svg',
  'common-atom.svg',
  'dev-requirement.svg',
  'frame-blackboard.svg',
];

test('真图标:消毒不改它一个字节', () => {
  for (const f of SAMPLES) {
    const body = bodyOf(f);
    assert.equal(sanitizeSvgBody(body), body, `${f}:消毒把真图标改了 —— 误伤了`);
  }
});

test('真图标:消毒是幂等的', () => {
  for (const f of SAMPLES) {
    const body = bodyOf(f);
    const once = sanitizeSvgBody(body);
    assert.equal(sanitizeSvgBody(once), once, `${f}:跑第二遍还在变 —— 不幂等`);
  }
});

test('真图标:页内的 url(#…) 不能被剥掉', () => {
  // 真图标里的页内引用:
  //   IconPark 的 `clip-path="url(#clip0_…)"`(它自己的裁剪)
  //   Noto 的 `style="…:url(#0023-SVGID_1_)"`(它自己的渐变)
  // ⇒ 整个 style 属性被剥掉的话,图标就画坏了(那正是金标准里的一条)。
  for (const f of ['iconpark-croissant.svg', 'noto-0023.svg']) {
    const body = bodyOf(f);
    const clean = sanitizeSvgBody(body);
    assert.match(clean, /url\(#/, `${f}:页内的引用不能被剥掉`);
    // 页内的**整个 url(...) 都要原样留着**(不只是那个 `#`)
    assert.equal(
      (clean.match(/url\(#[^)]*\)/g) || []).length,
      (body.match(/url\(#[^)]*\)/g) || []).length,
      `${f}:页内引用的个数不该变`,
    );
  }
});
