// 合成表达式 —— 语法与编译。
//
// 一个表达式说清一枚图标怎么合成。规格在 sdk 仓的 spec/compose.md。
//
// 这里只做两件事:
//   parseExpr   字符串 → 树(纯的,不碰库)
//   compileExpr 树 → engine 认得的 kind + 参数(要知道某个叶子是不是图标 —— 问 isIcon)
//
// 表达式是糖:底下还是 engine 现在那套 kind + 参数,渲染器一个都不用改。
// 嵌套的部分(括号里合成的)以「表达式的原文」当 id 塞进参数 —— engine 取图标时
// 把它当 id 去取,那边的取法认得表达式就会先合成 ✓
export type LeafKind = 'auto' | 'text' | 'icon';

export interface Leaf {
  kind: LeafKind;
  text: string;
}

export type Expr =
  | { t: 'leaf'; leaf: Leaf; src: string }
  | { t: 'text'; text: string; src: string }
  | { t: 'group'; e: Expr; src: string }
  | { t: 'inside'; outer: Expr; inner: Expr; src: string }
  | { t: 'layout'; dir: 'h' | 'v'; items: Expr[]; src: string }
  | { t: 'corners'; base: Expr; corners: { pos: string; leaf: Leaf }[]; src: string };

export class ExprError extends Error {}

export const MAX_LEN = 300;
export const MAX_DEPTH = 8;
/** 角标记号 → engine 的角点键 */
export const CORNER_POS: Record<string, string> = {
  '^': 'ru',
  '^^': 'lu',
  '_': 'rl',
  '__': 'll',
};

/**
 * 不许出现的字符 —— 它们在 URL、代理、缓存里各有各的意思:
 *   ? &  查询串(能走私参数)   #  片段   ;  路径参数   / \  路径
 *   空白  URL 里要编码,表达式里不许有
 * 别的都许 —— 文字可以是中文 ✓
 */
const FORBIDDEN = /[?&#;\/\s]/;

/** 表达式里有没有记号 —— 用来判断「这是不是一个表达式」 */
export const hasOperator = (s: string): boolean => /[\^_\[\]{}|]|--/.test(s);

const ID_RE = /^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9.-]*$/;

export const looksLikeId = (s: string): boolean => ID_RE.test(s);

class Parser {
  s: string;
  i = 0;

  constructor(s: string) {
    this.s = s;
  }

  error(msg: string): never {
    throw new ExprError(`${msg}(在第 ${this.i + 1} 个字符处)`);
  }

  eof(): boolean {
    return this.i >= this.s.length;
  }

  peek(): string {
    return this.s[this.i] ?? '';
  }

  /** 读一个「裸词」:到下一个记号为止(「--」也是记号,单个 - 不是 —— id 里常有) */
  word(): string {
    const start = this.i;
    for (;;) {
      if (this.eof()) break;
      const c = this.peek();
      if (/[\^_\[\]{}()|]/.test(c)) break;
      if (c === '-' && this.s.slice(this.i, this.i + 2) === '--') break;
      this.i++;
    }
    return this.s.slice(start, this.i);
  }

  parseExpr(depth: number, stop: string): Expr {
    if (depth > MAX_DEPTH) this.error(`太深了(上限 ${MAX_DEPTH} 层)`);
    const start = this.i;
    const term = this.parseTerm(depth);
    const items: Expr[] = [term];
    let dir: 'h' | 'v' | null = null;
    let inside: Expr | null = null;
    for (;;) {
      if (this.eof()) break;
      const c = this.peek();
      if (stop && stop.includes(c)) break; // 到配对的括号为止
      if (c === '|') {
        if (this.s.slice(this.i, this.i + 2) !== '||') this.error('只认 ||(上下)');
        this.i += 2;
        dir = 'v';
        inside = null;
        items.push(this.parseTerm(depth + 1));
        continue;
      }
      if (c === '-') {
        if (this.s.slice(this.i, this.i + 2) !== '--') this.error('只认 --(左右)');
        this.i += 2;
        dir = 'h';
        inside = null;
        items.push(this.parseTerm(depth + 1));
        continue;
      }
      if (c === '[' || c === '{') {
        this.i++;
        const close = c === '[' ? ']' : '}';
        const inner = this.parseExpr(depth + 1, close);
        if (this.peek() !== close) this.error(`缺 ${close}`);
        this.i++;
        if (items.length > 1) this.error('放进里面只能接在一个东西后面');
        inside = inner;
        continue;
      }
      this.error(`看不懂的字符「${c}」`);
    }
    const src = this.s.slice(start, this.i);
    if (items.length > 1) {
      if (dir === null) this.error('两个东西之间要写 -- 或 ||');
      return { t: 'layout', dir, items, src };
    }
    if (inside) return { t: 'inside', outer: items[0], inner: inside, src };
    return items[0];
  }

  /** 项 = 原子 + 角标* */
  parseTerm(depth: number): Expr {
    const start = this.i;
    const atom = this.parseAtom(depth);
    const corners: { pos: string; leaf: Leaf }[] = [];
    const seen = new Set<string>();
    for (;;) {
      const c = this.peek();
      let mark = '';
      if (c === '^') mark = this.s.slice(this.i, this.i + 2) === '^^' ? '^^' : '^';
      else if (c === '_') mark = this.s.slice(this.i, this.i + 2) === '__' ? '__' : '_';
      else break;
      this.i += mark.length;
      const pos = CORNER_POS[mark];
      if (seen.has(pos)) this.error(`一角一枚:${mark} 写了两遍`);
      seen.add(pos);
      const leaf = this.parseLeaf();
      corners.push({ pos, leaf });
    }
    if (!corners.length) return atom;
    return { t: 'corners', base: atom, corners, src: this.s.slice(start, this.i) };
  }

  parseAtom(depth: number): Expr {
    const start = this.i;
    const c = this.peek();
    if (c === '(') {
      this.i++;
      const e = this.parseExpr(depth + 1, ')');
      if (this.peek() !== ')') this.error('缺 )');
      this.i++;
      return { t: 'group', e, src: this.s.slice(start, this.i) };
    }
    if (c === '{') {
      this.i++;
      const text = this.readBraceBody();
      return { t: 'text', text, src: this.s.slice(start, this.i) };
    }
    const w = this.word();
    if (!w) this.error('这儿缺东西');
    return { t: 'leaf', leaf: { kind: 'auto', text: w }, src: this.s.slice(start, this.i) };
  }

  parseLeaf(): Leaf {
    const c = this.peek();
    if (c === '{') {
      this.i++;
      return { kind: 'text', text: this.readBraceBody() };
    }
    if (c === '@') {
      this.i++;
      const w = this.word();
      if (!w) this.error('@ 后面缺图标 id');
      return { kind: 'icon', text: w };
    }
    const w = this.word();
    if (!w) this.error('角标后面缺内容');
    return { kind: 'auto', text: w };
  }

  /** 花括号里的原文(到配对的 } 为止) */
  readBraceBody(): string {
    const start = this.i;
    let depth = 0;
    while (!this.eof()) {
      const c = this.peek();
      if (c === '{') depth++;
      if (c === '}') {
        if (depth === 0) break;
        depth--;
      }
      this.i++;
    }
    if (this.peek() !== '}') this.error('缺 }');
    const raw = this.s.slice(start, this.i);
    this.i++;
    return raw;
  }
}

/** 解一次 —— 路径里的 '^' 是 %5E,不解开就看不出那是角标 */
function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 字符串 → 树 */
export function parseExpr(src: string): Expr {
  // 整体解一次(路径里的字符是编码过的)—— 之后切记号就是按明文切
  const s = decode(src.trim());
  if (!s) throw new ExprError('表达式是空的');
  if (s.length > MAX_LEN) throw new ExprError(`表达式太长(${s.length} 字符,上限 ${MAX_LEN})`);
  const bad = s.match(FORBIDDEN);
  if (bad) throw new ExprError(`表达式里有不认的字符「${bad[0]}」`);
  const p = new Parser(s);
  const e = p.parseExpr(0, '');
  if (!p.eof()) p.error('后面还有东西');
  return e;
}

export interface Compiled {
  kind: string;
  params: Record<string, string>;
}

/** 叶子是不是图标 —— 问库:认得出就是,认不出就是文字 */
export type IsIcon = (id: string) => boolean | Promise<boolean>;

/**
 * 一项归约成什么:图标(带一个引用)还是文字。
 *
 * 「引用」是 engine 取图标时用的那串东西 —— 普通 id,或者一段表达式
 * (嵌套的合成:以原文当 id,取图标那边会先合成 ✓)
 */
type Item = { kind: 'icon'; ref: string } | { kind: 'text'; text: string };

async function itemOf(node: Expr, isIcon: IsIcon): Promise<Item> {
  if (node.t === 'text') return { kind: 'text', text: node.text };
  if (node.t === 'leaf') {
    const leaf = await resolveLeaf(node.leaf, isIcon);
    return leaf.kind === 'icon' ? { kind: 'icon', ref: leaf.text } : { kind: 'text', text: leaf.text };
  }
  // 组 / 复合的:以原文当引用
  return { kind: 'icon', ref: node.src };
}

/**
 * 树 → engine 的 kind + 参数。
 *
 * 底下还是 engine 现在那套:badge / in / icon-text / text-icon / icon-text-v / stack。
 */
export async function compileExpr(node: Expr, isIcon: IsIcon): Promise<Compiled> {
  switch (node.t) {
    case 'group':
      return compileExpr(node.e, isIcon);
    case 'text':
      throw new ExprError('表达式里至少要有一枚图标');
    case 'leaf': {
      const leaf = await resolveLeaf(node.leaf, isIcon);
      if (leaf.kind !== 'icon') throw new ExprError('表达式里至少要有一枚图标');
      return { kind: 'icon', params: { icon: leaf.text } };
    }
    case 'corners': {
      const params: Record<string, string> = {};
      for (const c of node.corners) {
        const leaf = await resolveLeaf(c.leaf, isIcon);
        params[c.pos] = leaf.kind === 'icon' ? `@${leaf.text}` : leaf.text;
      }
      const base = await itemOf(node.base, isIcon);
      if (base.kind !== 'icon') throw new ExprError('角标只能挂在图标上');
      return { kind: 'badge', params: { icon: base.ref, ...params } };
    }
    case 'inside': {
      const outer = await itemOf(node.outer, isIcon);
      if (outer.kind !== 'icon') throw new ExprError('放进里面的外层得是图标');
      const inner = await itemOf(node.inner, isIcon);
      // fb=c:不是框型图标时,内容压正中(框型图标进框,别的压正中)
      if (inner.kind === 'icon') return { kind: 'in', params: { icon: outer.ref, in: inner.ref, 'fb': 'c' } };
      return { kind: 'in', params: { icon: outer.ref, text: inner.text, 'fb': 'c' } };
    }
    case 'layout': {
      const items: Item[] = [];
      for (const it of node.items) items.push(await itemOf(it, isIcon));
      const texts = items.filter((i) => i.kind === 'text');
      if (texts.length) {
        if (texts.length > 1 || items.length !== 2) throw new ExprError('文字只能跟一枚图标排在一起');
        const icon = items.find((i) => i.kind === 'icon') as { kind: 'icon'; ref: string };
        const text = texts[0] as { kind: 'text'; text: string };
        const textFirst = items[0].kind === 'text';
        if (node.dir === 'h') {
          return textFirst
            ? { kind: 'text-icon', params: { icon: icon.ref, text: text.text } }
            : { kind: 'icon-text', params: { icon: icon.ref, text: text.text } };
        }
        if (textFirst) throw new ExprError('这两种排不了');
        return { kind: 'icon-text-v', params: { icon: icon.ref, text: text.text } };
      }
      const icons = items.map((i) => (i as { kind: 'icon'; ref: string }).ref);
      if (!icons.length) throw new ExprError('表达式里至少要有一枚图标');
      if (icons.length > 5) throw new ExprError(`最多叠 5 枚(给了 ${icons.length} 枚)`);
      return { kind: 'stack', params: { icons: icons.join(','), layout: node.dir } };
    }
  }
}

async function resolveLeaf(leaf: Leaf, isIcon: IsIcon): Promise<Leaf> {
  if (leaf.kind !== 'auto') return leaf;
  // 优先按图标认,认不出就是文字
  if (looksLikeId(leaf.text) && (await isIcon(leaf.text))) return { kind: 'icon', text: leaf.text };
  return { kind: 'text', text: leaf.text };
}
