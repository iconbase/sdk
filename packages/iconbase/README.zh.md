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

### 引擎入口 —— 浏览器与 Worker 用这个

JS 有**两个**入口:

| 入口 | 是什么 | 跑在哪 |
| --- | --- | --- |
| `@iconbase/cli` | 整个库 —— **含 `Release`** | 只有 node |
| `@iconbase/cli/engine` | 渲染引擎 —— **零依赖** | 浏览器、Worker、node |

`Release` 读文件、下 tar 包、解包 —— 那些是 **node 的东西**。引擎入口是纯计算
⇒ 浏览器与 Worker 引 `@iconbase/cli/engine`,不用碰主入口。
它还带着共用的取图那层(`IconSource`、`httpTransport`)、表达式解析与消毒:

```js
import { IconSource, httpTransport, baseIconsOf, drawnIconsOf, sanitizeSvgBody } from '@iconbase/cli/engine';

const source = new IconSource({
  transport: httpTransport('https://cdn.example/iconbase', fetch),
  concurrency: 8,
  cacheBytes: 4 * 1024 * 1024,
});
const svg = await source.get('infra:server');       // null = 没有这一枚
const batch = await source.getMany(['infra:server', 'aws:ec2']); // Map,按传入顺序

baseIconsOf('infra:server--aws:ec2');  // ['infra:server', 'aws:ec2'] —— 这个 id 提到了哪几枚
drawnIconsOf('infra:server--aws:ec2'); // 引擎真的会取的那几枚
sanitizeSvgBody(body);                 // 共用的那一层消毒 —— 与引擎是同一套规则
```

完整说明在 [SDK 的 README](https://github.com/iconbase/sdk#%E5%BC%95%E6%93%8E%E5%85%A5%E5%8F%A3--%E6%B5%8F%E8%A7%88%E5%99%A8%E4%B8%8E-worker-%E7%94%A8%E8%BF%99%E4%B8%AA)里。

命令行:

```sh
iconbase search 虚拟机 --limit 5     # 搜图标
iconbase get infra:server             # 取一枚图标的 SVG,原样输出
iconbase icons --ids infra:server     # 取成 data URI(给内嵌用)
iconbase compose badge --icon infra:server --rl x2   # 合成
iconbase index                        # 分类与每类多少枚
iconbase api                          # 打印基址
```

命令行**默认说英文** —— 它发布在 npm 与 crates.io 上,读者是国际用户;
中文离得只有一个记号(一个环境变量):

```sh
iconbase --lang zh search 虚拟机       # 中文
ICONBASE_LANG=zh iconbase --help      # 脚本里用环境变量
```

都不给就看系统 locale(`zh_*` → 中文,其余英文)—— 跟 git、curl 一个规矩。
库里报的错也是同一门语言。

合成是**本地算**的 —— 零依赖的渲染引擎,不走 worker,也不靠站点。

换版本:`--release <地址>` 或 `ICONBASE_RELEASE`。下过的资产缓存在
`~/.cache/iconbase/<版本>/` —— 缓存是跟着版本走的,库里发了新版,命令行不会拿旧缓存挡着。

> English: [README.md](README.md)

Apache-2.0。图标本体的许可在数据仓的 `NOTICE.md`。
