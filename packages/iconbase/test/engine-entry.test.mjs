import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as engine from '../dist/engine.mjs';

/**
 * 引擎入口(`@iconbase/cli/engine`)的回归测试。
 *
 * 站点(Worker 与浏览器)以后引这个入口,不再自己留一份拷贝 ⇒
 * 这个入口缺了什么,站点就炸 ⇒ 在这儿钉住。
 */

test('引擎入口导出了合成要用的那几样', () => {
  for (const name of [
    'renderExpr',
    'renderDraw',
    'parseIconSvg',
    'parseComposedId',
    'KINDS',
    'hasOperator',
    'parseExpr',
    'compileExpr',
    'DrawError',
    'STYLE_BY_ID',
    'styleFromParams',
  ]) {
    assert.ok(engine[name], `入口少了 ${name}`);
  }
});

test('引擎入口也带上了 id 与检索那几样', () => {
  for (const name of ['parseId', 'hydrate', 'matchQuery', 'termIcons', 'norm']) {
    assert.ok(engine[name], `入口少了 ${name}`);
  }
});

test('引擎入口也导出了取图的那一层 —— 不用碰主入口', () => {
  // ⚠️ 以前 IconSource 与 httpTransport **只**从主入口导出
  // ⇒ Worker 要用它们就得引主入口
  // ⇒ 主入口带 release(读文件、下载、解包,全是 node 的东西)
  // ⇒ Worker 的 bundle 从 3.03 MB 涨到 3.13 MB,而且把 node 的东西拖进 Worker
  // 本身就不干净。
  //
  // 这两个是**零依赖、纯策略**(只用 URL 与 TextEncoder)⇒ 应该在引擎入口也有。
  // ⇒ 站点与浏览器引 engine 入口就够。
  for (const name of ['IconSource', 'httpTransport']) {
    assert.ok(engine[name], `引擎入口少了 ${name}`);
  }
});

test('引擎入口的 IconSource 与 httpTransport 真能用 —— 不是空壳', async () => {
  const src = new engine.IconSource({
    transport: async (id) => `<svg id="${id}"/>`,
  });
  assert.equal(await src.get('infra:server'), '<svg id="infra:server"/>');

  const seen = [];
  const t = engine.httpTransport('/iconbase', async (url) => {
    seen.push(url);
    return { ok: true, text: async () => '<svg/>' };
  });
  assert.equal(await t('infra:server'), '<svg/>');
  assert.equal(seen[0], '/iconbase/i/infra/server.svg');
});

test('主入口**继续**导出取图的那层 —— 两处都导,别破坏老用法', async () => {
  // ⚠️ 引擎入口加了不代表主入口能去掉 —— 已有用法都从主入口引
  const mod = await import('../dist/index.mjs');
  for (const name of ['IconSource', 'httpTransport']) {
    assert.ok(mod[name], `主入口少了 ${name}`);
  }
});

test('引擎入口不含 node 的东西 —— 浏览器要能直接引', async () => {
  // 主入口带 release(读文件、下载),那个不能进浏览器
  const mod = await import('../dist/index.mjs');
  assert.ok(mod.Release, '主入口有 release');
  assert.equal(engine.Release, undefined, '引擎入口不该有 release');
});

test('引擎入口的产物里没有 node 的痕迹', async () => {
  // ⚠️ 引擎入口是**浏览器安全**的 —— 里面不许有 node 的东西
  // (node: 前缀的模块、require(...)、process.*)
  //
  // 光看导出名不够:某个模块可能偷偷 import 了 node 的东西
  // ⇒ 直接扫产物。
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../dist/engine.mjs', import.meta.url), 'utf8');
  for (const bad of ['node:', 'require(', 'process.']) {
    assert.equal(src.includes(bad), false, `引擎入口里有 ${bad} —— 浏览器跑不了`);
  }
});

test('parseComposedId 给得出 base —— 声明里也得有这一条', () => {
  // ⚠️ ComposedSpec.base:运行时(src/engine/index.ts)一直有,
  // 但手写的 dist/engine.d.ts 里**漏了** ⇒
  // 用 TypeScript 的站点引这个入口会报类型错(spec.base 不存在)
  // ⇒ 站点只能在自己仓里加一份模块增补(sdk-engine.d.ts)临时绕过。
  //
  // 这里钉住运行时 ⇒ 声明对不对由 build.mjs 里的 tsc 自检管着。
  const spec = engine.parseComposedId('infra:disk?rl=x2');
  assert.ok(spec, '合成 id 要能拆');
  assert.equal(spec.base, 'infra:disk', 'base 是 ? 之前的那一段');
  assert.equal(spec.kind, 'badge');
  assert.equal(spec.params.get('rl'), 'x2');
});

// ---------------------------------------------------------------- ⑨
//
// STYLE_BY_ID 的类型声明错成 `Record<string, any>`,而运行时是 Map
// ⇒ TS 用户写 `STYLE_BY_ID.get('macaron')` 会被类型检查拒掉。
// 顺带:错误消息里 `Object.keys(Map)` 恒为 `[]` ⇒ 后面那个列表永远是空的。

test('⑨ STYLE_BY_ID 是 Map —— 能用 .get() 取', () => {
  assert.ok(engine.STYLE_BY_ID instanceof Map, '运行时就该是 Map');
  const st = engine.STYLE_BY_ID.get('macaron');
  assert.ok(st, 'macaron 该取得到');
  assert.equal(st.id, 'macaron');
  assert.ok(Array.isArray(st.palette));
});

test('⑨ 每一档风格都有 id —— 空的只是「原版」那一档', () => {
  const ids = [...engine.STYLE_BY_ID.keys()];
  assert.ok(ids.length >= 16, `风格有 ${ids.length} 档`);
  assert.equal(ids.filter(Boolean).length, ids.length - 1, '只有一档没有名字');
});

test('⑨ 不认的风格 —— 错误消息后面要列出全部风格', () => {
  // 以前是 `Object.keys(STYLE_BY_ID).join(' / ')` ⇒ 恒为 `[]`
  // ⇒ 消息永远是「不认的风格「x」—— 风格有:」后面空着。
  //
  // 风格是在**取图标那一步**认的 ⇒ 得先有一枚能取到的底图,
  // 免得先报「找不到图标」,走不到风格那一步。
  const getIcon = async () => ({
    body: '<rect x="4" y="4" width="16" height="16" fill="#334155"/>',
    w: 24, h: 24, vx: 0, vy: 0,
  });
  const bad = engine.renderExpr('infra:server#(nosuchstyle)', getIcon);
  return assert.rejects(bad, (e) => {
    assert.match(e.message, /不认的风格「nosuchstyle」/);
    // 列表不能是空的
    assert.match(e.message, /风格有:\S+/, `列表是空的:${e.message}`);
    // 每一档有名字的都要在
    for (const id of [...engine.STYLE_BY_ID.keys()].filter(Boolean)) {
      assert.ok(e.message.includes(id), `列表里少了 ${id}:${e.message}`);
    }
    return true;
  });
});
