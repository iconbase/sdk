// 命令行 —— 拿一份本地的 release 跑通整条路(取数 → 筛 → 输出),不碰网络。
mod common;

use std::process::Command;

use common::{cache_lock, fixture_release, serve, tmp_cache};

/// 跑命令行,连退出码一起收回来
fn cli(args: &[&str]) -> (i32, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_iconbase"))
        .args(args)
        // 语言钉成中文:这些断言看的是中文文案;命令行默认语言跟系统 locale 走,
        // CI 上是英文 —— 不钉住,同一份代码在两处跑出两样结果。
        .env("ICONBASE_LANG", "zh")
        .output()
        .expect("跑命令");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    )
}

#[test]
fn no_arguments_prints_the_usage() {
    let (code, stdout, _) = cli(&[]);
    assert_eq!(code, 1);
    assert!(stdout.contains("iconbase"), "{stdout}");
}

#[test]
fn help_prints_the_usage() {
    let (code, stdout, _) = cli(&["--help"]);
    assert_eq!(code, 0);
    assert!(stdout.contains("iconbase"), "{stdout}");
}

#[test]
fn api_prints_two_bases() {
    let (code, stdout, _) = cli(&["api"]);
    assert_eq!(code, 0);
    let lines: Vec<&str> = stdout.trim().lines().collect();
    assert_eq!(lines.len(), 2, "{stdout}");
    assert!(lines[0].ends_with("releases/latest/download"), "{stdout}");
    assert!(lines[1].starts_with("https://"), "{stdout}");
}

#[test]
fn an_unknown_command_fails() {
    let (code, _, stderr) = cli(&["nope"]);
    assert_ne!(code, 0);
    assert!(
        stderr.contains("nope") || stderr.contains("unrecognized"),
        "{stderr}"
    );
}

#[test]
fn search_finds_things_in_a_local_release() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-search"));
    let s = serve(fixture_release());
    let (code, stdout, stderr) = cli(&["search", "服务器", "--limit", "5", "--release", &s.base()]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("infra:server"), "{stdout}");
    assert!(stdout.contains("服务器"), "{stdout}");
}

#[test]
fn search_says_when_nothing_matches() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-empty"));
    let s = serve(fixture_release());
    let (code, stdout, _) = cli(&["search", "根本没有这个东西", "--release", &s.base()]);
    assert_eq!(code, 0);
    assert!(stdout.contains("没有匹配"), "{stdout}");
}

#[test]
fn index_lists_the_categories() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-index"));
    let s = serve(fixture_release());
    let (code, stdout, stderr) = cli(&["index", "--release", &s.base()]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("infra"), "{stdout}");
    assert!(stdout.contains("aws"), "{stdout}");
}

#[test]
fn get_prints_the_svg_verbatim() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-get"));
    let s = serve(fixture_release());
    let (code, stdout, stderr) = cli(&["get", "infra:server", "--release", &s.base()]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.starts_with("<svg "), "{stdout}");
    assert!(
        stdout.ends_with("</svg>\n"),
        "结尾要跟 release 里的原件一字不差"
    );
}

#[test]
fn get_writes_a_file() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-out"));
    let s = serve(fixture_release());
    let out = tmp_cache("cli-out").join("icon.svg");
    let (code, stdout, stderr) = cli(&[
        "get",
        "infra:server",
        "--out",
        out.to_str().unwrap(),
        "--release",
        &s.base(),
    ]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("写到"), "{stdout}");
    let body = std::fs::read_to_string(&out).unwrap();
    assert!(body.starts_with("<svg "), "{body}");
}

#[test]
fn get_reports_a_missing_icon() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-missing"));
    let s = serve(fixture_release());
    let (code, _, stderr) = cli(&["get", "infra:nope", "--release", &s.base()]);
    assert_eq!(code, 2);
    assert!(stderr.contains("release 里没有这枚图标"), "{stderr}");
}

#[test]
fn icons_are_data_uris_sorted_by_id() {
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-icons"));
    let s = serve(fixture_release());
    let (code, stdout, stderr) = cli(&[
        "icons",
        "--ids",
        "infra:server,aws:ec2",
        "--release",
        &s.base(),
    ]);
    assert_eq!(code, 0, "{stderr}");
    let first = stdout.find("aws:ec2").unwrap();
    let second = stdout.find("infra:server").unwrap();
    assert!(first < second, "要按 id 排好:{stdout}");
    assert!(stdout.contains("data:image/svg+xml;base64,"), "{stdout}");
}

#[test]
fn a_dead_server_says_it_cannot_fetch_not_that_the_icon_is_missing() {
    // ⚠️ 「这一枚没有」与「取的时候炸了」是两回事 ——
    // 用户网络抖一下,不该被告知这枚图标不存在。
    let _g = cache_lock();
    std::env::set_var("XDG_CACHE_HOME", tmp_cache("cli-dead"));
    let mut s = serve(fixture_release());
    let base = s.base();
    s.stop(); // 服务器整个不在了
    let (code, _, stderr) = cli(&["get", "infra:server", "--release", &base]);
    assert_eq!(code, 2);
    // 报的是「取不到」,不是「release 里没有这枚图标」
    assert!(stderr.contains("取不到"), "{stderr}");
    assert!(
        !stderr.contains("release 里没有这枚图标"),
        "不该说成「没有这一枚」:{stderr}"
    );
}

#[test]
fn icons_needs_the_ids() {
    let (code, _, stderr) = cli(&["icons"]);
    assert_eq!(code, 2);
    assert!(stderr.contains("--ids"), "{stderr}");
}
