// 合成表达式 —— 拿一致性用例跑一遍。
//
// 用例在 sdk 仓的 spec/compose-vectors.json —— **同一份**,两处实现(TS 与 Rust)都跑它:
// 这是「同一份规则,两处实现」不走偏的唯一保证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { parseExpr, compileExpr, hasOperator, looksLikeId } from '../src/engine/expr.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(
  readFileSync(join(HERE, '..', '..', '..', 'spec', 'compose-vectors.json'), 'utf8'),
);
const IDS = new Set(VECTORS.icons);
const isIcon = (id) => IDS.has(id);

test('一致性用例:每个表达式都归约成期望的 kind 与参数', async () => {
  for (const c of VECTORS.cases) {
    const got = await compileExpr(parseExpr(c.expr), isIcon);
    assert.equal(got.kind, c.kind, `${c.expr}: kind`);
    assert.deepEqual(got.params, c.params, `${c.expr}: 参数`);
  }
});

test('一致性用例:该报错的都报错', async () => {
  for (const c of VECTORS.errors) {
    await assert.rejects(
      async () => compileExpr(parseExpr(c.expr), isIcon),
      (e) => {
        assert.ok(e.message.includes(c.error), `${c.expr}: ${e.message}`);
        return true;
      },
      c.expr,
    );
  }
});

test('有记号的才是表达式', () => {
  assert.equal(hasOperator('infra:server'), false);
  assert.equal(hasOperator('infra:server^2'), true);
  assert.equal(hasOperator('a--b'), true);
  assert.equal(hasOperator('a[b]'), true);
});

test('像 id 的才像 id', () => {
  assert.equal(looksLikeId('infra:server'), true);
  assert.equal(looksLikeId('aws:ec2'), true);
  assert.equal(looksLikeId('hello'), false);
  assert.equal(looksLikeId('hello world'), false);
});
