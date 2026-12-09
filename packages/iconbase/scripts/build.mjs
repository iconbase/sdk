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
export interface IconbaseOptions { release?: string }
export interface ComposeParams {
  icon?: string; icons?: string; text?: string; in?: string;
  rl?: string; ll?: string; ru?: string; lu?: string; c?: string;
  layout?: string; d?: number | string; ink?: string;
  scale?: number | string; px?: number | string; theme?: string;
}
export declare class Iconbase {
  release: Release;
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

console.log('build: dist/cli.mjs  dist/index.mjs  dist/index.d.ts');
