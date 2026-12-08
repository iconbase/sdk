# sdk

iconbase 的 SDK —— 命令行与库。两边都叫 `iconbase`:

| 仓内 | 发到 | 装 |
| --- | --- | --- |
| `crates/iconbase` | crates.io | `cargo install iconbase` |
| `packages/iconbase` | npm | `npm i -g iconbase` / `npx iconbase` |

> **In English** — The SDK for the [iconbase](https://github.com/iconbase/iconbase) icon
> library: a Rust CLI and library (published on crates.io) and a JavaScript CLI and library
> (published on npm), both named `iconbase`. Both take their data from the data
> repository's GitHub release — no account, no API key, and no dependency on the website
> being up. Search runs locally, so the same query returns the same hits everywhere.

```
crates/iconbase      Rust —— 命令行 + 库(crates.io: iconbase)
packages/iconbase    JS   —— 命令行 + 库(npm: iconbase)
```

## 数据从哪来

图标本体在[数据仓](https://github.com/iconbase/iconbase),它**发版本**(GitHub Release)。
SDK 取的是那个 release 的固定链接:

```
https://github.com/iconbase/iconbase/releases/latest/download/<资产名>
```

那个 302 是 CDN 化的 —— **一次 API 都不用调**,所以没有限流、没有凭据、不会因为
站点挂了而不能用。下过的资产存在 `~/.cache/iconbase/`,第二次就不出网了。

想要别的版本,加 `--release <地址>` 或设 `ICONBASE_RELEASE`。

## 命令行

```sh
iconbase search 虚拟机 --limit 5     # 搜图标(本地筛,语义表一起上)
iconbase get infra:server             # 取一枚图标的 SVG
iconbase icons --ids infra:server     # 取成 data URI(给内嵌用)
iconbase index                        # 分类与每类多少枚
iconbase api                          # 打印基址
```

`--release <地址>` 换一个 release,`--site <地址>` 换一个站点基址。

## 库

Rust:

```rust
let ib = iconbase::Iconbase::new();
for hit in ib.search("虚拟机", 5)? {
    println!("{} {}", hit.id, hit.zh);
}
let svg = ib.get("infra:server")?;
```

JS:

```js
import { search, get, icons, compose } from 'iconbase';

const hits = await search('虚拟机', 5);
const svg = await get('infra:server');
```

## 两边的差别(说清楚,免得踩坑)

- **合成(compose)目前只有 JS 那份。** JS 包带合成引擎(`compose('badge', {...})`),
  Rust v1 只做数据层(搜、取、索引、data URI)。合成的移植记在
  [mneme #19](https://github.com/iconbase/mneme/issues/19)。
- **搜索引擎是同一份规则,两处实现。** JS 是 `packages/iconbase/src/engine/match.mjs`
  (照着站点那份抄的),Rust 是 `crates/iconbase/src/matching.rs`。改词表规则要改两处 ——
  改一处就会出现「网页找得到、命令行找不到」这种没法查的错。

## 发版

打标签 `v<版本>`:

```sh
git tag v0.1.0 && git push origin v0.1.0
```

发版流水线做三件事:编二进制(linux / macos / windows)挂到 GitHub Release、
发 crates.io、发 npm。前两样只要仓自带令牌;后一样要 `NPM_TOKEN`。
crates.io 与 npm 的令牌都在仓的 secrets 里配。

## 许可

Apache-2.0。图标本体的许可在[数据仓](https://github.com/iconbase/iconbase)的
`NOTICE.md` 与 `licenses/`。
