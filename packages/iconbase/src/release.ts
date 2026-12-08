// release 客户端 —— 数据从数据仓的 release 取,不依赖站点。
//
// 数据仓是资源库,资源库发版本。release 的资产用**固定链接**取:
//   https://github.com/iconbase/iconbase/releases/latest/download/<资产名>
// 那个 302 是 CDN 化的 —— **一次 API 都不用调**,所以没有限流问题。
//
// 缓存:~/.cache/iconbase/ —— 下过的资产不再出网;分类的图标包解开后也留在那儿。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';

export const RELEASE_BASE =
  process.env.ICONBASE_RELEASE || 'https://github.com/iconbase/iconbase/releases/latest/download';

const CACHE = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'iconbase');

// ---- tar 的最小实现:只读普通文件 ----
const BLOCK = 512;

export function untar(input: Buffer): Map<string, Buffer> {
  const buf = input[0] === 0x1f && input[1] === 0x8b ? zlib.gunzipSync(input) : input;
  const out = new Map<string, Buffer>();
  let off = 0;
  while (off + BLOCK <= buf.length) {
    const head = buf.subarray(off, off + BLOCK);
    if (head.every((b) => b === 0)) break; // 空块 = 结尾
    const rawName = head.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = head.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = parseInt(head.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8) || 0;
    const type = String.fromCharCode(head[156]);
    off += BLOCK;
    if (type === '0' || type === '\0' || type === '') {
      out.set(prefix ? `${prefix}/${rawName}` : rawName, buf.subarray(off, off + size));
    }
    off += Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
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

export class Release {
  base: string;
  private _index: any = null;
  private _names: any = null;
  private _concepts: any = null;
  private _search: any = null;

  constructor(base: string = RELEASE_BASE) {
    this.base = base.replace(/\/$/, '');
  }

  url(name: string): string {
    return `${this.base}/${name}`;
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
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
      } catch (err: any) {
        last = err;
        if (/HTTP 4\d\d/.test(String(err.message))) throw err; // 4xx 不是网络问题
      }
    }
    throw new Error(`取不到 ${url} —— ${last?.message || last}`);
  }

  /** 取一个资产(字节),带缓存 */
  async asset(name: string): Promise<Buffer> {
    const file = path.join(CACHE, name);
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
   * 包内的路径是 `<分类>/<概念>.svg`,所以缓存目录就是 CACHE/cat/ —— 分类是路径的一部分。
   */
  async categoryFiles(cat: string): Promise<Map<string, Buffer>> {
    const dir = path.join(CACHE, 'cat');
    const stamp = path.join(dir, `.${cat}.stamp`);
    try {
      if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim()) {
        const out = new Map<string, Buffer>();
        for (const f of fs.readdirSync(path.join(dir, cat))) {
          out.set(`${cat}/${f}`, await fs.promises.readFile(path.join(dir, cat, f)));
        }
        return out;
      }
    } catch {}
    const files = untar(await this.asset(`cat-${cat}.tar.gz`));
    await fs.promises.mkdir(dir, { recursive: true });
    for (const [name, body] of files) {
      const to = path.join(dir, name);
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      await fs.promises.writeFile(to, body);
    }
    await fs.promises.writeFile(stamp, 'ok');
    return files;
  }

  /** 一枚图标的 SVG 原文 */
  async icon(id: string): Promise<string> {
    const cat = id.split(':')[0].split('/')[0];
    const files = await this.categoryFiles(cat);
    const body = files.get(`${cat}/${id.split(':')[1].split('/').pop()}.svg`);
    if (!body) throw new Error(`release 里没有这枚图标:${id}`);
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
