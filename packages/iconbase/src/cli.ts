#!/usr/bin/env node
// iconbase 命令行 —— 数据从数据仓的 release 取,合成在本地算。
// 不依赖站点:站点活着与否,这个命令都能用。
import { Iconbase } from './index.js';
import { RELEASE_BASE } from './release.js';

const args = process.argv.slice(2);
const flag = (n: string, d: string | null = null) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const has = (n: string) => args.includes(n);
const rest = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));

const SITE = flag('--site', 'https://x-cmd.com/iconbase');
const release = flag('--release', RELEASE_BASE);
const ib = new Iconbase({ release });

const usage = `iconbase —— 架构图图标库的命令行

  iconbase search <词> [--limit N]           搜图标
  iconbase get <id> [--out 文件]             取一枚图标的 SVG
  iconbase compose <kind> [--icon X] [--rl Y] [--c Z] [--text T] [--icons a,b] [--layout h]
  iconbase icons --ids a,b                   取图标(data URI,给内嵌用)
  iconbase index                              分类与每类多少枚
  iconbase api                                打印基址

  --release <地址>  release 基址(默认 ${RELEASE_BASE})
  --site <地址>     站点基址(默认线上)
  --help            这段话`;

if (!rest.length || has('--help')) {
  console.log(usage);
  process.exit(has('--help') ? 0 : 1);
}

const cmd = rest[0];
try {
  if (cmd === 'api') {
    console.log(release);
    console.log(SITE);
  } else if (cmd === 'index') {
    const idx = await ib.index();
    for (const c of idx.cats || []) console.log(`${String(c.cat).padEnd(14)}${String(c.count).padStart(6)}`);
  } else if (cmd === 'search') {
    const q = rest[1] || '';
    const hits = await ib.search(q, Number(flag('--limit', '20')));
    if (!hits.length) {
      console.log(`没有匹配「${q}」的图标`);
    } else {
      for (const h of hits) {
        const sib = h.siblings.length ? `  同概念:${h.siblings.slice(0, 3).join(' ')}` : '';
        console.log(`${h.id.padEnd(34)} ${(h.zh || h.descEn || '').padEnd(14)}${h.concept ? ' [' + h.concept + ']' : ''}${sib}`);
      }
      console.log(`\n${hits.length} 条`);
    }
  } else if (cmd === 'get') {
    const id = rest[1];
    if (!id) throw new Error('要给图标 id');
    const svg = await ib.get(id);
    const out = flag('--out');
    if (out) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(out, svg);
      console.log(`写到 ${out}`);
    } else {
      console.log(svg);
    }
  } else if (cmd === 'compose') {
    const kind = rest[1];
    if (!kind) throw new Error('要给合成方式(badge / in / icon-text / text-icon / stack)');
    const svg = await ib.compose(kind, {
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
    });
    const out = flag('--out');
    if (out) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(out, svg);
      console.log(`写到 ${out}`);
    } else {
      console.log(svg);
    }
  } else if (cmd === 'icons') {
    const ids = flag('--ids');
    if (!ids) throw new Error('要给 --ids');
    console.log(JSON.stringify(await ib.icons(ids), null, 1));
  } else {
    console.error(`不认识的命令:${cmd}\n\n${usage}`);
    process.exit(1);
  }
} catch (err: any) {
  console.error(String(err.message || err));
  process.exit(2);
}
