/**
 * icon 风格 —— 给定一套色表,把图标的颜色适配过去。
 *
 * 想法:风格是**整体气质**,不是逐枚的精确值 —— 所以按「色相取色表里最近的,
 * 饱和度与明度往那一档拉」来换,而不是给一万八千多枚逐个指定颜色。
 *
 * 三条不变:
 * - **中性色不动**(白/灰/黑)—— 图标的结构靠它们撑着,一染色就散了
 * - **currentColor 不动** —— 单色那批靠它取色
 * - 明度保留图标自己的明暗关系 —— 深的还是深的,只是整体挪一挪
 */

export interface Style {
  id: string;
  /** 中文名 */
  label: string;
  /** 色表:按色相取最近的那个(具体颜色不参与计算,只有色相参与 ✓) */
  palette: string[];
  /** 目标饱和度(0-1) */
  sat: number;
  /** 目标明度(0-1) */
  light: number;
  /** 中性色也跟着挪吗(暗夜那套:白变深) */
  neutralLight?: number;
  /** 线稿那批(currentColor)的颜色 —— 空字符串就是不动 */
  ink?: string;
  /** 描边粗细的倍数(线稿缩到 7px 会糊,得加粗) */
  strokeScale?: number;
}

import STYLE_DATA from './styles.json' with { type: 'json' };

/** 八种风格 —— 色表在 styles.json(一份为准 ✓;构建也读它,页面上的按钮跟这儿不会走偏) */
export const STYLES: Style[] = STYLE_DATA as unknown as Style[];

export const STYLE_BY_ID = new Map(STYLES.map((s) => [s.id, s]));

interface RGB {
  r: number;
  g: number;
  b: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function parseHex(hex: string): RGB | null {
  const h = hex.replace(/^#/, '');
  if (!/^[0-9a-f]+$/i.test(h)) return null;
  const n = h.length === 3 || h.length === 4 ? h.slice(0, 3).split('').map((x) => x + x).join('') : h.slice(0, 6);
  return {
    r: parseInt(n.slice(0, 2), 16),
    g: parseInt(n.slice(2, 4), 16),
    b: parseInt(n.slice(4, 6), 16),
  };
}

function hexOf(c: RGB): string {
  const h = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function hslOf(c: RGB): { h: number; s: number; l: number } {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  const l = (mx + mn) / 2;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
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

/** 两个色相差多少(0-180) */
function hueGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * 色表里在某个色相上的颜色 —— **落在两个锚点之间插值**,不硬吸附。
 *
 * 早先的做法是「取最近的那个锚点」,问题有两个:
 * 一是看得出台阶(十个锚点,色相在锚点之间跳);二是图标自己的色相细节全丢了
 * (橙色的图标一下变成米色,认不出是它了)。插值 + 保留明暗关系就都还在。
 */
function paletteAt(palette: string[], h: number): { h: number; s: number; l: number } | null {
  const arr = palette
    .map((c) => {
      const rgb = parseHex(c);
      return rgb ? hslOf(rgb) : null;
    })
    .filter((x): x is { h: number; s: number; l: number } => !!x);
  if (!arr.length) return null;
  if (arr.length === 1) return arr[0];
  const sorted = [...arr].sort((a, b) => a.h - b.h);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    const b = sorted[(i + 1) % sorted.length];
    const gap = (b.h - a.h + 360) % 360 || 360;
    const off = (h - a.h + 360) % 360;
    if (off <= gap) {
      const t = gap ? off / gap : 0;
      return {
        h: (a.h + gap * t) % 360,
        s: a.s + (b.s - a.s) * t,
        l: a.l + (b.l - a.l) * t,
      };
    }
  }
  return sorted[0];
}

/** 一个颜色换到那套色表上 */
export function remapColor(hex: string, style: Style): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const { h, s, l } = hslOf(rgb);
  // 极简:去色(灰度)—— 明暗关系留着,结构才不散。
  // (早先试过「全部 currentColor」,多色的图标会糊成一块白:深浅一视同仁,细节全没了)
  if (style.id === 'mono') return hexOf(hsl2rgb(h, 0, clamp(l, 0.08, 0.96)));
  // 中性色(白/灰/黑)不动 —— 结构靠它们撑着,一染色就散了
  const neutral = s < 0.12 || l > 0.92 || l < 0.08;
  if (neutral) {
    if (style.neutralLight == null) return hexOf(rgb);
    // 暗夜那套:白变深
    return hexOf(hsl2rgb(h, s, clamp(style.neutralLight + (l - 0.5) * 0.5, 0.05, 0.95)));
  }
  const target = paletteAt(style.palette, h);
  if (!target) {
    // 没有色表(纯参数那一档):色相不动,只改浓淡与明暗
    return hexOf(
      hsl2rgb(
        h,
        style.sat * (0.55 + 0.45 * Math.min(1, s / 0.55)),
        clamp(style.light + (l - 0.5) * 0.6, 0.06, 0.96),
      ),
    );
  }
  // 色相:落在色表的插值上(那一套的family ✓,但不是硬吸附 ✓)
  // 饱和度:风格说了算,但保留图标自己的浓淡(本来就淡的别被拉艳 ✗)
  const ns = style.sat * (0.55 + 0.45 * Math.min(1, s / 0.55));
  // 明度:往那一档挪,但保留图标自己的明暗关系 —— 结构在那儿 ✓
  const nl = clamp(style.light + (l - 0.5) * 0.6, 0.06, 0.96);
  return hexOf(hsl2rgb(target.h, ns, nl));
}

/**
 * 把一段 SVG 正文换到那套色表上。
 *
 * 改的是 `fill="#xxx"` / `stroke="#xxx"` / `stop-color` 与内联的 `fill:#xxx` ✓;
 * `currentColor` 与命名色不动 ✓。
 */
export function restyleBody(body: string, style: Style): string {
  const swap = (hex: string) => remapColor(hex, style);
  let out = body
    .replace(
      /((?:fill|stroke|stop-color|flood-color|lighting-color)=")(#[0-9a-fA-F]{3,8})(")/g,
      (_m, pre, hex, post) => `${pre}${swap(hex)}${post}`,
    )
    .replace(
      /((?:fill|stroke|stop-color)\s*:\s*)(#[0-9a-fA-F]{3,8})/g,
      (_m, pre, hex) => `${pre}${swap(hex)}`,
    );
  // 线稿那批靠 currentColor 取色 —— 给它风格自己的墨色
  // (不改的话,一半以上的图标在风格切换下纹丝不动 ✗)
  if (style.ink) {
    out = out.replace(/currentColor/g, style.ink);
  }
  // 描边加粗:线稿缩到 7px 会糊
  const sc = style.strokeScale ?? 1;
  if (sc !== 1) {
    out = out.replace(/\sstroke-width="([\d.]+)"/gi, (_m, w) => ` stroke-width="${(parseFloat(w) * sc).toFixed(2)}"`);
  }
  return out;
}

/**
 * 风格 id → 风格;没有这一档就是 null。
 *
 * 风格是**参数化**的:命名的那几档只是常用参数的一组别名,
 * URL 上直接写参数也行(后台按参数生成 ✓):
 *
 *   draw/icon?icon=infra:server&palette=macaron
 *   draw/icon?icon=infra:server&hue=20&sat=0.5&light=0.75
 *   draw/icon?icon=infra:server&palette=macaron&sat=0.7   ← 在那档的基础上改
 */
export function styleOf(id: string | null | undefined): Style | null {
  if (!id) return null;
  return STYLE_BY_ID.get(id) ?? null;
}

/** 从 URL 参数拼出一档风格 —— 命名那档打底,参数逐项覆盖 */
export function styleFromParams(p: URLSearchParams): Style | null {
  const base = styleOf(p.get('palette'));
  const num = (k: string): number | undefined => {
    const raw = p.get(k);
    if (raw == null || raw === '') return undefined;
    const v = Number(raw);
    return Number.isFinite(v) ? v : undefined;
  };
  const hue = num('hue');
  const sat = num('sat');
  const light = num('light');
  const ink = p.get('ink') || undefined;
  const stroke = num('stroke');
  if (!base && hue == null && sat == null && light == null && !ink && stroke == null) return null;
  const b = base ?? { id: 'custom', label: '自定义', palette: [], sat: 0.5, light: 0.6 };
  return {
    ...b,
    id: base ? b.id : 'custom',
    label: base ? b.label : '自定义',
    // 色相:给的是「往哪边转」(度),不是绝对色相 —— 命名那档的色相不变
    palette: hue == null ? b.palette : shiftPalette(b.palette, hue),
    sat: sat ?? b.sat,
    light: light ?? b.light,
    ink: ink ?? b.ink,
    strokeScale: stroke ?? b.strokeScale ?? 1,
  };
}

/** 整张色表转一个角度 —— 「换个色相方向」用 */
function shiftPalette(palette: string[], deg: number): string[] {
  return palette.map((c) => {
    const rgb = parseHex(c);
    if (!rgb) return c;
    const { h, s, l } = hslOf(rgb);
    return hexOf(hsl2rgb(h + deg, s, l));
  });
}
