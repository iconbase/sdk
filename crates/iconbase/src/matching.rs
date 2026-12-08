// 搜索的语义:词 → 候选图标。
//
// 网页与命令行用**同一份** —— 两处各写一遍,迟早走偏(词表改了、只改了一边,
// 就出现「网页找得到、命令行找不到」这种没法查的错)。
//
// 这一份是 api/src/match.mjs 的移植:规则逐条照抄,改一处要改两处。
// 纯函数:上下文(名字表、词表、概念表)由调用方给,这里不碰任何全局。
use std::collections::{HashMap, HashSet};

/// 归一:小写,空格/连字符/下划线等价
pub fn norm(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut sep = false;
    for ch in s.to_lowercase().chars() {
        if ch.is_whitespace() || ch == '_' || ch == '-' {
            if !sep {
                out.push('-');
                sep = true;
            }
        } else {
            out.push(ch);
            sep = false;
        }
    }
    out
}

/// 一枚图标的元数据 —— 搜索索引里的那条
#[derive(Debug, Clone)]
pub struct Icon {
    pub id: String,
    pub desc_en: String,
    pub view_box: Option<String>,
    pub cat: String,
    pub concept: String,
    pub version: Option<String>,
    /// 推荐版:别名键(<cat>:<concept>)指向的那一版就是推荐版
    pub recommended: bool,
    /// 别名键 —— 有它说明这枚是某个旧稿的推荐版
    pub alias_for: Option<String>,
    /// 精选图标在 sprite.star.svg 里
    pub shard: Option<String>,
}

/// id 就是分类、版本、概念的合集 —— 从 id 补出 cat / concept / version
pub fn hydrate(mut m: Icon) -> Icon {
    let (cat, concept) = crate::release::split_id(&m.id);
    m.cat = cat;
    m.concept = concept;
    m.version = match m.id.split_once(':') {
        Some((left, _)) => left.rsplit_once('/').map(|(_, v)| v.to_string()),
        None => None,
    };
    if !m.recommended && m.alias_for.is_some() {
        m.recommended = true;
    }
    m
}

/// 检索的上下文 —— 名字表、词表、概念表
#[derive(Debug, Clone, Default)]
pub struct MatchCtx {
    /// id → 中文名
    pub zh: HashMap<String, String>,
    /// 词 → id(**按词表里的次序**):词一样长时取哪一个,靠的就是这个顺序
    pub vocab: Vec<(String, String)>,
    /// id → 概念名
    pub concept: HashMap<String, String>,
    /// 概念名 → 同概念的 id
    pub concept_ids: HashMap<String, Vec<String>>,
    /// 概念名 → 中文名
    pub concept_zh: HashMap<String, String>,
    /// id → 关键词
    pub kw: HashMap<String, Vec<String>>,
    /// 分类在清单里的次序(自绘那批排在前面)
    pub cats: Vec<String>,
}

/// 词表命中 + 同概念的兄弟(各厂商的同一个东西)
#[derive(Debug, Clone, Default)]
pub struct Extra {
    pub vid: Option<String>,
    pub vscore: i32,
    pub sib_set: Option<HashSet<String>>,
    /// 归一后的查询词 —— 逐图标算一遍是白费
    pub nq: String,
}

/// 词表命中:精确 → 前缀 → 包含。
///
/// 前缀是「对象」→「对象存储」;包含是「pad」→「ipad」(用户只打了后半截)。
/// 短的更准 —— 「pad」该落到 ipad,不是 paddle。
///
/// 词表是**有序**的:一样长的候选取哪一个,按词表里的次序 —— JS 那边的
/// Map 是插入顺序,这边要是用散列就乱挑,两边结果会不一样。
pub fn vocab_score(term: &str, vocab: &[(String, String)]) -> Option<(String, i32)> {
    let t = term.trim().to_lowercase();
    if t.is_empty() {
        return None;
    }
    let nt = norm(&t);
    if let Some((_, id)) = vocab.iter().find(|(k, _)| k == &t || k == &nt) {
        return Some((id.clone(), 95));
    }
    let tl = t.chars().count();
    let mut best: Option<(String, i32, usize)> = None;
    for (k, id) in vocab {
        let kl = k.chars().count();
        if kl <= tl {
            continue;
        }
        let pre = k.starts_with(&t);
        let sub = !pre && tl >= 3 && k.contains(&t);
        if !pre && !sub {
            continue;
        }
        let score = if pre { 92 } else { 87 };
        let better = match &best {
            None => true,
            Some((_, bs, bl)) => kl < *bl || (kl == *bl && score > *bs),
        };
        if better {
            best = Some((id.clone(), score, kl));
        }
    }
    best.map(|(id, score, _)| (id, score))
}

/// 图标的搜索串:名字、别名、分类、概念、关键词都进去
pub fn hay_of(m: &Icon, ctx: &MatchCtx) -> String {
    let zh = ctx.zh.get(&m.id).cloned().unwrap_or_default();
    let cz = ctx.concept.get(&m.id).cloned().unwrap_or_default();
    let kw = ctx.kw.get(&m.id).cloned().unwrap_or_default();
    let czh = if cz.is_empty() {
        String::new()
    } else {
        ctx.concept_zh.get(&cz).cloned().unwrap_or_default()
    };
    let alias = m.alias_for.clone().unwrap_or_default();
    let raw = format!(
        "{} {} {} {} {} {} {} {} {}",
        m.id,
        alias,
        m.desc_en,
        zh,
        m.cat,
        m.concept,
        cz,
        czh,
        kw.join(" ")
    );
    norm(&raw.to_lowercase())
}

/// 一枚图标对一个词的分数(越高越像;0 = 不像)。
///
/// 分层:完全命中 id 100 > 词表 95/92/87 > 同概念的兄弟 90 > 概念名 88 >
///       名字 80 > 分类 70 > 关键词正好对上 78 > 前缀 50 > 包含 20
pub fn score_entry(m: &Icon, term: &str, ctx: &MatchCtx, extra: &Extra) -> i32 {
    let t = term.trim().to_lowercase();
    if t.is_empty() {
        return 0;
    }
    let short = t.chars().count() <= 2;
    let id = m.id.to_lowercase();
    let alias = m.alias_for.clone().unwrap_or_default().to_lowercase();
    let concept = ctx
        .concept
        .get(&m.id)
        .cloned()
        .unwrap_or_else(|| m.concept.clone())
        .to_lowercase();
    let en = m.desc_en.to_lowercase();
    let zh = ctx
        .zh
        .get(&m.id)
        .cloned()
        .unwrap_or_default()
        .to_lowercase();
    let kw: Vec<String> = ctx
        .kw
        .get(&m.id)
        .map(|v| v.iter().map(|w| w.to_lowercase()).collect())
        .unwrap_or_default();
    let nt = norm(&t);
    if id == t || alias == t {
        return 100;
    }
    if let Some(vid) = &extra.vid {
        if m.id == *vid {
            return extra.vscore;
        }
    }
    if let Some(sib) = &extra.sib_set {
        if sib.contains(&m.id) {
            return 90;
        }
    }
    if concept == t {
        return 88;
    }
    if en == t || zh == t {
        return 80;
    }
    if !m.cat.is_empty() && m.cat.to_lowercase() == t {
        return 70;
    }
    if !short && (concept.starts_with(&t) || en.starts_with(&t) || id.starts_with(&nt)) {
        return 50;
    }
    if !short && kw.iter().any(|w| *w == t || *w == nt) {
        return 78; // 关键词正好对上
    }
    if !short
        && (en.contains(&t)
            || zh.contains(&t)
            || concept.contains(&t)
            || id.contains(&nt)
            || kw.iter().any(|w| w.contains(&t)))
    {
        return 20;
    }
    0
}

/// 词表命中 + 同概念的兄弟(各厂商的同一个东西)
pub fn extra_for(term: &str, ctx: &MatchCtx) -> Extra {
    let key = term.trim().to_lowercase();
    let vhit = vocab_score(&key, &ctx.vocab);
    let vid = vhit.as_ref().map(|(id, _)| id.clone());
    let vscore = vhit.map(|(_, s)| s).unwrap_or(0);
    let sibs = vid
        .as_ref()
        .and_then(|v| ctx.concept.get(v))
        .and_then(|c| ctx.concept_ids.get(c));
    let sib_set = sibs
        .filter(|s| s.len() > 1)
        .map(|s| s.iter().cloned().collect::<HashSet<String>>());
    Extra {
        vid,
        vscore,
        sib_set,
        nq: norm(&key),
    }
}

fn is_star(m: &Icon) -> bool {
    m.shard.as_deref() == Some("sprite.star.svg")
}

fn cat_order(m: &Icon, ctx: &MatchCtx) -> usize {
    ctx.cats.iter().position(|c| *c == m.cat).unwrap_or(99)
}

/// 一个词的候选(图标,排好序的)。
///
/// 同分时:精选的优先,再按分类在清单里的次序(自绘那批排在前面),最后按 id。
pub fn term_icons<'a>(
    term: &str,
    icons: &'a [Icon],
    ctx: &MatchCtx,
    limit: usize,
) -> Vec<&'a Icon> {
    let t = term.trim().to_lowercase();
    if t.is_empty() {
        return Vec::new();
    }
    let extra = extra_for(&t, ctx);
    let mut scored: Vec<(i32, &Icon)> = Vec::new();
    for m in icons {
        if m.version.is_some() && !m.recommended {
            continue; // 旧稿不进候选
        }
        let score = score_entry(m, &t, ctx, &extra);
        if score > 0 {
            scored.push((score, m));
        }
    }
    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then(is_star(b.1).cmp(&is_star(a.1)))
            .then(cat_order(a.1, ctx).cmp(&cat_order(b.1, ctx)))
            .then(a.1.id.cmp(&b.1.id))
    });
    scored.into_iter().take(limit).map(|x| x.1).collect()
}

/// 搜索的筛选:这个词能不能命中这枚图标
pub fn match_query(m: &Icon, query: &str, extra: &Extra, hay: &str) -> bool {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return true;
    }
    if let Some(vid) = &extra.vid {
        if m.id == *vid {
            return true; // 词表命中的那枚,不管名字里有没有这个词
        }
    }
    hay.contains(&extra.nq)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx_with(vocab: &[(&str, &str)]) -> MatchCtx {
        MatchCtx {
            vocab: vocab
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn norm_folds_separators() {
        assert_eq!(norm("Object Storage"), "object-storage");
        assert_eq!(norm("object_storage"), "object-storage");
        assert_eq!(norm("A  B"), "a-b");
        assert_eq!(norm(""), "");
    }

    #[test]
    fn vocab_exact_prefix_substring() {
        let ctx = ctx_with(&[("agent", "ai:agent"), ("对象存储", "infra:object")]);
        assert_eq!(
            vocab_score("agent", &ctx.vocab),
            Some(("ai:agent".into(), 95))
        );
        // 前缀:"对" → "对象存储"
        assert_eq!(
            vocab_score("对", &ctx.vocab),
            Some(("infra:object".into(), 92))
        );
        // 短的更准:两个候选一样长,分高的赢
        let ctx2 = ctx_with(&[("pad", "dev:ipad"), ("padx", "dev:paddle")]);
        assert_eq!(
            vocab_score("pad", &ctx2.vocab),
            Some(("dev:ipad".into(), 95))
        );
    }

    #[test]
    fn hydrate_splits_id() {
        let m = hydrate(Icon {
            id: "infra/v0:api".into(),
            desc_en: "API".into(),
            view_box: None,
            cat: String::new(),
            concept: String::new(),
            version: None,
            recommended: false,
            alias_for: None,
            shard: None,
        });
        assert_eq!(m.cat, "infra");
        assert_eq!(m.concept, "api");
        assert_eq!(m.version.as_deref(), Some("v0"));
    }

    #[test]
    fn score_layers() {
        let mut ctx = ctx_with(&[("agent", "ai:agent")]);
        ctx.zh.insert("ai:agent".into(), "智能体".into());
        ctx.concept.insert("ai:agent".into(), "ai-agent".into());
        let m = hydrate(Icon {
            id: "ai:agent".into(),
            desc_en: "Agent".into(),
            view_box: None,
            cat: String::new(),
            concept: String::new(),
            version: None,
            recommended: false,
            alias_for: None,
            shard: None,
        });
        // 词表命中:「agent」在词表里 → 95(不是 100 —— 100 是 id 完全对上)
        let e = extra_for("agent", &ctx);
        assert_eq!(score_entry(&m, "agent", &ctx, &e), 95);
        // id 完全对上 → 100
        let e = extra_for("ai:agent", &ctx);
        assert_eq!(score_entry(&m, "ai:agent", &ctx, &e), 100);
        // 概念名对上 → 88
        let e = extra_for("ai-agent", &ctx);
        assert_eq!(score_entry(&m, "ai-agent", &ctx, &e), 88);
        // 中文名对上 → 80
        let e = extra_for("智能体", &ctx);
        assert_eq!(score_entry(&m, "智能体", &ctx, &e), 80);
        let e = extra_for("nope", &ctx);
        assert_eq!(score_entry(&m, "nope", &ctx, &e), 0);
    }
}
