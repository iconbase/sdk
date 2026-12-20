// iconbase —— 架构图图标库的库 API。
//
// 数据从数据仓的 release 取(固定链接),**不依赖站点** ——
// 站点活着与否,这个库都能用。
//
//   let ib = Iconbase::new();
//   let hits = ib.search("虚拟机", 5)?;
//   let svg  = ib.get("infra:server")?;
pub mod matching;
pub mod release;
pub mod safe;

pub use matching::{hay_of, hydrate, match_query, norm, score_entry, term_icons, vocab_score};
pub use matching::{Extra, Icon, MatchCtx};
pub use release::{Concepts, Error, IconMeta, Index, Release, Result, RELEASE_BASE};

use std::collections::{BTreeMap, HashMap};

use base64::Engine;

#[derive(Debug, Clone)]
pub struct SearchHit {
    pub id: String,
    pub cat: String,
    pub zh: String,
    pub desc_en: String,
    pub concept: String,
    pub siblings: Vec<String>,
}

pub struct Iconbase {
    pub release: Release,
}

impl Default for Iconbase {
    fn default() -> Self {
        Iconbase::new()
    }
}

impl Iconbase {
    pub fn new() -> Self {
        Iconbase {
            release: Release::new(None),
        }
    }

    /// 指定 release 基址(默认 latest release 的固定链接)
    pub fn with_base(base: Option<&str>) -> Self {
        Iconbase {
            release: Release::new(base),
        }
    }

    /// 搜图标 —— 索引 + 名字表 + 语义表,本地筛
    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let index = self.release.index()?;
        let names = self.release.names()?;
        let concepts = self.release.concepts()?;
        let search = self.release.search_index()?;

        let ctx = MatchCtx {
            zh: names,
            vocab: concepts.alias,
            concept: concepts.concept,
            concept_ids: concepts.concept_ids,
            concept_zh: concepts.concept_zh,
            kw: concepts
                .kw
                .iter()
                .map(|(k, v)| (k.clone(), v.k.clone()))
                .collect(),
            cats: index.cats.iter().map(|c| c.cat.clone()).collect(),
        };

        let icons: Vec<Icon> = search
            .icons
            .iter()
            .map(|raw| {
                hydrate(Icon {
                    id: raw.id.clone(),
                    desc_en: raw.desc_en.clone(),
                    view_box: raw.view_box.clone(),
                    cat: String::new(),
                    concept: String::new(),
                    version: None,
                    recommended: false,
                    alias_for: None,
                    shard: None,
                })
            })
            .collect();

        let extra = matching::extra_for(q, &ctx);
        let mut hits: Vec<SearchHit> = Vec::new();
        for m in &icons {
            let hay = hay_of(m, &ctx);
            if !match_query(m, q, &extra, &hay) {
                continue;
            }
            let zh = ctx.zh.get(&m.id).cloned().unwrap_or_default();
            let concept = ctx.concept.get(&m.id).cloned().unwrap_or_default();
            let siblings = ctx
                .concept_ids
                .get(&concept)
                .map(|v| v.iter().filter(|x| **x != m.id).cloned().collect())
                .unwrap_or_default();
            hits.push(SearchHit {
                id: m.id.clone(),
                cat: m.cat.clone(),
                zh,
                desc_en: m.desc_en.clone(),
                concept,
                siblings,
            });
        }

        // 词表命中的排前面,同分按 id
        let term = term_icons(q, &icons, &ctx, limit);
        let rank: HashMap<&str, usize> = term
            .iter()
            .enumerate()
            .map(|(i, m)| (m.id.as_str(), i))
            .collect();
        hits.sort_by(|a, b| {
            let ra = rank.get(a.id.as_str()).copied().unwrap_or(999);
            let rb = rank.get(b.id.as_str()).copied().unwrap_or(999);
            ra.cmp(&rb).then_with(|| a.id.cmp(&b.id))
        });
        hits.truncate(limit);
        Ok(hits)
    }

    /// 一枚图标的 SVG 原文
    pub fn get(&self, id: &str) -> Result<String> {
        self.release.icon(id)
    }

    /// 取图标(给内嵌用):id → data URI
    ///
    /// 用 BTreeMap —— 顺序按 id 排好,跟 JS 那份一样(散列的话每次都不一样)
    pub fn icons(&self, ids: &[&str]) -> Result<BTreeMap<String, String>> {
        let mut ids: Vec<&str> = ids.to_vec();
        ids.sort_unstable();
        let mut out = BTreeMap::new();
        for id in ids {
            let svg = self.release.icon(id)?;
            let uri = format!(
                "data:image/svg+xml;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(svg.as_bytes())
            );
            out.insert((*id).to_string(), uri);
        }
        Ok(out)
    }

    /// 分类与每类多少枚
    pub fn index(&self) -> Result<Index> {
        self.release.index()
    }
}
