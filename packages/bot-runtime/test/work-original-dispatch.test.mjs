import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_WORK_ENTRY, BotError } from '@dsh-mobile/protocol';
import { BotLedger } from '../lib/ledger.js';
import { DispatchConfigService } from '../lib/dispatch-config-service.js';
import { handoffWork, workRequest } from '../lib/engine/work-handoff.js';
import { digestApproval } from '../lib/pending-action.js';
import { access } from './cet080-fixture.mjs';
import { defer, fixtureDir } from './fixture-cleanup.mjs';

const operation = () => `op_${randomBytes(16).toString('base64url')}`;
const choice = { provider: 'local', model: 'plain', effortMode: 'unsupported' };
const hostId = `h_${'1'.repeat(32)}`, sessionId = 'session_one', workspaceId = 'ws1';
const signal = new AbortController().signal;
const redo = '按原配置重新做一遍全国表。';
const user = text => ({ text, revision: 1, sourceKind: 'user', hasAttachments: false, isQuoteEnvelope: false });
const confirmArgs = p => ({ previewId: p.previewId, confirmId: p.confirmId, operationId: operation(),
  expectedRevision: p.revision, bindingDigest: p.bindingDigest, choice: p.choice, scope: 'session' });

async function fixture(t) {
  const clock = { now: Date.parse('2026-01-03T00:00:03Z') }, now = () => clock.now;
  const { context, offered, loginSessionId } = access();
  const { botId, accountId, nodeId, threadId } = context, owner = { botId, accountId, nodeId, threadId };
  Object.assign(context, { negotiatedCaps: [...offered, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_WORK_ENTRY],
    privateRecords: true, privateApproval: true, dispatchConfig: true, leaseExpiresAt: now() + 3_600_000, policyExpiresAt: now() + 3_600_000 });
  const session = { ...context, context, workOffer: [...context.negotiatedCaps], loginSessionId, loginAbsoluteExpiresAt: context.leaseExpiresAt,
    scope: { threadId, botGrantEpoch: 1, permissions: { dshDispatch: true } } };
  const ledger = new BotLedger(join(fixtureDir(t, 'original-dispatch-'), 'test.db'), { now });
  defer(t, () => ledger.close());
  ledger.threads.ensureMainThread(botId, accountId, now() - 10000);
  ledger.spaces.threadScope(botId, accountId, threadId);
  const hosts = [{ hostId, grantEpoch: 1 }], messages = new Map(), sends = [], opens = [], notices = [], inspections = [];
  const observation = { delivery: 'accepted', sessionId, runId: 'run_one', revision: 4, executionEnded: true, turnOutcome: 'completed',
    verification: 'matched', applied: choice, sessionBusy: false, boundConfigRevision: 'c'.repeat(64),
    actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 3, eventKind: 'assistant/message', choice }],
    files: [{ name: '表格.csv', seq: 8, index: 0 }] };
  const catalog = { catalogRevision: 'a'.repeat(64), configRevision: 'c'.repeat(64), selected: choice, origin: 'session',
    partial: false, busy: false, expiresAt: context.leaseExpiresAt,
    models: [{ provider: choice.provider, model: choice.model, name: 'Plain', effortSupport: 'unsupported', efforts: [] }] };
  const dsh = {
    supportsDispatchConfig: true, hostPolicyRevision: 8, authorizedHosts: () => hosts, canSee: (_, id) => id === hostId,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    async configCatalog(_, { target }) {
      return { grantEpoch: 1, switchRevision: 1, policyRevision: dsh.hostPolicyRevision, catalog: target.mode === 'create'
        ? { ...catalog, configRevision: 'b'.repeat(64), origin: 'host_default' } : structuredClone(catalog) };
    },
    async configOpen(_, args) { opens.push(args); return { sessionId, boundConfigRevision: 'c'.repeat(64) }; },
    async configSend(_, args) { sends.push(args); return { applied: choice, revision: 2 }; },
    async configInspect(_, host, route, args) {
      assert.equal(host, hostId); assert.equal(route, 'ordinary'); inspections.push(args);
      return { observedAt: now(), ...structuredClone(observation) };
    },
  };
  const create = () => {
    const service = new DispatchConfigService({ ledger, dsh, now,
      admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: context.policyExpiresAt } }) },
      readUserMessage: (_, turn, id) => id === `user:${turn}` ? messages.get(turn) : undefined,
      onDispatchPreview: notice => notices.push(notice),
    });
    defer(t, () => service.close());
    return service;
  };
  const service = create();
  const rpc = (method, args, instance = service) => instance.rpc(session, `bot/dispatch/${method}`, { schemaVersion: 1, threadId, ...args }, signal);
  const preview = id => ledger.dispatchConfig.getPreview(session, id).preview;
  const present = async (instruction, turn = randomUUID()) => {
    messages.set(turn, user(instruction));
    const opened = await service.presentVerified(session, { threadId }, turn, `user:${turn}`, {
      instruction, hostName: '电脑', workspaceName: '工作区', target: { hostId, workspaceId, mode: 'create', route: 'ordinary' },
    }, signal);
    return preview(opened.previewId);
  };
  const { dispatchId, attemptId } = await rpc('confirm', confirmArgs(await present('生成全国表', 'original')));
  await rpc('inspect', { dispatchId, attemptId });
  const original = service.originalDispatch(session, dispatchId);
  assert.equal(original?.attemptId, attemptId);
  const source = opts => service.originalWork(session, { check() {}, signal, ...opts });
  const begin = text => {
    const turnId = randomUUID();
    ledger.beginTurnIntent({ ...owner, turnId, requestId: randomUUID(), argsDigest: digestApproval({ text, threadId }), now: now() });
    return turnId;
  };
  const finish = (turnId, text) => {
    messages.set(turnId, user(text));
    ledger.markTurnDispatched(turnId, now());
    ledger.settleTurn(turnId, 'completed', {}, now());
  };
  const ask = async (text, opts) => {
    const turnId = begin(text), count = notices.length;
    const reply = await handoffWork(workRequest(text), owner, turnId, text, ledger.previousCompletedTurn(turnId), source(opts), now);
    finish(turnId, text);
    return { reply, turnId, card: notices.length === count ? undefined : preview(notices.at(-1).previewId) };
  };
  const propose = () => {
    const turnId = begin('要不要重新做？');
    const { grant, target } = source().inspect(workRequest(redo));
    finish(turnId, '要不要重新做？');
    return { ...owner, turnId, action: 'redo', targetId: target.id, revision: target.revision, sessionId,
      config: target.config, grant, limits: ['仅做报表'], expiresAt: now() + 1000 };
  };
  return { ask, rpc, source, original, present, propose, session, ledger, service, create, dsh, catalog, observation,
    sends, opens, notices, inspections, hosts, clock, messages };
}

for (const text of [redo, '还是刚才那个，继续改，只修重复订单。']) {
  test(`原会话与配置锁定，逐笔确认才产生独立尝试，重复确认不重发：${text}`, async t => {
    const f = await fixture(t), { card } = await f.ask(text);
    assert.deepEqual(card.target, { hostId, workspaceId, mode: 'continue', route: 'ordinary', sessionId });
    assert.deepEqual(card.choice, choice);
    assert.match(card.instruction, /生成全国表/);
    assert.match(card.instruction, text === redo ? /保留旧版/ : /只修重复订单/);
    assert.deepEqual([f.opens.length, f.sends.length, f.service.originalPreviews(f.session).length], [1, 1, 1]);
    for (const change of [{ pick: { provider: 'local', model: 'plain', choice } }, { targetRef: 't_1', optionsRevision: 1 }]) {
      await assert.rejects(f.rpc('revise', { previewId: card.previewId, expectedRevision: card.revision, operationId: operation(), ...change }),
        { code: 'confirm/mismatch' });
    }
    await assert.rejects(f.rpc('prepare', { originRef: card.originRef, originRevision: 2, operationId: operation(), targetRef: 't_1', optionsRevision: 1 }));
    const args = confirmArgs(card), result = await f.rpc('confirm', args);
    assert.equal(result.task.delivery, 'accepted');
    assert.notEqual(result.attemptId, f.original.attemptId);
    assert.notEqual(result.task.sendRequestId, f.original.sendRequestId);
    assert.equal((await f.rpc('confirm', args)).attemptId, result.attemptId);
    assert.equal(f.sends[1].text, card.instruction);
    assert.deepEqual([f.opens.length, f.sends.length], [1, 2]);
    assert.equal(f.ledger.dispatchConfig.getIntentByDispatch(f.session, f.original.dispatchId).result, 'succeeded');
    assert.ok(f.inspections.every(i => i.attemptId === f.original.attemptId && i.sendRequestId === f.original.sendRequestId));
  });
}

test('仅承接本人紧邻唯一提议，保留新旧限制，提议过期后不认领', async t => {
  const f = await fixture(t), proposal = f.propose();
  const { card } = await f.ask('嗯，不过别覆盖旧版。', { proposals: [proposal] });
  assert.match(card.instruction, /仅做报表/);
  assert.match(card.instruction, /别覆盖旧版/);
  assert.equal((await f.ask('可以。', { proposals: [proposal] })).card, undefined);
  const next = f.propose();
  assert.equal((await f.ask('可以。', { proposals: [next, next] })).card, undefined);
  const changed = f.propose();
  assert.equal((await f.ask('可以。', { proposals: [{ ...changed, revision: changed.revision + 1 }] })).card, undefined);
  f.clock.now = proposal.expiresAt;
  await assert.rejects(f.rpc('confirm', confirmArgs(card)));
  assert.equal(f.sends.length, 1);
});

test('仅打开指定的原预览，不取消同题其他卡，不执行或另建', async t => {
  const f = await fixture(t), other = await f.present('其他委托');
  const { card } = await f.ask(redo);
  assert.equal(f.service.originalPreviews(f.session).length, 2);
  const text = '只取消这张待确认的预览。';
  assert.equal((await f.ask(text)).card, undefined);
  assert.equal((await f.ask(text, { previewId: other.previewId })).card.previewId, other.previewId);
  await f.rpc('dismiss', { previewId: other.previewId, expectedRevision: other.revision, operationId: operation() });
  assert.equal((await f.ask(text, { previewId: other.previewId })).card, undefined);
  assert.equal((await f.ask(text)).card.previewId, card.previewId);
  assert.deepEqual([f.opens.length, f.sends.length], [1, 1]);
});

test('确认前重验授权、本人原文、已选配置、执行结果、原版本和重启丢失的证据', async t => {
  const f = await fixture(t), { card, turnId } = await f.ask(redo);
  const confirm = () => f.rpc('confirm', confirmArgs(card));
  for (const [record, key, bad] of [[f.hosts[0], 'grantEpoch', 2], [f.dsh, 'hostPolicyRevision', 9], [f.messages.get('original'), 'revision', 2],
    [f.messages.get(turnId), 'text', '替换后的请求'], [f.catalog, 'busy', true], [f.catalog, 'configRevision', 'e'.repeat(64)],
    [f.catalog, 'selected', { ...choice, model: 'changed' }], [f.observation, 'pendingInteraction', true],
    [f.observation, 'runId', 'run_two'], [f.observation, 'revision', 5], [f.observation, 'turnOutcome', 'failed']]) {
    const before = record[key]; record[key] = bad;
    await assert.rejects(confirm());
    if (before === undefined) delete record[key]; else record[key] = before;
  }
  const restarted = f.create();
  await assert.rejects(f.rpc('confirm', confirmArgs(card), restarted));
  assert.equal(restarted.originalPreviews(f.session).length, 0);
  assert.equal(f.ledger.dispatchConfig.getPreview(f.session, card.previewId).state, 'pending');
  assert.equal(f.sends.length, 1);
});

test('同版完整报告命中后重验，认领前失败留原卡，出站前失败不投递', async t => {
  const f = await fixture(t);
  let checks = 0, failAt = 2;
  const target = { id: 'file_1', revision: 7 };
  const files = { dispatchId: f.original.dispatchId, digest: 'a'.repeat(64), target, instruction: '仅修改副本，去除重复订单，原件保留。',
    report: { targetId: target.id, revision: target.revision, complete: true, duplicates: 2 },
    async recheck() { if (++checks === failAt) throw new BotError('private/stale'); } };
  const text = '看看表格有没有问题，有重复就帮我改。';
  for (const patch of [{ duplicates: 0 }, { complete: false }, { revision: 8 }]) {
    assert.equal((await f.ask(text, { files: { ...files, report: { ...files.report, ...patch } } })).card, undefined);
  }
  const { card } = await f.ask(text, { files });
  assert.equal(card.instruction, files.instruction);
  await assert.rejects(f.rpc('confirm', confirmArgs(card)));
  assert.equal(f.ledger.dispatchConfig.getPreview(f.session, card.previewId).state, 'pending');
  failAt = 4;
  const { task } = await f.rpc('confirm', confirmArgs(card));
  assert.deepEqual([checks, task.result, f.sends.length], [4, 'not_sent', 1]);
});

test('出站丢回执只能核实原请求，不能再次消费确认或沿原卡派发', async t => {
  const f = await fixture(t), { card } = await f.ask(redo);
  f.dsh.configSend = async (_, args) => { f.sends.push(args); throw new BotError('dsh/result-unknown'); };
  const args = confirmArgs(card), { task } = await f.rpc('confirm', args);
  assert.equal(task.delivery, 'unknown');
  await f.rpc('confirm', args);
  await assert.rejects(f.rpc('confirm', confirmArgs(card)));
  f.dsh.configInspect = async (_, _host, _route, request) => {
    f.inspections.push(request); throw new BotError('dsh/result-unknown');
  };
  await f.service.verifyDelivery(f.session, { threadId: f.session.scope.threadId }, task.dispatchId, task.attemptId, signal);
  assert.equal(f.inspections.at(-1).sendRequestId, task.sendRequestId);
  assert.deepEqual([f.sends.length, f.opens.length], [2, 1]);
});
