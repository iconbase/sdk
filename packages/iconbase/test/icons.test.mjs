// 取图标那一层(Iconbase)的两条回归 ——
//
//   ① `icons()` 在「第一次取失败、第二次取成功」时崩(Buffer.from(null))
//   ② 「网络断了」被说成「这枚图标没有」
//
// 这两条都是取图那层(IconSource)那次改动带进来的回归。
//
// ⚠️ 打桩打在**传输层**上(不是 `source.get`)——
// 那样才是真的走那条路:传输抛错 ⇒ 取图那层处理 ⇒ 引擎处理。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixtureRelease, serve, tmpdir } from './helpers.mjs';

const TMP = await tmpdir('icons');
process.env.XDG_CACHE_HOME = TMP;

// 源码里的相对导入用的是 .js 后缀(打包器的规矩),node 直接跑源码认不出来 ——
// 所以这里用编好的那份
const { Iconbase } = await import('../dist/index.mjs');

/** 起一份 release,给 Iconbase 指过去 */
async function withRelease(fn) {
  const routes = await fixtureRelease(TMP);
  const s = await serve(routes);
  try {
    return await fn(new Iconbase({ release: s.base }), s);
  } finally {
    await s.close();
  }
}

/**
 * 让传输层失败 —— 模拟「网络断了」。
 *
 * 打桩打在 `release.icon` 上(传输层从它那儿取),不是打在 `source.get` 上 ——
 * 后者会绕开取图那层的处理,测不到真正要测的那一段。
 */
function breakTransport(ib, err = new Error('ECONNRESET')) {
  ib.source.clear();
  const real = ib.release.icon.bind(ib.release);
  ib.release.icon = async () => {
    throw err;
  };
  return () => {
    ib.release.icon = real;
  };
}

// ---------------------------------------------------------------- ①
//
// 以前是:
//   const svg = got.get(id);
//   if (!svg) await this.release.icon(id);        // 取不到 = 报错
//   out[id] = `data:...,${Buffer.from(svg, 'utf8')...}`;
// `await this.release.icon(id)` 的**返回值被丢了** —— svg 还是 null ⇒
// `Buffer.from(null)` ⇒ TypeError。
// 用户看到的是 TypeError,而不是「这枚图标取不到」。
//
// 触发条件:第一次取失败(网络抖)、**重试成功** ——
// 也就是 `source.getMany` 记成 null,但 `release.icon` 这回取到了。

test('① icons():第一次取失败、重试成功 —— 不该崩', async () => {
  await withRelease(async (ib) => {
    ib.source.clear();
    const src = ib.source;
    // 第一轮:取图那层记成 null(老代码就是这样的:传输的错被吞成 null)
    let first = true;
    const realGetMany = src.getMany.bind(src);
    src.getMany = async (ids) => {
      const out = await realGetMany(ids);
      if (first) {
        first = false;
        for (const k of out.keys()) out.set(k, null);
      }
      return out;
    };
    // 第二轮:`release.icon` 取得到 ⇒ 老代码会走 `if (!svg) await this.release.icon(id)`
    const out = await ib.icons(['infra:server']);
    assert.ok(out['infra:server'], '应当取到');
    assert.match(out['infra:server'], /^data:image\/svg\+xml;base64,/);
  });
});

test('① icons():取不到的那枚 —— 报的是「取不到」,不是 TypeError', async () => {
  await withRelease(async (ib) => {
    ib.source.clear();
    await assert.rejects(
      () => ib.icons(['infra:nosuchicon']),
      (e) => {
        assert.ok(e instanceof Error);
        // 关键:不是 TypeError(那是没处理 null 的症状)
        assert.ok(!(e instanceof TypeError), `不该是 TypeError:${e}`);
        assert.match(e.message, /release 里没有这枚图标/);
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------- ②
//
// 「这一枚没有」与「取的时候炸了」是两回事 ——
// 以前传输的错被吞成 null ⇒ 引擎报「找不到图标 X —— 去首页查 id:」
// ⇒ 用户网络抖一下,被告知这枚图标不存在,还附了个让他去查的链接。

test('② draw():网络断了 —— 报的是「取不到」,不是「找不到图标」', async () => {
  await withRelease(async (ib) => {
    breakTransport(ib);
    await assert.rejects(
      () => ib.draw('infra:server'),
      (e) => {
        assert.ok(!(e instanceof TypeError), `不该是 TypeError:${e}`);
        assert.match(e.message, /ECONNRESET/);
        // ⚠️ 关键:不能出现「去首页查 id」—— 那是把用户引到错误的方向
        assert.doesNotMatch(e.message, /去首页查 id/);
        assert.doesNotMatch(e.message, /找不到图标/);
        return true;
      },
    );
  });
});

test('② compose():网络断了 —— 报的是「取不到」,不是「找不到图标」', async () => {
  await withRelease(async (ib) => {
    breakTransport(ib);
    await assert.rejects(
      () => ib.compose('badge', { icon: 'infra:server', rl: '2' }),
      (e) => {
        assert.doesNotMatch(e.message, /去首页查 id/);
        assert.doesNotMatch(e.message, /找不到图标/);
        assert.match(e.message, /ECONNRESET/);
        return true;
      },
    );
  });
});

test('② draw():真的没有那一枚 —— 还是报「找不到图标 … 去首页查 id」', async () => {
  await withRelease(async (ib) => {
    ib.source.clear();
    // 这一枚不在库里 ⇒ 引擎报「找不到图标 …」
    // (compose 那条路:参数里的 icon= 直接进引擎 ⇒ 报「找不到图标」)
    await assert.rejects(
      () => ib.compose('badge', { icon: 'infra:nosuchicon', rl: '2' }),
      /找不到图标 .*去首页查 id/,
    );
  });
});

test('② get():网络断了 —— 报的是「取不到」,不是「找不到图标」', async () => {
  await withRelease(async (ib) => {
    breakTransport(ib);
    await assert.rejects(
      () => ib.get('infra:server'),
      (e) => {
        assert.doesNotMatch(e.message, /去首页查 id/);
        assert.doesNotMatch(e.message, /找不到图标/);
        assert.match(e.message, /ECONNRESET/);
        return true;
      },
    );
  });
});

test('② icons():网络断了 —— 报的是「取不到」,不是「没有这一枚」', async () => {
  await withRelease(async (ib) => {
    breakTransport(ib);
    await assert.rejects(
      () => ib.icons(['infra:server']),
      (e) => {
        assert.doesNotMatch(e.message, /release 里没有这枚图标/);
        assert.match(e.message, /ECONNRESET/);
        return true;
      },
    );
  });
});
