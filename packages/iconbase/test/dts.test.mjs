// 类型声明(.d.ts)的回归测试。
//
// 为什么要盯这个:已发布的 @iconbase/cli@0.6.0 的 dist/engine.d.ts 末尾有
//   export type { Expr, Leaf, Style, ThemeId } from './engine/index.js';
// 那个路径在包里**不存在**(构建只产出 dist/engine.mjs 与 dist/engine.d.ts)
// ⇒ 用 `skipLibCheck: false` 的 TypeScript 项目直接编译不过(TS2307)。
//
// 而这个入口(`@iconbase/cli/engine`)就是给 TS 用户用的 ——
// 入口坏了,那一类用户装上就编译不过。
//
// ⚠️ 这里验的是**产物**(dist/*.d.ts)—— 源码好好的、产物坏掉的事故有过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(HERE, '..');
const ROOT = path.join(PKG, '..', '..');

/** 在一个临时目录里造一个最小的 TS 项目,拿 tsc 编译它 */
async function tscOn(files, { skipLibCheck = false } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iconbase-dts-'));
  try {
    for (const [name, body] of Object.entries(files)) {
      await fs.writeFile(path.join(dir, name), body);
    }
    await fs.writeFile(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          skipLibCheck,
          noEmit: true,
          types: [],
        },
        files: Object.keys(files),
      }),
    );
    const tsc = path.join(ROOT, 'node_modules', '.bin', 'tsc');
    try {
      await run(tsc, ['-p', dir], { cwd: dir });
      return { ok: true, out: '' };
    } catch (err) {
      return { ok: false, out: String(err.stdout || err.stderr || err.message) };
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * 声明文件里 re-export 的每一个路径,都得在包里真的存在。
 *
 * ⚠️ 注释里的 `from '...'` 要先去掉 —— 那些是给人看的说明
 * (「以前这里坏过,长这样」),不是真的 re-export。
 */
async function assertReexportsResolve(dts, label) {
  const code = dts
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
  const reExports = [...code.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  for (const spec of reExports) {
    assert.ok(spec.startsWith('.'), `不该 re-export 别的包:${spec}`);
    // './engine/index.js' → 去掉后缀 → './engine/index' → 找 .d.ts
    const base = spec.replace(/\.js$/, '');
    const target = path.join(PKG, 'dist', base.replace(/^\.\//, '') + '.d.ts');
    await fs.access(target).catch(() => {
      assert.fail(`${label} re-export 了 ${spec} —— 那个文件不存在(${target})`);
    });
  }
}

test('③ 生成的 engine.d.ts 能被解析 —— re-export 的路径都得存在', async () => {
  const dts = await fs.readFile(path.join(PKG, 'dist', 'engine.d.ts'), 'utf8');
  await assertReexportsResolve(dts, 'engine.d.ts');
});

test('③ 生成的 index.d.ts 能被解析', async () => {
  const dts = await fs.readFile(path.join(PKG, 'dist', 'index.d.ts'), 'utf8');
  await assertReexportsResolve(dts, 'index.d.ts');
});

test('③ 用 skipLibCheck: false 的 TS 项目 —— 两个入口都要编译得过', async () => {
  // 这正是报过 409 的那个用法:TS 用户拿这个入口当库用
  const r = await tscOn({
    'check.ts': [
      `import type { Iconbase, Release, IconSource, IconTransport, ComposeParams } from '${PKG}/dist/index.js';`,
      `import { renderExpr, renderDraw, STYLE_BY_ID, STYLES } from '${PKG}/dist/engine.js';`,
      `import type { IconSrc, GetIcon, ComposedSpec, Expr, Leaf, Style, ThemeId } from '${PKG}/dist/engine.js';`,
      `export declare const a: Iconbase;`,
      `export declare const b: Release;`,
      `export declare const c: IconSource;`,
      `export declare const d: IconTransport;`,
      `export declare const e: ComposeParams;`,
      `export declare const f: GetIcon;`,
      `export declare const g: ComposedSpec;`,
      `export declare const h: Expr;`,
      `export declare const i: Leaf;`,
      `export declare const j: Style;`,
      `export declare const k: ThemeId;`,
      `export declare const l: IconSrc;`,
      // STYLE_BY_ID 是 Map —— `.get()` 得能用
      `export const m = STYLE_BY_ID.get('macaron');`,
      `export const n = STYLES.length;`,
      `export const o = renderExpr;`,
      `export const p = renderDraw;`,
      '',
    ].join('\n'),
  });
  assert.ok(r.ok, `编译不过:\n${r.out}`);
});

test('③ STYLE_BY_ID 的类型是 Map —— TS 用户能用 .get()', async () => {
  const r = await tscOn({
    'check.ts': [
      `import { STYLE_BY_ID } from '${PKG}/dist/engine.js';`,
      // 以前声明成 `Record<string, any>` ⇒ 这一行编译不过
      `export const s = STYLE_BY_ID.get('macaron');`,
      `export const t = STYLE_BY_ID.get('nope');`,
      '',
    ].join('\n'),
  });
  assert.ok(r.ok, `编译不过:\n${r.out}`);
});

// ---------------------------------------------------------------- 甲
//
// ComposedSpec.base:运行时(src/engine/index.ts)一直有,
// 但手写的 dist/engine.d.ts 里**漏了** ⇒
// 用 TypeScript 的站点引这个入口会报类型错(spec.base 不存在)
// ⇒ 站点只能在自己仓里加一份模块增补(sdk-engine.d.ts)临时绕过。

test('甲 ComposedSpec 有 base —— 声明跟运行时对得上', async () => {
  const r = await tscOn({
    'check.ts': [
      `import type { ComposedSpec } from '${PKG}/dist/engine.js';`,
      // 以前声明里没有 base ⇒ 这一行编译不过
      `export const s = (spec: ComposedSpec) => spec.base;`,
      `export const t = (spec: ComposedSpec) => spec.kind;`,
      `export const u = (spec: ComposedSpec) => spec.params.get('rl');`,
      '',
    ].join('\n'),
  });
  assert.ok(r.ok, `编译不过:\n${r.out}`);
});

// ---------------------------------------------------------------- 乙
//
// IconSource 与 httpTransport 以前只从主入口导出 ⇒
// Worker 要用它们就得引主入口 ⇒ 主入口带 release(node 的东西)
// ⇒ Worker 的 bundle 涨 100 KB,而且把 node 的东西拖进 Worker 不干净。
//
// 这两个是零依赖、纯策略 ⇒ 引擎入口也该有 ⇒
// 站点与浏览器引 engine 入口就够。

test('乙 引擎入口声明了 IconSource 与 httpTransport', async () => {
  const r = await tscOn({
    'check.ts': [
      `import { IconSource, httpTransport } from '${PKG}/dist/engine.js';`,
      `import type { IconTransport, IconSourceOptions } from '${PKG}/dist/engine.js';`,
      // 以前引擎入口没有这两个 ⇒ 这一行编译不过
      `export const s = new IconSource({ transport: async (id: string) => '<svg/>' });`,
      `export const t = httpTransport('/iconbase', fetch);`,
      `export declare const u: IconTransport;`,
      `export declare const v: IconSourceOptions;`,
      '',
    ].join('\n'),
  });
  assert.ok(r.ok, `编译不过:\n${r.out}`);
});

test('乙 主入口**继续**声明取图的那层 —— 两处都导', async () => {
  // 引擎入口加了不代表主入口能去掉 —— 已有用法都从主入口引
  const r = await tscOn({
    'check.ts': [
      `import { IconSource, httpTransport } from '${PKG}/dist/index.js';`,
      `export const s = new IconSource({ transport: async (id: string) => '<svg/>' });`,
      `export const t = httpTransport('/iconbase', fetch);`,
      '',
    ].join('\n'),
  });
  assert.ok(r.ok, `编译不过:\n${r.out}`);
});

// ---------------------------------------------------------------- 声明 ↔ 运行时
//
// 两个方向都要对:
//   - 运行时**有**、声明里没有 ⇒ TS 用户 import 不到 / 类型少字段
//   - 声明里**有**、运行时没有 ⇒ **类型检查过得去,运行时才炸**
//     (最阴的一种:编译绿了,上线才报 `fnv1a is not a function`)

test('声明与运行时的导出对得上 —— 两个方向都要对', async () => {
  for (const [dtsName, mjsName] of [
    ['engine.d.ts', 'engine.mjs'],
    ['index.d.ts', 'index.mjs'],
  ]) {
    const dts = await fs.readFile(path.join(PKG, 'dist', dtsName), 'utf8');
    const runtime = Object.keys(await import(path.join(PKG, 'dist', mjsName)));
    const declared = new Set(
      [...dts.matchAll(/export declare (?:function|const|class) (\w+)/g)].map((m) => m[1]),
    );
    for (const name of runtime) {
      assert.ok(declared.has(name), `${dtsName}: 运行时导出了 ${name},声明里没有`);
    }
    for (const name of declared) {
      assert.ok(runtime.includes(name), `${dtsName}: 声明里有 ${name},运行时没有`);
    }
  }
});
