# Changelog

## 0.6.7 — 2026-12-24

The sanitiser side of the fifth review round — two holes that let an executable payload
through the public API.

### Fixed

- **Attributes separated by `/` are now caught** — `<svg …/onload="alert(1)">` and
  `<a/onclick=…>` slipped through: the HTML tokenizer treats `/` as an attribute separator,
  so `onload` really *is* an attribute (measured in Chrome: the root svg's load event fires
  with no user interaction). The root-tag scanner used to read `/onload` as the *name*, so
  the "name starts with `on`" rule never matched; the body rules required whitespace before
  the name, and `/` is not whitespace.
  ⇒ Attributes are now scanned **inside the tags** (a hand-written scanner, quote-aware),
  which is also why `title="a/onload=1"` and prose containing `/onload=2` are left untouched.
- **Namespace-prefixed elements are now caught** — `<svg:script>alert(1)</svg:script>` passed
  the literal-name blacklist. The name is bound to the SVG namespace, so it is still a script
  element (measured: it executes when Chrome parses the SVG as XML).
- Real icons are **unchanged**: all 18,795 of them still come out byte-identical.

### Verified

240 SDK tests (6 new) · **77/77 golden** · **78/78 parity**


## 0.6.6 — 2026-12-21

The SDK side of the fourth review round.

### Fixed

- **A layout expression (`a--b--c`) checked its limit after doing the work** ⇒ all 33 icons
  were fetched before the 400 came back (measured: 1,000 ms per fake asset ⇒ **33 seconds of
  wall clock**, concurrency peak 1) ⇒ now the limit is checked **before any fetch**, and the
  fetches run **concurrently**. The limit became `STACK_ICONS_MAX`, shared by the expression
  layer and the engine so they cannot drift apart.
- **The sanitiser left `<handler>` / `<listener>` / `xml:base` alone** — XML Events and a
  global switch for URL resolution. Not exploitable today (Chrome never implemented XML
  Events; Firefox removed them with the XBL cleanup; Chrome rejects a `javascript:` base),
  but an incomplete filter is a hole waiting for a browser that implements it ⇒ blocked at
  zero cost.
- **`getMany` did not refresh the cache order on a hit** ⇒ it was really FIFO, and the
  Worker's main fetch path goes through `getMany` ⇒ "evict the least recently used" was
  really "evict the oldest inserted" ⇒ hits refresh now.

### Docs

- **The README described `baseIconsOf` as "actually fetch" — that is `drawnIconsOf`** ⇒ anyone
  following it would keep computing fetch budgets with the wrong function ⇒ the semantics are
  corrected and `drawnIconsOf` gets its own section (29 mentioned vs 5 fetched).
- **The README now lists every export of the engine entry** (both languages), plus an
  assertion: **every export must appear in the README** (a missing one used to go unnoticed).

### Verified

234 SDK tests · 51 Rust tests · fmt / clippy · **77/77 golden** · **78/78 parity**


## 0.6.5 — 2026-12-21

Aligning the **budget** semantics: the outside needs to know which base icons the engine
will really fetch.

### Added

- **`drawnIconsOf(id)`** — "which base icons will the engine **actually** fetch".
  It sits next to `baseIconsOf`, with a different meaning:
  - `baseIconsOf`: which icons the id **mentions syntactically**
  - `drawnIconsOf`: which icons the engine **really fetches**
  ⇒ **The fetch budget wants the latter** — the former **over-reports**
  (29 mentioned vs 5 actually painted for a stack).
  ⇒ `baseIconsOf`'s meaning is unchanged: it is a public API (the CLI and the docs use it).
- **`STACK_ICONS_MAX`** — the 5 used to be a literal inside `stack()` ⇒ now an exported
  constant, so the site and the engine use the same number.

### Fixed

- **A stack entry of `rl=@people:adult`** (a badge carrying an icon) was taken as one whole id
  ⇒ the budget listed an id that cannot be fetched and missed the real base icon ⇒ the `@`
  suffix is now unwrapped.

### Verified

230 SDK tests · 51 Rust tests · **77/77 golden** · **78/78 parity**


## 0.6.4 — 2026-12-21

The SDK side of the third review round.

### Fixed

- **The sanitiser now covers the root tag's attributes** — it only touched the body
  (`src.body`), so event attributes and external `href`s on `<svg onload="…">` survived
  verbatim into the output ⇒ the public API (`/api/icons.json`) echoed them ⇒ an external
  consumer inlining the response is a stored XSS.
  ⚠️ The `/draw/icon` path happened to be safe (the engine rebuilds the SVG from the body
  only, so the root tag was dropped) — but that was **coincidence**, not design: the next
  icon source added would have slipped through.
  ⇒ `sanitizeSvgDoc` now covers the root tag's attributes and the body together.
  The geometry and namespace attributes (`xmlns` / `viewBox` / `width` / `height` / `fill` /
  `stroke`) are **untouched** — the currentColor line-art icons take their colour from the
  root tag, and changing it would break them; in-page anchors (`href="#g"`, `url(#g)`) stay.
- **A data URI that is not an SVG** (empty, broken base64) now returns `null`
  (it used to echo garbage that the caller should skip).
- **Three CI jobs now use `npm ci`** — `npm install` resolves "whatever is newest" by semver
  instead of what the lockfile pins ⇒ the lockfile gate had no users.
- **The "run it manually" path of both workflows works now** — the tag-versus-version check
  applies **only when a tag was pushed** (on a manual run `ref_name` is the branch name, so
  the manual re-release path was dead).
- **`baseIconsOf` agrees with what the engine actually paints** — for
  `kind=stack&icons=…` the engine takes the first 5 while `baseIconsOf` counted 200 ⇒ the
  budget was over-reported.

### Verified

225 SDK tests · 51 Rust tests · fmt / clippy · **77/77 golden** · **78/78 parity**


## 0.6.3 — 2026-12-21

The SDK side of the second review round.

### Fixed

- **The sanitiser missed SMIL's `to=` / `from=` / `by=` and `src=`** — the engine only handled
  `href` / `xlink:href` / unquoted href / the `style` attribute / `values=` ⇒
  `<set attributeName="href" to="https://evil.example/x">` and
  `<image src="https://evil.example/track.png">` reached the output verbatim (both paths:
  `/draw/` and `/api/icons.json`). Not directly exploitable in Chrome today (verified with a real
  browser), but it breaks the engine's own whitelist rule and the payload is echoed verbatim to
  external API consumers. The three SMIL attributes now go the same way as `values=`; `src=` joins
  the external-URL filter. Checked against all 18,795 real icons: zero uses, zero differences
  between old and new, idempotent ⇒ **no collateral damage**.
- **`isSafeKey` disagreed between the two sides** — JS used an ASCII rule, Rust a Unicode one
  ⇒ U+0085/009B/009F and U+FEFF got opposite verdicts. Both use the Unicode rule now, and there
  is **one** set of cases (`test/fixtures/safe-key-cases.json`, read by both) ⇒ they cannot drift apart again.
- **A comment claimed "byte-identical" that isn't** — the differences are all on **unclosed** input
  (the new code is stricter there, which is correct) ⇒ comment fixed, behaviour untouched.
- **`package-lock.json` still said 0.3.1** ⇒ fixed; a second leftover lockfile turned up ⇒ deleted;
  CI now checks that `npm ci` leaves the lockfile alone.
- **None of the new public API was documented** ⇒ the README gained a section: the engine entry
  point vs the main one, a runnable minimal example of `IconSource` + `httpTransport` (one for the
  browser, one for a Worker), what `baseIconsOf` is for, and the sanitiser exports. **The examples
  are assertions** ⇒ docs that drift from the code turn the build red.
- **`httpTransport` has no production caller** ⇒ the file header now says so accurately (Worker and
  CLI share it; the browser does not yet).

### Verified

210 SDK tests · 52 Rust tests · fmt / clippy · **77/77 golden** · **78/78 parity** ·
18,795 real icons sanitised with zero differences, idempotent



## 0.6.2 — 2026-12-21

The first batch of fixes after the first multi-agent review round.
**Two of them were reachable today**; one was a regression I introduced.

### Fixed

- **The `url()` regex in the sanitiser exploded (regression, mine)** — the captured quote was used as a
  back-reference, so an **unclosed `url(`** made it try every quote combination: a 100 KB input went from
  **1 ms to 13421 ms** ⇒ **21.7 seconds of CPU** for one Worker request. Replaced with a
  **hand-written scanner** (single pass, linear, no backtracking) ⇒ O(n²) → O(n): the complexity is
  *removed*, not narrowed. The comment regex was the same class of DoS and went too.
  Measured: a 150 KB SVG body, `renderDraw` **24.4 s → 2.27 ms**. Output unchanged: all 18,661 real
  icons × 3 kinds = **55,983 comparisons, 0 differences**.
- **An uploaded PNG data URI crashed the Worker** — `String.fromCharCode(...bytes)` spread 100k+ arguments ⇒
  RangeError ⇒ 1101. Now chunked.
- **`baseIconsOf` recursed forever on composed ids** — `infra:cluster_5` looks like an id *and* like an
  expression ⇒ the leaf came back as itself ⇒ infinite recursion ⇒ **500 for the whole request**.
  Those ids are exactly what the compose gallery uses. Now guarded.
- **Three gaps in the sanitiser** — unclosed `url(`, `<animate values=…>` (not an href, so the earlier
  patterns never saw it). In-page `url(#gradient)` is kept (IconPark uses it).
- **`data:` URIs were echoed verbatim** — that path now accepts **images only**; anything else is skipped
  with a reason ⇒ `data:text/html,<script>` no longer comes back.
- **`httpTransport` did not block `?` or `#`** ⇒ the built URL quietly meant something else.

### Added

- `baseIconsOf(id)` (which base icons an id will fetch — the site needs it for its subrequest budget,
  and it lives here because **the expression grammar has exactly one copy**) · `sanitizeDataUri` /
  `sanitizeSvgBody`.
- Three new test files: `bases.test.mjs` · `sanitize-dos.test.mjs` · `upload-dos.test.mjs`.

### Verified

189 SDK tests · 51 Rust tests · fmt / clippy · **77/77 golden** · **78/78 parity**


## 0.6.1 — 2026-12-21

The patches after two rounds of review — one on security, one on correctness.
**Two of them were regressions that 0.6.0 itself introduced.**

### Fixed

- **tar path traversal ⇒ arbitrary path write (high severity)** — file names were written as-is,
  `path.join` normalised `..` ⇒ writes landed outside the cache directory; all three name
  sources (ustar / pax / GNU longname) were affected. Both the JS and the Rust side.
  Now every entry is checked to resolve inside the target directory (`safe.ts` / `safe.rs`).
- **Library icons were not sanitised** ⇒ `<script>` could reach the output verbatim.
  Sanitising moved to the **shared layer** (every icon source goes through it).
- **Two forms slipped past the sanitiser** — unquoted `href` and the `style` attribute
  (in-page `url(#…)` is kept, so real gradients still work).
- **A quadratic regex** ⇒ a 1.2 MB malformed icon could hang a composition for 53 seconds.
  Replaced with a single-pass scan (compared against all 18019 real icons: 0 differences;
  50000 `<defs>`: 2927 ms → 38 ms).
- **Terminal escape injection** ⇒ control characters from the release reached stdout verbatim.
- **No download/unpack limits** ⇒ caps added (64 MB down, 256 MB unpacked; the numbers are measured).
- **`httpTransport` path traversal** ⇒ `..` in an id escaped the base prefix.
- **`icons()` crashed with `Buffer.from(null)`** — triggered when the first fetch failed and the
  retry succeeded (a regression introduced in 0.6.0).
- **"The network died" reported as "this icon does not exist"** ⇒ users were told to go and look
  it up (a regression introduced in 0.6.0).
- **`getMany` did not preserve the input order**; and the test that claimed to check it was vacuous.
- **Versioned ids** (`infra/v0:server`) built a static path with an extra `v0` segment.
- **Concurrent fetches of one category downloaded and unpacked the same tarball N times.**
- **`engine.d.ts` was missing `ComposedSpec.base`** ⇒ any TypeScript consumer failed to compile.
  All seven mismatches between the hand-written declarations and the runtime are fixed, and the
  build now **fails** if they ever drift apart again.
- **`IconSource` and `httpTransport` are exported from `@iconbase/cli/engine` too** ⇒ the Worker and
  the browser no longer have to pull the release code (Node-only) into the bundle.
- **Release chain**: two workflows were racing to publish the same npm version (409) ⇒ one path
  (OIDC) now; `publish-npm.yml` also checks that the tag matches the version.

### Added

- **The golden corpus grew from 49 to 77 cases** — `c=` centre badge · `pos=` · `style=bubble` ·
  the other 15 palettes · `accent=` · `sub=` · `fg=` · `muted=` · `bg=` · `layout=v`.
  Changing the engine in those places used to leave the golden corpus silent.

### Verified

- 145 SDK tests · 51 Rust tests · fmt / clippy
- **77 golden cases** · **78 JS↔Rust parity cases, byte-identical**


## 0.6.0 — 2026-12-20

### Added

- **One data layer for fetching icons** — `IconSource`: the transport is injected (each
  environment has a different source), the **policy is shared** — a cap on how many are fetched
  at once, fetched-once-never-again caching, and one fetch per distinct id in a batch. There
  used to be three separate implementations: the browser one (`compose-local.js`) had
  concurrency and caching, the Worker one (`/api/icons.json`) was sequential and uncached ⇒
  300 icons took 47 seconds. The policy now lives in this package.
- **`@iconbase/cli/engine`** — a standalone entry point for the engine: **pure computation, no
  dependencies**, safe for the browser and the Worker to import. The main entry carries the
  release (file reads, downloads, unpacking), which is Node-only. ⇒ The site no longer keeps
  its own copy of the engine ⇒ one engine, and nothing left to keep in step.

### Verified

- The engine entry produces **byte-identical output** to the site's copy (10 expressions:
  compositions, badges, box layouts, nesting)
- 73 tests pass (12 new: 9 for the data layer, 3 for the engine entry)


## 0.4.2 — 2026-12-10

### Added

- **Box layouts are part of the expression now** — `tri:(a)(b)(c)` puts three shapes in a
  triangle, `square:(a)(b)(c)(d)` puts four in a square. The shape names itself, so there is
  nothing to guess — and it does not compete with the style suffix `#(style)` for a sigil.

### Fixed

- **A braced badge was read the wrong way** — `aws:ecs_{1}` should be a badge with the text `1`
  on the lower right, but it was read as "put 1 inside `aws:ecs_`". The word stops at the `{`, so
  the marker at its end was taken for part of the base. It works now, and two corners can be
  mixed (`infra:server^{新}_x2`).
- **`?hue=` did nothing** — the hue interpolation is relative, and the code used to rotate the
  palette, which the interpolation then undid. It rotates **the icon's own hue** now (the
  family's hues stay put).
- **A per-icon style lost the global tweaks** — `#(macaron)` used to replace the global style
  outright. The tweaks (hue/sat/light/stroke/ink) now apply to it as well.

## 0.4.1 — 2026-12-10

### Changed

- **The text badge is a small vertical pill now** — rounded on the left and right, flat on the
  top and the bottom — instead of a circle. It is about half the area, so it stops covering the
  icon it sits on.

## 0.4.0 — 2026-12-09

### Added

- **A style belongs to one icon.** `aws:ecs#(macaron)` is that icon in the macaron palette.
  Different parts may use different styles; the ones without a style use the global one.
- **A badge can hold an icon without the `@`** — `a^noto:1st-place-medal` is a badge showing
  that icon (the general rule decides it), and `{noto:1st-place-medal}` is the text instead.
- **A group can carry a badge** — `(a[b])^1` is the composed `a[b]` with a badge.

### Fixed

- **The icon always comes first.** A word is looked up as an icon *before* it is read as
  base-plus-badge — so `aws:ecs_1` is the icon `aws:ecs_1` when the library has one, and only
  becomes `aws:ecs` with a badge when it does not. Write `aws:ecs_{1}` to be explicit.
- **A group was not recognised as an expression**, so a badge on a group (`(aws:ecs)^2`) could
  not be composed.

## 0.3.1 — 2026-12-09

### Fixed

- **An encoded expression did not parse.** The path segment arrives percent-encoded (`^` is
  `%5E`), so decoding has to happen before the expression is split into tokens, not per token.
  The website's `/draw/<expression>` was affected; the command line was not.

## 0.3.0 — 2026-12-09

### Added

- **Composition is an expression.** One piece of text says how a composed icon comes out:
  `infra:server^2` (a badge on the upper right), `frame:whiteboard{Hello}` (text inside a
  frame), `infra:server--aws:ec2` (side by side). The notation: `^` `^^` `_` `__` are the four
  corners, `--` and `||` the two layouts, `[…]` puts something inside, `{…}` is forced text and
  `@id` a forced icon; anything else is looked up as an icon first and is text if the library
  has no such icon.
- **A specification and conformance cases** — `spec/compose.md` (and `spec/compose.zh.md`) plus
  `spec/compose-vectors.json`. Both implementations run the same cases, so the rules cannot
  drift between them.
- **`draw(expr)`** in the library, and `iconbase compose <expression>` on the command line.
  `get` takes an expression too and composes it. The older `compose(kind, params)` stays.

The website takes expressions as well: `/draw/<expression>`, `api/icons.json?ids=<expression>`
and the search box (a query with a notation in it is composed and shown). The old
`/draw/<kind>?<params>` form keeps working.

## 0.2.0 — 2026-12-09

### Fixed

- **The cache now follows the release.** It used to be keyed by asset name: two releases shared
  one cache, and it never updated — "latest" moves, the data repository publishes a new version
  on every push, and the tool kept serving the first copy it ever downloaded. The cache is now
  a directory per release version (read from the redirect), re-checked every six hours.
- **Equal-length candidates in the word table were picked differently on each side.** Rust used
  a hash map, so the order was arbitrary — two runs could differ, and the two implementations
  disagreed. The order in the JSON is now preserved (that is the order the JavaScript map has).
- **The Rust `icons` output was in random order** — now a sorted map; the JavaScript side sorts
  as well.
- **`untar` truncated long file names** (both the GNU and the pax format) — silent corruption.
- **`untar` picked up the companion files macOS leaves behind** (`._*`) as if they were icons.
- **`get` printed one newline too many** — redirecting it to a file did not reproduce the asset
  from the release byte for byte.
- **The command line parsed arguments differently from the Rust one** — everything after `--` is
  a positional argument now; extra arguments are an error; an unknown command exits with 2; with
  no command at all the usage goes to stdout and the exit code is 1.

### Added

- **Tests**: a local HTTP server and a release built to look like the real one (the whole
  command line path runs), property tests (random input against the rules), and a parity harness
  (the same requests through both command lines, output byte for byte equal). All of it runs in
  CI.
- **The README is English now**, the Chinese version is `README.zh.md` — for the repository, for
  the crate and for the npm package.
- Descriptions, keywords and license files, so crates.io and npm show what this is.

## 0.1.0 — 2026-12-08

- First release: Rust (crates.io) and JavaScript (npm) command lines and libraries, both called
  `iconbase`.
- The data comes from the data repository's release (a fixed link, not a single API call).
- Binaries on the GitHub release: Linux (x86_64 / arm64), macOS (x86_64 / arm64), Windows (x86_64).
