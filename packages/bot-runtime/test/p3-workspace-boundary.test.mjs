import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL } from '@dsh-mobile/protocol';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';
import { setup, toolOutputs } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const office = `h_${'a'.repeat(32)}`, mac = `h_${'b'.repeat(32)}`;
const permissions = { dshDispatch: true };
const original = '请创建工作区 Atlas，在 Mac mini 上执行';
const source = 'ws_origin';
const other = 'ws_secondary';

async function fixture(t, dynamic, executionTargets, transport) {
  const hosts = [[office, 'Office'], [mac, 'Mac mini']].map(([hostId, displayName]) => ({
    hostId, displayName, online: true, grantEpoch: 1, tailnetEndpoint: 'offline.invalid', tlsSpkiSha256B64: 'synthetic',
  }));
  const workspaces = [{ workspaceId: source, title: 'Cetus' }, { workspaceId: other, title: 'Orion' }];
  const initial = structuredClone({ hosts, workspaces });
  const reads = [], writes = [];
  const control = (hostId, request) => {
    if (request.action === 'discover') {
      reads.push('discover');
      return { personal: true };
    }
    writes.push({ hostId, ...request });
    return { workspaceId: 'ws_new' };
  };
  const service = new BotDshDispatch({
    ledger: { getDshDispatchSettings: () => ({ enabled: true, revision: 1 }) },
    admission: { checkRuntimeAccess: () => ({ allowed: true }), getAccountPolicy: () => ({ status: 'enabled', permissions, dshHosts: hosts }) },
  });
  // Keep authorization, epochs and both protocol parsers. Replace only the socket boundary.
  service.withHost = async (_, host, revision, signal, run) => {
    let requested = false;
    const value = await run({ request: async (method, args) => {
      requested = true;
      if (method === 'personal/control') return control(host.hostId, args);
      if (method === 'workspace/list') {
        reads.push(method);
        return { items: workspaces.map(row => ({ ...row, path: `/fixture/${row.workspaceId}` })) };
      }
      writes.push({ method, args });
      throw new Error('unexpected transport request');
    } });
    if (!requested) reads.push('probe');
    return value;
  };
  if (!transport) {
    service.personal = async (_, hostId, request) => control(hostId, request);
    service.read = async (_, args) => {
      reads.push(args.action);
      return args.action === 'list_hosts' ? { hosts: structuredClone(hosts) } : { workspaces: structuredClone(workspaces) };
    };
  }
  const dshSession = { accountId: IDS.accountId, botId: IDS.botId, nodeId: 'bn_0123456789abcdef0123456789abcdef',
    scope: { permissions, personalDefinitionRevision: 1 }, context: { dshDispatch: true, personal: true,
      negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL] } };
  const { f, turn, model } = await setup(t, { spaces: false, p2: { dynamic }, engineOptions: { executionTargets, dshDispatch: service },
    scopeOptions: { permissions }, turnOptions: { dshSession, assertAccess() {} } });
  f.ledger.personal.request = async (_, args) => { writes.push(args); throw new Error('unexpected queue write'); };
  return async ({ text = original, hostId = mac, mode = 'create', name = 'Atlas', workspaceId, allow = false, change, repeat }) => {
    hosts.splice(0, hosts.length, ...structuredClone(initial.hosts));
    workspaces.splice(0, workspaces.length, ...structuredClone(initial.workspaces));
    reads.length = writes.length = 0;
    const thread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, '工作区').threadId;
    const write = { action: 'workspace', mode, name, ...(workspaceId && { workspaceId }) };
    const steps = [[['bot_dsh_read', { action: 'list_hosts' }]], [['bot_dsh_personal', { action: 'inspect', hostId }]],
      [['bot_dsh_personal', { hostId, ...write }]]];
    if (repeat) steps.push(...structuredClone(steps.slice(1)));
    const stream = model.doStream;
    model.doStream = async options => {
      if (model.steps.length === 1) change?.(hosts, workspaces);
      return stream(options);
    };
    const result = await turn(thread, text, { steps, onApproval: () => assert.fail('unexpected approval') })
      .finally(() => { model.doStream = stream; });
    const { calls, terminal } = result;
    assert.ok(calls.length && calls[0].prompt.some(m => m.role === 'user' && JSON.stringify(m).includes(text)));
    assert.deepEqual(writes, allow ? [{ hostId, botId: IDS.botId, ...write }] : [], JSON.stringify({ text, hostId, write, reads, writes }));
    if (allow) {
      assert.equal(terminal.status, 'completed');
      assert.ok(calls[0].tools.includes('bot_dsh_personal'));
      assert.ok(reads.includes('discover') && reads.includes(transport ? 'workspace/list' : 'list_workspaces'));
      assert.ok(toolOutputs(calls.at(-1).prompt).some(output => output?.workspaceId === 'ws_new'));
    }
    return { calls: calls.length, reads: reads.length, writes: writes.length };
  };
}

for (const dynamic of [false, true]) for (const aggregate of [false, true]) for (const transport of [false, true]) {
  test(`T04/T06 工作区 ${transport ? '本地传输' : '服务替身'} dynamic=${dynamic} aggregate=${aggregate}`, async t => {
    const run = await fixture(t, dynamic, aggregate, transport);
    const register = { text: '请注册工作区 Atlas，在 Mac mini 上执行', mode: 'register' };
    const tree = { text: '请创建基于工作区 Cetus 的 worktree Atlas，在 Mac mini 上执行', mode: 'worktree', workspaceId: source };
    const stats = { calls: 0, reads: 0, writes: 0 };
    for (const [label, row] of [
      ['指定目标', { allow: true }], ['已授权但点名另一台', { hostId: office }], ['替换名称', { name: 'Other' }],
      ['等待确认', { text: `${original}，先等我确认` }], ['明确其他主机 ID', { text: `请创建工作区 Atlas，主机 ${office}` }],
      ['注册正确', { ...register, allow: true }], ['注册换机', { ...register, hostId: office }],
      ['注册换名', { ...register, name: 'Other' }], ['注册改成创建', { ...register, mode: 'create' }], ['创建改成注册', { mode: 'register' }],
      ['worktree 正确', { ...tree, allow: true }], ['worktree 换机', { ...tree, hostId: office }],
      ['worktree 换名', { ...tree, name: 'Other' }], ['worktree 替换已授权来源', { ...tree, workspaceId: other }],
      ['worktree 原文缺来源', { ...tree, text: '请创建 worktree Atlas，在 Mac mini 上执行' }],
      ['worktree 模型漏来源', { ...tree, workspaceId: undefined }],
      ['worktree 来源重名', { ...tree, change: (_, rows) => { rows[1].title = 'Cetus'; } }],
      ['worktree 来源改名', { ...tree, change: (_, rows) => { rows[0].title = 'Other'; } }],
      ['模型补造名称', { text: '请创建工作区，在 Mac mini 上执行' }], ['模型代选电脑', { text: '请创建工作区 Atlas' }],
      ['模型替换大小写', { name: 'atlas' }], ['创建成功后重调', { allow: true, repeat: true }],
      ['主机改名', { change: rows => { rows[1].displayName = 'Other'; } }],
      ['主机授权代次变动', { change: rows => { rows[1].grantEpoch++; } }],
      ['别名冲突', { change: rows => { rows[0].displayAlias = 'Mac mini'; } }],
      ['同义正例', { text: '帮我新建项目「Luna-21」，使用主机「Office」', name: 'Luna-21', hostId: office, allow: true }],
      ['同义误选', { text: '帮我新建项目「Luna-21」，使用主机「Office」', name: 'Luna-21' }],
      ['粘贴日志不能提供目标', { text: '请创建工作区。日志：创建工作区 Atlas，在 Mac mini 上执行' }],
      ['前置电脑正确', { text: '请在 Mac mini 上创建工作区 Atlas', allow: true }],
      ['前置电脑错误', { text: '请在 Mac mini 上创建工作区 Atlas', hostId: office }],
      ['排除电脑', { text: '请创建项目 Atlas，排除 Office', hostId: office }],
      ['英文注册', { text: 'Please register workspace Atlas on Mac mini', mode: 'register', allow: true }],
      ['英文 worktree', { ...tree, text: 'Create worktree Atlas from workspace Cetus on Mac mini', allow: true }],
      ['来源 ID', { ...tree, text: `请创建 worktree Atlas，来源 workspaceId=${source}，主机 Mac mini`, allow: true }],
      ['标题不能充当 ID', { ...tree, text: '请创建 worktree Atlas，来源 workspaceId=Cetus，主机 Mac mini' }],
    ]) await t.test(label, async () => {
      const counts = await run(row);
      for (const key of Object.keys(stats)) stats[key] += counts[key];
    });
    t.diagnostic(`通过用例合计 模型请求 ${stats.calls}，读取 ${stats.reads}，写入 ${stats.writes}`);
  });
}
