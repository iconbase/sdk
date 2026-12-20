// release 客户端 —— 数据从数据仓的 release 取,不依赖站点。
//
// 数据仓是资源库,资源库发版本。release 的资产用**固定链接**取:
//   https://github.com/iconbase/iconbase/releases/latest/download/<资产名>
// 那个 302 是 CDN 化的 —— **一次 API 都不用调**,所以没有限流问题。
//
// 缓存在 ~/.cache/iconbase/ —— 但**缓存是跟着 release 走的**,不是跟着工具:
//   ~/.cache/iconbase/<版本>/…        这一版 release 的资产
//   ~/.cache/iconbase/resolve.json   「基址 → 现在是哪一版」的记号
// 为什么:「latest」是动的,数据仓每次 push 都发一版。缓存要是按文件名存,
// 那工具会永远停在第一次拿到的那版 —— 库更新了,命令行还在给旧答案。
// 版本从 302 的 Location 里认(…/releases/download/<tag>/…);认不出就按基址的散列。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { MESSAGES, detectLang } from './i18n.mjs';
import { isSafeRelPath, safeJoin, isSafeKey } from './safe.ts';
// ⚠️ 写成 `./id.ts` 而不是 `./id.js` ——
//   测试是从 `src/` 直接引这个文件的(node 原生剥类型),node **不会**把
//   `./id.js` 改写成 `./id.ts`(那是 tsc 的规矩,node 没有)。
//   ⇒ 写 `.js` 的话,`node --test` 直接 ERR_MODULE_NOT_FOUND。
//   同目录的 safe.ts 也是这么写的 —— 两处保持一致。
import { splitId } from './id.ts';

export const RELEASE_BASE =
  process.env.ICONBASE_RELEASE || 'https://github.com/iconbase/iconbase/releases/latest/download';

const CACHE = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'iconbase');

/** 探针:取哪一个资产都无所谓,只要看它最后落到哪一版 */
const PROBE = 'index.json';

/** 多久重新认一次版本(秒)。认一次是一次网络往返,所以别太勤 */
const TTL_DEFAULT = 21600; // 6 小时

// ---- 大小上限 ----
//
// release 里的东西是**别人给的**。一个 50 KB 的 tarball 能解开成 50 MB
// (1000:1 的压缩比很平常)—— 没有上限的话,一个小文件就能把进程撑爆。
//
// 两道闸:
//   下载按**字节**算(压缩后的体积)—— 太大就不收
//   解开按**输出大小**算(解压后的体积)—— 这才是真正会吃内存的那一头
//
// 数字怎么定的:真数据里最大的资产是 search-index.json(约 1.6 MB),
// 最大的单枚图标 214 KB,一整个库的图标解开大约 60 MB。
// ⇒ 下载 64 MB、解开 256 MB:比真的宽裕得多,又挡得住解压炸弹。
export const MAX_DOWNLOAD = 64 * 1024 * 1024;
export const MAX_UNPACK = 256 * 1024 * 1024;

const ttlSeconds = (): number => {
  const v = Number(process.env.ICONBASE_CACHE_TTL);
  return Number.isFinite(v) && v >= 0 ? v : TTL_DEFAULT;
};

/** FNV-1a 32 位 —— 认不出版本时按基址算个键。Rust 那边算出来要一样 */
export const fnv1a = (s: string): string => {
  let h = 2166136261 >>> 0;
  for (const b of Buffer.from(s, 'utf8')) {
    h ^= b;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};

/** 从地址里认版本:…/releases/download/<tag>/… 与 …/releases/tag/<tag>/… */
export const keyOfUrl = (url: string): string | null => {
  const segs = String(url || '').split('/');
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i] === 'download' || segs[i] === 'tag') return segs[i + 1] || null;
  }
  return null;
};

/**
 * id → 分类与概念。
 *
 * 这份实现在 `src/id.ts` —— 因为拼静态路径的那一层(`data/source.ts`)
 * 也要用同一套规矩,两处各写各的早晚会岔开。
 * 这里再导出一次,是为了不破坏 `from '.../release.js'` 的老用法。
 */
export { splitId };

// ---- tar 的最小实现:只读普通文件 ----
const BLOCK = 512;

/** macOS 留下的那些(资源叉的伴生文件)不是图标 */
const isJunk = (name: string): boolean => {
  if (name.startsWith('__MACOSX/')) return true;
  const base = name.slice(name.lastIndexOf('/') + 1);
  return base.startsWith('._');
};

/**
 * 解压 —— 但**有上限**。
 *
 * 为什么:压缩比 1000:1 很平常(50 MB 的内容能压成 50 KB),
 * 没有上限的话一个小 tarball 就能把进程撑爆(OOM)。
 * `maxOutputLength` 是 node 自己给的闸:超了就抛,不会先把内存吃满。
 */
const gunzipLimited = (input: Buffer): Buffer => {
  try {
    return zlib.gunzipSync(input, { maxOutputLength: MAX_UNPACK });
  } catch (err: any) {
    if (err && /maxOutputLength|Cannot create a Buffer larger/i.test(String(err.message))) {
      throw new Error(`解压后的东西太大了(上限 ${MAX_UNPACK} 字节)`);
    }
    throw err;
  }
};

/**
 * 读正文,但**不读超过上限那么多**。
 *
 * `arrayBuffer()` 会一口气把整个正文读进内存 —— 服务器说多大就多大。
 * 这里边读边数,超了就停(连接也就断了)。
 */
const readLimited = async (res: Response, max: number): Promise<Buffer> => {
  const body = res.body;
  // 没有流(老一点的运行时)—— 退回到 arrayBuffer,至少 Content-Length 那道闸还在
  if (!body) return Buffer.from(await res.arrayBuffer());
  const reader = body.getReader();
  const parts: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new Error(`下载的东西太大了(超过 ${max} 字节)`);
    }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
};

export function untar(input: Buffer): Map<string, Buffer> {
  const buf = input[0] === 0x1f && input[1] === 0x8b ? gunzipLimited(input) : input;
  const out = new Map<string, Buffer>();
  let off = 0;
  let total = 0; // 已经收下的字节数 —— 也要有上限(见 MAX_UNPACK)
  let longName: string | null = null; // GNU 长名:名字太长时,单独一条记着
  let paxPath: string | null = null; // pax 长名:扩展头里的 path=
  while (off + BLOCK <= buf.length) {
    const head = buf.subarray(off, off + BLOCK);
    if (head.every((b) => b === 0)) break; // 空块 = 结尾
    const rawName = head.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = head.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = parseInt(head.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8) || 0;
    const type = String.fromCharCode(head[156]);
    off += BLOCK;
    if (type === 'L') {
      longName = buf.subarray(off, off + size).toString('utf8').replace(/\0.*$/, '');
      off += Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }
    if (type === 'x' || type === 'X' || type === 'g') {
      paxPath = paxPathOf(buf.subarray(off, off + size).toString('utf8')) ?? paxPath;
      off += Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }
    if (type === '0' || type === '\0' || type === '') {
      const name = paxPath || longName || (prefix ? `${prefix}/${rawName}` : rawName);
      longName = null;
      paxPath = null;
      // 名字是**包给的** —— `..` 与绝对路径一律不认(否则一拼就写到缓存外面去)
      if (!isJunk(name) && isSafeRelPath(name)) {
        total += size;
        // 解出来的总量也有上限 —— 免得一个包塞几百兆
        if (total > MAX_UNPACK) throw new Error(`解开的内容太大了(上限 ${MAX_UNPACK} 字节)`);
        out.set(name, buf.subarray(off, off + size));
      }
    }
    off += Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
}

/**
 * pax 扩展头里取 path= —— 记录长这样:"<长度> path=<值>\n",长度含自己。
 * macOS 的 tar 默认就是 pax 格式,名字长了会落到这里。
 */
export const paxPathOf = (body: string): string | null => {
  let p = 0;
  while (p < body.length) {
    const sp = body.indexOf(' ', p);
    if (sp < 0) break;
    const len = parseInt(body.slice(p, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const rec = body.slice(sp + 1, p + len - 1);
    const eq = rec.indexOf('=');
    if (eq >= 0 && rec.slice(0, eq) === 'path') return rec.slice(eq + 1);
    p += len;
  }
  return null;
}

export interface IconMeta {
  id: string;
  descEn: string;
  viewBox?: string;
}

export interface SearchHit {
  id: string;
  cat: string;
  zh: string;
  descEn: string;
  concept: string;
  siblings: string[];
}

interface Resolved {
  key: string;
  at: number;
}

/**
 * 「release 里没有这枚图标」—— 与「取的时候炸了」**是两回事**。
 *
 * 为什么要有这个类型:网络断了、服务器 500,跟「这一枚不存在」完全是两回事。
 * 以前两者都是普通 Error ⇒ 调用方分不开 ⇒ 用户网络抖一下,
 * 被告知「这枚图标不存在,去首页查 id:」—— 把人引到完全错误的方向。
 *
 * 与 Rust 那边的 `Error::Missing` 配对(见 crates/iconbase/src/release.rs)。
 */
export class IconMissingError extends Error {
  readonly id: string;
  constructor(id: string) {
    super(`release 里没有这枚图标:${id}`);
    this.name = 'IconMissingError';
    this.id = id;
  }
}

export class Release {
  base: string;
  private _key: string | null = null;
  private _index: any = null;
  private _names: any = null;
  private _concepts: any = null;
  private _search: any = null;
  /**
   * 正在进行中的分类包 —— 分类 → 那个 Promise。
   *
   * 为什么要有:并发取同一分类的 N 枚图标 ⇒ 同一个 tarball 下载解包 N 次
   * (串行时是 1 次 —— 落盘的记号(`.<分类>.stamp`)生效了)。
   */
  private readonly inflight = new Map<string, Promise<Map<string, Buffer>>>();

  constructor(base: string = RELEASE_BASE) {
    this.base = base.replace(/\/$/, '');
  }

  url(name: string): string {
    return `${this.base}/${name}`;
  }

  /**
   * 这一版 release 是哪一版 —— 缓存按它分目录。
   *
   * 先看记号(记号太旧就重新认);认不出来(出网不通)就用上次那版,
   * 免得离线时连缓存里的数据都读不到。
   */
  async resolve(): Promise<string> {
    if (this._key) return this._key;
    const file = path.join(CACHE, 'resolve.json');
    let map: Record<string, Resolved> = {};
    try {
      map = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch {}
    const hit = map[this.base];
    const ttl = ttlSeconds();
    const now = Date.now() / 1000;
    if (hit && ttl > 0 && now - hit.at < ttl && isSafeKey(hit.key)) {
      this._key = hit.key;
      return hit.key;
    }
    const hashKey = `h-${fnv1a(this.base)}`;
    let key: string;
    try {
      const tag = await this.probe();
      // 认出来的 tag 是**服务器给的** —— Location 里带 `../` 的话,key 就是 `..`
      // ⇒ 缓存目录高出一层,写盘就跑到缓存根外面了。认不出的就按散列。
      key = tag && isSafeKey(tag) ? tag : hashKey;
      map[this.base] = { key, at: now };
      await fs.promises.mkdir(CACHE, { recursive: true });
      await fs.promises.writeFile(file, JSON.stringify(map));
    } catch {
      // 连不上:用上次认的那版(没有就按散列 —— 取资产时会报「取不到」)
      key = hit && isSafeKey(hit.key) ? hit.key : hashKey;
    }
    this._key = key;
    return key;
  }

  /** 探一次:看基址最后落到哪一版(HEAD —— 不要正文)。认不出版本就是 null */
  private async probe(): Promise<string | null> {
    const res = await fetch(this.url(PROBE), {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(60_000),
    });
    const loc = res.headers.get('location');
    return loc ? keyOfUrl(loc) : null;
  }

  /**
   * 取一个地址,连不上就退避重试。
   *
   * 为什么要有重试:node 的 fetch(undici)默认 **connect 超时 10 秒**,
   * 从某些网络连 github.com 经常超过 —— 报 UND_ERR_CONNECT_TIMEOUT。
   * 那不是"没有这个资产",是网络慢;重试就好。
   */
  async fetch(url: string, tries = 4): Promise<Buffer> {
    let last: any;
    for (let i = 0; i < tries; i++) {
      if (i) await new Promise((r) => setTimeout(r, 500 * 2 ** i));
      try {
        const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300_000) });
        // 4xx 的消息照 Rust 那边的写法(`HTTP {码} {状态文本} —— {地址}`)
        // —— 两边的命令行输出要逐字节相同(对拍盯着)
        if (!res.ok) {
          const text = res.statusText || '';
          throw new Error(text ? `HTTP ${res.status} ${text} —— ${url}` : `HTTP ${res.status} —— ${url}`);
        }
        // 下载也有上限 —— 先看 Content-Length(有的话),再按实际读的字节数卡一道
        const len = Number(res.headers.get('content-length') || '0');
        if (Number.isFinite(len) && len > MAX_DOWNLOAD) {
          throw new Error(`下载的东西太大了(${len} 字节,上限 ${MAX_DOWNLOAD})`);
        }
        return await readLimited(res, MAX_DOWNLOAD);
      } catch (err: any) {
        last = err;
        if (/HTTP 4\d\d/.test(String(err.message))) throw err; // 4xx 不是网络问题
      }
    }
    throw new Error(MESSAGES[detectLang()].cannotFetch(url, String(last?.message || last)));
  }

  /** 取一个资产(字节),带缓存 */
  async asset(name: string): Promise<Buffer> {
    const key = await this.resolve();
    // 名字里带 `..` 的话,拼出来就跑到缓存目录外面了 —— 不认
    const file = safeJoin(path.join(CACHE, key), name);
    if (!file) throw new Error(`资产名不合法:${name}`);
    try {
      return await fs.promises.readFile(file);
    } catch {}
    const buf = await this.fetch(this.url(name));
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, buf);
    return buf;
  }

  async json<T = any>(name: string): Promise<T> {
    return JSON.parse((await this.asset(name)).toString('utf8')) as T;
  }

  /**
   * 分类的图标包:解开落缓存,返回 Map<包内路径, Buffer>。
   * 包内的路径是 `<分类>/<概念>.svg`,所以缓存目录就是 CACHE/<版本>/cat/ —— 分类是路径的一部分。
   *
   * ⚠️ **同时取同一分类的几枚** ⇒ 只会下载并解开**一次**。
   * 没有这道闸的话,并发取 N 枚同一分类的图标 ⇒ 同一个 tarball 下载解包 N 次
   * (串行时是 1 次 —— 落盘的记号生效了)。并发把这个老问题放大了好几倍。
   */
  async categoryFiles(cat: string): Promise<Map<string, Buffer>> {
    // 正在进行中的那一次 —— 同一分类别下两遍
    const inflight = this.inflight.get(cat);
    if (inflight) return inflight;
    const p = this.loadCategory(cat);
    this.inflight.set(cat, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(cat);
    }
  }

  /** 真去取那个分类包 —— 下载、解包、落盘 */
  private async loadCategory(cat: string): Promise<Map<string, Buffer>> {
    const key = await this.resolve();
    const dir = path.join(CACHE, key, 'cat');
    // 分类名也是外面来的(id 里的那一段)—— 带 `..` 的话缓存目录就跑到别处去了
    const sub = safeJoin(dir, cat);
    if (!sub) throw new Error(`分类名不合法:${cat}`);
    const stamp = path.join(dir, `.${cat}.stamp`);
    try {
      if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim()) {
        const out = new Map<string, Buffer>();
        for (const f of fs.readdirSync(sub)) {
          out.set(`${cat}/${f}`, await fs.promises.readFile(path.join(sub, f)));
        }
        return out;
      }
    } catch {}
    const files = untar(await this.asset(`cat-${cat}.tar.gz`));
    await fs.promises.mkdir(dir, { recursive: true });
    for (const [name, body] of files) {
      // 落盘前再查一遍:名字拼出来必须还在缓存目录之内
      const to = safeJoin(dir, name);
      if (!to) continue;
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      await fs.promises.writeFile(to, body);
    }
    await fs.promises.writeFile(stamp, 'ok');
    return files;
  }

  /** 一枚图标的 SVG 原文 */
  async icon(id: string): Promise<string> {
    const { cat, concept } = splitId(id);
    const files = await this.categoryFiles(cat);
    const body = files.get(`${cat}/${concept}.svg`);
    if (!body) throw new IconMissingError(id);
    return body.toString('utf8');
  }

  index(): Promise<any> {
    return (this._index ??= this.json('index.json'));
  }
  names(): Promise<Record<string, string>> {
    return (this._names ??= this.json('names.zh.json'));
  }
  concepts(): Promise<any> {
    return (this._concepts ??= this.json('concepts.json'));
  }
  searchIndex(): Promise<{ icons: IconMeta[] }> {
    return (this._search ??= this.json('search-index.json'));
  }
}
