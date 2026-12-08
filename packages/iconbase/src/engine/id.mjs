// id 就是分类、版本、概念的合集:
//   <cat>:<concept>          平铺分类
//   <cat>/v<n>:<concept>     版本化分类
//
// 清单里不重复存这三样 —— 存了两遍,迟早走偏(数据仓的 catalog.tsv 与清单
// 就这么错过一次)。读进来的时候从 id 补上,后面的代码照旧用 m.cat /
// m.concept / m.version,不用改。
//
// 三个页面都要用(查询页、评分台、编辑器),所以放在一个文件里,
// 构建时内联进每个页面 —— 别各抄一份。
export function parseId(id) {
  const cut = id.indexOf(':');
  const left = id.slice(0, cut);
  const concept = id.slice(cut + 1);
  const slash = left.lastIndexOf('/');
  return slash >= 0
    ? { cat: left.slice(0, slash), version: left.slice(slash + 1), concept }
    : { cat: left, version: null, concept };
}

/** 清单条目补齐推导得出的字段(就地改) */
export function hydrate(m) {
  const p = parseId(m.id);
  m.cat = p.cat;
  m.concept = p.concept;
  m.version = p.version;
  // 推荐版:别名键(<cat>:<concept>)指向的那一版就是推荐版。
  // 搜索索引(瘦)里没这个字段,靠别名键推出来 —— 不然版本化分类的图标会被整类滤掉。
  if (m.recommended === undefined) m.recommended = !!m.aliasFor;
  return m;
}
