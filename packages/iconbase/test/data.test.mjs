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

test('传输自己报错时,错要原样抛出来 —— 不是「这一枚没有」', async () => {
  // ⚠️ 这条断言以前是反的:以前 `catch { text = null }` 把传输的错吞成 null
  // ⇒ 引擎收到 null,报的是「找不到图标 X —— 去首页查 id:」
  // ⇒ 用户网络抖一下,被告知这枚图标**不存在**,还附了个让他去查的链接。
  //
  // 「没有」与「取的时候炸了」是两回事 ⇒ 传输的错原样往上抛。
  const src = new IconSource({
    transport: async () => {
      throw new Error('炸了');
    },
  });
  await assert.rejects(
    () => src.get('x'),
    (err) => {
      // 是 IconFetchError —— 调用方能认出「这是取失败,不是没有」
      assert.equal(err.name, 'IconFetchError');
      assert.equal(err.id, 'x');
      // 消息是原来那个错的内容 —— 不另起炉灶说别的
      assert.match(err.message, /炸了/);
      return true;
    },
  );
});

test('缓存按字节封顶 —— 超了就淘汰最久没用的', async () => {
  const f = fakeTransport({ size: 100 });
  const src = new IconSource({ transport: f.transport, cacheBytes: 500 });
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) await src.get(id);
  assert.ok(src.cachedSize <= 500, `缓存 ${src.cachedSize} 字节,超过上限 500`);
  assert.ok(f.calls.length >= 7);
});

test('缓存的「字节」是 UTF-8 字节数 —— 不是 UTF-16 的码元数', async () => {
  // 以前用 `text.length` ⇒ 那是 UTF-16 的码元数(中文一个字符算 1,
  // UTF-8 里其实是 3 个字节)⇒ 字段叫 cacheBytes、文档说「按字节封顶」,
  // 装的却是码元数 —— 中文多时差好几倍。
  const text = '中文abc';
  const src = new IconSource({
    transport: async () => text,
    cacheBytes: 1024,
  });
  await src.get('x');
  assert.equal(src.cachedSize, Buffer.byteLength(text, 'utf8'));
  assert.equal(src.cachedSize, 9, '「中文abc」是 6 + 3 = 9 个 UTF-8 字节');
  assert.notEqual(src.cachedSize, text.length, '不该是 UTF-16 的码元数');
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

// ---------------------------------------------------------------- 路径穿越
//
// id 是外面来的 —— 里面带 `..` 的话,拼出来的地址就跳出基址了:
// `new URL()` 会把 `..` 归一化,`a:b/../../etc` 变成 `<基址>/etc.svg`
// (主机不变,但同 origin 内的路径是任意的)。

test('httpTransport:id 里带 `..` 的不取 —— 不能跳出基址', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, text: async () => '<svg/>' };
  };
  const t = httpTransport('https://example.com/iconbase', fetchImpl);
  for (const id of [
    'a:b/../../../../../etc',
    '../etc',
    'a/../b',
    '..',
    'a:b//c',
    'a b',
    'a\tb',
  ]) {
    seen.length = 0;
    const got = await t(id);
    assert.equal(got, null, `${id} 不该被取`);
    assert.equal(seen.length, 0, `${id} 不该发出请求`);
  }
});

test('httpTransport:正常的 id 照旧能取', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, text: async () => '<svg/>' };
  };
  const t = httpTransport('https://example.com/iconbase', fetchImpl);
  await t('infra:server');
  assert.deepEqual(seen, ['https://example.com/iconbase/i/infra/server.svg']);
  // 版本化的 id 见下面那条(版本号不是路径的一段)
});

test('httpTransport:版本化的 id —— 版本号不是路径的一段', async () => {
  // ⚠️ `infra/v0:server` 的正确路径是 `i/infra/server.svg` ——
  // 那个 `v0` 只是版本号,不是目录。以前只把 `:` 换成 `/` ⇒
  // 拼出了 `i/infra/v0/server.svg` —— **多了 v0 这一层**,取不到。
  // 拆法照 `src/id.ts` 的 splitId(release 那份取图标用的是同一套规矩)。
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, text: async () => '<svg/>' };
  };
  const t = httpTransport('https://example.com/iconbase', fetchImpl);
  await t('infra/v0:server');
  assert.deepEqual(seen, ['https://example.com/iconbase/i/infra/server.svg']);
});

test('一批的结果按传入的顺序 —— 调用方靠顺序对齐', async () => {
  const f = fakeTransport({ delay: 3 });
  const src = new IconSource({ transport: f.transport, concurrency: 4 });
  const ids = ['z', 'y', 'x', 'w'];
  const got = await src.getMany(ids);
  // ⚠️ 断言**不许再排序** —— 以前写的是
  //   `deepEqual([...got.keys()].sort(), [...ids].sort())`
  // 两边都排过序 ⇒ 永远相等 ⇒ 那条断言是**空的**,顺序错了也抓不到。
  // ⇒ 直接比次序。
  assert.deepEqual([...got.keys()], ids);
  assert.equal(got.get('z')?.includes('id="z"'), true);
});

test('一批的顺序 = 传入的顺序 —— 缓存命中的也得按原样摆回去', async () => {
  // 先热一枚 —— 以前缓存命中的会**堆到最前面**,顺序就乱了
  const src = new IconSource({ transport: async (id) => `<svg id="${id}"/>` });
  await src.get('c');
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const got = await src.getMany(ids);
  assert.deepEqual([...got.keys()], ids, '顺序要等于传入顺序');
});

test('一批的顺序 = 传入的顺序 —— 重复的 id 只算一次,但位置按第一次', async () => {
  const src = new IconSource({ transport: async (id) => `<svg id="${id}"/>` });
  const got = await src.getMany(['b', 'a', 'b', 'c', 'a']);
  assert.deepEqual([...got.keys()], ['b', 'a', 'c']);
});

test('同一枚同时取 —— 只取一次', async () => {
  // 缓存只挡「已经取过」的,不挡「正在取」的
  const f = fakeTransport({ delay: 5 });
  const src = new IconSource({ transport: f.transport });
  await Promise.all([src.get('a'), src.get('a'), src.get('a')]);
  assert.equal(f.calls.length, 1, '同一枚同时取,传输只该被调一次');
});

test('同一枚同时取 —— 第二次(取完之后)还是命中缓存', async () => {
  const f = fakeTransport({ delay: 2 });
  const src = new IconSource({ transport: f.transport });
  const [a, b] = await Promise.all([src.get('x'), src.get('x')]);
  assert.equal(a, b);
  await src.get('x');
  assert.equal(f.calls.length, 1);
});

// ---------------------------------------------------------------- 取失败 ≠ 没有
//
// 「这一枚没有」与「取的时候炸了」是两回事 ——
// 以前传输的错被吞成 null ⇒ 引擎报「找不到图标 X —— 去首页查 id:」
// ⇒ 用户网络抖一下,被告知这枚图标不存在,还附了个让他去查的链接。

test('传输炸了 —— 原样往上抛,不当成「没有」', async () => {
  const src = new IconSource({
    transport: async () => {
      throw new Error('ECONNRESET');
    },
  });
  await assert.rejects(
    () => src.get('x'),
    (e) => {
      assert.ok(e instanceof Error);
      // 消息是**原来那个错**的 —— 传输层说了什么就是什么
      assert.match(e.message, /ECONNRESET/);
      // 标出是哪一枚
      assert.equal(e.id, 'x');
      return true;
    },
  );
});

test('传输炸了 —— 一批里也炸,不当成「没有」', async () => {
  const src = new IconSource({
    transport: async (id) => {
      if (id === 'b') throw new Error('ECONNRESET');
      return `<svg id="${id}"/>`;
    },
  });
  await assert.rejects(() => src.getMany(['a', 'b', 'c']), /ECONNRESET/);
});

test('传输返回 null —— 那是「没有」,不抛', async () => {
  const src = new IconSource({ transport: async () => null });
  assert.equal(await src.get('x'), null);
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

test('getMany 命中缓存也刷新顺序 —— 否则它其实是 FIFO', async () => {
  // ⚠️ Worker 的取图主路径**全走 getMany** ⇒ 不刷新的话
  // 「按字节封顶、超了淘汰最久没用的」实际是「淘汰最久插入的」。
  let calls = 0;
  const src = new IconSource({
    transport: async (id) => {
      calls++;
      return `<svg id="${id}"/>`;   // 每条约 20 字节
    },
    cacheBytes: 30,                  // 每条约 13 字节 ⇒ 装得下两条
  });
  await src.get('a');
  await src.get('b');
  await src.getMany(['a']);          // 碰一下 a ⇒ a 变成「最新」
  await src.get('c');                // 装满了 ⇒ 淘汰最久没用的那个
  const before = calls;
  await src.get('a');
  assert.equal(calls, before, 'a 被 getMany 碰过 ⇒ 它是最新的 ⇒ 不该被淘汰');
  await src.get('b');
  assert.equal(calls, before + 1, 'b 才是最久没用的 ⇒ 第一个被淘汰');
});
