// 金标准 —— 引擎的输出钉成哈希。
//
// 为什么:引擎的输出是给用户看的图,差一个像素就是不一样的东西。
// 「两处引擎不许走偏」靠 diff 源码是防不住的 —— 两边一起改,diff 看不出来。
// 钉成哈希就看得出来,而且知道是哪一条变了。
//
// 用法:
//   node scripts/golden.mjs                      # 验这个包的引擎
//   node scripts/golden.mjs --update             # 重算(改引擎之后,人看过再更新)
//   node scripts/golden.mjs --engine <模块路径>  # 验别处的引擎(service 仓那份拷贝)
//
// 退出码:0 = 全对;1 = 有出入(打印是哪几条)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES, fixtureGetIcon } from '../test/fixtures/cases.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN = join(HERE, '..', 'test', 'fixtures', 'golden.json');

const args = process.argv.slice(2);
const update = args.includes('--update');
const engineArg = args.includes('--engine') ? args[args.indexOf('--engine') + 1] : null;

const engine = engineArg
  ? await import(resolve(engineArg))
  : await import('../dist/engine.mjs');

const { renderExpr, renderDraw, parseIconSvg } = engine;
if (!renderExpr || !renderDraw || !parseIconSvg) {
  console.error('这个模块不像引擎 —— 少了 renderExpr / renderDraw / parseIconSvg');
  process.exit(3);
}

const getIcon = fixtureGetIcon(parseIconSvg);
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

const got = {};
for (const c of CASES) {
  try {
    const svg =
      c.kind !== undefined
        ? await renderDraw(c.kind, new URLSearchParams(c.params || {}), getIcon)
        : await renderExpr(c.expr, getIcon, new URLSearchParams(c.params || {}));
    got[c.name] = sha(svg);
  } catch (e) {
    // 出错的用例也要钉住 —— 错消息变了也算变
    got[c.name] = 'ERR:' + sha(String(e && e.message ? e.message : e));
  }
}

if (update) {
  writeFileSync(GOLDEN, JSON.stringify(got, null, 2) + '\n');
  console.log(`金标准已更新:${Object.keys(got).length} 条 → ${GOLDEN}`);
  process.exit(0);
}

let want = {};
try {
  want = JSON.parse(readFileSync(GOLDEN, 'utf8'));
} catch {
  console.error('没有金标准文件 —— 先跑一次 --update');
  process.exit(3);
}

const names = Object.keys(got);
const missing = names.filter((n) => !(n in want));
const extra = Object.keys(want).filter((n) => !(n in got));
const changed = names.filter((n) => n in want && want[n] !== got[n]);

if (!missing.length && !extra.length && !changed.length) {
  console.log(`金标准: ${names.length} 条全对 ✓`);
  process.exit(0);
}

for (const n of changed) console.log(`✗ 变了  ${n}\n    期望 ${want[n]}  实得 ${got[n]}`);
for (const n of missing) console.log(`✗ 新增  ${n}  ${got[n]}(金标准里没有)`);
for (const n of extra) console.log(`✗ 少了  ${n}(金标准里有,这次没产出)`);
console.log(`\n金标准: ${changed.length} 条变了,${missing.length} 条新增,${extra.length} 条少了`);
console.log('确实是故意的改动 ⇒ node scripts/golden.mjs --update');
process.exit(1);
