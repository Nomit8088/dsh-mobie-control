import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Memory } from '@mastra/memory';
import { BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, isBotPrivateChanged, parseBotPushEventRequest } from '@dsh-mobile/protocol';
import { BotNotificationPublisher } from '../lib/notifications.js';
import { PrivateGitlab } from '../lib/private-gitlab.js';
import { PrivateService } from '../lib/private-service.js';
import { setup } from './p2-engine-fixture.mjs';

const nodeId = 'bn_0123456789abcdef0123456789abcdef', botId = 'bot_notice', accountId = `acc_${'A'.repeat(22)}`;
const permissions = { connectors: true, schedules: true, search: false, browser: false };
const authEpoch = { account: 1, node: 1, botGrant: 1 };
const actor = { nodeId, botId, accountId, authEpoch, negotiated: ['gitlab'], permissions: () => permissions };

async function fixture(t, mode) {
  const state = { revision: 1, authorized: true, writes: 0 };
  const connections = {
    status: (_, name) => name === 'gitlab' ? { status: 'connected' } : undefined,
    listGitlabForTools: () => ({ revision: state.revision, instances: [{ instanceId: 'a'.repeat(32), alias: null, host: 'gitlab.example.org' }] }),
    gitlabComments: () => ({ async snapshot() { return { path: 'org/private', iid: 7, authorId: 123, visibility: 'private' }; },
      async post() { state.writes++; } }),
  };
  const privateGitlab = new PrivateGitlab(connections, randomBytes(32));
  const { f: { ledger }, engine, turn, scope } = await setup(t, { spaces: false, scopeOptions: { botId, accountId, permissions },
    engineOptions: { appConnections: connections, privateGitlab },
    turnOptions: { privateRecords: true, privateApproval: true, appConnectorActor: actor, assertAccess() {} } });
  // The default engine owner is synthetic and not a valid wire account for the publisher.
  const registration = { botId, operationId: 'op_notice', revision: 1 };
  ledger.beginPersonalOperation({ ...registration, schemaVersion: 1, platformId: 'platform_p7', nodeId, ownerAccountId: accountId,
    issuedAt: Date.now(), expiresAt: Date.now() + 60000, change: { type: 'upsert', displayName: 'Notice', avatar: null } }, registration.operationId);
  ledger.finishPersonalOperation({ ...registration, status: 'applied', error: null, descriptor: { botId, displayName: 'Notice', description: '',
    avatar: null, status: 'enabled', definitionRevision: 1, allowedModels: [], capabilityPacks: ['core'] } });
  ledger.setGrantStatus(botId, accountId, 'enabled', 1);
  engine.loadPersonalBot(ledger.listPersonalBotDefinitions().find(d => d.botId === botId));
  const policy = { policyRevision: 1, grants: [{ botId, accountId, grantEpoch: 1 }], nodeEpoch: 1,
    subjectEpochs: [{ accountId, accountStatus: 'active', authEpoch }] };
  const accountPolicy = { status: 'enabled', permissions };
  const admission = { nodeId, loadFreshPolicy: () => ({ ok: true }), checkAccountBotAccess: () => ({ allowed: state.authorized, policy, accountPolicy }),
    checkRuntimeAccess: session => ({ allowed: !session.denied, policy }), getAccountPolicy: () => accountPolicy };
  const peers = [];
  function connect() {
    const peer = { frames: [], closed: false, session: { nodeId, botId, accountId, authEpoch: { ...authEpoch }, scope: scope('main'),
      registrationId: 'reg', deviceId: 'phone', loginSessionId: 'login', context: { privateRecords: true, privateApproval: true,
        gitlabConnection: true, negotiatedCaps: [BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL] } } };
    peers.push(peer);
    return peer;
  }
  const gateway = [], delay = Promise.withResolvers();
  const publisher = mode === 'ws' ? undefined : new BotNotificationPublisher({ nodeId, admission,
    publishEvent: async request => {
      if (mode === 'late' && request.action === 'publish') await delay.promise;
      gateway.push(request);
      return { schemaVersion: 1, eventId: request.eventId, state: request.action === 'revoke' || mode === 'late' ? 'revoked' : 'recorded' };
    } });
  const service = new PrivateService({ ledger, admission, privateGitlab, appConnections: connections,
    privateChat: { accountIds: [accountId] }, coordPublisher: () => publisher,
    now: () => state.now ?? Date.now() }, { peers, visible: session => !session.hidden, send: (peer, frame) => {
      if (peer.blocked && frame.expiresAt) return false;
      peer.frames.push(frame);
      return true;
    } });
  t.after(() => { delay.resolve(); return service.close(); });
  const db = ledger.privateRecords;
  async function request() {
    const { threadId } = ledger.threads.createThread(botId, accountId, 'private title');
    const result = await turn(threadId, '给议题添加评论 private prompt', { plan: [['bot_gitlab_write', { request: { action: 'comment_issue', projectId: 'org/private', iid: 7,
      body: 'private comment body' } }]], onApproval: () => assert.fail('expected detached approval') });
    const [card] = db.records(scope(threadId), { schemaVersion: 1, threadId, filter: 'pending' }, () => true, 'peer').cards;
    assert.ok(card, JSON.stringify(result.terminal));
    return card;
  }
  async function erase(card, method) {
    const { threadId } = card.source;
    await engine[method](scope(threadId), threadId);
    assert.equal(db.visibility(card.turnId, card.confirmId), undefined);
    assert.throws(() => db.material(scope(threadId), card.confirmId), { code: 'confirm/not-found' });
    assert.ok(db.outbox().some(r => r.kind === 'closed' && r.confirmId === card.confirmId));
    service.tick();
    delay.resolve();
    await new Promise(resolve => setImmediate(resolve));
    service.tick();
  }
  return { state, db, connect, request, erase, service, gateway, engine, ledger, scope, policy };
}

test('upgrade isolation defers private notices and drain sees unacknowledged reports', async t => {
  let serving = false;
  const held = Promise.withResolvers();
  const row = { id: 'notice', botId, accountId, threadId: 'thread', kind: 'closed', confirmId: 'confirm', at: Date.now() };
  const privateRecords = { sweep: t.mock.fn(), pendingDetached: () => [], outbox: () => [row], visibility: () => {}, ack: t.mock.fn() };
  const service = new PrivateService({ ledger: { privateRecords }, admission: { nodeId }, canStartWork: () => serving,
    coordPublisher: () => ({ revokeTaskOnce: () => held.promise }) }, { peers: [] });
  service.tick();
  assert.equal(privateRecords.sweep.mock.callCount(), 0);
  assert.equal(service.hasActiveWork, false);
  serving = true;
  service.tick();
  serving = false;
  assert.equal(service.hasActiveWork, true);
  held.resolve();
  await service.close();
  assert.equal(service.hasActiveWork, false);
  assert.deepEqual(privateRecords.ack.mock.calls[0].arguments, [row.id]);
});

for (const method of ['clearThread', 'deleteThread']) {
  for (const scenario of ['rollback', 'queued', 'success', 'unknown', 'denied', 'epoch', 'revision', 'expired']) {
    test(`R2b ${method} notification sweep during erase: ${scenario}`, async t => {
      const h = await fixture(t, 'ws');
      const peer = h.connect(), card = await h.request();
      const { confirmId, turnId, toolCallId, argsDigest, source: { threadId } } = card;
      const scope = h.scope(threadId);
      const ctx = { scope, actor, signal: new AbortController().signal, assertAccess() {} };
      const topic = { schemaVersion: 1, threadId, confirmId };
      const decision = { ...topic, turnId, toolCallId, argsDigest, expectedRevision: card.revision,
        operationId: `op_${randomBytes(16).toString('base64url')}`, decision: { approved: false } };
      const before = h.db.material(scope, confirmId);
      const preview = await h.engine.privateDetails(ctx, topic);
      assert.ok(preview.complete && preview.details.some(d => d.value === 'private comment body'));
      const notices = () => peer.frames.filter(f => f.pushEventId);
      const history = () => h.ledger.threads.searchHistory({ botId, accountId, threadId, query: 'prompt' });
      h.state.now = Date.now();
      if (scenario !== 'queued') h.service.tick();
      const initial = notices();
      assert.equal(initial.length, scenario === 'queued' ? 0 : 1);
      const tick = () => { h.state.now += 1200; h.service.tick(); };
      const original = Memory.prototype.deleteThread;
      t.mock.method(Memory.prototype, 'deleteThread', async function (id) {
        assert.equal(id, threadId);
        assert.ok(h.ledger.coord.erasing(botId, accountId, id));
        await assert.rejects(h.engine.privateDetails(ctx, topic), { code: 'confirm/not-found' });
        if (scenario === 'denied') h.state.authorized = false;
        if (scenario === 'epoch') h.policy.grants[0].grantEpoch++;
        if (scenario === 'revision') h.state.revision++;
        if (scenario === 'expired') h.state.now = card.expiresAt;
        tick();
        if (scenario === 'success') return original.call(this, id);
        if (scenario === 'unknown') return; // Store reports success but still contains the topic.
        throw new Error('before deleting messages');
      });
      const erase = h.engine[method](scope, threadId);
      if (scenario === 'success') await erase;
      else await assert.rejects(erase, scenario === 'unknown' ? { code: 'turn/busy' } : /before deleting messages/);
      assert.equal(h.state.writes, 0);
      // A later valid policy cannot undo a real loss observed inside the erase window.
      h.state.authorized = true;
      h.state.revision = 1;
      h.policy.grants[0].grantEpoch = 1;
      const during = notices();
      tick(); tick();
      if (scenario === 'unknown') {
        assert.ok(h.ledger.coord.erasing(botId, accountId, threadId));
        assert.deepEqual(history(), []);
        assert.deepEqual(notices(), initial);
        await assert.rejects(h.engine.decidePrivate(ctx, { ...decision, decision: { approved: true, grantScope: 'once' } }), { code: 'confirm/not-found' });
        assert.equal(h.state.writes, 0);
        return;
      }
      assert.equal(h.ledger.coord.erasing(botId, accountId, threadId), false);
      if (scenario === 'success') {
        assert.deepEqual(history(), []);
        assert.equal(h.db.card(scope, confirmId), undefined);
        assert.deepEqual(during, initial);
        assert.deepEqual(notices().map(f => [f.pushEventId, !!f.expiresAt]), [[initial[0].pushEventId, true], [initial[0].pushEventId, false]]);
        return;
      }
      assert.equal(history().length, 1);
      if (scenario === 'rollback' || scenario === 'queued') {
        assert.deepEqual(h.db.material(scope, confirmId), before);
        assert.deepEqual(await h.engine.privateDetails(ctx, topic), preview);
        assert.deepEqual(during, initial);
        assert.deepEqual(notices().map(f => f.id), [confirmId]);
        assert.ok(notices()[0].expiresAt);
        assert.equal((await h.engine.decidePrivate(ctx, decision)).card.decision, 'declined');
      } else {
        const retired = h.db.material(scope, confirmId);
        assert.equal(retired.card.decision, scenario === 'expired' ? 'expired' : 'revoked');
        assert.equal(retired.sealed, undefined);
      }
      assert.equal(h.state.writes, 0);
    });
  }
}

for (const mode of ['ws', 'late', 'dual']) for (const method of ['clearThread', 'deleteThread']) {
  test(`R4 ${mode} ${method} revokes only the delivered event after removing the card`, async t => {
    const h = await fixture(t, mode);
    const recipient = h.connect(), other = h.connect();
    other.session.hidden = true;
    const card = await h.request(), survivor = await h.request();
    h.service.tick();
    const openings = recipient.frames.filter(f => f.pushEventId && f.expiresAt);
    assert.equal(openings.length, 2);
    const request = openings.find(f => f.id === card.confirmId);
    const newcomer = h.connect();
    other.session.hidden = false;
    await h.erase(card, method);
    assert.ok(h.db.visibility(survivor.turnId, survivor.confirmId));
    assert.deepEqual(other.frames, []);
    assert.deepEqual(newcomer.frames, []);
    assert.deepEqual(h.gateway.map(r => r.action), mode === 'ws' ? [] : mode === 'late' ? ['revoke', 'publish', 'publish'] : ['publish', 'publish', 'revoke']);
    for (const r of h.gateway) {
      assert.deepEqual(parseBotPushEventRequest(r), r);
      if (r.action === 'revoke' || r.confirmId === card.confirmId) assert.equal(r.eventId, request.pushEventId);
    }
    assert.doesNotMatch(JSON.stringify([recipient.frames, h.gateway, h.db.outbox()]), /private (prompt|comment|title)|org\/private/);
    const revokes = recipient.frames.filter(f => f.pushEventId && !f.expiresAt);
    assert.equal(revokes.length, 1);
    assert.ok(isBotPrivateChanged(revokes[0]));
    assert.deepEqual(revokes[0], { t: 'bot/private/changed', schemaVersion: 1, kind: 'card', threadId: card.source.threadId,
      id: card.confirmId, revision: card.revision + 1, pushEventId: request.pushEventId });
  });
}

test('R4 closed notices never broaden the audience on session reuse, missing negotiation or revoked access', async t => {
  const h = await fixture(t, 'ws');
  const changes = [p => { p.closed = true; }, p => { p.session = { ...p.session }; }, p => { p.session.denied = true; },
    p => { p.session.hidden = true; }, p => { p.session.loginSessionId = 'replacement'; }, p => { p.session.deviceId = 'replacement'; },
    p => { p.session.accountId = 'other'; }, p => { p.session.botId = 'other'; }, p => { p.session.nodeId = 'other'; },
    p => { p.session.authEpoch.botGrant++; }, p => { p.session.context.negotiatedCaps.pop(); }, p => { p.session.context.gitlabConnection = false; }];
  const blocked = changes.map(() => h.connect());
  const card = await h.request();
  h.service.tick();
  blocked.forEach((peer, i) => {
    assert.ok(peer.frames.some(frame => frame.expiresAt));
    peer.frames.length = 0;
    changes[i](peer);
  });
  await h.erase(card, 'clearThread');
  for (const peer of blocked) assert.deepEqual(peer.frames, []);
});

test('R4 a recycled connection cannot recover old delivery evidence by switching back', async t => {
  const h = await fixture(t, 'ws');
  const peer = h.connect(), card = await h.request();
  h.service.tick();
  assert.ok(peer.frames.some(frame => frame.expiresAt));
  peer.frames.length = 0;
  peer.session.loginSessionId = 'other';
  h.state.now = Date.now() + 1500;
  h.service.tick();
  peer.session.loginSessionId = 'login';
  await h.erase(card, 'clearThread');
  assert.deepEqual(peer.frames, []);
});

test('R4 a transport that refused the request cannot receive its deleted coordinates', async t => {
  const h = await fixture(t, 'ws');
  const peer = h.connect(), card = await h.request();
  peer.blocked = true;
  h.service.tick();
  assert.equal(peer.frames.some(frame => frame.pushEventId), false);
  peer.frames.length = 0;
  peer.blocked = false;
  await h.erase(card, 'clearThread');
  assert.deepEqual(peer.frames, []);
});

for (const key of ['authorized', 'revision', 'expired']) test(`R4 deleted coordinates are withheld (${key})`, async t => {
  const h = await fixture(t, 'ws');
  const peer = h.connect(), card = await h.request();
  h.service.tick();
  assert.ok(peer.frames.some(frame => frame.expiresAt));
  peer.frames.length = 0;
  if (key === 'expired') h.state.now = card.expiresAt;
  else h.state[key] = key === 'revision' ? 2 : false;
  await h.erase(card, 'deleteThread');
  assert.deepEqual(peer.frames, []);
});
