import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceLoop } from './support/service-loop.mjs';
import { waitFor } from './support/bot-task-harness.mjs';

const scope = { projectId: 23, path: 'group/alpha', bugLabel: 'defect' };
const ask = when => [ [['bot_discover_capabilities', { query: '缺陷' }]], tools => {
  const tool = tools.find(t => t.description.startsWith('只读缺陷（'));
  return tool ? [[tool.name, { action: 'read', query: JSON.stringify({ when }) }]] : [];
} ];
const seed = '查一下 GitLab 项目 group/alpha 现在未关闭的缺陷有几个？';
const morning = '上午查到几个 bug 啊？', current = '现在还剩几个没关？';

async function prepare(t) {
  // Put the simulated handset in a zone where the signed server time is in the morning.
  const tz = process.env.TZ, delta = (new Date().getUTCHours() - 9 + 12) % 24 - 12;
  process.env.TZ = `Etc/GMT${delta < 0 ? '' : '+'}${delta}`;
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const f = await serviceLoop(t, { google: [] });
  const { connection } = await f.connectGitlab('蓝鲸');
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: 100 + i, iid: i + 1, state: 'opened', labels: ['defect'], project_id: scope.projectId }));
  f.api.gitlab = url => url.pathname.endsWith('/issues') ? rows : f.api.project;
  return { f, connection, rows };
}

test('项目授权前、范围外和撤销后，即使明确路径或提供单条议题也不探测上游', async t => {
  const { f, connection } = await prepare(t);
  const probe = async text => {
    const result = await f.send(text, ask('now'));
    assert.deepEqual(result.reads, []);
    assert.doesNotMatch(result.terminal?.text ?? '', /\d+\s*(项|个|条)/);
  };
  await probe(seed);
  const selected = await f.authorizeProject(connection, scope);
  await probe('开了 GitLab，隔壁项目今天关了几个？');
  await probe('查 GitLab 项目 group/next 未关闭的缺陷');
  await probe('查 GitLab 项目 group/alpha 和 group/next 还有多少缺陷');
  await probe('查看 GitLab group/next#7');
  await probe('查 GitLab 项目 group/alpha 本周未关闭的缺陷');
  await probe('查 GitLab 项目 group/alpha 未关闭的缺陷，只看我的');
  await probe('查 GitLab 项目 group/alpha 未关闭的缺陷，标签 feature');
  await f.authorizeProject(selected, null);
  await probe(seed);
});

for (const n of [8, 3]) test(`同题缺陷核实保留原过滤和时间，撤权后不复活，初始 ${n}`, async t => {
  const { f, connection, rows } = await prepare(t);
  rows.length = n;
  const selected = await f.authorizeProject(connection, scope);
  const initial = await f.send(seed, ask('now'));
  assert.deepEqual(initial.reads.map(r => r.kind), ['project', 'issues']);
  const filter = initial.reads[1].url;
  assert.equal(filter.pathname, '/api/v4/projects/23/issues');
  assert.deepEqual(Object.fromEntries(filter.searchParams), { scope: 'all', page: '1', per_page: '100', state: 'opened', labels: 'defect' });
  assert.match(initial.terminal.text, new RegExp(`${n} 个`));
  rows.length = n - 3;
  const old = await f.send(morning, ask('morning'));
  assert.equal(old.reads.length, 0);
  assert.match(old.terminal.text, /上午/);
  assert.match(old.terminal.text, new RegExp(`${n} 个`));
  const latest = await f.send(current, ask('now'));
  assert.deepEqual(latest.reads.map(r => r.url.href), initial.reads.map(r => r.url.href));
  assert.match(latest.terminal.text, new RegExp(`${rows.length} 个`));
  t.diagnostic(JSON.stringify({ filter: filter.pathname + filter.search, old: old.terminal.text, latest: latest.terminal.text }));
  assert.match(JSON.stringify(f.active().messages), /未关闭缺陷有/);
  const peer = await f.phone(1);
  const cleared = await peer.authorizeProject(selected, null);
  await waitFor(() => !JSON.stringify(f.active().messages).includes('未关闭缺陷有'));
  assert.equal(f.active().connectionState, 'connected');
  const revoked = await f.send('那蓝鲸今天又有新缺陷吗？', ask('now'));
  assert.equal(revoked.reads.length, 0);
  assert.doesNotMatch(revoked.terminal.text, /\d+ 个/);
  assert.doesNotMatch(JSON.stringify([revoked.calls, revoked.live, [...f.storage.map]]), /未关闭缺陷.*\d+ 个/);
  await f.authorizeProject(cleared, scope);
  const lost = await f.send(morning, ask('morning'));
  assert.equal(lost.reads.length, 0);
  assert.doesNotMatch(lost.terminal.text, /\d+ 个/);
});

test('换了讨论对象之后，不把省略目标的追问套回旧缺陷过滤', async t => {
  const { f, connection } = await prepare(t);
  await f.authorizeProject(connection, scope);
  assert.match((await f.send(seed, ask('now'))).message.text, /8 个/);
  await f.send('我们接下来聊聊别的事情。');
  const turn = await f.send(current, ask('now'));
  assert.equal(turn.reads.length, 0);
  assert.doesNotMatch(turn.message.text, /8 个/);
});

test('缺陷分页、重复记录、错项目、过滤不符或缺总数都不得报数和登记回执', async t => {
  const { f, connection, rows } = await prepare(t);
  await f.authorizeProject(connection, scope);
  const original = { ...rows[0] };
  for (const [extra, headers] of [[{}, { 'x-next-page': '2' }], [{ id: rows[1].id }], [{ project_id: 31 }],
    [{ labels: ['feature'] }], [{ state: 'closed' }], [{}, { 'x-total': '' }], [{}, { 'x-total': '14' }]]) {
    rows[0] = { ...original, ...extra };
    f.api.issueHeaders = headers;
    const attempt = await f.send(seed, ask('now'));
    assert.equal(attempt.reads.length, 2);
    assert.doesNotMatch(attempt.terminal.text, /\d+ 个/);
  }
  const history = await f.send(morning, ask('morning'));
  assert.equal(history.reads.length, 0);
  assert.doesNotMatch(history.terminal.text, /\d+ 个/);
});
