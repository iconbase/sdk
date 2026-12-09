# 改动记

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
