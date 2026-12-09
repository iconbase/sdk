// 合成表达式 —— 端到端:本地 release → 表达式 → SVG。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixtureRelease, serve, tmpdir } from './helpers.mjs';

const TMP = await tmpdir('draw');
process.env.XDG_CACHE_HOME = TMP;

// 源码里的相对导入用的是 .js 后缀(打包器的规矩),node 直接跑源码认不出来 ——
// 所以这里用编好的那份
const { Iconbase } = await import('../dist/index.mjs');

/** 起一份 release,给 Iconbase 指过去 */
async function withRelease(fn) {
  const routes = await fixtureRelease(TMP);
  const s = await serve(routes);
  try {
    return await fn(new Iconbase({ release: s.base }));
  } finally {
    await s.close();
  }
}

test('角标:右上挂一枚', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.draw('infra:server^2');
    assert.match(svg, /^<svg/);
    assert.match(svg, /ib-badge/, '要有角标');
    assert.match(svg, />2</, '角标上是「2」');
  });
});

test('四角各一个记号', async () => {
  await withRelease(async (ib) => {
    for (const [expr, cls] of [
      ['infra:server^2', '右上'],
      ['infra:server^^2', '左上'],
      ['infra:server_2', '右下'],
      ['infra:server__2', '左下'],
    ]) {
      const svg = await ib.draw(expr);
      assert.match(svg, /ib-badge/, expr);
      assert.match(svg, />2</, expr);
    }
  });
});

test('文字进框里', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.draw('infra:server{API}');
    assert.match(svg, /API/, '文字要在');
  });
});

test('左右与上下', async () => {
  await withRelease(async (ib) => {
    const h = await ib.draw('infra:server--aws:ec2');
    const v = await ib.draw('infra:server||aws:ec2');
    assert.notEqual(h, v, '横排与竖排不该一样');
    assert.match(h, /^<svg/);
    assert.match(v, /^<svg/);
  });
});

test('文字接在右边', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.draw('infra:server--{生产}');
    assert.match(svg, /生产/);
  });
});

test('嵌套:合成结果再加角标', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.draw('(infra:server[aws:ec2])^NEW');
    assert.match(svg, /ib-badge/);
    assert.match(svg, />NEW</);
  });
});

test('get 认得表达式 —— 直接合出来', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.get('infra:server^2');
    assert.match(svg, /ib-badge/);
  });
});

test('老写法照样能用', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.compose('badge', { icon: 'infra:server', rl: '2' });
    assert.match(svg, /ib-badge/);
  });
});

test('分组也能挂角标', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.draw('(infra:server[aws:ec2])^NEW');
    assert.match(svg, /ib-badge/);
    assert.match(svg, />NEW</);
  });
});

test('角标里可以放一枚图标', async () => {
  await withRelease(async (ib) => {
    const svg = await ib.draw('infra:server^aws:ec2');
    assert.match(svg, /ib-badge/);
  });
});

test('风格后缀:那一枚换那个风格', async () => {
  await withRelease(async (ib) => {
    const plain = await ib.draw('infra:server');
    const macaron = await ib.draw('infra:server#(macaron)');
    assert.notEqual(plain, macaron, '换风格要看得出来');
    assert.match(macaron, /^<svg/);
  });
});

test('不认的风格要报错', async () => {
  await withRelease(async (ib) => {
    await assert.rejects(() => ib.draw('infra:server#(nosuchstyle)'), /不认的风格/);
  });
});

test('表达式写错了就说哪儿', async () => {
  await withRelease(async (ib) => {
    await assert.rejects(() => ib.draw('infra:server^1^2'), /一角一枚/);
    await assert.rejects(() => ib.draw('infra:server?rl=2'), /不认的字符/);
    await assert.rejects(() => ib.draw('hello'), /至少要有一枚图标/);
  });
});
