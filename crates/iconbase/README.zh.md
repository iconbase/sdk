# iconbase(Rust)

[iconbase](https://github.com/iconbase/iconbase)(架构图图标库)的命令行与库。
数据从数据仓的 release 取 —— 不要凭据,不依赖站点。

```sh
cargo install iconbase
```

```sh
iconbase search 虚拟机 --limit 5     # 搜图标
iconbase get infra:server             # 取一枚图标的 SVG,原样输出
iconbase icons --ids infra:server     # 取成 data URI(给内嵌用)
iconbase index                        # 分类与每类多少枚
iconbase api                          # 打印基址
```

```rust
let ib = iconbase::Iconbase::new();

for hit in ib.search("虚拟机", 5)? {
    println!("{} {}", hit.id, hit.zh);
}

let svg = ib.get("infra:server")?;
```

换版本:`--release <地址>` 或 `ICONBASE_RELEASE`。下过的资产缓存在
`~/.cache/iconbase/<版本>/` —— 缓存是跟着版本走的,库里发了新版,命令行不会拿旧缓存挡着。

v1 只做数据层(搜、取、索引、data URI)。合成目前只有 npm 那份,移植记在
[mneme #20](https://github.com/iconbase/mneme/issues/20)。

> English: [README.md](README.md)

Apache-2.0。图标本体的许可在数据仓的 `NOTICE.md`。
