import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { BOT_CAP_PENDING_DISPATCH, BOT_CAP_COORD_PLAN, BOT_CAP_WORK_ENTRY, isBotWorkPendingEntry } from '@dsh-mobile/protocol';
import { WorkReader } from '../lib/work-read.js';
import { BotLedger } from '../lib/ledger.js';
import { CoordService } from '../lib/coord-service.js';
import { digestApproval, dispatchAuthorization } from '../lib/pending-action.js';
import { ExecutionTargets } from '../lib/execution-target.js';
import { evaluateWork } from '../lib/work-evidence.js';
import { independentPlan } from '../lib/work-pending.js';
import { access } from './cet080-fixture.mjs';
import { defer, fixtureDir } from './fixture-cleanup.mjs';

const text = '用普通派发，先执行修复首页，后续独立计划：检查打包';
const hostId = `h_${'a'.repeat(32)}`, sessionId = 'session', workspaceId = 'workspace';
const host = { hostId, displayName: 'Office', grantEpoch: 1, online: true };
const signal = new AbortController().signal;

test('从进度打开普通待办还需待办权限，撤权后旧位置不可恢复', async t => {
  const f = await fixture(t), { a, s, state, service } = f;
  a.offered.push(BOT_CAP_WORK_ENTRY);
  s.context.negotiatedCaps.push(BOT_CAP_WORK_ENTRY);
  const host = { hostId, label: 'Office', grantEpoch: 1, actions: ['status', 'pending'] };
  const frames = [];
  const reader = new WorkReader(() => ({ access: a, hosts: [host] }), [service.workSource(s)], () => state.now,
    (_, __, frame) => { frames.push(frame); });
  t.after(() => reader.close());
  await reader.begin(randomUUID(), { timeZone: 'Asia/Shanghai' }).display({ need: 'status' }, signal);
  const frame = frames.at(-1);
  const open = () => reader.entry(frame.viewRef, frame.items[0].entryRef, signal);
  assert.equal((await open()).kind, 'dispatch');
  host.actions = ['status'];
  reader.revalidate();
  assert.equal(frames.at(-1).phase, 'clear');
  host.actions.push('pending');
  await assert.rejects(open(), { code: 'permission/denied' });
});

async function fixture(t) {
  const path = join(fixtureDir(t, 'work-pending-'), 'ledger.db');
  const ledger = new BotLedger(path);
  defer(t, () => ledger.close());
  const a = access(), { context, threadId } = a;
  const { accountId, botId, nodeId, authEpoch } = context;
  const owner = { nodeId, accountId, botId };
  const createdAt = Date.now();
  const state = { now: createdAt + 10, originReads: 0, sends: 0, scans: 0, allowed: true, hosts: [host],
    original: { text, revision: createdAt + 10, sourceKind: 'user', hasAttachments: false, isQuoteEnvelope: false } };
  a.offered.push(BOT_CAP_PENDING_DISPATCH, BOT_CAP_COORD_PLAN);
  Object.assign(context, { negotiatedCaps: [...a.offered], coordPlan: true, pendingDispatch: true,
    leaseExpiresAt: createdAt + 300000, policyExpiresAt: createdAt + 300000 });
  const s = { ...owner, context, authEpoch, scope: { threadId, botGrantEpoch: 1, permissions: { dshDispatch: true } },
    loginSessionId: a.loginSessionId, loginAbsoluteExpiresAt: createdAt + 300000, deviceId: context.deviceId };
  const conn = { session: s, closed: false, closedSignal: new AbortController(), coordThread: threadId };
  const policy = { nodeId, nodeEpoch: 1, policyRevision: 1, grants: [{ botId, accountId, grantEpoch: 1 }],
    subjectEpochs: [{ botId, accountId, authEpoch }] };
  const admission = { coordEnabled: () => true, coordTopicOptions: () => ({ autoCreate: false }), managedSkillSpace: () => null,
    checkRuntimeAccess: () => ({ allowed: state.allowed, policy }),
    checkAccountBotAccess: () => ({ allowed: true, policy, accountPolicy: { dshHosts: state.hosts } }) };
  const dsh = { usable: () => true, canSee: () => true, turnGrant: () => ({ revision: 1, hosts: [{ hostId, grantEpoch: 1 }] }),
    resolveTimelineSpaceId: () => 'original-space',
    async read(_, request) {
      state.scans++;
      if (request.action === 'list_hosts') return { hosts: [host] };
      if (request.action === 'list_workspaces') return { workspaces: [{ workspaceId, title: 'Project' }] };
      if (request.action === 'list_sessions') return { sessions: [{ sessionId, workspaceId, title: 'Original' }], hasMore: false };
      assert.fail(request.action);
    },
    async execute(_, request, target, stop, consume) {
      consume(); state.sends++;
      assert.equal(request.instruction, '修复首页');
      if (state.lost) throw new Error('lost');
      return { hostId, sessionId, hostName: host.displayName, workspaceName: target.workspaceName };
    } };
  ledger.threads.ensureMainThread(botId, accountId, createdAt);
  const other = ledger.threads.createThread(botId, accountId, '另题').threadId;
  ledger.setDshDispatchEnabled(botId, accountId, true);
  ledger.spaces.threadScope(botId, accountId, threadId);
  const service = new CoordService(ledger, admission, dsh, () => state.now, () => text, () => undefined,
    () => { state.originReads++; return state.original; });
  defer(t, () => service.close());
  const turnId = 'turn', requestId = 'chat';
  const targets = new ExecutionTargets({ actor: s, service: dsh, text, signal, personal: false, hosts: new Set([hostId]), threadId, turnId });
  const resolved = await targets.resolve({ intent: '修复首页' });
  const catalog = targets.dispatchCatalog(resolved.candidates[0].targetRef);
  const request = { hostId, sessionId, action: 'send_to_session', instruction: '修复首页' };
  const target = { host, workspaceId, workspaceName: 'Project', sessionId, sessionName: 'Original', targetDigest: 'a'.repeat(64), switchRevision: 1 };
  const binding = { hostId, workspaceId, sessionId, grantEpoch: 1, switchRevision: 1, targetDigest: target.targetDigest };
  const card = { turnId, confirmId: 'cfm_original', toolCallId: 'tool', argsDigest: digestApproval(request, binding) };
  const action = { ...owner, ...card, requestId, threadId, sourceMessageId: `user:${turnId}`, text, target, request, catalog,
    binding, args: request, title: '派发', summary: '预览', authorization: dispatchAuthorization(s, dsh), createdAt,
    expiresAt: Math.min(createdAt + 90000, catalog.expiresAt), settlement: { estimatedTokens: 1 },
    preview: { ...request, hostName: 'Office', sessionName: 'Original', workspaceName: 'Project', title: '派发', summary: '预览' } };
  ledger.beginTurnIntent({ ...owner, turnId, requestId, threadId, argsDigest: 'f'.repeat(64), now: createdAt });
  ledger.markTurnDispatched(turnId, createdAt);
  service.hooks(conn, s, threadId, turnId, () => {}, text).detachDispatch(action);
  const db = new DatabaseSync(path);
  defer(t, () => db.close());
  const version = () => db.prepare('PRAGMA data_version').get().data_version;
  const page = (actor = s, across = false) => service.workSource(actor).page({ need: 'pending', across, now: state.now,
    access: { ...a, context: actor.context, threadId: actor.scope.threadId }, allows: () => true });
  const goalId = ledger.coord.list(service.view(s, threadId), { threadId }, state.now).goals[0].goalId;
  const plan = () => service.rpc(conn, s, 'bot/coord/plan', { threadId, goalId });
  const decide = async approved => {
    const result = await service.rpc(conn, s, 'bot/dispatch/decide', { ...card, threadId, expectedRevision: 1, approved, operationId: 'decision' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(service.hasActiveWork, false);
    return result;
  };
  return { s, a, db, service, dsh, ledger, state, page, plan, decide, other, version, action, goalId };
}

test('本人第二台设备可查分离卡，不借用运行号，跨题无聊天、预览及外发，另一设备处理后消失', async t => {
  const f = await fixture(t), { s, state, page, version } = f;
  const before = [version(), state.scans];
  const sibling = structuredClone(s);
  sibling.deviceId = sibling.context.deviceId = `d_${'4'.repeat(32)}`;
  sibling.authEpoch.registration = 2;
  const [record] = page(sibling).rows;
  const proof = evaluateWork(record, [], state.now, false).pending;
  assert.deepEqual(proof.entry, { kind: 'dispatch', confirmId: 'cfm_original', revision: 1, threadId: s.scope.threadId });
  assert.ok(isBotWorkPendingEntry(proof.entry));
  assert.equal(record.binding.runId, undefined);
  sibling.scope.threadId = f.other;
  const reads = state.originReads;
  const across = page(sibling, true);
  assert.deepEqual(across.rows[0].events[0].entry, proof.entry);
  assert.doesNotMatch(JSON.stringify(across), /检查打包|修复首页|预览|argsDigest|catalog|targetDigest|toolCallId/);
  assert.equal(state.originReads, reads);
  assert.deepEqual([version(), state.scans], before);
  assert.equal((await f.decide(false)).state, 'denied');
  assert.deepEqual(page().rows, []);
  assert.deepEqual(page(sibling, true).rows, []);
  assert.equal(state.sends, 0);
});

test('失效、换版、缺资格及原卡绑定损坏均不显示，查询不清账', async t => {
  const f = await fixture(t), { db, page, state, s, action } = f;
  const before = f.version();
  state.now = action.expiresAt;
  assert.deepEqual(page().rows, []);
  assert.equal(db.prepare('SELECT state FROM pending_dispatch').get().state, 'pending');
  state.now--;
  state.original.revision++;
  assert.deepEqual(page().rows, []);
  state.original.revision--;
  s.context.pendingDispatch = false;
  assert.deepEqual(page().rows, []);
  s.context.pendingDispatch = true;
  assert.equal(page().rows.length, 1);
  state.hosts = [];
  assert.deepEqual(page().rows, []);
  state.hosts = [host];
  db.exec('UPDATE pending_dispatch SET revision=2');
  assert.deepEqual(page().rows, []);
  db.exec("UPDATE pending_dispatch SET revision=1,checksum='broken'");
  assert.deepEqual(page().rows, []);
  assert.equal(f.version(), before);
  assert.equal(state.sends, 0);
});

test('仅精确匹配的首项获批受理后登记独立后项，普通原号查证待答且不重复投递', async t => {
  const f = await fixture(t), { state, dsh, service, s, action } = f;
  assert.equal((await f.plan()).items.length, 1);
  assert.equal(independentPlan({ ...action, request: { ...action.request, instruction: '改写' } }, state.original), undefined);
  assert.equal(independentPlan(action, { ...state.original, isQuoteEnvelope: true }), undefined);
  assert.equal((await f.decide(true)).state, 'claimed');
  const { items } = await f.plan();
  assert.deepEqual(items.map(x => [x.label, x.delivery, x.pending, x.dependsOn]), [
    ['修复首页', 'accepted', 'none', []], ['检查打包', 'prepared', 'none', []],
  ]);
  assert.equal(items[1].ready, true);
  const source = service.workSource(s), [record] = f.page().rows;
  assert.equal(record.binding.dispatchId, undefined);
  const key = `ik_${randomUUID()}`;
  dsh.observeWork = async (_, target) => ({ requestId: target.requestId, kind: 'running', sourceId: 'b'.repeat(64),
    runId: 'd'.repeat(64), revision: 4, at: state.now, pending: [{ kind: 'question', interactionKey: key,
      createdAt: state.now, expiresAt: state.now + 1000, revision: 6 }] });
  const inspect = () => source.inspect(record.binding, 'pending', signal, record);
  const before = f.version();
  const live = await inspect();
  const result = evaluateWork(record, live, state.now, false);
  assert.equal(result.pending.kind, 'question');
  assert.deepEqual(result.pending.entry, { kind: 'workbench', hostId, sessionId, interactionKey: key });
  assert.equal(evaluateWork(record, live, state.now + 1000, false).pending, undefined);
  dsh.observeWork = async () => { state.allowed = false; return null; };
  await assert.rejects(inspect(), { code: 'permission/denied' });
  assert.deepEqual([state.sends, f.version()], [1, before]);
});

test('出站后丢回执不登记第二项，原审批不再可用', async t => {
  const f = await fixture(t);
  f.state.lost = true;
  await f.decide(true);
  assert.deepEqual((await f.plan()).items.map(i => i.delivery), ['unknown']);
  assert.equal(f.page().rows.some(r => r.events.some(e => e.kind === 'approval')), false);
  assert.equal(f.state.sends, 1);
});
