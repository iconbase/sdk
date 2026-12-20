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
