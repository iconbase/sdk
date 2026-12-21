/**
 * 引擎的入口 —— **浏览器与 Worker 用这个**,命令行用包的主入口。
 *
 * 为什么要单独一个入口:主入口里有 release(读文件、下载、解包)——
 * 那些是 node 的东西,浏览器跑不了。而引擎是**纯计算、零依赖**的
 * (只用浏览器的 API 与 URLSearchParams)⇒ 单独打一份,浏览器直接引。
 *
 * 这一份以前在 service 仓里也有一份拷贝(靠对拍脚本盯着)。
 * 引擎住在这里之后,只有一份 ⇒ 对拍那个差事没了。
 */

// 引擎主体:合成、解析、样式
export {
  DrawError,
  parseExpr,
  compileExpr,
  hasOperator,
  looksLikeExpr,
  splitStyle,
  ExprError,
  STYLES,
  STYLE_BY_ID,
  styleOf,
  styleFromParams,
  restyleBody,
  remapColor,
  parseIconSvg,
  textW,
  extractPrimary,
  KINDS,
  renderExpr,
  renderDraw,
  parseComposedId,
  // 「这个 id 要取哪几枚底图」—— 站点算取图预算要用(别在站点另写一套解析)
  baseIconsOf,
  drawnIconsOf,
  STACK_ICONS_MAX,
  leafIconRefs,
  // 消毒那一层 —— 站点回显上传的 data URI 时要用同一套规则
  sanitizeSvgBody,
  sanitizeSvgDoc,
  sanitizeDataUri,
} from './engine/index.js';
export type { Expr, Leaf, IconSrc, GetIcon, Style, ThemeId, ComposedSpec } from './engine/index.js';

// id 的解析与补全
export { parseId, hydrate } from './engine/id.mjs';
// 检索:分词、打分、命中
export {
  norm,
  vocabScore,
  bumpMatchCtx,
  hayOf,
  scoreEntry,
  extraFor,
  termIcons,
  matchQuery,
} from './engine/match.mjs';

// 取图的那一层 —— 缓存、并发、去重都在这里
//
// 为什么它们也住在这个入口:`data/source.ts` **零依赖、纯策略**
// (只用 URL 与 TextEncoder,没有 node 的东西)
// ⇒ 浏览器与 Worker 直接引这个入口就够,**不用碰主入口**。
//
// 以前它们只从主入口(`@iconbase/cli`)导出 ⇒ Worker 要用它们就得引主入口
// ⇒ 主入口带 release(读文件、下载、解包,全是 node 的东西)
// ⇒ Worker 的 bundle 从 3.03 MB 涨到 3.13 MB,而且把 node 的东西拖进 Worker
// 本身就不干净。
//
// ⚠️ **主入口继续导出它们** —— 别破坏已有的用法(两处都导)。
export { IconSource, httpTransport, utf8Bytes, idToRelPath, IconFetchError } from './data/source.ts';
export type { IconTransport, IconSourceOptions } from './data/source.ts';
