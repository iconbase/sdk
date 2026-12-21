// isSafeKey 的**跨语言**对拍 —— Rust 与 JS 必须给出同样的结论。
//
// 为什么要有这个测试:两边以前**各写一套口径** ⇒ 同一批字符结论不同:
//   - U+0085 / U+009B / U+009F:JS 的 `\s` 不认 ⇒ JS 放行;
//     Rust 的 `char::is_control()` 认(C1 控制符)⇒ Rust 拒。
//   - U+FEFF:JS 的 `\s` 认它(BOM)⇒ JS 拒;
//     Rust 的 `char::is_control()` 不认、`is_whitespace()` 也不认 ⇒ Rust 放行。
// ⇒ 同一批输入,两边的 CLI 会对「这个 key 能不能用」给出相反的答案。
//
// ⇒ 现在两边都用 **Unicode 口径**(Rust 那边本来就是):
//   `char::is_control()` = Unicode `Cc` 类;`char::is_whitespace()` = `White_Space` 属性。
// JS 那边照着这两条改成了 `\p{Cc}` 与 `\p{White_Space}`。
//
// ⚠️ **用例只有一份** —— 在 packages/iconbase/test/fixtures/safe-key-cases.json。
// 两边各写一份的话,还是会走偏(那正是要修的毛病)⇒ 读同一个文件。
use std::fs;

#[derive(serde::Deserialize)]
struct Case {
    s: String,
    ok: bool,
    #[serde(default)]
    why: String,
}

#[derive(serde::Deserialize)]
struct Doc {
    cases: Vec<Case>,
}

/// 用例文件在 packages/iconbase 那一边 —— 从 crates/iconbase/tests/ 往上三层
fn fixture_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("packages")
        .join("iconbase")
        .join("test")
        .join("fixtures")
        .join("safe-key-cases.json")
}

#[test]
fn safe_key_matches_the_shared_cases() {
    let path = fixture_path();
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("读不到用例文件 {}:{}", path.display(), e));
    let doc: Doc =
        serde_json::from_str(&raw).unwrap_or_else(|e| panic!("用例文件解不开(它是 JSON):{}", e));
    assert!(
        !doc.cases.is_empty(),
        "用例文件是空的 —— 那这条测试等于没跑"
    );
    for c in &doc.cases {
        let got = iconbase::safe::is_safe_key(&c.s);
        assert_eq!(
            got, c.ok,
            "is_safe_key({:?}) = {},期望 {} —— {}",
            c.s, got, c.ok, c.why
        );
    }
}
