import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 合成的金标准用例。
 *
 * **为什么要有这个**:引擎的输出是**给用户看的图** —— 差一个像素就是不一样的东西。
 * 以前「两处引擎不许走偏」靠的是把两份源码 diff 一下;但只要有一处改了输出
 * (哪怕是故意的),两边都会一起变 ⇒ diff 看不出来。
 *
 * ⇒ 这里把输出**钉成哈希**:改引擎 ⇒ 哈希变 ⇒ 立刻知道,且知道是哪一条变了。
 *
 * 覆盖面(照着引擎的能力一条条列):
 *   - 每一种 kind(badge / in / icon-text / text-icon / icon-text-v / stack)
 *   - 每一种记号(^ 角标 · -- 左右 · || 上下 · {} 文字 · : 形状 · #() 风格)
 *   - 每一种主题(light / dark / plain / auto)
 *   - 每一类参数(位置 / 颜色 / 尺寸 / 画布 / 墨色 / 主题)
 *   - 框型图标(带 data-inner,摆位靠它)与单色图标(currentColor)
 *
 * 图标源是**真图标**(构建后的那几枚,见 fixtures/icons/)—— 夹具里不放生成的假图,
 * 因为假图碰不到真实图标那些边角(圆角、内框、描边)。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** 夹具里的图标: id → 文件名(去掉 .svg) */
export const FIXTURES = {
  'infra:server': 'infra-server',
  'frame:whiteboard': 'frame-whiteboard',
  'frame:blackboard': 'frame-blackboard',
  'people:adult': 'people-adult',
  'common:atom': 'common-atom',
  'si:github': 'si-github',
  'travel:castle': 'travel-castle',
  'dev:requirement': 'dev-requirement',
  'noto:0023': 'noto-0023',
  'iconpark:pad': 'iconpark-pad',
};

/** 读夹具图标,给引擎当 getIcon 用 */
export function fixtureGetIcon(parseIconSvg) {
  const cache = new Map();
  return async (id) => {
    const name = FIXTURES[id];
    if (!name) return null;
    let raw = cache.get(name);
    if (raw === undefined) {
      try {
        raw = readFileSync(join(HERE, 'icons', `${name}.svg`), 'utf8');
      } catch {
        raw = null;
      }
      cache.set(name, raw);
    }
    if (raw === null) return null;
    return parseIconSvg(raw);
  };
}

/**
 * 用例表。
 *
 * kind 的那几个是 `renderDraw(kind, params, getIcon)`;
 * expr 的那几个是 `renderExpr(expr, getIcon, params)`。
 */
export const CASES = [
  // ---- 一枚就完事 ----
  { name: 'expr/单枚', expr: 'infra:server' },
  { name: 'expr/单枚-单色', expr: 'si:github' },
  { name: 'expr/单枚-位图集', expr: 'noto:0023' },
  { name: 'expr/单枚-currentColor', expr: 'iconpark:pad' },

  // ---- 角标 ----
  { name: 'expr/角标-右上', expr: 'infra:server^{2}' },
  { name: 'expr/角标-右下', expr: 'infra:server_{2}' },
  { name: 'expr/角标-左上', expr: 'infra:server^{新}' },
  { name: 'expr/角标-左下', expr: 'infra:server_{新}' },
  { name: 'expr/角标-两个角', expr: 'infra:server^{新}_x2' },
  { name: 'expr/角标-带横杠', expr: 'infra:server--x2' },

  // ---- 左右与上下 ----
  { name: 'expr/左右', expr: 'infra:server--people:adult' },
  { name: 'expr/左右-三个', expr: 'infra:server--people:adult--common:atom' },
  { name: 'expr/上下', expr: 'infra:server||people:adult' },
  { name: 'expr/上下-三个', expr: 'infra:server||people:adult||common:atom' },

  // ---- 文字进图里 ----
  { name: 'expr/框里写字', expr: 'frame:whiteboard{你好}' },
  { name: 'expr/框里写英文', expr: 'frame:whiteboard{API}' },
  { name: 'expr/黑板里写字', expr: 'frame:blackboard{hi}' },

  // ---- 形状摆法 ----
  { name: 'expr/三角', expr: 'tri:(infra:server)(people:adult)(common:atom)' },
  { name: 'expr/方框', expr: 'square:(infra:server)(people:adult)(common:atom)(travel:castle)' },
  { name: 'expr/三角套一个', expr: 'tri:(infra:server)(frame:whiteboard{hi})(common:atom)' },

  // ---- 风格后缀 ----
  { name: 'expr/风格后缀', expr: 'infra:server#(macaron)' },
  { name: 'expr/风格-框', expr: 'frame:whiteboard#(macaron)' },

  // ---- 旧的写法(带 ? 的合成 id) ----
  { name: 'expr/旧写法-角标', expr: 'infra:server?rl=x2' },
  { name: 'expr/旧写法-框内', expr: 'frame:whiteboard?text=hi' },

  // ---- kind 那一族 ----
  { name: 'draw/icon', kind: 'icon', params: { icon: 'infra:server' } },
  { name: 'draw/badge', kind: 'badge', params: { icon: 'infra:server', rl: 'x2' } },
  { name: 'draw/badge-四角', kind: 'badge', params: { icon: 'infra:server', rl: 'x2', ll: '1', ru: '2', lu: '3' } },
  { name: 'draw/in', kind: 'in', params: { icon: 'frame:whiteboard', in: 'common:atom' } },
  { name: 'draw/in-文字', kind: 'in', params: { icon: 'frame:whiteboard', text: 'hi' } },
  { name: 'draw/icon-text', kind: 'icon-text', params: { icon: 'infra:server', text: '服务器' } },
  { name: 'draw/text-icon', kind: 'text-icon', params: { icon: 'infra:server', text: '服务器' } },
  { name: 'draw/icon-text-v', kind: 'icon-text-v', params: { icon: 'infra:server', text: '服务器' } },
  { name: 'draw/stack', kind: 'stack', params: { icon: 'infra:server', icons: 'people:adult,common:atom' } },

  // ---- 主题 ----
  { name: 'theme/light', kind: 'icon', params: { icon: 'infra:server', theme: 'light' } },
  { name: 'theme/dark', kind: 'icon', params: { icon: 'infra:server', theme: 'dark' } },
  { name: 'theme/plain', kind: 'icon', params: { icon: 'infra:server', theme: 'plain' } },
  { name: 'theme/auto', kind: 'icon', params: { icon: 'infra:server', theme: 'auto' } },
  { name: 'theme/框-暗', kind: 'in', params: { icon: 'frame:blackboard', in: 'common:atom', theme: 'dark' } },

  // ---- 颜色与尺寸那几组参数 ----
  { name: 'param/色相', kind: 'icon', params: { icon: 'infra:server', hue: '120' } },
  { name: 'param/饱和', kind: 'icon', params: { icon: 'infra:server', sat: '0.2' } },
  { name: 'param/明度', kind: 'icon', params: { icon: 'infra:server', light: '0.8' } },
  { name: 'param/墨色', kind: 'icon', params: { icon: 'infra:server', ink: '#ff0000' } },
  { name: 'param/描边', kind: 'icon', params: { icon: 'infra:server', stroke: '#000000' } },
  { name: 'param/缩放', kind: 'icon', params: { icon: 'infra:server', scale: '0.8' } },
  { name: 'param/像素', kind: 'icon', params: { icon: 'infra:server', px: '48' } },
  { name: 'param/画布宽', kind: 'icon-text', params: { icon: 'infra:server', text: 'x', d: '40' } },

  // ---- 错的情形:输出得是错,不是空 ----
  { name: 'err/没有底图', expr: 'nosuch:icon' },
  { name: 'err/括号没闭', expr: 'tri:(infra:server)(people:adult' },
  { name: 'err/空表达式', expr: '' },
];
