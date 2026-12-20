// 测试用的家伙什 —— 本地 HTTP 服务器 + 一份能用的 release。
//
// 为什么要自己起服务器:取数是最容易出错的一段(重试、缓存、认版本、解包),
// 真去连 github.com 测,一次就慢几十秒,失败还分不清是网络还是代码。
#![allow(dead_code)]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

/// 路由:路径 → (状态, 正文, 头)
pub type Routes = HashMap<String, (u16, Vec<u8>, Vec<(String, String)>)>;

pub struct Server {
    port: u16,
    hits: Arc<Mutex<HashMap<String, u32>>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl Server {
    pub fn base(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn hits(&self, key: &str) -> u32 {
        self.hits.lock().unwrap().get(key).copied().unwrap_or(0)
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn serve(routes: Routes) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.set_nonblocking(true).expect("nonblocking");
    let port = listener.local_addr().unwrap().port();
    let hits: Arc<Mutex<HashMap<String, u32>>> = Arc::new(Mutex::new(HashMap::new()));
    let routes = Arc::new(routes);
    let hits2 = hits.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let handle = std::thread::spawn(move || {
        while !stop2.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let routes = routes.clone();
                    let hits = hits2.clone();
                    std::thread::spawn(move || {
                        let _ = handle_one(stream, &routes, &hits);
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(_) => break,
            }
        }
    });
    Server {
        port,
        hits,
        stop,
        handle: Some(handle),
    }
}

fn handle_one(
    mut stream: TcpStream,
    routes: &Routes,
    hits: &Mutex<HashMap<String, u32>>,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let path = parts.next().unwrap_or("/").to_string();
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h)? == 0 {
            break;
        }
        if h == "\r\n" || h == "\n" {
            break;
        }
    }
    let key = format!("{method} {path}");
    *hits.lock().unwrap().entry(key).or_insert(0) += 1;

    let (status, body, headers) = match routes.get(&path) {
        Some(r) => r.clone(),
        None => (404, b"no such asset".to_vec(), Vec::new()),
    };
    // content-length 默认按正文长度 —— 但路由可以自己给一个(测「太大了」那道闸要用)
    let has_len = headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("content-length"));
    let mut head = format!("HTTP/1.1 {status} X\r\n");
    if !has_len {
        head.push_str(&format!("content-length: {}\r\n", body.len()));
    }
    for (k, v) in &headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if method != "HEAD" {
        stream.write_all(&body)?;
    }
    stream.flush()
}

/// 造一个真的 tar.gz —— 解包的对错要拿真 tar 当标准
pub fn make_tar_gz(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut builder = tar::Builder::new(Vec::new());
    for (name, body) in entries {
        let mut header = tar::Header::new_gnu();
        header.set_size(body.len() as u64);
        header.set_mode(0o644);
        header.set_mtime(0);
        header.set_cksum();
        builder.append_data(&mut header, name, *body).unwrap();
    }
    let raw = builder.into_inner().unwrap();
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&raw).unwrap();
    enc.finish().unwrap()
}

/// 手工写一个 tar 头 —— 名字要**原样**写进去(`..`、绝对路径),
/// tar crate 的 Builder 不肯干("paths in archives must not have `..`")。
///
/// 只写最要紧的几段:mode / uid / gid / size / mtime / typeflag / magic / prefix。
pub fn raw_header(name: &str, size: usize, typeflag: u8) -> [u8; 512] {
    let mut h = [0u8; 512];
    let put = |h: &mut [u8; 512], off: usize, len: usize, s: &[u8]| {
        let n = s.len().min(len);
        h[off..off + n].copy_from_slice(&s[..n]);
    };
    put(&mut h, 0, 100, name.as_bytes());
    put(&mut h, 100, 8, b"000644 \0");
    put(&mut h, 108, 8, b"000000 \0");
    put(&mut h, 116, 8, b"000000 \0");
    put(&mut h, 124, 12, format!("{:011o} ", size).as_bytes());
    put(&mut h, 136, 12, b"00000000000 ");
    for b in h[148..156].iter_mut() {
        *b = b' ';
    }
    h[156] = typeflag;
    put(&mut h, 257, 6, b"ustar\0");
    put(&mut h, 263, 2, b"00");
    // 校验和
    let sum: u32 = h.iter().map(|&b| b as u32).sum();
    put(&mut h, 148, 8, format!("{:06o}\0 ", sum).as_bytes());
    h
}

/// 手工造一个 tar.gz —— 名字原样写进去(`..`、绝对路径都能造)
pub fn make_raw_tar_gz(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut raw: Vec<u8> = Vec::new();
    for (name, body) in entries {
        raw.extend_from_slice(&raw_header(name, body.len(), b'0'));
        raw.extend_from_slice(body);
        let pad = (512 - body.len() % 512) % 512;
        raw.extend(std::iter::repeat_n(0u8, pad));
    }
    raw.extend(std::iter::repeat_n(0u8, 1024)); // 结尾的两个空块
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&raw).unwrap();
    enc.finish().unwrap()
}

/// 图标本体要像真的:有 viewBox、有内容、结尾带换行(跟数据仓里的一样)
fn svg(label: &str, fill: &str) -> Vec<u8> {
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" width=\"24\" height=\"24\" role=\"img\" aria-label=\"{label}\">\
         <title>{label}</title><rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" rx=\"2\" fill=\"{fill}\"/></svg>\n"
    )
    .into_bytes()
}

/// 一份能用的 release —— 就是数据仓发出来的那几样
pub fn fixture_release() -> Routes {
    let server = svg("Server", "#334155");
    let api = svg("API", "#0ea5e9");
    let ec2 = svg("EC2", "#f59e0b");
    let infra = make_tar_gz(&[("infra/server.svg", &server), ("infra/api.svg", &api)]);
    let aws = make_tar_gz(&[("aws/ec2.svg", &ec2)]);

    let index = r#"{"cats":[{"cat":"infra","count":2},{"cat":"aws","count":1}]}"#;
    let names = r#"{"infra:server":"服务器","infra:api":"接口","aws:ec2":"虚拟机"}"#;
    let search = r#"{"icons":[{"id":"infra:server","descEn":"Server","viewBox":"0 0 24 24"},{"id":"infra:api","descEn":"API","viewBox":"0 0 24 24"},{"id":"aws:ec2","descEn":"EC2","viewBox":"0 0 24 24"}]}"#;
    let concepts = r#"{"alias":{"服务器":"infra:server","server":"infra:server","虚拟机":"aws:ec2"},"concept":{"infra:server":"server","aws:ec2":"virtual-machine"},"conceptIds":{"server":["infra:server"],"virtual-machine":["aws:ec2"]},"conceptZh":{"server":"服务器"},"kw":{"infra:server":{"k":["主机","node"]}}}"#;

    let mut routes = Routes::new();
    for (name, body) in [
        ("/index.json", index),
        ("/names.zh.json", names),
        ("/search-index.json", search),
        ("/concepts.json", concepts),
    ] {
        routes.insert(
            name.to_string(),
            (200, body.as_bytes().to_vec(), Vec::new()),
        );
    }
    routes.insert("/cat-infra.tar.gz".to_string(), (200, infra, Vec::new()));
    routes.insert("/cat-aws.tar.gz".to_string(), (200, aws, Vec::new()));
    routes
}

/// 缓存目录是进程级的环境变量 —— 一次只跑一个用到它的测试
pub fn cache_lock() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 一个**干净的**缓存目录。
///
/// ⚠️ **必须清空** —— 这个目录是按 tag 命名的**固定**路径,上一次跑留下的
/// 文件还在。缓存里的东西会跨跑存活:
///   - `resolve.json`:基址 → 那一版的 key
///   - `<key>/<资产名>`:下过的资产
///
/// 而测试的服务器是**随机端口** ⇒ 基址每次都不一样 ⇒ 缓存 key 也每次不一样
/// —— 但端口**会重复**(操作系统把端口回收再用)。
/// 端口一重复,`resolve.json` 里那条就命中了 ⇒ 资产从**上一次跑**的磁盘缓存里
/// 读出来 ⇒ 服务器一次都没被访问 ⇒ 断言「只出网一次」就炸了。
///
/// (实测过一次:`cached_assets_do_not_hit_the_network` 偶发失败,
///  `GET /index.json` 期望 1 次、实际 0 次 —— 因为文件已经在磁盘上了。)
///
/// ⇒ 所以每次给一个**空**的目录。
pub fn tmp_cache(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("iconbase-rs-test-{tag}"));
    // 先删干净 —— 留着上一次跑的东西,断言就不准了
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
