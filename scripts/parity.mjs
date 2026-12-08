// 对拍 —— 同一批请求,JS 与 Rust 两份命令行,输出要逐字节相同。
//
// 为什么要有这个:搜索引擎的规则是照着抄的 —— 抄的时候漏一条,两边就
// 「网页找得到、命令行找不到」。手写的例子只能测到想得到的地方;
// 这里拿一批乱七八糟的词去撞两边,不一样的立刻就出来。
//
// 用法:
//   node scripts/parity.mjs                 # 用默认那批词
//   node scripts/parity.mjs 服务器 api      # 再加几个词
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const JS = join(ROOT, 'packages/iconbase/dist/cli.mjs');
// cargo 的产物在工作区的 target/ 下(不是 crate 里)
const RS = [
  join(ROOT, 'target/release/iconbase'),
  join(ROOT, 'crates/iconbase/target/release/iconbase'),
].find((p) => existsSync(p));

if (!existsSync(JS)) {
  console.error('先编 JS:npm run build --workspace iconbase');
  process.exit(2);
}
if (!RS) {
  console.error('先编 Rust:cargo build --release');
  process.exit(2);
}

// 词:中英文、id、分类、怪输入、边界
const WORDS = [
  '虚拟机', '服务器', '数据库', '人工智能', '容器', '存储', '网络', '缓存',
  '消息队列', '监控', '负载均衡', '安全', '认证', 'kubernetes', 'docker', 'git',
  'api', 'server', 'database', 'storage', 'network', 'monitor', 'auth',
  'infra', 'db', 'ai', 'k8s', 'sec',
  'infra:server', 'aws:ec2', 'si:php',
  'AWS', 'Server', 'SERVER',
  'server ', ' server', '对象 存储', '对象存储', 'object storage', 'object_storage',
  'a', 'ab', 'abc', 'x1', '00', '-', '--', '  ', '🤖', 'a b c', '机器学习模型',
  'zzzzzzz', '图标', 'logo', 'brand', 'firewall', 'VPN', 'SQL', 'NoSuchThing',
];

const extra = process.argv.slice(2);
const words = extra.length ? extra : WORDS;

/** 跑一条命令,连退出码一起收回来 */
async function capture(cmd, args) {
  try {
    const r = await run(cmd, args);
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

const js = async (args) => capture('node', [JS, ...args]);
const rs = async (args) => capture(RS, args);

let bad = 0;
let checked = 0;

function compare(label, a, b) {
  checked++;
  // 两边都失败就算一致(错法不同不要紧 —— 用户只看到「报错了」)
  if (a.code !== 0 && b.code !== 0) return;
  if (a.code !== b.code) {
    bad++;
    console.error(`\n✖ ${label}:退出码不同 JS=${a.code} RS=${b.code}`);
    console.error(`  JS: ${a.stderr.trim().split('\n')[0]}`);
    console.error(`  RS: ${b.stderr.trim().split('\n')[0]}`);
    return;
  }
  if (a.stdout === b.stdout) return;
  bad++;
  const la = a.stdout.split('\n');
  const lb = b.stdout.split('\n');
  console.error(`\n✖ ${label}`);
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] === lb[i]) continue;
    console.error(`  第 ${i + 1} 行不同`);
    console.error(`  JS: ${JSON.stringify(la[i])}`);
    console.error(`  RS: ${JSON.stringify(lb[i])}`);
    break;
  }
}

for (const w of words) {
  const args = ['search', w, '--limit', '8'];
  compare(`search ${JSON.stringify(w)}`, await js(args), await rs(args));
}

compare('index', await js(['index']), await rs(['index']));
compare('api', await js(['api']), await rs(['api']));
for (const id of ['infra:server', 'aws:ec2', 'ai:llm', 'si:php']) {
  compare(`get ${id}`, await js(['get', id]), await rs(['get', id]));
}
compare(
  'icons',
  await js(['icons', '--ids', 'infra:server,ai:llm']),
  await rs(['icons', '--ids', 'infra:server,ai:llm']),
);

console.log(`\n对拍:${checked} 项,${bad} 项不同`);
process.exit(bad ? 1 : 0);
