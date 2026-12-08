// 搜索的语义:词 → 候选图标。
//
// 网页与命令行用**同一份** —— 两边各写一遍,迟早走偏(词表改了、只改了一边,
// 就出现「网页找得到、命令行找不到」这种没法查的错)。
//
// 纯函数:上下文(名字表、词表、概念表)由调用方给,这里不碰任何全局。
// 上下文的 Map 可以先建后填 —— 内容后到也不影响。

/** 归一:小写,空格/连字符/下划线等价 */
export const norm = (s) => String(s || '').toLowerCase().replace(/[\s_-]+/g, '-');

/**
 * 词表命中:精确 → 前缀 → 包含。
 * 前缀是「对象」→「对象存储」;包含是「pad」→「ipad」(用户只打了后半截)。
 * 短的更准 —— 「pad」该落到 ipad,不是 paddle。
 */
export function vocabScore(term, ctx) {
  const t = String(term || '').trim().toLowerCase();
  if (!t) return null;
  const vocab = ctx.vocab || new Map();
  const exact = vocab.get(t) || vocab.get(norm(t));
  if (exact) return { id: exact, score: 95 };
  let best = null;
  for (const [k, id] of vocab) {
    if (k.length <= t.length) continue;
    const pre = k.startsWith(t);
    const sub = !pre && t.length >= 3 && k.includes(t);
    if (!pre && !sub) continue;
    const score = pre ? 92 : 87;
    if (!best || k.length < best.len || (k.length === best.len && score > best.score)) {
      best = { id, score, len: k.length };
    }
  }
  return best ? { id: best.id, score: best.score } : null;
}

/**
 * 上下文里的缓存:检索面与词表命中。
 *
 * 为什么要有 —— 实测(1.8 万枚图标,一次按键):
 *   检索面建一遍 17 毫秒,搜一遍 5 毫秒;
 *   而词表命中要扫 11,232 条,1 毫秒 —— **每枚图标都算一遍就是 1.7 秒**,
 *   打字一下一下地卡(实测每次按键同步耗时 1.2~3 秒)。
 *
 * 缓存要跟数据走:中文名、关键词、概念表都是后到的,到了之后检索面得重算。
 * 所以带一个「代」号 —— 数据一变就换一代,缓存跟着清(bumpMatchCtx)。
 */
function caches(ctx) {
  const gen = ctx.gen || 0;
  let c = ctx._match;
  if (!c || c.gen !== gen) c = ctx._match = { gen, hay: new Map(), extra: new Map() };
  return c;
}

/** 数据变了(中文名到了、词表到了)—— 换一代,缓存重置 */
export function bumpMatchCtx(ctx) {
  ctx.gen = (ctx.gen || 0) + 1;
}

/** 图标的搜索串:名字、别名、分类、概念、关键词都进去 */
export function hayOf(m, ctx) {
  const c = caches(ctx);
  let h = c.hay.get(m.id);
  if (h === undefined) {
    const zh = ctx.zh?.get(m.id) || '';
    const cz = ctx.concept?.get(m.id) || '';
    const kw = ctx.kw?.get(m.id) || [];
    const raw = `${m.id} ${m.aliasFor || ''} ${m.descEn} ${zh} ${m.cat} ${m.concept} ${cz} ${(cz && ctx.conceptZh?.get(cz)) || ''} ${kw.join(' ')}`.toLowerCase();
    // 只留归一化那份:查询词总是归一过的,而归一化形式是原样的超集
    // (空格/下划线/连字符在归一后都成 '-',原样那份匹配到的它都能匹配到)。
    // 两份都存着的话,内存与扫描时间都翻倍(实测 2.9MB → 1.4MB,搜快 1.7 倍)。
    h = norm(raw);
    c.hay.set(m.id, h);
  }
  return h;
}

/**
 * 一枚图标对一个词的分数(越高越像;0 = 不像)。
 * 分层:完全命中 id 100 > 词表 95/92/87 > 同概念的兄弟 90 > 概念名 88 >
 *       名字 80 > 分类 70 > 关键词正好对上 78 > 前缀 50 > 包含 20
 */
export function scoreEntry(m, term, ctx, extra = {}) {
  const t = String(term || '').trim().toLowerCase();
  if (!t) return 0;
  const short = t.length <= 2;
  const id = m.id.toLowerCase();
  const alias = (m.aliasFor || '').toLowerCase();
  const concept = (ctx.concept?.get(m.id) || m.concept || '').toLowerCase();
  const en = (m.descEn || '').toLowerCase();
  const zh = (ctx.zh?.get(m.id) || '').toLowerCase();
  const kw = (ctx.kw?.get(m.id) || []).map((w) => w.toLowerCase());
  const nt = norm(t);
  if (id === t || alias === t) return 100;
  if (extra.vid && m.id === extra.vid) return extra.vscore;
  if (extra.sibSet && extra.sibSet.has(m.id)) return 90;
  if (concept === t) return 88;
  if (en === t || zh === t) return 80;
  if (m.cat && m.cat.toLowerCase() === t) return 70;
  if (!short && (concept.startsWith(t) || en.startsWith(t) || id.startsWith(nt))) return 50;
  if (!short && kw.some((w) => w === t || w === nt)) return 78; // 关键词正好对上
  if (!short && (en.includes(t) || zh.includes(t) || concept.includes(t) || id.includes(nt) || kw.some((w) => w.includes(t)))) return 20;
  return 0;
}

/** 词表命中 + 同概念的兄弟(各厂商的同一个东西) */
export function extraFor(term, ctx) {
  // 同一个词只算一次 —— 一次筛选里所有图标问的是同一个词
  const c = caches(ctx);
  const key = String(term || '').trim().toLowerCase();
  let e = c.extra.get(key);
  if (!e) {
    const vhit = vocabScore(key, ctx);
    const vid = vhit ? vhit.id : null;
    const sibs = vid ? ctx.conceptIds?.get(ctx.concept?.get(vid)) : null;
    e = {
      vid,
      vscore: vhit ? vhit.score : 0,
      sibSet: sibs && sibs.length > 1 ? new Set(sibs) : null,
      nq: norm(key), // 归一后的查询词 —— 逐图标算一遍是白费
    };
    c.extra.set(key, e);
  }
  return e;
}

/**
 * 一个词的候选(图标,排好序的)。
 * 同分时:精选的优先,再按分类在清单里的次序(自绘那批排在前面),最后按 id。
 */
export function termIcons(term, icons, ctx, limit = 3) {
  const t = String(term || '').trim().toLowerCase();
  if (!t) return [];
  const extra = extraFor(t, ctx);
  const scored = [];
  for (const m of icons) {
    if (m.version && !m.recommended) continue; // 旧稿不进候选
    const score = scoreEntry(m, t, ctx, extra);
    if (score) scored.push([score, m]);
  }
  const isStar = (m) => m.shard === 'sprite.star.svg';
  const cats = ctx.cats || [];
  const catOrder = (m) => {
    const i = cats.findIndex((c) => c.cat === m.cat);
    return i < 0 ? 99 : i;
  };
  scored.sort(
    (a, b) =>
      b[0] - a[0] ||
      (isStar(a[1]) ? 0 : 1) - (isStar(b[1]) ? 0 : 1) ||
      catOrder(a[1]) - catOrder(b[1]) ||
      (a[1].id < b[1].id ? -1 : 1),
  );
  return scored.slice(0, limit).map((x) => x[1]);
}

/** 搜索的筛选:这个词能不能命中这枚图标 */
export function matchQuery(m, query, ctx) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const extra = extraFor(q, ctx);
  if (extra.vid && m.id === extra.vid) return true; // 词表命中的那枚,不管名字里有没有这个词
  return hayOf(m, ctx).includes(extra.nq);
}
