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
import path from 'node:path';

/**
 * 一个名字能不能当**相对路径**用。
 *
 * 只判形状,不碰文件系统 —— 用来在收名字的时候(还没落盘)就先把坏的挑出来。
 */
export function isSafeRelPath(name: string): boolean {
  const s = String(name || '');
  if (!s) return false;
  // 绝对路径:`/etc/passwd`、`C:\windows`、UNC 的 `\\host\share`
  if (path.isAbsolute(s)) return false;
  if (/^[a-zA-Z]:/.test(s)) return false;
  if (s.startsWith('\\')) return false;
  // 每一段都得是正常的名字(`.`、`..` 与空段都不算)——
  // 分隔符两种都算(`\` 在 tar 里也可能出现)
  for (const seg of s.split(/[\\/]/)) {
    if (seg === '' || seg === '.' || seg === '..') return false;
  }
  // 归一化之后还在原处 —— `a/../../b` 都在这里被抓住
  const norm = path.normalize(s);
  if (norm === '..' || norm.startsWith('..' + path.sep)) return false;
  return true;
}

/**
 * 名字拼到目标目录里 —— 拼完**必须还在目录之内**,否则不当回事。
 *
 * 与 Rust 那边的 `safe_join` 是同一套规矩(见 crates/iconbase/src/safe.rs):
 * 名字先过 `isSafeRelPath`,再比一次拼完的路径还在不在目录里。
 */
export function safeJoin(dir: string, name: string): string | null {
  if (!isSafeRelPath(name)) return null;
  const to = path.resolve(dir, name);
  const base = path.resolve(dir);
  const rel = path.relative(base, to);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return to;
}

/**
 * 缓存目录名(那一版的 key)合不合规矩。
 *
 * 这个 key 是**服务器给的**(302 的 Location 头里认出来的 tag),也可能退回到
 * 按基址算的散列。Location 里带 `../` 的话,key 就是 `..` ⇒ 缓存目录高出一层,
 * 写盘就跑到缓存根外面去了。
 *
 * 所以 key 必须是一个**单段**的名字:不含 `/`、不含 `..`、不是绝对路径。
 */
export function isSafeKey(key: string): boolean {
  const s = String(key || '');
  if (!s) return false;
  if (s === '.' || s === '..') return false;
  if (s.includes('/') || s.includes('\\')) return false;
  if (path.isAbsolute(s)) return false;
  if (/^[a-zA-Z]:/.test(s)) return false;
  // 控制字符与空格也不该进目录名
  //
  // ⚠️ **口径必须跟 Rust 那边一样** —— 见 crates/iconbase/src/safe.rs 的
  // `is_safe_key`:那边用 `char::is_control() || char::is_whitespace()`。
  // 以前 JS 这边用 `/[\s\u0000-\u001f\u007f]/` ⇒ **两边对同一批字符结论不同**:
  //   - U+0085 / U+009B / U+009F:JS 的 `\s` 不认它们、`\u0000-\u001f` 也不含
  //     ⇒ JS 放行;Rust 那边 `is_control()` 认(C1 控制符)⇒ Rust 拒。
  //   - U+FEFF:JS 的 `\s` 认它(BOM)⇒ JS 拒;Rust 那边 `is_control()` 不认、
  //     `is_whitespace()` 也不认 ⇒ Rust 放行。
  // ⇒ 同一批输入,两边的 CLI 会对「这个 key 能不能用」给出相反的答案。
  //
  // ⇒ 两边都用 **Unicode 口径**:
  //   - `\p{Cc}`           = Unicode 的 `Cc` 类(C0 + C1 控制符)
  //     ⇒ 与 Rust 的 `char::is_control()` 一致(它查的就是 Cc 类)
  //   - `\p{White_Space}`  = Unicode 的 `White_Space` 属性
  //     ⇒ 与 Rust 的 `char::is_whitespace()` 一致(它查的就是那个属性)
  // (两边都不是 ASCII 口径 —— U+00A0、U+2028、U+2029 这些也是空白。)
  //
  // ⚠️ Unicode 属性转义要 ES2018 的 `u` 标志 —— node 20+ 与现代浏览器都支持。
  if (/[\p{Cc}\p{White_Space}]/u.test(s)) return false;
  return true;
}

/**
 * 打印到终端之前,把控制字符**转义**掉。
 *
 * 为什么:release 里的名字是**别人给的**。原样打到 stdout,攻击者可以用
 * ESC 序列清屏、改光标、改终端标题,`OSC 52` 还能改剪贴板 ——
 * 看着像正常的输出,其实在偷偷做别的事。
 *
 * 规矩:
 *   - ESC(0x1b)转成 `\x1b` 的字面写法 —— 它是所有序列的引子
 *   - 其余控制字符(0x00–0x1f、0x7f)转成 `\xNN`
 *   - 换行与制表不动(那是要保留的排版)
 *
 * 与 Rust 那边的 `escape_terminal` 是同一套规矩(见 crates/iconbase/src/safe.rs)。
 */
export function escapeTerminal(s: string): string {
  let out = '';
  for (const ch of String(s ?? '')) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\n' || ch === '\t' || ch === '\r') {
      out += ch;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      out += '\\x' + code.toString(16).padStart(2, '0');
      continue;
    }
    out += ch;
  }
  return out;
}
