# iconbase SDK

Command line and libraries for [iconbase](https://github.com/iconbase/iconbase) — an icon library
for architecture diagrams. Both implementations are called `iconbase`:

| In this repo | Published as | Install |
| --- | --- | --- |
| `crates/iconbase` | crates.io | `cargo install iconbase` |
| `packages/iconbase` | npm (`@iconbase/cli`) | `npm i -g @iconbase/cli` — the command is still `iconbase` |

The library holds 18,795 icons in 48 categories, addressed as `<cat>:<concept>` so the key reads
like the picture: `infra:server`, `aws:ec2`, `ai:llm`, `si:php`.

> 中文版:[README.zh.md](README.zh.md)

## Where the data comes from

The icons live in the [data repository](https://github.com/iconbase/iconbase), which publishes
**versions**. The SDK reads that version through a fixed link:

```
https://github.com/iconbase/iconbase/releases/latest/download/<asset>
```

That redirect is CDN-backed — **not a single API call**, so there is no rate limit, no token and
no dependency on the website being up. Downloaded assets are cached under
`~/.cache/iconbase/<release>/` — the cache follows the *release*, not the tool, so a new version
of the library is picked up instead of being masked by a stale cache. The version is re-checked
every six hours (`ICONBASE_CACHE_TTL` in seconds overrides that).

Point it at another release with `--release <url>` or `ICONBASE_RELEASE`.

## Command line

```sh
iconbase search 虚拟机 --limit 5     # search — Chinese names, aliases, English names, ids
iconbase get infra:server             # one icon, SVG on stdout, byte for byte
iconbase icons --ids infra:server     # data URIs, for embedding
iconbase compose 'infra:server^2'     # compose — one expression says how
iconbase index                        # categories and how many icons each holds
iconbase api                          # print the bases
```

`--release <url>` switches release, `--site <url>` switches the website base. `--help` prints
the usage.

## Library

Rust:

```rust
let ib = iconbase::Iconbase::new();

for hit in ib.search("虚拟机", 5)? {
    println!("{} {}", hit.id, hit.zh);
}

let svg = ib.get("infra:server")?;
let uris = ib.icons(&["infra:server"])?;
```

JavaScript:

```js
import { search, get, icons, compose, draw } from 'iconbase';

const hits = await search('虚拟机', 5);   // search
const svg = await get('infra:server');   // one icon
const uri = await icons('infra:server'); // data URI
const badge = await draw('infra:server^2');        // compose — one expression
const legacy = await compose('badge', { icon: 'infra:server', rl: 'x2' }); // the old form
```

### Composition is an expression

One expression says how a composed icon comes out:

```
infra:server^2                a badge on the upper right
frame:whiteboard{Hello}         text inside a frame
infra:server--aws:ec2         side by side
infra:server||{prod}           text below
infra:server^noto:1st-place-medal   a badge that is an icon
aws:ecs#(macaron)             that icon in the macaron palette
```

The notation: `^` `^^` `_` `__` are the four corners, `--` and `||` are the two layouts, `[…]`
puts something inside, `{…}` is forced text, `@id` is a forced icon and `#(style)` is the style
of that one icon. Anything else is looked up as an icon first — and is text if the library has
no such icon.

The grammar, the semantics and the conformance cases are in
[`spec/compose.md`](spec/compose.md) ([中文版](spec/compose.zh.md)) — the TypeScript and Rust
implementations run **the same cases**, so the two cannot drift apart.

Search runs locally: the index, the name table and the semantic tables are downloaded once and
then filtered on your machine. The same query returns the same hits everywhere — website,
command line, library.

## What differs between the two

- **Composition exists in the JavaScript package only.** It ships the zero-dependency rendering
  engine (`compose('badge', {...})`, computed on your machine — the worker is not involved).
  The Rust crate is data-only in v1 (search, fetch, index, data URIs). Porting the renderer is
  tracked in [mneme #20](https://github.com/iconbase/mneme/issues/20).
- **The search rules are one set of rules, two implementations** — `match.mjs` in JavaScript,
  `matching.rs` in Rust. They are kept in step by a parity harness
  (`scripts/parity.mjs`): the same requests go through both command lines and the output has to
  match byte for byte. It runs in CI. A change to the rules has to change both, or the website
  and the command line drift apart — the kind of bug nobody can chase down later.

## Release

Tag `v<version>`:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

The pipeline builds the binaries (Linux, macOS, Windows), attaches them to the GitHub release,
publishes to crates.io and publishes to npm. The first two need nothing but the repository's own
token; npm needs an `NPM_TOKEN` secret. A release does not have to ship all three.

## License

Apache-2.0. The license of the icons themselves is in the data repository's `NOTICE.md` and
`licenses/`.
