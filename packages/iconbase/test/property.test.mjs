// 性质测试 —— 拿随机输入撞规则,看有没有反例。
//
// 为什么要有:规则的边界(空串、超长词、只有分隔符、跨语言混排)手写例子
// 想不全 —— 随机撞几百次,反例自己会冒出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { norm, vocabScore, termIcons, matchQuery, scoreEntry, hayOf } from '../src/engine/match.mjs';
import { hydrate } from '../src/engine/id.mjs';
import { fnv1a, keyOfUrl, splitId } from '../src/release.ts';

/** 自己写的随机数 —— 种子固定,反例能复现 */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const ALPHABET = 'abcdefgxyzABCXYZ0123456789-_. 　中文词';

/** 随机词:长度、字符、大小写、空格与连字符都掺着 */
function randomWord(rand) {
  const n = 1 + Math.floor(rand() * 12);
  let w = '';
  for (let i = 0; i < n; i++) {
    w += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  }
  return w;
}

const ctx = {
  zh: new Map([['ai:agent', '智能体']]),
  vocab: new Map([
    ['agent', 'ai:agent'],
    ['对象存储', 'infra:object'],
    ['object storage', 'infra:object'],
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

test('norm:幂等 —— 归一两次跟一次一样', () => {
  const rand = rng(1);
  for (let i = 0; i < 500; i++) {
    const w = randomWord(rand);
    assert.equal(norm(norm(w)), norm(w), `「${w}」`);
  }
});

test('norm:归一之后不留空格与下划线', () => {
  const rand = rng(2);
  for (let i = 0; i < 500; i++) {
    const w = norm(randomWord(rand));
    assert.ok(!/\s/.test(w), `「${w}」还有空白`);
    assert.ok(!w.includes('_'), `「${w}」还有下划线`);
  }
});

test('词表命中:分数只能是 95 / 92 / 87,认不出就是 null', () => {
  const rand = rng(3);
  const known = new Set(ctx.vocab.values());
  for (let i = 0; i < 500; i++) {
    const w = randomWord(rand);
    const hit = vocabScore(w, ctx);
    if (hit === null) continue;
    assert.ok([95, 92, 87].includes(hit.score), `「${w}」给了 ${hit.score}`);
    assert.ok(known.has(hit.id), `「${w}」指到了不存在的 ${hit.id}`);
  }
});

test('打分:空词是 0;id 对上就是 100', () => {
  const rand = rng(4);
  for (let i = 0; i < 300; i++) {
    const w = randomWord(rand);
    const m = icons[Math.floor(rand() * icons.length)];
    const extra = { vid: null, vscore: 0, sibSet: null, nq: norm(w) };
    assert.equal(scoreEntry(m, '   ', ctx, extra), 0);
    assert.equal(scoreEntry(m, m.id, ctx, extra), 100);
  }
});

test('候选取多少给多少,不重样', () => {
  const rand = rng(5);
  for (let i = 0; i < 300; i++) {
    const w = randomWord(rand);
    const limit = Math.floor(rand() * 5);
    const hits = termIcons(w, icons, ctx, limit);
    assert.ok(hits.length <= limit);
    assert.equal(new Set(hits.map((h) => h.id)).size, hits.length, `「${w}」重了`);
  }
});

test('搜索:空词全中;非空词不能把 id 自己弄丢', () => {
  const rand = rng(6);
  for (let i = 0; i < 300; i++) {
    const m = icons[Math.floor(rand() * icons.length)];
    assert.equal(matchQuery(m, '', ctx), true);
    assert.equal(matchQuery(m, '   ', ctx), true);
    // id 归一之后一定在自己的检索面里
    const hay = hayOf(m, ctx);
    assert.ok(hay.includes(norm(m.id)), `${m.id} 的检索面里没有自己`);
  }
});

test('认版本:认不出就是 null,认出就是那一段', () => {
  const rand = rng(7);
  for (let i = 0; i < 300; i++) {
    const tag = randomWord(rand).replace(/[/?#]/g, '') || 'x';
    const url = `https://github.com/iconbase/iconbase/releases/download/${tag}/index.json`;
    assert.equal(keyOfUrl(url), tag);
  }
  assert.equal(keyOfUrl('https://example.com/a/b'), null);
});

test('散列:一样的输入永远一样', () => {
  const rand = rng(8);
  for (let i = 0; i < 300; i++) {
    const w = randomWord(rand);
    assert.equal(fnv1a(w), fnv1a(w));
    assert.match(fnv1a(w), /^[0-9a-f]{8}$/);
  }
});

test('拆 id:分类与概念都对得上', () => {
  const rand = rng(9);
  const cats = ['infra', 'db', 'ai'];
  for (let i = 0; i < 300; i++) {
    const cat = cats[Math.floor(rand() * cats.length)];
    const concept = randomWord(rand).replace(/[:/\s]/g, '') || 'x';
    const id = `${cat}:${concept}`;
    const p = splitId(id);
    assert.equal(p.cat, cat);
    assert.equal(p.concept, concept);
  }
});
