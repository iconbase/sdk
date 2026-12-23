// 运行时合成 —— URL 即配方,把库里的图标拼成新的(badge / 框内 / 图文 / 叠加)。
// 这是 issues #12(文本型、badge 型、图文、叠加)与 #8(全/半包围)的运行时版:
// 构建期 compose(symbols/recipes.tsv)管「预合成进库」,这里管「按需即时合成」。
//
// 消费方:
//   /draw/<kind>?<params>            浏览器与 <img> 直接引用
//   /api/icons.json?ids=<id>?<mods>  x-cmd/draw 的架构图(拉 data URI 内嵌)
//   /editor                          可视化编辑器,产出上面两种引用
//
// 两条规矩:
//   1. 产出必须是自包含单文件 SVG —— 不引任何外部资源(data URI 内嵌时外部引用
//      解析不了,见 570c94af 的教训);
//   2. 一律在 24 系坐标里摆(与库里的构图规范同网格);文字交给查看端的字体解析,
//      不嵌字体文件(边缘上没有)。
export class DrawError extends Error {}

/** 一个图标源文件:剥掉 <svg> 外壳后的内容 + 几何信息 */
import { restyleBody, styleFromParams, styleOf, STYLE_BY_ID } from './styles.ts';
import type { Style } from './styles.ts';

// 合成表达式 —— 一段文本说清一枚图标怎么合成(规格在 iconbase/sdk 的 spec/compose.md)
import { parseExpr, compileExpr, hasOperator, looksLikeExpr, splitStyle, leafIconRefs, ExprError, STACK_ICONS_MAX } from './expr.ts';
export { parseExpr, compileExpr, hasOperator, looksLikeExpr, splitStyle, leafIconRefs, ExprError } from './expr.ts';
export type { Expr, Leaf } from './expr.ts';

// 色表也从这个包里出 —— 前端要按 id 拼地址,构建要读同一份 ✓
export { STYLES, STYLE_BY_ID, styleOf, styleFromParams, restyleBody, remapColor } from './styles.ts';
export type { Style } from './styles.ts';

export interface IconSrc {
  body: string;
  /** viewBox 的宽高 */
  w: number;
  h: number;
  /** viewBox 的偏移(绝大多数是 0 0) */
  vx: number;
  vy: number;
  /** 内容区(24 系坐标)—— 框型/底座图标才有,见 build.mjs 的 data-inner */
  inner?: { x: number; y: number; w: number; h: number };
  /** 深色框(黑板 / 终端)—— 框内放文字时默认配浅色字 */
  dark?: boolean;
  /** 根标签上的 fill / stroke —— currentColor 那套线稿图标靠它取色,
   *  剥掉根标签就等于把颜色丢了(合成出来是默认的黑) */
  fill?: string;
  stroke?: string;
  /**
   * 根标签上的**属性原文**(`<svg` 与 `>` 之间那一段)。
   *
   * ⚠️ **为什么要有这一份**:以前根标签上的属性在 `parseIconSvg` 里被**整个丢掉**
   * ⇒ 消毒够不着它们 ⇒ `onload=` / `onfocus=` / `onclick=` 与外链 `href=`
   * **从根标签上逃过去**(第 3 轮 review 查出来的那个洞)。
   * ⇒ 消毒要覆盖根标签 ⇒ 属性得**带到消毒那一层**去。
   *
   * ⚠️ **形状不许变**:`xmlns` / `viewBox` / `width` / `height` / `fill` / `stroke`
   * 一个字都不能动 —— currentColor 那套线稿图标靠 `fill`/`stroke` 取色,
   * `viewBox` 是几何的根。
   */
  rootAttrs?: string;
}

/** 解析图标 SVG 文本;不是 SVG 返回 null */
export function parseIconSvg(text: string): IconSrc | null {
  const m = text.match(/<svg[^>]*>([\s\S]*)<\/svg>/);
  const root = text.match(/<svg[^>]*>/)?.[0] || '';
  if (!m || !root) return null;
  const vb = root.match(/viewBox="([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)"/);
  const innerRaw = root.match(/data-inner="([-\d. ]+)"/)?.[1];
  const t = innerRaw?.trim().split(/\s+/).map(Number);
  // 根标签上的属性原文 —— `<svg` 与 `>` 之间那一段(去掉两端的空白)
  const rootAttrs = root.slice(4, root.lastIndexOf('>')).trim();
  return {
    body: m[1].trim(),
    w: vb ? +vb[3] : 24,
    h: vb ? +vb[4] : 24,
    vx: vb ? +vb[1] : 0,
    vy: vb ? +vb[2] : 0,
    inner: t && t.length === 4 ? { x: t[0], y: t[1], w: t[2], h: t[3] } : undefined,
    dark: /data-dark="1"/.test(root),
    fill: root.match(/\sfill="([^"]+)"/)?.[1],
    stroke: root.match(/\sstroke="([^"]+)"/)?.[1],
    rootAttrs: rootAttrs || undefined,
  };
}

export type GetIcon = (id: string) => Promise<IconSrc | null>;

// ---------------------------------------------------------------- 共用工具

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif`;

// 字宽表 —— 数值抄自 x-cmd/draw 的 INTER_WIDTHS(Inter 字体),系统字体栈下够用:
// 只影响画布多宽、角标长不长成胶囊,不影响居中(anchor 负责)。
const WIDTHS: Readonly<Record<string, number>> = {
  ' ': 0.281, '!': 0.288, '"': 0.466, '#': 0.633, '$': 0.642, '%': 0.982, '&': 0.644,
  "'": 0.3, '(': 0.365, ')': 0.365, '*': 0.501, '+': 0.662, ',': 0.288, '-': 0.46,
  '.': 0.288, '/': 0.36, '0': 0.631, '1': 0.407, '2': 0.61, '3': 0.618, '4': 0.646,
  '5': 0.593, '6': 0.62, '7': 0.566, '8': 0.619, '9': 0.62, ':': 0.288, ';': 0.302,
  '<': 0.662, '=': 0.662, '>': 0.662, '?': 0.511, '@': 0.966, A: 0.69, B: 0.654,
  C: 0.73, D: 0.722, E: 0.601, F: 0.59, G: 0.746, H: 0.743, I: 0.269, J: 0.571,
  K: 0.672, L: 0.565, M: 0.903, N: 0.753, O: 0.765, P: 0.639, Q: 0.765, R: 0.644,
  S: 0.642, T: 0.646, U: 0.744, V: 0.69, W: 0.985, X: 0.682, Y: 0.679, Z: 0.629,
  '[': 0.365, '\\': 0.36, ']': 0.365, '^': 0.471, _: 0.456, '`': 0.323, a: 0.562,
  b: 0.612, c: 0.571, d: 0.612, e: 0.583, f: 0.37, g: 0.613, h: 0.591, i: 0.242,
  j: 0.242, k: 0.549, l: 0.242, m: 0.876, n: 0.591, o: 0.6, p: 0.612, q: 0.612,
  r: 0.376, s: 0.528, t: 0.327, u: 0.591, v: 0.562, w: 0.818, x: 0.546, y: 0.562,
  z: 0.552, '{': 0.426, '|': 0.333, '}': 0.426, '~': 0.662, '¥': 0.55, '©': 0.914,
  '°': 0.456, '±': 0.662, '·': 0.288, '×': 0.662, '÷': 0.662, '–': 0.5, '—': 1.0,
  '…': 0.864, '™': 0.611,
};

/** 估一段文字的宽 —— CJK 与未知字符按 1em(保守,宁可画布松点) */
export function textW(s: string, fs: number): number {
  let em = 0;
  for (const ch of s) em += ch.charCodeAt(0) > 0x2e80 ? 1 : WIDTHS[ch] ?? 1;
  return em * fs;
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const r2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- 颜色
// 图标里什么颜色写法都有(#rgb / #rrggbb / rgb() / 颜色名 / 渐变 url),
// 要先归一成 RGB 才谈得上「取主色」。

interface RGB { r: number; g: number; b: number }

const NAMED: Record<string, string> = {
  white: '#ffffff', black: '#000000', red: '#ff0000', green: '#008000',
  blue: '#0000ff', navy: '#000080', yellow: '#ffff00', orange: '#ffa500',
  purple: '#800080', gray: '#808080', grey: '#808080', silver: '#c0c0c0',
  gold: '#ffd700', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff',
  fuchsia: '#ff00ff', pink: '#ffc0cb', teal: '#008080', indigo: '#4b0082',
  violet: '#ee82ee', brown: '#a52a2a', lime: '#00ff00', olive: '#808000',
  maroon: '#800000', salmon: '#fa8072', coral: '#ff7f50', crimson: '#dc143c',
  turquoise: '#40e0d0', beige: '#f5f5dc', ivory: '#fffff0', khaki: '#f0e68c',
  lavender: '#e6e6fa', plum: '#dda0dd', azure: '#007fff', tan: '#d2b48c',
};

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** 颜色字符串 → RGB;认不出就 null(不猜) */
function parseColor(c: string): RGB | null {
  const s = c.trim().toLowerCase();
  if (!s) return null;
  if (s[0] === '#') {
    const h = s.slice(1);
    if (!/^[0-9a-f]+$/.test(h)) return null;
    const n = h.length === 3 || h.length === 4 ? h.split('').map((x) => x + x).join('') : h.slice(0, 6);
    if (n.length !== 6) return null;
    return { r: parseInt(n.slice(0, 2), 16), g: parseInt(n.slice(2, 4), 16), b: parseInt(n.slice(4, 6), 16) };
  }
  const m = s.match(/^rgba?\(([^)]*)\)$/);
  if (m) {
    const parts = m[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const num = (x: string) => (x.endsWith('%') ? parseFloat(x) * 2.55 : parseFloat(x));
    const r = num(parts[0]), g = num(parts[1]), b = num(parts[2]);
    if (![r, g, b].every(Number.isFinite)) return null;
    return { r: clamp255(r), g: clamp255(g), b: clamp255(b) };
  }
  const nm = NAMED[s];
  return nm ? parseColor(nm) : null;
}

function hexOf(c: RGB): string {
  const h = (v: number) => clamp255(Math.round(v)).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

/** HSL:色相 0-360、饱和 0-1、明度 0-1 */
function hslOf(c: RGB): { h: number; s: number; l: number } {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  const l = (mx + mn) / 2;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (mx === r) h = 60 * (((g - b) / d) % 6);
  else if (mx === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  return { h: (h + 360) % 360, s, l };
}

/** 相对亮度(W3C) */
function lumOf(c: RGB): number {
  const f = (v: number) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}
function contrastOf(a: RGB, b: RGB): number {
  const l1 = lumOf(a), l2 = lumOf(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** 把颜色压暗到跟白字有足够对比(角标底色:白字压不住就压暗它) */
function darkenTo(hex: string, ratio: number): string {
  const c = parseColor(hex);
  if (!c) return hex;
  const white = { r: 255, g: 255, b: 255 };
  const { h, s } = hslOf(c);
  let l = hslOf(c).l;
  for (let i = 0; i < 40; i++) {
    const rgb = hsl2rgb(h, s, l);
    if (contrastOf(rgb, white) >= ratio) return hexOf(rgb);
    l *= 0.94;
    if (l < 0.05) break;
  }
  return '#0f172a';
}

function hsl2rgb(h: number, s: number, l: number): RGB {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

/** 渐变填充取第一个 stop 的颜色(url(#id) → 渐变里的首个色标) */
function gradStop(body: string, v: string): string | null {
  const id = v.match(/url\(\s*['"]?#([^'")\s]+)/)?.[1];
  if (!id) return null;
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const g = body.match(new RegExp(`<(linear|radial)Gradient\\b[^>]*id="${esc}"[\\s\\S]*?</\\1Gradient>`, 'i'))?.[0];
  if (!g) return null;
  for (const m of g.matchAll(/stop-color\s*=\s*"([^"]*)"/gi)) return m[1];
  for (const m of g.matchAll(/stop-color\s*:\s*([^;"']+)/gi)) return m[1];
  return null;
}

// ---- 面积:哪个颜色画得最多,哪个才是图标的主色

const SHAPE_EL = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path']);
const BOX_EL = new Set(['g', 'svg', 'a', 'switch']);

function pathBBox(d: string): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const ok = pathInk(d, (x, y) => {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  });
  if (!ok || !(x1 > x0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 填充面积(粗估;path 取包围盒的一半) */
function shapeArea(el: string, a: string): number {
  if (el === 'rect') return numAttr(a, 'width') * numAttr(a, 'height');
  if (el === 'circle') {
    const r = numAttr(a, 'r');
    return Math.PI * r * r;
  }
  if (el === 'ellipse') return Math.PI * numAttr(a, 'rx') * numAttr(a, 'ry');
  if (el === 'polygon') {
    const pts = strAttr(a, 'points')?.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
      y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
    }
    return x1 > x0 ? (x1 - x0) * (y1 - y0) * 0.7 : 0;
  }
  if (el === 'path') {
    const b = pathBBox(strAttr(a, 'd') || '');
    return b ? b.w * b.h * 0.55 : 0;
  }
  return 0;
}

/** 描边长度(周长)—— 描边图形的墨量按 周长×线宽 算 */
function shapePerimeter(el: string, a: string): number {
  if (el === 'rect') return 2 * (numAttr(a, 'width') + numAttr(a, 'height'));
  if (el === 'circle') return 2 * Math.PI * numAttr(a, 'r');
  if (el === 'ellipse') {
    const rx = numAttr(a, 'rx'), ry = numAttr(a, 'ry');
    return Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  }
  if (el === 'line') return Math.hypot(numAttr(a, 'x2') - numAttr(a, 'x1'), numAttr(a, 'y2') - numAttr(a, 'y1'));
  if (el === 'polyline' || el === 'path' || el === 'polygon') {
    const b = el === 'path' ? pathBBox(strAttr(a, 'd') || '') : null;
    if (b) return 2 * (b.w + b.h);
    const pts = strAttr(a, 'points')?.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    let len = 0;
    for (let i = 2; i + 1 < pts.length; i += 2) len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    return len;
  }
  return 0;
}

/** transform 里的缩放倍数(面积按倍数的平方算) */
function scaleOf(tf: string): number {
  let k = 1;
  for (const m of tf.matchAll(/scale\(\s*([-\d.]+)(?:[ ,]+([-\d.]+))?\s*\)/g)) {
    const a = Math.abs(Number(m[1]));
    k *= a * (m[2] !== undefined ? Math.abs(Number(m[2])) : a);
  }
  for (const m of tf.matchAll(/matrix\(\s*([-\d.]+)[ ,]+([-\d.]+)[ ,]+([-\d.]+)[ ,]+([-\d.]+)/g)) {
    k *= Math.abs(Number(m[1]) * Number(m[4]) - Number(m[2]) * Number(m[3]));
  }
  return k || 1;
}

/**
 * 剥掉「非渲染内容」:注释、`<defs>`、`<title>`、`<desc>`、`<clipPath>`、
 * `<mask>`、`<pattern>`、`<marker>` —— 这些不画东西,量面积与量墨迹时都不算。
 *
 * 为什么不用一条正则:以前是
 *   `<(defs|title|…)\b[\s\S]*?<\/\1>`  (带回溯的懒惰匹配)
 * 那条正则在**开标签没有配对闭合**时,每个起点都往后扫到文末 ⇒ O(n²)。
 * 畸形图标(几万个 `<defs>`)能让合成卡住近一分钟 —— 那是能被拿来打的。
 *
 * 现在改成**单遍扫描**:扫一遍,开标签进栈,闭标签配栈顶,配上的那一段整体丢掉。
 * 时间 O(n),跟畸形与否无关。
 *
 * 配对规则跟原来的正则一致(同名开闭配一对;嵌套按栈配):
 *   `<defs>…</defs>`       整段丢
 *   `<defs>`(没有闭合)      留着(跟旧正则一样:旧正则匹配不到就不删)
 */
const NON_RENDER = new Set(['defs', 'title', 'desc', 'clippath', 'mask', 'pattern', 'marker']);

/** 剥掉注释与非渲染内容 —— 单遍扫描,时间 O(n) */
function stripNonRender(body: string): string {
  // 先把注释去掉(注释里可能有 `<` 与 `>`,会干扰后面的扫描)
  const noComment = body.replace(/<!--[\s\S]*?-->/g, '');
  // 栈:每个元素是 { name, start } —— start 是它在原文里的位置
  const stack: { name: string; start: number }[] = [];
  // 要删掉的区间 [起, 止)
  const cuts: [number, number][] = [];
  const re = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(noComment)) !== null) {
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    if (!NON_RENDER.has(name)) continue;
    if (!closing) {
      // 开标签:记下它在原文里的位置(等会儿配上了就从那儿删起)
      stack.push({ name, start: m.index });
      continue;
    }
    // 闭标签:找栈里**最靠后**的同名开标签 —— 跟旧的那条正则一个配对方式
    // (旧的正则是懒惰匹配:配到第一个同名闭标签就停 ⇒ 配对是「就近」的)
    let at = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].name === name) {
        at = i;
        break;
      }
    }
    if (at < 0) continue; // 没有配对的开标签 —— 留着(跟旧正则一样)
    // 这一段里的东西(栈里 at 之后压着的)一并丢掉
    const start = stack[at].start;
    stack.length = at;
    cuts.push([start, re.lastIndex]);
  }
  if (!cuts.length) return noComment;
  // 区间可能**套着**(`<defs>` 里套着一堆 `<clipPath>`)——
  // 套着的要合并成一段,不然删了外层,里头的位置就偏了
  cuts.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const c of cuts) {
    const last = merged[merged.length - 1];
    if (last && c[0] <= last[1]) {
      if (c[1] > last[1]) last[1] = c[1]; // 套着的(或接着的)⇒ 并成一段
    } else {
      merged.push([c[0], c[1]]);
    }
  }
  // 把区间倒着删 —— 免得前面的删了后面的位置就偏了
  let out = noComment;
  for (let i = merged.length - 1; i >= 0; i--) {
    out = out.slice(0, merged[i][0]) + out.slice(merged[i][1]);
  }
  return out;
}

/** 每个颜色画了多少面积(填充按面积,描边按周长×线宽;transform 的缩放照算) */
function colorAreas(body: string): Map<string, number> {
  const out = new Map<string, number>();
  const push = (c: string | null | undefined, area: number) => {
    if (!c || area <= 0) return;
    const raw = c.startsWith('url(') ? gradStop(body, c) : c; // 渐变取首个色标
    if (!raw) return;
    const rgb = parseColor(raw);
    if (!rgb) return;
    const hex = hexOf(rgb);
    out.set(hex, (out.get(hex) || 0) + area);
  };
  const b = stripNonRender(body);
  const stack: { fill?: string; stroke?: string; sw: number; k: number }[] = [];
  let fill: string | undefined, stroke: string | undefined, sw = 1, k = 1;
  for (const m of b.matchAll(/<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g)) {
    const el = m[2].toLowerCase(), a = m[3] || '';
    if (m[1] === '/') {
      const s = stack.pop();
      if (s) { fill = s.fill; stroke = s.stroke; sw = s.sw; k = s.k; }
      continue;
    }
    const f = strAttr(a, 'fill') ?? fill;
    const st = strAttr(a, 'stroke') ?? stroke;
    const sww = numAttr(a, 'stroke-width', sw);
    const tf = strAttr(a, 'transform');
    const kk = tf ? k * scaleOf(tf) : k;
    if (SHAPE_EL.has(el)) {
      const k2 = kk * kk;
      push(f, shapeArea(el, a) * k2);
      if (st && st !== 'none') push(st, shapePerimeter(el, a) * sww * k2);
    }
    if (!m[4] && BOX_EL.has(el)) {
      stack.push({ fill, stroke, sw, k });
      fill = f; stroke = st; sw = sww; k = kk;
    }
  }
  return out;
}

/** 主色提一档:饱和度太低的撑不起色台,提上来才有颜色(纯灰没色相,不硬凑) */
function vivid(hex: string): string {
  const c = parseColor(hex);
  if (!c) return hex;
  const { h, s, l } = hslOf(c);
  if (s < 0.08) return hex;
  const s2 = Math.max(s, 0.45);
  const l2 = l < 0.34 ? 0.38 : l > 0.82 ? 0.6 : l;
  return hexOf(hsl2rgb(h, s2, l2));
}

/** 图标的主色:拿来当色台/辉光的底。
 * 规则:有彩色且画得够多(≥ 画布 2%)的那个颜色;都没有就取画得最多的颜色(黑白图标 → 中性)。
 * 纯黑白取不到 → null(调用方回落中性色,不硬凑)。 */
export function extractPrimary(body: string): string | null {
  const areas = colorAreas(body);
  if (!areas.size) return null;
  let best: { hex: string; a: number } | null = null;
  for (const [hex, a] of areas) {
    const { s, l } = hslOf(parseColor(hex)!);
    if (s < 0.22 || l < 0.08 || l > 0.95) continue; // 灰阶与近黑白不算「有彩色」
    if (!best || a > best.a) best = { hex, a };
  }
  if (!best || best.a < 11.5) {
    // 彩色都是小配件(一颗 LED、一个点)→ 退到画得最多的那个颜色
    let dom: { hex: string; a: number } | null = null;
    for (const [hex, a] of areas) {
      const { l } = hslOf(parseColor(hex)!);
      if (l < 0.05 || l > 0.97) continue;
      if (!dom || a > dom.a) dom = { hex, a };
    }
    if (!dom) return null;
    return vivid(dom.hex);
  }
  return vivid(best.hex);
}

interface Box { x: number; y: number; w: number; h: number }
const FULL: Box = { x: 0, y: 0, w: 24, h: 24 };

/** 把任意 viewBox 的图标 contain 居中放进目标框(厂商图标 80×80 也能进 24 系) */
function fitOf(icon: IconSrc, box: Box) {
  const s = Math.min(box.w / icon.w, box.h / icon.h);
  return { s, x: box.x + (box.w - icon.w * s) / 2 - icon.vx * s, y: box.y + (box.h - icon.h * s) / 2 - icon.vy * s };
}
function iconNode(icon: IconSrc, box: Box): string {
  const { s, x, y } = fitOf(icon, box);
  return `<g${paintAttrs(icon)} transform="translate(${r2(x)} ${r2(y)}) scale(${Math.round(s * 10000) / 10000})">${icon.body}</g>`;
}

/** 图标根标签上的 fill / stroke —— 线稿图标(currentColor)靠它取色 */
function paintAttrs(icon: IconSrc): string {
  return `${icon.fill ? ` fill="${icon.fill}"` : ''}${icon.stroke ? ` stroke="${icon.stroke}"` : ''}`;
}

// ---------------------------------------------------------------- 墨迹扫描
// 量一枚图标实际画到哪儿:文字贴墨迹摆,而不是贴 contain 盒 ——
// 图标自带的 viewBox 内边距(disk-array 上下各留 4.5)不该变成「字离图很远」。
// 只认平铺的 rect/circle/ellipse/line/poly*/path;嵌套 transform、弧参数粘连这类
// 解析不动的一律回 null,调用方退回整盒 —— 宁可松,不能错。

const PATH_TOK = /[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

function pathInk(d: string, eat: (x: number, y: number) => void): boolean {
  const t = d.match(PATH_TOK);
  if (!t) return true;
  let i = 0;
  const n = () => {
    const v = Number(t[i++]);
    if (!Number.isFinite(v)) throw new Error('nan');
    return v;
  };
  let cx = 0, cy = 0, mx = 0, my = 0, qx = 0, qy = 0, qSet = false;
  const reflect = () => (qSet ? { x: 2 * cx - qx, y: 2 * cy - qy } : { x: cx, y: cy });
  try {
    while (i < t.length) {
      const raw = t[i++];
      if (!/[a-zA-Z]/.test(raw)) return false; // 段首必须是命令字母
      let K = raw.toUpperCase();
      const rel = K !== raw;
      if (K === 'Z') { cx = mx; cy = my; qSet = false; continue; }
      const arity = ({ M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 } as const)[K as 'M'];
      if (!arity) return false;
      for (;;) { // 同一字母后跟多组参数 = 隐式重复(M 的后续组按 L 算)
        if (K === 'A') {
          const rx = n(), ry = n(), _rot = n(), _laf = n(), _sf = n();
          const dx = rel ? cx + n() : n(), dy = rel ? cy + n() : n();
          const r = Math.max(Math.abs(rx), Math.abs(ry));
          for (const [px_, py_] of [[cx, cy], [dx, dy]]) { eat(px_ - r, py_ - r); eat(px_ + r, py_ + r); }
          cx = dx; cy = dy; qSet = false;
        } else if (K === 'H') {
          cx = rel ? cx + n() : n(); eat(cx, cy); qSet = false;
        } else if (K === 'V') {
          cy = rel ? cy + n() : n(); eat(cx, cy); qSet = false;
        } else {
          const g: number[] = [];
          for (let j = 0; j < arity; j++) g.push(n());
          const X = (k: number) => (rel ? cx + g[k] : g[k]);
          const Y = (k: number) => (rel ? cy + g[k] : g[k]);
          if (K === 'M') { mx = X(0); my = Y(1); cx = mx; cy = my; eat(cx, cy); qSet = false; }
          else if (K === 'L') { cx = X(0); cy = Y(1); eat(cx, cy); qSet = false; }
          else if (K === 'C') { eat(X(0), Y(1)); eat(X(2), Y(3)); cx = X(4); cy = Y(5); qx = X(2); qy = Y(3); qSet = true; eat(cx, cy); }
          else if (K === 'S') { const c0 = reflect(); eat(c0.x, c0.y); eat(X(0), Y(1)); cx = X(2); cy = Y(3); qx = X(0); qy = Y(1); qSet = true; eat(cx, cy); }
          else if (K === 'Q') { eat(X(0), Y(1)); cx = X(2); cy = Y(3); qx = X(0); qy = Y(1); qSet = true; eat(cx, cy); }
          else if (K === 'T') { const c0 = reflect(); eat(c0.x, c0.y); cx = X(0); cy = Y(1); qx = c0.x; qy = c0.y; qSet = true; eat(cx, cy); }
        }
        if (i >= t.length || /[a-zA-Z]/.test(t[i])) break;
        if (K === 'M') K = 'L'; // 隐式重复降级
      }
    }
  } catch {
    return false;
  }
  return true;
}

const INK_EL = /<(rect|circle|ellipse|line|polyline|polygon|path)\b([^>]*)>/gi;
function numAttr(a: string, k: string, def = 0): number {
  const v = a.match(new RegExp('\\b' + k + '\\s*=\\s*"\\s*(-?[\\d.eE+]+)\\s*"'));
  const f = v ? Number(v[1]) : def;
  return Number.isFinite(f) ? f : def;
}
function strAttr(a: string, k: string): string | null {
  return a.match(new RegExp('\\b' + k + '\\s*=\\s*"([^"]*)"'))?.[1] ?? null;
}

/** 墨迹:包络盒 + 采样点(x,y 平铺),都在图标自身坐标;量不出返回 null */
interface Ink { box: Box; pts: number[] }

function inkOf(icon: IconSrc): Ink | null {
  // 非渲染内容(defs/标题/裁剪板)先剥掉;纯样式分组(<g fill=…>)不动坐标系,照扫;
  // 带 transform 的 g、shape 上的 transform、text/image/use —— 坐标系看不懂,退回整盒
  const b = stripNonRender(icon.body);
  if (/<(text|image|use|foreignObject)\b/i.test(b)) return null;
  if (/<g\b[^>]*\btransform\b/i.test(b)) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const pts: number[] = [];
  const eat = (x: number, y: number) => {
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    pts.push(x, y);
  };
  for (const m of b.matchAll(INK_EL)) {
    const el = m[1].toLowerCase();
    const a = m[2];
    if (/\btransform\b/.test(a)) return null;
    if (el === 'rect') { const x = numAttr(a, 'x'), y = numAttr(a, 'y'); eat(x, y); eat(x + numAttr(a, 'width'), y + numAttr(a, 'height')); }
    else if (el === 'circle') { const r = numAttr(a, 'r'); eat(numAttr(a, 'cx') - r, numAttr(a, 'cy') - r); eat(numAttr(a, 'cx') + r, numAttr(a, 'cy') + r); }
    else if (el === 'ellipse') { const rx = numAttr(a, 'rx'), ry = numAttr(a, 'ry'); eat(numAttr(a, 'cx') - rx, numAttr(a, 'cy') - ry); eat(numAttr(a, 'cx') + rx, numAttr(a, 'cy') + ry); }
    else if (el === 'line') { eat(numAttr(a, 'x1'), numAttr(a, 'y1')); eat(numAttr(a, 'x2'), numAttr(a, 'y2')); }
    else if (el === 'polygon' || el === 'polyline') {
      const pts = strAttr(a, 'points')?.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) || [];
      for (let j = 0; j + 1 < pts.length; j += 2) eat(+pts[j], +pts[j + 1]);
    } else {
      const d = strAttr(a, 'd');
      if (!d || !pathInk(d, eat)) return null;
    }
  }
  if (!(x1 > x0 && y1 > y0)) return null;
  // 出 viewBox 一点是描边/圆整的正常损耗,出太多 = 量错了,退回整盒
  const SL = 2.5;
  if (x0 < icon.vx - SL || y0 < icon.vy - SL || x1 > icon.vx + icon.w + SL || y1 > icon.vy + icon.h + SL) return null;
  // 描边/弧的保守扩张可能越界,钳回 viewBox
  const kx0 = Math.max(x0, icon.vx), ky0 = Math.max(y0, icon.vy);
  const kx1 = Math.min(x1, icon.vx + icon.w), ky1 = Math.min(y1, icon.vy + icon.h);
  return { box: { x: kx0, y: ky0, w: kx1 - kx0, h: ky1 - ky0 }, pts };
}

/** 象限墨迹角(输出坐标):lu = 上半带最左的点 × 左半带最顶的点。
 * L 形墨迹的 bbox 角常落在空白上(ai:agent 左上),按象限找才贴得住图形 */
function quadPt(icon: IconSrc, ink: Ink, box: Box, pos: string): { x: number; y: number } {
  const f = fitOf(icon, box);
  const b = ink.box;
  const right = pos.includes('r'), top = pos === 'ru' || pos === 'lu';
  const xm = b.x + b.w * (right ? 0.55 : 0.45), ym = b.y + b.h * (top ? 0.55 : 0.45);
  let qx = NaN, qy = NaN;
  for (let i = 0; i < ink.pts.length; i += 2) {
    const x = ink.pts[i], y = ink.pts[i + 1];
    if (top ? y <= ym : y >= ym) qx = Number.isNaN(qx) ? x : right ? Math.max(qx, x) : Math.min(qx, x); // 纵向半带里取横向极值
    if (right ? x >= xm : x <= xm) qy = Number.isNaN(qy) ? y : top ? Math.min(qy, y) : Math.max(qy, y); // 横向半带里取纵向极值
  }
  if (Number.isNaN(qx)) qx = right ? b.x + b.w : b.x;
  if (Number.isNaN(qy)) qy = top ? b.y : b.y + b.h;
  return { x: f.x + qx * f.s, y: f.y + qy * f.s };
}

interface Txt {
  x: number; y: number; fs: number; s: string;
  /** 直接给颜色(盖过主题) */
  fill?: string;
  /** 主题里的类名(ib-ink / ib-mut) */
  cls?: string;
  anchor?: 'start' | 'middle' | 'end';
  weight?: number;
  /** 字距 */
  ls?: string;
}
function textEl(t: Txt): string {
  const a = [`x="${r2(t.x)}"`, `y="${r2(t.y)}"`, `font-size="${r2(t.fs)}"`, `font-weight="${t.weight ?? 400}"`];
  if (t.fill) a.push(`fill="${t.fill}"`);
  else if (t.cls) a.push(`class="${t.cls}"`);
  a.push(`text-anchor="${t.anchor ?? 'middle'}"`);
  if (t.ls) a.push(`letter-spacing="${t.ls}"`);
  a.push('dy="0.35em"');
  return `<text ${a.join(' ')}>${esc(t.s)}</text>`;
}

/** 字距:拉丁收紧一点点,中文放开一点点 —— 小到看不见,气质出来了 */
function trackOf(s: string): string {
  return /[⺀-鿿぀-ヿ가-힯]/.test(s) ? '0.01em' : '-0.012em';
}

/** 线稿图标(bootstrap / Simple Icons / IconPark)靠 currentColor 取色 ——
 *  合成出来的 SVG 是独立文档,没人给它 color,忘了就是默认的黑,暗底上什么都看不见。
 *  ink= 可以指定;不给就跟随查看端的深浅。 */
function monoStyle(p: URLSearchParams, theme?: ThemeId): string {
  const ink = p.get('ink') ? color(p, 'ink', '#17151d') : '';
  // fill:currentColor 一并带上 —— Simple Icons 那批形状自己不填色,
  // 不给它们 currentColor,合出来就是默认的黑
  if (ink) return `<style>.ib-draw{color:${ink};fill:currentColor}</style>`;
  if (theme === 'dark') return `<style>.ib-draw{color:#f6f4f9;fill:currentColor}</style>`;
  if (theme === 'light') return `<style>.ib-draw{color:#17151d;fill:currentColor}</style>`;
  return (
    '<style>.ib-draw{color:#17151d;fill:currentColor}' +
    '@media (prefers-color-scheme:dark){.ib-draw{color:#f6f4f9}}</style>'
  );
}

function svgDoc(w: number, h: number, body: string, px: number | null, label: string, head = '', pad = 0, mono = ''): string {
  const vw = r2(w + 2 * pad), vh = r2(h + 2 * pad);
  const W = px == null ? vw : r2((vw * px) / h);
  const H = px == null ? vh : r2((vh * px) / h);
  return (
    // xlink 也要声明 —— 有一批图标(noto 的 emoji 等)用 xlink:href,
    // 把它们的内容并进来时不声明这个前缀,出来的就不是合法 XML,浏览器画不出来
    `<svg class="ib-draw" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${r2(-pad)} ${r2(-pad)} ${vw} ${vh}" width="${W}" height="${H}" ` +
    `font-family="${FONT}" role="img" aria-label="${esc(label)}">${head}${mono}${body}</svg>`
  );
}

// 参数的清洗:颜色与数值都不许随手拼进属性(esc 挡住了注入,这里再挡一层怪值)
const COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|rgba?\([\d.,% ]+\))$/;
function color(p: URLSearchParams, key: string, def: string): string {
  const v = p.get(key);
  if (!v) return def;
  if (!COLOR_RE.test(v)) throw new DrawError(`${key} 不是合法颜色:${v}(支持 #hex / 颜色名 / rgba())`);
  return v;
}
function num(p: URLSearchParams, key: string, def: number, min: number, max: number): number {
  const v = p.get(key);
  if (v == null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new DrawError(`${key} 不是数字:${v}`);
  return Math.min(max, Math.max(min, n));
}
function pxOf(p: URLSearchParams, def: number | null): number | null {
  const v = p.get('px');
  if (v == null || v === '') return def;
  return num(p, 'px', def ?? 24, 8, 512);
}

// ---- 图标的三种来源:库里的 id / 合成过的 id(base?mods)/ data: URI(上传的)
// 上传的图标没有服务器可放(产物必须自包含单文件),只能整个塞进 URL 的 data URI。

/** data: URI → { mime, 字节 }(data:image/svg+xml;base64,… 与 data:image/svg+xml;utf8,… 都认) */
function decodeDataUri(u: string): { mime: string; bytes: Uint8Array } {
  const m = u.match(/^data:([^,]*),([\s\S]*)$/i);
  if (!m) throw new DrawError('icon 的 data URI 格式不对(要 data:image/svg+xml;base64,…)');
  const meta = m[1];
  const mime = (meta.split(';')[0] || 'text/plain').toLowerCase();
  if (/;base64/i.test(meta)) {
    let bin: string;
    try {
      bin = atob(m[2].replace(/-/g, '+').replace(/_/g, '/')); // base64url 也认
    } catch {
      throw new DrawError('icon 的 data URI 里 base64 解不开');
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { mime, bytes };
  }
  return { mime, bytes: new TextEncoder().encode(decodeURIComponent(m[2])) };
}

const utf8 = (b: Uint8Array) => new TextDecoder().decode(b);

/**
 * 字节 → 二进制字符串(btoa 的输入)。
 *
 * ⚠️ **不能**写成 `String.fromCharCode(...bytes)` ——
 * 展开运算符把每一个字节都变成**一个实参** ⇒ 十几万个字节就是十几万个参数
 * ⇒ V8 的参数上限一撞就 `RangeError: Maximum call stack size exceeded`。
 * 那个错**不是 DrawError** ⇒ 会一路冒到 Worker 顶上去 ⇒ 整次请求 1101。
 * (实测:base64 长度 ≥ 165153 时就炸 —— 那才 12 万字节。)
 *
 * ⇒ 分块展开。每块几千字节 —— 远低于参数上限,内存也不涨。
 *
 * 为什么不能只靠长度闸:`resolveIcon` 那道 `raw.length > 200000` 拦不住 ——
 * 20 万**字符**的 base64 解出来是 15 万字节,已经过了门槛。
 * ⇒ 长度闸与「不炸」这两件事,得各自成立。
 */
function bytesToBin(bytes: Uint8Array): string {
  const CHUNK = 4096; // 每块展开多少字节 —— 几千个参数,栈上绰绰有余
  if (bytes.length <= CHUNK) return String.fromCharCode(...bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

/**
 * 图标要消毒:脚本、外链、事件属性都不能留 —— 产物是别人会打开的文档。
 *
 * **所有图标源都要过这一层**:库里的 id、上传的 data URI、合成表达式 ——
 * 消毒放在共用那一层,将来新增图标源也不会漏。(以前只在上传那条路上,
 * 库里的图标原样进产物 ⇒ `<script>` 就在里头。)
 *
 * 挡掉的:
 *   - 脚本类元素:`<script>` / `<foreignObject>` / `<iframe>` / `<object>` /
 *     `<embed>` / `<audio>` / `<video>` / `<style>` / `<link>` / `<meta>`
 *   - 事件属性:`onload=` / `onclick=` …(带引号与不带引号两种)
 *   - 外链:`href` / `xlink:href` / `src` —— 只留页内的(`href`/`xlink:href` 以 `#` 开头);
 *     **带引号与不带引号两种都要挡**(不带引号的 `href=https://…` 以前漏了)
 *   - SMIL 动画的 `values=` / `to=` / `from=` / `by=` —— 整个属性去掉
 *     (理由见下面那段注释)
 *   - `style` 属性里的**外链** `url(...)` —— `style="background:url(https://evil.example/x)"`
 *     会让产物去第三方拿东西。
 *     注意:只挡 `url()` 里**不是页内锚点**的那些 —— 库里真图标用
 *     `style="fill:url(#渐变)"` 引自己的渐变,整个属性剥掉会把图标画坏。
 *
 * ⚠️ **注释与 `url(` 两条不用正则** —— 见下面那两个函数的说明:
 * 正则那两条在畸形输入上是**二次方**的(一个请求能烧掉整个 Worker 的 CPU 预算)。
 */
/**
 * 挡掉的元素名 —— **允许命名空间前缀**。
 *
 * ⚠️ **为什么允许前缀**(第 5 轮 review 查出来的洞):
 *   `<svg:script>alert(1)</svg:script>` —— 元素名绑到 SVG 命名空间
 *   ⇒ 它**仍是脚本元素**(Chrome 以 XML 解析该 SVG 时,审查方实测**执行了**)
 *   ⇒ 黑名单若只认字面名 `<script>`,加个前缀就绕开了。
 *   ⇒ 名字的形状 = `(前缀:)?(script|foreignObject|…)`。
 */
const BAD_EL =
  '(?:[\\w.-]+:)?(?:script|foreignObject|iframe|object|embed|audio|video|style|link|meta|handler|listener)';

function sanitizeIcon(body: string): string {
  return stripExternalUrls(
    sanitizeTagAttrs(
      stripComments(body)
      // ⚠️ **handler / listener 也在名单里**(XML Events)——
      //   今天的浏览器都不执行它们(Chrome 从未实现;Firefox 的 XML Events 已随 XBL 清理删除)
      //   ⇒ 今天不可利用;但过滤器不完整就是缺口,将来某个浏览器实现了就是洞 ⇒ 零代价地挡掉。
      //
      // ⚠️ **名字前面可以有命名空间前缀**(第 5 轮 review 查出来的洞):
      //   `<svg:script>alert(1)</svg:script>` —— 黑名单是**字面名**
      //   ⇒ 前缀一加就绕开了 ⇒ 元素名绑到 SVG 命名空间仍是脚本元素
      //   ⇒ 审查方实测:Chrome 以 XML 解析该 SVG 时**脚本执行了**。
      //   ⇒ 现在名字允许 `(前缀:)?` ⇒ `<svg:script>` / `<s:script>` 一样挡掉。
      .replace(new RegExp(`<${BAD_EL}\\b[\\s\\S]*?<\\/${BAD_EL}\\s*>`, 'gi'), '')
      .replace(new RegExp(`<${BAD_EL}\\b[^>]*\\/?>`, 'gi'), '')
      .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
      .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
      .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
      // href 只留页内的(#开头);外链与 data: 一律去掉,产物不能引外部资源
      .replace(/\s(?:xlink:)?href\s*=\s*"(?!#)[^"]*"/gi, '')
      .replace(/\s(?:xlink:)?href\s*=\s*'(?!#)[^']*'/gi, '')
      // 不带引号的 href —— `<image href=https://evil.example/x.png/>`
      // (前面的正则要的是引号,不带引号的这一种以前漏了 ⇒ 产物会向第三方发请求)
      // 引号开头的那种上面两条已经管过了,这里跳过(否则 `href="#r"` 会被误伤)
      .replace(/\s(?:xlink:)?href\s*=\s*(?!#)(?!["'])[^\s>]+/gi, '')
      // `src=` —— `<image src="https://evil.example/track.png"/>`
      //
      // ⚠️ **为什么它跟 href 一样要整个去掉**:`src` 在 SVG 里是**取图**的意思
      // (HTML 的 `<img src>`、SVG 的 `<image src>` 都认)⇒ 留着它,
      // 别人拿产物当文档打开时就去第三方发了一次请求 ⇒ 产物里不该有外链。
      //
      // ⚠️ **不带引号的那种以前漏了** —— 跟 href 一样,三种写法都要挡。
      // (页内锚点对 `src` 没有意义 ⇒ `src` 一律去掉,不留 `#` 开头的那种。)
      .replace(/\ssrc\s*=\s*"[^"]*"/gi, '')
      .replace(/\ssrc\s*=\s*'[^']*'/gi, '')
      .replace(/\ssrc\s*=\s*[^\s>]+/gi, '')
      // SMIL 动画的属性 —— 整个属性去掉(动画效果没了没关系):
      //   values="…"  <animate attributeName="href" values="javascript:alert(1)"/>
      //   to="…"      <set attributeName="href" to="https://evil.example/x"/>
      //   from="…"    <animate attributeName="href" from="…"/>
      //   by="…"      <animate attributeName="href" by="…"/>
      //
      // ⚠️ **为什么整个属性去掉,而不是只挑外链**:这些属性是**动画的时间线**
      // (「把某个属性从 from 变到 to」)⇒ 外链只是它们能带的一种载荷。
      // 留着属性就得逐个判断载荷 ⇒ 漏一个就是一个洞
      // (`values` 已经漏过一次 —— 补上 `to`/`from`/`by` 是同一个洞的三条腿)。
      // 而**图标是静态图** —— 动画对图标没有意义 ⇒ 整个去掉,规则也简单。
      //
      // ⚠️ **别误伤真图标**:全库 18,795 枚真图标里,这四个属性**一次都没出现过**
      // (也没有 `<animate>` / `<set>` / `<image>` 元素)⇒ 去掉它们零代价。
      //
      // 载荷本身也可能**不带引号** ⇒ 三种写法都要挡。
      .replace(/\s(?:values|to|from|by)\s*=\s*"[^"]*"/gi, '')
      .replace(/\s(?:values|to|from|by)\s*=\s*'[^']*'/gi, '')
      .replace(/\s(?:values|to|from|by)\s*=\s*[^\s>]+/gi, ''),
    ),
  );
}

/**
 * **标签内部**再过一遍属性规则 —— 只在 `<…>` 里面过。
 *
 * ⚠️ **为什么要有这一层**(第 5 轮 review 查出来的洞):
 *   HTML 分词器把 `/` 当**属性分隔符** —— `<a/onclick="alert(1)">` 里的
 *   `onclick` **是真属性**(审查方实测:Chrome 里 root svg 的 load 事件触发)。
 *   ⇒ 而正文那几条正则要求属性前面是**空白** ⇒ `/` 不是空白 ⇒ 漏了。
 *   ⇒ `<animate/onbegin="alert(1)" …>` 同理。
 *
 * ⚠️ **为什么不在整份正文上跑正则**(那样会把正文里的斜杠也当成属性):
 *   文本里的 `…/onload=…`(比如一段 URL)会被误伤 ⇒ **产物里的话被吃掉**。
 *   ⇒ 所以这里**只在标签内部**扫 ⇒ 文本一个字都不动。
 *
 * ⚠️ **为什么不用正则扫标签**(而是手写扫描):
 *   ① 引号里的 `>` 不能当标签结束(`<a title="x>y">`)⇒ 得认引号;
 *   ② 属性值里可能有 `/onload=…`(`title="x/onload=1"`)⇒ **不能**按斜杠硬切
 *      ⇒ 得一条一条地读属性(引号里的内容整体跳过)——
 *      这正是 `sanitizeAttrs` 那套扫描器做的事 ⇒ **复用它**,不写第二套。
 *
 * ⚠️ **形状不许变**:标签名与属性值的写法都**逐字节保留**
 *   (只删该删的属性)⇒ 真图标的输出不变。
 */
function sanitizeTagAttrs(s: string): string {
  let out = '';
  let i = 0;
  const n = s.length;
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, lt);
    // ---- 找这个标签的 `>`(引号里的 `>` 不算)----
    let j = lt + 1;
    let q = '';
    for (; j < n; j++) {
      const c = s[j];
      if (q) {
        if (c === q) q = '';
      } else if (c === '"' || c === "'") {
        q = c;
      } else if (c === '>') {
        break;
      }
    }
    if (j >= n) {
      out += s.slice(lt); // 没闭合的标签 ⇒ 原样(浏览器也是这么处理的)
      break;
    }
    out += '<' + sanitizeTagInner(s.slice(lt + 1, j)) + '>';
    i = j + 1;
  }
  return out;
}

/**
 * 一个标签的内部 —— 标签名 + 属性 ⇒ **只动属性**。
 *
 * ⚠️ **标签名到第一个空白或 `/` 为止** —— HTML 分词器也是这么分的
 *   (`<a/onclick=…>` 的标签名是 `a`,`onclick` 是**另一个属性**)。
 *
 * ⚠️ **结尾那个 `/` 是自闭合标记,不是属性** ⇒ 留着
 *   (去掉它会把 `<rect/>` 变成 `<rect>` ⇒ 产物的字节变了 ⇒ 形状变了)。
 */
function sanitizeTagInner(inner: string): string {
  // ---- 闭合标签(`</name>`)—— 里面没有属性 ⇒ **原样** ----
  //
  // ⚠️ **别把它当成「标签名是空、属性是 `/name`」** ——
  //   那会把 `</linearGradient>` 变成 `<linearGradient>`
  //   (真图标就被改坏了 —— 全库 18,795 枚里到处是这种闭合标签)。
  if (inner.startsWith('/')) return inner;
  let k = 0;
  while (k < inner.length && !/[\s/]/.test(inner[k])) k++;
  const name = inner.slice(0, k);
  const rest = inner.slice(k);
  // 末尾的 `/`(自闭合标记)—— 连它前面的空白一起留着
  const tm = /[ \t]*\/$/.exec(rest);
  const attrsPart = tm ? rest.slice(0, tm.index) : rest;
  const tail = tm ? rest.slice(tm.index) : '';
  return name + sanitizeAttrs(attrsPart) + tail;
}

/**
 * 根标签 `<svg …>` 上的**属性**消毒 —— 只动该动的,其余**逐字节保留**。
 *
 * ⚠️ **为什么要有这一层**(第 3 轮 review 查出来的洞):
 *   `sanitizeIcon` 只消毒**正文** ⇒ 根标签上的 `onload=` / `onfocus=` /
 *   `onclick=` 与外链 `href=` **原样进了产物** ⇒
 *   站点的 `/api/icons.json`(对外的公开 API)把上传的 data URI 回显时,
 *   根标签上的事件属性**原样回显给外部消费方** ⇒ 存储型 XSS。
 *   (`/draw/` 那条路是安全的 —— 引擎只拿 body 重建 SVG,根标签整个丢掉。)
 *
 * ⚠️ **形状不许变** —— 这一层**只删属性**,不改任何保留下来的属性的写法:
 *   `xmlns` / `xmlns:xlink` / `viewBox` / `width` / `height` / `fill` / `stroke`
 *   / `class` / `role` / `aria-label` / `data-*` 一个字都不能动。
 *   ⇒ currentColor 那套线稿图标(根标签上挂 `fill="currentColor"`)照样取到色,
 *   `viewBox` 是几何的根,动了就画错。
 *   (全库 18,795 枚真图标的根标签上就是这些属性 ⇒ 这层对真图标是零代价。)
 *
 * 删掉的属性 —— 与正文那套**同一份规矩**:
 *   - 事件属性:`on*`(带引号与不带引号两种)
 *   - 外链:`href` / `xlink:href` / `src` —— 只留页内的(`href`/`xlink:href` 以 `#` 开头);
 *     `src` 一律去掉(它跟正文一样是「取图」的意思)
 *   - SMIL 的 `values=` / `to=` / `from=` / `by=`
 *   - `style` 属性里的**外链** `url(...)` —— 页内的 `url(#g)` **留着**
 *
 * ⚠️ **不用正则,手写扫描** —— 与 `stripComments` / `stripExternalUrls` 同一个理由:
 *   在畸形输入上,正则那几条是二次方的(一个请求能烧掉整个 Worker 的 CPU 预算)。
 *   这里扫的是**属性**(`名="值"` / `名='值'` / `名=值`),不是任意文本 ⇒
 *   扫描器能线性走完。
 */
function sanitizeAttrs(attrs: string, rootTag = false): string {
  let out = '';
  let i = 0;
  const n = attrs.length;
  while (i < n) {
    // ---- 1. 属性之间的空白 ----
    //
    // ⚠️ **不能靠「找下一个空白」来定位属性名** —— 值里也有空白
    // (`viewBox="0 0 24 24"` 里的空格)⇒ 那样会把值的中间当成属性的起点。
    // ⇒ 一条一条地扫:先吃掉空白,再读名字,再读值。
    let wsStart = i;
    while (wsStart < n && /\s/.test(attrs[wsStart])) wsStart++;
    if (wsStart >= n) { out += attrs.slice(i); break; }
    // ---- 1b. `/` —— 属性分隔符,还是自闭合标记? ----
    //
    // ⚠️ **HTML 分词器把 `/` 当属性分隔符**(第 5 轮 review 的洞):
    //   `<svg xmlns="…"/onload="alert(1)">` —— `onload` 是**真属性**
    //   (审查方实测:Chrome 里 root svg 的 load 事件自动触发,无需交互)
    //   ⇒ 根标签的属性扫描以前把 `/` 吃进了名字(`/onload`)⇒ 判据落空。
    //
    // ⇒ 现在:`/` 是分隔符就**丢掉**(浏览器也是丢的),
    //   后面那个 `>` 之前的 `/` 是**自闭合标记**就**留着**。
    if (attrs[wsStart] === '/') {
      let p = wsStart + 1;
      while (p < n && /\s/.test(attrs[p])) p++;
      if (attrs[p] === '>') {
        // 自闭合标记 —— 原样留着(它是标签的一部分,不是属性)
        out += attrs.slice(i);
        break;
      }
      // 分隔符 —— 丢掉它,继续扫后面的属性
      out += attrs.slice(i, wsStart);
      i = wsStart + 1;
      continue;
    }
    const nameStart = wsStart;
    // ---- 2. 属性名 ---- 到 `=` / 空白 / `/` 为止
    //
    // ⚠️ **`/` 也要停** —— 否则 `a/onload="x"` 的名字会读成 `a/onload`
    //   ⇒ 判据 `startsWith('on')` 落空 ⇒ 事件属性留下。
    let j = nameStart;
    while (j < n && !/[\s=/]/.test(attrs[j])) j++;
    const name = attrs.slice(nameStart, j);
    // ---- 3. `=` ----
    let k = j;
    while (k < n && /\s/.test(attrs[k])) k++;
    if (k >= n || attrs[k] !== '=') {
      // 没有 `=` 的 —— 那不是属性(畸形)⇒ 原样留着,继续扫
      //
      // ⚠️ **要往前走一步** —— 名字可能是空的(比如 `=value` 这种畸形)
      // ⇒ 不走就原地打转(死循环)
      //
      // ⚠️ **停在 `/` 上的**(名字后面跟的是斜杠)⇒ 那是分隔符 ⇒ 丢掉斜杠继续
      if (attrs[j] === '/') {
        out += attrs.slice(i, j);
        i = j + 1;
        continue;
      }
      const next = Math.max(j, nameStart + 1);
      out += attrs.slice(i, next);
      i = next;
      continue;
    }
    // ---- 4. 值 ---- 三种写法:双引号 / 单引号 / 不带引号
    const v = readAttrValue(attrs, k + 1);
    if (isTaintedAttr(name, v.value, rootTag)) {
      // 删掉这条属性 —— 连它**前面的空白**一起去掉(免得留下双空格)
      //
      // ⚠️ 删掉的是「这条属性前面那一段空白」—— 空白本身留着无害,
      //   但连着删更干净(不会留下 `xmlns="…"  viewBox="…"` 这种双空格)。
      out += attrs.slice(i, nameStart);
      i = v.end;
      continue;
    }
    // 留下来的属性 —— **逐字节原样**(引号是双引号还是单引号都不动)
    out += attrs.slice(i, v.end);
    i = v.end;
  }
  // ⚠️ **尾巴上的空白去掉** —— 最后一条属性被删掉时,会留下
  //   `viewBox="…"   ` 这种尾巴(拼回去就成了 `viewBox="…"   >`)
  return out.replace(/[ \t]+$/, '');
}

/**
 * 读一条属性的**值** —— 从 `=` 后面开始。
 *
 * @param start 值的起点(紧跟 `=` 与空白之后)
 * @returns value 值的内容(引号里的);end 值结束的位置(不含)
 */
function readAttrValue(attrs: string, start: number): { value: string; end: number } {
  const n = attrs.length;
  let j = start;
  while (j < n && /\s/.test(attrs[j])) j++;
  if (j < n && (attrs[j] === '"' || attrs[j] === "'")) {
    const q = attrs[j];
    const close = attrs.indexOf(q, j + 1);
    if (close < 0) {
      // 没闭合 ⇒ 那个值一路到末尾(畸形)⇒ 当作不带引号处理
      return { value: attrs.slice(j + 1), end: n };
    }
    return { value: attrs.slice(j + 1, close), end: close + 1 };
  }
  let end = j;
  while (end < n && !/[\s>]/.test(attrs[end])) end++;
  return { value: attrs.slice(j, end), end };
}

/**
 * 根标签上这条属性**该不该删** —— 判据与正文那套**同一份规矩**。
 *
 * @param name  属性名(原样,未小写化 —— 事件属性不区分大小写,别的要)
 * @param value 属性值(引号里的内容)
 */
function isTaintedAttr(name: string, value: string, rootTag = false): boolean {
  const lower = name.toLowerCase();
  // 事件属性 —— `onload` / `onfocus` / `onclick` …(带引号与不带引号都算)
  if (lower.startsWith('on')) return true;
  // 外链 —— `href` / `xlink:href` / `src`
  if (lower === 'href' || lower === 'xlink:href') {
    // 页内的(`#` 开头)留着 —— 那是图标引自己的渐变/裁剪
    return !value.trim().startsWith('#');
  }
  if (lower === 'src') return true; // `src` 一律去掉(跟正文一样)
  // `xml:base` —— 会改相对地址的解析基准(能把它变成 javascript:)。
  // 今天的浏览器会拒掉 javascript: 的基址(实测 Chrome 不执行)⇒ 今天不可利用;
  // 但它是「改 URL 解析」的全局开关 ⇒ 剥掉零代价。
  if (lower === 'xml:base') return true;
  // SMIL 动画的时间线属性 —— 整个去掉(理由见 sanitizeIcon 那段注释)
  if (lower === 'values' || lower === 'to' || lower === 'from' || lower === 'by') return true;
  // `style` 属性里的外链 url() —— 页内的 url(#g) 留着
  //
  // ⚠️ **只在根标签上整个去掉**(第 5 轮 review 的坑):
  //   正文里 `style` 的值**可能带引号**(畸形但常见的 `style="fill:url("https://…")"`)
  //   ⇒ 属性扫描读到第一个引号就停 ⇒ 剩下的 `https://…` 变成「野属性」
  //   ⇒ **载荷会活下来**(实测:`<rect style="fill:url("https://evil.example/x")"/>`
  //   消毒后仍留着 `evil.example`)。
  //   ⇒ 正文里**不动 style 属性** —— 外层那个 `stripExternalUrls` 会把
  //   `url(...)` 换成 `url()`(它认得带引号的那种)⇒ 载荷照样没了。
  if (rootTag && lower === 'style' && stripExternalUrls(value) !== value) return true;
  return false;
}

/**
 * 去掉 XML 注释 —— **手写扫描器,不用正则**。
 *
 * ⚠️ 为什么不用 `/<!--[\s\S]*?-->/g`:
 * 那条正则遇到**没闭合**的注释(`<!--` 开了没关)时,引擎要试每一个 `>` 位置
 * ⇒ 输入长度 n 时是**二次方**的。实测:100 KB 的 `<!--` 重复 ⇒ 682 ms;
 * 再长一点就能把一个请求的 CPU 预算吃光(Cloudflare 的上限 30 秒 CPU)。
 *
 * ⇒ 手写扫描:找 `<!--` → 找它的 `-->` → 找不到就把**后面全删掉**
 * (没闭合的注释,浏览器当注释处理 —— 里面的东西全在注释里,一并去掉是对的)。
 *
 * 代价(**说准一点,别说过头**):
 *   - 在**已闭合**的输入上,输出与正则版 `/<!--[\s\S]*?-->/g` **逐字节相同**
 *     (fuzz 20 万条已闭合输入:0 处不同)。
 *   - 在**未闭合**的输入上**不一样**:正则版留下没闭合那段,新版整段删掉
 *     (fuzz 20 万条任意输入:46514/200000 处不同,**全在未闭合的那些上**)。
 *     ⇒ 新版**更严格,那是对的** —— XML 里没闭合的注释整段都是注释。
 *
 * 真图标上**新旧 0 差异**:全库 18,795 枚逐枚比对,一模一样。
 */
function stripComments(s: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const a = s.indexOf('<!--', i);
    if (a < 0) { out += s.slice(i); break; }
    out += s.slice(i, a);
    const b = s.indexOf('-->', a + 4);
    if (b < 0) break; // 没闭合 —— 后面的全在注释里,丢掉
    i = b + 3;
  }
  return out;
}

/**
 * 外链 `url(...)` —— 页内的 `url(#渐变)` 留着,别的都换成 `url()`。
 *
 * ⚠️ **不用正则** —— 上一个版本那条
 *   `/url\(\s*(['"]?)(?!#)[^)'"]*\1\s*\)/gi`
 * 是**上一轮引入的回归**:引号捕获 `(['"]?)` 拿去当反向引用 `\1`,
 * 遇到**没闭合**的 `url(` 就会回溯爆炸。
 * 实测:同一个 100 KB 输入,旧版 1 ms、新版 13421 ms;
 * 端到端一个请求烧掉 21.7 秒 CPU(Cloudflare 的上限 30 秒)⇒ 1~2 个并发就能打满。
 *
 * ⇒ 手写扫描器:扫到 `url(`(不分大小写)→ 跳过空白与可选的引号 →
 * 看看后面是不是 `#`(页内锚点,留着)→ 是的话整个 `url(...)` 原样保留;
 * 不是的话一路吃到 `)`,替换成 `url()`。
 *
 * **没闭合的 `url(` 怎么办**:一路吃到引号或 `<` 或字符串末尾 ⇒
 * 那一段**整个吃掉**,换成 `url()`。为什么:
 *   - 浏览器对没闭合的 `url(` 的处理是「这个声明作废」,但**外链那一串字符
 *     仍留在产物里** ⇒ 别人拿正则扫产物照样能看见那个地址
 *     ⇒ 那个地址在独立打开的 SVG 文档里仍可能被请求(审查方的第 1 条载荷)。
 *   - 所以宁可多删一点:把没闭合的那一段**整个删掉**。
 *
 * ⚠️ **别误伤真图标**:库里 IconPark 的图标带 `style="fill:url(#clip0_…)"`
 * —— 页内的**要留**(那是它自己的渐变)。判据是 `#` 开头,其余都删。
 *
 * 代价(**说准一点,别说过头**):
 *   - 在**已闭合**的输入上,输出与正则版**逐字节相同**
 *     (fuzz 20 万条已闭合输入:0 处不同)。
 *   - 在**未闭合**的输入上**不一样**:正则版留下没闭合那段,新版整段吃掉
 *     (fuzz 20 万条任意输入:87014/200000 处不同 —— ⚠️ 那个数是审查方量的,
 *     量多少取决于随机输入怎么拼;能复现的是「差异**全在未闭合的那些上**」)。
 *     ⇒ 新版**更严格,那是对的** —— 载荷字符串不该原样留在产物里。
 *
 * 真图标上**新旧 0 差异**:全库 18,795 枚逐枚比对,一模一样。
 */
function stripExternalUrls(s: string): string {
  const lower = s.toLowerCase();
  let out = '';
  let i = 0;
  for (;;) {
    const a = lower.indexOf('url(', i);
    if (a < 0) { out += s.slice(i); break; }
    out += s.slice(i, a);
    // 从 '(' 后面开始:跳过空白与可选的一层引号
    let j = a + 4;
    while (j < s.length && /\s/.test(s[j])) j++;
    let quote = '';
    if (j < s.length && (s[j] === '"' || s[j] === "'")) { quote = s[j]; j++; }
    // 页内锚点 ⇒ 原样保留
    if (s[j] === '#') {
      // 找到配对的 ')' —— 原样搬过去
      const k = s.indexOf(')', j);
      if (k < 0) { out += s.slice(a); break; } // 没闭合 —— 原样留着(它是页内的)
      out += s.slice(a, k + 1);
      i = k + 1;
      continue;
    }
    // 外链(或空)⇒ 找到配对的 ')' 就吃到那里
    const k = s.indexOf(')', j);
    if (k < 0) {
      // 没闭合 ⇒ 吃到引号/尖括号/字符串末尾为止,那一段整个丢掉
      let e = j;
      while (e < s.length && s[e] !== quote && s[e] !== '<' && s[e] !== '"' && s[e] !== "'") e++;
      out += 'url()';
      i = e;
      continue;
    }
    out += 'url()';
    i = k + 1;
  }
  return out;
}

/**
 * 消毒一层 —— **公开导出**,让别的调用方用同一套规则。
 *
 * 为什么:站点的 /api/icons.json 会把**上传的 data URI 原样回显**。
 * 站内无害(只进 `<img>`,SVG 在 img 上下文不执行脚本)——
 * 但那个接口是**对外的公开 API** ⇒ 外部消费方若把返回值内联进 HTML
 * ⇒ 存储型 XSS(实测:POST 一个带 `<script>alert(1)</script>` 的 data URI,
 * 响应里解码出来就是原文)。
 *
 * ⇒ 那条路也得过消毒 ⇒ **用的是这一层** ⇒ 规则只有一份,不会走偏。
 *
 * ⚠️ **别改正常输出的形状**:库里真图标的 data URI 回显应该**不变**
 * (消毒是幂等的 —— 库里图标没有脚本,消毒前后一样)。
 *
 * @param body  图标的**正文**(剥掉 <svg> 外壳之后的那一段)
 */
export function sanitizeSvgBody(body: string): string {
  return sanitizeIcon(body);
}

/**
 * 消毒**整份 SVG 文档** —— 根标签的属性 + 正文,一处不落。
 *
 * ⚠️ **为什么要有这一层**(第 3 轮 review 查出来的洞):
 *   `sanitizeSvgBody` 只管正文 ⇒ 根标签 `<svg onload="alert(1) …>` 上的
 *   **事件属性**与**外链 href** 原样留在产物里 ⇒
 *   站点的 `/api/icons.json` 回显上传的 data URI 时,那些属性**原样回显给
 *   外部消费方** ⇒ 存储型 XSS。
 *
 * ⇒ 消毒要覆盖**根标签** ⇒ 这一层把根标签的属性也过一遍
 *   (`sanitizeAttrs`),正文那一套照旧(`sanitizeIcon`)。
 *
 * ⚠️ **形状不许变**:根标签上保留下来的属性**逐字节保留**
 *   (`xmlns` / `viewBox` / `width` / `height` / `fill` / `stroke` / `class` /
 *   `role` / `aria-label` / `data-*` 一个字都不动)⇒ 真图标的输出不变。
 *
 * ⚠️ **正文那一层不动** —— 引擎产出的 SVG 里,根标签是**引擎自己写的**
 *   (没有用户给的属性)⇒ 引擎那条路不需要这一层;需要它的是
 *   **原样回显上传内容**的那条路(`/api/icons.json`)。
 *
 * @param text  整份 SVG 文档
 */
export function sanitizeSvgDoc(text: string): string {
  // 根标签的开标签 —— 它的属性要过一遍
  const open = text.match(/<svg\b[^>]*>/i);
  if (!open || open.index === undefined) return sanitizeIcon(text); // 没有根标签 ⇒ 当正文处理
  const tag = open[0];
  const tagStart = open.index;
  const tagEnd = tagStart + tag.length; // `>` 的后面 —— 正文的起点
  const attrs = tag.slice(tag.match(/^<svg\b/i)![0].length, tag.lastIndexOf('>')).trim();
  const cleanAttrs = sanitizeAttrs(attrs, true);
  // 换掉根标签 —— 别的部分一个字不动
  const newTag = `<svg${cleanAttrs ? ' ' + cleanAttrs : ''}>`;
  // ⚠️ **位置要照着原文算** —— 换过的根标签长度不一样了
  // (拿新标签的长度去原文里找 `>` ⇒ 会找到正文里某个元素的 `>`)
  const head = text.slice(0, tagStart) + newTag;
  const rest = text.slice(tagEnd);
  const doc = head + rest;
  // ⚠️ **正文也要过** —— 根标签干净不代表正文干净
  // (脚本类元素 / 事件属性 / 外链都在正文里)
  const src = parseIconSvg(doc);
  if (!src) return doc; // 认不出的形状 ⇒ 至少根标签已经过了
  const cleanBody = sanitizeIcon(src.body);
  if (cleanBody === src.body) return doc;
  // 把消毒后的正文放回**原样的根标签**里(外壳的其余部分一个字不动)
  //
  // ⚠️ **正文的位置** —— 起点是**根标签的 `>` 后面**(tagEnd),
  //   终点是**最后**那个 `</svg>`(与 parseIconSvg 的贪婪匹配一致)
  //   ⇒ 嵌套的 svg 也在正文里
  const bodyStart = tagEnd + (newTag.length - tag.length);
  const bodyEnd = doc.lastIndexOf('</svg>');
  if (bodyEnd < bodyStart) return doc;
  return doc.slice(0, bodyStart) + cleanBody + doc.slice(bodyEnd);
}

/**
 * 一个 data URI → 消毒过的 data URI(形状不变,内容换了)。
 *
 * SVG 的走一遍消毒;位图的**原样**(PNG 里的字节不是脚本,消毒不了也不必)。
 *
 * ⚠️ **不是图片的 ⇒ 返回 null**(不是原样返回!)——
 *   `data:text/html,<script>alert(1)</script>` 这种**根本不是图标**,
 *   却是**能直接跑脚本**的(比 SVG 那个还直接:浏览器把它当 HTML 文档)。
 *   站点的 /api/icons.json 是**对外的公开 API** ⇒ 外部消费方若把返回值
 *   内联进 HTML ⇒ 存储型 XSS。
 *   ⇒ 「原样返回」不是中性的 —— 那是把攻击载荷原封不动地递出去。
 *   ⇒ 调用方拿到 null 就该**跳过这个 id 并说清楚为什么**。
 *
 *   (引擎自己的那条路 `iconFromDataUri` 早就拒收非图片了 ——
 *   「上传的只认图片(SVG/PNG/JPEG…)」。这里是同一条规矩。)
 *
 * ⚠️ **消毒要覆盖根标签**(第 3 轮 review):以前这里只消毒正文,
 *   把消毒后的正文**单独**发回去 ⇒ ① 根标签上的 `onload=` / `onfocus=` /
 *   `onclick=` 与外链 `href=` **原样回显**给外部消费方(存储型 XSS);
 *   ② 连根标签本身(`xmlns` / `viewBox` / `width` / `height`)都**丢了**
 *   ⇒ 形状也变了。
 *   ⇒ 现在消毒的是**整份文档**(`sanitizeSvgDoc`),根标签与正文一起过,
 *   **形状不变**(干净的原样给回,脏的只改脏的那几处)。
 */
export function sanitizeDataUri(uri: string): string | null {
  const m = uri.match(/^data:([^,]*),([\s\S]*)$/i);
  if (!m) return null;
  const meta = m[1];
  const mime = (meta.split(';')[0] || '').toLowerCase();
  // ⚠️ 只认图片。text/html 那种能跑脚本的 ⇒ 不认
  if (!mime.startsWith('image/')) return null;
  if (!mime.includes('svg')) {
    // 位图:原样(PNG 里的字节不是脚本)
    return uri;
  }
  let bytes: Uint8Array;
  try {
    bytes = decodeDataUri(uri).bytes;
  } catch {
    return null; // 解不开 —— 不是能认的东西
  }
  const text = utf8(bytes);
  // ⚠️ **不是 SVG 就别给回去** —— 空的、坏的内容,调用方该跳过它(而不是回显一段垃圾)
  if (!parseIconSvg(text)) return null;
  // 形状变了才重编码 —— 幂等:没变就原样给回
  const clean = sanitizeSvgDoc(text);
  if (clean === text) return uri;
  // ⚠️ **形状不能变** ⇒ 重编码的是**整份文档**(根标签 + 正文),
  //   不是只有正文(以前只发正文 ⇒ 根标签整个丢了)
  const head = uri.slice(0, uri.indexOf(',') + 1);
  if (/;base64/i.test(meta)) {
    return head + btoa(bytesToBin(new TextEncoder().encode(clean)));
  }
  return head + encodeURIComponent(clean);
}

/** data: URI → 一枚图标(SVG 走内容;位图走 <image>,自己拼的才带 data URI) */
function iconFromDataUri(u: string): IconSrc {
  const { mime, bytes } = decodeDataUri(u);
  if (mime.includes('svg')) {
    const src = parseIconSvg(utf8(bytes));
    if (!src) throw new DrawError('上传的 data URI 里不是能认的 SVG');
    return { ...src, body: sanitizeIcon(src.body) };
  }
  if (!mime.startsWith('image/')) throw new DrawError(`上传的只认图片(SVG/PNG/JPEG…),收到:${mime}`);
  // 位图:塞进 24×24 的 <image>,里面自缩放居中
  // ⚠️ bytesToBin 是分块的 —— 展开运算符一次铺十几万个参数会炸栈(见那个函数的说明)
  const href = `data:${mime};base64,${btoa(bytesToBin(bytes))}`;
  return {
    body: `<image href="${href}" x="0" y="0" width="24" height="24" preserveAspectRatio="xMidYMid meet"/>`,
    w: 24, h: 24, vx: 0, vy: 0,
  };
}

/** 图标来源解析:库里的 id / 合成过的 id(base?mods)/ data: URI(上传的) */
async function resolveIcon(id: string, getIcon: GetIcon): Promise<IconSrc> {
  const raw = id.trim();
  if (!raw) throw new DrawError('缺 icon 参数,如 /draw/badge?icon=infra:disk&text=x2');
  // 1) 上传的图标:整个 data URI 塞在 URL 里
  if (/^data:/i.test(raw)) {
    if (raw.length > 200000) throw new DrawError('上传的图标太大了(URL 装不下)');
    return iconFromDataUri(raw);
  }
  // 风格后缀先摘掉 —— 后面判断「这是不是表达式」时别把它算进去
  const [bare] = splitStyle(raw);
  // 2) 合成过的 id:还能再合成、再加角标
  if (bare.includes('?')) {
    const spec = parseComposedId(raw);
    if (!spec) throw new DrawError(`看不懂的合成 id:${raw}(合成过的图标,id 就是一段表达式 —— infra:server^2、frame:board{API}、a--b)`);
    // spec.params 里已经带上了 icon=base,直接再合成一遍
    const svg = await renderDraw(spec.kind, spec.params, getIcon);
    const src = parseIconSvg(svg);
    if (!src) throw new DrawError(`合成 id 产出的不是 SVG:${raw}`);
    return src;
  }
  // 3) 一段合成表达式(嵌套的时候):先合成,再当图标用
  if (looksLikeExpr(bare)) {
    const svg = await renderExpr(bare, getIcon);
    const src = parseIconSvg(svg);
    if (!src) throw new DrawError(`表达式产出的不是 SVG:${raw}`);
    return src;
  }
  // 4) 库里的 id
  const icon = await getIcon(raw);
  if (!icon) throw new DrawError(`找不到图标 ${raw} —— 去首页查 id:/`);
  return icon;
}

async function needIcon(p: URLSearchParams, getIcon: GetIcon): Promise<{ icon: IconSrc; id: string }> {
  const raw = (p.get('icon') || '').trim();
  const icon = await resolveIcon(raw, getIcon);
  return { icon, id: /^data:/i.test(raw) ? '上传的图标' : raw };
}

// ---------------------------------------------------------------- 「这个 id 要取哪几枚底图」

/**
 * 这个 id 真正会去取的那几枚**底图**(库里的 id,不带风格后缀)。
 *
 * 为什么要有这个能力:调用方(站点 Worker 的 /api/icons.json)得算
 * 「这批 id 一共要取几次图」,好在一��请求撞上 Cloudflare 的子请求上限之前
 * 就把 id 砍短、并把砍了多少说清楚。
 *
 * ⚠️ **以前调用方是「猜」的** —— 靠「id 里有没有 `?`」:
 *   库里的 id            → 猜 1 枚 ✓
 *   `infra:server?rl=x2` → 猜 1 枚 ✓
 *   `a--b`               → 猜 0 枚 ✗(实际 2 枚)
 *   `tri:(a)(b)(c)`      → 猜 0 枚 ✗(实际 3 枚)
 *   `square:(a)(b)(c)(d)`→ 猜 0 枚 ✗(实际 4 枚)
 *   `x^2` / `x^@y`       → 猜 0 枚 ✗(实际 1~2 枚)
 * ⇒ 300 个表达式式 id 能发 1500 次子请求 ⇒ 整个请求 1101,什么也拿不到。
 *
 * ⇒ 这份能力住在**引擎这边**(表达式只有一份语法)⇒ 调用方不再另写一套解析。
 *
 * 返回的是**去重之后**的底图 id(顺序:第一次出现的次序)。
 * 合成表达式里的叶子 id 若本身是合成表达式(嵌套),递归展开。
 *
 * ⚠️ **风格后缀不算**:`cat:concept#(macaron)` 取的是 `cat:concept` 那一枚。
 */
export function baseIconsOf(id: string): string[] {
  return baseIconsOf_(id, new Set());
}

/**
 * 栈里的一项 → 它会取的那几枚 id。
 *
 * ⚠️ **一项可能是 `rl=@people:adult`**(角标里带图标)⇒ 那枚底图是 `@` 后面那个 id,
 *   不是整串 `rl=@…`。
 *   ⇒ 不拆开的话:预算里挂一个不存在的 id(取不到),真正的底图反而漏了。
 */
function stackItemIcons(one: string): string[] {
  const t = one.trim();
  if (!t) return [];
  // `rl=@people:adult` ⇒ 底图就是 `@` 后面那个 id(角标里带图标)
  const bare = /^([A-Za-z-]+)=@(.+)$/.exec(t);
  if (bare) return [bare[2]];
  // `infra:server?rl=@people:adult` ⇒ 底图是那个 id,`?` 后面是参数
  const q = t.indexOf('?');
  const head = q < 0 ? t : t.slice(0, q);
  const out = [head];
  if (q >= 0) {
    const m = /^([A-Za-z-]+)=(.+)$/.exec(t.slice(q + 1));
    if (m && m[2].startsWith('@')) out.push(m[2].slice(1));
  }
  return out;
}

/**
 * 叠加型(stack)最多画几枚。
 *
 * ⚠️ **为什么提出来**:以前这个 5 是个字面量,写在 `stack()` 里
 *   ⇒ 外面(站点)算取图预算时**不知道**这个数 ⇒ 只能靠猜
 *   ⇒ 猜错的方向是「多算」⇒ 预算被虚报。
 * ⇒ 提成常量 ⇒ 站点与引擎**用同一个数**。
 *
 * ⚠️ **现在它住在表达式那边**(`expr.ts`)—— 上限是**语法**的事:
 *   表达式那边要**先判后干**(超了就一枚图都不取)⇒ 两边得用同一个数
 *   ⇒ 常量住在低一层,这边再导出出去(对外的名字与位置都不变)。
 */
export { STACK_ICONS_MAX } from './expr.ts';

/**
 * 引擎**实际**会去取哪几枚底图 —— 与 `baseIconsOf` 并排,语义不同。
 *
 * ⚠️ **与 `baseIconsOf` 的差别**:
 *   - `baseIconsOf`:**语法上**提到了哪几枚(「这个 id 引用了谁」)
 *   - `drawnIconsOf`:**引擎真的会取**哪几枚(「画这张图要花几次取图」)
 *   ⇒ **取图预算该用后者** —— 前者会**虚报**(叠加型 29 枚 vs 实际只画 5 枚)。
 *
 * ⚠️ **为什么不改 `baseIconsOf` 的语义**:它是**对外的 API**
 *   (CLI、文档站都在用)⇒ 改语义会影响别的调用方 ⇒ 新加一个更稳。
 */
export function drawnIconsOf(id: string): string[] {
  const raw = baseIconsOf(id);
  let spec: ComposedSpec | null = null;
  try { spec = parseComposedId(String(id || '').trim()); } catch { return raw; }
  if (!spec || spec.kind !== 'stack') return raw;
  const icons = spec.params.get('icons');
  if (!icons) return raw;
  const list = icons.split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length <= STACK_ICONS_MAX) return raw;
  // 引擎只画前 STACK_ICONS_MAX 枚 ⇒ 第 6 枚往后**不会取**
  // ⚠️ 角标(`rl=@id`)那枚**会取** ⇒ 要留着
  const keep = new Set<string>();
  for (const one of list.slice(0, STACK_ICONS_MAX)) {
    for (const id of stackItemIcons(one)) keep.add(id);
  }
  if (spec.base) keep.add(spec.base);
  return raw.filter((b) => keep.has(b));
}

/**
 * 递归的那层 —— 带一个「见过」的集合防环。
 *
 * ⚠️ **为什么需要它**:`infra:cluster_5` 这种「合成过的 id」**整词长得像 id**
 * (`_` 在 id 的字符集里)**又长得像表达式**(`_` 是角标记号)
 * ⇒ 走到「一段合成表达式」那一支 ⇒ `leafIconRefs` 把它整个还回来
 * ⇒ 不挡一道就是自己调自己 ⇒ 无限递归 ⇒ RangeError ⇒ 整个请求 500。
 *
 * 那几个 id 正是合成 Gallery 配方里用的 ⇒ 这个洞一发版就在。
 */
function baseIconsOf_(id: string, seen: Set<string>): string[] {
  const raw = String(id || '').trim();
  if (!raw) return [];
  // 见过 ⇒ 环 ⇒ 停(那一枚本身当成底图)
  if (seen.has(raw)) return [raw];
  seen.add(raw);
  // 1) 上传的图标:不取图
  if (/^data:/i.test(raw)) return [];
  const [bare] = splitStyle(raw);
  // 2) 合成过的 id(带 ?):底图在 spec.base 与 params 里
  if (bare.includes('?')) {
    let spec: ComposedSpec | null;
    try { spec = parseComposedId(raw); } catch { return []; }
    if (!spec) return [];
    const out: string[] = [];
    if (spec.base) out.push(...baseIconsOf_(spec.base, seen));
    // 叠加型:底图在 icons 参数里(逗号分隔)
    const icons = spec.params.get('icons');
    if (icons) {
      for (const one of icons.split(',')) {
        const t = one.trim();
        if (!t) continue;
        // ⚠️ **一项可能是 `rl=@people:adult`**(角标里带图标)⇒ 那一项的**底图**
        //   是 `@` 后面那个 id,不是整串 `rl=@…`
        //   ⇒ 不拆开的话,预算里会挂一个不存在的 id(取不到),真正的底图反而漏了。
        for (const id of stackItemIcons(t)) out.push(...baseIconsOf_(id, seen));
      }
    }
    // 框内那枚(`in=`)—— 引擎会取它
    const inner = spec.params.get('in');
    if (inner) out.push(...baseIconsOf_(inner, seen));
    // 角标里的图标(@ 开头的那种)
    for (const [k, v] of spec.params.entries()) {
      if (k === 'icon' || k === 'icons' || k === 'in') continue;
      if (typeof v === 'string' && v.startsWith('@')) out.push(...baseIconsOf_(v.slice(1), seen));
    }
    return dedupe(out);
  }
  // 3) 一段合成表达式:叶子 id 就是底图
  if (looksLikeExpr(bare)) {
    let node: Expr;
    try { node = parseExpr(bare); } catch { return []; }
    const out: string[] = [];
    for (const ref of leafIconRefs(node)) {
      // 叶子可能带风格后缀,也可能本身是嵌套的合成
      out.push(...baseIconsOf_(ref, seen));
    }
    return dedupe(out);
  }
  // 4) 库里的 id:它自己就是一枚底图
  return [bare];
}

const dedupe = (xs: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of xs) {
    // 风格后缀(`cat:concept#(macaron)`)不是底图的一部分 ——
    // 引擎取图时把风格摘掉,取的是 `cat:concept` 那一枚 ⇒ 账上也该是那一枚
    const key = splitStyle(x)[0];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
};

// ---------------------------------------------------------------- 主题
// 图文窗的质感全由主题给:底色渐变、发丝描边、投影、色台、文字色。
// 主题值写进 <style>(类名统一 ib- 前缀)—— auto 靠 prefers-color-scheme
// 切深浅,查看端是谁就是谁;data URI 内嵌也照样生效。

export type ThemeId = 'light' | 'dark' | 'plain' | 'auto';

interface Pal {
  s1: string; s2: string;   // 卡面渐变两端
  edge: string;             // 卡面发丝描边
  ink: string; mut: string; // 标题 / 副标题
  so: string; se: string;   // 色台填充 / 色台描边的透明度
  gs: string;               // 辉光浓度
  ring: string;             // 角标外圈(跟卡面同色,像挖出来的)
  sh: string; sh2: string;  // 投影浓度(近影 / 远影)
}

const PAL_LIGHT: Pal = {
  s1: '#f8fafc', s2: '#eef2f7',
  edge: 'rgba(15,23,42,.07)',
  ink: '#0f172a', mut: '#64748b',
  so: '.09', se: '.16', gs: '.20',
  ring: '#ffffff',
  sh: '.10', sh2: '.055',
};
const PAL_DARK: Pal = {
  s1: '#0f172a', s2: '#1e293b',
  edge: 'rgba(255,255,255,.10)',
  ink: '#f1f5f9', mut: '#94a3b8',
  so: '.20', se: '.34', gs: '.34',
  ring: '#1e293b',
  sh: '.45', sh2: '.26',
};

function themeOf(p: URLSearchParams): ThemeId {
  const v = (p.get('theme') || 'light').toLowerCase();
  if (v === 'light' || v === 'dark' || v === 'plain' || v === 'auto') return v;
  throw new DrawError(`theme 只认 light / dark / plain / auto,收到:${v}`);
}

/** 主色:accent= 覆盖,否则从图标里提;提不到(纯黑白图标)落中性灰 */
const PRIMARY_FALLBACK = '#64748b';
function primaryOf(p: URLSearchParams, icon: IconSrc): string {
  const v = p.get('accent');
  if (v) return color(p, 'accent', PRIMARY_FALLBACK);
  return extractPrimary(icon.body) || PRIMARY_FALLBACK;
}

/** 每张卡一套独立前缀 —— 同一页里内嵌多张卡,样式与 defs 的 id 也不串 */
function pfxOf(key: string): string {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 33) + key.charCodeAt(i)) | 0;
  return 'ib' + (h >>> 0).toString(36);
}

/** 主题的 CSS(类名 + 渐变/滤镜 defs) */
function themeHead(t: ThemeId, primary: string, pfx: string): string {
  const L = PAL_LIGHT, D = PAL_DARK;
  const b = t === 'dark' ? D : L;
  const rules = [
    `.${pfx}-s1{stop-color:${b.s1}}`,
    `.${pfx}-s2{stop-color:${b.s2}}`,
    `.${pfx}-card{stroke:${b.edge}}`,
    `.${pfx}-ink{fill:${b.ink}}`,
    `.${pfx}-mut{fill:${b.mut}}`,
    `.${pfx}-stage{fill:${primary};fill-opacity:${b.so}}`,
    `.${pfx}-stageE{stroke:${primary};stroke-opacity:${b.se}}`,
    `.${pfx}-gs0{stop-color:${primary};stop-opacity:${b.gs}}`,
    `.${pfx}-gs1{stop-color:${primary};stop-opacity:0}`,
    `.${pfx}-ring{stroke:${b.ring}}`,
    `.${pfx}-sh{flood-opacity:${b.sh}}`,
    `.${pfx}-sh2{flood-opacity:${b.sh2}}`,
  ];
  // auto 与 plain 跟随查看端的深浅(prefers-color-scheme)
  if (t === 'auto' || t === 'plain') {
    rules.push(
      `@media (prefers-color-scheme:dark){` +
      `.${pfx}-s1{stop-color:${D.s1}}.${pfx}-s2{stop-color:${D.s2}}.${pfx}-card{stroke:${D.edge}}` +
      `.${pfx}-ink{fill:${D.ink}}.${pfx}-mut{fill:${D.mut}}` +
      `.${pfx}-stage{fill-opacity:${D.so}}.${pfx}-stageE{stroke-opacity:${D.se}}` +
      `.${pfx}-gs0{stop-opacity:${D.gs}}.${pfx}-ring{stroke:${D.ring}}` +
      `.${pfx}-sh{flood-opacity:${D.sh}}.${pfx}-sh2{flood-opacity:${D.sh2}}})`,
    );
  }
  return `<style>${rules.join('')}</style>`;
}

/** 卡面用的 defs:渐变 + 投影滤镜 + 辉光 */
function cardDefs(flat: boolean, pfx: string): string {
  const grad = flat
    ? ''
    : `<linearGradient id="${pfx}-g" x1="0" y1="0" x2="0" y2="1"><stop class="${pfx}-s1" offset="0"/><stop class="${pfx}-s2" offset="1"/></linearGradient>`;
  const sh = `<filter id="${pfx}-sh" x="-30%" y="-50%" width="160%" height="210%" color-interpolation-filters="sRGB">` +
    `<feDropShadow class="${pfx}-sh" dx="0" dy="0.35" stdDeviation="0.55"/>` +
    `<feDropShadow class="${pfx}-sh2" dx="0" dy="0.9" stdDeviation="1.35"/></filter>`;
  const glow = `<radialGradient id="${pfx}-gl"><stop class="${pfx}-gs0" offset="0"/><stop class="${pfx}-gs1" offset="1"/></radialGradient>`;
  return `<defs>${grad}${sh}${glow}</defs>`;
}

/** 卡面:渐变底 + 发丝描边 + 柔投影(画布留出投影的余地) */
function cardFace(w: number, h: number, r: number, hair: number, flat: string | null, pfx: string): string {
  const fill = flat || `url(#${pfx}-g)`;
  return `<rect class="${pfx}-card" x="0" y="0" width="${r2(w)}" height="${r2(h)}" rx="${r2(r)}" fill="${fill}" stroke-width="${r2(hair)}" filter="url(#${pfx}-sh)"/>`;
}

/** 色台:主色淡染的圆角方块,图标坐里头 */
function stageFace(st: Box, hair: number, pfx: string): string {
  const rx = r2(Math.min(st.w, st.h) * 0.28);
  return (
    `<rect class="${pfx}-stage" x="${r2(st.x)}" y="${r2(st.y)}" width="${r2(st.w)}" height="${r2(st.h)}" rx="${rx}"/>` +
    `<rect class="${pfx}-stageE" x="${r2(st.x)}" y="${r2(st.y)}" width="${r2(st.w)}" height="${r2(st.h)}" rx="${rx}" fill="none" stroke-width="${r2(hair)}"/>`
  );
}

/** 图标摆进色台:按墨迹缩放并居中 —— 墨迹小的自动放大一点,台看起来一样满 */
function iconOnStage(icon: IconSrc, st: Box, pad: number): string {
  const inner: Box = { x: st.x + pad, y: st.y + pad, w: st.w - 2 * pad, h: st.h - 2 * pad };
  const nominal = Math.min(inner.w / icon.w, inner.h / icon.h);
  const ink = inkOf(icon);
  if (!ink) {
    const x = inner.x + (inner.w - icon.w * nominal) / 2 - icon.vx * nominal;
    const y = inner.y + (inner.h - icon.h * nominal) / 2 - icon.vy * nominal;
    return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${r2(nominal)})">${icon.body}</g>`;
  }
  const b = ink.box;
  // 封顶:墨迹特别小的图标不无限放大(放大了笔画就成团了)
  const s = Math.min(Math.min(inner.w / b.w, inner.h / b.h), nominal * 1.35);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const tx = st.x + st.w / 2 - cx * s, ty = st.y + st.h / 2 - cy * s;
  return `<g transform="translate(${r2(tx)} ${r2(ty)}) scale(${r2(s)})">${icon.body}</g>`;
}

/** 图标摆进一个小方框,按墨迹缩放并居中 —— 角标里挂图标时用 */
function iconInBox(icon: IconSrc, cx: number, cy: number, side: number, paint = false, extra = ''): string {
  const attrs = (paint ? paintAttrs(icon) : '') + extra;
  const ink = inkOf(icon);
  if (!ink) {
    const { s, x, y } = fitOf(icon, { x: cx - side / 2, y: cy - side / 2, w: side, h: side });
    return `<g${attrs} transform="translate(${r2(x)} ${r2(y)}) scale(${Math.round(s * 10000) / 10000})">${icon.body}</g>`;
  }
  const b = ink.box;
  const s = Math.min(side / b.w, side / b.h);
  const tx = cx - (b.x + b.w / 2) * s;
  const ty = cy - (b.y + b.h / 2) * s;
  return `<g${attrs} transform="translate(${r2(tx)} ${r2(ty)}) scale(${r2(s)})">${icon.body}</g>`;
}

// 一枚图标,原样 —— 但可以换配色(palette=macaron 之类)
async function plain(p: URLSearchParams, getIcon: GetIcon): Promise<string> {
  const { icon, id } = await needIcon(p, getIcon);
  return svgDoc(24, 24, iconNode(icon, FULL), pxOf(p, null), id, '', 0, monoStyle(p));
}

// ---------------------------------------------------------------- 各 kind

export const KINDS = ['icon', 'badge', 'in', 'icon-text', 'text-icon', 'icon-text-v', 'stack'] as const;

// 角点键:角标挂图标某一角;几何在 badgeOnBox 里锚「象限墨迹角」,不锚 contain 盒角
const POS_ALIAS: Record<string, string> = {
  ru: 'ru', rl: 'rl', lu: 'lu', ll: 'll',
  'right-upper': 'ru', 'right-lower': 'rl', 'left-upper': 'lu', 'left-lower': 'll',
  // 中间:角标压在图形正中(不是角上)—— 「ipad[中国]」
  c: 'c', center: 'c', middle: 'c',
};

/** 角标锚点:四角贴边,中间居中 */
function anchorOf(pos: string, off: number): { cx: number; cy: number } {
  if (pos === 'c') return { cx: 12, cy: 12 };
  return {
    cx: pos.includes('r') ? 24 - off : off,
    cy: pos === 'ru' || pos === 'lu' ? off : 24 - off,
  };
}

function posOf(p: URLSearchParams): string {
  const v = p.get('pos') || 'rl'; // 构图规范:右下角留给计数徽标
  const pos = POS_ALIAS[v];
  if (!pos) throw new DrawError(`pos 只认 ru/rl/lu/ll(或 right-upper 这类长写),收到:${v}`);
  return pos;
}

const CORNER_ORDER = ['lu', 'ru', 'll', 'rl'] as const;

interface BadgeSpec { pos: string; text: string; icon?: IconSrc }
interface BadgeOpts { bubble: boolean; bg: string; bgSet: boolean; fg: string; scale: number; fs: number; ring: string; ringCls?: string; primary?: string; bs?: number }

/** 收集角点键(lu=/ru=/ll=/rl=,含长写)——「在某角挂一枚角标」的统一修饰语法。
 * 角标内容是文字;以 @ 开头的是图标 id(@common/v0:star)—— 角标里挂一枚图标。 */
async function cornerBadges(p: URLSearchParams, getIcon: GetIcon): Promise<BadgeSpec[]> {
  const byPos: Partial<Record<string, string>> = {};
  for (const k of [...p.keys()]) {
    const pos = POS_ALIAS[k];
    if (!pos) continue;
    for (const v of p.getAll(k)) {
      if (!v) throw new DrawError(`${k}= 的角标内容是空的`);
      if (pos in byPos) throw new DrawError(`${pos} 角已有角标 —— 一角一枚,换一个角`);
      byPos[pos] = v;
    }
  }
  // 固定角序输出,URL 与产物确定(中间那位排最后)
  const out: BadgeSpec[] = [];
  for (const c of [...CORNER_ORDER, 'c' as const]) {
    const raw = byPos[c];
    if (raw === undefined) continue;
    if (raw.startsWith('@')) {
      const id = raw.slice(1, 60);
      const ic = await getIcon(id);
      if (!ic) throw new DrawError(`角标里找不到图标 ${id} —— 去首页查 id:`);
      out.push({ pos: c, text: id, icon: ic });
    } else {
      out.push({ pos: c, text: raw.slice(0, 12) });
    }
  }
  return out;
}

/** 角标样式:pre 为空 = /draw/badge 本尊;带 b. 前缀 = 挂在长条/叠加里的角标,避开宿主自己的 bg/fg/fs。
 * 底色默认跟图标主色(白字压不住就压暗它),角标外圈用类名交给主题 —— 圈跟卡面同色像挖出来的。 */
function badgeOpts(p: URLSearchParams, pre: string, primary?: string, onCard = false, pfx = 'ib'): BadgeOpts {
  const style = p.get(pre + 'style') || 'disc';
  if (style !== 'disc' && style !== 'bubble') throw new DrawError(`${pre}style 只认 disc / bubble,收到:${style}`);
  const bubble = style === 'bubble';
  const scale = num(p, pre + 'scale', 1, 0.5, 2);
  const dfltBg = bubble ? '#ffffff' : primary ? darkenTo(primary, 4.5) : '#ea580c';
  return {
    bubble,
    primary,
    bg: color(p, pre + 'bg', dfltBg),
    bgSet: p.has(pre + 'bg'),
    fg: color(p, pre + 'fg', bubble ? '#1e293b' : '#ffffff'),
    scale,
    // scale:角标整体大小;fs:字号(24 系)—— 缺省随 scale,只动一个即可整体缩放
    fs: num(p, pre + 'fs', r2(4.6 * scale), 2.5, 9),
    ring: bubble ? '#cbd5e1' : '#ffffff',
    ringCls: onCard && !bubble ? `${pfx}-ring` : undefined,
    bs: num(p, pre + 'bs', 7, 3, 20),
  };
}

/** 单色图形配宿主色的墨:宿主亮就取它色相的深色,宿主暗就取浅色 ——
 *  整体色彩匹配,但保得住对比(纯黑纯白会跟旁边的东西脱节)。 */
function tintFor(host: RGB): string {
  const { h, s } = hslOf(host);
  // 保色相,但别把饱和度压死 —— 压到 0.22 会变成土褐/灰绿,那是另一种脏
  // (踩过:金牌上的 Qt 标志成了土褐色)。满饱和贴上去才叫脏。
  const l = lumOf(host) > 0.45 ? 0.26 : 0.85;
  return hexOf(hsl2rgb(h, Math.min(Math.max(s, 0.3), 0.62), l));
}

/** 角标里挂一枚图标 —— 不带圆框:图形自己的形状就是底,融进底图里。
 * 文字角标是深底白字,图标这边反过来 —— 再套一圈底,就把主体图形盖住了。
 *
 * 单色图形(bootstrap / Simple Icons 那批)靠 currentColor 取色,颜色得跟宿主比:
 * 宿主亮(金牌、云厂商那批)用深墨,宿主暗用浅墨 —— 否则白线稿落在金牌上就没了。 */
function drawIconBadge(icon: IconSrc, pos: string, o: BadgeOpts): BadgeDraw {
  const r = 4.6 * o.scale;
  const off = r + 0.6;
  const { cx, cy } = anchorOf(pos, off);
  const side = (o.bs ?? 7) * o.scale; // 图标占多大(跟文字角标那个圆片一个量级)
  const hostRgb = o.primary ? parseColor(o.primary) : null;
  // 线条稿 vs 实心剪影 —— 得分开判(踩过:实心剪影被当成「单色」,套了块大白圆底,
  // 像在图标上贴了张贴纸,还把主体图形啃掉一块):
  // - 线条稿(bootstrap / IconPark 描边那批):7px 下笔画会糊 → 给一块底,笔画才站得住
  // - 实心剪影(Simple Icons / 厂商那批):形状本身就是一整块实色 → 再套圆底纯属多此一举
  const lineArt = icon.stroke === 'currentColor' || /\sstroke="/.test(icon.body);
  // 底的大小按图形实际占位算,而且不能超过角标本身 ——
  // 底比角标还大就会盖住主体的细节(踩过)
  const chip = lineArt && hostRgb ? Math.min(side * 0.72, r * 0.92) : 0;
  const hostLum = hostRgb ? lumOf(hostRgb) : 0;
  const chipBg = chip ? (hostLum > 0.45 ? '#f8fafc' : '#0f172a') : '';
  const ink = hostRgb ? tintFor(hostRgb) : '';
  // 底给一道细环 —— 硬边实心圆像贴纸,细环才像长在角标上
  const disc = chip
    ? `<circle cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(chip)}" fill="${chipBg}"/>` +
      `<circle cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(chip - 0.3)}" fill="none" stroke="${
        hostLum > 0.45 ? 'rgba(15,23,42,.22)' : 'rgba(248,250,252,.28)'
      }" stroke-width="0.5"/>`
    : '';
  return {
    svg:
      disc + iconInBox(icon, cx, cy, side * (chip ? 0.68 : 1), true, ink ? ` style="color:${ink}"` : ''),
    cx,
    cy,
    hx: side / 2,
    hy: side / 2,
  };
}

/** 画一枚角标(24 系几何)—— badge 本尊与嵌进小图标盒共用。
 * 返回图形 + 自己的中心与半幅(含描边,不含指向内侧的尾巴),调用方好把它挪到墨迹角上 */
interface BadgeDraw { svg: string; cx: number; cy: number; hx: number; hy: number }
function drawBadge(b: BadgeSpec, o: BadgeOpts): BadgeDraw {
  if (b.icon) return drawIconBadge(b.icon, b.pos, o);
  const { pos, text } = b;
  const { bubble, bg, fg, scale, fs } = o;
  // 外圈:跟着卡面走的用类名(主题给色),独立角标用固定白
  const ring = o.ringCls ? `class="${o.ringCls}"` : `stroke="${o.ring}"`;
  // 字多了就缩号 —— 三个字(gcp、x12)不缩,能撑掉半个图标
  const emW = textW(text, 1);
  // 字多了要缩 —— 竖牌的宽上限 11 单位,不然会盖住大半个图标
  const fsUse = bubble || emW <= 0 ? fs : Math.max(2.4, Math.min(fs, (11 * scale - 2.6 * scale) / emW));
  const tw = textW(text, fsUse);
  if (bubble) {
    // 气泡:白底圆角矩形 + 尾巴指向图标中心;画在角上,占的面积比圆标大
    const bh = 9 * scale;
    const bw = Math.max(9 * scale, tw + 3.2 * scale);
    const x = pos === 'c' ? (24 - bw) / 2 : pos.includes('r') ? 23.6 - bw : 0.4;
    const y = pos === 'c' ? (24 - bh) / 2 : pos === 'ru' || pos === 'lu' ? 0.4 : 23.6 - bh;
    const top = pos === 'ru' || pos === 'lu';
    const mid = pos === 'c';
    // 尾巴:根在气泡靠内侧的边上,尖往图标中心指
    const ex = x + bw * 0.32 + 1.2 * scale;
    const ey = top ? y + bh : y;
    const dx = pos.includes('r') ? -1 : 1;
    const dy = top ? 1 : -1;
    // 尾巴是指向图形中心的 —— 气泡自己就在中心,没有尾巴可指
    const tail = mid
      ? ''
      : `<path d="M${r2(ex - 1.2 * scale)} ${r2(ey)}L${r2(ex + 1.2 * scale)} ${r2(ey)}L${r2(ex + dx * 1.4 * scale)} ${r2(ey + dy * 2.8 * scale)}Z" fill="${bg}"/>`;
    // 接缝:把气泡边框在尾巴根部那一段盖掉,让尾把和气泡连成一体
    const seam = `<rect x="${r2(ex - 1)}" y="${r2(top ? y + bh - 0.55 : y - 0.55)}" width="2" height="1.1" fill="${bg}"/>`;
    return {
      svg:
        `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(bw)}" height="${r2(bh)}" rx="${r2(2.4 * scale)}" fill="${bg}" stroke="#cbd5e1" stroke-width="${r2(Math.max(0.4, 0.5 * scale))}"/>` +
        seam + tail + textEl({ x: x + bw / 2, y: y + bh / 2, fs, s: text, fill: fg, anchor: 'middle', weight: 600 }),
      cx: x + bw / 2, cy: y + bh / 2, hx: bw / 2 + 0.35, hy: bh / 2 + 0.35,
    };
  }
  // 角标(文字):**左右圆边、上下平边**的一枚小竖牌
  //
  // 为什么不是圆标:圆标直径 9.2(字号才 4.6)—— 一半是空的,还占角。
  // 竖牌贴着角放,字大一点、占的地方小一点。
  const stroke = r2(Math.max(0.9, 1.2 * scale));
  const st = Math.max(0.9, 1.2 * scale) / 2;
  const m = 0.35 + st; // 边距(含描边的一半)
  const bh = Math.max(6.8 * scale, fsUse * 1.6); // 高
  const bw = Math.max(4.4 * scale, tw + 2.6 * scale); // 宽(字要放得下)
  // 两端是半圆、上下是平边 —— 一条路径画出来(rect 的 rx 会把上下也磨圆)
  const cx = pos === 'c' ? 12 : pos.includes('r') ? 24 - (bw / 2 + m) : bw / 2 + m;
  const cy = pos === 'c' ? 12 : pos === 'ru' || pos === 'lu' ? bh / 2 + m : 24 - (bh / 2 + m);
  const x = cx - bw / 2;
  const y = cy - bh / 2;
  const r = Math.min(bh / 2, bw / 2); // 两端的圆角:不超过宽的一半
  const d =
    `M${r2(x)} ${r2(y)}` +
    `H${r2(x + bw - r)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(x + bw)} ${r2(y + r)}` +
    `V${r2(y + bh - r)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(x + bw - r)} ${r2(y + bh)}` +
    `H${r2(x)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(x)} ${r2(y + bh - r)}` +
    `V${r2(y + r)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(x + r)} ${r2(y)}` +
    `Z`;
  return {
    svg:
      `<path d="${d}" fill="${bg}" ${ring} stroke-width="${stroke}" paint-order="stroke"/>` +
      textEl({ x: cx, y: cy, fs: fsUse, s: text, fill: fg, anchor: 'middle', weight: 700 }),
    cx, cy, hx: bw / 2 + st, hy: bh / 2 + st,
  };
}

/** 角标缩进宿主图标盒,锚象限墨迹角(量不出墨迹退回盒角):半重叠压住图形的角,
 * 钳在画布内不出界。y1 = 角标最底边,宿主好给下探的底角角标让位 */
function badgeOnBox(box: Box, b: BadgeSpec, o: BadgeOpts, icon: IconSrc | null | undefined, cw: number, ch: number): { svg: string; y1: number } {
  const side = Math.min(box.w, box.h); // contain 后的图标是盒内最大方形
  const s = Math.round((side / 24) * 10000) / 10000;
  const g = drawBadge(b, o);
  const ink = icon ? inkOf(icon) : null;
  const top = b.pos === 'ru' || b.pos === 'lu';
  if (b.pos === 'c') {
    // 中间:角标落在盒心,不偏不压角
    const x = box.x + (box.w - side) / 2;
    const y = box.y + (box.h - side) / 2;
    const tx = x + (side / 24) * 12 - s * g.cx;
    const ty = y + (side / 24) * 12 - s * g.cy;
    return { svg: `<g class="ib-badge" transform="translate(${r2(tx)} ${r2(ty)}) scale(${s})">${g.svg}</g>`, y1: y + 24 * s };
  }
  if (!ink) {
    const x = box.x + (box.w - side) / 2;
    const y = box.y + (box.h - side) / 2;
    return { svg: `<g class="ib-badge" transform="translate(${r2(x)} ${r2(y)}) scale(${s})">${g.svg}</g>`, y1: y + 24 * s };
  }
  const q = quadPt(icon!, ink, box, b.pos);
  const hxo = s * g.hx, hyo = s * g.hy;
  // 从象限角往图形内轻压 ~30%,再按画布钳不出界
  const inx = b.pos.includes('r') ? -1 : 1;
  const iny = top ? 1 : -1;
  let dx = q.x + inx * 0.3 * hxo;
  let dy = q.y + iny * 0.3 * hyo;
  dx = Math.min(cw - hxo - 0.25, Math.max(hxo + 0.25, dx));
  dy = ch === Infinity ? Math.max(hyo + 0.25, dy) : Math.min(ch - hyo - 0.25, Math.max(hyo + 0.25, dy));
  const tx = dx - s * g.cx;
  const ty = dy - s * g.cy;
  return { svg: `<g class="ib-badge" transform="translate(${r2(tx)} ${r2(ty)}) scale(${s})">${g.svg}</g>`, y1: dy + hyo };
}

/** 角标压在「台」的角上 —— 台是实心的,角就是台的角,不用再找墨迹象限。
 * 往里压 30% 再钳在卡面内:角标半搭在台上,不出卡面。 */
function badgeOnStage(st: Box, b: BadgeSpec, o: BadgeOpts, cw: number, ch: number): { svg: string; y1: number } {
  const side = Math.min(st.w, st.h);
  const s = Math.round((side / 24) * 10000) / 10000;
  const g = drawBadge(b, o);
  const hxo = s * g.hx, hyo = s * g.hy;
  const inx = b.pos.includes('r') ? -1 : 1;
  const iny = b.pos === 'ru' || b.pos === 'lu' ? 1 : -1;
  const cx = b.pos.includes('r') ? st.x + st.w : st.x;
  const cy = b.pos === 'ru' || b.pos === 'lu' ? st.y : st.y + st.h;
  let dx = cx + inx * 0.3 * hxo;
  let dy = cy + iny * 0.3 * hyo;
  dx = Math.min(cw - hxo - 0.25, Math.max(hxo + 0.25, dx));
  dy = ch === Infinity ? Math.max(hyo + 0.25, dy) : Math.min(ch - hyo - 0.25, Math.max(hyo + 0.25, dy));
  const tx = dx - s * g.cx, ty = dy - s * g.cy;
  return { svg: `<g class="ib-badge" transform="translate(${r2(tx)} ${r2(ty)}) scale(${s})">${g.svg}</g>`, y1: dy + hyo };
}

/** badge —— 在已有图标上叠角标(计数 / 状态 / 气泡),可多角:rl=x2&lu=新。
 * 角标内容是文字;@ 开头的是图标 id(rl=@common/v0:star)—— 一角一枚,多角可混着挂 */
async function badge(p: URLSearchParams, getIcon: GetIcon): Promise<string> {
  const { icon, id } = await needIcon(p, getIcon);
  const legacy = p.has('pos') || p.has('text');
  const badges = await cornerBadges(p, getIcon);
  if (legacy && badges.length) throw new DrawError('pos=/text= 是单角标旧写法,别和 rl=/lu= 角点键混用');
  if (legacy) {
    const raw = (p.get('text') || '').trim();
    if (!raw) throw new DrawError('缺 text(角标文字),如 /draw/badge?icon=infra:disk-array&rl=x2');
    if (raw.startsWith('@')) {
      const bid = raw.slice(1, 60);
      const ic = await resolveIcon(bid, getIcon);
      badges.push({ pos: posOf(p), text: bid, icon: ic });
    } else {
      badges.push({ pos: posOf(p), text: raw.slice(0, 12) });
    }
  }
  if (!badges.length) throw new DrawError('缺角标:至少一个角点键,如 /draw/badge?icon=infra:disk-array&rl=x2(多角:&rl=x2&lu=新)');
  const o = badgeOpts(p, '', primaryOf(p, icon));
  const layer = badges.map((b) => badgeOnBox(FULL, b, o, icon, 24, 24).svg).join('');
  return svgDoc(24, 24, iconNode(icon, FULL) + layer, pxOf(p, null), `${id} ${badges.map((b) => b.text).join(' ')}`, '', 0, monoStyle(p));
}

/** in —— 框内放内容(#8 全/半包围的运行时版):内容是图标或文字(支持 \n 换行) */
async function inFrame(p: URLSearchParams, getIcon: GetIcon): Promise<string> {
  const { icon, id } = await needIcon(p, getIcon);
  const content = p.get('in');
  const text = (p.get('text') || '').replace(/\r/g, '').slice(0, 40);
  if (!icon.inner) {
    // 表达式来的(fb=c):不是框型图标就把内容压正中 —— 框型图标进框,别的压正中
    if (p.get('fb') === 'c') {
      const bp = new URLSearchParams(p);
      bp.set('icon', p.get('icon') || '');
      bp.delete('in');
      bp.delete('text');
      bp.delete('pos');
      bp.delete('fb');
      bp.set('c', content || text);
      return badge(bp, getIcon);
    }
    throw new DrawError(`${id} 不是框型/底座图标(没声明内容区)—— 框在 frame: 分类,底座在 base:;用 /editor 挑`);
  }
  const inner = icon.inner;
  if (!content && !text) {
    throw new DrawError('缺内容:in=<图标id> 或 text=<文字>,如 /draw/in?icon=frame:whiteboard&in=common:atom');
  }
  if (content && text) throw new DrawError('in= 与 text= 只能给一个');
  let layer: string;
  if (content) {
    // 内容也可以是合成过的 id 或上传的图标
    const c = await resolveIcon(content, getIcon);
    layer = iconNode(c, inner);
  } else {
    // 多行:每行各自水平居中,整块垂直居中;字号按「最长行宽 + 行数」自适应收缩
    const lines = text.split('\n').filter((s, i, a) => s.trim() || (i > 0 && i < a.length - 1));
    const lh = 1.15;
    const emMax = Math.max(...lines.map((s) => textW(s, 1)), 0.001);
    const fs = Math.min(inner.w / emMax, (inner.h * 0.9) / (1 + lh * (lines.length - 1)));
    const cy = inner.y + inner.h / 2;
    const fg = color(p, 'fg', icon.dark ? '#f8fafc' : '#1e293b'); // 深色框默认浅色字,fg= 可覆盖
    layer = lines
      .map((s, i) => (s.trim() ? textEl({ x: inner.x + inner.w / 2, y: cy + (i - (lines.length - 1) / 2) * fs * lh, fs, s, fill: fg, anchor: 'middle', weight: 600 }) : ''))
      .join('');
  }
  return svgDoc(24, 24, iconNode(icon, FULL) + layer, pxOf(p, null), `${id}:${content || text}`, '', 0, monoStyle(p));
}

// 图文窗的骨架尺寸(24 系):色台见方,左右留白,台与文字之间
const PADX = 4.5, STAGE_H = 15, STAGE_V = 16, GAP = 4.5;
/** 卡面四周留的余地 —— 投影要落在里头 */
const CARD_PAD = 2.5;

function splitLines(t: string): string[] {
  return t.split('\n').filter((s, i, a) => s.trim() || (i > 0 && i < a.length - 1));
}

/** 图标背后的辉光(深色主题里像主色在发光) */
function glowFace(st: Box, pfx: string): string {
  const r = (Math.hypot(st.w, st.h) / 2) * 1.05;
  return `<circle cx="${r2(st.x + st.w / 2)}" cy="${r2(st.y + st.h / 2)}" r="${r2(r)}" fill="url(#${pfx}-gl)"/>`;
}

/** icon-text / text-icon —— 长条:色台 + 图 + 标题(可选副标题) */
async function bar(p: URLSearchParams, getIcon: GetIcon, textFirst: boolean): Promise<string> {
  const { icon, id } = await needIcon(p, getIcon);
  const text = (p.get('text') || '').replace(/\r/g, '').slice(0, 80);
  const sub = (p.get('sub') || '').replace(/\r/g, '').slice(0, 60);
  if (!text.trim() && !sub.trim()) {
    throw new DrawError(`缺 text,如 /draw/${textFirst ? 'text-icon' : 'icon-text'}?icon=${id || 'infra:server'}&text=API`);
  }
  const theme = themeOf(p);
  const primary = primaryOf(p, icon);
  const lines = splitLines(text);
  const subLines = splitLines(sub);
  // 标题定字号,副标题按 0.72 跟;整块装不下就一起缩
  let fs1 = num(p, 'fs', 7, 3, 16);
  let fs2 = r2(fs1 * 0.72);
  const block = (f1: number, f2: number) => {
    const l1 = f1 * 1.22, l2 = f2 * 1.3, g = subLines.length ? f1 * 0.42 : 0;
    return { h: l1 * lines.length + g + l2 * subLines.length, l1, l2, g };
  };
  let bk = block(fs1, fs2);
  const avail = 24 - 5;
  if (bk.h > avail) {
    const k = avail / bk.h;
    fs1 = r2(fs1 * k);
    fs2 = r2(fs1 * 0.72);
    bk = block(fs1, fs2);
  }
  const tw = Math.max(...lines.map((s) => textW(s, fs1)), ...subLines.map((s) => textW(s, fs2)), 0.001);
  const W = r2(PADX * 2 + STAGE_H + GAP + tw);
  const stage: Box = { x: textFirst ? r2(PADX + tw + GAP) : PADX, y: (24 - STAGE_H) / 2, w: STAGE_H, h: STAGE_H };
  const tx = textFirst ? PADX : PADX + STAGE_H + GAP;
  const top = r2((24 - bk.h) / 2);
  const fg = p.get('fg') ? color(p, 'fg', '#0f172a') : '';
  const mut = p.get('muted') ? color(p, 'muted', '#64748b') : '';
  const pfx = pfxOf([theme, primary, fg, mut, p.get('bg') || ''].join('|'));
  const texts =
    lines
      .map((s, i) =>
        s.trim()
          ? textEl({ x: tx, y: r2(top + bk.l1 * (i + 0.5)), fs: fs1, s, fill: fg || undefined, cls: fg ? undefined : `${pfx}-ink`, anchor: 'start', weight: 600, ls: trackOf(s) })
          : '',
      )
      .join('') +
    subLines
      .map((s, j) =>
        s.trim()
          ? textEl({ x: tx, y: r2(top + bk.l1 * lines.length + bk.g + bk.l2 * (j + 0.5)), fs: fs2, s, fill: mut || undefined, cls: mut ? undefined : `${pfx}-mut`, anchor: 'start', weight: 400, ls: trackOf(s) })
          : '',
      )
      .join('');
  const flat = p.get('bg');
  const cardOn = theme !== 'plain' || flat != null;
  const hair = r2(24 / 48); // 发丝描边:按 48px 基准渲染折成 1px
  const parts: string[] = [];
  if (cardOn) parts.push(cardFace(W, 24, num(p, 'r', 6, 0, 12), hair, flat ? color(p, 'bg', '#eef2f7') : null, pfx));
  if (theme !== 'plain') parts.push(glowFace(stage, pfx), stageFace(stage, hair, pfx));
  parts.push(iconOnStage(icon, stage, 2), texts);
  // 角点键在这里 = 给条里的图标戴一枚角标(样式走 b. 前缀,避开宿主的 bg/fg/fs)
  const bcol = await cornerBadges(p, getIcon);
  if (bcol.length > 1) throw new DrawError('长条上的角标最多一枚 —— 图标小,双角挤');
  if (bcol.length) parts.push(badgeOnStage(stage, bcol[0], badgeOpts(p, 'b.', primary, true, pfx), W, 24).svg);
  const head = themeHead(theme, primary, pfx) + cardDefs(!!flat, pfx);
  return svgDoc(W, 24, parts.join(''), pxOf(p, 48), `${id} ${text}`, head, cardOn ? CARD_PAD : 0, monoStyle(p, theme));
}

/** icon-text-v —— 上图下文:色台在上,标题(可选副标题)在下,宽度固定 24 */
async function barV(p: URLSearchParams, getIcon: GetIcon): Promise<string> {
  const { icon, id } = await needIcon(p, getIcon);
  const text = (p.get('text') || '').replace(/\r/g, '').slice(0, 80);
  const sub = (p.get('sub') || '').replace(/\r/g, '').slice(0, 60);
  if (!text.trim() && !sub.trim()) throw new DrawError(`缺 text,如 /draw/icon-text-v?icon=${id || 'frame:door'}&text=入口`);
  const theme = themeOf(p);
  const primary = primaryOf(p, icon);
  const lines = splitLines(text);
  const subLines = splitLines(sub);
  let fs1 = num(p, 'fs', 7, 3, 16);
  let fs2 = r2(fs1 * 0.72);
  // 宽度固定 24 —— 字太宽就缩号(左右各留 3,别贴着边)
  const emMax = Math.max(...lines.map((s) => textW(s, 1)), ...subLines.map((s) => textW(s, 1)), 0.001);
  const fsMax = r2(18 / emMax);
  if (fs1 > fsMax) {
    fs1 = fsMax;
    fs2 = r2(fs1 * 0.72);
  }
  const block = (f1: number, f2: number) => {
    const l1 = f1 * 1.22, l2 = f2 * 1.3, g = subLines.length ? f1 * 0.42 : 0;
    return { h: l1 * lines.length + g + l2 * subLines.length, l1, l2, g };
  };
  const bk = block(fs1, fs2);
  const stage: Box = { x: (24 - STAGE_V) / 2, y: 3, w: STAGE_V, h: STAGE_V };
  const fg = p.get('fg') ? color(p, 'fg', '#0f172a') : '';
  const mut = p.get('muted') ? color(p, 'muted', '#64748b') : '';
  const pfx = pfxOf([theme, primary, fg, mut, p.get('bg') || ''].join('|'));
  // 角标先摆(不钳下沿):底角下探时文字让位
  const bcol = await cornerBadges(p, getIcon);
  if (bcol.length > 1) throw new DrawError('长条上的角标最多一枚 —— 图标小,双角挤');
  const bo = badgeOpts(p, 'b.', primary, true, pfx);
  const bl = bcol.length ? badgeOnStage(stage, bcol[0], bo, 24, Infinity) : null;
  const textTop = r2(Math.max(stage.y + STAGE_V + 2.2, (bl ? bl.y1 : 0) + 0.6));
  const H = r2(textTop + bk.h + 2.5);
  const texts =
    lines
      .map((s, i) =>
        s.trim()
          ? textEl({ x: 12, y: r2(textTop + bk.l1 * (i + 0.5)), fs: fs1, s, fill: fg || undefined, cls: fg ? undefined : `${pfx}-ink`, anchor: 'middle', weight: 600, ls: trackOf(s) })
          : '',
      )
      .join('') +
    subLines
      .map((s, j) =>
        s.trim()
          ? textEl({ x: 12, y: r2(textTop + bk.l1 * lines.length + bk.g + bk.l2 * (j + 0.5)), fs: fs2, s, fill: mut || undefined, cls: mut ? undefined : `${pfx}-mut`, anchor: 'middle', weight: 400, ls: trackOf(s) })
          : '',
      )
      .join('');
  const flat = p.get('bg');
  const cardOn = theme !== 'plain' || flat != null;
  const hair = r2(H / 48);
  const parts: string[] = [];
  if (cardOn) parts.push(cardFace(24, H, num(p, 'r', 6, 0, 12), hair, flat ? color(p, 'bg', '#eef2f7') : null, pfx));
  if (theme !== 'plain') parts.push(glowFace(stage, pfx), stageFace(stage, hair, pfx));
  parts.push(iconOnStage(icon, stage, 2), texts);
  if (bl) parts.push(bl.svg);
  const head = themeHead(theme, primary, pfx) + cardDefs(!!flat, pfx);
  return svgDoc(24, H, parts.join(''), pxOf(p, 48), `${id} ${text}`, head, cardOn ? CARD_PAD : 0, monoStyle(p, theme));
}

// 叠加的摆法(#12):h 左右 / v 上下 / grid 四格 / tri 上一下二(△)/ tri-inv 上二下一(▽)
// d = 两枚图标「重心」之间的距离,单位是 icon 大小:1 = 挨着,1/2 = 压掉一半,0 = 完全叠上。
// 画布按图形的并集算 —— 间距变了,画布跟着变,不留空地。
interface StackLayout {
  n: number;
  /** 默认的重心距离(单位:icon 大小) */
  def: number;
  /** 一枚图标占多大(24 系里的边长) */
  size: number;
  /** 第 i 枚的重心位置(单位:icon 大小,相对第一枚) */
  at: (i: number, d: number) => [number, number];
}
const STACK_LAYOUTS: Record<string, StackLayout> = {
  // 默认 d=1:两枚挨着。压到 1/2 或 1/3 两枚同类的图形会糊成一团 ——
  // 要「盖住」的关系才用小 d(服务器挡着防火墙那种)。
  h: { n: 2, def: 1, size: 24, at: (i, d): [number, number] => (i ? [d, 0] : [0, 0]) },
  v: { n: 2, def: 1, size: 24, at: (i, d): [number, number] => (i ? [0, d] : [0, 0]) },
  grid: { n: 4, def: 1, size: 12, at: (i, d): [number, number] => [[0, 0], [d, 0], [0, d], [d, d]][i] as [number, number] },
  tri: { n: 3, def: 1, size: 12, at: (i, d): [number, number] => [[0, 0], [-d / 2, d * 0.87], [d / 2, d * 0.87]][i] as [number, number] },
  'tri-inv': { n: 3, def: 1, size: 12, at: (i, d): [number, number] => [[0, 0], [-d / 2, -d * 0.87], [d / 2, -d * 0.87]][i] as [number, number] },
};

/** stack —— 几枚图标摆成一枚(左右 / 四格 / 三角 / 倒三角);每项可带一枚角标:icons=infra:disk-array?rl=x2,aws:ec2 */
async function stack(p: URLSearchParams, getIcon: GetIcon): Promise<string> {
  const layout = p.get('layout') || 'h';
  const L = STACK_LAYOUTS[layout];
  if (!L) throw new DrawError(`layout 只认 ${Object.keys(STACK_LAYOUTS).join(' / ')},收到:${layout}`);
  const raw = (p.get('icons') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, STACK_ICONS_MAX);
  // h / v 的枚数不写死(表达式那边 2–5 枚);grid / tri 是特定的摆法,枚数得对上
  const free = layout === 'h' || layout === 'v';
  if (raw.length < 2 || (!free && raw.length !== L.n)) {
    throw new DrawError(
      free
        ? `layout=${layout} 要 2–5 枚图标,给了 ${raw.length} 枚 —— icons=以逗号分隔,如 icons=aws:ec2,aws:s3`
        : `layout=${layout} 要 ${L.n} 枚图标,给了 ${raw.length} 枚 —— icons=以逗号分隔,如 icons=aws:ec2,aws:s3`,
    );
  }
  // 项内只能有一枚角标修饰(逗号分隔,项内没有 &):id?rl=x2
  const items = await Promise.all(raw.map(async (s) => {
    const q = s.indexOf('?');
    if (q < 0) return { id: s, badge: null as BadgeSpec | null };
    const rest = s.slice(q + 1);
    const m = /^([A-Za-z-]+)=([^&]+)$/.exec(rest);
    const pos = m && POS_ALIAS[m[1]];
    if (!pos) throw new DrawError(`叠加项只能带一枚角标修饰(${s})—— 写法:infra:disk-array?rl=x2`);
    const val = m![2];
    if (val.startsWith('@')) {
      const bid = val.slice(1, 60);
      const ic = await resolveIcon(bid, getIcon);
      return { id: s.slice(0, q), badge: { pos, text: bid, icon: ic } };
    }
    return { id: s.slice(0, q), badge: { pos, text: val.slice(0, 12) } };
  }));
  const icons = await Promise.all(items.map((x) => getIcon(x.id)));
  icons.forEach((ic, i) => {
    if (!ic) throw new DrawError(`找不到图标 ${items[i].id} —— 去首页查 id:/`);
  });
  // 摆位:重心之间的距离 d(单位:icon 大小)定,画布按图形的并集算
  const sz = num(p, 'sz', L.size, 4, 48);
  const d = num(p, 'd', L.def, 0, 4);
  const pts = items.map((_, i) => L.at(i, d));
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const W = r2((Math.max(...xs) - minX) * sz + sz + 2);
  const H = r2((Math.max(...ys) - minY) * sz + sz + 2);
  const ox = 1 + sz / 2 - minX * sz; // 第一枚重心的画布坐标
  const oy = 1 + sz / 2 - minY * sz;
  const boxes = pts.map(([cx, cy]) => ({ x: r2(ox + cx * sz - sz / 2), y: r2(oy + cy * sz - sz / 2), w: sz, h: sz }));
  const bo = badgeOpts(p, 'b.');
  const body = icons
    .map((ic, i) => {
      // 每枚角标跟它自己那枚图标的主色走
      const o = items[i].badge ? { ...bo, bg: bo.bgSet ? bo.bg : darkenTo(primaryOf(p, ic!), 4.5) } : bo;
      return iconNode(ic!, boxes[i]) + (items[i].badge ? badgeOnBox(boxes[i], items[i].badge!, o, ic, W, H).svg : '');
    })
    .join('');
  return svgDoc(W, H, body, pxOf(p, null), items.map((x) => x.id).join(' + '), '', 0, monoStyle(p));
}

// ---------------------------------------------------------------- 入口

/**
 * 合成表达式 → 产物。
 *
 * 表达式是糖:底下还是那套 kind + 参数,渲染器一个都没改。
 * 样式参数(theme/style/scale/ink/px)从查询串来 —— 表达式里没有 ? &,走私不了。
 */
export async function renderExpr(
  expr: string,
  getIcon: GetIcon,
  extra?: URLSearchParams,
): Promise<string> {
  let kind: string;
  let params: Record<string, string>;
  try {
    const node = parseExpr(expr);
    const isIcon = async (id: string): Promise<boolean> => {
      // ⚠️ 这里**不能**把错吞成「不是图标」。
      // 「这一枚没有」(getIcon 回来是 null)与「取的时候炸了」(getIcon 抛错)
      // 是两回事 —— 吞掉的话,网络抖一下就会被当成「这一枚不是图标」⇒
      // 报「表达式里至少要有一枚图标」,把用户引到完全错误的方向。
      // ⇒ 错照原样抛出去(ExprError 那一层会转成 DrawError)。
      return !!(await getIcon(id));
    };
    ({ kind, params } = await compileExpr(node, isIcon));
  } catch (e) {
    if (e instanceof ExprError) throw new DrawError(e.message);
    throw e;
  }
  const p = new URLSearchParams(extra);
  for (const [k, v] of Object.entries(params)) p.set(k, v);
  return renderDraw(kind, p, getIcon);
}

/**
 * 那一枚自己的风格 + 全局的微调 —— 微调照样作用在它身上。
 *
 * `#(macaron)` 给的是**色表**(那一枚用哪一族);`?hue=&sat=&light=&stroke=&ink=`
 * 是全局的微调 —— 那是两回事,所以一枚带自己的色表时,微调不该被丢掉。
 * (从前是「自己的色表整个顶掉全局的」—— 微调跟着没了,那一枚怎么调都不动。)
 */
function mergeStyle(own: Style, p: URLSearchParams): Style {
  const num = (k: string): number | undefined => {
    const raw = p.get(k);
    if (raw == null || raw === '') return undefined;
    const v = Number(raw);
    return Number.isFinite(v) ? v : undefined;
  };
  const hue = num('hue');
  const sat = num('sat');
  const light = num('light');
  const stroke = num('stroke');
  const ink = p.get('ink') || undefined;
  return {
    ...own,
    hue: hue ?? own.hue ?? 0,
    sat: sat ?? own.sat,
    light: light ?? own.light,
    ink: ink ?? own.ink,
    strokeScale: stroke ?? own.strokeScale ?? 1,
  };
}

export async function renderDraw(kind: string, p: URLSearchParams, getIcon: GetIcon): Promise<string> {
  // 配色:palette=macaron 之类 —— 取图标时就换好色,后面各 kind 不用管
  // (style= 是角标的形状:disc / bubble —— 两个参数各管各的)
  const style = styleFromParams(p);
  // 风格给了墨色就用它 —— currentColor 那批(Simple Icons / bootstrap / IconPark)
  // 靠 currentColor 取色,不改的话它们在风格切换下纹丝不动 ✗
  if (style?.ink && !p.get('ink')) p.set('ink', style.ink);
  // 取图标时带上风格:id 后面可以跟一段 `#(macaron)` —— 那一枚用那个风格,
  // 没跟的用全局风格(palette=)。所以不同部分可以不同风格 ✓
  const src: GetIcon = async (id: string) => {
    const [bare, own] = splitStyle(id);
    let st = style;
    if (own) {
      const ownSt = styleOf(own);
      // ⚠️ `Object.keys(Map)` 恒为 `[]` ⇒ 这条消息后面永远是空的
      // ⇒ 要用 `[...STYLE_BY_ID.keys()]`
      // (第一档没有名字 —— 「原版」,不列出来,免得前面挂个空的)
      const names = [...STYLE_BY_ID.keys()].filter(Boolean);
      if (!ownSt) throw new DrawError(`不认的风格「${own}」—— 风格有:${names.join(' / ')}`);
      st = mergeStyle(ownSt, p);
    }
    const ic = await getIcon(bare);
    if (!ic) return ic;
    // 消毒放在**共用这一层** —— 库里的图标也要过,不然 `<script>` 原样进产物
    // (库里的是干净的,消毒不改变现有输出 ✓)
    const clean: IconSrc = { ...ic, body: sanitizeIcon(ic.body) };
    if (!st) return clean;
    const out = { ...clean, body: restyleBody(clean.body, st) };
    // 线稿那批的 currentColor 挂在**根标签**上(bootstrap / IconPark / SI)——
    // 正文的替换够不着它,根上的也要换成这一档的墨色
    // (不然一半以上的图标在风格切换下纹丝不动 ✗)
    if (st.ink) {
      if (out.fill === 'currentColor') out.fill = st.ink;
      if (out.stroke === 'currentColor') out.stroke = st.ink;
    }
    return out;
  };
  switch (kind) {
    case 'icon': return plain(p, src);
    case 'badge': return badge(p, src);
    case 'in': return inFrame(p, src);
    case 'icon-text': return bar(p, src, false);
    case 'text-icon': return bar(p, src, true);
    case 'icon-text-v': return barV(p, src);
    case 'stack': return stack(p, src);
    default:
      throw new DrawError(`不认识的 kind:${kind || '(空)'}。可用:${KINDS.join(' / ')};可视化编辑在 /editor`);
  }
}

// ---------------------------------------------------------------- 合成 id

// 紧凑写法(给 /api/icons.json 与 draw 侧用,即 #12 里的提议):
//   infra:disk?rl=x2                 → badge,右下角 x2
//   infra:disk?rl=x2&lu=新           → badge,双角标(一角一枚,角点键即角标)
//   infra:disk?right-lower=120+      → 同上(长写)
//   frame:terminal?text=x-cmd        → 框内文字
//   frame:whiteboard?in=common:atom  → 框内图标
export interface ComposedSpec {
  base: string;
  kind: string;
  params: URLSearchParams;
}

export function parseComposedId(id: string): ComposedSpec | null {
  const q = id.indexOf('?');
  if (q < 0) return null;
  const base = id.slice(0, q);
  // 合成 id 整体是外层 ids= 参数的一个值,+ 在外层已解码成字面加号;
  // 再过一遍 URLSearchParams 会把 + 当空格 —— 先转义掉,120+ 才能活下来
  const params = new URLSearchParams(id.slice(q + 1).replace(/\+/g, '%2B'));
  params.set('icon', base);
  // kind 显式给出时说了算(长条/上图下文/叠加的修饰键跟 badge、in 撞,反推不出来);
  // 没给才按修饰键反推 —— 老写法(infra:disk?rl=x2 / frame:board?text=x)照旧
  let kind = params.get('kind') || '';
  if (kind) {
    if (!(KINDS as readonly string[]).includes(kind)) throw new DrawError(`kind 只认 ${KINDS.join(' / ')},收到:${kind}`);
    params.delete('kind');
  } else {
    for (const k of [...params.keys()]) {
      // 角点键原样保留(badge 原生认,几个键就是几枚角标)
      if (POS_ALIAS[k]) kind = 'badge';
    }
    if (!kind && (params.has('text') || params.has('in'))) kind = 'in';
    // 只带调色参数(infra:server?palette=macaron)—— 那是「一枚图标换个色」✓
    if (!kind && (params.has('palette') || params.has('hue') || params.has('sat'))) kind = 'icon';
  }
  if (!kind) return null;
  return { base, kind, params };
}
