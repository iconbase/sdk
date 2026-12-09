// 性质测试 —— 拿随机输入撞规则,看有没有反例。
//
// 为什么要有:规则的边界(空串、超长词、只有分隔符、跨语言混排)手写例子
// 想不全 —— 随机撞几百次,反例自己会冒出来。
//
// 随机数自己写 —— 种子固定,反例能复现;不引 proptest 是为了少一个依赖。
use std::collections::{HashMap, HashSet};

use iconbase::matching::{
    extra_for, hay_of, hydrate, match_query, norm, score_entry, term_icons, vocab_score, Extra,
    Icon, MatchCtx,
};
use iconbase::release::{fnv1a, key_of_url, split_id};

struct Rng(u32);

impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        self.0 as f64 / 4294967296.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() * n as f64) as usize
    }
}

const ALPHABET: &[&str] = &[
    "a", "b", "c", "d", "e", "f", "g", "x", "y", "z", "A", "B", "C", "X", "Y", "Z", "0", "1", "2",
    "3", "4", "5", "6", "7", "8", "9", "-", "_", ".", " ", "　", "中", "文", "词",
];

fn random_word(rand: &mut Rng) -> String {
    let n = 1 + rand.below(12);
    let mut w = String::new();
    for _ in 0..n {
        w.push_str(ALPHABET[rand.below(ALPHABET.len())]);
    }
    w
}

fn ctx() -> MatchCtx {
    MatchCtx {
        zh: HashMap::from([("ai:agent".to_string(), "智能体".to_string())]),
        vocab: vec![
            ("agent".to_string(), "ai:agent".to_string()),
            ("对象存储".to_string(), "infra:object".to_string()),
            ("object storage".to_string(), "infra:object".to_string()),
            ("pad".to_string(), "dev:ipad".to_string()),
        ],
        concept: HashMap::from([("ai:agent".to_string(), "ai-agent".to_string())]),
        concept_ids: HashMap::from([(
            "ai-agent".to_string(),
            vec!["ai:agent".to_string(), "oci:remote-agent".to_string()],
        )]),
        concept_zh: HashMap::from([("ai-agent".to_string(), "智能体".to_string())]),
        kw: HashMap::from([(
            "ai:agent".to_string(),
            vec!["大模型".to_string(), "llm".to_string()],
        )]),
        cats: vec!["ai".to_string(), "infra".to_string()],
    }
}

fn icon(id: &str, desc: &str) -> Icon {
    hydrate(Icon {
        id: id.to_string(),
        desc_en: desc.to_string(),
        view_box: None,
        cat: String::new(),
        concept: String::new(),
        version: None,
        recommended: false,
        alias_for: None,
        shard: None,
    })
}

fn icons() -> Vec<Icon> {
    vec![
        icon("ai:agent", "Agent"),
        icon("oci:remote-agent", "Remote Agent"),
        icon("infra:object", "Object Storage"),
        icon("infra/v0:api", "API"),
    ]
}

#[test]
fn norm_is_idempotent() {
    let mut rand = Rng(1);
    for _ in 0..500 {
        let w = random_word(&mut rand);
        assert_eq!(norm(&norm(&w)), norm(&w), "「{w}」");
    }
}

#[test]
fn norm_leaves_no_space_or_underscore() {
    let mut rand = Rng(2);
    for _ in 0..500 {
        let w = norm(&random_word(&mut rand));
        assert!(!w.chars().any(|c| c.is_whitespace()), "「{w}」还有空白");
        assert!(!w.contains('_'), "「{w}」还有下划线");
    }
}

#[test]
fn vocab_scores_are_from_a_fixed_set() {
    let mut rand = Rng(3);
    let ctx = ctx();
    let known: HashSet<&String> = ctx.vocab.iter().map(|(_, v)| v).collect();
    for _ in 0..500 {
        let w = random_word(&mut rand);
        let Some((id, score)) = vocab_score(&w, &ctx.vocab) else {
            continue;
        };
        assert!([95, 92, 87].contains(&score), "「{w}」给了 {score}");
        assert!(known.contains(&id), "「{w}」指到了不存在的 {id}");
    }
}

#[test]
fn scoring_layers() {
    let mut rand = Rng(4);
    let ctx = ctx();
    let all = icons();
    for _ in 0..300 {
        let w = random_word(&mut rand);
        let m = &all[rand.below(all.len())];
        let extra = Extra {
            vid: None,
            vscore: 0,
            sib_set: None,
            nq: norm(&w),
        };
        assert_eq!(score_entry(m, "   ", &ctx, &extra), 0);
        assert_eq!(score_entry(m, &m.id, &ctx, &extra), 100);
    }
}

#[test]
fn candidates_respect_the_limit_and_are_unique() {
    let mut rand = Rng(5);
    let ctx = ctx();
    let all = icons();
    for _ in 0..300 {
        let w = random_word(&mut rand);
        let limit = rand.below(5);
        let hits = term_icons(&w, &all, &ctx, limit);
        assert!(hits.len() <= limit);
        let set: HashSet<&str> = hits.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(set.len(), hits.len(), "「{w}」重了");
    }
}

#[test]
fn an_empty_query_matches_everything() {
    let mut rand = Rng(6);
    let ctx = ctx();
    let all = icons();
    for _ in 0..300 {
        let m = &all[rand.below(all.len())];
        let extra = extra_for("", &ctx);
        assert!(match_query(m, "", &extra, ""));
        assert!(match_query(m, "   ", &extra, ""));
        let hay = hay_of(m, &ctx);
        assert!(hay.contains(&norm(&m.id)), "{} 的检索面里没有自己", m.id);
    }
}

#[test]
fn the_tag_is_found_in_a_url() {
    let mut rand = Rng(7);
    for _ in 0..300 {
        let tag: String = random_word(&mut rand)
            .chars()
            .filter(|c| !"/?#".contains(*c))
            .collect();
        let tag = if tag.is_empty() { "x".to_string() } else { tag };
        let url =
            format!("https://github.com/iconbase/iconbase/releases/download/{tag}/index.json");
        assert_eq!(key_of_url(&url), Some(tag));
    }
    assert_eq!(key_of_url("https://example.com/a/b"), None);
}

#[test]
fn the_hash_is_stable() {
    let mut rand = Rng(8);
    for _ in 0..300 {
        let w = random_word(&mut rand);
        let h = fnv1a(&w);
        assert_eq!(h, fnv1a(&w));
        assert_eq!(h.len(), 8);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }
}

#[test]
fn ids_split_into_cat_and_concept() {
    let mut rand = Rng(9);
    let cats = ["infra", "db", "ai"];
    for _ in 0..300 {
        let cat = cats[rand.below(cats.len())];
        let concept: String = random_word(&mut rand)
            .chars()
            .filter(|c| !":/ \t".contains(*c))
            .collect();
        let concept = if concept.is_empty() {
            "x".into()
        } else {
            concept
        };
        let id = format!("{cat}:{concept}");
        let (c, k) = split_id(&id);
        assert_eq!(c, cat);
        assert_eq!(k, concept);
    }
}
