import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { BotAdmissionController, BotLedger, BotWssServer, MastraEngine, generateBotEd25519KeyPair,
  nodeSha256Hex, projectUserBotDescriptor, signBotEnvelope } from '../lib/index.js';
import { loadBotRuntimeConfig } from '../lib/config.js';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';
import { discover, hostId } from './cet090-fixture.mjs';
import { caps, end, rpc } from './cet090-trace-loop.mjs';
import { removeEngineFixtureDir } from './engine-fixture-cleanup.mjs';
import { scriptedModel } from './p2-engine-fixture.mjs';
import { coord, decision } from './p4-fixture.mjs';
import { appClientFor, connectWs } from './p456-transport-fixture.mjs';
import { botKid, botTrustState } from './trust-helper.mjs';

const offer = [...caps, p.BOT_CAP_PENDING_DISPATCH, p.BOT_CAP_TASK_PUSH, p.BOT_CAP_WORK_ENTRY];
const id = prefix => `${prefix}_${randomBytes(16).toString('base64url')}`;
const nodeId = `bn_${'1'.repeat(32)}`, platformId = 'plat_recovery', platformOrigin = 'https://platform.example.org';
const modelId = 'mock/p7-engine', authEpoch = { node: 1, account: 1, registration: 1, botGrant: 1 };
const bots = ['bot_a', 'bot_b'];
const decide = 'bot/dispatch/decide';
const watch = (peer, threadId) => coord(peer, 'bot/coord/watch', { threadId, enabled: true });
const pending = async (peer, threadId) => (await coord(peer, 'bot/dispatch/pending', { threadId })).items;
const lookup = threadId => ({ schemaVersion: 1, threadId, requestId: randomUUID(), timeZone: 'UTC', query: { need: 'status' } });

function signedAccount(now) {
  const expiresAt = now + 3_600_000, accountId = id('acc');
  const gateway = generateBotEd25519KeyPair(), nodeKeyPair = generateBotEd25519KeyPair();
  const keyset = botTrustState(platformId, gateway.publicKeyB64Url, now).keyset;
  const sign = (purpose, payload) => signBotEnvelope({ schemaVersion: 1, purpose, issuer: platformId,
    audience: { kind: 'bot-node', nodeId }, kid: botKid(gateway.publicKeyB64Url),
    payload: { schemaVersion: 1, nodeId, issuedAt: now - 1000, expiresAt, ...payload } }, gateway.privateKey);
  // Each registration uses its own key on both Bots. Only the leases change on restart.
  const subjects = Array.from({ length: 2 }, () => {
    const deviceKey = generateBotEd25519KeyPair(), loginSessionId = id('ls');
    const phone = { nodeId, accountId, deviceId: `d_${randomBytes(16).toString('hex')}`,
      registrationId: id('reg'), deviceKeyFingerprint: deviceKey.fingerprint };
    return bots.map(botId => ({ deviceKey, loginSessionId, identity: { ...phone, botId } }));
  }).flat();
  const policy = sign('bot-policy', {
    policyRevision: 1, nodeEpoch: 1, nodeStatus: 'enabled', nodeApproval: 'approved', revokedLoginSessions: [],
    bots: bots.map(botId => ({ botId, status: 'enabled', definitionRevision: 1, allowedModels: [modelId], capabilityPacks: ['core'] })),
    accountPolicies: [{ accountId, policyRevision: 1, status: 'enabled', allowedModels: [modelId], defaultModel: modelId,
      quotas: p.DEFAULT_BOT_ACCOUNT_QUOTAS, permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
      dshHosts: [{ hostId, displayName: 'Demo', displayAlias: null, grantEpoch: 1,
        tailnetEndpoint: 'wss://demo.ts.net:3780/mobile/bot-v1', tlsSpkiSha256B64: 'A'.repeat(43) }] }],
    grants: bots.map(botId => ({ botId, accountId, role: 'user', grantEpoch: 1, status: 'enabled' })),
    subjectEpochs: subjects.map(({ identity, deviceKey }) => ({ ...identity, devicePublicKey: deviceKey.publicKeyB64Url,
      accountStatus: 'active', registrationStatus: 'enabled', registrationApproval: 'approved', authEpoch })),
  });
  async function connect(url, cleanup, { identity, deviceKey, loginSessionId }) {
    const leaseId = id('lease');
    const signedLease = sign('bot-lease', { ...identity, leaseId, authEpoch, loginSessionId,
      policyRevision: 1, loginAbsoluteExpiresAt: expiresAt + 3_600_000 });
    const binding = { ...identity, schemaVersion: 1, platformId, platformOrigin, leaseId, expiresAt,
      bindingId: p.computeBotBindingId({ ...identity, platformId, platformOrigin }, nodeSha256Hex),
      transport: 'public-wss', socketUrl: 'wss://bots.example.org/bot/v1', tlsSpkiSha256B64: null,
      nodePublicKey: nodeKeyPair.publicKeyB64Url, nodeKeyFingerprint: nodeKeyPair.fingerprint, definitionRevision: 1, grantEpoch: 1 };
    const peer = connectWs(url);
    cleanup.defer(() => peer.close());
    await peer.waitOpen();
    const accepted = await peer.handshake(appClientFor({ binding, signedLease, deviceKey, now }), offer);
    assert.equal(accepted.t, 'bot/accepted', accepted.code);
    const { context } = accepted;
    for (const key of ['botId', 'accountId', 'registrationId', 'deviceId', 'leaseId', 'bindingId']) assert.equal(context[key], binding[key]);
    assert.equal(context.pendingDispatch, true);
    return Object.assign(peer, { context, threadId: context.threadId });
  }
  return { nodeKeyPair, accountId, keyset, policy, subjects, connect };
}

function seed(ledger, accountId, now) {
  for (const botId of bots) {
    const operationId = id('op');
    const def = ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
      operationId, revision: 1, issuedAt: now, expiresAt: now + 60_000, change: { type: 'upsert', displayName: botId, avatar: null } }, 'fixture');
    ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: 'applied', error: null,
      descriptor: projectUserBotDescriptor(def, [modelId], ['core']) });
    ledger.setDshDispatchEnabled(botId, accountId, true);
    const item = ledger.coord.start({ nodeId, botId, accountId, threadId: p.botMainThreadId(botId, accountId), spaceId: '', route: 'ordinary',
      sourceMessageId: randomUUID(), requestId: randomUUID(), auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
        grantEpoch: 1, switchRevision: ledger.getDshDispatchSettings(botId, accountId).revision, hostId, sessionId: 's' } },
      { revision: 0, kind: 'progress', delivery: 'accepted', at: now - 200, summary: '受理' }, { title: `月结 ${botId}`, maxPerBot: 100 });
    ledger.coord.append(item, { at: now - 100, revision: 1, runId: 'run', kind: 'closed', summary: '本轮结束', ended: true,
      observation: { kind: 'turn_end', sourceId: 'obs', revision: 1, verifiedAt: now } });
  }
}

test('H18 双手机双 Bot 签名私聊，整体停用和同库恢复保留待确认与原号', async t => {
  const now = Date.now(), { nodeKeyPair, accountId, keyset, policy, subjects, connect } = signedAccount(now);
  const dataDir = mkdtempSync(join(tmpdir(), 'bot-read-recovery-'));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => removeEngineFixtureDir(dataDir));
  const sends = [], observations = [], unexpected = [];
  async function boot({ off = false, initial = false } = {}) {
    const resources = new AsyncDisposableStack();
    cleanup.defer(() => resources.disposeAsync());
    const path = join(dataDir, 'node.json');
    writeFileSync(path, JSON.stringify({ nodeId, platformId, platformOrigin, dataDir, listenPort: 0,
      models: [{ id: modelId, inputModalities: ['text'] }], providers: { mock: { providerId: 'mock', api: 'chat' } },
      memory: { autoExtract: false }, dshDispatch: { pendingDispatch: true },
      ...(off && { readToolTrial: { enabled: false } }) }));
    const config = loadBotRuntimeConfig(path), ledger = new BotLedger(join(dataDir, 'ledger.sqlite'));
    resources.defer(() => ledger.close());
    if (initial) seed(ledger, accountId, now);
    ledger.reconcileCrashedTurns(now);
    const admission = new BotAdmissionController({ config, nodeKeyPair, ledger, getKeyset: () => keyset, getSignedPolicy: () => policy,
      getTime: () => ({ now, lastTrustedNow: now, trusted: true }), getNodeCapabilities: () => ({
        webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true }) });
    const block = async () => { unexpected.push('external'); throw new Error('unexpected external call'); };
    const dshDispatch = new BotDshDispatch({ admission, ledger, nodeKeyPair, dial: block, issueLease: block });
    resources.defer(() => dshDispatch.close());
    dshDispatch.withHost = async (session, target, revision, signal, run) => {
      signal.throwIfAborted();
      assert.equal(target.hostId, hostId);
      return run({ observe: true, async request(method, args) {
        const original = { botId: session.botId, sessionId: args.sessionId, requestId: args.requestId };
        switch (method) {
          case 'workspace/list': return { items: [{ workspaceId: 'ws', title: 'Cetus', path: '/private/demo' }] };
          case 'session/list/page': return { items: [{ workspaceId: 'ws', sessionId: 's1', title: '首页', running: false }], hasMore: false, total: 1 };
          case 'pending/snapshot': return { items: [] };
          case 'session/send': sends.push(original); throw new p.BotError('dsh/result-unknown');
          case 'coord/observe': observations.push(original); throw new p.BotError('dsh/host-offline');
          default: unexpected.push(method); assert.fail(method);
        }
      } });
    };
    const model = scriptedModel(), diagnostics = [];
    const engine = new MastraEngine({ config, ledger, dshDispatch, now: () => now, modelResolver: () => model,
      onTurnDiagnostics: value => diagnostics.push(value) });
    resources.defer(() => engine.stop());
    await engine.start();
    const server = new BotWssServer({ admission, engine, ledger, dshDispatch, privateChat: config.privateChat,
      sandbox: {}, host: '127.0.0.1', port: 0, now: () => now });
    resources.defer(() => server.close());
    const { url } = await server.listen();
    const peers = await Promise.all(subjects.map(subject => connect(url, resources, subject)));
    assert.equal(new Set(peers.map(peer => peer.context.bindingId)).size, 4);
    async function turn(peer, threadId, text, plan = [], workContext) {
      model.plan = plan;
      const { turnId } = await rpc(peer, 'bot/turn/send', { requestId: randomUUID(), threadId, text, workContext });
      return end(peer, turnId);
    }
    return { peers, ledger, model, turn, diagnostics, close: () => resources.disposeAsync() };
  }

  async function probe(node, off, disabledBot) {
    for (const peer of node.peers) {
      const { threadId, context } = peer, active = !off && context.botId !== disabledBot;
      assert.equal(p.acceptsBotWork(offer, context), active, context.botId);
      assert.equal(context.negotiatedCaps.includes(p.BOT_CAP_WORK_LOOKUP), active);
      assert.equal(context.negotiatedCaps.includes(p.BOT_CAP_WORK_ENTRY), active);
      assert.equal(p.acceptsBotToolTrace(offer, context), !off);
      assert.equal(context.negotiatedCaps.includes(p.BOT_CAP_TOOL_TRACE), !off);
      const start = node.model.calls.length;
      if (active) {
        const view = await rpc(peer, 'bot/work/lookup', lookup(threadId));
        assert.equal(view.items.length, 1);
        assert.ok(view.items[0].label.includes(`月结 ${context.botId}`));
        const foreign = node.peers.find(other => other.context.botId !== context.botId);
        assert.equal((await peer.rpc('bot/work/lookup', lookup(foreign.threadId))).ok, false);
      } else {
        assert.equal((await peer.rpc('bot/work/lookup', lookup(threadId))).error.code, 'capability/unavailable');
        assert.equal((await peer.rpc('bot/turn/send', { threadId, text: '查询', requestId: randomUUID(),
          workContext: { timeZone: 'UTC' } })).error.code, 'capability/unavailable');
      }
      assert.equal(node.model.calls.length, start);
      const frame = await node.turn(peer, threadId, '月结弄好了没？', active ? [[p.BOT_WORK_READ, { need: 'status', hint: '月结' }]] : [],
        active ? { timeZone: 'UTC' } : undefined);
      const { tools } = node.model.calls[start];
      assert.equal(tools.includes(p.BOT_WORK_READ), active);
      assert.equal(node.diagnostics.at(-1).routing.routingMode === 'read-only', active);
      const trace = { schemaVersion: 1, threadId, turnId: frame.turnId };
      if (active) {
        assert.ok(tools.includes(discover) && !tools.includes('bot_dsh_dispatch'));
        assert.ok(frame.text.includes(`月结 ${context.botId}`));
        const detail = await rpc(peer, 'bot/private/toolTrace', trace);
        assert.deepEqual([detail.modelRequests, detail.businessCalls], [2, 1]);
        assert.equal(node.model.calls.length - start, 2);
        const otherPhone = node.peers.find(other => other !== peer && other.context.botId === context.botId);
        assert.equal((await rpc(otherPhone, 'bot/private/toolTrace', trace)).state, 'unavailable');
      } else if (off) {
        assert.equal((await peer.rpc('bot/private/toolTrace', trace)).error.code, 'capability/unavailable');
      }
    }
  }

  const first = await boot({ initial: true }), [owner] = first.peers;
  await t.test('缺省配置下四个绑定都可快查并调用只读工具', () => probe(first, false));
  const settings = node => bots.map(botId => node.ledger.getDshDispatchSettings(botId, accountId));
  const originalSettings = settings(first);
  async function detach(title) {
    const { threadId } = (await rpc(owner, 'bot/thread/create', { title })).thread;
    await watch(owner, threadId);
    const frame = await first.turn(owner, threadId, '帮我把 Cetus 首页改好', [['bot_dsh_dispatch', {
      action: 'send_to_session', sessionId: 's1', hostId, instruction: '修复首页' }]], { timeZone: 'UTC' });
    const cards = await pending(owner, threadId);
    assert.equal(cards.length, 1, frame.text);
    assert.equal(cards[0].turnId, frame.turnId);
    return { threadId, card: cards[0] };
  }
  const waiting = await detach('待定'), lost = await detach('核对');
  const args = decision(lost.threadId, lost.card, true, 'op_first');
  assert.equal(sends.length, 0);
  const claimed = await coord(owner, decide, args);
  assert.equal(claimed.state, 'claimed');
  assert.equal(sends.length, 1);
  assert.ok(sends[0].requestId && sends[0].sessionId === 's1' && sends[0].botId === bots[0]);
  const list = peer => coord(peer, 'bot/coord/list', { threadId: lost.threadId });
  const { goalId } = (await list(owner)).goals[0];
  const item = async peer => (await coord(peer, 'bot/coord/get', { threadId: lost.threadId, goalId })).items[0];
  assert.equal((await item(owner)).delivery, 'unknown');
  await first.close();

  for (const off of [true, false]) {
    const node = await boot({ off });
    const [a, b, otherPhone] = node.peers;
    assert.deepEqual(settings(node), originalSettings);
    assert.deepEqual(node.peers.map(peer => peer.context.bindingId), first.peers.map(peer => peer.context.bindingId));
    await t.test(off ? '仅设置 enabled=false 整体关闭，保留普通聊天' : '移除配置后四个绑定在原库恢复', () => probe(node, off));
    assert.equal((await b.rpc(decide, decision(b.threadId, waiting.card, true, 'op_foreign'))).ok, false);
    assert.equal((await b.rpc('bot/coord/get', { threadId: b.threadId, goalId })).ok, false);
    assert.deepEqual(await pending(b, b.threadId), []);
    await watch(a, waiting.threadId);
    assert.deepEqual(await pending(a, waiting.threadId), [waiting.card]);
    const stale = decision(waiting.threadId, { ...waiting.card, revision: waiting.card.revision + 1 }, true, 'op_stale');
    assert.equal((await a.rpc(decide, stale)).ok, false);
    await watch(a, lost.threadId);
    assert.deepEqual((await list(a)).goals.map(goal => goal.goalId), [goalId]);
    assert.deepEqual(await coord(a, decide, args), claimed);
    assert.equal((await a.rpc(decide, { ...args, operationId: 'op_duplicate' })).ok, false);
    const before = node.model.calls.length, observed = observations.length;
    for (const peer of [a, otherPhone]) {
      const reply = await node.turn(peer, lost.threadId, '再提交一次吧');
      assert.match(reply.text, /仍需核实.*未重新提交/);
    }
    assert.equal(node.model.calls.length, before);
    assert.deepEqual(await pending(a, lost.threadId), []);
    const current = await item(a);
    assert.deepEqual([current.delivery, current.execution], ['unknown', 'unknown']);
    assert.ok(observations.length > observed);
    assert.equal(sends.length, 1);
    await watch(a, waiting.threadId);
    assert.deepEqual(await pending(a, waiting.threadId), [waiting.card]);
    if (!off) {
      const deny = decision(waiting.threadId, waiting.card, false, 'op_decline');
      const denied = await coord(a, decide, deny);
      assert.equal(denied.state, 'denied');
      assert.deepEqual(await coord(a, decide, deny), denied);
      assert.deepEqual(await pending(a, waiting.threadId), []);
      assert.equal((await a.rpc(decide, decision(waiting.threadId, waiting.card, true, 'op_late'))).ok, false);
      node.ledger.setDshDispatchEnabled(bots[1], accountId, false);
    }
    await node.close();
  }
  const restricted = await boot();
  await t.test('同账号只关闭 B 的电脑连接，两台手机均仅能查 A', () => probe(restricted, false, bots[1]));
  await restricted.close();
  for (const observed of observations) assert.deepEqual(observed, sends[0]);
  assert.equal(sends.length, 1);
  assert.deepEqual(unexpected, []);
  t.diagnostic(`同库重启后旧卡已拒绝，模拟主机收到 ${sends.length} 次投递，${observations.length} 次查证均匹配原请求和会话，回执仍未知`);
});
