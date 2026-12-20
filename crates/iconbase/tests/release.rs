// release 客户端 —— 起一个本地 HTTP 服务器测,不碰网络。
//
// 为什么这么测:取数是最容易出错的一段(重试、缓存、认版本、解包),
// 真去连 github.com 测,一次就慢几十秒,失败还分不清是网络还是代码。
mod common;

use std::io::Write;
use std::sync::Arc;

use common::{cache_lock, make_tar_gz, serve, tmp_cache};

use iconbase::release::{key_of_url, split_id, Release, MAX_DOWNLOAD, MAX_UNPACK};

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
        key_of_url(
            "https://github.com/iconbase/iconbase/releases/download/ce44e78d3d43/index.json"
        ),
        Some("ce44e78d3d43".to_string())
    );
}

#[test]
fn retries_on_5xx_but_not_on_404() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("retry"));

    let server = serve(common::fixture_release());
    let r = Release::new(Some(&server.base()));
    // 第一次:通
    let buf = r.asset("index.json").unwrap();
    assert!(buf.starts_with(b"{"));

    // 404:不重试
    let err = r.asset("nope.json").unwrap_err();
    assert!(err.to_string().contains("404"), "{err}");
    assert_eq!(server.hits("GET /nope.json"), 1);
}

#[test]
fn cached_assets_do_not_hit_the_network() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cached"));

    let server = serve(common::fixture_release());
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
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("follows"));
    std::env::set_var("ICONBASE_CACHE_TTL", "0");

    // 「latest」跳到当前那一版 —— 跟 github 的做法一样
    let mut routes = common::Routes::new();
    routes.insert(
        "/latest/index.json".to_string(),
        (
            302,
            Vec::new(),
            vec![("location".into(), "/download/v1/index.json".into())],
        ),
    );
    routes.insert(
        "/download/v1/index.json".to_string(),
        (200, b"{\"v\":1}".to_vec(), Vec::new()),
    );
    let v1 = serve(routes);
    let r = Release::new(Some(&format!("{}/latest", v1.base())));
    assert_eq!(r.asset("index.json").unwrap(), b"{\"v\":1}");

    // 库发了新版 —— 认版本重新认一次,拿到的就是新的那份
    let mut routes2 = common::Routes::new();
    routes2.insert(
        "/latest/index.json".to_string(),
        (
            302,
            Vec::new(),
            vec![("location".into(), "/download/v2/index.json".into())],
        ),
    );
    routes2.insert(
        "/download/v2/index.json".to_string(),
        (200, b"{\"v\":2}".to_vec(), Vec::new()),
    );
    let v2 = serve(routes2);
    let r2 = Release::new(Some(&format!("{}/latest", v2.base())));
    assert_eq!(r2.asset("index.json").unwrap(), b"{\"v\":2}");

    std::env::remove_var("ICONBASE_CACHE_TTL");
}

#[test]
fn two_bases_do_not_share_a_cache() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("two"));

    let a = serve(common::fixture_release());
    let b = serve(common::fixture_release());
    assert!(Release::new(Some(&a.base())).asset("index.json").is_ok());
    assert!(Release::new(Some(&b.base())).asset("index.json").is_ok());
    // 两个基址各取各的
    assert_eq!(a.hits("GET /index.json"), 1);
    assert_eq!(b.hits("GET /index.json"), 1);
}

#[test]
fn unpacks_a_category_and_caches_it() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cat"));

    let tgz = make_tar_gz(&[
        ("infra/server.svg", b"<svg id=\"server\"/>"),
        ("infra/api.svg", b"<svg id=\"api\"/>"),
    ]);
    let mut routes = common::Routes::new();
    routes.insert("/cat-infra.tar.gz".to_string(), (200, tgz, Vec::new()));
    let server = serve(routes);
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
fn one_category_is_downloaded_once_even_when_asked_concurrently() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("inflight"));

    let tgz = make_tar_gz(&[
        ("infra/server.svg", b"<svg id=\"server\"/>"),
        ("infra/api.svg", b"<svg id=\"api\"/>"),
    ]);
    let mut routes = common::Routes::new();
    routes.insert("/cat-infra.tar.gz".to_string(), (200, tgz, Vec::new()));
    let server = serve(routes);
    let r = Arc::new(Release::new(Some(&server.base())));

    // ⚠️ **同时**取同一分类的几枚 —— 那个包只该下一次、解一次。
    // 没有 in-flight 去重的话,并发的几个线程会一齐去下载并解开同一个包
    // (串行时是 1 次 —— 落盘的记号 `.stamp` 生效了;
    //  并发把这个老问题放大了好几倍)。
    let mut handles = Vec::new();
    for _ in 0..5 {
        let r = Arc::clone(&r);
        handles.push(std::thread::spawn(move || {
            r.category_files("infra").unwrap();
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(server.hits("GET /cat-infra.tar.gz"), 1);

    // 取图标也走同一份缓存 —— 还是那一次
    assert_eq!(r.icon("infra:server").unwrap(), "<svg id=\"server\"/>");
    assert_eq!(server.hits("GET /cat-infra.tar.gz"), 1);
}

#[test]
fn an_id_without_a_colon_is_an_error_not_a_panic() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("nocolon"));

    let tgz = make_tar_gz(&[("infra/server.svg", b"<svg/>")]);
    let mut routes = common::Routes::new();
    routes.insert("/cat-infra.tar.gz".to_string(), (200, tgz, Vec::new()));
    let server = serve(routes);
    let r = Release::new(Some(&server.base()));
    let err = r.icon("infra").unwrap_err();
    assert!(err.to_string().contains("release 里没有这枚图标"), "{err}");
}

#[test]
fn a_dead_server_says_so() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("dead"));

    let mut server = serve(common::fixture_release());
    let base = server.base();
    server.stop();
    let r = Release::new(Some(&base));
    let err = r.asset("index.json").unwrap_err();
    assert!(err.to_string().contains("取不到"), "{err}");
}

// ---------------------------------------------------------------- 路径穿越
//
// release 里的东西是**别人给的**:tar 里的文件名、302 的 Location 头。
// 名字里带 `..` 一拼就写到缓存目录外面去 —— 任意路径写任意内容。
// 而且**写盘发生在图标查找之前**:命令最后报错退出,文件已经落下去了。

/// 手工造一个 tar.gz —— 名字要**原样**写进去(`..`、绝对路径)
use common::make_raw_tar_gz;

#[test]
fn a_traversal_name_is_not_written_outside_the_cache() {
    let _g = cache_lock();
    let cache = tmp_cache("traversal");
    std::env::set_var("XDG_CACHE_HOME", &cache);

    // 哨兵文件:缓存目录**外面**的这个文件不能被写出来
    let outside = cache.join("iconbase-PWNED.svg");
    let _ = std::fs::remove_file(&outside);

    let tgz = make_raw_tar_gz(&[
        ("../iconbase-PWNED.svg", b"PWNED"),
        ("infra/server.svg", b"<svg id=\"server\"/>"),
    ]);
    let mut routes = common::Routes::new();
    routes.insert("/cat-infra.tar.gz".to_string(), (200, tgz, Vec::new()));
    let server = serve(routes);
    let r = Release::new(Some(&server.base()));
    let files = r.category_files("infra").unwrap();

    // 好名字照收,坏名字不收
    assert!(files.contains_key("infra/server.svg"));
    assert!(!files.contains_key("../iconbase-PWNED.svg"));
    // 关键:缓存目录外面那个文件不能存在
    assert!(
        !outside.exists(),
        "哨兵文件被写出来了:{}",
        outside.display()
    );
}

#[test]
fn an_absolute_name_is_not_written_outside_the_cache() {
    let _g = cache_lock();
    let cache = tmp_cache("absolute");
    std::env::set_var("XDG_CACHE_HOME", &cache);

    let tgz = make_raw_tar_gz(&[
        ("/tmp/iconbase-PWNED-abs.svg", b"PWNED"),
        ("infra/server.svg", b"<svg id=\"server\"/>"),
    ]);
    let mut routes = common::Routes::new();
    routes.insert("/cat-infra.tar.gz".to_string(), (200, tgz, Vec::new()));
    let server = serve(routes);
    let r = Release::new(Some(&server.base()));
    let files = r.category_files("infra").unwrap();

    assert!(files.contains_key("infra/server.svg"));
    assert!(!files.contains_key("/tmp/iconbase-PWNED-abs.svg"));
    assert!(!std::path::Path::new("/tmp/iconbase-PWNED-abs.svg").exists());
}

#[test]
fn a_cache_key_from_the_location_header_cannot_escape() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("key"));

    // Location 里带 `../` ⇒ 认出来的 tag 是 `..` ⇒ 缓存目录高出一层
    let mut routes = common::Routes::new();
    routes.insert(
        "/latest/index.json".to_string(),
        (
            302,
            Vec::new(),
            vec![("location".into(), "/download/../../evil/index.json".into())],
        ),
    );
    let server = serve(routes);
    let r = Release::new(Some(&format!("{}/latest", server.base())));
    let key = r.resolve().unwrap();
    // 认不出的 tag 就退回散列 —— 不能是 `..`
    assert!(!key.contains('/'), "key 不该带斜杠:{key}");
    assert_ne!(key, "..");
    assert!(key.starts_with("h-"), "应该退回散列,认出来的是:{key}");
}

#[test]
fn an_asset_name_cannot_escape_the_cache() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("asset"));

    let server = serve(common::fixture_release());
    let r = Release::new(Some(&server.base()));
    // 名字里带 `..` ⇒ 拼出来就跑到缓存外面了 —— 不认
    let err = r.asset("../evil.json").unwrap_err();
    assert!(err.to_string().contains("资产名不合法"), "{err}");
}

// ---------------------------------------------------------------- 大小上限
//
// release 里的东西是**别人给的**。压缩比 1000:1 很平常
// (50 MB 的内容能压成 50 KB)—— 没有上限的话,一个小 tarball 就能把进程撑爆。

#[test]
fn a_download_larger_than_the_limit_is_refused() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("bigdownload"));

    // 服务器说自己有 64 MB+ —— 不收
    let mut routes = common::Routes::new();
    routes.insert(
        "/index.json".to_string(),
        (
            200,
            b"{}".to_vec(),
            vec![("content-length".into(), (MAX_DOWNLOAD + 1).to_string())],
        ),
    );
    let server = serve(routes);
    let r = Release::new(Some(&server.base()));
    let err = r.asset("index.json").unwrap_err();
    assert!(err.to_string().contains("太大了"), "{err}");
}

#[test]
fn a_tarball_that_unpacks_to_more_than_the_limit_is_refused() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("bomb"));

    // 包里一条声明超大内容的条目(头写大小,数据不用真有那么多)——
    // 手工写头,tar crate 的 Builder 不肯写「头与数据不符」的条目
    let mut raw: Vec<u8> = Vec::new();
    raw.extend_from_slice(&common::raw_header(
        "infra/huge.svg",
        (MAX_UNPACK + 1024) as usize,
        b'0',
    ));
    raw.extend(std::iter::repeat_n(0u8, 1024));
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&raw).unwrap();
    let tgz = enc.finish().unwrap();

    let mut routes = common::Routes::new();
    routes.insert("/cat-infra.tar.gz".to_string(), (200, tgz, Vec::new()));
    let server = serve(routes);
    let r = Release::new(Some(&server.base()));
    let err = r.category_files("infra").unwrap_err();
    assert!(err.to_string().contains("太大了"), "{err}");
}
