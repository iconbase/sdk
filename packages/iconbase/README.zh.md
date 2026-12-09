# iconbase(JS)

[iconbase](https://github.com/iconbase/iconbase)(架构图图标库)的命令行与库。
数据从数据仓的 release 取 —— 不要凭据,不依赖站点。

```sh
npm i -g @iconbase/cli     # 命令行(命令还是 iconbase)
iconbase search 虚拟机 --limit 5
```

```js
import { search, get, icons, compose } from 'iconbase';

const hits = await search('虚拟机', 5);   // 搜
const svg = await get('infra:server');   // 取一枚
const uri = await icons('infra:server'); // data URI,给内嵌用
const badge = await compose('badge', { icon: 'infra:server', rl: 'x2' }); // 合成
```

命令行:

```sh
iconbase search 虚拟机 --limit 5     # 搜图标
iconbase get infra:server             # 取一枚图标的 SVG,原样输出
iconbase icons --ids infra:server     # 取成 data URI(给内嵌用)
iconbase compose badge --icon infra:server --rl x2   # 合成
iconbase index                        # 分类与每类多少枚
iconbase api                          # 打印基址
```

合成是**本地算**的 —— 零依赖的渲染引擎,不走 worker,也不靠站点。

换版本:`--release <地址>` 或 `ICONBASE_RELEASE`。下过的资产缓存在
`~/.cache/iconbase/<版本>/` —— 缓存是跟着版本走的,库里发了新版,命令行不会拿旧缓存挡着。

> English: [README.md](README.md)

Apache-2.0。图标本体的许可在数据仓的 `NOTICE.md`。
