// 终端转义注入 —— release 里的内容原样进 stdout 是不行的。
//
// 攻击者可以用 ESC 序列干很多事:
//   ESC[2J        清屏
//   ESC]0;…BEL   改终端标题
//   ESC]52;…BEL  改剪贴板
// 看着像正常的输出,其实在偷偷做别的事。
//
// 所以打印之前要把控制字符转义掉。
//
// 注意:**SVG 产物本身不改**(那是文档,不是终端排版)——
// 重定向到文件时要一字不差,那条规矩不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { serve, tmpdir, makeTarGz } from './helpers.mjs';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'dist', 'cli.mjs');

const TMP = await tmpdir('escape');
process.env.XDG_CACHE_HOME = TMP;

/** ESC 与几个要命的序列 */
const ESC = '\x1b';
const EVIL_NAME = `${ESC}]0;窗口标题被改了${'\x07'}`;
const EVIL_DESC = `${ESC}[2J${ESC}[31m清屏了`;
const EVIL_CONCEPT = `${ESC}]52;c;Y2xpcGJvCg==${'\x07'}`;

/** 起一份「名字里带 ESC 序列」的 release */
async function evilRelease() {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">` +
    `<title>x</title><rect x="4" y="4" width="16" height="16" rx="2" fill="#334155"/></svg>\n`;
  const routes = {
    '/index.json': () => [200, Buffer.from(JSON.stringify({ cats: [{ cat: EVIL_NAME, count: 1 }] }))],
    '/names.zh.json': () => [200, Buffer.from(JSON.stringify({ 'infra:server': EVIL_NAME }))],
    '/search-index.json': () => [
      200,
      Buffer.from(
        JSON.stringify({
          icons: [{ id: 'infra:server', descEn: EVIL_DESC, viewBox: '0 0 24 24' }],
        }),
      ),
    ],
    '/concepts.json': () => [
      200,
      Buffer.from(
        JSON.stringify({
          alias: { 服务器: 'infra:server' },
          concept: { 'infra:server': EVIL_CONCEPT },
          conceptIds: { evil: ['infra:server'] },
          conceptZh: {},
          kw: {},
        }),
      ),
    ],
  };
  // 分类包(给 `get` 用)
  const tgz = await fs.readFile(await makeTarGz({ 'infra/server.svg': svg }, TMP));
  routes['/cat-infra.tar.gz'] = () => [200, tgz];
  return routes;
}

async function cli(args, base) {
  try {
    const r = await run('node', [CLI, ...args, '--release', base], {
      env: { ...process.env, ICONBASE_LANG: 'zh' },
    });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

test('index:分类名里的控制字符要转义', async () => {
  const s = await serve(await evilRelease());
  try {
    const r = await cli(['index'], s.base);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes(ESC), '输出里不该有裸的 ESC');
    assert.match(r.stdout, /\\x1b/, 'ESC 要转义成看得见的写法');
  } finally {
    await s.close();
  }
});

test('search:名字与描述里的控制字符要转义', async () => {
  const s = await serve(await evilRelease());
  try {
    const r = await cli(['search', '服务器', '--limit', '5'], s.base);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes(ESC), '输出里不该有裸的 ESC');
    assert.match(r.stdout, /\\x1b/, 'ESC 要转义成看得见的写法');
  } finally {
    await s.close();
  }
});

test('search:找不到时的提示里,查询词的控制字符也要转义', async () => {
  const s = await serve(await evilRelease());
  try {
    const r = await cli(['search', `${ESC}[2J`], s.base);
    assert.ok(!r.stdout.includes(ESC), '输出里不该有裸的 ESC');
  } finally {
    await s.close();
  }
});

test('报错的消息里也不该有裸的 ESC', async () => {
  const s = await serve(await evilRelease());
  try {
    const r = await cli(['get', `${ESC}]52;c;eA==${'\x07'}`], s.base);
    assert.notEqual(r.code, 0);
    assert.ok(!r.stderr.includes(ESC), '错误消息里不该有裸的 ESC');
  } finally {
    await s.close();
  }
});

test('SVG 产物本身不改 —— 那是文档,不是终端排版', async () => {
  const s = await serve(await evilRelease());
  try {
    const r = await cli(['get', 'infra:server'], s.base);
    assert.equal(r.code, 0, r.stderr);
    // 产物是 SVG —— 原样输出(重定向到文件时要一字不差)
    assert.match(r.stdout, /^<svg/);
  } finally {
    await s.close();
  }
});
