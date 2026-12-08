// 搜索引擎的规则 —— 纯函数,不碰网络。
//
// 为什么单独测:这份规则网页与命令行共用,改错了会出现「网页找得到、
// 命令行找不到」这种没法查的错。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { norm, vocabScore, termIcons, matchQuery } from '../src/engine/match.mjs';
import { parseId, hydrate } from '../src/engine/id.mjs';

const ctx = {
  zh: new Map([['ai:agent', '智能体']]),
  vocab: new Map([
    ['agent', 'ai:agent'],
    ['对象存储', 'infra:object'],
    ['pad', 'dev:ipad'],
  ]),
  concept: new Map([['ai:agent', 'ai-agent']]),
  conceptIds: new Map([['ai-agent', ['ai:agent', 'oci:remote-agent']]]),
  conceptZh: new Map([['ai-agent', '智能体']]),
  kw: new Map([['ai:agent', ['大模型', 'llm']]]),
  cats: [{ cat: 'ai' }, { cat: 'infra' }],
};

const icons = [
  hydrate({ id: 'ai:agent', descEn: 'Agent' }),
  hydrate({ id: 'oci:remote-agent', descEn: 'Remote Agent' }),
  hydrate({ id: 'infra:object', descEn: 'Object Storage' }),
  hydrate({ id: 'infra/v0:api', descEn: 'API' }),
];

test('norm 把空格/下划线/连字符折成一样', () => {
  assert.equal(norm('Object Storage'), 'object-storage');
  assert.equal(norm('object_storage'), 'object-storage');
  assert.equal(norm('object-storage'), 'object-storage');
  assert.equal(norm(''), '');
});

test('词表命中:精确 > 前缀 > 包含', () => {
  assert.deepEqual(vocabScore('agent', ctx), { id: 'ai:agent', score: 95 });
  assert.deepEqual(vocabScore('对', ctx), { id: 'infra:object', score: 92 });
  assert.equal(vocabScore('没有这个词', ctx), null);
});

test('parseId 拆出分类与概念', () => {
  assert.deepEqual(parseId('infra:api'), { cat: 'infra', version: null, concept: 'api' });
  assert.deepEqual(parseId('infra/v0:api'), { cat: 'infra', version: 'v0', concept: 'api' });
});

test('hydrate 补出 cat / concept / version', () => {
  const m = hydrate({ id: 'infra/v0:api', descEn: 'API' });
  assert.equal(m.cat, 'infra');
  assert.equal(m.concept, 'api');
  assert.equal(m.version, 'v0');
});

test('termIcons:词表命中的那枚排前面,同概念的兄弟跟着', () => {
  const hits = termIcons('agent', icons, ctx, 3);
  assert.equal(hits[0].id, 'ai:agent');
  assert.ok(hits.map((h) => h.id).includes('oci:remote-agent'));
});

test('matchQuery:中文名与关键词都命中', () => {
  const m = icons[0];
  assert.equal(matchQuery(m, '智能体', ctx), true); // 中文名
  assert.equal(matchQuery(m, '大模型', ctx), true); // 关键词
  assert.equal(matchQuery(m, '毫不相干', ctx), false);
});
