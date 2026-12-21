// 打包 —— 发到 npm 的是编好的 dist/,不是 TS 源码。
//
// 为什么要编:消费者的 node 不一定认 TS。编成单文件 .mjs 之后,
// 这个包零依赖、零构建 —— 装上就能用。
import { build } from 'esbuild';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, '..');
const OUT = join(PKG, 'dist');

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

const common = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  legalComments: 'none',
  // shebang 跟源文件里那个 —— esbuild 会把它留在第一行,别再加 banner(会出两行)
};

await build({ ...common, entryPoints: [join(PKG, 'src/cli.ts')], outfile: join(OUT, 'cli.mjs') });
await build({ ...common, entryPoints: [join(PKG, 'src/index.ts')], outfile: join(OUT, 'index.mjs') });
// 引擎单独一份 —— 浏览器与 Worker 引这个(主入口带 release,是 node 的东西)
await build({ ...common, entryPoints: [join(PKG, 'src/engine-entry.ts')], outfile: join(OUT, 'engine.mjs') });

// 类型声明 —— 手写一份就够(公开面很小)
await writeFile(
  join(OUT, 'index.d.ts'),
  `/**
 * Buffer —— 最小的一份声明。
 *
 * 为什么自己声明:这个包的公开面里有 Buffer(node 的东西),
 * 而声明文件里直接写 Buffer 就要求使用方装 @types/node ——
 * 那是**他们**的依赖,不该由这个包强加。浏览器那边用不到 Buffer。
 * 装了 @types/node 的话,这份声明会跟它合并(同名同义,不冲突)。
 */
export interface Buffer extends Uint8Array {
  toString(encoding?: string): string;
}
export declare class Release {
  base: string;
  constructor(base?: string);
  url(name: string): string;
  fetch(url: string, tries?: number): Promise<Buffer>;
  asset(name: string): Promise<Buffer>;
  json<T = any>(name: string): Promise<T>;
  categoryFiles(cat: string): Promise<Map<string, Buffer>>;
  icon(id: string): Promise<string>;
  index(): Promise<any>;
  names(): Promise<Record<string, string>>;
  concepts(): Promise<any>;
  searchIndex(): Promise<{ icons: { id: string; descEn: string; viewBox?: string }[] }>;
}
export declare const RELEASE_BASE: string;
export declare function untar(input: Buffer): Map<string, Buffer>;
export declare function fnv1a(s: string): string;
export declare function keyOfUrl(url: string): string | null;
export declare function paxPathOf(body: string): string | null;
export declare function splitId(id: string): { cat: string; concept: string };
/**
 * 「release 里没有这枚图标」—— 与「取的时候炸了」是两回事。
 */
export declare class IconMissingError extends Error {
  readonly id: string;
  constructor(id: string);
}
export interface IconbaseOptions { release?: string; concurrency?: number; cacheBytes?: number }
/** 取一枚图标的源文件(SVG 文本);没有就 null */
export type IconTransport = (id: string) => Promise<string | null>;
export interface IconSourceOptions {
  transport: IconTransport;
  concurrency?: number;
  cacheBytes?: number;
}
/**
 * 「取的时候炸了」—— 与「这一枚没有」是两回事。
 * 传输层抛错时,消息照抄原来那个错;只是标出了是哪一枚。
 */
export declare class IconFetchError extends Error {
  readonly id: string;
  constructor(id: string, cause: unknown);
}
export declare function utf8Bytes(text: string): number;
export declare class IconSource {
  constructor(opts: IconSourceOptions);
  /** 取一枚:null = 没有;传输炸了 ⇒ 抛 IconFetchError */
  get(id: string): Promise<string | null>;
  /** 取一批:结果按**传入顺序**(Map 的键序);传输炸了 ⇒ 抛 IconFetchError */
  getMany(ids: string[]): Promise<Map<string, string | null>>;
  readonly cachedSize: number;
  clear(): void;
}
export declare function idToRelPath(id: string): string | null;
export declare function httpTransport(
  base: string,
  fetchImpl: (url: string, init?: any) => Promise<{ ok: boolean; text(): Promise<string> }>,
): IconTransport;
export interface ComposeParams {
  icon?: string; icons?: string; text?: string; in?: string;
  rl?: string; ll?: string; ru?: string; lu?: string; c?: string;
  layout?: string; d?: number | string; ink?: string;
  scale?: number | string; px?: number | string; theme?: string;
}
export declare class Iconbase {
  release: Release;
  source: IconSource;
  constructor(opts?: IconbaseOptions);
  search(query: string, limit?: number): Promise<any[]>;
  get(id: string): Promise<string>;
  icons(ids: string | string[]): Promise<Record<string, string>>;
  compose(kind: string, params?: ComposeParams): Promise<string>;
  draw(expr: string): Promise<string>;
  index(): Promise<any>;
}
export declare function search(query: string, limit?: number): Promise<any[]>;
export declare function get(id: string): Promise<string>;
export declare function icons(ids: string | string[]): Promise<Record<string, string>>;
// 表达式那几样 —— 运行时**一直**从主入口导出,声明里以前漏了
// ⇒ TS 用户 import { parseExpr } from '@iconbase/cli' 会报「没有那个导出」
export declare function parseExpr(src: string): any;
export declare function compileExpr(src: string): any;
export declare function hasOperator(s: string): boolean;
export declare function compose(kind: string, params?: ComposeParams): Promise<string>;
export declare function draw(expr: string): Promise<string>;
export declare function index(): Promise<any>;
`,
);

await writeFile(
  join(OUT, 'engine.d.ts'),
  `export declare class DrawError extends Error {}
export declare function parseExpr(src: string): any;
export declare function compileExpr(src: string): any;
export declare function hasOperator(s: string): boolean;
export declare function looksLikeExpr(s: string): boolean;
export declare function splitStyle(s: string): [string, string | null];
export declare class ExprError extends Error {}
export interface Style {
  id: string;
  label: string;
  palette: string[];
  hue?: number;
  sat: number;
  light: number;
  neutralLight?: number;
  ink?: string;
  strokeScale?: number;
}
export declare const STYLES: Style[];
/** 风格 id → 风格。**是 Map,不是普通对象** —— 取用 .get(id) */
export declare const STYLE_BY_ID: Map<string, Style>;
export declare function styleOf(id: string | null | undefined): Style | null;
export declare function styleFromParams(p: URLSearchParams): Style | null;
export declare function restyleBody(body: string, style: Style): string;
export declare function remapColor(c: string, style: Style): string;
export declare function parseIconSvg(text: string): IconSrc | null;
export declare function textW(s: string, fs: number): number;
export declare function extractPrimary(body: string): string | null;
export declare const KINDS: readonly string[];
export declare function renderExpr(src: string, getIcon: GetIcon, p?: URLSearchParams): Promise<string>;
export declare function renderDraw(kind: string, p: URLSearchParams, getIcon: GetIcon): Promise<string>;
export declare function parseComposedId(id: string): ComposedSpec | null;
/**
 * 这个 id 真正会去取的那几枚**底图**。
 *
 * 站点(/api/icons.json)算取图预算要用它 —— 别在站点另写一套解析。
 * 表达式式 id(a--b / tri:(a)(b)(c) / x^2)以前一个都算不出来 ⇒
 * 预算被当成 0 枚 ⇒ 一个请求能发 1500 次子请求。
 */
export declare function baseIconsOf(id: string): string[];
export declare function drawnIconsOf(id: string): string[];
export declare const STACK_ICONS_MAX: number;
export declare function leafIconRefs(node: any): string[];
/** 消毒那一层 —— 站点回显上传的 data URI 时要用同一套规则 */
export declare function sanitizeSvgBody(body: string): string;
/**
 * 消毒**整份 SVG 文档** —— 根标签的属性 + 正文,一处不落。
 *
 * ⚠️ **为什么要有这一层**:只消毒正文的话,根标签上的事件属性(形如
 * onload="…")与外链 href 会**原样留在产物里** ⇒ 对外的公开 API 回显它
 * ⇒ 存储型 XSS。
 *
 * ⚠️ **形状不变**:根标签上留下来的属性逐字节保留
 * (xmlns / viewBox / width / height / fill / stroke …)。
 */
export declare function sanitizeSvgDoc(text: string): string;
/** data URI → 消毒过的 data URI;**不是图片的返回 null**(调用方该跳过它) */
export declare function sanitizeDataUri(uri: string): string | null;
export declare function parseId(id: string): any;
export declare function hydrate(m: any): any;
export declare function norm(s: string): string;
export declare function vocabScore(term: string, ctx: any): number;
export declare function bumpMatchCtx(ctx: any): void;
export declare function hayOf(m: any, ctx: any): string;
export declare function scoreEntry(m: any, term: string, ctx: any, extra?: any): number;
export declare function extraFor(term: string, ctx: any): any;
export declare function termIcons(term: string, icons: any[], ctx: any, limit?: number): any[];
export declare function matchQuery(m: any, query: string, ctx: any): any;
export interface IconSrc {
  body: string; w: number; h: number; vx: number; vy: number;
  inner?: { x: number; y: number; w: number; h: number };
  dark?: boolean; fill?: string; stroke?: string;
  /** 根标签上的属性原文 —— 消毒那一层要够得着它 */
  rootAttrs?: string;
}
export type GetIcon = (id: string) => Promise<IconSrc | null>;
/**
 * 合成 id 拆出来的三样。
 *
 * ⚠️ **base 不能漏** —— 运行时(src/engine/index.ts 的 ComposedSpec)
 * 一直有 base(合成 id 里 ? 之前的那一段:基底图标)。
 * 声明里少了它 ⇒ 用 TypeScript 的站点引这个入口会报类型错
 * (spec.base 不存在)⇒ 站点只能在自己仓里加一份模块增补临时绕过。
 */
export interface ComposedSpec { base: string; kind: string; params: URLSearchParams }

// ---- 取图的那一层(浏览器与 Worker 用这个,不用碰主入口)----
//
// ⚠️ 为什么它们也住在这个入口:data/source.ts **零依赖、纯策略**
// (只用 URL 与 TextEncoder,没有 node 的东西)
// ⇒ 浏览器与 Worker 引这个入口就够。
//
// 以前它们只从主入口(@iconbase/cli)导出 ⇒ Worker 要用它们就得引主入口
// ⇒ 主入口带 release(读文件、下载、解包,全是 node 的东西)
// ⇒ Worker 的 bundle 从 3.03 MB 涨到 3.13 MB,而且把 node 的东西拖进 Worker
// 本身就不干净。
//
// ⚠️ **主入口继续导出它们** —— 两处都导,别破坏已有的用法。
/** 取一枚图标的源文件(SVG 文本);没有就 null */
export type IconTransport = (id: string) => Promise<string | null>;
export interface IconSourceOptions {
  transport: IconTransport;
  concurrency?: number;
  /** 缓存多少 UTF-8 字节(默认 4 MB);0 = 不缓存 */
  cacheBytes?: number;
}
export declare class IconSource {
  constructor(opts: IconSourceOptions);
  get(id: string): Promise<string | null>;
  getMany(ids: string[]): Promise<Map<string, string | null>>;
  readonly cachedSize: number;
  clear(): void;
}
export declare function httpTransport(
  base: string,
  fetchImpl: (url: string, init?: any) => Promise<{ ok: boolean; text(): Promise<string> }>,
): IconTransport;
/** 字符串的 UTF-8 字节数(缓存按字节封顶用的就是它) */
export declare function utf8Bytes(text: string): number;
/** id → 相对路径(<分类>/<概念>);不认的 id 给 null */
export declare function idToRelPath(id: string): string | null;
/** 「取的时候炸了」—— 与「这一枚没有」是两回事 */
export declare class IconFetchError extends Error {
  readonly id: string;
  constructor(id: string, cause: unknown);
}

// ⚠️ 这里**不能** re-export 别处的类型 ——
//   export type { Expr, Leaf, Style, ThemeId } from './engine/index.js';
// 放在 dist/engine.d.ts 里,那个路径会被解析成 dist/engine/index.js ——
// **不存在**(构建只产出 dist/engine.mjs 与 dist/engine.d.ts)
// ⇒ 用 skipLibCheck: false 的 TS 项目直接编译不过(TS2307)。
//   已发布的 @iconbase/cli@0.6.0 就是这样坏的。
// ⇒ 那几个类型**直接内联声明**在这里。
export type ThemeId = 'light' | 'dark' | 'plain' | 'auto';
export type LeafKind = 'auto' | 'text' | 'icon';
export interface Leaf {
  kind: LeafKind;
  text: string;
  style?: string;
}
export interface Corner {
  marker: string;
  content: string;
  forced: boolean;
}
export type Expr =
  | { t: 'atom'; text: string; src: string }
  | { t: 'text'; text: string; src: string }
  | { t: 'group'; e: Expr; src: string }
  | { t: 'cornered'; base: Expr; baseSrc: string; corners: Corner[]; src: string }
  | { t: 'inside'; outer: Expr; inner: Expr; src: string }
  | { t: 'layout'; dir: 'h' | 'v'; items: Expr[]; src: string }
  | { t: 'box'; shape: string; n: number; items: Expr[]; src: string };
`,
);

// ---- 编译之后自检:生成的那两份 .d.ts 能不能被解析 ----
//
// 为什么要有:已发布的 @iconbase/cli@0.6.0 的 dist/engine.d.ts 末尾有
//   `export type { Expr, Leaf, Style, ThemeId } from './engine/index.js';`
// 那个路径在包里**不存在**(构建只产出 dist/engine.mjs 与 dist/engine.d.ts)
// ⇒ 用 `skipLibCheck: false` 的 TypeScript 项目直接编译不过(TS2307)。
//
// 光靠人看是看不住的 —— 下次改声明时再加一行 re-export 就又坏了。
// ⇒ 每编一次就拿 tsc 验一遍:解析不了就当构建失败。
//
// 注意 `skipLibCheck: false` —— 那正是用户的项目会用的设置
// (库的类型声明本来就该能被检查,不是让用户背锅)。
{
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);

  const dir = await mkdtemp(join(tmpdir(), 'iconbase-dts-'));
  try {
    // 一个最小的 TS 项目:两个入口都引一遍,skipLibCheck 关掉
    //
    // ⚠️ 这里**不只**是「能不能解析」—— 还要钉住**形状**:
    //   - `ComposedSpec.base` —— 运行时一直有,声明里漏了 ⇒ 站点报类型错
    //     (站点只能在自己仓里加一份模块增补临时绕过)
    //   - 引擎入口的 `IconSource` / `httpTransport` —— 浏览器与 Worker
    //     引 engine 入口就够,不用碰带 node 东西的主入口
    // 光靠「解析得过」抓不到这两条(类型少个字段照样解析得过)⇒
    // 下面那几行**真的去用**它们。
    await writeFile(
      join(dir, 'check.ts'),
      [
        `import type { Iconbase, Release, IconSource, IconTransport, ComposeParams } from '${PKG}/dist/index.js';`,
        `import { renderExpr, renderDraw, STYLE_BY_ID, STYLES } from '${PKG}/dist/engine.js';`,
        `import type { IconSrc, GetIcon, ComposedSpec, Expr, Leaf, Style, ThemeId } from '${PKG}/dist/engine.js';`,
        // 引擎入口也要有取图的那层 —— 浏览器/Worker 用它,不用碰主入口
        `import { IconSource as EngineIconSource, httpTransport as engineHttpTransport } from '${PKG}/dist/engine.js';`,
        `import type { IconTransport as EngineIconTransport, IconSourceOptions as EngineIconSourceOptions } from '${PKG}/dist/engine.js';`,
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
        // STYLE_BY_ID 是 Map —— `.get()` 得能用(类型声明对了才编译得过)
        `export declare const m: Style | null;`,
        `export const n = STYLE_BY_ID.get('macaron');`,
        `export const o = STYLES.length;`,
        `export declare function p(x: GetIcon): Promise<string>;`,
        `export declare function q(): Promise<string>;`,
        `export const r = renderExpr;`,
        `export const s = renderDraw;`,
        // ---- 形状也要钉住 ----
        // ComposedSpec.base:运行时一直有,声明漏了站点就报类型错
        `export declare function t(spec: ComposedSpec): string;`,
        `export const u = (spec: ComposedSpec) => spec.base + spec.kind + spec.params.toString();`,
        // 引擎入口的 IconSource/httpTransport 真的能用
        `export declare const v: EngineIconSource;`,
        `export declare const w: EngineIconTransport;`,
        `export declare const x: EngineIconSourceOptions;`,
        `export const y = engineHttpTransport('/iconbase', fetch);`,
        `export declare const z: InstanceType<typeof EngineIconSource>;`,
        `export const aa = new EngineIconSource({ transport: async (id: string) => '<svg/>' });`,
        `export const bb = awaitEngineGet(EngineIconSource);`,
        `function awaitEngineGet(C: typeof EngineIconSource) { return C; }`,
        '',
      ].join('\n'),
    );
    await writeFile(
      join(dir, 'tsconfig.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            strict: true,
            skipLibCheck: false,
            noEmit: true,
            types: [],
          },
          files: ['check.ts'],
        },
        null,
        2,
      ),
    );
    // tsc 在仓库的 node_modules 里 —— 用它,不要引新依赖
    const tsc = join(HERE, '..', '..', '..', 'node_modules', '.bin', 'tsc');
    try {
      await run(tsc, ['-p', dir], { cwd: dir });
    } catch (err) {
      console.error('生成的 .d.ts 解析不过 —— 这次构建是坏的:\n');
      console.error(String(err.stdout || err.stderr || err.message));
      process.exit(1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- 声明与运行时对得上吗 ----
//
// 为什么要有:手写的 .d.ts 与运行时的导出**曾经**对不上,而且是两种方向:
//   - 运行时**有**、声明里没有(ComposedSpec.base、parseExpr/compileExpr/
//     hasOperator)⇒ TS 用户 import 不到,或者类型少字段
//   - 声明里**有**、运行时没有(fnv1a/keyOfUrl/paxPathOf/splitId)
//     ⇒ **类型检查过得去,运行时才炸**(`fnv1a is not a function`)
//     —— 最阴的一种:编译绿了,上线才报错。
//
// ⇒ 每次构建都核一遍:两边的导出名字**必须**一致。
//
// ⚠️ 只比**值**的导出(函数/类/常量)——
// 类型导出(interface/type)编译后不存在,比不了。
{
  const { readFile } = await import('node:fs/promises');
  const bad = [];
  for (const [dtsName, mjsName] of [
    ['engine.d.ts', 'engine.mjs'],
    ['index.d.ts', 'index.mjs'],
  ]) {
    const dts = await readFile(join(OUT, dtsName), 'utf8');
    const runtime = Object.keys(await import(`file://${join(OUT, mjsName)}`));
    const declared = new Set(
      [...dts.matchAll(/export declare (?:function|const|class) (\w+)/g)].map((m) => m[1]),
    );
    // 运行时有的,声明里也要有
    for (const name of runtime) {
      if (!declared.has(name)) bad.push(`${dtsName}: 运行时导出了 ${name},声明里没有`);
    }
    // 声明里有的,运行时也要有(否则 TS 放行、运行时炸)
    for (const name of declared) {
      if (!runtime.includes(name)) bad.push(`${dtsName}: 声明里有 ${name},运行时没有`);
    }
  }
  if (bad.length) {
    console.error('声明与运行时对不上 —— 这次构建是坏的:\n');
    for (const b of bad) console.error('  ' + b);
    process.exit(1);
  }
}

console.log('build: dist/cli.mjs  dist/index.mjs  dist/engine.mjs  dist/index.d.ts  dist/engine.d.ts');
