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
  /** 风格后缀里的风格名(`cat:concept#(macaron)`)—— 那一枚用那个风格 */
  style?: string;
}

/** 一枚角标:记号 + 内容(内容可以是图标,也可以是强制文字) */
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

export class ExprError extends Error {}

export const MAX_LEN = 300;
export const MAX_DEPTH = 8;
/**
 * 方框摆法 —— 形状名 → 格数与 engine 的布局。
 *
 * `tri:(a)(b)(c)` 三个摆成三角(一个在上、两个在下),
 * `square:(a)(b)(c)(d)` 四个摆成四格(两行两列)。
 * 形状自带名字,不用猜 —— 也就不跟风格后缀 `#(风格)` 抢记号。
 */
export const SHAPES: Record<string, { n: number; layout: string }> = {
  tri: { n: 3, layout: 'tri' },
  square: { n: 4, layout: 'grid' },
};

/** 角标记号 → engine 的角点键 */
export const CORNER_POS: Record<string, string> = {
  '^': 'ru',
  '^^': 'lu',
  '_': 'rl',
  '__': 'll',
};

/**
 * 叠加型(`--` / `||`)最多排几枚。
 *
 * ⚠️ **为什么住在表达式这边**:上限是**语法**的事(排不下就是排不下)
 *   ⇒ 表达式这边要**先判后干**(一枚图都不取),引擎那边画的时候也要知道这个数
 *   ⇒ 两边用**同一个常量** ⇒ 不可能走偏。
 *   (以前这个 5 是个字面量,写在引擎的 `stack()` 里 ⇒ 表达式这边判不了。)
 */
export const STACK_ICONS_MAX = 5;

/**
 * 不许出现的字符 —— 它们在 URL、代理、缓存里各有各的意思:
 *   ? &  查询串(能走私参数)   ;  路径参数   / \  路径
 *   空白  URL 里要编码,表达式里不许有
 * 别的都许 —— 文字可以是中文 ✓,风格后缀里的 # 也许
 * (网址里那个 # 要写成 %23 —— 网址那层的事)
 */
const FORBIDDEN = /[?&;\\/\s]/;

/** 表达式里有没有合成记号 —— 用来判断「这是不是一个表达式」 */
export const hasOperator = (s: string): boolean => /[\^_\[\]{}|]|--|#[(\d]|^(tri|square):/.test(s);

/** 像不像一段表达式 —— 带括号的分组也算(嵌套时那层是括号) */
export const looksLikeExpr = (s: string): boolean => hasOperator(s) || /[()]/.test(s);

/** id 上的风格后缀:`cat:concept#(macaron)` → 裸 id 与风格名 */
export const splitStyle = (ref: string): [string, string | null] => {
  const i = ref.indexOf('#(');
  if (i < 0) return [ref, null];
  const j = ref.indexOf(')', i);
  if (j < 0) return [ref, null];
  return [ref.slice(0, i), ref.slice(i + 2, j)];
};

const ID_RE = /^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9._-]*$/;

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

  /**
   * 读一个「词」:到下一个**结构**记号为止。
   *
   * `^` `_` 不在这里停 —— 它们可能是角标,也可能是 id 的一部分。
   * 「整词先当图标,认不出才拆角标」这条规则在编译那一步做(那边知道库里有什么)。
   */
  word(): string {
    const start = this.i;
    for (;;) {
      if (this.eof()) break;
      const c = this.peek();
      if (/[\[\]{}()|]/.test(c)) break;
      if (c === '-' && this.s.slice(this.i, this.i + 2) === '--') break;
      if (c === '#') break;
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

  parseTerm(depth: number): Expr {
    const start = this.i;
    const c = this.peek();
    let atom: Expr;
    if (c === '(') {
      this.i++;
      const e = this.parseExpr(depth + 1, ')');
      if (this.peek() !== ')') this.error('缺 )');
      this.i++;
      atom = { t: 'group', e, src: this.s.slice(start, this.i) };
    } else if (c === '{') {
      this.i++;
      const text = this.readBraceBody();
      atom = { t: 'text', text, src: this.s.slice(start, this.i) };
    } else {
      let w = this.word();
      if (!w) this.error('这儿缺东西');
      // 角标的内容用大括号强制成文字:`aws:ecs_{1}`
      // —— 词读到「{」为止,末尾那个记号是**角标**的,不是「放进里面」
      // (不这么认,{1} 会被当成「把 1 放进 aws:ecs_ 里」✗)
      const cm = /(\^{1,2}|_{1,2})$/.exec(w);
      let forced: Corner | null = null;
      if (cm && this.peek() === '{') {
        const marker = cm[1];
        w = w.slice(0, w.length - marker.length);
        this.i++;
        forced = { marker, content: this.readBraceBody(), forced: true };
        atom = { t: 'atom', text: w, src: w };
      } else if (w.endsWith(':') && SHAPES[w.slice(0, -1)]) {
        // 方框摆法:`tri:(a)(b)(c)` 三个摆成三角、`square:(a)(b)(c)(d)` 四个摆成四格。
        // 词以冒号结尾、冒号前是形状名 —— 那不是 id(冒号后头得有东西),是方框。
        const shape = w.slice(0, -1);
        const items: Expr[] = [];
        while (this.peek() === '(') {
          this.i++;
          const e = this.parseExpr(depth + 1, ')');
          if (this.peek() !== ')') this.error('缺 )');
          this.i++;
          items.push(e);
        }
        const want = SHAPES[shape].n;
        if (!items.length) this.error('方框里得有东西');
        if (items.length !== want) this.error(`${shape} 要 ${want} 个,里头却有 ${items.length} 个`);
        atom = { t: 'box', shape, n: want, items, src: this.s.slice(start, this.i) };
      } else {
        // id 后面可以跟一段风格:`cat:concept#(macaron)`
        const style = this.styleSuffix();
        atom = { t: 'atom', text: style ? `${w}#(${style})` : w, src: this.s.slice(start, this.i) };
      }
      // 后面可以挂角标:`(a)^1`、`(a)^{1}`
      const corners: Corner[] = [];
      if (forced) corners.push(forced);
      for (;;) {
        const mark = this.cornerMarker();
        if (!mark) break;
        this.i += mark.length;
        corners.push(this.cornerContent(mark));
      }
      if (!corners.length) return atom;
      return {
        t: 'cornered',
        base: atom,
        baseSrc: atom.src,
        corners,
        src: this.s.slice(start, this.i),
      };
    }
    // 后面可以挂角标:`(a)^1`、`(a)^{1}`
    const corners: Corner[] = [];
    for (;;) {
      const mark = this.cornerMarker();
      if (!mark) break;
      this.i += mark.length;
      corners.push(this.cornerContent(mark));
    }
    if (!corners.length) return atom;
    return {
      t: 'cornered',
      base: atom,
      baseSrc: atom.src,
      corners,
      src: this.s.slice(start, this.i),
    };
  }

  /** 风格后缀:`#(macaron)` → 风格名(没有就是 null) */
  styleSuffix(): string | null {
    if (this.peek() !== '#') return null;
    const save = this.i;
    this.i++;
    if (this.peek() !== '(') {
      this.i = save;
      return null;
    }
    this.i++;
    const start = this.i;
    while (!this.eof() && this.peek() !== ')') this.i++;
    if (this.peek() !== ')') {
      this.i = save;
      return null;
    }
    const name = this.s.slice(start, this.i);
    this.i++;
    return name || null;
  }

  /** 角标记号:`^` `^^` `_` `__` */
  cornerMarker(): string | null {
    const c = this.peek();
    if (c !== '^' && c !== '_') return null;
    if (this.s.slice(this.i, this.i + 2) === c + c) return c + c;
    return c;
  }

  /** 角标的内容:词,或者 `{…}` 的强制文字 */
  cornerContent(marker: string): Corner {
    if (this.peek() === '{') {
      this.i++;
      return { marker, content: this.readBraceBody(), forced: true };
    }
    const w = this.word();
    if (!w) this.error('角标后面缺内容');
    return { marker, content: w, forced: false };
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
  const raw = src.trim();
  if (!raw) throw new ExprError('表达式是空的');
  if (raw.length > MAX_LEN) throw new ExprError(`表达式太长(${raw.length} 字符,上限 ${MAX_LEN})`);
  // 危险的字符在**原始形式**上查 —— 风格后缀里的 # 是编码过的 %23,查完再解
  const bad = raw.match(FORBIDDEN);
  if (bad) throw new ExprError(`表达式里有不认的字符「${bad[0]}」`);
  const s = decode(raw);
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
 * 树里那些**图标叶子** —— 表达式真正会去取图的那几枚。
 *
 * 为什么要有这个能力:调用方(站点 Worker)要算「这个 id 要取几枚底图」,
 * 好在取图次数撞上限之前就把 id 砍短。**表达式式 id 是表达式式 id** ——
 * `a--b` 取 2 枚、`tri:(a)(b)(c)` 取 3 枚、`square:(a)(b)(c)(d)` 取 4 枚。
 *
 * ⚠️ 以前调用方靠「id 里有没有 `?`」来猜 ⇒ 表达式式 id 一个都猜不着
 * ⇒ 预算被当成 0 枚底图 ⇒ 一个请求能发 1500 次子请求(Cloudflare 的上限是
 * Free 50 / Paid 10000 ⇒ 整个请求 1101)。
 *
 * ⇒ **这份能力住在引擎这边**(表达式只有一份语法)⇒ 调用方不再另写一套解析。
 *
 * 与 `compileExpr` 的差别:那个要**问库**(叶子是图标还是文字);
 * 这个只问**语法** —— 「哪些叶子长得像图标 id」。
 * 为什么可以只问语法:叶子要么是 `cat:concept` 这样的 id(取一枚底图),
 * 要么是别的合成表达式(要取它自己的那些底图)——
 * 后者递归下去就对了。文字叶子不取图,这里按「不像 id」排除。
 *
 * ⚠️ **别把「像 id」当成「是图标」**:一个词长得像 id 但库里没有,
 * 引擎照样会去取一次(取不到才报错)⇒ 算预算时**宁可多算一枚**。
 *
 * ⚠️ **角的拆法与 `atomOf` 一致**:先试「整个词当图标」——
 * 认得出就是图标(那么 `infra:server^2` 整词就是一枚底图,角标那部分不取图);
 * 认不出才拆角标(那么 `infra:server^2` 的底图是 `infra:server`)。
 * 两种情况下 `infra:server` 都会被取一次 ⇒ 预算一样。
 * 角标的内容若**像 id**,引擎会去取它 ⇒ 也算一枚。
 */
export function leafIconRefs(node: Expr): string[] {
  const out: string[] = [];
  const walk = (n: Expr): void => {
    switch (n.t) {
      case 'group':
        walk(n.e);
        return;
      case 'text':
        return;
      case 'atom':
        for (const r of atomRefs(n.text)) out.push(r);
        return;
      case 'cornered':
        walk(n.base);
        for (const c of n.corners) {
          if (!c.forced) for (const r of atomRefs(c.content)) out.push(r);
        }
        return;
      case 'inside':
        walk(n.outer);
        walk(n.inner);
        return;
      case 'layout':
        for (const it of n.items) walk(it);
        return;
      case 'box':
        for (const it of n.items) walk(it.t === 'group' ? it.e : it);
        return;
    }
  };
  walk(node);
  return out;
}

/**
 * 一个词(原子的原文)里那些**会被取图**的引用。
 *
 * 照 `atomOf` 的次序来(但不问库):
 *   1. 整词像个 id ⇒ 就是它(角标那部分不取图 —— 整词本身是一枚底图)
 *   2. 否则拆角标 ⇒ 底图是 base,角标内容若像个 id 也是一枚
 *   3. 否则是文字 —— 不取图
 */
function atomRefs(text: string): string[] {
  const [bare, style] = splitStyle(text);
  // 1) 整词当图标
  if (looksLikeId(bare)) return [style ? `${bare}#(${style})` : bare];
  // 2) 拆角标
  const split = splitCorner(bare);
  if (split) {
    const out: string[] = [];
    for (const r of atomRefs(split.base)) out.push(r);
    // 角标的内容:`@` 开头的是图标(`cornerValue` 给图标加的记号)——
    // 那种要去取一枚;不带 `@` 的按「像 id 就当图标」算(宁可多算一枚)
    const c = split.content || '';
    if (c.startsWith('@')) {
      if (looksLikeId(c.slice(1))) out.push(c.slice(1));
    } else if (looksLikeId(c)) {
      out.push(c);
    }
    return out;
  }
  // 3) 文字 —— 不取图
  return [];
}

/**
 * 一项归约成什么:图标(带一个引用)还是文字。
 *
 * 「引用」是 engine 取图标时用的那串东西 —— 普通 id,或者一段表达式
 * (嵌套的合成:以原文当 id,取图标那边会先合成 ✓)
 */
type Item = { kind: 'icon'; ref: string } | { kind: 'text'; text: string };

/** 角标拆解的结果:底座 + 角标 */
export interface Split {
  base: string;
  marker: string;
  content: string;
}

/**
 * 从右往左找角标记号 —— 返回 null 表示没有角标。
 *
 * `^^` 是左上、`__` 是左下 —— 双写的那一个算(看前一个字符是不是同一个)。
 */
export function splitCorner(text: string): Split | null {
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (c !== '^' && c !== '_') continue;
    if (i > 0 && text[i - 1] === c) {
      return { base: text.slice(0, i - 1), marker: c + c, content: text.slice(i + 1) };
    }
    return { base: text.slice(0, i), marker: c, content: text.slice(i + 1) };
  }
  return null;
}

/**
 * 这一项**不看库**能判出什么。
 *
 * ⚠️ **为什么要有这个**:布局超上限时要挑一句错话说
 *   (「文字只能跟一枚图标排在一起」?「角标只能挂在图标上」?还是「最多叠 5 枚」?)
 *   ⇒ 而这些在**很多情况下不用问库**就能判:
 *     - `{…}` 强制文字 —— 一定是文字
 *     - 长得**不像 id**(`looksLikeId` 为假)又**没有角标**的词 —— 一定是文字
 *       (引擎那边 `atomOf` 的第三步就是文字)
 *     - 角标的底座按同样的规矩递归判
 *   ⇒ 判得出来的就按原来的话说,**不用取任何一枚图**。
 *
 * ⚠️ **判不出来的**(`'unknown'`:长得像 id,库里有没有只有库知道)
 *   ⇒ 只能报上限 —— 宁可少说一句精确的话,也不能先把图取了(那正是这个洞的根)。
 *
 * 组 / 复合(`group` / `cornered` / `inside` / `layout` / `box`)
 * —— 引擎那边**当图标用**(`itemOf` 给的是 `ref = 原文`)⇒ 一定不是文字。
 */
type StaticVerdict = 'text' | 'corner-on-text' | 'icon' | 'unknown';

function staticVerdict(n: Expr): StaticVerdict {
  if (n.t === 'text') return 'text';
  // 组 / 复合 —— 引擎那边当图标用
  if (n.t !== 'atom') return 'icon';
  const [bare] = splitStyle(n.text);
  // 长得像 id ⇒ 得问库(库里有没有只有库知道)⇒ 判不出来
  if (looksLikeId(bare)) return 'unknown';
  const split = splitCorner(bare);
  // 又不像 id 又没有角标 ⇒ 一定是文字
  if (!split) return 'text';
  // 有角标 ⇒ 看底座:
  //   底座是图标 → 这一项成角标(还是图标)
  //   底座是文字 → 报「角标只能挂在图标上」
  const base = staticVerdict({ t: 'atom', text: split.base, src: split.base });
  if (base === 'text' || base === 'corner-on-text') return 'corner-on-text';
  return 'unknown';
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
    case 'atom': {
      const term = await atomOf(node.text, isIcon, new Set());
      if (term.kind === 'icon') return { kind: 'icon', params: { icon: term.ref } };
      if (term.kind === 'text') throw new ExprError('表达式里至少要有一枚图标');
      return { kind: 'badge', params: term.params };
    }
    case 'cornered': {
      const base = node.base.t === 'group'
        ? { kind: 'icon' as const, ref: node.baseSrc }
        : await itemOf(node.base, isIcon);
      if (base.kind !== 'icon') throw new ExprError('角标只能挂在图标上');
      const params: Record<string, string> = { icon: base.ref };
      for (const c of node.corners) {
        const pos = CORNER_POS[c.marker];
        if (params[pos] !== undefined) throw new ExprError(`一角一枚:${c.marker} 写了两遍`);
        params[pos] = c.forced ? c.content : await cornerValue(c.content, isIcon);
      }
      return { kind: 'badge', params };
    }
    case 'inside': {
      const outer = await itemOf(node.outer, isIcon);
      if (outer.kind !== 'icon') throw new ExprError('放进里面的外层得是图标');
      const inner = await itemOf(node.inner, isIcon);
      // fb=c:不是框型图标时,内容压正中(框型图标进框,别的压正中)
      if (inner.kind === 'icon') return { kind: 'in', params: { icon: outer.ref, in: inner.ref, fb: 'c' } };
      return { kind: 'in', params: { icon: outer.ref, text: inner.text, fb: 'c' } };
    }
    case 'box': {
      // 方框摆法 —— 底下就是引擎那套 stack(三角/四格),引擎没动
      const icons: string[] = [];
      for (const it of node.items) {
        const inner = it.t === 'group' ? it.e : it;
        if (inner.t !== 'atom') throw new ExprError('方框里只能放图标');
        const term = await atomOf(inner.text, isIcon, new Set());
        if (term.kind !== 'icon') throw new ExprError('方框里只能放图标');
        icons.push(term.ref);
      }
      return { kind: 'stack', params: { icons: icons.join(','), layout: SHAPES[node.shape].layout } };
    }
    case 'layout': {
      // ---- ① 上限**先判** —— 一张图都不取 ----
      //
      // ⚠️ **为什么必须先判**:以前是「先把每一项都取完,再看超没超上限」
      //   ⇒ `a--b--c--…`(33 枚)⇒ **33 枚图全取了**才回 400
      //   ⇒ 实测(假 ASSETS,单次 1000 ms 延迟):**33 秒墙钟**、并发峰值 1
      //   ⇒ 一个请求就能把一个 Worker 的时间预算烧光。
      //
      //   对照:`tri:` / `square:`(方框摆法)的元数**写死**在语法里
      //   ⇒ 解析器当场就知道给了几个 ⇒ 那两条路是**先判后干** ✓
      //   ⇒ 布局这条也该一样。
      //
      //   `node.items.length` 是这一层**项数**的上界 —— 一项最多出一枚图标
      //   ⇒ 项数 > 5 ⇒ 这一层**一定**排不下 ⇒ 直接拒,一张图都不取。
      if (node.items.length > STACK_ICONS_MAX) {
        // 消息要与原来一样 ⇒ 得知道「有没有文字」「角标挂错没有」。
        // 这些**不问库**就能判一部分(见 staticVerdict)⇒
        // 判得出来的就按原来的话说;判不出来的(像 id 但库里可能没有)
        // 只能报上限 —— 宁可少说一句,也不能先把图取了。
        const verdicts = node.items.map(staticVerdict);
        if (verdicts.includes('text')) {
          throw new ExprError('文字只能跟一枚图标排在一起');
        }
        if (verdicts.includes('corner-on-text')) {
          throw new ExprError('角标只能挂在图标上');
        }
        throw new ExprError(`最多叠 ${STACK_ICONS_MAX} 枚(给了 ${node.items.length} 枚)`);
      }
      // ---- ② 取图**并发** ----
      //
      // ⚠️ **以前是一个一个取**(`for … await`)⇒ N 枚图标 N 次往返
      //   ⇒ 串行 ⇒ 33 枚就是 33 秒。
      // ⇒ 现在这一层的项**一起问** ⇒ N 次往返变成 1 次。
      //
      // **并发上限在哪**:引擎这边**不管** —— `isIcon` 是**注入**的
      // (引擎里那一层是 `getIcon`)⇒ 真正的并发上限由**调用方**的取图层管
      // (`IconSource` 的 `concurrency`)⇒ 引擎只管「**把问题一起问出去**」。
      //
      // 这一层最多 `STACK_ICONS_MAX`(5)项 ⇒ 一次最多 5 个问题在飞
      // ⇒ 与引擎里 `stack()` 那条(`Promise.all` 取 5 枚)是同一量级。
      const items: Item[] = await Promise.all(node.items.map((it) => itemOf(it, isIcon)));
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
      // 上限在上面已经判过了(`node.items.length` ≤ 5 ⇒ 图标数也 ≤ 5)
      // ⇒ 这里留着这一句只是**兜底**(万一路径变了也不会放过超限的)。
      if (icons.length > STACK_ICONS_MAX) throw new ExprError(`最多叠 ${STACK_ICONS_MAX} 枚(给了 ${icons.length} 枚)`);
      return { kind: 'stack', params: { icons: icons.join(','), layout: node.dir } };
    }
  }
}

/**
 * 一个词归约成什么。
 *
 * 顺序很重要:**整词先当图标**(库里认得出就是图标 —— id 里带下划线也不怕),
 * 认不出才拆角标;角标的内容再按同样的规则定(强制文字除外)。
 */
type Term =
  | { kind: 'icon'; ref: string }
  | { kind: 'text'; text: string }
  | { kind: 'badge'; params: Record<string, string> };

async function atomOf(text: string, isIcon: IsIcon, seen: Set<string>): Promise<Term> {
  const [bare, style] = splitStyle(text);

  // 1) 整词当图标
  if (looksLikeId(bare) && (await isIcon(bare))) {
    return { kind: 'icon', ref: style ? `${bare}#(${style})` : bare };
  }

  // 2) 拆角标
  const split = splitCorner(bare);
  if (split) {
    const pos = CORNER_POS[split.marker];
    if (seen.has(pos)) throw new ExprError(`一角一枚:${split.marker} 写了两遍`);
    if (!split.content) throw new ExprError('角标后面缺内容');
    const next = new Set(seen);
    next.add(pos);
    const base = await atomOf(split.base, isIcon, next);
    if (base.kind === 'text') throw new ExprError('角标只能挂在图标上');
    const params: Record<string, string> =
      base.kind === 'badge' ? { ...base.params } : { icon: base.ref };
    if (params[pos] !== undefined) throw new ExprError(`一角一枚:${split.marker} 写了两遍`);
    params[pos] = await cornerValue(split.content, isIcon);
    return { kind: 'badge', params };
  }

  // 3) 都不是 —— 文字
  return { kind: 'text', text: bare };
}

/** 角标的内容:认得出图标就是图标,认不出就是文字 */
async function cornerValue(content: string, isIcon: IsIcon): Promise<string> {
  if (looksLikeId(content) && (await isIcon(content))) return `@${content}`;
  return content;
}

async function itemOf(node: Expr, isIcon: IsIcon): Promise<Item> {
  if (node.t === 'text') return { kind: 'text', text: node.text };
  if (node.t === 'atom') {
    const term = await atomOf(node.text, isIcon, new Set());
    if (term.kind === 'icon') return { kind: 'icon', ref: term.ref };
    if (term.kind === 'text') return { kind: 'text', text: term.text };
    // 角标:以原文当引用 —— 引擎那边会再解析一遍 ✓
    return { kind: 'icon', ref: node.src };
  }
  // 组 / 复合的:以原文当引用
  return { kind: 'icon', ref: node.src };
}
