// iconbase —— 架构图图标库的库 API。
//
// 数据从数据仓的 release 取(固定链接),合成在**本地**算 ——
// 所以这个包不依赖站点活着,也不需要任何凭据。
//
//   import { search, get, compose } from 'iconbase';
//
//   const hits = await search('虚拟机');
//   const svg  = await compose('badge', { icon: 'infra:server', rl: 'x2' });
export {
  Release,
  RELEASE_BASE,
  untar,
  IconMissingError,
  fnv1a,
  keyOfUrl,
  paxPathOf,
  splitId,
} from './release.js';
export {
  IconSource,
  httpTransport,
  utf8Bytes,
  idToRelPath,
  IconFetchError,
  type IconTransport,
  type IconSourceOptions,
} from './data/source.js';
export { parseExpr, compileExpr, hasOperator } from './engine/expr.js';
export type { IconMeta, SearchHit } from './release.js';

import { Release, RELEASE_BASE, IconMissingError } from './release.js';
import { IconSource } from './data/source.js';
import { renderDraw, renderExpr, parseIconSvg } from './engine/index.js';
import { hasOperator } from './engine/expr.js';
import { termIcons, matchQuery } from './engine/match.mjs';
import { hydrate } from './engine/id.mjs';

export interface IconbaseOptions {
  /** release 基址;默认 latest release 的固定链接 */
  release?: string;
  /** 同时取几枚(默认 16) */
  concurrency?: number;
  /** 取图缓存多少 **UTF-8 字节**(默认 4 MB);0 = 不缓存 */
  cacheBytes?: number;
}

export interface ComposeParams {
  icon?: string;
  icons?: string;
  text?: string;
  in?: string;
  rl?: string;
  ll?: string;
  ru?: string;
  lu?: string;
  c?: string;
  layout?: string;
  d?: number | string;
  ink?: string;
  scale?: number | string;
  px?: number | string;
  theme?: string;
}

export class Iconbase {
  release: Release;
  /** 取图的那一层 —— 缓存与并发都在这里 */
  source: IconSource;

  constructor(opts: IconbaseOptions = {}) {
    this.release = new Release(opts.release || RELEASE_BASE);
    this.source = new IconSource({
      // 命令行的数据源是 release(解包后本地读)
      //
      // ⚠️ 只有「release 里没有这一枚」才算没有(记成 null);
      // 网络断了、服务器 500 那些**原样往上抛** —— 否则用户网络抖一下,
      // 就会被告知「这枚图标不存在,去首页查 id:」⇒ 把人引到完全错误的方向。
      transport: async (id: string) => {
        try {
          return await this.release.icon(id);
        } catch (err) {
          if (err instanceof IconMissingError) return null;
          throw err;
        }
      },
      concurrency: opts.concurrency,
      cacheBytes: opts.cacheBytes,
    });
  }

  /** 搜图标 —— 索引 + 名字表 + 语义表,本地筛 */
  async search(query: string, limit = 20): Promise<any[]> {
    const q = String(query || '').trim();
    if (!q) return [];
    const [index, names, concepts, search] = await Promise.all([
      this.release.index(),
      this.release.names(),
      this.release.concepts(),
      this.release.searchIndex(),
    ]);
    const ctx = {
      zh: new Map(Object.entries(names as Record<string, string>)),
      vocab: new Map(Object.entries(concepts.alias || {})),
      concept: new Map(Object.entries(concepts.concept || {})),
      conceptIds: new Map(Object.entries(concepts.conceptIds || {})),
      conceptZh: new Map(Object.entries(concepts.conceptZh || {})),
      kw: new Map(Object.entries(concepts.kw || {}).map(([id, v]: any) => [id, v.k || []])),
      cats: index.cats || [],
    };
    const hits: any[] = [];
    for (const raw of search.icons || []) {
      const m: any = hydrate({ ...raw });
      if (!matchQuery(m, q, ctx)) continue;
      const zh = (names as any)[m.id] || '';
      const concept = ctx.concept.get(m.id) || '';
      const sibs = (ctx.conceptIds.get(concept) || []).filter((x: string) => x !== m.id);
      hits.push({
        id: m.id,
        cat: m.id.split(':')[0].split('/')[0],
        zh,
        descEn: m.descEn,
        concept,
        siblings: sibs,
      });
    }
    const term = termIcons(q, (search.icons || []).map((raw: any) => hydrate({ ...raw })), ctx, limit);
    const rank = new Map(term.map((m: any, i: number) => [m.id, i]));
    // 同分按 id 排 —— 用码值顺序,不用 localeCompare(那跟语言环境走,两边会不一致)
    hits.sort(
      (a: any, b: any) =>
        (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return hits.slice(0, limit);
  }

  /** 一枚图标的 SVG 原文 —— id 是表达式就合成出来 */
  async get(id: string): Promise<string> {
    if (hasOperator(id)) return this.draw(id);
    const svg = await this.source.get(id);
    // 取不到就让它按老样子报错(Rust 那份也报同一个)⇒ 两边的输出仍然一致
    //
    // ⚠️ `source.get` 只在「这一枚没有」时返回 null;传输炸了的话
    // 它已经把错抛上来了(`IconFetchError`)⇒ 这里不会执行到。
    if (!svg) return this.release.icon(id);
    return svg;
  }

  /**
   * 合成表达式 → SVG。
   *
   *   await ib.draw('infra:server^2');              右上角标「2」
   *   await ib.draw('frame:whiteboard{你好}');      文字进框里
   *   await ib.draw('infra:server--aws:ec2');       左右
   *
   * 规格在 iconbase/sdk 的 spec/compose.md。
   */
  async draw(expr: string): Promise<string> {
    const getIcon = async (id: string) => {
      const svg = await this.source.get(id);
      return svg ? parseIconSvg(svg) : null;
    };
    return renderExpr(expr, getIcon);
  }

  /** 取图标(给内嵌用):id → data URI */
  async icons(ids: string | string[]): Promise<Record<string, string>> {
    const list = (Array.isArray(ids) ? ids : String(ids).split(','))
      .map((s) => s.trim())
      .filter(Boolean)
      .sort(); // 排一下 —— 两边(Rust 与 JS)出来的顺序要一样
    const out: Record<string, string> = {};
    // 一次取完(并发有上限)—— 串行地一枚一枚取,300 枚要 47 秒
    const got = await this.source.getMany(list);
    for (const id of list) {
      let svg = got.get(id);
      // 取不到 = 报错(跟以前一样,Rust 那份也是报错)⇒ 不要改成「跳过」
      //
      // ⚠️ 这里**要把 release.icon 的返回值用起来**:以前写成
      //   `if (!svg) await this.release.icon(id);` —— 那个 await 的结果被丢了,
      //   `svg` 还是 null ⇒ 下一行 `Buffer.from(null)` 崩(TypeError)。
      //   第一次取失败(网络抖)、重试成功时就会走到这里。
      //   ⇒ 用它的返回值:取到了就是那一枚,取不到就让它把错抛出来。
      if (!svg) svg = await this.release.icon(id);
      out[id] = `data:image/svg+xml;base64,${Buffer.from(svg as string, 'utf8').toString('base64')}`;
    }
    return out;
  }

  /** 合成一枚 —— 本地算 */
  async compose(kind: string, params: ComposeParams = {}): Promise<string> {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
    }
    const getIcon = async (id: string) => {
      const svg = await this.source.get(id);
      return svg ? parseIconSvg(svg) : null;
    };
    return renderDraw(kind, p, getIcon);
  }

  /** 分类与每类多少枚 */
  async index(): Promise<any> {
    return this.release.index();
  }
}

const DEFAULT = new Iconbase();

/** 搜图标(用默认的 release) */
export const search = (query: string, limit = 20) => DEFAULT.search(query, limit);
/** 一枚图标的 SVG 原文 */
export const get = (id: string) => DEFAULT.get(id);
/** 取图标 → data URI */
export const icons = (ids: string | string[]) => DEFAULT.icons(ids);
/** 合成一枚(老的:kind + 参数) */
export const compose = (kind: string, params?: ComposeParams) => DEFAULT.compose(kind, params);
/** 合成表达式 → SVG(新的主导写法) */
export const draw = (expr: string) => DEFAULT.draw(expr);
/** 分类索引 */
export const index = () => DEFAULT.index();
