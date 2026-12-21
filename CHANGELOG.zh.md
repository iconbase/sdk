# 改动记

## 0.6.3 — 2026-12-21

第 2 轮 review 的 SDK 侧。

### 修的

- **消毒漏了 SMIL 的 `to=` / `from=` / `by=` 与 `src=`** —— 引擎只处理了 `href` / `xlink:href` /
  未加引号的 href / `style` 属性 / `values=` ⇒ `<set attributeName="href" to="https://evil.example/x">`、
  `<image src="https://evil.example/track.png">` 原样进产物 ⇒ 两条路(`/draw/` 与
  `/api/icons.json`)都通。⚠️ 今天在 Chrome 上不可直接利用(审查方起真 Chrome 验过),
  但违反代码自己的白名单规矩,且载荷被**原样回显给外部 API 消费方**。
  ⇒ SMIL 那三个属性跟 `values=` 合并成一条正则整条去掉;`src=` 进外链过滤。
  ⇒ 核过全库 18,795 枚:真图标里这些用法 0 个、新旧实现 0 处不同、幂等 ⇒ **零误伤**。
- **`isSafeKey` 两边口径不一致** —— JS 用 ASCII 口径、Rust 用 Unicode 口径
  ⇒ U+0085/009B/009F 与 U+FEFF 两边结论相反。⇒ 两边都用 Unicode 口径,
  用例**只有一份**(`test/fixtures/safe-key-cases.json`,JS 与 Rust 读同一个文件)⇒ 不可能再走偏。
- **注释说「逐字节相同」实测不成立** —— 差异全在**未闭合**的输入上(新版更严,那是对的)
  ⇒ 改注释,不改行为。
- **`package-lock.json` 记的还是 0.3.1** ⇒ 对上;顺带发现第二个遗留 lockfile ⇒ 删;
  CI 加一道「npm ci 之后 lockfile 不得变动」的检查。
- **新公开 API 一个都没进文档** ⇒ README 加一节:引擎入口与主入口的区别、
  `IconSource` + `httpTransport` 的最小可跑例子(浏览器与 Worker 各一段)、
  `baseIconsOf` 干什么、消毒那几个导出。**例子做成了断言** ⇒ 文档与代码对不上就红。
- **`httpTransport` 生产上没人用** ⇒ 文件头的说法改准确(Worker 与命令行共用;浏览器那份还没接)。

### 验过

SDK 测试 210 个 · Rust 52 个 · fmt / clippy 过 · **金标准 77/77** · **对拍 78/78** ·
全库 18,795 枚消毒零差异且幂等


## 未发布

第 2 轮 review 之后的修补。**没有一条今天在 Chrome 里能直接打** ——
但有两条违反代码自己的规矩,还有一条是文档欠账。

### 修的

- **消毒漏了 SMIL 的 `to=` / `from=` / `by=` 与 `src=`** —— 上一轮补了 `values=`,没补它的三条腿:
  `<set attributeName="href" to="https://evil.example/x">`、`<animate … from=…>`、`<animate … by=…>`、
  `<image src="https://evil.example/track.png">` **原样进产物**。
  ⚠️ **今天在 Chrome 里不可直接利用**(`<set attributeName="href">` 不生效;
  `<image src=外链>` 在 img 与独立文档上下文里都没发请求)——
  但 ① 违反代码自己的白名单规矩(外链一律去掉);② 载荷字符串被**原样回显给外部 API 消费方**
  (`/api/icons.json` 与 `/draw/` 两条路都通);③ 换个渲染端或将来加了 CSP 就会活。
  ⇒ `to=` / `from=` / `by=` 跟 `values=` 一样**整条属性去掉**(SMIL 动画对图标没有意义);
  `src=` 也加进外链过滤。
  **真图标零误伤**:全库 18,795 枚里这四个属性**一次都没出现过**(也没有 `<animate>` / `<set>` / `<image>`),
  改动前后逐枚比对**零差异**、**幂等**。
- **`isSafeKey` 两边口径不一致** —— JS 用 `/[\s -]/`(ASCII),Rust 用 `char::is_control() || char::is_whitespace()`
  (Unicode)⇒ **U+0085 / U+009B / U+009F**:JS 放行、Rust 拒;**U+FEFF**:JS 拒、Rust 放行。
  ⇒ 两边都用 **Unicode 口径**(Rust 那个):JS 改成 `\p{Cc}` 与 `\p{White_Space}`。
  **用例只有一份**(`packages/iconbase/test/fixtures/safe-key-cases.json`,35 条)⇒ JS 与 Rust 读**同一个文件**
  ⇒ 不会再走偏。
- **注释说「逐字节相同」,实测不成立** —— `stripComments` / `stripExternalUrls` 的注释说过头了。
  fuzz 20 万次:**已闭合的输入上两边逐字节相同(0 处不同)**;**未闭合的输入上不同**
  (新版删得更多 —— 那是对的:XML 里未闭合的注释整段都是注释)。
  ⇒ 注释改成准确的说法。真图标上**新旧 0 差异**(全库 18,795 枚)。
- **committed 的 `package-lock.json` 记的还是 0.3.1** —— `packages/iconbase/package.json` 已经是 0.6.2。
  `npm ci` **不报错**(它照着 lockfile 装,也不改它)⇒ 没人收到警告。
  ⇒ 跑 `npm install` 让 lockfile 对上;CI 加一道 `npm ci` 之后 `git diff --exit-code package-lock.json`。
- **还发现了第二个 lockfile** —— `packages/iconbase/package-lock.json` 是工作区改造前的遗留,
  记的还是旧名字 `iconbase` 与旧版本 `0.1.0` ⇒ 删掉(工作区的 lockfile 只有根上那个)。
- **`data/source.ts` 的文件头说「前端、Worker、命令行共用一套策略」** —— 实际上**前端不成立**:
  站点的 `webapp/compose-local.js` 自己写了一套 Map + fetch(没有字节预算、没有 in-flight 去重)。
  ⇒ 文件头改成准确的说法(「Worker 与命令行共用;浏览器那份还没接」)。接过来是**站点的活**。

### 补的文档

- **新公开 API 一个都没进文档** —— `IconSource` · `httpTransport` · `utf8Bytes` · `idToRelPath` ·
  `IconFetchError` · `IconMissingError` · `baseIconsOf` · `sanitizeDataUri` · `sanitizeSvgBody` ·
  以及 `@iconbase/cli/engine` 这个**子路径导出**。
  ⇒ SDK 的 `README.md` 与 `README.zh.md` 各加一节:**引擎入口**是什么、跟主入口的区别;
  `IconSource` + `httpTransport` 的最小可跑例子(浏览器与 Worker 各一段);
  `baseIconsOf` 是干什么的(站点算取图预算要用);消毒那几个导出(共用那一层的出口)。
  ⇒ 包里那两份 README(npm 上用户看到的那两份)也补了同一节。
  ⇒ **例子都做成断言**(`test/readme.test.mjs`)—— 文档跟代码对不上就会红。

### 加的

- 四个新的测试文件:`safe-key-cases.json`(跨语言对拍用例,35 条)· `safe_key_parity.rs`(Rust 那边读同一个文件)
  · `sanitize-real.test.mjs`(真图标消毒零变化 + 幂等)· `readme.test.mjs`(README 的例子逐段跑)。

### 验过

SDK 测试 **210 个**全过 · Rust **52 个**全过 · fmt / clippy 过 · **金标准 77/77** · **对拍 78/78**
· 全库 18,795 枚真图标:消毒**零差异**、**幂等**、走产物那条路**零外链**


## 0.6.2 — 2026-12-21

第 1 轮 review（多 agent）之后的第一批修补。**其中两条是真能打的**，一条是我上一轮引入的回归。

### 修的

- **消毒里的 `url()` 正则回溯爆炸（回归，我上一轮引入的）** —— 那个 `(['"]?)` 捕获的引号被拿去当反向引用，
  遇到**未闭合的 `url(`** 就要试遍所有引号组合 ⇒ 100 KB 的输入从 **1 ms 变成 13421 ms**
  ⇒ 经 Worker 一个请求 **21.7 秒 CPU**（Cloudflare 的 CPU 上限：Free 10 ms / Paid 5 分钟）。
  ⇒ 改成**手写扫描器**（单遍、线性、无回溯）⇒ O(n²) → O(n)，**消除**而不是缩小攻击面。
  注释那条正则（`<!--[\s\S]*?-->`）是同一类 DoS，一并收掉。
  实测：150 KB 的 SVG 体，`renderDraw` **24.4 秒 → 2.27 毫秒**。
  输出不变：全库 18,661 枚真图标 × 3 种 kind = **55,983 项比对，0 差异**。
- **上传的 PNG data URI 能把 Worker 打成未捕获异常** —— `String.fromCharCode(...bytes)` 一次铺十几万个实参 ⇒
  RangeError ⇒ 1101。⇒ 改成分块展开。
- **`baseIconsOf` 对合成过的 id 无限递归** —— `infra:cluster_5` 这种 id 整词长得像 id（`_` 在 id 的字符集里）
  又长得像表达式（`_` 是角标记号）⇒ 走到表达式那一支 ⇒ 叶子把自己还回来 ⇒ 自己调自己 ⇒
  RangeError ⇒ **整个请求 500**。而那几个 id 正是合成 Gallery 配方里用的。⇒ 加一道「见过」的闸。
- **消毒漏了三个口子** —— 未闭合的 `url(` · `<animate values=…>`（不是 href，前面的正则碰不到）。
  页内的 `url(#渐变)` 保留（IconPark 在用）。
- **`data:` URI 原样回显** —— `/api/icons.json` 那条路现在只认**图片**（`mime.startsWith('image/')`），
  不是图片的跳过并说清楚 ⇒ `data:text/html,<script>` 这类**能直接跑脚本**的不再回显。
- **`httpTransport` 没挡 `?` 与 `#`** ⇒ 拼出来的地址会把「取哪一个」改掉。
- **新能力**：`baseIconsOf(id)`（这个 id 会取哪几枚底图 —— 站点算取图预算要用，
  住在这边是因为**表达式只有一份语法**）、`sanitizeDataUri` / `sanitizeSvgBody`。

### 加的

- 三份新的测试文件：`bases.test.mjs`（底图怎么数）· `sanitize-dos.test.mjs`（消毒的对抗载荷 + 不可误伤）·
  `upload-dos.test.mjs`（上传那条路的规模上限）。

### 验过

SDK 测试 **189 个**全过 · Rust **51 个**全过 · fmt / clippy 过 · **金标准 77/77** · **对拍 78/78**


## 0.6.1 — 2026-12-21

两轮 review 之后的修补 —— 一轮查安全,一轮查正确性。
**其中两条是 0.6.0 自己引入的回归。**

### 修的

- **tar 解包路径穿越 ⇒ 任意路径写任意内容(高危)** —— 文件名原样落盘,`path.join` 归一化 `..`
  ⇒ 写到缓存目录之外;三个名字来源(ustar / pax / GNU longname)都通。JS 与 Rust 两端同时中招。
  现在落盘前判「解出来的绝对路径在目标目录内」(新增 `safe.ts` / `safe.rs`)。
- **库里的图标不过消毒** ⇒ `<script>` 能原样进产物。消毒挪到**共用那一层**(所有图标源都过一遍)。
- **消毒漏了两种形式** —— 未加引号的 `href` 与 `style` 属性(页内 `url(#…)` 保留,不动真图标的渐变)。
- **二次方正则** ⇒ 1.2 MB 的畸形图标能把合成卡死 53 秒。改成单遍扫描
  (拿 18019 枚真图标逐个比对,0 处差异;50000 个 `<defs>`:2927 ms → 38 ms)。
- **终端转义注入** ⇒ release 里的控制字符原样进 stdout(清屏、改剪贴板)。
- **解压炸弹 / 下载无上限** ⇒ 加了上限(下载 64 MB、解开 256 MB;数字是量出来的)。
- **`httpTransport` 的路径穿越** ⇒ id 里的 `..` 会跳出基址前缀。
- **`icons()` 的 `Buffer.from(null)` 崩溃** —— 第一次取失败、重试成功时触发(0.6.0 引入的回归)。
- **「网络断了」被说成「这枚图标没有」** ⇒ 用户被告知去首页查 id(0.6.0 引入的回归)。
- **`getMany` 的顺序**不保证等于传入顺序;那条断言是空的(两边都排序 ⇒ 永远相等)。
- **版本化 id**(`infra/v0:server`)拼出的静态路径多了一层 `v0`。
- **同一分类的图标并发取 ⇒ 同一个 tarball 下载解包 N 次** ⇒ 加了进行中的 Promise 去重。
- **`engine.d.ts` 漏了 `ComposedSpec.base`** ⇒ 用 TypeScript 的站点引这个入口直接编译不过。
  顺带把两个入口的 `.d.ts` 与运行时导出**逐个对齐**(原来有 7 处对不上),
  并在构建时**自检**:对不上就构建失败。
- **`IconSource` 与 `httpTransport` 也从 `@iconbase/cli/engine` 导出** —— Worker 与浏览器
  引 engine 入口就够,不用把 release 那套(node 的东西)拖进 Worker。
- **发布链**:两个工作流抢着发同一个 npm 版本(409)⇒ 统一走 OIDC;
  `publish-npm.yml` 加上「标签 == 版本」的检查。

### 加的

- **金标准从 49 条扩到 77 条** —— 补上 `c=` 中间角标 · `pos=` · `style=bubble` · 其余 15 档风格 ·
  `accent=` · `sub=` · `fg=` · `muted=` · `bg=` · `layout=v`。
  以前这些开关改了引擎金标准**不会响**(审查方逐个验过它们确实产出不同的输出)。

### 验过

- SDK 测试 **145 个**全过 · Rust **51 个**全过 · fmt / clippy 过
- **金标准 77 条全对** · **JS 与 Rust 的对拍 78 项,逐字节相同**


## 0.6.0 — 2026-12-20

### 加的

- **取图的那一层,只有一份了** —— `IconSource`:传输是注入的(各环境的数据源不同),
  **策略是共用的**:同时取几枚有上限、取过一次就不再来、同一批里重复的只取一次。
  以前是三份各写各的:浏览器那份(`compose-local.js`)有并发与缓存,
  Worker 那份(`/api/icons.json`)是串行且不缓存 ⇒ 300 枚要 47 秒。
  现在策略住在这个包里,谁接谁对。
- **`@iconbase/cli/engine`** —— 引擎的独立入口:**纯计算、零依赖**,浏览器与 Worker 直接引。
  主入口带 release(读文件、下载、解包),那些是 node 的东西,浏览器跑不了。
  ⇒ 站点以后不用自己留一份引擎拷贝 ⇒ 引擎只有一份,两处对拍的差事也没了。

### 验过

- 引擎入口与站点那份拷贝的输出**逐字节相同**(10 条表达式:合成的、角标的、方框的、嵌套的)
- SDK 的测试 73 个全过(新增 12 个:取图那层 9 个 + 引擎入口 3 个)


## 0.4.2 — 2026-12-10

### 加的

- **方框摆法进表达式了** —— `tri:(a)(b)(c)` 三个摆成三角、`square:(a)(b)(c)(d)` 四个摆成四格。
  形状自带名字,不用猜,也不跟风格后缀 `#(风格)` 抢记号。

### 修的

- **大括号的角标认错了** —— `aws:ecs_{1}` 本该是「右下角挂一枚文字 1」,却被打成
  「把 1 放进 `aws:ecs_` 里」。词读到「{」为止,末尾那个记号被当成了底图的一部分。
  现在认得了,两个角也能混着写(`infra:server^{新}_x2`)。
- **`?hue=` 一直空转** —— 色相的插值是相对的,从前转的是色表,转完再插值还是那个色相。
  改成转**图标自己的色相**(色表那一族的色相不动)。
- **`#(macaron)` 那一枚自己的色表,全局的微调丢了** —— 从前是「自己的色表整个顶掉全局的」。
  现在微调(hue/sat/light/stroke/ink)照样作用在它身上。

## 0.4.1 — 2026-12-10

### 改的

- **文字角标改成小竖牌** —— 左右圆边、上下平边,不再是圆标。面积小了一半,
  盖在图标上时不那么压主体。

## 0.4.0 — 2026-12-09

### 加的

- **风格是「那一枚」的。** `aws:ecs#(macaron)` = 那一枚用马卡龙配色。不同部分可以不同风格,
  没写的那几枚用全局的。
- **角标里放图标不用 `@` 了** —— `a^noto:1st-place-medal` 是角上放那枚图标(通则定的),
  `{noto:1st-place-medal}` 才是文字。
- **分组也能挂角标** —— `(a[b])^1` = 那个合成结果加一枚角标。

### 修的

- **图标永远优先。** 一个词先当图标认,认不出才拆成「底座 + 角标」—— `aws:ecs_1` 是图标
  `aws:ecs_1`(库里认得出的话),认不出才是 `aws:ecs` 加一枚角标。想写死角标写 `aws:ecs_{1}`。
- **带括号的一组认不出是表达式** —— 所以分组上挂角标(`(aws:ecs)^2`)合不出来。

## 0.3.1 — 2026-12-09

### 修的

- **编码过的表达式认不出来。** 路径里的字符是编码过的(`^` 是 `%5E`),所以要先整体解一次,
  再切记号 —— 以前是切完再逐个解。站点的 `/draw/<表达式>` 受影响,命令行不受影响。

## 0.3.0 — 2026-12-09

### 加的

- **合成是一段表达式。** 一段文本说清一枚图标怎么合出来:`infra:server^2`(右上角标)、
  `frame:whiteboard{Hello}`(文字进框里)、`infra:server--aws:ec2`(左右)。记号:`^` `^^` `_`
  `__` 是四角,`--` `||` 是两种布局,`[…]` 是放进里面,`{…}` 是强制文字,`@id` 是强制图标;
  其他先按图标认,库里没有就是文字。
- **规格与一致性用例** —— `spec/compose.md`(与 `spec/compose.zh.md`)与
  `spec/compose-vectors.json`。两处实现跑同一份用例,规则不会走偏。
- **库里的 `draw(expr)`**,命令行上的 `iconbase compose <表达式>`;`get` 也认表达式,直接合
  出来。老的 `compose(kind, params)` 留着。

站点也认表达式了:`/draw/<表达式>`、`api/icons.json?ids=<表达式>`,以及搜索框(查询里有记号
就当表达式,合出来给你看)。老的 `/draw/<kind>?<参数>` 照旧能用。

## 0.2.0 — 2026-12-09

### 修的

- **缓存跟着 release 走。** 以前缓存是按资产名存的:两个 release 共用一个缓存,而且永远
  不更新 —— 「latest」是动的,数据仓每次 push 都发一版,工具却停在第一次拿到的那版。
  现在缓存按 release 的版本分目录(版本从 302 的 Location 里认),六小时认一次。
- **词表里一样长的候选,两边挑的不一样。** Rust 用 HashMap,次序是乱的 —— 同一次跑出来的
  结果都可能不同。改成保留 JSON 里的次序(JS 的 Map 就是这个次序)。
- **Rust 的 `icons` 输出次序随机** —— 改 BTreeMap;JS 那边也按 id 排。
- **untar 把长名字截断**(GNU 与 pax 两种格式)—— 静默改数据。
- **untar 把 macOS 的伴生文件(`._*`)当图标收进来。**
- **`get` 的输出多一个换行** —— 重定向到文件时跟 release 里的原件不是一字不差。
- **命令行的参数解析跟 Rust 那份对不上** —— `--` 之后都是位置参数;多出来的参数报错;
  不认识的命令退出码 2;没给命令时把用法打到标准输出、退出码 1。

### 加的

- **测试**:本地 HTTP 服务器 + 造出来的 release(命令行整条路都跑通)、性质测试
  (随机输入撞规则)、JS/Rust 对拍(同一批请求,输出要逐字节相同)。CI 里每次都跑。
- **README 改成英文**,中文版另存 `README.zh.md`(仓里的、crate 的、npm 包的都是)。
- 描述、关键词与许可文件补齐 —— crates.io 与 npm 上现在能看到说明与 LICENSE。

## 0.1.0 — 2026-12-08

- 第一版:Rust(crates.io)与 JS(npm)两份命令行与库,两边都叫 `iconbase`。
- 数据从数据仓的 release 取(固定链接,一次 API 都不用调)。
- GitHub release 上的二进制:linux(x86_64 / arm64)· macos(x86_64 / arm64)· windows(x86_64)。
