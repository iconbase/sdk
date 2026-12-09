// release 客户端 —— 数据从数据仓的 release 取,不依赖站点。
//
// 数据仓是资源库,资源库发版本。release 的资产用**固定链接**取:
//   https://github.com/iconbase/iconbase/releases/latest/download/<资产名>
// 那个 302 是 CDN 化的 —— **一次 API 都不用调**,所以没有限流问题。
//
// 缓存在 ~/.cache/iconbase/ —— 但**缓存是跟着 release 走的**,不是跟着工具:
//   ~/.cache/iconbase/<版本>/…        这一版 release 的资产
//   ~/.cache/iconbase/resolve.json   「基址 → 现在是哪一版」的记号
// 为什么:「latest」是动的,数据仓每次 push 都发一版。缓存要是按文件名存,
// 那工具会永远停在第一次拿到的那版 —— 库更新了,命令行还在给旧答案。
// 版本从 302 的 Location 里认(…/releases/download/<tag>/…);认不出就按基址的散列。
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

pub const RELEASE_BASE: &str = "https://github.com/iconbase/iconbase/releases/latest/download";

/// 探针:取哪一个资产都无所谓,只要看它最后落到哪一版
const PROBE: &str = "index.json";

/// 多久重新认一次版本(秒)。认一次是一次网络往返,所以别太勤
const TTL_DEFAULT: u64 = 21600; // 6 小时

#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    Http(String),
    Json(serde_json::Error),
    Tar(String),
    Missing(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(e) => write!(f, "IO 错误:{e}"),
            Error::Http(s) => write!(f, "{s}"),
            Error::Json(e) => write!(f, "JSON 解析失败:{e}"),
            Error::Tar(s) => write!(f, "解开图标包失败:{s}"),
            Error::Missing(s) => write!(f, "{s}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e)
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Error::Json(e)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// 缓存根目录:XDG_CACHE_HOME,没有就 ~/.cache
fn cache_root() -> PathBuf {
    let base = match std::env::var("XDG_CACHE_HOME") {
        Ok(v) if !v.is_empty() => PathBuf::from(v),
        _ => {
            let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
            PathBuf::from(home).join(".cache")
        }
    };
    base.join("iconbase")
}

fn ttl_seconds() -> u64 {
    match std::env::var("ICONBASE_CACHE_TTL") {
        Ok(v) => v.parse::<u64>().unwrap_or(TTL_DEFAULT),
        Err(_) => TTL_DEFAULT,
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// FNV-1a 32 位 —— 认不出版本时按基址算个键。JS 那边算出来要一样
pub fn fnv1a(s: &str) -> String {
    let mut h: u32 = 2166136261;
    for b in s.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(16777619);
    }
    format!("{h:08x}")
}

/// 从地址里认版本:…/releases/download/<tag>/… 与 …/releases/tag/<tag>/…
pub fn key_of_url(url: &str) -> Option<String> {
    let segs: Vec<&str> = url.split('/').collect();
    for i in 0..segs.len().saturating_sub(1) {
        if segs[i] == "download" || segs[i] == "tag" {
            if !segs[i + 1].is_empty() {
                return Some(segs[i + 1].to_string());
            }
        }
    }
    None
}

/// macOS 留下的那些(资源叉的伴生文件)不是图标
fn is_junk(name: &str) -> bool {
    if name.starts_with("__MACOSX/") {
        return true;
    }
    let base = name.rsplit('/').next().unwrap_or(name);
    base.starts_with("._")
}

#[derive(Debug, Clone, Deserialize)]
pub struct CatInfo {
    pub cat: String,
    #[serde(default)]
    pub count: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Index {
    #[serde(default)]
    pub cats: Vec<CatInfo>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SearchIndex {
    #[serde(default)]
    pub icons: Vec<IconMeta>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct IconMeta {
    pub id: String,
    #[serde(default, rename = "descEn")]
    pub desc_en: String,
    #[serde(default, rename = "viewBox")]
    pub view_box: Option<String>,
}

/// 读一个 JSON 对象,保持**文档里的次序**,收成键值对。
///
/// 为什么不用 HashMap:词表里一样长的候选,取哪一个靠的就是次序 ——
/// JS 那边的 Map 是插入顺序,这边要是散列就乱挑,两边结果会不一样。
fn de_pairs<'de, D>(d: D) -> std::result::Result<Vec<(String, String)>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct V;
    impl<'de> serde::de::Visitor<'de> for V {
        type Value = Vec<(String, String)>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("一个对象")
        }
        fn visit_map<M>(self, mut access: M) -> std::result::Result<Self::Value, M::Error>
        where
            M: serde::de::MapAccess<'de>,
        {
            let mut out = Vec::new();
            while let Some((k, v)) = access.next_entry::<String, serde_json::Value>()? {
                out.push((k, v.as_str().unwrap_or_default().to_string()));
            }
            Ok(out)
        }
    }
    d.deserialize_map(V)
}

#[derive(Debug, Clone, Deserialize)]
pub struct Concepts {
    /// 词表 —— **顺序要留着**:词一样长时取哪一个,靠的就是这个顺序
    #[serde(default, deserialize_with = "de_pairs")]
    pub alias: Vec<(String, String)>,
    #[serde(default)]
    pub concept: HashMap<String, String>,
    #[serde(default, rename = "conceptIds")]
    pub concept_ids: HashMap<String, Vec<String>>,
    #[serde(default, rename = "conceptZh")]
    pub concept_zh: HashMap<String, String>,
    #[serde(default)]
    pub kw: HashMap<String, KwEntry>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct KwEntry {
    #[serde(default, rename = "k")]
    pub k: Vec<String>,
}

/// id → 分类与概念。
///
/// id 的两种形状:
///   <cat>:<concept>          平铺分类
///   <cat>/v<n>:<concept>     版本化分类
///
/// 清单里不重复存这三样 —— 存了两遍,迟早走偏(数据仓的 catalog.tsv 与清单
/// 就这么错过一次)。读进来的时候从 id 补上。
pub fn split_id(id: &str) -> (String, String) {
    let (left, right) = match id.split_once(':') {
        Some((l, r)) => (l, r),
        None => (id, ""),
    };
    let cat = left.split('/').next().unwrap_or(left).to_string();
    let concept = right.split('/').next_back().unwrap_or(right).to_string();
    (cat, concept)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Resolved {
    key: String,
    at: u64,
}

pub struct Release {
    base: String,
    agent: ureq::Agent,
    /// 探版本的那个:不跟跳转 —— 要看的正是 Location
    probe_agent: ureq::Agent,
    key: Mutex<Option<String>>,
}

impl Default for Release {
    fn default() -> Self {
        Release::new(None)
    }
}

impl Release {
    pub fn new(base: Option<&str>) -> Self {
        let base = base
            .map(|s| s.trim_end_matches('/').to_string())
            .unwrap_or_else(|| {
                std::env::var("ICONBASE_RELEASE").unwrap_or_else(|_| RELEASE_BASE.to_string())
            });
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(20))
            .timeout_read(Duration::from_secs(300))
            .timeout_write(Duration::from_secs(60))
            .build();
        let probe_agent = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout_connect(Duration::from_secs(20))
            .timeout_read(Duration::from_secs(60))
            .build();
        Release {
            base,
            agent,
            probe_agent,
            key: Mutex::new(None),
        }
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    pub fn url(&self, name: &str) -> String {
        format!("{}/{}", self.base, name)
    }

    /// 这一版 release 是哪一版 —— 缓存按它分目录。
    ///
    /// 先看记号(记号太旧就重新认);认不出来(出网不通)就用上次那版,
    /// 免得离线时连缓存里的数据都读不到。
    pub fn resolve(&self) -> Result<String> {
        if let Some(k) = self.key.lock().unwrap().clone() {
            return Ok(k);
        }
        let file = cache_root().join("resolve.json");
        let mut map: HashMap<String, Resolved> = fs::read_to_string(&file)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let now = now_secs();
        let ttl = ttl_seconds();
        let hit = map.get(&self.base).cloned();
        if let Some(h) = &hit {
            if ttl > 0 && now.saturating_sub(h.at) < ttl {
                *self.key.lock().unwrap() = Some(h.key.clone());
                return Ok(h.key.clone());
            }
        }
        let hash_key = format!("h-{}", fnv1a(&self.base));
        match self.probe() {
            Ok(tag) => {
                let key = tag.unwrap_or_else(|| hash_key.clone());
                map.insert(
                    self.base.clone(),
                    Resolved {
                        key: key.clone(),
                        at: now,
                    },
                );
                fs::create_dir_all(cache_root()).ok();
                if let Ok(s) = serde_json::to_string(&map) {
                    fs::write(&file, s).ok();
                }
                *self.key.lock().unwrap() = Some(key.clone());
                Ok(key)
            }
            Err(_) => {
                // 连不上:用上次认的那版(没有就按散列 —— 取资产时会报「取不到」)
                let key = hit.map(|h| h.key).unwrap_or_else(|| hash_key.clone());
                *self.key.lock().unwrap() = Some(key.clone());
                Ok(key)
            }
        }
    }

    /// 探一次:看基址最后落到哪一版(HEAD —— 不要正文)。认不出版本就是 None
    fn probe(&self) -> Result<Option<String>> {
        match self.probe_agent.head(&self.url(PROBE)).call() {
            Ok(r) => Ok(r.header("location").and_then(key_of_url)),
            Err(ureq::Error::Status(_, r)) => Ok(r.header("location").and_then(key_of_url)),
            Err(e) => Err(Error::Http(format!("认不出版本:{e}"))),
        }
    }

    /// 取一个地址,连不上就退避重试。
    ///
    /// 为什么要有重试:网络抖动时 github.com 常常连不上 —— 那不是"没有这个
    /// 资产",是网络慢;重试就好。4xx 不是网络问题,不重试。
    fn get_bytes(&self, url: &str, tries: u32) -> Result<Vec<u8>> {
        let mut last = String::new();
        for i in 0..tries {
            if i > 0 {
                sleep(Duration::from_millis(500 * 2u64.pow(i - 1)));
            }
            match self.agent.get(url).call() {
                Ok(resp) => {
                    let mut buf = Vec::new();
                    resp.into_reader().read_to_end(&mut buf)?;
                    return Ok(buf);
                }
                Err(ureq::Error::Status(code, resp)) => {
                    if (400..500).contains(&code) {
                        return Err(Error::Http(format!(
                            "HTTP {code} {} —— {url}",
                            resp.status_text()
                        )));
                    }
                    last = format!("HTTP {code}");
                }
                Err(e) => last = e.to_string(),
            }
        }
        Err(Error::Http(format!("取不到 {url} —— {last}")))
    }

    /// 取一个资产(字节),带缓存
    pub fn asset(&self, name: &str) -> Result<Vec<u8>> {
        let key = self.resolve()?;
        let file = cache_root().join(&key).join(name);
        if let Ok(buf) = fs::read(&file) {
            return Ok(buf);
        }
        let buf = self.get_bytes(&self.url(name), 4)?;
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        fs::write(&file, &buf)?;
        Ok(buf)
    }

    pub fn json<T: DeserializeOwned>(&self, name: &str) -> Result<T> {
        Ok(serde_json::from_slice(&self.asset(name)?)?)
    }

    /// 分类的图标包:解开落缓存,返回 Map<包内路径, 字节>。
    ///
    /// 包内的路径是 `<分类>/<概念>.svg`,所以缓存目录就是 CACHE/<版本>/cat/ ——
    /// 分类是路径的一部分。
    pub fn category_files(&self, cat: &str) -> Result<HashMap<String, Vec<u8>>> {
        let key = self.resolve()?;
        let dir = cache_root().join(&key).join("cat");
        let stamp = dir.join(format!(".{cat}.stamp"));
        if let Ok(text) = fs::read_to_string(&stamp) {
            if !text.trim().is_empty() {
                let mut out = HashMap::new();
                let sub = dir.join(cat);
                if let Ok(rd) = fs::read_dir(&sub) {
                    for e in rd.flatten() {
                        let name = e.file_name().to_string_lossy().to_string();
                        if let Ok(body) = fs::read(e.path()) {
                            out.insert(format!("{cat}/{name}"), body);
                        }
                    }
                }
                if !out.is_empty() {
                    return Ok(out);
                }
            }
        }
        let files = self.extract_tar(&self.asset(&format!("cat-{cat}.tar.gz"))?)?;
        fs::create_dir_all(&dir)?;
        for (name, body) in &files {
            let to = dir.join(name);
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(&to, body)?;
        }
        fs::write(&stamp, "ok")?;
        Ok(files)
    }

    /// 解开 .tar.gz —— 只取普通文件
    fn extract_tar(&self, raw: &[u8]) -> Result<HashMap<String, Vec<u8>>> {
        let mut out = HashMap::new();
        let dec = GzDecoder::new(raw);
        let mut archive = tar::Archive::new(dec);
        for entry in archive.entries()? {
            let mut entry = entry.map_err(|e| Error::Tar(e.to_string()))?;
            if entry.header().entry_type().is_dir() {
                continue;
            }
            let path = entry
                .path()
                .map_err(|e| Error::Tar(e.to_string()))?
                .to_string_lossy()
                .to_string();
            let name = path.trim_start_matches("./").to_string();
            if is_junk(&name) {
                continue;
            }
            let mut body = Vec::new();
            entry.read_to_end(&mut body)?;
            out.insert(name, body);
        }
        Ok(out)
    }

    /// 一枚图标的 SVG 原文
    pub fn icon(&self, id: &str) -> Result<String> {
        let (cat, concept) = split_id(id);
        let files = self.category_files(&cat)?;
        let key = format!("{cat}/{concept}.svg");
        match files.get(&key) {
            Some(body) => Ok(String::from_utf8_lossy(body).to_string()),
            None => Err(Error::Missing(format!("release 里没有这枚图标:{id}"))),
        }
    }

    pub fn index(&self) -> Result<Index> {
        self.json("index.json")
    }

    pub fn names(&self) -> Result<HashMap<String, String>> {
        self.json("names.zh.json")
    }

    pub fn concepts(&self) -> Result<Concepts> {
        self.json("concepts.json")
    }

    pub fn search_index(&self) -> Result<SearchIndex> {
        self.json("search-index.json")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv1a_is_stable() {
        assert_eq!(fnv1a(""), "811c9dc5");
        assert_eq!(fnv1a("a"), "e40c292c");
        assert_eq!(fnv1a("foobar"), "bf9cf968");
    }

    #[test]
    fn key_of_url_finds_the_tag() {
        assert_eq!(
            key_of_url(
                "https://github.com/iconbase/iconbase/releases/download/ce44e78d3d43/index.json"
            ),
            Some("ce44e78d3d43".into())
        );
        assert_eq!(
            key_of_url("https://github.com/iconbase/iconbase/releases/tag/v0.1.0"),
            Some("v0.1.0".into())
        );
        assert_eq!(key_of_url("https://example.com/assets/index.json"), None);
    }

    #[test]
    fn split_id_handles_versions() {
        assert_eq!(
            split_id("infra:server"),
            ("infra".to_string(), "server".to_string())
        );
        assert_eq!(
            split_id("infra/v0:server"),
            ("infra".to_string(), "server".to_string())
        );
        assert_eq!(split_id("infra"), ("infra".to_string(), "".to_string()));
    }

    #[test]
    fn junk_files_are_skipped() {
        assert!(is_junk("__MACOSX/infra/._x"));
        assert!(is_junk("infra/._server.svg"));
        assert!(!is_junk("infra/server.svg"));
    }
}
