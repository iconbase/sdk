// 图标 id 的拆法 —— **只有这一份**,两边都用它。
//
// 为什么提到这里:拆 id 的规矩有两处要用,而两处以前各写各的:
//   - release.ts:拆出分类与概念,好去分类包里找那一枚
//   - data/source.ts:拆出分类与概念,好拼静态路径 `i/<分类>/<概念>.svg`
// 两处拼出来的路径必须一样 —— 版本化的 id(`infra/v0:server`)里那个 `v0`
// **不是**路径的一段,只是版本号 ⇒ 路径是 `i/infra/server.svg`。
// 各写各的,早晚会岔开(那就多出一层 `v0`,取不到)。
//
// ⚠️ 要改这里的规矩,记得两边一起改:
//   - JS:本文件 + crates/iconbase/src/release.rs 的 split_id
//   - Rust:crates/iconbase/src/release.rs 的 split_id
//
// id 的两种形状:
//   <cat>:<concept>          平铺分类
//   <cat>/v<n>:<concept>     版本化分类
//
// 拆出来的**概念**取的是最后一段(`:` 后面再按 `/` 取最后一段);
// 分类取的是 `:` 之前那一段里**最后一个** `/` 之前 —— 版本号那层(`/v0`)不算分类。
//
// ⚠️ JS 与 Rust 在**多层斜杠**的 id 上不一样(JS 取最后一个 `/` 之前,
// Rust 取第一个 `/` 之后)—— 那是早有的分歧,两边都安全(都没有 `..` 落到缓存外面),
// 只是消息不同。这里**照旧**保持 JS 那边的规矩,不要顺手改。

/** id → 分类与概念 */
export const splitId = (id: string): { cat: string; concept: string } => {
  const s = String(id || '');
  const i = s.indexOf(':');
  const left = i < 0 ? s : s.slice(0, i);
  const right = i < 0 ? '' : s.slice(i + 1);
  // 分类 = 最后一个 `/` 之前那一段 —— `infra/v0:server` 的分类是 `infra`,不是 `infra/v0`
  const cut = left.lastIndexOf('/');
  const cat = cut >= 0 ? left.slice(0, cut) : left;
  // 概念 = `:` 后面最后一段
  const concept = right.split('/').pop() || '';
  return { cat, concept };
};
