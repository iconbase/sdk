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
  `export declare class Release {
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
export interface IconbaseOptions { release?: string; concurrency?: number; cacheBytes?: number }
/** 取一枚图标的源文件(SVG 文本);没有就 null */
export type IconTransport = (id: string) => Promise<string | null>;
export interface IconSourceOptions {
  transport: IconTransport;
  concurrency?: number;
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
export declare const STYLES: any;
export declare const STYLE_BY_ID: Record<string, any>;
export declare function styleOf(id: string): any;
export declare function styleFromParams(p: URLSearchParams): any;
export declare function restyleBody(body: string, style: any): string;
export declare function remapColor(c: string, style: any): string;
export declare function parseIconSvg(text: string): IconSrc | null;
export declare function textW(s: string, fs: number): number;
export declare function extractPrimary(body: string): string | null;
export declare const KINDS: readonly string[];
export declare function renderExpr(src: string, getIcon: GetIcon, p?: URLSearchParams): Promise<string>;
export declare function renderDraw(kind: string, p: URLSearchParams, getIcon: GetIcon): Promise<string>;
export declare function parseComposedId(id: string): ComposedSpec | null;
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
}
export type GetIcon = (id: string) => Promise<IconSrc | null>;
export interface ComposedSpec { kind: string; params: URLSearchParams }
export type { Expr, Leaf, Style, ThemeId } from './engine/index.js';
`,
);

console.log('build: dist/cli.mjs  dist/index.mjs  dist/engine.mjs  dist/index.d.ts  dist/engine.d.ts');
