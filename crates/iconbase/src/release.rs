// release 客户端 —— 数据从数据仓的 release 取,不依赖站点。
//
// 数据仓是资源库,资源库发版本。release 的资产用**固定链接**取:
//   https://github.com/iconbase/iconbase/releases/latest/download/<资产名>
// 那个 302 是 CDN 化的 —— **一次 API 都不用调**,所以没有限流问题。
//
// 缓存:~/.cache/iconbase/ —— 下过的资产不再出网;分类的图标包解开后也留在那儿。
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::thread::sleep;
use std::time::Duration;

use flate2::read::GzDecoder;
use serde::de::DeserializeOwned;
use serde::Deserialize;

pub const RELEASE_BASE: &str = "https://github.com/iconbase/iconbase/releases/latest/download";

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

#[derive(Debug, Clone, Deserialize)]
pub struct Concepts {
    #[serde(default)]
    pub alias: HashMap<String, String>,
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

pub struct Release {
    base: String,
    agent: ureq::Agent,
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
        Release { base, agent }
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    pub fn url(&self, name: &str) -> String {
        format!("{}/{}", self.base, name)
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
        let file = cache_root().join(name);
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
    /// 包内的路径是 `<分类>/<概念>.svg`,所以缓存目录就是 CACHE/cat/ ——
    /// 分类是路径的一部分。
    pub fn category_files(&self, cat: &str) -> Result<HashMap<String, Vec<u8>>> {
        let dir = cache_root().join("cat");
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
