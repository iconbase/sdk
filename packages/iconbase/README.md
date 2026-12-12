# iconbase (JavaScript)

Command line and library for [iconbase](https://github.com/iconbase/iconbase) — an icon library
for architecture diagrams. The data comes from the data repository's release, so there is no
token and no dependency on the website.

```sh
npm i -g @iconbase/cli     # the command line (the command is still `iconbase`)
iconbase search 虚拟机 --limit 5
```

```js
import { search, get, icons, compose, draw } from 'iconbase';

const hits = await search('虚拟机', 5);   // search
const svg = await get('infra:server');   // one icon
const uri = await icons('infra:server'); // data URI, for embedding
const badge = await draw('infra:server^2');        // compose — one expression
```

Command line:

```sh
iconbase search 虚拟机 --limit 5     # search
iconbase get infra:server             # one icon, SVG on stdout, byte for byte
iconbase icons --ids infra:server     # data URIs, for embedding
iconbase compose 'infra:server^2'     # compose — one expression says how
iconbase index                        # categories and how many icons each holds
iconbase api                          # print the bases
```

The command line speaks **English by default** — it is published on npm and crates.io, so the
readers are international. Chinese is one flag (or one environment variable) away:

```sh
iconbase --lang zh search 虚拟机       # 中文
ICONBASE_LANG=zh iconbase --help      # same, for scripts
```

With neither, the system locale decides (`zh_*` → Chinese, everything else → English) — the
same rule git and curl use. The library's error messages follow the same language.

Composition is computed **locally** by the zero-dependency rendering engine — the worker is not
involved, and neither is the website.

One expression says how a composed icon comes out:

```
infra:server^2                a badge on the upper right
frame:whiteboard{Hello}         text inside a frame
infra:server--aws:ec2         side by side
aws:ecs#(macaron)             that icon in the macaron palette
```

`^` `^^` `_` `__` are the four corners, `--` and `||` the two layouts, `[…]` puts something
inside, `{…}` is forced text, `@id` a forced icon and `#(style)` the style of that one icon. The grammar and the conformance cases are
in [`spec/compose.md`](https://github.com/iconbase/sdk/blob/main/spec/compose.md).

Another release: `--release <url>` or `ICONBASE_RELEASE`. Downloaded assets are cached under
`~/.cache/iconbase/<release>/` — the cache follows the release, so a new version of the library
is picked up instead of being masked by a stale cache.

> 中文版:[README.zh.md](README.zh.md)

Apache-2.0. The license of the icons themselves is in the data repository's `NOTICE.md`.
