// 命令行 —— 拿一份本地的 release 跑通整条路(取数 → 筛 → 输出),不碰网络。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { fixtureRelease, serve, tmpdir } from './helpers.mjs';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'dist', 'cli.mjs');

const TMP = await tmpdir('cli');
process.env.XDG_CACHE_HOME = TMP;

/** 起一份 release,给命令行走 --release */
async function withRelease(fn) {
  const routes = await fixtureRelease(TMP);
  const s = await serve(routes);
  try {
    return await fn(s.base);
  } finally {
    await s.close();
  }
}

/** 跑命令行,连退出码一起收回来
 *
 *  语言钉成中文:这些断言看的是中文文案;命令行默认语言跟系统 locale 走,
 *  CI 上是英文 —— 不钉住,同一份代码在两处跑出两样结果。
 */
async function cli(args) {
  try {
    const r = await run('node', [CLI, ...args], { env: { ...process.env, ICONBASE_LANG: 'zh' } });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

test('没有命令就打印用法,退出码 1', async () => {
  const r = await cli([]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /iconbase search/);
});

test('--help 打印用法,退出码 0', async () => {
  const r = await cli(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /iconbase compose/);
});

test('api 打印两个基址', async () => {
  const r = await cli(['api']);
  const [release, site] = r.stdout.trim().split('\n');
  assert.match(release, /releases\/latest\/download$/);
  assert.match(site, /^https:\/\//);
});

test('不认识的命令:退出码 2,用法在 stderr', async () => {
  const r = await cli(['nope']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /不认识的命令/);
});

test('search:本地 release 上搜得到,同概念的兄弟也在', async () => {
  await withRelease(async (base) => {
    const r = await cli(['search', '服务器', '--limit', '5', '--release', base]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /infra:server/);
    assert.match(r.stdout, /服务器/);
    assert.match(r.stdout, /条$/m);
  });
});

test('search:搜不到就说搜不到', async () => {
  await withRelease(async (base) => {
    const r = await cli(['search', '根本没有这个东西', '--release', base]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /没有匹配/);
  });
});

test('search:少了词就报错', async () => {
  const r = await cli(['search']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /参数/);
});

test('search:多出来的参数要报错', async () => {
  const r = await cli(['search', 'a', 'b']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /多出来的参数/);
});

test('index:分类与枚数', async () => {
  await withRelease(async (base) => {
    const r = await cli(['index', '--release', base]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^infra\s+2$/m);
    assert.match(r.stdout, /^aws\s+1$/m);
  });
});

test('get:原样输出 SVG —— 不多一个换行', async () => {
  await withRelease(async (base) => {
    const r = await cli(['get', 'infra:server', '--release', base]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^<svg [^>]*viewBox="0 0 24 24"/);
    assert.ok(r.stdout.endsWith('</svg>\n'), '结尾要跟 release 里的原件一字不差');
  });
});

test('get:写文件', async () => {
  await withRelease(async (base) => {
    const out = path.join(TMP, 'out-' + Date.now() + '.svg');
    const r = await cli(['get', 'infra:server', '--out', out, '--release', base]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /写到/);
    assert.match(await fs.readFile(out, 'utf8'), /^<svg [^>]*viewBox="0 0 24 24"/);
  });
});

test('get:没有这枚图标就报错', async () => {
  await withRelease(async (base) => {
    const r = await cli(['get', 'infra:nope', '--release', base]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /release 里没有这枚图标/);
  });
});

test('get:服务器整个不在 —— 报的是「取不到」,不是「没有这一枚」', async () => {
  // ⚠️ 「这一枚没有」与「取的时候炸了」是两回事 ——
  // 用户网络抖一下,不该被告知这枚图标不存在。
  const routes = await fixtureRelease(TMP);
  const s = await serve(routes);
  const base = s.base;
  await s.close();
  const r = await cli(['get', 'infra:server', '--release', base]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /取不到/);
  assert.doesNotMatch(r.stderr, /release 里没有这枚图标/);
});

test('icons:data URI,按 id 排好', async () => {
  await withRelease(async (base) => {
    const r = await cli(['icons', '--ids', 'infra:server,aws:ec2', '--release', base]);
    assert.equal(r.code, 0);
    const map = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(map), ['aws:ec2', 'infra:server']); // 排过序
    assert.match(map['infra:server'], /^data:image\/svg\+xml;base64,/);
  });
});

test('icons:不给 --ids 就报错', async () => {
  const r = await cli(['icons']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--ids/);
});

test('compose:本地算,不出网', async () => {
  await withRelease(async (base) => {
    const r = await cli(['compose', 'badge', '--icon', 'infra:server', '--rl', 'x2', '--release', base]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^<svg/);
  });
});
