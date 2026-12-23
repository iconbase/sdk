# iconbase SDK

[iconbase](https://github.com/iconbase/iconbase)(架构图图标库)的命令行与库。两份实现都叫 `iconbase`:

| 仓内 | 发到 | 装 |
| --- | --- | --- |
| `crates/iconbase` | crates.io | `cargo install iconbase` |
| `packages/iconbase` | npm(`@iconbase/cli`) | `npm i -g @iconbase/cli` —— 命令还是 `iconbase` |

库里有 18,795 枚图标、48 个分类,键名是 `<cat>:<concept>`,读起来就是画面:
`infra:server`、`aws:ec2`、`ai:llm`、`si:php`。

> English: [README.md](README.md)

## 数据从哪来

图标本体在[数据仓](https://github.com/iconbase/iconbase),它**发版本**。SDK 认的是那个版本的固定链接:

```
https://github.com/iconbase/iconbase/releases/latest/download/<资产名>
```

那个跳转是 CDN 化的 —— **一次 API 都不用调**,所以没有限流、不要凭据,也不依赖站点活着。
下过的资产缓存在 `~/.cache/iconbase/<版本>/` —— **缓存是跟着版本走的,不是跟着工具走的**:
库里发了新版,命令行不会拿旧缓存挡着(每六小时重新认一次版本,`ICONBASE_CACHE_TTL` 以秒为单位可调)。

换版本:`--release <地址>` 或 `ICONBASE_RELEASE`。

## 命令行

```sh
iconbase search 虚拟机 --limit 5     # 搜图标(中文名、别名、英文名、id 都认)
iconbase get infra:server             # 取一枚图标的 SVG,原样输出
iconbase icons --ids infra:server     # 取成 data URI(给内嵌用)
iconbase compose 'infra:server^2'     # 合成 —— 一段表达式说清怎么合
iconbase index                        # 分类与每类多少枚
iconbase api                          # 打印基址
```

`--release <地址>` 换版本,`--site <地址>` 换站点基址,`--help` 打印用法。

## 库

Rust:

```rust
let ib = iconbase::Iconbase::new();

for hit in ib.search("虚拟机", 5)? {
    println!("{} {}", hit.id, hit.zh);
}

let svg = ib.get("infra:server")?;
let uris = ib.icons(&["infra:server"])?;
```

JS:

```js
import { search, get, icons, compose, draw } from 'iconbase';

const hits = await search('虚拟机', 5);   // 搜
const svg = await get('infra:server');   // 取一枚
const uri = await icons('infra:server'); // data URI
const badge = await draw('infra:server^2');        // 合成 —— 一段表达式
const legacy = await compose('badge', { icon: 'infra:server', rl: 'x2' }); // 老写法
```

### 引擎入口 —— 浏览器与 Worker 用这个

JS 有**两个**入口,它们不是一回事:

| 入口 | 是什么 | 跑在哪 |
| --- | --- | --- |
| `@iconbase/cli` | 整个库 —— **含 `Release`** | 只有 node |
| `@iconbase/cli/engine` | 渲染引擎 —— **零依赖** | 浏览器、Worker、node |

主入口里带着 `Release`:读文件、下 tar 包、解包 —— 那些是 **node 的东西**,浏览器跑不了,
Worker 也不该把它拖进去(Worker 为了用它们引主入口,bundle 涨了 100 KB)。
引擎入口是**纯计算**(只需要 `URLSearchParams` 与 `TextEncoder`)
⇒ 浏览器与 Worker 引 `@iconbase/cli/engine`,不用碰主入口。

引擎入口里还带着**取图的那一层**(`IconSource`、`httpTransport`)、**表达式解析**与
**消毒** —— 见下。

```js
import {
  renderExpr,       // 渲染一段合成表达式
  parseIconSvg,     // 解析一枚图标的 SVG
  baseIconsOf,      // 这个 id 提到了哪几枚底图?
  drawnIconsOf,     // 引擎真的会取哪几枚底图?
  STACK_ICONS_MAX,  // 叠加型最多画几枚
  sanitizeSvgBody,  // 共用的那一层消毒
  IconSource,       // 取图的那一层
  httpTransport,    // ……架在 fetch 上面
} from '@iconbase/cli/engine';
```

### 取图的那一层 —— `IconSource` 与 `httpTransport`

取图这件事到处都一样,所以代码也只有一份:一次取几枚、同一枚不取两遍、缓存按字节封顶。

**传输**是注入的 —— 浏览器走 CDN、Worker 走自己的静态资源、命令行走 release;
**策略**是共用的:并发有上限(串行取 300 枚要 47 秒,并发 32 路只要 3 秒)、
LRU 缓存按 **UTF-8 字节**封顶、in-flight 去重(同一枚同时要三次只取一次)。

> ⚠️ **浏览器那份还没接上** —— 站点的 `webapp/compose-local.js` 现在还是自己写的一套
> Map + fetch(没有字节预算、没有 in-flight 去重)。接过来是**站点的活**(service 仓),
> 不是这个仓的活。Worker 那份**已经**用上这一层了。

**浏览器里:**

```js
import { IconSource, httpTransport } from '@iconbase/cli/engine';

const source = new IconSource({
  transport: httpTransport('https://cdn.example/iconbase', fetch),
  concurrency: 8,
  cacheBytes: 4 * 1024 * 1024,
});

const svg = await source.get('infra:server');        // null = 没有这一枚
const batch = await source.getMany(['infra:server', 'aws:ec2']); // Map,按传入顺序
```

**Worker 里:**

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

`httpTransport(base, fetchImpl)` 把 id 映到静态路径 `i/<分类>/<概念>.svg`。
**不认的 id**(`..`、空段、`?`、`#`、空白)**一律不取** —— 直接给 null,不发请求
⇒ 一个恶意的 id 也走不出那个基址。

有两件事值得知道:

- **给 null = 「没有这一枚」**;传输层**抛错**是「**取失败**」
  ⇒ 抛成 `IconFetchError`(带着那个 id)。这两件事不一样,命令行的说法也不一样。
- **`utf8Bytes(text)`** 是字符串的 UTF-8 字节数。`text.length` 是 UTF-16 码元数 ——
  中文在那边算 1,在 UTF-8 里是 3 个字节 ⇒ 缓存会比预算多占三倍。
  预算说的是字节,那账就得按字节算。

### 引擎入口的导出(一个一个)

`@iconbase/cli/engine` 是**纯计算** —— 不碰文件、不出网、不用 node 的 API
⇒ 浏览器与 Worker 可以直接引。

| 导出 | 是什么 |
|---|---|
| `renderDraw(kind, params, getIcon)` | 渲染 `KINDS` 里的一种(`badge` / `in` / `icon-text` / `text-icon` / `icon-text-v` / `stack`) |
| `renderExpr(expr, getIcon, params)` | 渲染一段表达式(`a--b` / `a^{2}` / `frame:board{hi}` / `tri:(a)(b)(c)`) |
| `KINDS` | `renderDraw` 认的那几种 |
| `parseIconSvg(text)` | 一份 SVG 文档 → 引擎要用的那几块 |
| `parseComposedId(id)` | 合成 id → 它的 kind 与参数 |
| `parseExpr` / `compileExpr` | 表达式的文法:文本 → 树、树 → 文本 |
| `hasOperator` / `looksLikeExpr` | 「这是不是一段表达式」 |
| `splitStyle` | 把 `#(风格)` 后缀从 id 上摘下来 |
| `baseIconsOf` | 这个 id **提到**了哪几枚底图 |
| `drawnIconsOf` | 引擎**真的会取**哪几枚底图 |
| `STACK_ICONS_MAX` | 叠加型最多画几枚 |
| `leafIconRefs` | 表达式树里的图标引用 |
| `textW` / `extractPrimary` | 文字宽度、正文的主色 |
| `restyleBody` / `styleOf` / `styleFromParams` / `remapColor` | 风格系统(色表) |
| `STYLES` / `STYLE_BY_ID` | 那几张色表 |
| `sanitizeSvgBody` / `sanitizeSvgDoc` / `sanitizeDataUri` | 消毒层 —— 每个图标源都要过它 |
| `IconSource` / `httpTransport` / `idToRelPath` / `utf8Bytes` / `IconFetchError` | 取图层(并发、缓存、进行中去重) |
| `matchQuery` / `termIcons` / `scoreEntry` / `vocabScore` / `hayOf` / `norm` / `extraFor` / `bumpMatchCtx` | 检索的语义 |
| `parseId` / `hydrate` | id 的解析 |
| `DrawError` / `ExprError` | 引擎抛的两种错 |

### `baseIconsOf` —— 这个 id **提到**了哪几枚底图?

一枚合成的 id 可能要拉好几枚底图:`infra:server--aws:ec2` 取两枚,
`square:(a)(b)(c)(d)` 取四枚。站点得**在取之前**就知道这个
⇒ 好在一个请求要撞上子请求上限之前就把 id 砍短、并把砍了多少说清楚。

```js
import { baseIconsOf } from '@iconbase/cli/engine';

baseIconsOf('infra:server--aws:ec2');  // ['infra:server', 'aws:ec2']
baseIconsOf('tri:(a:b)(c:d)(e:f)');    // 三枚底图
baseIconsOf('infra:server#(macaron)'); // ['infra:server'] —— 风格后缀不算一次取图
```

结果是**去重之后**的,按第一次出现的次序;嵌套的表达式会递归展开。
**别自己另写一套解析** —— 表达式的文法只有一份,这个函数就是那一份的出口。

⚠️ **它数的是「id 提到了谁」,不是「引擎真会取谁」**。叠加型(`kind=stack`)引擎最多画
`STACK_ICONS_MAX`(5)枚 ⇒ id 里提到 29 枚,引擎只会取 5 枚
⇒ **拿 `baseIconsOf` 算预算会多算**。

### `drawnIconsOf` —— 引擎**真的会取**哪几枚底图

同一件事,但答的是算预算需要的那一问:

```js
import { drawnIconsOf, STACK_ICONS_MAX } from '@iconbase/cli/engine';

const many = ['a:1', 'a:2', 'a:3', 'a:4', 'a:5', 'a:6', 'a:7'].join(',');
const id = `infra:server?kind=stack&icons=${many}`;

baseIconsOf(id).length;   // 7 —— id 提到了七枚
drawnIconsOf(id).length;  // 5 —— 引擎真会取五枚(STACK_ICONS_MAX)
```

⇒ **算预算用 `drawnIconsOf`**。`baseIconsOf` 保持原样:它是对外的 API
(命令行与文档站都在用),它答的是**语法**那一问,而它答得没错。

### 消毒

图标能走到的每一条路都过**同一个**消毒:库里的图标、上传的 data URI、合成的表达式 ——
脚本元素、事件属性、外链(`href` / `xlink:href` / `src`)、`style` 里的外链 `url(...)`、
SMIL 动画属性(`values` / `to` / `from` / `by`)都要去掉
⇒ 产物是别人会打开的文档,不能引任何外部资源。

它**导出**出来,是为了让别的调用方用**同一套规则**,而不是另抄一份:

```js
import { sanitizeSvgBody, sanitizeDataUri } from '@iconbase/cli/engine';

sanitizeSvgBody('<svg viewBox="0 0 24 24"><script>alert(1)</script><rect .../></svg>');
// → '<svg viewBox="0 0 24 24"><rect .../></svg>'

sanitizeDataUri(uploadedDataUri);
// → 消毒过的同一个 URI;不是图片的话给 null
```

`sanitizeDataUri` 在**没东西要改**的时候把 URI **原样**给回 —— 干净的图标一个字节都不动。

### 合成是一段表达式

一段表达式说清一枚合成图标怎么合出来:

```
infra:server^2                右上角标「2」
frame:whiteboard{你好}         文字进框里
infra:server--aws:ec2         左右
infra:server||{生产}           下接文字
infra:server^noto:1st-place-medal   角上放一枚图标
aws:ecs#(macaron)             那一枚用马卡龙配色
```

记号:`^` `^^` `_` `__` 是四角,`--` `||` 是两种布局,`[…]` 是放进里面,`{…}` 是强制文字,
`@id` 是强制图标,`#(风格)` 是那一枚的风格;其他先按图标认 —— 库里没有就是文字。

文法、语义与一致性用例在 [`spec/compose.zh.md`](spec/compose.zh.md) —— TS 与 Rust 两处实现跑的是
**同一份用例**,所以不会走偏。

搜索在本地筛:索引、名字表、语义表下一次下完,之后就在自己机器上筛。同一个词,
网页、命令行、库里给的是同一个结果。

## 两边差在哪

- **合成目前只有 JS 那份。** JS 包带零依赖的渲染引擎(`compose('badge', {...})`,本地算,
  不走 worker)。Rust 的 v1 只做数据层(搜、取、索引、data URI);移植记在
  在计划中。
- **搜索引擎的规则是同一份,两处实现** —— JS 的 `match.mjs` 与 Rust 的 `matching.rs`。
  两边靠对拍(`scripts/parity.mjs`)保持一致:同一批请求走两遍命令行,输出要逐字节相同,
  CI 里每次都跑。改了规则要改两处 —— 改一处,网页与命令行就会慢慢走偏,
  而那种偏是查不出来的。

## 发版

打标签 `v<版本>`:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

流水线编二进制(Linux、macOS、Windows)挂到 release。npm 由另一个工作流
(`publish-npm.yml`)走 **OIDC 可信发布**:**不要 `NPM_TOKEN`**,也不用长期令牌 ——
GitHub 递一张短命的 OIDC 令牌,npm 拿它换一张一次性的发布令牌。
前提是 npm 那边把这个仓与那个工作流配成 `@iconbase/cli` 的可信发布者;工作流本身一个 secret 都不用。

crates.io **没接上**:`release.yml` 只在仓里配了 `CARGO_REGISTRY_TOKEN` 的情况下才发 crate,
而这个仓**一个 secret 都没配** ⇒ 那一步**静悄悄地跳过** ⇒ crate 到不了 crates.io。
0.6.6 就是这么**手工**发的(用本机的 `~/.cargo/credentials.toml`)。

⇒ 今天打一个标签真正拿到的是:npm 包(OIDC;前提是 npm 那边的可信发布者配好了)与二进制。
crate 还得手工发;GitHub release 页面**不保证有** —— 只要有一个二进制任务没跑完
(macOS 那两个在抢稀缺的 macOS runner),整个 release job 就被跳过。

整条发版链条(GitHub Release、crates.io、npm)正在重做,见
[iconbase/mneme#38](https://github.com/iconbase/mneme/issues/38)。

## 许可

Apache-2.0。图标本体的许可在数据仓的 `NOTICE.md` 与 `licenses/`。
