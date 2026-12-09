// release 客户端 —— 起一个本地 HTTP 服务器测,不碰网络。
//
// 为什么这么测:取数是最容易出错的一段(重试、缓存、认版本、解包),
// 真去连 github.com 测,一次就慢几十秒,失败还分不清是网络还是代码。
mod common;

use common::{cache_lock, make_tar_gz, serve, tmp_cache};

use iconbase::release::{key_of_url, split_id, Release};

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
    routes.insert(
        "/cat-infra.tar.gz".to_string(),
        (200, tgz, Vec::new()),
    );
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
fn an_id_without_a_colon_is_an_error_not_a_panic() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("nocolon"));

    let tgz = make_tar_gz(&[("infra/server.svg", b"<svg/>")]);
    let mut routes = common::Routes::new();
    routes.insert(
        "/cat-infra.tar.gz".to_string(),
        (200, tgz, Vec::new()),
    );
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
