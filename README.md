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

### The engine entry — for browsers and Workers

There are **two** JavaScript entry points, and they are not interchangeable.

| Entry | What it is | Runs in |
| --- | --- | --- |
| `@iconbase/cli` | the whole library — **including `Release`** | Node only |
| `@iconbase/cli/engine` | the rendering engine, **zero dependencies** | browser, Worker, Node |

The main entry carries `Release`: it reads files, downloads tarballs, unpacks them. Those are
**Node's** things — a browser cannot run them, and a Worker should not drag them in (the bundle
grew by 100 KB when the Worker had to import the main entry). The engine entry is pure
computation — it only needs `URLSearchParams` and `TextEncoder` — so browsers and Workers import
`@iconbase/cli/engine` and never touch the main entry.

The engine entry also carries the **fetch layer** (`IconSource`, `httpTransport`), the
**expression parser** and the **sanitizer** — see below.

```js
import {
  renderExpr,       // render a composition expression
  parseIconSvg,     // parse an icon's SVG
  baseIconsOf,      // which base icons does this id mention?
  drawnIconsOf,     // which base icons does the engine actually fetch?
  STACK_ICONS_MAX,  // how many a stack paints
  sanitizeSvgBody,  // the shared sanitizer
  IconSource,       // the fetch layer
  httpTransport,    // …built on top of fetch
} from '@iconbase/cli/engine';
```

### The fetch layer — `IconSource` and `httpTransport`

Fetching icons is the same problem everywhere, so it is the same code everywhere: fetch several
at once, never fetch the same one twice, and keep the cache inside a byte budget.

The **transport** is injected — a browser talks to a CDN, a Worker to its own static assets, the
command line to a release. The **policy** is shared: bounded concurrency (fetching 300 icons
serially takes 47 s; 32 at a time takes 3 s), an LRU cache capped by **UTF-8 bytes**, and
in-flight de-duplication (the same icon asked for three times at once is fetched once).

> The browser side of the website (`webapp/compose-local.js`) still has its own copy and has
> **not** been switched over yet — that work is in the service repository. The Worker side
> already uses this layer.

**In the browser:**

```js
import { IconSource, httpTransport } from '@iconbase/cli/engine';

const source = new IconSource({
  transport: httpTransport('https://cdn.example/iconbase', fetch),
  concurrency: 8,
  cacheBytes: 4 * 1024 * 1024,
});

const svg = await source.get('infra:server');        // null = no such icon
const batch = await source.getMany(['infra:server', 'aws:ec2']); // Map, in the order given
```

**In a Worker:**

```js
import { IconSource, httpTransport } from '@iconbase/cli/engine';

export default {
  async fetch(request, env) {
    const source = new IconSource({
      transport: httpTransport(env.ASSETS, fetch),
      concurrency: 16,
    });
    const svg = await source.get('infra:server');
    return new Response(svg ?? 'not found', { headers: { 'content-type': 'image/svg+xml' } });
  },
};
```

`httpTransport(base, fetchImpl)` maps an id to the static path `i/<category>/<concept>.svg`. Ids
that are not well formed (`..`, empty segments, `?`, `#`, whitespace) are **refused** — they
return `null` without a request, so a hostile id can never make the transport read something
outside the base URL.

Two details worth knowing:

- **A `null` result means "no such icon".** A transport that *throws* is a **fetch failure** and
  the error is re-thrown as `IconFetchError` (which carries the id). The two are not the same
  thing, and the command line reports them differently.
- **`utf8Bytes(text)`** is the UTF-8 byte count of a string. `text.length` is UTF-16 code units
  — Chinese counts as 1 there but 3 bytes in UTF-8, so the cache would overshoot its budget
  threefold. The budget is in bytes, so the accounting is in bytes.

### The engine entry, export by export

`@iconbase/cli/engine` is pure computation — no files, no network, no Node APIs — so the
browser and a Worker can import it as-is.

| export | what it is |
|---|---|
| `renderDraw(kind, params, getIcon)` | render one of the `KINDS` (`badge`, `in`, `icon-text`, `text-icon`, `icon-text-v`, `stack`) |
| `renderExpr(expr, getIcon, params)` | render an expression (`a--b`, `a^{2}`, `frame:board{hi}`, `tri:(a)(b)(c)`) |
| `KINDS` | the kinds `renderDraw` understands |
| `parseIconSvg(text)` | an SVG document → the pieces the engine works with |
| `parseComposedId(id)` | a composed id → its kind and parameters |
| `parseExpr` / `compileExpr` | the expression grammar: text → tree, tree → text |
| `hasOperator` / `looksLikeExpr` | "is this an expression?" |
| `splitStyle` | split the `#(style)` suffix off an id |
| `baseIconsOf` | which base icons an id **mentions** |
| `drawnIconsOf` | which base icons the engine **actually fetches** |
| `STACK_ICONS_MAX` | how many icons a stack paints |
| `leafIconRefs` | the icon references inside an expression tree |
| `textW` / `extractPrimary` | text width, and the main colour of a body |
| `restyleBody` / `styleOf` / `styleFromParams` / `remapColor` | the style system (palettes) |
| `STYLES` / `STYLE_BY_ID` | the palettes |
| `sanitizeSvgBody` / `sanitizeSvgDoc` / `sanitizeDataUri` | the sanitiser — every icon source goes through it |
| `IconSource` / `httpTransport` / `idToRelPath` / `utf8Bytes` / `IconFetchError` | the fetch layer (concurrency, cache, in-flight de-duplication) |
| `matchQuery` / `termIcons` / `scoreEntry` / `vocabScore` / `hayOf` / `norm` / `extraFor` / `bumpMatchCtx` | the search semantics |
| `parseId` / `hydrate` | id parsing |
| `DrawError` / `ExprError` | the two error types the engine throws |

### `baseIconsOf` — which base icons does this id *mention*?

A composed id can pull in several base icons: `infra:server--aws:ec2` fetches two, and
`square:(a)(b)(c)(d)` fetches four. The website has to know that **before** it fetches, so it
can shorten the list of ids when a request would otherwise blow past the subrequest limit.

```js
import { baseIconsOf } from '@iconbase/cli/engine';

baseIconsOf('infra:server--aws:ec2');  // ['infra:server', 'aws:ec2']
baseIconsOf('tri:(a:b)(c:d)(e:f)');    // three base icons
baseIconsOf('infra:server#(macaron)'); // ['infra:server'] — the style suffix is not a fetch
```

The result is de-duplicated, in first-seen order, and nested expressions are expanded
recursively. **Do not write your own parser for this** — the expression grammar lives in one
place, and the point of this function is to be that single place.

⚠️ **It counts what the id *mentions*, not what the engine *fetches*.** For a stack
(`kind=stack`) the engine paints at most `STACK_ICONS_MAX` (5) icons, so the id may mention
29 while only 5 are ever fetched ⇒ **a budget computed from `baseIconsOf` over-counts**.

### `drawnIconsOf` — which base icons does the engine *actually* fetch?

Same idea, but it answers the question a fetch budget needs answered:

```js
import { drawnIconsOf, STACK_ICONS_MAX } from '@iconbase/cli/engine';

const many = ['a:1', 'a:2', 'a:3', 'a:4', 'a:5', 'a:6', 'a:7'].join(',');
const id = `infra:server?kind=stack&icons=${many}`;

baseIconsOf(id).length;   // 7 — what the id mentions
drawnIconsOf(id).length;  // 5 — what the engine really fetches (STACK_ICONS_MAX)
```

⇒ **Use `drawnIconsOf` for budgets.** `baseIconsOf` stays as it is: it is a public API
(the CLI and the docs use it), and it answers a *syntax* question, which it answers correctly.

### The sanitizer

Everything an icon can reach goes through one sanitizer: library icons, uploaded data URIs and
composed expressions alike. It removes script elements, event handlers, external references
(`href`, `xlink:href`, `src`), external `url(...)` in `style`, and SMIL animation attributes
(`values`, `to`, `from`, `by`) — a produced SVG must not reference anything outside itself.

It is exported so that other code paths use **the same rules** rather than a second copy:

```js
import { sanitizeSvgBody, sanitizeDataUri } from '@iconbase/cli/engine';

sanitizeSvgBody('<svg viewBox="0 0 24 24"><script>alert(1)</script><rect .../></svg>');
// → '<svg viewBox="0 0 24 24"><rect .../></svg>'

sanitizeDataUri(uploadedDataUri);
// → the same URI, sanitized; null if it is not an image
```

`sanitizeDataUri` returns the URI **unchanged** when nothing had to be removed — a clean icon
keeps its exact bytes.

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
  on the roadmap.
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

The pipeline builds the binaries (Linux, macOS, Windows) and attaches them to the GitHub release.
npm is published by a second workflow (`publish-npm.yml`) through **OIDC trusted publishing**:
there is no `NPM_TOKEN` secret and no long-lived token — GitHub hands npm a short-lived OIDC
token and npm exchanges it for a one-off publish token. The npm side has to list this repository
and that workflow as a trusted publisher for `@iconbase/cli`; the workflow itself needs no secret.

crates.io is **not** wired up. `release.yml` only publishes the crate when the repository has a
`CARGO_REGISTRY_TOKEN` secret, and this repository has **no secrets configured** — so that step
is skipped silently and the crate never reaches crates.io from CI. Version 0.6.6 was published
by hand from a local `~/.cargo/credentials.toml` for exactly that reason.

⇒ What a tag push actually gives you today: the npm package (OIDC; only if the trusted publisher
is set up on the npm side) and the binaries. The crate still has to be published by hand, and
the GitHub release page is not guaranteed — it is skipped whenever one of the binary jobs does
not finish (the macOS ones compete for scarce macOS runners).

The whole release chain — GitHub Release, crates.io and npm — is being reworked; see
[iconbase/mneme#38](https://github.com/iconbase/mneme/issues/38).

## License

Apache-2.0. The license of the icons themselves is in the data repository's `NOTICE.md` and
`licenses/`.
