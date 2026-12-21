// 「这个 id 要取哪几枚底图」—— 站点算取图预算要用它。
//
// 为什么要有这个能力:站点的 /api/icons.json 以前靠「id 里有没有 `?`」来猜
// 要取几枚底图 ⇒ **表达式式 id 一个都猜不着**(`a--b` / `tri:(a)(b)(c)` /
// `x^2` 都算成 0 枚)⇒ 300 个这样的 id 能发 1500 次子请求 ⇒ 整个请求 1101。
//
// ⇒ 这份能力住在**引擎这边**(表达式只有一份语法)⇒ 站点不再另写一套解析。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { baseIconsOf, drawnIconsOf, STACK_ICONS_MAX } = await import('../src/engine/index.ts');

test('库里的 id:它自己就是一枚底图', () => {
  assert.deepEqual(baseIconsOf('infra:server'), ['infra:server']);
});

test('旧的合成 id(带 ?):底图是 base', () => {
  assert.deepEqual(baseIconsOf('infra:server?rl=x2'), ['infra:server']);
  assert.deepEqual(baseIconsOf('frame:board?text=x'), ['frame:board']);
});

test('表达式式 id:两枚并排 ⇒ 两枚底图', () => {
  assert.deepEqual(baseIconsOf('infra:server--aws:ec2'), ['infra:server', 'aws:ec2']);
});

test('表达式式 id:三角摆法 ⇒ 三枚底图', () => {
  assert.deepEqual(
    baseIconsOf('tri:(infra:server)(aws:ec2)(ai:llm)'),
    ['infra:server', 'aws:ec2', 'ai:llm'],
  );
});

test('表达式式 id:四格摆法 ⇒ 四枚底图', () => {
  assert.deepEqual(
    baseIconsOf('square:(infra:server)(aws:ec2)(ai:llm)(db:redis)'),
    ['infra:server', 'aws:ec2', 'ai:llm', 'db:redis'],
  );
});

test('表达式式 id:五枚并排 ⇒ 五枚底图', () => {
  assert.deepEqual(
    baseIconsOf('infra:server--aws:ec2--ai:llm--db:redis--si:php'),
    ['infra:server', 'aws:ec2', 'ai:llm', 'db:redis', 'si:php'],
  );
});

test('表达式式 id:角标 ⇒ 底图一枚', () => {
  assert.deepEqual(baseIconsOf('infra:server^2'), ['infra:server']);
  assert.deepEqual(baseIconsOf('infra:server^^2'), ['infra:server']);
});

test('表达式式 id:角标挂图标 ⇒ 底图两枚', () => {
  assert.deepEqual(baseIconsOf('infra:server^@common:star'), ['infra:server', 'common:star']);
});

test('表达式式 id:框内 ⇒ 底图两枚', () => {
  assert.deepEqual(baseIconsOf('frame:board[infra:server]'), ['frame:board', 'infra:server']);
});

test('表达式式 id:上下并排 ⇒ 底图两枚', () => {
  assert.deepEqual(baseIconsOf('infra:server||aws:ec2'), ['infra:server', 'aws:ec2']);
});

test('风格后缀不算 —— 取的是裸 id 那一枚', () => {
  assert.deepEqual(baseIconsOf('cat:concept#(macaron)'), ['cat:concept']);
});

test('上传的 data URI 不取图', () => {
  assert.deepEqual(baseIconsOf('data:image/png;base64,iVBORw0KGgo='), []);
});

test('重复的底图只算一次', () => {
  assert.deepEqual(baseIconsOf('infra:server--infra:server'), ['infra:server']);
});

test('嵌套的表达式要递归展开', () => {
  // (infra:server--aws:ec2) 摆在中间 —— 叶子还是那两枚
  assert.deepEqual(
    baseIconsOf('tri:(infra:server--aws:ec2)(ai:llm)(db:redis)'),
    ['infra:server', 'aws:ec2', 'ai:llm', 'db:redis'],
  );
});

test('叠加型的合成 id:底图在 icons 参数里', () => {
  assert.deepEqual(
    baseIconsOf('?kind=stack&icons=infra:server,aws:ec2&layout=h'),
    ['infra:server', 'aws:ec2'],
  );
});

test('看不懂的 id 不报错 —— 返回空数组(算预算时宁可少算,也不能整个请求炸掉)', () => {
  assert.deepEqual(baseIconsOf(''), []);
  assert.deepEqual(baseIconsOf('   '), []);
  assert.deepEqual(baseIconsOf('???'), []);
});

test('算出来的底图数 = 引擎真正会取的那几枚', async () => {
  // 端到端:用真的引擎走一遍,数它到底取了几**枚不同的**图标
  //
  // ⚠️ 引擎对每一枚会取**两次**(`compileExpr` 问一次「这是不是图标」,
  // `renderDraw` 再取一次)⇒ 调用次数是 6,但**不同的底图**是 3 枚。
  // 站点那边取图走 IconSource(带缓存与 in-flight 去重)⇒
  // **子请求**的次数按不同的底图算 ⇒ 3 次。
  const { renderExpr, parseIconSvg } = await import('../src/engine/index.ts');
  const expr = 'tri:(infra:server)(aws:ec2)(ai:llm)';
  const seen = new Set();
  const getIcon = async (id) => {
    seen.add(id);
    return parseIconSvg('<svg viewBox="0 0 24 24"><rect x="1" y="1" width="20" height="20"/></svg>');
  };
  await renderExpr(expr, getIcon);
  assert.equal(seen.size, 3, '引擎取了 3 枚不同的底图');
  assert.equal(baseIconsOf(expr).length, 3, '算出来的也是 3 枚');
  assert.deepEqual(baseIconsOf(expr).sort(), [...seen].sort(), '而且是同样那几枚');
});

// ⚠️ 这一条是**真出过事**的:合成过的 id(`infra:cluster_5`)整词长得像 id
// (`_` 在 id 的字符集里)又长得像表达式(`_` 是角标记号)
// ⇒ 走到「一段合成表达式」那一支 ⇒ leafIconRefs 把它整个还回来
// ⇒ 自己调自己 ⇒ 无限递归 ⇒ RangeError ⇒ 整个请求 500。
//
// 那几个 id 正是合成 Gallery 配方里用的 ⇒ 发版即炸。
test('baseIconsOf:合成过的 id(infra:cluster_5 这种)不会无限递归', () => {
  const t0 = Date.now();
  const bases = baseIconsOf('infra:cluster_5');
  assert.ok(Date.now() - t0 < 1000, '不该跑这么久');
  assert.deepEqual(bases, ['infra:cluster_5'], '它本身就该是那一枚底图');
});

test('baseIconsOf:带 ? 的合成 id 不会无限递归', () => {
  const bases = baseIconsOf('infra:disk-array?rl=x2');
  assert.deepEqual(bases, ['infra:disk-array']);
});

// ---------------------------------------------------------------- ⑦ 取图预算的口径
//
// `baseIconsOf` 答的是「**语法上**提到了哪几枚」,`drawnIconsOf` 答的是
// 「**引擎真的会取**哪几枚」—— 叠加型(stack)两者不一样:
// 引擎的 stack() 只画前 5 枚 ⇒ 第 6 枚往后**根本不会去取**。
// ⇒ 站点算取图预算要用后者,否则**预算被虚报**。
test('drawnIconsOf:叠加型只算引擎真会取的那几枚', () => {
  const many = ['infra:server', 'infra:cpu', 'infra:disk-array', 'infra:container', 'infra:api',
    'infra:browser', 'infra:cluster', 'infra:database', 'infra:desktop', 'infra:envelope'].join(',');
  const id = `infra:server?kind=stack&icons=${many}`;
  assert.equal(baseIconsOf(id).length, 10, '语法上提到了 10 枚');
  const drawn = drawnIconsOf(id);
  // 引擎画的是:栈里的前 5 枚(底座正好是第一枚 ⇒ 5 次取图)
  assert.equal(drawn.length, 5, '引擎只会取前 5 枚');
  assert.ok(drawn.includes('infra:server'), '第一枚要算');
  assert.ok(drawn.includes('infra:api'), '第五枚要算');
  assert.ok(!drawn.includes('infra:browser'), '第 6 枚不会取');
});

test('drawnIconsOf:不是叠加型时与 baseIconsOf 一样', () => {
  for (const id of ['infra:server', 'infra:server--aws:ec2', 'tri:(infra:server)(people:adult)(common:atom)',
    'infra:server?rl=x2', 'frame:whiteboard{hi}']) {
    assert.deepEqual(drawnIconsOf(id), baseIconsOf(id), id);
  }
});

test('drawnIconsOf:栈型里角标那枚也要算(引擎会取它)', () => {
  // 角标要落在**前 5 项里** —— 引擎只画前 5 项,后面的压根不取
  const id = 'infra:server?kind=stack&icons=infra:server,infra:cpu,infra:disk-array,infra:container,rl=@people:adult';
  const drawn = drawnIconsOf(id);
  assert.ok(drawn.includes('people:adult'), '角标那枚引擎会取');
  assert.ok(!drawn.includes('rl=@people:adult'), '不该挂着整串参数');
  assert.ok(!drawn.includes('infra:api'), '第 6 项不会取');
});

test('baseIconsOf:栈里的角标项要拆出真正的底图', () => {
  // 以前整串 `rl=@people:adult` 被当成了一个 id ⇒ 预算里挂着一个取不到的 id,
  // 真正的底图反而漏了
  const id = 'infra:server?kind=stack&icons=infra:server,rl=@people:adult';
  const bases = baseIconsOf(id);
  assert.ok(bases.includes('people:adult'), '角标的底图要算进去');
  assert.ok(!bases.includes('rl=@people:adult'), '不该挂着整串参数');
});

test('STACK_ICONS_MAX 与引擎画的一致', () => {
  assert.equal(STACK_ICONS_MAX, 5);
});
