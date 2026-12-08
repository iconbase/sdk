// 命令行 —— 只测不联网的部分(用法、基址)。
// 真跑一次搜索要下 release,那是 e2e,不放单元测试里。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'dist', 'cli.mjs');

test('没有命令就打印用法,退出码 1', async () => {
  const err = await run('node', [CLI]).then(
    () => null,
    (e) => e,
  );
  assert.ok(err, '没有命令应该退出非零');
  assert.equal(err.code, 1);
  assert.match(err.stdout, /iconbase search/);
});

test('--help 打印用法,退出码 0', async () => {
  const r = await run('node', [CLI, '--help']);
  assert.match(r.stdout, /iconbase compose/);
});

test('api 打印两个基址', async () => {
  const r = await run('node', [CLI, 'api']);
  const [release, site] = r.stdout.trim().split('\n');
  assert.match(release, /releases\/latest\/download$/);
  assert.match(site, /^https:\/\//);
});
