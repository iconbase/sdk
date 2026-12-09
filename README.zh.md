# iconbase SDK

[iconbase](https://github.com/iconbase/iconbase)(架构图图标库)的命令行与库。两份实现都叫 `iconbase`:

| 仓内 | 发到 | 装 |
| --- | --- | --- |
| `crates/iconbase` | crates.io | `cargo install iconbase` |
| `packages/iconbase` | npm(`@iconbase/cli`) | `npm i -g @iconbase/cli` —— 命令还是 `iconbase` |

库里有 18,795 枚图标、48 个分类,键名是 `<cat>:<concept>`,读起来就是画面:
`infra:server`、`aws:ec2`、`ai:llm`、`si:php`。

> English: [README.md](README.md)

## 数据从哪来

图标本体在[数据仓](https://github.com/iconbase/iconbase),它**发版本**。SDK 认的是那个版本的固定链接:

```
https://github.com/iconbase/iconbase/releases/latest/download/<资产名>
```

那个跳转是 CDN 化的 —— **一次 API 都不用调**,所以没有限流、不要凭据,也不依赖站点活着。
下过的资产缓存在 `~/.cache/iconbase/<版本>/` —— **缓存是跟着版本走的,不是跟着工具走的**:
库里发了新版,命令行不会拿旧缓存挡着(每六小时重新认一次版本,`ICONBASE_CACHE_TTL` 以秒为单位可调)。

换版本:`--release <地址>` 或 `ICONBASE_RELEASE`。

## 命令行

```sh
iconbase search 虚拟机 --limit 5     # 搜图标(中文名、别名、英文名、id 都认)
iconbase get infra:server             # 取一枚图标的 SVG,原样输出
iconbase icons --ids infra:server     # 取成 data URI(给内嵌用)
iconbase compose 'infra:server^2'     # 合成 —— 一段表达式说清怎么合
iconbase index                        # 分类与每类多少枚
iconbase api                          # 打印基址
```

`--release <地址>` 换版本,`--site <地址>` 换站点基址,`--help` 打印用法。

## 库

Rust:

```rust
let ib = iconbase::Iconbase::new();

for hit in ib.search("虚拟机", 5)? {
    println!("{} {}", hit.id, hit.zh);
}

let svg = ib.get("infra:server")?;
let uris = ib.icons(&["infra:server"])?;
```

JS:

```js
import { search, get, icons, compose, draw } from 'iconbase';

const hits = await search('虚拟机', 5);   // 搜
const svg = await get('infra:server');   // 取一枚
const uri = await icons('infra:server'); // data URI
const badge = await draw('infra:server^2');        // 合成 —— 一段表达式
const legacy = await compose('badge', { icon: 'infra:server', rl: 'x2' }); // 老写法
```

### 合成是一段表达式

一段表达式说清一枚合成图标怎么合出来:

```
infra:server^2                右上角标「2」
frame:whiteboard{你好}         文字进框里
infra:server--aws:ec2         左右
infra:server||{生产}           下接文字
infra:server^noto:1st-place-medal   角上放一枚图标
aws:ecs#(macaron)             那一枚用马卡龙配色
```

记号:`^` `^^` `_` `__` 是四角,`--` `||` 是两种布局,`[…]` 是放进里面,`{…}` 是强制文字,
`@id` 是强制图标,`#(风格)` 是那一枚的风格;其他先按图标认 —— 库里没有就是文字。

文法、语义与一致性用例在 [`spec/compose.zh.md`](spec/compose.zh.md) —— TS 与 Rust 两处实现跑的是
**同一份用例**,所以不会走偏。

搜索在本地筛:索引、名字表、语义表下一次下完,之后就在自己机器上筛。同一个词,
网页、命令行、库里给的是同一个结果。

## 两边差在哪

- **合成目前只有 JS 那份。** JS 包带零依赖的渲染引擎(`compose('badge', {...})`,本地算,
  不走 worker)。Rust 的 v1 只做数据层(搜、取、索引、data URI);移植记在
  [mneme #20](https://github.com/iconbase/mneme/issues/20)。
- **搜索引擎的规则是同一份,两处实现** —— JS 的 `match.mjs` 与 Rust 的 `matching.rs`。
  两边靠对拍(`scripts/parity.mjs`)保持一致:同一批请求走两遍命令行,输出要逐字节相同,
  CI 里每次都跑。改了规则要改两处 —— 改一处,网页与命令行就会慢慢走偏,
  而那种偏是查不出来的。

## 发版

打标签 `v<版本>`:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

流水线编二进制(Linux、macOS、Windows)挂到 release、发 crates.io、发 npm。
前两样只要仓自带的令牌;npm 要 `NPM_TOKEN` 这个 secret。一次发版不必三样都齐。

## 许可

Apache-2.0。图标本体的许可在数据仓的 `NOTICE.md` 与 `licenses/`。
