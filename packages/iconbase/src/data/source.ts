/**
 * 取图的那一层 —— **Worker 与命令行共用一套策略**。
 *
 * ⚠️ **浏览器那份还没接上** —— 站点的 `webapp/compose-local.js` 现在
 * **自己写了一套** Map + fetch:没有字节预算、没有 in-flight 去重。
 * ⇒ 策略住在这里、**Worker 已经接了**(它用 `IconSource`),
 * **浏览器那份还是另一套** ⇒ 两边的取图行为还不一样。
 * 浏览器那边接过来是**站点的活**(service 仓),不是这个仓的活。
 * ⇒ 那一半做完之前,别把这句「三处共用」当真的。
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

// ⚠️ 写成 `../id.ts` 而不是 `../id.js` ——
//   测试从 `src/` 直接引这个文件(node 原生剥类型),node **不会**把
//   `.js` 改写成 `.ts`(那是 tsc 的规矩,node 没有)
//   ⇒ 写 `.js` 的话 `node --test` 直接 ERR_MODULE_NOT_FOUND。
//   同仓的 safe.ts 也是这么写的 —— 两处保持一致。
import { splitId } from '../id.ts';

/** 取一枚图标的源文件(SVG 文本);没有就 null */
export type IconTransport = (id: string) => Promise<string | null>;

export interface IconSourceOptions {
  /** 怎么取一枚 —— 各环境自己实现 */
  transport: IconTransport;
  /** 同时取几枚(默认 16) */
  concurrency?: number;
  /** 缓存多少 **UTF-8 字节**(默认 4 MB);0 = 不缓存 */
  cacheBytes?: number;
}

interface CacheEntry {
  text: string;
  bytes: number;
}

/**
 * 字符串的 **UTF-8 字节数**。
 *
 * 为什么不能用 `text.length`:那是 UTF-16 的**码元数** —— 中文一个字符算 1,
 * 实际在 UTF-8 里是 3 个字节 ⇒ 缓存会比预算多占三倍(实测差 3.6%,中文多时更多)。
 * 字段叫 `cacheBytes`、文档说「按字节封顶」⇒ 得真的是字节。
 *
 * `TextEncoder` 在 node 与浏览器里都有(ES2017 起是全局的)—— 不引新依赖。
 */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * 「取的时候炸了」—— 与「这一枚没有」**是两回事**。
 *
 * 为什么要有这个类型:传输层有两种截然不同的结果:
 *   - 返回 null      ⇒ 那一枚**没有**(404 之类)
 *   - 抛错(网络断了、服务器 500)⇒ **取不到**
 * 以前两者都被 `catch { text = null }` 吞成 null ⇒ 引擎收到 null,
 * 报的是「找不到图标 X —— 去首页查 id:」⇒
 * 用户网络抖一下,却被告知这枚图标不存在,还附了个让他去查的链接 ——
 * 把人引到完全错误的方向。
 *
 * ⇒ 传输的错**原样往上抛**,由调用方决定怎么报。
 */
export class IconFetchError extends Error {
  /** 是哪一枚取失败 */
  readonly id: string;
  constructor(id: string, cause: unknown) {
    // 消息**照抄原来那个错** —— 传输层已经说了「取不到 <地址> —— <原因>」,
    // 再包一层只会把两边的输出弄得不一致(Rust 那份直接报原来那个错)。
    // 这一层只负责**标出是哪一枚**,以及让调用方能认出「这是取失败,不是没有」。
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'IconFetchError';
    this.id = id;
    // 原来那个错留在 cause 里 —— 调用方要细节可以看
    (this as any).cause = cause;
  }
}

export class IconSource {
  private readonly transport: IconTransport;
  private readonly concurrency: number;
  private readonly cacheBytes: number;
  /** id → 源文件。Map 保持插入序 ⇒ 第一个就是最久没用的 */
  private readonly cache = new Map<string, CacheEntry>();
  private cachedBytes = 0;
  /**
   * 正在进行中的取图 —— id → 那个 Promise。
   *
   * 为什么要有:缓存只挡「已经取过」的,不挡「正在取」的 ⇒
   * `Promise.all([get('a'), get('a'), get('a')])` 会把传输调三次
   * (同一时刻同一枚,取一次就够)。
   */
  private readonly inflight = new Map<string, Promise<string | null>>();

  constructor(opts: IconSourceOptions) {
    this.transport = opts.transport;
    this.concurrency = Math.max(1, opts.concurrency ?? 16);
    this.cacheBytes = Math.max(0, opts.cacheBytes ?? 4 * 1024 * 1024);
  }

  /**
   * 取一枚 —— 缓存里没有才去取。
   *
   * 返回 null = **这一枚没有**;传输层抛错 = **取的时候炸了**(原样往上抛,
   * 见 `IconFetchError` 的说明)—— 这两件事不能混。
   */
  async get(id: string): Promise<string | null> {
    const hit = this.cache.get(id);
    if (hit) {
      // 命中就挪到末尾 ⇒ 淘汰时先淘汰最久没用的
      this.cache.delete(id);
      this.cache.set(id, hit);
      return hit.text;
    }
    // 正在进行中的那一次 —— 同一枚别取两遍
    const inflight = this.inflight.get(id);
    if (inflight) return inflight;
    const p = this.fetchOne(id);
    this.inflight.set(id, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(id);
    }
  }

  /** 真去取 —— 传输的错原样抛(「没有」与「取失败」要分得开) */
  private async fetchOne(id: string): Promise<string | null> {
    let text: string | null;
    try {
      text = await this.transport(id);
    } catch (err) {
      // 网络断了之类 —— 不是「这枚图标没有」
      throw new IconFetchError(id, err);
    }
    if (text !== null && this.cacheBytes > 0) this.put(id, text);
    return text;
  }

  /**
   * 取一批 —— 去重、并发有上限、结果按传入顺序。
   *
   * 重复的 id 只取一次(调用方常把同一个 id 拼进多个配方里)。
   *
   * ⚠️ **顺序 = 传入顺序** —— 文档这么写,调用方也这么依赖
   * (把结果跟自己那份 id 列表对起来)。缓存命中的与现取的混在一起时,
   * 必须按传入的次序摆回去 —— 不能「缓存里的先堆上去」。
   *
   * 传输层炸了的那些**不**记成 null(那是「没有」)—— 整批一起炸,
   * 由调用方决定怎么报(否则又变成「这枚图标没有」了)。
   */
  async getMany(ids: string[]): Promise<Map<string, string | null>> {
    // 结果按传入顺序摆 —— 先把位置记下来,取完再按位置填回去
    const order: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      order.push(id);
    }
    // 缓存里有的直接用,不进队列
    // ⚠️ **命中也要刷新顺序**(delete + set 挪到末尾)—— 不然 `getMany` 走的是 FIFO,
    //   而 Worker 的取图主路径**全走 getMany** ⇒ 「淘汰最久没用的」实际是「最久插入的」。
    const queue: string[] = [];
    const cached = new Map<string, string>();
    for (const id of order) {
      const hit = this.cache.get(id);
      if (hit) {
        cached.set(id, hit.text);
        this.cache.delete(id);
        this.cache.set(id, hit);
      } else queue.push(id);
    }
    // 剩下的并发取
    const fetched = new Map<string, string | null>();
    let cursor = 0;
    const workers = Array.from({ length: Math.min(this.concurrency, queue.length) }, async () => {
      while (cursor < queue.length) {
        const id = queue[cursor++] as string;
        fetched.set(id, await this.get(id));
      }
    });
    await Promise.all(workers);
    // 按传入顺序摆好 —— 缓存命中的与现取的混在一起也是这个次序
    const out = new Map<string, string | null>();
    for (const id of order) {
      if (cached.has(id)) out.set(id, cached.get(id) as string);
      else out.set(id, fetched.get(id) ?? null);
    }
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
    // 按 **UTF-8 字节数**算,不是 `text.length` —— 那是 UTF-16 的码元数
    // (中文一个字符 3 个字节,`length` 只算 1 ⇒ 缓存比预算多占三倍;
    // 字段叫 cacheBytes、文档说「按字节封顶」,那就得真的是字节)
    const bytes = utf8Bytes(text);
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
 * 图标的静态路径是 `i/<分类>/<概念>.svg`。
 *
 * ⚠️ 版本化的 id(`infra/v0:server`)里的 `v0` **不是路径的一段** ——
 * 它只是版本号 ⇒ 路径是 `i/infra/server.svg`,不是 `i/infra/v0/server.svg`。
 * 拆法照 `src/id.ts` 的 `splitId`(release 那份取图标用的是同一套规矩)。
 *
 * **id 是外面来的** —— 里面带 `..` 的话,拼出来的地址就跳出基址了:
 * `new URL()` 会把 `..` 归一化,`a:b/../../etc` 变成 `<基址>/etc.svg`
 * (主机不变,但同 origin 内的路径是任意的)。所以 `..` 与多余的 `/` 一律不认。
 */
export function httpTransport(
  base: string,
  fetchImpl: (url: string, init?: any) => Promise<{ ok: boolean; text(): Promise<string> }>,
): IconTransport {
  const root = base.replace(/\/$/, '');
  return async (id: string) => {
    const rel = idToRelPath(id);
    if (!rel) return null; // 不认的 id —— 宁可不取,不要取到别处去
    const res = await fetchImpl(`${root}/i/${rel}.svg`);
    if (!res.ok) return null;
    return res.text();
  };
}

/**
 * id → 相对路径(`<分类>/<概念>`)。
 *
 * ⚠️ **三处必须一致**:
 *   - 这里(拼静态路径)
 *   - `src/id.ts` 的 `splitId`(release 那份取图标时拆分类与概念)
 *   - Rust 那边:`crates/iconbase/src/release.rs` 的 `split_id`
 * 改了这里就要看着那两处 —— 版本化的 id 少一层、多一层,取不到东西。
 *
 * 挡掉的:`..` 段、多余的 `/`、空白、控制字符、**`?` 与 `#`**。
 * 规矩照 engine/expr.ts 里的 FORBIDDEN —— 那里已经挡了 `/` 与空白,
 * 这里是同一个思路:表达式/路径里不该有的东西,一样不许有。
 *
 * ⚠️ **`?` 与 `#` 为什么也要挡**:
 * 那两个在 URL 里各有各的意思 —— `?` 后面是查询串,`#` 后面是片段。
 * 拼地址时它们**不编码**(这里拼的是路径,不是 query)⇒
 * `"a:b?ids=x"` 会变成 `/i/a/b?ids=x.svg` ⇒
 * 实际请求的是 `/i/a/b`(查询串是 `ids=x.svg`)⇒ **取到的东西不是你要的那个**
 * (少了 `.svg` 后缀,查询串也被改了)。
 * 那不是穿越(主机不变)⇒ 但「我以为取的是 A,其实取的是 B」一样是 bug ⇒ 一律不认。
 */
export function idToRelPath(id: string): string | null {
  const s = String(id || '');
  if (!s) return null;
  // `?` 与 `#` —— 在 URL 里各有各的意思(查询串 / 片段)
  // ⇒ 拼进路径会把「取哪一个」改掉 ⇒ 不认
  if (/[?#]/.test(s)) return null;
  // 空白与控制字符 —— URL 里要编码,路径里也不该有
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return null;
  // 原样的 id 里不许有 `..` 段(挡路径穿越)也不许有空段(挡 `a//b`)
  //
  // ⚠️ **挡的是原样的 id,不是 splitId 的结果** —— 这两件事不一样:
  // `splitId('a:b/../../etc')` 只取最后一段,给出 `{cat:'a', concept:'etc'}`
  // ⇒ 那些 `..` 段**被它悄悄吞掉了**,拼出来是 `a/etc`。
  // 拼出来的路径本身是安全的(跳不出基址),但一个畸形 id 被**改写成另一个
  // 合法 id** 去取 —— 那是「我以为取的是 A,其实取的是 B」⇒ 不认。
  //
  // 分类那一段**允许**带一层斜杠 —— 版本化的 id(`infra/v0:server`)就是
  // `infra` 后面跟 `/v0` ⇒ 那一个斜杠是版本号那一层,不是多余的。
  for (const seg of s.split('/')) {
    if (seg === '..') return null; // 路径穿越 —— 一律不认
    if (seg === '') return null; // 空段(`//`、首尾的斜杠)
  }
  // 分类与概念 —— 跟 `src/id.ts` 的 splitId 同一套规矩
  //
  // ⚠️ 多层斜杠的 id(`a/b/c:x`)拆出来的分类是 `a/b`(JS 取**最后一个** `/` 之前)
  // —— Rust 那边取第一个 `/` 之后的 `a`。那是早有的分歧,两边都安全
  // (都没有 `..` 落到缓存外面),只是消息不同 ⇒ 这里照旧,不要顺手改。
  const { cat, concept } = splitId(s);
  if (!cat || !concept) return null;
  // 每一段都得是正常的名字
  for (const seg of [cat, concept]) {
    if (!seg || seg === '.' || seg === '..') return null;
  }
  return `${cat}/${concept}`;
}

