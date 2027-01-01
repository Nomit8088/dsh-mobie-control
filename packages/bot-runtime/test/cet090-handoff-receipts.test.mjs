import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { BOT_CAP_DISPATCH_CONFIG, BotError } from '@dsh-mobile/protocol';
import { CoordService } from '../lib/coord-service.js';
import { DispatchConfigService } from '../lib/dispatch-config-service.js';
import { baseline, hostId, trial } from './cet090-fixture.mjs';
import { handoff } from './cet090-handoff-fixture.mjs';
import { coord, decision as pendingDecision, setup as loopback } from './p4-fixture.mjs';

const instruction = '帮我修复首页代码';
const send = ['bot_dsh_dispatch', { action: 'send_to_session', hostId, sessionId: 's', instruction }];
const operationId = () => `op_${randomBytes(16).toString('base64url')}`;
const decision = ({ previewId, confirmId, revision, bindingDigest, choice }) => ({
  previewId, confirmId, expectedRevision: revision, bindingDigest, choice, scope: 'session', operationId: operationId(),
});

async function pending(h) {
  const result = await h.ask('看看表格有没有问题，有重复就帮我改。');
  assert.equal(result.result, 'pending');
  assert.match(result.terminal.text, /尚未执行/);
  const card = h.cards.at(-1);
  assert.equal(card.argsPreview.targetId, h.state.target.id);
  assert.equal(card.argsPreview.revision, h.state.target.revision);
  assert.equal(h.f.ledger.getConfirmation(card.confirmId).status, 'pending');
  assert.deepEqual(h.trace.actions('execute'), []);
  return card;
}

test('H13 原目标和报告一起升版也要重新预览，旧决定不能套用新版本', async t => {
  const h = await handoff(t), original = await pending(h);
  h.state.target.revision++;
  h.state.report.revision++;
  assert.equal(await h.decide(original), 'stale');
  const fresh = await pending(h);
  assert.notEqual(fresh.confirmId, original.confirmId);
  assert.notEqual(fresh.argsDigest, original.argsDigest);
  assert.equal(await h.decide(original, { device: 'B' }), 'stale');
  assert.deepEqual(h.trace.actions('execute'), []);
  assert.equal(await h.decide(fresh), 'accepted');
  assert.deepEqual(h.trace.actions('execute'), [fresh.confirmId]);
});

for (const [label, change] of [
  ['改选同版对象', s => { s.target.id = s.report.targetId = 'other'; }],
  ['换会话', s => { s.target.sessionId = 'new'; }],
  ['改配置', s => { s.target.config = 'new'; }],
  ['授权换代', s => { s.revision++; }],
  ['撤权', s => { s.granted = false; }],
]) test(`H13 审批到出站之间${label}，两台设备重按旧卡均不能执行`, async t => {
  const h = await handoff(t), card = await pending(h);
  let entered = false;
  const first = await h.decide(card, { beforeSend: async () => {
    entered = true;
    change(h.state);
  } });
  assert.equal(entered, true);
  assert.equal(first, 'stale');
  assert.equal(await h.decide(card, { device: 'B' }), 'stale');
  assert.deepEqual(h.trace.actions('execute'), []);
});

test('H13 条件成立的同一原卡在等待出站时被另一设备确认，只有一次执行', async t => {
  const h = await handoff(t), card = await pending(h);
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const first = h.decide(card, { device: 'A', beforeSend: async () => { entered.resolve(); await gate.promise; } });
  try {
    assert.equal(await Promise.race([entered.promise, first]), undefined);
    assert.equal(await h.decide(card, { device: 'B' }), 'stale');
    assert.deepEqual(h.trace.actions('execute'), []);
  } finally { gate.resolve(); }
  assert.equal(await first, 'accepted');
  assert.equal(await h.decide(card, { device: 'A' }), 'stale');
  assert.deepEqual(h.trace.actions('execute'), [card.confirmId]);
});

// Scripted model and host with the original engine, configuration RPC and temporary ledger.
async function configured(t, create = false) {
  const h = await baseline(t, { readToolTrial: { ...trial(), toolModels: ['mock/p7-engine'] } });
  const threadId = h.fresh(), topic = { threadId }, { ledger } = h.f;
  const state = { now: Date.now(), grant: 1, opens: [], sends: [], reads: [], previews: [] };
  const policy = { policyRevision: 1, expiresAt: state.now + 3_600_000 };
  const actor = name => ({ ...h.turnOptions.dshSession, scope: h.scope(threadId), deviceId: `device_${name}`,
    registrationId: `reg_${name}`, loginSessionId: `login_${name}`, leaseExpiresAt: policy.expiresAt,
    context: { dshDispatch: true, dispatchConfig: true, negotiatedCaps: [BOT_CAP_DISPATCH_CONFIG] } });
  const a = actor('A'), b = actor('B');
  const selected = { provider: 'mock', model: 'local', effortMode: 'explicit', reasoningEffort: 'medium' };
  const service = new DispatchConfigService({ ledger, now: () => state.now,
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy }) },
    readUserMessage: h.engine.readDispatchOriginMessage.bind(h.engine),
    onDispatchPreview: item => state.previews.push(item),
    dsh: {
      supportsDispatchConfig: true,
      authorizedHosts: () => [{ hostId, grantEpoch: state.grant }],
      canSee: (_, id) => id === hostId,
      switchRevision: () => ({ enabled: true, revision: 1 }),
      configCatalog: async () => ({ grantEpoch: state.grant, switchRevision: 1, policyRevision: policy.policyRevision,
        catalog: { catalogRevision: 'a'.repeat(64), configRevision: 'b'.repeat(64), selected, origin: create ? 'host_default' : 'session',
          busy: false, partial: false, expiresAt: policy.expiresAt,
          models: [{ provider: 'mock', model: 'local', name: 'Local', effortSupport: 'selectable', efforts: ['medium', 'high'] }] } }),
      async configOpen(_, { bound }) {
        state.opens.push(bound);
        await state.wait;
        return { dispatchId: bound.dispatchId, sessionId: 'created', workspaceId: 'w', revision: 1, boundConfigRevision: 'c'.repeat(64) };
      },
      async configSend(session, args) {
        state.sends.push({ device: session.deviceId, ...args });
        await state.wait;
        if (state.lost) throw new BotError('dsh/result-unknown');
        const { dispatchId, sendRequestId, choice } = args.bound;
        return { dispatchId, sendRequestId, sessionId: args.sessionId, applied: choice, accepted: true, revision: 2 };
      },
      async configInspect(_, host, route, args) {
        state.reads.push({ host, route, ...args });
        if (state.offline) throw new BotError('dsh/host-offline');
        const choice = state.sends[0].bound.choice;
        return { sessionId: state.sessionId ?? args.sessionId, delivery: 'accepted', sessionBusy: true, observedAt: state.now,
          ...(state.proved ? { revision: 4, verification: 'matched', runId: 'run_one', executionEnded: false, applied: choice,
            actual: [{ step: 1, attempt: 1, headerSeq: 5, eventSeq: 6, eventKind: 'assistant/message', choice }] }
          : { revision: 3, verification: 'pending' }) };
      },
    },
  });
  t.after(() => service.close());
  const signal = AbortSignal.timeout(10_000);
  const rpc = (session, method, args) => service.rpc(session, `bot/dispatch/${method}`, { schemaVersion: 1, threadId, ...args }, signal);
  h.turnOptions.dshSession = a;
  h.turnOptions.presentDispatchSheet = choice => {
    const { turnId } = ledger.getActiveTurn(a.botId, a.accountId);
    return service.presentVerified(h.turnOptions.dshSession, topic, turnId, `user:${turnId}`, choice, signal);
  };
  h.turnOptions.verifyConfigDelivery = (id, attempt) => service.verifyDelivery(h.turnOptions.dshSession, topic, id, attempt, signal);
  const action = create ? ['bot_dsh_dispatch', { action: 'create_and_send', hostId, workspaceId: 'w', instruction }] : send;
  const run = text => h.run(threadId, text, [[action]]);
  const first = await run(instruction);
  assert.equal(first.terminal.status, 'completed');
  assert.deepEqual(first.confirmations, []);
  assert.equal(state.previews.length, 1);
  const { preview } = await rpc(b, 'preview', { previewId: state.previews[0].previewId });
  assert.equal(preview.ready, true);
  assert.equal(preview.instruction, instruction);
  assert.deepEqual(state.opens, []);
  assert.deepEqual(state.sends, []);
  assert.deepEqual(h.trace.actions('execute'), []);
  return { h, a, b, state, rpc, preview, run, policy };
}

test('H13 同步审批原号和摘要都有效，但账本预览已被替换时拒绝批准', async t => {
  const h = await baseline(t, { readToolTrial: trial() }), thread = h.fresh();
  const { ledger } = h.f;
  const result = await h.turn(thread, instruction, { steps: [[send]], async onApproval({ confirmation }, engine) {
    const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
    const get = ledger.getConfirmation.bind(ledger);
    const changed = t.mock.method(ledger, 'getConfirmation', id => {
      const row = get(id);
      return id === confirmId ? { ...row, argsPreview: { ...row.argsPreview, instruction: '改成发布首页' } } : row;
    });
    const input = { scope: h.scope(thread), confirmId, turnId, toolCallId, argsDigest };
    try {
      await assert.rejects(engine.respondConfirmation({ ...input, decision: { approved: true } }), { code: 'confirm/mismatch' });
      assert.equal(get(confirmId).status, 'pending');
    } finally {
      changed.mock.restore();
      if (get(confirmId).status === 'pending') await engine.respondConfirmation({ ...input, decision: { approved: false } });
    }
    return true;
  } });
  assert.equal(result.confirmations.length, 1);
  assert.deepEqual(h.trace.actions('execute'), []);
});

for (const change of ['确认过期', '策略修订变化']) test(`H13 创建会话期间${change}，不能再开会话或发送`, async t => {
  const { a, b, state, rpc, preview, policy } = await configured(t, true);
  const gate = Promise.withResolvers(), args = decision(preview);
  state.wait = gate.promise;
  const first = rpc(a, 'confirm', args);
  try {
    const replay = await rpc(b, 'confirm', args);
    assert.equal(replay.task.delivery, 'creating');
    assert.equal(state.opens.length, 1);
    if (change === '确认过期') state.now = preview.expiresAt;
    else policy.policyRevision++;
  } finally { gate.resolve(); }
  const result = await first;
  assert.deepEqual(state.sends, []);
  assert.equal(result.task.result, 'not_sent');
  if (change === '确认过期') assert.deepEqual(await rpc(b, 'confirm', args), result);
  else await assert.rejects(rpc(b, 'confirm', args), { code: 'dsh/target-changed' });
  assert.equal(state.opens.length, 1);
});

test('H13 原配置预览的指令、会话或配置修订被替换后，旧摘要不能授权', async t => {
  const { a, h, rpc, state, preview } = await configured(t);
  const db = h.f.ledger.dispatchConfig, get = db.getPreview.bind(db);
  for (const patch of [{ instruction: '另一个任务' }, { target: { ...preview.target, sessionId: 'other' } },
    { catalog: { ...preview.catalog, configRevision: 'e'.repeat(64) } }]) {
    const replaced = t.mock.method(db, 'getPreview', (...args) => {
      const entry = get(...args);
      return { ...entry, preview: { ...entry.preview, ...patch } };
    });
    try {
      await assert.rejects(rpc(a, 'confirm', decision(preview)), { code: 'confirm/mismatch' });
    } finally { replaced.mock.restore(); }
    assert.deepEqual(state.sends, []);
    assert.equal(get(a, preview.previewId).state, 'pending');
  }
});

test('H13 原配置卡改参后旧修订、旧预览、错号均不生效，双设备在途重放只投一次', async t => {
  const { a, b, state, rpc, preview } = await configured(t);
  const old = decision(preview);
  const { preview: revised } = await rpc(b, 'revise', { previewId: old.previewId, expectedRevision: old.expectedRevision,
    operationId: operationId(), pick: { provider: 'mock', model: 'local', choice: { ...old.choice, reasoningEffort: 'high' } } });
  const current = decision(revised);
  assert.ok(revised.revision > preview.revision);
  assert.notEqual(revised.bindingDigest, preview.bindingDigest);
  assert.equal(revised.expiresAt, preview.expiresAt);
  await assert.rejects(rpc(a, 'confirm', old), { code: 'private/stale' });
  await assert.rejects(rpc(a, 'confirm', { ...current, bindingDigest: old.bindingDigest }), { code: 'confirm/mismatch' });
  await assert.rejects(rpc(a, 'confirm', { ...current, choice: old.choice }), { code: 'dsh/target-changed' });
  await assert.rejects(rpc(a, 'confirm', { ...current, confirmId: 'other' }), { code: 'confirm/mismatch' });
  assert.deepEqual(state.sends, []);

  const gate = Promise.withResolvers();
  state.wait = gate.promise;
  const winning = rpc(b, 'confirm', current);
  try {
    const replay = await rpc(a, 'confirm', current);
    assert.equal(replay.task.result, 'pending');
    assert.equal(replay.task.sendRequestId, state.sends[0].bound.sendRequestId);
    await assert.rejects(rpc(a, 'confirm', decision(revised)), { code: 'confirm/already-consumed' });
    await assert.rejects(rpc(b, 'confirm', { ...current, choice: old.choice }), { code: 'private/conflict' });
  } finally { gate.resolve(); }
  const result = await winning;
  assert.equal(result.task.delivery, 'accepted');
  assert.equal(result.task.result, 'pending', '受理回执不能证明本轮已经开始');
  assert.equal(result.task.evidenceRef, undefined);
  assert.deepEqual(await rpc(a, 'confirm', current), result);
  assert.equal(state.sends.length, 1);
  const [{ device, bound, text }] = state.sends;
  assert.equal(device, b.deviceId);
  assert.deepEqual(bound.target, revised.target);
  assert.equal(bound.bindingDigest, current.bindingDigest);
  assert.equal(bound.choice.reasoningEffort, 'high');
  assert.equal(text, instruction);
});

test('H13 原卡在主机授权换代、策略修订变化或到期时不能发送', async t => {
  const { a, b, state, rpc, preview, policy } = await configured(t);
  state.grant++;
  await assert.rejects(rpc(a, 'confirm', decision(preview)), { code: 'permission/denied' });
  state.grant--;
  policy.policyRevision++;
  await assert.rejects(rpc(b, 'confirm', decision(preview)), { code: 'dsh/target-changed' });
  policy.policyRevision--;
  state.now = preview.expiresAt;
  await assert.rejects(rpc(a, 'confirm', decision(preview)), { code: 'confirm/expired' });
  assert.deepEqual(state.sends, []);
});

test('H14 原配置派发丢回执，换设备核实错号、受理、离线和恢复均只查原号', async t => {
  const { h, a, b, state, rpc, preview, run } = await configured(t);
  state.lost = true;
  const approved = decision(preview);
  const result = await rpc(a, 'confirm', approved);
  assert.equal(result.task.delivery, 'unknown');
  assert.equal(result.task.result, 'unknown');
  const { dispatchId, attemptId, sendRequestId } = state.sends[0].bound;
  h.turnOptions.dshSession = b;
  assert.deepEqual(await rpc(b, 'confirm', approved), result);
  await assert.rejects(rpc(b, 'inspect', { dispatchId, attemptId: 'wrong' }), { code: 'confirm/not-found' });
  assert.deepEqual(state.reads, []);
  async function retry(expected) {
    const before = state.reads.length;
    const r = await run('再提交一次吧');
    assert.equal(r.calls.length, 0);
    assert.match(r.terminal.text, expected);
    assert.deepEqual(state.reads.slice(before), [{ host: hostId, route: 'ordinary', schemaVersion: 1,
      dispatchId, attemptId, sendRequestId, sessionId: 's' }]);
    assert.equal(state.sends.length, 1);
    assert.equal(state.previews.length, 1);
    assert.deepEqual(h.trace.actions('execute'), []);
  }
  state.sessionId = 'other';
  await retry(/仍需核实.*未重新提交/);
  state.sessionId = 's';
  await retry(/已受理，执行结果待核实，未重新提交/);
  state.offline = true;
  await retry(/仍需核实.*未重新提交/);
  state.offline = false;
  state.proved = true;
  await retry(/已受理.*执行中.*未重新提交/);
});

test('H14 独立卡出站未回时断线重连，迟到丢回执、错请求号都不能再次派发', { timeout: 15_000 }, async t => {
  t.mock.method(CoordService.prototype, 'tick', () => {}); // Isolate manual recovery from periodic observation.
  const f = await loopback(t), a = await f.connect();
  const card = await f.detach(a), args = pendingDecision(f.threadId, card, true);
  const gate = Promise.withResolvers(), finished = Promise.withResolvers();
  const finish = f.ledger.coord.finish.bind(f.ledger.coord);
  t.mock.method(f.ledger.coord, 'finish', (...params) => { finish(...params); finished.resolve(params[1]); });
  f.host.holdSend = () => gate.promise;
  f.host.loseReceipt = true;
  const calls = f.model.calls.length;
  const retry = async client => {
    const turnId = await f.send(client, '再提交一次吧');
    assert.match((await f.terminal(client, turnId)).text, /仍需核实.*未重新提交/);
    assert.equal(f.model.calls.length, calls);
    assert.deepEqual(await f.pending(client), []);
    assert.equal(f.sends.length, 1);
  };
  let b;
  try {
    const claimed = await coord(a, 'bot/dispatch/decide', args);
    assert.equal(claimed.state, 'claimed');
    assert.equal(f.sends.length, 1);
    a.close();
    b = await f.connect();
    assert.deepEqual(await coord(b, 'bot/dispatch/decide', args), claimed);
    assert.equal((await b.rpc('bot/dispatch/decide', { ...args, operationId: 'op_second' })).ok, false);
    await retry(b);
    assert.deepEqual(f.reads, []);
  } finally { gate.resolve(); }
  assert.equal(await finished.promise, 'unknown');
  const [{ requestId, sessionId }] = f.sends;
  f.host.requestId = `bot_${'f'.repeat(32)}`;
  assert.notEqual(f.host.requestId, requestId);
  await retry(b);
  assert.deepEqual(f.reads, [{ requestId, sessionId }]);
  assert.deepEqual(f.creates, []);
});
