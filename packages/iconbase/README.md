# iconbase(JS)

架构图图标库 iconbase 的命令行与库。数据从[数据仓](https://github.com/iconbase/iconbase)
的 release 取 —— 不要凭据,不依赖站点。

```sh
npm i -g iconbase        # 命令行
npx iconbase search 虚拟机 --limit 5
```

```js
import { search, get, icons, compose } from 'iconbase';

const hits = await search('虚拟机', 5);   // 搜图标
const svg = await get('infra:server');   // 一枚图标的 SVG
const uri = await icons('infra:server'); // data URI,给内嵌用
const badge = await compose('badge', { icon: 'infra:server', rl: 'x2' }); // 合成,本地算
```

命令行:

```sh
iconbase search 虚拟机 --limit 5     # 搜图标
iconbase get infra:server             # 取一枚图标的 SVG
iconbase icons --ids infra:server     # 取成 data URI(给内嵌用)
iconbase compose badge --icon infra:server --rl x2   # 合成
iconbase index                        # 分类与每类多少枚
iconbase api                          # 打印基址
```

取别的 release:`--release <地址>` 或 `ICONBASE_RELEASE`。下过的资产缓存在
`~/.cache/iconbase/`,第二次不出网。

许可 Apache-2.0;图标本体的许可在数据仓的 `NOTICE.md`。
