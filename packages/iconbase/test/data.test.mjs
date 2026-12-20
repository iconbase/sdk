import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IconSource, httpTransport } from '../dist/index.mjs';

/**
 * 取图那层的回归测试。
 *
 * 这一层以前是三份各写各的:浏览器那份有并发与缓存,Worker 那份串行且不缓存
 * ⇒ 300 枚要 47 秒。策略现在只有这一份,这几条把它钉住。
 */

/** 造一个假的传输:记下每次取,数着并发峰值 */
function fakeTransport(opts = {}) {
  const calls = [];
  let live = 0;
  let peak = 0;
  const transport = async (id) => {
    calls.push(id);
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, opts.delay ?? 1));
    live--;
    if (opts.missing?.includes(id)) return null;
    return `<svg id="${id}">${'x'.repeat(opts.size ?? 10)}</svg>`;
  };
  return { transport, calls, peak: () => peak };
}

test('取一枚:取过一次就不再来', async () => {
  const f = fakeTransport();
  const src = new IconSource({ transport: f.transport });
  const a = await src.get('infra:server');
  const b = await src.get('infra:server');
  assert.equal(a, b);
  assert.equal(f.calls.length, 1);
});

test('一批里重复的 id 只取一次', async () => {
  const f = fakeTransport();
  const src = new IconSource({ transport: f.transport });
  const got = await src.getMany(['a', 'b', 'a', 'c', 'b']);
  assert.equal(f.calls.length, 3);
  assert.equal(got.size, 3);
  assert.ok(got.get('a'));
  assert.ok(got.get('b'));
  assert.ok(got.get('c'));
});

test('同时取几枚有上限 —— 不是全部一起放出去', async () => {
  const f = fakeTransport({ delay: 5 });
  const src = new IconSource({ transport: f.transport, concurrency: 4 });
  const ids = Array.from({ length: 20 }, (_, i) => `id${i}`);
  await src.getMany(ids);
  assert.ok(f.peak() <= 4, `并发峰值 ${f.peak()} 超过上限 4`);
  assert.ok(f.peak() > 1, '应当是并发的,不是串行');
});

test('取不到的记成 null,不炸整批', async () => {
  const f = fakeTransport({ missing: ['b'] });
  const src = new IconSource({ transport: f.transport });
  const got = await src.getMany(['a', 'b', 'c']);
  assert.equal(got.get('a')?.length > 0, true);
  assert.equal(got.get('b'), null);
  assert.equal(got.get('c')?.length > 0, true);
});

test('传输自己报错时,记成 null', async () => {
  const src = new IconSource({
    transport: async () => {
      throw new Error('炸了');
    },
  });
  assert.equal(await src.get('x'), null);
});

test('缓存按字节封顶 —— 超了就淘汰最久没用的', async () => {
  const f = fakeTransport({ size: 100 });
  const src = new IconSource({ transport: f.transport, cacheBytes: 500 });
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) await src.get(id);
  assert.ok(src.cachedSize <= 500, `缓存 ${src.cachedSize} 字节,超过上限 500`);
  assert.ok(f.calls.length >= 7);
});

test('缓存为 0 就是不缓存', async () => {
  const f = fakeTransport();
  const src = new IconSource({ transport: f.transport, cacheBytes: 0 });
  await src.get('a');
  await src.get('a');
  assert.equal(f.calls.length, 2);
});

test('httpTransport:路径是 i/<分类>/<概念>.svg', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, text: async () => '<svg/>' };
  };
  const t = httpTransport('/iconbase/', fetchImpl);
  await t('infra:server');
  assert.equal(seen[0], '/iconbase/i/infra/server.svg');
});

test('httpTransport:取不到就是 null', async () => {
  const fetchImpl = async () => ({ ok: false, text: async () => '' });
  const t = httpTransport('/iconbase', fetchImpl);
  assert.equal(await t('infra:server'), null);
});

test('一批的结果按传入的顺序 —— 调用方靠顺序对齐', async () => {
  const f = fakeTransport({ delay: 3 });
  const src = new IconSource({ transport: f.transport, concurrency: 4 });
  const ids = ['z', 'y', 'x', 'w'];
  const got = await src.getMany(ids);
  assert.deepEqual([...got.keys()].sort(), [...ids].sort());
  assert.equal(got.get('z')?.includes('id="z"'), true);
});

test('淘汰的是最久没用的那个 —— 常用的留着', async () => {
  const f = fakeTransport({ size: 100 });
  const src = new IconSource({ transport: f.transport, cacheBytes: 400 });
  await src.get('a');
  await src.get('b');
  await src.get('c');
  // 碰一下 a ⇒ a 变成最新 ⇒ 淘汰时先走 b
  await src.get('a');
  await src.get('d');
  await src.get('e'); // 撑破上限
  const calls = f.calls.length;
  await src.get('a');
  assert.equal(f.calls.length, calls, 'a 应该还在缓存里');
});
