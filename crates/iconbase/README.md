# iconbase (Rust)

Command line and library for [iconbase](https://github.com/iconbase/iconbase) — an icon library
for architecture diagrams. The data comes from the data repository's release, so there is no
token and no dependency on the website.

```sh
cargo install iconbase
```

```sh
iconbase search 虚拟机 --limit 5     # search
iconbase get infra:server             # one icon, SVG on stdout, byte for byte
iconbase icons --ids infra:server     # data URIs, for embedding
iconbase index                        # categories and how many icons each holds
iconbase api                          # print the bases
```

```rust
let ib = iconbase::Iconbase::new();

for hit in ib.search("虚拟机", 5)? {
    println!("{} {}", hit.id, hit.zh);
}

let svg = ib.get("infra:server")?;
```

Another release: `--release <url>` or `ICONBASE_RELEASE`. Downloaded assets are cached under
`~/.cache/iconbase/<release>/` — the cache follows the release, so a new version of the library
is picked up instead of being masked by a stale cache.

v1 is data-only (search, fetch, index, data URIs). Composition exists in the npm package only;
porting it is tracked in [mneme #20](https://github.com/iconbase/mneme/issues/20).

> 中文版:[README.zh.md](README.zh.md)

Apache-2.0. The license of the icons themselves is in the data repository's `NOTICE.md`.
