/**
 * 取图的那一层 —— 前端、Worker、命令行**共用一套策略**。
 *
 * 各环境的数据源不同(浏览器走 CDN、Worker 走自己的静态资源、命令行走 release),
 * 所以**传输**是注入的;但**策略**是共用的,而且只有这一份:
 *
 * - **同时取几枚** —— 串行地取 300 枚要 47 秒,并发 32 路只要 3 秒
 * - **取过一次就不再来** —— 缓存按字节封顶,超了淘汰最久没用的
 * - **同一批里重复的只取一次**
 *
 * 这层以前是三份各写各的:浏览器那份(`compose-local.js`)有并发与缓存 ✓,
 * Worker 那份(`/api/icons.json`)是串行且不缓存 ✗ ⇒ 慢的是它。
 * 现在策略住在这里,谁接谁对。
 */

/** 取一枚图标的源文件(SVG 文本);没有就 null */
export type IconTransport = (id: string) => Promise<string | null>;

export interface IconSourceOptions {
  /** 怎么取一枚 —— 各环境自己实现 */
  transport: IconTransport;
  /** 同时取几枚(默认 16) */
  concurrency?: number;
  /** 缓存多少字节(默认 4 MB);0 = 不缓存 */
  cacheBytes?: number;
}

interface CacheEntry {
  text: string;
  bytes: number;
}

export class IconSource {
  private readonly transport: IconTransport;
  private readonly concurrency: number;
  private readonly cacheBytes: number;
  /** id → 源文件。Map 保持插入序 ⇒ 第一个就是最久没用的 */
  private readonly cache = new Map<string, CacheEntry>();
  private cachedBytes = 0;

  constructor(opts: IconSourceOptions) {
    this.transport = opts.transport;
    this.concurrency = Math.max(1, opts.concurrency ?? 16);
    this.cacheBytes = Math.max(0, opts.cacheBytes ?? 4 * 1024 * 1024);
  }

  /** 取一枚 —— 缓存里没有才去取 */
  async get(id: string): Promise<string | null> {
    const hit = this.cache.get(id);
    if (hit) {
      // 命中就挪到末尾 ⇒ 淘汰时先淘汰最久没用的
      this.cache.delete(id);
      this.cache.set(id, hit);
      return hit.text;
    }
    let text: string | null = null;
    try {
      text = await this.transport(id);
    } catch {
      text = null; // 取不到就是取不到,不当异常抛
    }
    if (text !== null && this.cacheBytes > 0) this.put(id, text);
    return text;
  }

  /**
   * 取一批 —— 去重、并发有上限、结果按传入顺序。
   *
   * 重复的 id 只取一次(调用方常把同一个 id 拼进多个配方里)。
   */
  async getMany(ids: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    const queue: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (this.cache.has(id)) continue; // 缓存里的直接给
      queue.push(id);
    }
    // 缓存里有的先填上
    for (const id of seen) {
      const hit = this.cache.get(id);
      if (hit) out.set(id, hit.text);
    }
    // 剩下的并发取
    let cursor = 0;
    const workers = Array.from({ length: Math.min(this.concurrency, queue.length) }, async () => {
      while (cursor < queue.length) {
        const id = queue[cursor++] as string;
        out.set(id, await this.get(id));
      }
    });
    await Promise.all(workers);
    return out;
  }

  /** 缓存里现在有多少字 */
  get cachedSize(): number {
    return this.cachedBytes;
  }

  /** 清掉缓存 */
  clear(): void {
    this.cache.clear();
    this.cachedBytes = 0;
  }

  private put(id: string, text: string): void {
    const bytes = text.length;
    if (bytes > this.cacheBytes) return; // 一枚就超预算的,别进缓存
    this.cache.set(id, { text, bytes });
    this.cachedBytes += bytes;
    while (this.cachedBytes > this.cacheBytes && this.cache.size > 1) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      const entry = this.cache.get(oldest.value);
      this.cache.delete(oldest.value);
      this.cachedBytes -= entry?.bytes ?? 0;
    }
  }
}

/**
 * 从一个「按 URL 取」的能力造出传输 —— 浏览器与 Worker 都能用。
 *
 *   const src = new IconSource({
 *     transport: httpTransport('/iconbase', fetch),
 *   });
 *
 * 图标的静态路径是 `i/<分类>/<概念>.svg`(`:` 换成 `/`)。
 */
export function httpTransport(
  base: string,
  fetchImpl: (url: string, init?: any) => Promise<{ ok: boolean; text(): Promise<string> }>,
): IconTransport {
  const root = base.replace(/\/$/, '');
  return async (id: string) => {
    const res = await fetchImpl(`${root}/i/${id.replace(':', '/')}.svg`);
    if (!res.ok) return null;
    return res.text();
  };
}
