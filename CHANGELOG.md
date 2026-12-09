# Changelog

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
