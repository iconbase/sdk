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
use std::sync::{Arc, Mutex};
use std::thread::sleep;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::safe::{is_safe_key, is_safe_rel_path, safe_join};

pub const RELEASE_BASE: &str = "https://github.com/iconbase/iconbase/releases/latest/download";

/// 探针:取哪一个资产都无所谓,只要看它最后落到哪一版
const PROBE: &str = "index.json";

/// 多久重新认一次版本(秒)。认一次是一次网络往返,所以别太勤
const TTL_DEFAULT: u64 = 21600; // 6 小时

// ---- 大小上限 ----
//
// release 里的东西是**别人给的**。一个 50 KB 的 tarball 能解开成 50 MB
// (1000:1 的压缩比很平常)—— 没有上限的话,一个小文件就能把进程撑爆。
//
// 两道闸:
//   下载按**字节**算(压缩后的体积)—— 太大就不收
//   解开按**输出大小**算(解压后的体积)—— 这才是真正会吃内存的那一头
//
// 数字怎么定的:真数据里最大的资产是 search-index.json(约 1.6 MB),
// 最大的单枚图标 214 KB,一整个库的图标解开大约 60 MB。
// ⇒ 下载 64 MB、解开 256 MB:比真的宽裕得多,又挡得住解压炸弹。
pub const MAX_DOWNLOAD: u64 = 64 * 1024 * 1024;
pub const MAX_UNPACK: u64 = 256 * 1024 * 1024;

#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    Http(String),
    Json(serde_json::Error),
    Tar(String),
    /// 名字/路径不合法(带 `..`、绝对路径……)—— 不加前缀,
    /// 好让两边的命令行输出逐字节相同(对拍盯着)
    Invalid(String),
    Missing(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(e) => write!(f, "IO 错误:{e}"),
            Error::Http(s) => write!(f, "{s}"),
            Error::Json(e) => write!(f, "JSON 解析失败:{e}"),
            Error::Tar(s) => write!(f, "解开图标包失败:{s}"),
            Error::Invalid(s) => write!(f, "{s}"),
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
        if (segs[i] == "download" || segs[i] == "tag") && !segs[i + 1].is_empty() {
            return Some(segs[i + 1].to_string());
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
/// ⚠️ **与 JS 那边的拆法要一致** —— 同一个 id,两边拆出来的分类与概念
/// 必须一样,不然一边取得到、一边取不到:
///   - JS:`packages/iconbase/src/id.ts` 的 splitId
///     (release 那份取图标用它;data/source.ts 拼静态路径也用它)
///   - Rust:本函数
///
/// 版本化的 id(`infra/v0:server`)里那个 `v0` **不是分类** ——
/// 两边都得拆成 `infra` / `server`。
///
/// ⚠️ JS 与 Rust 在**多层斜杠**的 id 上不一样(JS 取最后一个 `/` 之前,
/// Rust 取第一个 `/` 之后)—— 那是早有的分歧,两边都安全(都没有 `..` 落到
/// 缓存外面),只是消息不同。不要顺手改。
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

/// 一个分类里的图标正文:概念名 → 内容
pub type CategoryFiles = HashMap<String, Vec<u8>>;

/// 分类 → 该分类的图标(下载一次,多处共享)
pub type CategoryCache = HashMap<String, Arc<CategoryFiles>>;

pub struct Release {
    base: String,
    agent: ureq::Agent,
    /// 探版本的那个:不跟跳转 —— 要看的正是 Location
    probe_agent: ureq::Agent,
    key: Mutex<Option<String>>,
    /// 分类包 —— 已经取过的直接拿来用(按分类记着)
    ///
    /// 为什么要有:取一枚图标要整个分类包(几十 MB 的 tar)。
    /// 同一个分类的几枚**串行**取时,第二次走落盘的记号(`.stamp`)——
    /// 但**并发**取时,那几个线程会一齐去下载并解开同一个包。
    /// ⇒ 缓存解开后的结果,同一个分类只下、解一次。
    ///
    /// 锁的用法:整个 `load_category` 都在锁里 ——
    /// 第二个来的线程会**等**第一个把包解好,然后直接拿缓存。
    /// (只在读缓存时加锁是不够的:那样几个线程会一齐冲进下载。)
    cats: Mutex<CategoryCache>,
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
            cats: Mutex::new(HashMap::new()),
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
            // key 是**服务器给的** —— 带 `../` 的话缓存目录就高出一层了
            if ttl > 0 && now.saturating_sub(h.at) < ttl && is_safe_key(&h.key) {
                *self.key.lock().unwrap() = Some(h.key.clone());
                return Ok(h.key.clone());
            }
        }
        let hash_key = format!("h-{}", fnv1a(&self.base));
        match self.probe() {
            Ok(tag) => {
                // 认出来的 tag 是**服务器给的**(302 的 Location 头)——
                // Location 里带 `../` 的话,key 就是 `..` ⇒ 缓存目录高出一层,
                // 写盘就跑到缓存根外面了。认不出的就按散列。
                let key = match tag {
                    Some(t) if is_safe_key(&t) => t,
                    _ => hash_key.clone(),
                };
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
                let key = match hit {
                    Some(h) if is_safe_key(&h.key) => h.key,
                    _ => hash_key.clone(),
                };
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
                    // 下载也有上限 —— 先看 Content-Length(有的话),再按实际读的字节数卡一道
                    if let Some(len) = resp
                        .header("content-length")
                        .and_then(|v| v.parse::<u64>().ok())
                    {
                        if len > MAX_DOWNLOAD {
                            return Err(Error::Http(format!(
                                "下载的东西太大了({len} 字节,上限 {MAX_DOWNLOAD})"
                            )));
                        }
                    }
                    let mut buf = Vec::new();
                    // 限长的 reader —— 超了就是超了,不会先把内存吃满
                    resp.into_reader()
                        .take(MAX_DOWNLOAD + 1)
                        .read_to_end(&mut buf)?;
                    if buf.len() as u64 > MAX_DOWNLOAD {
                        return Err(Error::Http(format!(
                            "下载的东西太大了(超过 {MAX_DOWNLOAD} 字节)"
                        )));
                    }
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
        // 名字里带 `..` 的话,拼出来就跑到缓存目录外面了 —— 不认
        let file = safe_join(&cache_root().join(&key), name)
            .ok_or_else(|| Error::Invalid(format!("资产名不合法:{name}")))?;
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
    ///
    /// ⚠️ **同时取同一分类的几枚** ⇒ 只会下载并解开**一次**。
    /// 没有这道闸的话,并发取 N 枚同一分类的图标 ⇒ 同一个 tarball 下载解包 N 次
    /// (串行时是 1 次 —— 落盘的记号生效了)。并发把这个老问题放大了好几倍。
    ///
    /// 与 JS 那份(`packages/iconbase/src/release.ts` 的 categoryFiles)同一套规矩。
    pub fn category_files(&self, cat: &str) -> Result<HashMap<String, Vec<u8>>> {
        // 整个过程都在锁里 ——
        // 后来的线程会**等**前面那个把包解好,然后直接拿缓存。
        // (只在读缓存时加锁是不够的:那样几个线程会一齐冲进下载。)
        let mut cats = self.cats.lock().unwrap();
        // 已经取过的那个分类 —— 直接拿来用
        if let Some(hit) = cats.get(cat) {
            return Ok(hit.as_ref().clone());
        }
        let files = self.load_category(cat)?;
        cats.insert(cat.to_string(), Arc::new(files.clone()));
        Ok(files)
    }

    /// 真去取那个分类包 —— 下载、解包、落盘
    fn load_category(&self, cat: &str) -> Result<HashMap<String, Vec<u8>>> {
        let key = self.resolve()?;
        let dir = cache_root().join(&key).join("cat");
        // 分类名也是外面来的(id 里的那一段)—— 带 `..` 的话缓存目录就跑到别处去了
        let sub =
            safe_join(&dir, cat).ok_or_else(|| Error::Invalid(format!("分类名不合法:{cat}")))?;
        let stamp = dir.join(format!(".{cat}.stamp"));
        if let Ok(text) = fs::read_to_string(&stamp) {
            if !text.trim().is_empty() {
                let mut out = HashMap::new();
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
            // 落盘前再查一遍:名字拼出来必须还在缓存目录之内
            let Some(to) = safe_join(&dir, name) else {
                continue;
            };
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
        // 解压也要有上限 —— 压缩比 1000:1 很平常(50 MB 能压成 50 KB),
        // 没有上限的话一个小 tarball 就能把进程撑爆(OOM)。
        // 外面套一个限长的 reader:解出来的字节数超了就报错。
        let dec = GzDecoder::new(raw);
        let mut limited = dec.take(MAX_UNPACK + 1);
        let mut archive = tar::Archive::new(&mut limited);
        let mut total: u64 = 0;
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
            // 名字是**包给的** —— `..` 与绝对路径一律不认
            // (tar crate 的 path() 不挡这些,要自己挡:见 safe.rs)
            if !is_safe_rel_path(&name) {
                continue;
            }
            // 头里写的大小先看一眼 —— 太大了就不读它(读它就是往内存里塞)
            let size = entry.header().size().unwrap_or(0);
            total += size;
            // 解出来的总量也有上限 —— 免得一个包塞几百兆
            if total > MAX_UNPACK {
                return Err(Error::Tar(format!(
                    "解开的内容太大了(上限 {MAX_UNPACK} 字节)"
                )));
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
