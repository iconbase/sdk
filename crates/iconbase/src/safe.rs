// 名字与路径的安全 —— 落盘之前都要过这一层。
//
// 为什么要有:release 里的东西是**别人给的**(数据仓发的资产、服务器回的
// Location 头)。名字里带 `..` 或绝对路径,一拼就是写到缓存目录外面去 ——
// 那是任意路径写任意内容。图标查不查得到是另一回事:**写盘发生在查找之前**,
// 所以就算命令最后报错退出,文件已经落下去了。
//
// 规矩(tar crate 的 unpack_in 就是这个语义,两边照它对齐):
//   - 绝对路径(以 `/` 或盘符开头)不认
//   - 任何一段是 `..` 不认
//   - 拼出来的路径**必须在目标目录之内**
//
// 为什么拼完还要再查一遍:光看 `..` 段不够 —— 目标目录本身也可能带符号链接,
// 规范化之后再比才靠谱。
use std::path::{Component, Path, PathBuf};

/// 一个名字能不能当**相对路径**用。
///
/// 只判形状,不碰文件系统 —— 用来在收名字的时候(还没落盘)就先把坏的挑出来。
pub fn is_safe_rel_path(name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    // 绝对路径:`/etc/passwd`、`C:\windows`、UNC 的 `\\host\share`
    if name.starts_with('/') || name.starts_with('\\') {
        return false;
    }
    // 盘符开头(`C:…`)
    let b = name.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        return false;
    }
    // 每一段都得是正常的名字(`.` 与空段不算)
    for seg in name.split(['/', '\\']) {
        if seg.is_empty() || seg == "." || seg == ".." {
            return false;
        }
    }
    // 归一化之后不能跑到外面去 —— `a/../../b` 都在这里被抓住
    !escapes(Path::new(name))
}

/// 归一化之后会不会跑到给定目录之外
fn escapes(rel: &Path) -> bool {
    let mut depth: i32 = 0;
    for c in rel.components() {
        match c {
            Component::ParentDir => {
                depth -= 1;
                if depth < 0 {
                    return true;
                }
            }
            Component::Normal(_) => depth += 1,
            Component::CurDir => {}
            Component::RootDir | Component::Prefix(_) => return true,
        }
    }
    false
}

/// 名字拼到目标目录里 —— 拼完**必须还在目录之内**,否则不当回事。
///
/// 与 JS 那边的 `safeJoin` 是同一套规矩(见 packages/iconbase/src/safe.ts)。
pub fn safe_join(dir: &Path, name: &str) -> Option<PathBuf> {
    if !is_safe_rel_path(name) {
        return None;
    }
    let to = dir.join(name);
    // 再比一次:拼完必须还在目录之内
    let base = dir.components().count();
    let depth = to.components().count();
    if depth <= base {
        return None;
    }
    // 中间不能有 `..` —— join 不会消掉 `..`,所以数一遍层级
    let mut level = 0i32;
    for c in to.components() {
        match c {
            Component::ParentDir => {
                level -= 1;
                if level < 0 {
                    return None;
                }
            }
            Component::Normal(_) => level += 1,
            Component::CurDir => {}
            Component::RootDir | Component::Prefix(_) => {}
        }
    }
    Some(to)
}

/// 缓存目录名(那一版的 key)合不合规矩。
///
/// 这个 key 是**服务器给的**(302 的 Location 头里认出来的 tag),也可能退回到
/// 按基址算的散列。Location 里带 `../` 的话,key 就是 `..` ⇒ 缓存目录高出一层,
/// 写盘就跑到缓存根外面去了。
///
/// 所以 key 必须是一个**单段**的名字:不含 `/`、不含 `..`、不是绝对路径。
///
/// ⚠️ **口径必须跟 JS 那边一样** —— 见 packages/iconbase/src/safe.ts 的
/// `isSafeKey`。以前 JS 那边用 ASCII 口径(空格 + C0 控制符 + DEL)
/// ⇒ **两边对同一批字符结论不同**。
///
/// U+0085 / U+009B / U+009F:JS 那边不认它们 ⇒ JS 放行;
/// 这边 `is_control()` 认(C1 控制符)⇒ 拒。
///
/// U+FEFF:JS 那边把它当空白 ⇒ JS 拒;
/// 这边既不是 `Cc` 也不是 `White_Space` ⇒ 放行。
///
/// ⇒ 两边现在都用 **Unicode 口径**:这边是 `char::is_control()`(Unicode `Cc` 类)
/// 与 `char::is_whitespace()`(`White_Space` 属性);
/// JS 那边照着改成 `\p{Cc}` 与 `\p{White_Space}`。
///
/// ⚠️ **用例只有一份** —— packages/iconbase/test/fixtures/safe-key-cases.json。
/// 两边读**同一个文件**(见 tests/safe_key_parity.rs)⇒ 不会走偏。
pub fn is_safe_key(key: &str) -> bool {
    if key.is_empty() || key == "." || key == ".." {
        return false;
    }
    if key.contains('/') || key.contains('\\') {
        return false;
    }
    // 盘符开头(`C:…`)
    let b = key.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        return false;
    }
    // 控制字符与空格也不该进目录名
    if key.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    true
}

/// 打印到终端之前,把控制字符**转义**掉。
///
/// 为什么:release 里的名字是**别人给的**。原样打到 stdout,攻击者可以用
/// ESC 序列清屏、改光标、改终端标题,`OSC 52` 还能改剪贴板 ——
/// 看着像正常的输出,其实在偷偷做别的事。
///
/// 规矩:
///   - ESC(0x1b)转成 `\x1b` 的字面写法 —— 它是所有序列的引子
///   - 其余控制字符(0x00–0x1f、0x7f)转成 `\xNN`
///   - 换行与制表不动(那是要保留的排版)
///
/// 与 JS 那边的 `escapeTerminal` 是同一套规矩(见 packages/iconbase/src/safe.ts)。
pub fn escape_terminal(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        let code = ch as u32;
        if ch == '\n' || ch == '\t' || ch == '\r' {
            out.push(ch);
            continue;
        }
        if code < 0x20 || code == 0x7f {
            out.push_str(&format!("\\x{code:02x}"));
            continue;
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_paths_are_fine() {
        assert!(is_safe_rel_path("infra/server.svg"));
        assert!(is_safe_rel_path("a/b/c.svg"));
        assert!(is_safe_rel_path("x".repeat(200).as_str()));
    }

    #[test]
    fn traversal_is_not() {
        assert!(!is_safe_rel_path(".."));
        assert!(!is_safe_rel_path("../etc/passwd"));
        assert!(!is_safe_rel_path("a/../../b"));
        assert!(!is_safe_rel_path("/etc/passwd"));
        assert!(!is_safe_rel_path("C:\\windows"));
        assert!(!is_safe_rel_path("\\\\host\\share"));
        assert!(!is_safe_rel_path(""));
        assert!(!is_safe_rel_path("./x"));
    }

    #[test]
    fn join_stays_inside() {
        let dir = Path::new("/tmp/cache/cat");
        assert_eq!(
            safe_join(dir, "infra/server.svg"),
            Some(PathBuf::from("/tmp/cache/cat/infra/server.svg"))
        );
        assert_eq!(safe_join(dir, "../evil.svg"), None);
        assert_eq!(safe_join(dir, "/etc/passwd"), None);
    }

    #[test]
    fn terminal_escapes_are_neutralized() {
        // ESC(0x1b)是所有序列的引子 —— 要转义
        assert_eq!(escape_terminal("a\x1bb"), "a\\x1bb");
        assert_eq!(escape_terminal("\x1b]0;标题\x07"), "\\x1b]0;标题\\x07");
        // 其余控制字符也转义
        assert_eq!(escape_terminal("\x00\x01\x7f"), "\\x00\\x01\\x7f");
        // 换行与制表不动(那是要保留的排版)
        assert_eq!(escape_terminal("a\nb\tc"), "a\nb\tc");
        // 正常文本一点不动
        assert_eq!(escape_terminal("服务器"), "服务器");
        assert_eq!(escape_terminal(""), "");
    }

    #[test]
    fn keys_must_be_one_segment() {
        assert!(is_safe_key("v1"));
        assert!(is_safe_key("ce44e78d3d43"));
        assert!(is_safe_key("h-811c9dc5"));
        assert!(!is_safe_key(".."));
        assert!(!is_safe_key("a/b"));
        assert!(!is_safe_key("a\\b"));
        assert!(!is_safe_key(""));
        assert!(!is_safe_key("a b"));
    }
}
