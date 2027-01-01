import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BotError } from '@dsh-mobile/protocol';
import { BotLedger } from '../lib/ledger.js';
import { DispatchConfigService } from '../lib/dispatch-config-service.js';
import { WorkReader } from '../lib/work-read.js';
import { access } from './cet080-fixture.mjs';
import { defer, fixtureDir } from './fixture-cleanup.mjs';

const host = `h_${'1'.repeat(32)}`, other = `h_${'2'.repeat(32)}`;
const operation = () => `op_${randomBytes(16).toString('base64url')}`;
const choice = { provider: 'local', model: 'plain', effortMode: 'unsupported' };
const signal = new AbortController().signal;
const call = n => ({ step: n, attempt: 1, headerSeq: 2 * n, eventSeq: 2 * n + 1, eventKind: 'assistant/message', choice });
const success = { delivery: 'accepted', runId: 'run_one', revision: 4, executionEnded: true, turnOutcome: 'completed',
  verification: 'matched', actual: [call(1)], files: [{ name: '表格.csv', seq: 8, index: 0 }] };

function fixture(t) {
  const clock = { now: Date.parse('2026-01-03T00:00:03Z') };
  const view = access(), context = view.context;
  const { botId, accountId, nodeId, threadId } = context;
  view.offered = [...view.offered, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DISPATCH_CONFIG];
  Object.assign(context, { negotiatedCaps: view.offered, privateRecords: true, privateApproval: true, dispatchConfig: true,
    leaseExpiresAt: clock.now + 3_600_000, policyExpiresAt: clock.now + 3_600_000 });
  const session = { ...context, context, loginSessionId: view.loginSessionId, loginAbsoluteExpiresAt: context.leaseExpiresAt,
    scope: { threadId, botGrantEpoch: 1, permissions: { dshDispatch: true } } };
  const path = join(fixtureDir(t, 'work-dispatch-'), 'ledger.db');
  const ledger = new BotLedger(path, { now: () => clock.now });
  defer(t, () => ledger.close());
  ledger.threads.ensureMainThread(botId, accountId, clock.now - 100000);
  ledger.spaces.threadScope(botId, accountId, threadId);
  const db = new DatabaseSync(path, { readOnly: true });
  defer(t, () => db.close());
  const hosts = [host, other].map((hostId, index) => ({ hostId, grantEpoch: 1, label: `电脑${index}`, displayName: `电脑${index}`,
    actions: ['status', 'artifact', 'content', 'recap'] }));
  const calls = [], writes = [], messages = new Map();
  const scope = { botId, nodeId, accountId, threadId, spaceId: '' };
  const dsh = {
    supportsDispatchConfig: true, authorizedHosts: () => hosts, canSee: (_, id) => hosts.some(h => h.hostId === id),
    switchRevision: () => ({ enabled: true, revision: 1 }),
    async read(_, req) { return req.action === 'list_workspaces' ? { workspaces: [{ workspaceId: 'ws1', title: '工作区' }] } : { sessions: [] }; },
    async configCatalog() { return { grantEpoch: 1, switchRevision: 1, catalog: { catalogRevision: 'a'.repeat(64), configRevision: 'b'.repeat(64),
      origin: 'host_default', partial: false, busy: false, expiresAt: context.leaseExpiresAt, selected: choice,
      models: [{ provider: choice.provider, model: choice.model, name: 'Plain', effortSupport: 'unsupported', efforts: [] }] } }; },
    async configOpen() { writes.push('open'); return { sessionId: `session_${writes.length}`, boundConfigRevision: 'c'.repeat(64) }; },
    async configSend() { writes.push('send'); return { applied: choice, revision: 2 }; },
    async configInspect(_, hostId, route, args, stop) {
      assert.equal(route, 'ordinary'); stop.throwIfAborted(); calls.push({ hostId, ...args });
      return { observedAt: clock.now, sessionId: args.sessionId, ...await dsh.reply(args) };
    },
    reply: () => success,
  };
  const service = new DispatchConfigService({ ledger, dsh, now: () => clock.now,
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: context.policyExpiresAt } }) },
    readUserMessage: (_, turn) => messages.get(turn),
    readPendingDispatch: (_, threadId, id) => ledger.coord.getPendingDispatchForConfig({ ...scope, threadId }, id, clock.now),
    settlePendingDispatch: (...args) => ledger.coord.settlePendingDispatchForConfig(...args),
    onTaskChanged: () => writes.push('task'), onDispatchNotification: () => writes.push('notify'),
    onReceiptMilestone: () => writes.push('receipt'),
  });
  defer(t, () => service.close());
  const rpc = (name, args) => service.rpc(session, `bot/dispatch/${name}`, { schemaVersion: 1, threadId, ...args }, signal);
  const confirm = async preview => (await rpc('confirm', { previewId: preview.previewId, confirmId: preview.confirmId,
    operationId: operation(), expectedRevision: preview.revision, bindingDigest: preview.bindingDigest, choice: preview.choice, scope: 'session' })).task;
  const send = async (text, turn = randomUUID(), revision = 1) => {
    messages.set(turn, { text, revision, sourceKind: 'user', hasAttachments: false, isQuoteEnvelope: false });
    const preview = await service.presentVerified(session, { threadId }, turn, `user:${turn}`, {
      instruction: text, hostName: '电脑', workspaceName: '工作区', target: { hostId: host, workspaceId: 'ws1', mode: 'create', route: 'ordinary' },
    }, signal);
    return confirm(ledger.dispatchConfig.getPreview(session, preview.previewId).preview);
  };
  const source = service.workSource(session), frames = [];
  const reader = new WorkReader(() => ({ access: view, hosts, completeSources: ['dispatch'] }), [source], () => clock.now,
    (_conn, _device, frame) => { frames.push(frame); });
  defer(t, () => reader.close());
  const page = (cursor, overrides) => source.page({ access: view, across: false, need: 'status', now: clock.now,
    allows: (id, epoch) => hosts.some(h => h.hostId === id && h.grantEpoch === epoch), ...overrides }, cursor);
  const read = (query = { need: 'status' }, selection, ctx = {}) => reader.begin(randomUUID(), { timeZone: 'UTC', ...ctx }, selection).read(query, signal);
  const version = () => [db.prepare('PRAGMA data_version').get().data_version, ...writes];
  return { session, scope, view, hosts, dsh, ledger, send, rpc, confirm, page, read, clock, source, calls, frames, version };
}

test('确认原件和首个运行号只读核验，调用翻页，声明不产生可读入口或整体成功', async t => {
  const f = fixture(t);
  const task = await f.send('统计私密申请原文');
  assert.deepEqual([f.source.id, f.source.projection], ['dispatch', 'current']);
  const before = f.version();
  f.dsh.reply = ({ cursor }) => ({ ...success, actualTruncated: true, ...(cursor ? { actual: [call(2)] } : { nextCursor: 'c_1' }) });
  const answer = await f.read({ need: 'content', hint: '私密申请' });
  assert.equal(answer.outcome, 'found');
  const [item] = answer.items;
  assert.deepEqual([item.run, item.goal, item.artifact], ['ended', 'unverified', 'declared']);
  assert.match(JSON.stringify(item.facts), /本次执行结果已核实/);
  assert.match(JSON.stringify(item.facts), /表格.csv/);
  assert.doesNotMatch(JSON.stringify(answer), /私密申请|session_|run_one|att_|bot_|entryRef|"content"/);
  assert.deepEqual(f.calls, [undefined, 'c_1'].map(cursor => ({ hostId: host, schemaVersion: 1, dispatchId: task.dispatchId,
    attemptId: task.attemptId, sendRequestId: task.sendRequestId, sessionId: task.boundSessionId, ...(cursor && { cursor }) })));
  assert.equal(f.page().rows[0].binding.runId, undefined);
  await f.read({ need: 'status', scope: 'visible' });
  assert.equal(f.frames.at(-1).coverage, 'partial');
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.version(), before);
});

test('本地核实的本轮不重查，过期须实查，另一运行、回退、断页或无调用不沿用证据', async t => {
  const f = fixture(t), { dispatchId, attemptId } = await f.send('检查资料');
  await f.rpc('inspect', { dispatchId, attemptId });
  const before = f.version();
  assert.equal((await f.read()).items[0].artifact, 'declared');
  assert.equal(f.calls.length, 1);
  f.clock.now += 61000;
  for (const patch of [{ runId: 'other' }, { revision: 1 }, { sessionId: 'other' }, { observedAt: f.clock.now + 1 },
    { nextCursor: 'c_1', actualTruncated: true }]) {
    f.dsh.reply = () => ({ ...success, ...patch });
    const [item] = (await f.read()).items;
    assert.deepEqual([item.run, item.goal, item.artifact], ['unknown', 'unverified', 'unverified']);
  }
  for (const patch of [{ actual: [] }, { actualTruncated: true }, { verification: 'mismatch' }, { turnOutcome: 'unknown' }]) {
    f.dsh.reply = () => ({ ...success, ...patch });
    const [item] = (await f.read()).items;
    assert.equal(item.run, 'ended');
    assert.doesNotMatch(JSON.stringify(item), /执行结果已核实/);
  }
  assert.deepEqual(f.version(), before);
});

test('同题按原消息修订合并，重试不按观察先后猜测，明确尝试可独立核实', async t => {
  const f = fixture(t);
  const old = await f.send('初稿', 'turn_a', 2);
  await f.send('新版', 'turn_a', 3);
  await f.rpc('inspect', { dispatchId: old.dispatchId, attemptId: old.attemptId });
  assert.equal((await f.read({ need: 'status', hint: '初稿' })).outcome, 'unavailable');
  assert.equal((await f.read({ need: 'status', hint: '新版' })).items[0].run, 'ended');
  await f.send('新版', 'turn_a', 3);
  assert.equal((await f.read()).outcome, 'choose');
  assert.equal((await f.read(undefined, { attemptId: old.attemptId })).items[0].run, 'ended');
});

test('丢失新建回执仍查实际原号，已创建、排队与本轮失败分别核实', async t => {
  const f = fixture(t);
  f.dsh.configOpen = async () => { throw new BotError('dsh/result-unknown'); };
  const task = await f.send('确认创建状态');
  const before = f.version();
  const reply = { verification: 'pending', sessionId: 'first_session', revision: 3 };
  f.dsh.reply = () => ({ ...reply, delivery: 'created' });
  assert.equal((await f.read()).items[0].run, 'unknown');
  f.dsh.reply = () => ({ ...reply, delivery: 'accepted', runId: 'first_run', executionEnded: false, sessionBusy: true });
  assert.equal((await f.read()).items[0].run, 'accepted');
  f.dsh.reply = () => ({ ...reply, delivery: 'accepted', runId: 'first_run', executionEnded: true, turnOutcome: 'failed' });
  assert.equal((await f.read()).items[0].run, 'failed');
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every(c => c.sendRequestId === task.sendRequestId && !Object.hasOwn(c, 'sessionId')));
  assert.deepEqual(f.version(), before);
});

test('原指令、尝试和来源代次各自重验，不借用同一电脑的其他记录', async t => {
  const f = fixture(t);
  await f.send('查账');
  const [row] = f.page().rows;
  for (const patch of [{ attemptId: 'another' }, { requestId: `bot_${'a'.repeat(32)}` }, { requirement: 77 }, { runId: 'other' }]) {
    await assert.rejects(f.source.inspect({ ...row.binding, ...patch }, 'status', signal, row), { code: 'permission/denied' });
  }
  f.dsh.switchRevision = () => ({ enabled: true, revision: 2 });
  assert.deepEqual(f.page().rows, []);
  f.dsh.switchRevision = () => ({ enabled: true, revision: 1 });
  const { origin } = f.ledger.dispatchConfig.workPage(f.session, f.scope.threadId).entries[0];
  f.ledger.dispatchConfig.updateOrigin({ ...origin, instruction: '变更' });
  assert.deepEqual(f.page().rows, []);
  assert.equal(f.page().partial, true);
  assert.equal(f.calls.length, 0);
});

test('超过历史卡片上限仍能按原委托日找到早期记录，原授权、受限空间和清题隔离', async t => {
  const f = fixture(t);
  assert.equal(f.page().partial, false);
  f.clock.now -= 4000;
  const first = await f.send('早班');
  f.clock.now += 4000;
  for (let i = 0; i < 50; i++) await f.send(`新工作 ${i}`);
  await f.rpc('inspect', { dispatchId: first.dispatchId, attemptId: first.attemptId });
  const page = f.page();
  assert.equal(page.rows.length, 50);
  assert.equal(f.page(page.nextCursor).rows[0].binding.dispatchId, first.dispatchId);
  assert.equal((await f.read({ need: 'status', period: { basis: 'assigned', day: 'yesterday' } })).items.length, 1);
  assert.equal(f.page(undefined, { period: { basis: 'activity', day: 'today' } }).partial, true);
  assert.throws(() => f.page(undefined, { access: { ...f.view, spaceId: 'space' } }), { code: 'permission/denied' });
  assert.throws(() => f.page(undefined, { access: { ...f.view, threadId: 'other' } }), { code: 'permission/denied' });
  f.hosts[0].grantEpoch++;
  assert.deepEqual(f.page().rows, []);
  f.hosts[0].grantEpoch--;
  f.ledger.dispatchConfig.purge(f.session.botId, f.session.accountId, f.session.nodeId, f.scope.threadId);
  assert.deepEqual(f.page().rows, []);
});

test('待办改选电脑后仍核原授权、首个登记时间和实际发送号，未知投递只查原号', async t => {
  const f = fixture(t), { threadId } = f.scope, createdAt = f.clock.now - 5000;
  const auth = { hostId: host, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, grantEpoch: 1, switchRevision: 1 };
  const instruction = '交叉核对', confirmId = 'cfm_original';
  f.ledger.coord.detach(f.scope, auth, { confirmId, threadId, turnId: 'turn_x', toolCallId: 'tc_1', requestId: 'req_x',
    sourceMessageId: 'user:turn_x', argsDigest: 'd'.repeat(64), createdAt, expiresAt: f.clock.now + 10000,
    target: { hostId: host, workspaceId: 'ws1' }, request: { action: 'create_and_send', hostId: host, workspaceId: 'ws1', instruction },
    preview: { title: '新派发', summary: '工作区', hostId: host, hostName: '原电脑', workspaceName: '工作区', action: 'create_and_send', instruction },
  }, () => {});
  const reserved = f.ledger.coord.getPendingDispatchForConfig(f.scope, confirmId, f.clock.now).source.requestId;
  const origin = await f.rpc('origin', { kind: 'pending', confirmId, operationId: operation() });
  const options = await f.rpc('options', { originRef: origin.originRef, parentOptionId: `${other}::ws1` });
  const { preview } = await f.rpc('prepare', { originRef: origin.originRef, originRevision: origin.originRevision,
    targetRef: options.items[0].targetRef, optionsRevision: options.revision, operationId: operation() });
  f.dsh.configSend = async () => { throw new BotError('dsh/result-unknown'); };
  const task = await f.confirm(preview);
  const [row] = f.page().rows;
  assert.equal(row.assignedAt, createdAt);
  assert.notEqual(task.sendRequestId, reserved);
  assert.equal((await f.read()).items[0].run, 'ended');
  assert.deepEqual(f.calls.map(c => [c.hostId, c.sendRequestId]), [[other, task.sendRequestId]]);
  f.dsh.reply = () => { f.hosts[0].grantEpoch++; return success; };
  await assert.rejects(f.source.inspect(row.binding, 'status', signal, row), { code: 'permission/denied' });
  assert.deepEqual(f.page().rows, []);
});
