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

test('入口不含 node 的东西 —— 浏览器要能直接引', async () => {
  // 主入口带 release(读文件、下载),那个不能进浏览器
  const mod = await import('../dist/index.mjs');
  assert.ok(mod.Release, '主入口有 release');
  assert.equal(engine.Release, undefined, '引擎入口不该有 release');
});
