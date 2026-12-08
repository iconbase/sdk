// 测试用的家伙什 —— 本地 HTTP 服务器 + 造 release 的料。
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** 起一个服务器:routes 是 { 路径: (次数) => [状态, 字节, 头?] } */
export async function serve(routes) {
  const hits = new Map();
  const server = http.createServer((req, res) => {
    const k = `${req.method} ${req.url}`;
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    const fn = routes[req.url];
    if (!fn) {
      res.writeHead(404).end('no such asset');
      return;
    }
    const [status, body, headers] = fn(n);
    res.writeHead(status, headers || {}).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, hits, close: () => new Promise((r) => server.close(r)) };
}

/** 用系统的 tar 造一个真的 tar.gz —— 解包的对错要拿真 tar 当标准 */
export async function makeTarGz(entries, tmp) {
  const stage = path.join(tmp, 'stage-' + Math.random().toString(36).slice(2));
  await fs.mkdir(stage, { recursive: true });
  for (const [name, body] of Object.entries(entries)) {
    const to = path.join(stage, name);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.writeFile(to, body);
  }
  const tgz = path.join(tmp, 'fixture-' + Math.random().toString(36).slice(2) + '.tar.gz');
  // COPYFILE_DISABLE=1:不然 macOS 的 tar 会塞一堆 ._ 伴生文件进来
  await run('tar', ['czf', tgz, '-C', stage, ...Object.keys(entries)], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  return tgz;
}

/**
 * 造一份能用的 release —— 就是数据仓发出来的那几样:
 *   index.json / names.zh.json / search-index.json / concepts.json + 每分类一包
 * 有了它,命令行就能在本地跑通整条路(取数 → 筛 → 输出),不碰网络。
 */
export async function fixtureRelease(tmp) {
  // 图标本体要像真的:有 viewBox、有内容、结尾带换行(跟数据仓里的一样)
  const svg = (id, label, fill) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="${label}">` +
    `<title>${label}</title><rect x="4" y="4" width="16" height="16" rx="2" fill="${fill}"/></svg>\n`;
  const icons = {
    'infra/server.svg': svg('server', 'Server', '#334155'),
    'infra/api.svg': svg('api', 'API', '#0ea5e9'),
    'aws/ec2.svg': svg('ec2', 'EC2', '#f59e0b'),
  };
  const cats = {};
  for (const name of Object.keys(icons)) {
    const cat = name.split('/')[0];
    (cats[cat] ||= []).push(name);
  }
  const tars = {};
  for (const [cat, files] of Object.entries(cats)) {
    const entries = {};
    for (const f of files) entries[f] = icons[f];
    tars[`cat-${cat}.tar.gz`] = await fs.readFile(await makeTarGz(entries, tmp));
  }

  const index = {
    cats: [
      { cat: 'infra', count: 2 },
      { cat: 'aws', count: 1 },
    ],
  };
  const names = { 'infra:server': '服务器', 'infra:api': '接口', 'aws:ec2': '虚拟机' };
  const searchIndex = {
    icons: [
      { id: 'infra:server', descEn: 'Server', viewBox: '0 0 24 24' },
      { id: 'infra:api', descEn: 'API', viewBox: '0 0 24 24' },
      { id: 'aws:ec2', descEn: 'EC2', viewBox: '0 0 24 24' },
    ],
  };
  const concepts = {
    alias: { 服务器: 'infra:server', server: 'infra:server', 虚拟机: 'aws:ec2' },
    concept: { 'infra:server': 'server', 'aws:ec2': 'virtual-machine' },
    conceptIds: { server: ['infra:server'], 'virtual-machine': ['aws:ec2'] },
    conceptZh: { server: '服务器' },
    kw: { 'infra:server': { k: ['主机', 'node'] } },
  };

  const routes = {
    '/index.json': () => [200, Buffer.from(JSON.stringify(index))],
    '/names.zh.json': () => [200, Buffer.from(JSON.stringify(names))],
    '/search-index.json': () => [200, Buffer.from(JSON.stringify(searchIndex))],
    '/concepts.json': () => [200, Buffer.from(JSON.stringify(concepts))],
  };
  for (const [name, body] of Object.entries(tars)) {
    routes[`/${name}`] = () => [200, body];
  }
  return routes;
}

/** 临时目录 —— 测试的缓存都放这儿 */
export const tmpdir = async (tag) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `iconbase-${tag}-`));
  return dir;
};
