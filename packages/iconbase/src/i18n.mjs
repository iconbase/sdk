// 文案的语言 —— CLI 说的话与库报的错都走这里。
//
// 默认英文:这个包发布在 npm 与 crates.io 上,读者是国际用户。
// 中文:`ICONBASE_LANG=zh`(CLI 上还有 `--lang zh`);都不给就看系统 locale
// (zh_* → 中文,其余英文)—— 跟 git / curl 一个规矩。

export function detectLang(explicit) {
  const want = (explicit || process.env.ICONBASE_LANG || '').toLowerCase();
  if (want === 'zh' || want === 'en') return want;
  const loc = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';
  return /^zh/i.test(loc) ? 'zh' : 'en';
}

export const MESSAGES = {
  zh: {
    unknownCmd: (c) => `不认识的命令:${c}`,
    extraArgs: (a) => `多出来的参数:${a}`,
    needArg: (c) => `「${c}」要一个参数`,
    noMatch: (q) => `没有匹配「${q}」的图标`,
    sibling: '  同概念:',
    hits: (n) => `\n${n} 条`,
    written: (f) => `写到 ${f}`,
    needIds: '要给 --ids',
    cannotFetch: (url, why) => `取不到 ${url} —— ${why}`,
  },
  en: {
    unknownCmd: (c) => `unknown command: ${c}`,
    extraArgs: (a) => `too many arguments: ${a}`,
    needArg: (c) => `command "${c}" needs an argument`,
    noMatch: (q) => `no icon matches "${q}"`,
    sibling: '  same concept: ',
    hits: (n) => `\n${n} hits`,
    written: (f) => `written to ${f}`,
    needIds: '--ids is required',
    cannotFetch: (url, why) => `cannot fetch ${url} — ${why}`,
  },
};


// --help 那段话 —— 两语各一份(它最长,单独放)
// release 基址由调用方给 —— 别在这儿引 release.js(那是循环依赖)
export const usageText = (lang, releaseBase) => ({
  zh: `iconbase —— 架构图图标库的命令行

  iconbase search <词> [--limit N]           搜图标
  iconbase get <id> [--out 文件]             取一枚图标的 SVG
  iconbase compose <表达式>                     合成(新写法:一段文本说清怎么合)
  iconbase compose <kind> [--icon X] [--rl Y]   合成(老写法:kind + 参数)
  iconbase icons --ids a,b                   取图标(data URI,给内嵌用)
  iconbase index                              分类与每类多少枚
  iconbase api                                打印基址

  --release <地址>  release 基址(默认 ${releaseBase})
  --site <地址>     站点基址(默认线上)
  --lang <zh|en>    文案语言(默认看系统 locale)
  --help            这段话`,
  en: `iconbase —— the command line for the architecture-diagram icon library

  iconbase search <term> [--limit N]        search icons
  iconbase get <id> [--out FILE]            fetch one icon as SVG
  iconbase compose <expression>             compose (new form: one line of text says how)
  iconbase compose <kind> [--icon X] [--rl Y]  compose (old form: a kind plus arguments)
  iconbase icons --ids a,b                  fetch icons as data URIs (for embedding)
  iconbase index                            the categories and how many icons each holds
  iconbase api                              print the base URLs

  --release <URL>  base URL of the release (default ${releaseBase})
  --site <URL>     base URL of the site (default the live one)
  --lang <zh|en>   language of this text (default: the system locale)
  --help           this message`,
})[lang];

