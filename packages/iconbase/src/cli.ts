#!/usr/bin/env node
// iconbase 命令行 —— 数据从数据仓的 release 取,合成在本地算。
// 不依赖站点:站点活着与否,这个命令都能用。
import { Iconbase } from './index.js';
import { RELEASE_BASE } from './release.js';
import { MESSAGES, detectLang, usageText } from './i18n.mjs';
import { escapeTerminal } from './safe.ts';

// '--' 之后都是位置参数(跟别处的命令行一个规矩)—— 搜以 '-' 开头的词时要用
const argv = process.argv.slice(2);
const cut = argv.indexOf('--');
const args = cut < 0 ? argv : argv.slice(0, cut);
const after = cut < 0 ? [] : argv.slice(cut + 1);

const flag = (n: string, d: string | null = null) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const has = (n: string) => args.includes(n);
const rest = [
  ...args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--'))),
  ...after,
];

const SITE = flag('--site', 'https://x-cmd.com/iconbase');
const release = flag('--release', RELEASE_BASE);
const ib = new Iconbase({ release });

// 文案的语言与内容 —— 与库里报的错共用一份(见 i18n.ts)
const lang = detectLang(flag('--lang', process.env.ICONBASE_LANG || ''));
const T = MESSAGES[lang];
// 库那层的报错也用同一门语言
process.env.ICONBASE_LANG = lang;
const usage = usageText(lang, RELEASE_BASE);

// 每个命令要几个位置参数
const ARITY: Record<string, number> = { api: 0, index: 0, search: 1, get: 1, compose: 1, icons: 0 };

// compose 的 kind —— 给了就是老写法,没给就是表达式(新写法)
const KINDS = ['icon', 'badge', 'in', 'icon-text', 'text-icon', 'icon-text-v', 'stack'];

if (!rest.length || has('--help')) {
  console.log(usage);
  process.exit(has('--help') ? 0 : 1);
}

const cmd = rest[0];
try {
  if (!(cmd in ARITY)) {
    console.error(`${T.unknownCmd(cmd)}\n\n${usage}`);
    process.exit(2);
  }
  const want = ARITY[cmd];
  if (rest.length - 1 > want) {
    throw new Error(T.extraArgs(rest.slice(1 + want).join(' ')));
  }
  if (want > 0 && !rest[1]) {
    throw new Error(T.needArg(cmd));
  }
  if (cmd === 'api') {
    console.log(release);
    console.log(SITE);
  } else if (cmd === 'index') {
    const idx = await ib.index();
    // 分类名是 release 给的 —— 控制字符要转义(ESC 序列能清屏、改标题、改剪贴板)
    for (const c of idx.cats || []) {
      console.log(`${escapeTerminal(String(c.cat)).padEnd(14)}${String(c.count).padStart(6)}`);
    }
  } else if (cmd === 'search') {
    const q = rest[1];
    const hits = await ib.search(q, Number(flag('--limit', '20')));
    if (!hits.length) {
      console.log(escapeTerminal(T.noMatch(q)));
    } else {
      for (const h of hits) {
        const sib = h.siblings.length ? `${T.sibling}${h.siblings.slice(0, 3).join(' ')}` : '';
        const name = lang === 'en' ? (h.descEn || h.zh || '') : (h.zh || h.descEn || '');
        // id / 名字 / 概念 / 兄弟都是 release 给的 —— 控制字符要转义
        console.log(
          `${escapeTerminal(h.id).padEnd(34)} ${escapeTerminal(name).padEnd(14)}` +
            `${h.concept ? ' [' + escapeTerminal(h.concept) + ']' : ''}${escapeTerminal(sib)}`,
        );
      }
      console.log(T.hits(hits.length));
    }
  } else if (cmd === 'get') {
    const id = rest[1];
    const svg = await ib.get(id);
    const out = flag('--out');
    if (out) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(out, svg);
      console.log(escapeTerminal(T.written(out)));
    } else {
      // 原样输出 —— SVG 自带结尾换行,再补一个就重了(重定向到文件时要一字不差)
      process.stdout.write(svg);
    }
  } else if (cmd === 'compose') {
    const kind = rest[1];
    // kind 是那几个固定的名字 → 老写法;否则就是一段表达式(新写法)
    const svg = KINDS.includes(kind) ? await ib.compose(kind, {
      icon: flag('--icon'),
      icons: flag('--icons'),
      text: flag('--text'),
      in: flag('--in'),
      rl: flag('--rl'),
      ll: flag('--ll'),
      ru: flag('--ru'),
      lu: flag('--lu'),
      c: flag('--c'),
      layout: flag('--layout'),
      d: flag('--d'),
      ink: flag('--ink'),
      scale: flag('--scale'),
      px: flag('--px'),
      theme: flag('--theme'),
    }) : await ib.draw(kind);
    const out = flag('--out');
    if (out) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(out, svg);
      console.log(escapeTerminal(T.written(out)));
    } else {
      process.stdout.write(svg);
    }
  } else if (cmd === 'icons') {
    const ids = flag('--ids');
    if (!ids) throw new Error(T.needIds);
    // data URI 里是 base64,不会带控制字符;但转义一下不吃亏
    console.log(escapeTerminal(JSON.stringify(await ib.icons(ids), null, 2)));
  }
} catch (err: any) {
  console.error(escapeTerminal(String(err.message || err)));
  process.exit(2);
}
