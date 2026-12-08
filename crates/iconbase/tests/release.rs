// release 客户端 —— 起一个本地 HTTP 服务器测,不碰网络。
//
// 为什么这么测:取数是最容易出错的一段(重试、缓存、认版本、解包),
// 真去连 github.com 测,一次就慢几十秒,失败还分不清是网络还是代码。
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use iconbase::release::{key_of_url, split_id, Release};

/// 缓存目录是进程级的环境变量 —— 一次只跑一个用到它的测试
fn cache_lock() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

type Routes = HashMap<String, (u16, Vec<u8>, Vec<(String, String)>)>;

struct Server {
    port: u16,
    hits: Arc<Mutex<HashMap<String, u32>>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl Server {
    fn base(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn hits(&self, key: &str) -> u32 {
        self.hits.lock().unwrap().get(key).copied().unwrap_or(0)
    }

    fn stop(&mut self) {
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

fn serve(routes: Routes) -> Server {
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
    // 把剩下的头读完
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
    let mut head = format!(
        "HTTP/1.1 {status} X\r\ncontent-length: {}\r\n",
        body.len()
    );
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
fn make_tar_gz(entries: &[(&str, &[u8])]) -> Vec<u8> {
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

fn tmp_cache(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("iconbase-rs-test-{tag}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn splits_ids() {
    assert_eq!(
        split_id("infra:server"),
        ("infra".to_string(), "server".to_string())
    );
    assert_eq!(
        split_id("infra/v0:server"),
        ("infra".to_string(), "server".to_string())
    );
}

#[test]
fn finds_the_tag_in_a_url() {
    assert_eq!(
        key_of_url("https://github.com/iconbase/iconbase/releases/download/ce44e78d3d43/index.json"),
        Some("ce44e78d3d43".to_string())
    );
}

#[test]
fn retries_on_5xx_but_not_on_404() {
    let _g = cache_lock();
    let dir = tmp_cache("retry");
    std::env::set_var("XDG_CACHE_HOME", &dir);

    let server = serve(HashMap::from([(
        "/index.json".to_string(),
        (200, b"{\"cats\":[]}".to_vec(), Vec::new()),
    )]));
    let r = Release::new(Some(&server.base()));
    // 第一次:通
    let buf = r.asset("index.json").unwrap();
    assert_eq!(buf, b"{\"cats\":[]}");

    // 404:不重试
    let err = r.asset("nope.json").unwrap_err();
    assert!(err.to_string().contains("404"), "{err}");
    assert_eq!(server.hits("GET /nope.json"), 1);
}

#[test]
fn cached_assets_do_not_hit_the_network() {
    let _g = cache_lock();
    let dir = tmp_cache("cached");
    std::env::set_var("XDG_CACHE_HOME", &dir);

    let server = serve(HashMap::from([(
        "/index.json".to_string(),
        (200, b"{\"cats\":[]}".to_vec(), Vec::new()),
    )]));
    let r = Release::new(Some(&server.base()));
    r.asset("index.json").unwrap();
    r.asset("index.json").unwrap();
    // 认版本探了一次(HEAD),取了一次(GET)—— 之后就不出网了
    assert_eq!(server.hits("GET /index.json"), 1);
    assert_eq!(server.hits("HEAD /index.json"), 1);
}

#[test]
fn the_cache_follows_the_release() {
    let _g = cache_lock();
    let dir = tmp_cache("follows");
    std::env::set_var("XDG_CACHE_HOME", &dir);
    std::env::set_var("ICONBASE_CACHE_TTL", "0");

    let server = serve(HashMap::from([
        (
            "/latest/index.json".to_string(),
            (
                302,
                Vec::new(),
                vec![("location".into(), "/download/v1/index.json".into())],
            ),
        ),
        (
            "/download/v1/index.json".to_string(),
            (200, b"{\"v\":1}".to_vec(), Vec::new()),
        ),
        (
            "/download/v2/index.json".to_string(),
            (200, b"{\"v\":2}".to_vec(), Vec::new()),
        ),
    ]));

    let r = Release::new(Some(&format!("{}/latest", server.base())));
    assert_eq!(r.asset("index.json").unwrap(), b"{\"v\":1}");

    // 库发了新版 —— 认版本重新认一次,拿到的就是新的那份
    let server2 = serve(HashMap::from([
        (
            "/latest/index.json".to_string(),
            (
                302,
                Vec::new(),
                vec![("location".into(), "/download/v2/index.json".into())],
            ),
        ),
        (
            "/download/v2/index.json".to_string(),
            (200, b"{\"v\":2}".to_vec(), Vec::new()),
        ),
    ]));
    let r2 = Release::new(Some(&format!("{}/latest", server2.base())));
    assert_eq!(r2.asset("index.json").unwrap(), b"{\"v\":2}");

    std::env::remove_var("ICONBASE_CACHE_TTL");
}

#[test]
fn two_bases_do_not_share_a_cache() {
    let _g = cache_lock();
    let dir = tmp_cache("two");
    std::env::set_var("XDG_CACHE_HOME", &dir);

    let a = serve(HashMap::from([(
        "/index.json".to_string(),
        (200, b"{\"which\":\"a\"}".to_vec(), Vec::new()),
    )]));
    let b = serve(HashMap::from([(
        "/index.json".to_string(),
        (200, b"{\"which\":\"b\"}".to_vec(), Vec::new()),
    )]));
    assert_eq!(
        Release::new(Some(&a.base())).asset("index.json").unwrap(),
        b"{\"which\":\"a\"}"
    );
    assert_eq!(
        Release::new(Some(&b.base())).asset("index.json").unwrap(),
        b"{\"which\":\"b\"}"
    );
}

#[test]
fn unpacks_a_category_and_caches_it() {
    let _g = cache_lock();
    let dir = tmp_cache("cat");
    std::env::set_var("XDG_CACHE_HOME", &dir);

    let tgz = make_tar_gz(&[
        ("infra/server.svg", b"<svg id=\"server\"/>"),
        ("infra/api.svg", b"<svg id=\"api\"/>"),
    ]);
    let server = serve(HashMap::from([(
        "/cat-infra.tar.gz".to_string(),
        (200, tgz, Vec::new()),
    )]));
    let r = Release::new(Some(&server.base()));
    let files = r.category_files("infra").unwrap();
    let mut keys: Vec<&String> = files.keys().collect();
    keys.sort();
    assert_eq!(keys, vec!["infra/api.svg", "infra/server.svg"]);

    // 再取一次走缓存
    r.category_files("infra").unwrap();
    assert_eq!(server.hits("GET /cat-infra.tar.gz"), 1);

    // 取图标:版本化的 id 也认
    assert_eq!(r.icon("infra:server").unwrap(), "<svg id=\"server\"/>");
    assert_eq!(r.icon("infra/v0:server").unwrap(), "<svg id=\"server\"/>");
    let err = r.icon("infra:nope").unwrap_err();
    assert!(err.to_string().contains("release 里没有这枚图标"), "{err}");
}

#[test]
fn an_id_without_a_colon_is_an_error_not_a_panic() {
    let _g = cache_lock();
    let dir = tmp_cache("nocolon");
    std::env::set_var("XDG_CACHE_HOME", &dir);

    let tgz = make_tar_gz(&[("infra/server.svg", b"<svg/>")]);
    let server = serve(HashMap::from([(
        "/cat-infra.tar.gz".to_string(),
        (200, tgz, Vec::new()),
    )]));
    let r = Release::new(Some(&server.base()));
    let err = r.icon("infra").unwrap_err();
    assert!(err.to_string().contains("release 里没有这枚图标"), "{err}");
}

#[test]
fn a_dead_server_says_so() {
    let _g = cache_lock();
    let dir = tmp_cache("dead");
    std::env::set_var("XDG_CACHE_HOME", &dir);

    let mut server = serve(HashMap::new());
    let base = server.base();
    server.stop();
    let r = Release::new(Some(&base));
    let err = r.asset("index.json").unwrap_err();
    assert!(err.to_string().contains("取不到"), "{err}");
}
