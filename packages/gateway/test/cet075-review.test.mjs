import assert from 'node:assert/strict';
import { createPublicKey, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  BOT_LOCAL_REVIEW_TTL_MS, BOT_NODE_IDENTITY_HEADER, BOT_NODE_POLL_HEADER, BOT_NODE_PROOF_HEADER,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS, PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, PLATFORM_BOT_NODE_CONTROL_PATH, PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH, PLATFORM_BOT_NODE_REVIEW_STATUS_PATH, PLATFORM_TRUST_KEYS_PATH,
  bootstrapTrust, botCanonicalJson, botNodeControlAckDigestBytes, botNodeHttpProofSigningBytes,
  parseBotNodeControlPollResponse, trustEffectiveKeyset, verifyBotSigned,
} from '@dsh-mobile/protocol';
import { BOT_REVIEW_TABLES, BOT_TASK_SCHEMA } from '../src/platform-bot-schema.ts';
import { platformId, sha256 } from '../src/platform-common.ts';
import { platformServices } from '../src/platform-server.ts';
import { ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { upgradeFixture } from './upgrade-fixture.mjs';

const key = `lr_${'a'.repeat(32)}`;
const second = `lr_${'b'.repeat(32)}`;
const model = { key, name: 'Review A', version: '1.0', ready: true };
const chat = { id: 'demo/chat', source: 'config', inputModalities: ['text'] };
const caps = { webSearch: true, webRead: true, browser: false, schedules: false, googleConnector: false, computer: true };
const encode = value => Buffer.from(botCanonicalJson(value)).toString('base64url');
const ok = (response, status = 200) => { assert.equal(response.status, status, response.text); return response.json; };
const error = (response, expected) => assert.equal(response.json?.error, expected, response.text);

async function fixture(t) {
  let now = 1_800_000_000_000;
  const clock = { wall: () => now, monotonic: () => now };
  const f = await upgradeFixture({ clock });
  t.after(f.close);
  const { admin, send, nodeId, nodeKey, issuer } = f;
  const path = `/api/v1/admin/bot-nodes/${nodeId}/review`;
  const accountId = f.db.prepare("SELECT account_id FROM platform_users WHERE username='admin'").get().account_id;
  const publicKey = createPublicKey(nodeKey).export({ format: 'jwk' }).x;
  const kid = ed25519Fingerprint(publicKey);
  const trust = bootstrapTrust(ok(await send(PLATFORM_TRUST_KEYS_PATH)), { issuer, verify: verifyEd25519 });
  assert.ok(trust.ok);
  async function request(route, body, modify) {
    const identity = { nodeId, publicKey: route === PLATFORM_BOT_NODE_REGISTER_PATH ? publicKey : null };
    const response = await send(PLATFORM_BOT_NODE_CHALLENGES_PATH, { path: route, ...identity, bodyDigest: sha256(botCanonicalJson(body)) });
    if (response.status !== 201) return response;
    const challenge = response.json;
    const unsigned = { schemaVersion: 1, purpose: 'bot-node-http-proof', issuer: nodeId, audience: challenge.audience,
      kid, payload: { schemaVersion: 1, challenge, keyFingerprint: kid } };
    const proof = { ...unsigned, signature: sign(null, botNodeHttpProofSigningBytes(unsigned), nodeKey).toString('base64url') };
    const poll = route === PLATFORM_BOT_NODE_CONTROL_PATH;
    const headers = { [BOT_NODE_IDENTITY_HEADER]: encode(identity), [BOT_NODE_PROOF_HEADER]: encode(proof),
      ...(poll ? { [BOT_NODE_POLL_HEADER]: encode(body) } : {}) };
    return modify ? modify(headers, challenge) : send(route, poll ? undefined : body, headers);
  }
  const register = () => request(PLATFORM_BOT_NODE_REGISTER_PATH, { schemaVersion: 1, nodeId, publicKey, displayName: 'Review Node',
    transport: 'public-wss', endpoint: 'wss://bots.example.org/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '1.0.0' });
  const catalog = (reportRevision, capabilities = { ...caps, localReview: true }, models = [chat]) =>
    request(PLATFORM_BOT_NODE_REPORT_PATH, { schemaVersion: 1, reportRevision, capabilities, models });
  const policy = (account = accountId, expectedRevision = 0, options = {}) => admin(`/api/v1/admin/bot-accounts/${account}`, {
    nodeId, expectedRevision, status: 'enabled', canCreate: true, limit: 2, permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, computer: true },
    allowedModels: [chat.id], defaultModel: chat.id, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, ...options,
  });
  const sample = (options = {}) => ({ schemaVersion: 1, nodeEpoch: 2, sampledAt: now, state: 'ready', stage: 'shadow',
    engine: 'ollama', models: [model, { ...model, key: second, version: '2.0' }], latencyMs: 10,
    stats: { calls: 12, manual: 2, timeouts: 1 }, ...options });
  const report = options => request(PLATFORM_BOT_NODE_REVIEW_STATUS_PATH, sample(options));
  const read = async () => ok(await admin(path));
  const change = (expectedRevision = 0, options = {}) => ({ expectedRevision, enabled: true, reviewerKey: key, accountIds: [accountId], ...options });
  const save = (revision, options) => admin(path, change(revision, options));
  const poll = async (reconcileOperationIds = []) => {
    const result = parseBotNodeControlPollResponse(ok(await request(PLATFORM_BOT_NODE_CONTROL_PATH,
      { afterCursor: 0, reconcileOperationIds, waitMs: 0 })));
    assert.ok(result);
    const [delivery] = result.deliveries;
    if (delivery?.snapshot) {
      const time = { now, trusted: true, lastTrustedNow: now };
      assert.ok(verifyBotSigned(delivery.snapshot, { purpose: 'bot-policy', issuer, audience: { kind: 'bot-node', nodeId },
        time, keyset: trustEffectiveKeyset(trust.value, time), verify: verifyEd25519 }).ok);
    }
    return { ...result, delivery };
  };
  const ack = async (d, status = 'applied') => {
    const fields = { operationId: d.operationId, status, resultRevision: status === 'applied' ? d.desiredRevision : null,
      controlCursor: d.cursor, error: status === 'failed' ? 'apply-failed' : null };
    return ok(await request(PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, { ...fields,
      resultDigest: sha256(botNodeControlAckDigestBytes(nodeId, d.desiredRevision, fields)) }));
  };
  const drain = async () => {
    const deliveries = [];
    for (let i = 0; i < 15; i++) {
      const { delivery } = await poll();
      if (!delivery) return deliveries;
      deliveries.push(delivery);
      await ack(delivery);
    }
    assert.fail('control outbox did not drain');
  };
  const start = async () => { ok(await catalog(1)); ok(await policy()); ok(await report()); await drain(); };
  return { ...f, accountId, path, request, register, catalog, policy, sample, report, read, change, save, poll, ack, drain, start,
    clock, tick: (ms = 1) => { now += ms; } };
}

test('review status is node-bound, exact, idempotent and independent of control freshness', async t => {
  const f = await fixture(t);
  const route = PLATFORM_BOT_NODE_REVIEW_STATUS_PATH;
  const initial = await f.read();
  assert.equal(initial.supported, false);
  assert.equal(initial.observation, null);
  assert.equal(initial.receivedAt, null);
  assert.equal(initial.appliedReviewRevision, null);
  assert.deepEqual(initial.settings, { revision: 0, enabled: false, accountIds: [], reviewerKey: null });
  error(await f.report(), 'permission/denied');
  ok(await f.catalog(1));
  error(await f.report({ nodeEpoch: 1 }), 'permission/denied');
  error(await f.report({ endpoint: 'private' }), 'request/invalid');
  error(await f.report({ sampledAt: f.clock.wall() + 5_001 }), 'request/invalid');
  error(await f.report({ sampledAt: f.clock.wall() - BOT_LOCAL_REVIEW_TTL_MS }), 'request/invalid');
  const sample = f.sample();
  await f.request(route, sample, async (headers, challenge) => {
    assert.equal(challenge.purpose, 'bot-node-control');
    error(await f.send(PLATFORM_BOT_NODE_REPORT_PATH, sample, headers), 'auth/invalid');
    error(await f.send(route, { ...sample, stage: false }, headers), 'auth/invalid');
    assert.deepEqual(ok(await f.send(route, sample, headers)), { accepted: true, receivedAt: f.clock.wall() });
    error(await f.send(route, sample, headers), 'auth/replay');
  });
  const first = await f.read();
  assert.deepEqual(first.observation, sample);
  assert.equal(first.fresh, true);
  assert.equal(first.policyCurrent, false);
  f.tick(200);
  assert.equal(ok(await f.report(sample)).receivedAt, first.receivedAt);
  error(await f.report({ ...sample, latencyMs: 123 }), 'revision/conflict');
  error(await f.report({ sampledAt: sample.sampledAt - 1 }), 'revision/conflict');
  ok(await f.report({ state: 'absent', engine: null, models: [], latencyMs: null }));
  f.tick();
  error(await f.report({ models: [{ ...model, version: 'different' }] }), 'request/invalid');
  ok(await f.report());
  assert.equal((await f.read()).desiredRevision, first.desiredRevision);
  await f.drain();
  assert.equal((await f.read()).policyCurrent, true);
  f.tick(BOT_LOCAL_REVIEW_TTL_MS);
  const stale = await f.read();
  assert.equal(stale.remainingMs, 0);
  assert.equal(stale.fresh, false);
  assert.equal(stale.contact, 'offline');
  ok(await f.report());
  assert.equal((await f.read()).policyCurrent, false);
});

test('admin review changes validate Origin, CSRF, live grants and version, then sign and acknowledge in order', async t => {
  const f = await fixture(t);
  const create = ok(await f.admin('/api/v1/admin/users', { operationId: platformId('op_'), username: 'viewer', displayName: 'Viewer', role: 'user' }), 201);
  const viewer = await f.login('viewer', create.token);
  error(await viewer(f.path), 'permission/denied');
  error(await viewer(f.path, f.change()), 'permission/denied');
  error(await f.send(f.path), 'auth/invalid');
  error(await f.admin(f.path, undefined, { Origin: 'https://another.example.org' }), 'permission/denied');
  error(await f.admin(f.path, f.change(), { Origin: 'https://another.example.org' }), 'permission/denied');
  assert.notEqual((await f.admin(f.path, f.change(), { 'X-CSRF-Token': 'wrong' })).status, 200);
  for (const id of [key, `local-review/${key}`, `demo/${key}`]) {
    error(await f.catalog(1, { ...caps, localReview: true }, [{ ...chat, id }]), 'request/invalid');
    error(await f.policy(f.accountId, 0, { allowedModels: [id], defaultModel: id }), 'request/invalid');
  }
  ok(await f.catalog(1));
  error(await f.save(), 'permission/denied');
  ok(await f.policy());
  error(await f.save(), 'bot/personal-unavailable');
  ok(await f.report());
  const before = await f.read();
  assert.deepEqual(before.eligibleAccounts, [{ accountId: f.accountId, username: 'admin' }]);
  error(await f.save(0, { accountIds: [create.account.accountId] }), 'permission/denied');
  error(await f.save(0, { accountIds: [f.accountId, f.accountId] }), 'request/invalid');
  error(await f.save(0, { accountIds: [] }), 'request/invalid');
  error(await f.save(0, { reviewerKey: `lr_${'0'.repeat(32)}` }), 'request/invalid');
  error(await f.save(0, { stage: 'enforce' }), 'request/invalid');
  error(await f.save(0, { enabled: false }), 'permission/denied');
  await f.drain();
  const results = await Promise.all([f.save(), f.save()]);
  error(results.find(x => x.status === 409), 'revision/conflict');
  const saved = ok(results.find(x => x.status === 200));
  assert.equal(saved.settings.revision, 1);
  assert.equal(saved.desiredRevision, before.desiredRevision + 1);
  assert.deepEqual(ok(await f.save(1)), saved);
  assert.equal((await f.read()).appliedReviewRevision, 0);
  const { delivery } = await f.poll();
  assert.deepEqual(delivery.snapshot.payload.localReview, saved.settings);
  assert.deepEqual(delivery.snapshot.payload.accountPolicies[0].allowedModels, [chat.id]);
  await f.ack(delivery, 'unknown');
  assert.equal((await f.read()).appliedReviewRevision, 0);
  await f.ack(delivery);
  await f.ack(delivery);
  assert.equal((await f.read()).appliedReviewRevision, 1);
  ok(await f.policy(f.accountId, 1, { limit: 3 }));
  const unrelated = await f.read();
  assert.ok(unrelated.desiredRevision > unrelated.appliedRevision);
  assert.equal(unrelated.policyCurrent, true);
  assert.equal(unrelated.appliedReviewRevision, 1);
  await f.drain();
  const switched = ok(await f.save(1, { reviewerKey: second }));
  assert.equal((await f.poll()).restrictionPendingRevision, switched.desiredRevision);
  ok(await f.save(2, { reviewerKey: second, enabled: false }));
  ok(await f.save(3));
  const policies = (await f.drain()).map(d => d.snapshot.payload.localReview);
  assert.deepEqual(policies.map(p => p.enabled), [true, false, true]);
  assert.ok(policies.every(p => p.accountIds.includes(f.accountId)));
  f.tick(BOT_LOCAL_REVIEW_TTL_MS);
  error(await f.save(4, { reviewerKey: second }), 'bot/personal-unavailable');
  ok(await f.save(4, { enabled: false }));
  error(await f.save(5), 'bot/personal-unavailable');
  const closed = await f.poll();
  await f.ack(closed.delivery, 'failed');
  const pending = await f.read();
  assert.equal(pending.appliedReviewRevision, 4);
  assert.equal(pending.policyCurrent, false);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM platform_audit WHERE event='bot.node.review.set'").get().n, 5);
});

test('restrictive projection removes lost computer grants on role, account, capability and epoch changes', async t => {
  const f = await fixture(t);
  await f.start();
  const user = ok(await f.admin('/api/v1/admin/users', { operationId: platformId('op_'), username: 'second', displayName: 'Second', role: 'admin' }), 201);
  await f.login('second', user.token);
  const id = user.account.accountId;
  ok(await f.policy(id));
  const ids = [id, f.accountId].sort();
  const first = ok(await f.save(0, { accountIds: [...ids].reverse() }));
  assert.deepEqual(first.settings.accountIds, ids);
  assert.deepEqual(ok(await f.save(1, { accountIds: ids })), first);
  await f.drain();
  f.tick(BOT_LOCAL_REVIEW_TTL_MS);
  assert.equal(ok(await f.save(1)).settings.enabled, true);
  error(await f.save(2, { enabled: false, accountIds: ids }), 'permission/denied');
  error(await f.save(2, { accountIds: ids }), 'bot/personal-unavailable');
  const empty = ok(await f.save(2, { accountIds: [] }));
  assert.equal(empty.settings.enabled, false);
  await f.drain();
  ok(await f.report());
  ok(await f.save(3, { accountIds: ids }));
  ok(await f.admin('/api/v1/admin/control-operations', { type: 'user.role.set', operationId: platformId('op_'),
    expectedRevision: 2, payload: { accountId: id, role: 'user' } }));
  const reduced = await f.read();
  assert.deepEqual(reduced.settings.accountIds, [f.accountId]);
  assert.equal(reduced.settings.enabled, true);
  const pending = await f.poll();
  assert.equal(pending.delivery.snapshot, null, 'queued snapshot containing a demoted admin cannot be signed');
  assert.equal(pending.restrictionPendingRevision, reduced.desiredRevision);
  await f.ack(pending.delivery);
  assert.deepEqual((await f.drain()).at(-1).snapshot.payload.localReview, reduced.settings);
  ok(await f.policy(f.accountId, 1, { permissions: DEFAULT_BOT_ACCOUNT_PERMISSIONS }));
  assert.deepEqual((await f.read()).settings, { enabled: false, accountIds: [], reviewerKey: key, revision: 6 });
  ok(await f.policy(f.accountId, 2));
  assert.deepEqual((await f.read()).settings.accountIds, []);
  ok(await f.save(6));
  ok(await f.catalog(2, { ...caps, localReview: true, computer: false }));
  assert.equal((await f.read()).settings.enabled, false);
  assert.deepEqual((await f.read()).eligibleAccounts, []);
  ok(await f.catalog(3));
  ok(await f.save(8));
  const setStatus = async status => ok(await f.admin('/api/v1/admin/bot-operations', { type: 'bot.node.status.set', nodeId: f.nodeId,
    operationId: platformId('op_'), expectedRevision: (await f.read()).desiredRevision, status }), 202);
  await setStatus('disabled');
  error(await f.report(), 'auth/invalid');
  await setStatus('enabled');
  const reset = await f.read();
  assert.equal(reset.observation, null);
  assert.equal(reset.appliedReviewRevision, null);
  assert.deepEqual(reset.settings, { enabled: false, accountIds: [], reviewerKey: null, revision: 10 });
  error(await f.report(), 'permission/denied');
  ok(await f.report({ nodeEpoch: 4 }));
});

test('registration and downgrade fence pending, cached and reconciled signatures; upgrade does not reopen review', async t => {
  const f = await fixture(t);
  await f.start();
  ok(await f.save());
  const active = (await f.drain()).at(-1);
  const switched = ok(await f.save(1, { reviewerKey: second }));
  assert.equal((await f.poll()).delivery.snapshot.payload.localReview.revision, 2);
  f.tick();
  ok(await f.register(), 202);
  const waiting = await f.poll([active.operationId]);
  assert.equal(waiting.delivery.snapshot, null);
  assert.equal(waiting.reconciliation[0].delivery.snapshot, null);
  error(await f.report(), 'permission/denied');
  ok(await f.catalog(2, caps));
  const legacy = await f.read();
  assert.equal(legacy.supported, false);
  assert.equal(legacy.settings.enabled, false);
  assert.equal(legacy.observation, null);
  assert.ok(legacy.desiredRevision > switched.desiredRevision);
  const ack = await f.ack(waiting.delivery);
  assert.equal(ack.delivery.snapshot, null);
  assert.equal((await f.read()).appliedReviewRevision, 1);
  const fallback = await f.poll();
  assert.equal(fallback.restrictionPendingRevision, legacy.desiredRevision);
  assert.equal(Object.hasOwn(fallback.delivery.snapshot.payload, 'localReview'), false);
  assert.equal(fallback.delivery.snapshot.payload.accountPolicies[0].permissions.computer, true);
  await f.ack(fallback.delivery);
  assert.equal((await f.read()).appliedReviewRevision, null);
  ok(await f.catalog(3));
  assert.equal((await f.poll([active.operationId])).reconciliation[0].delivery.snapshot, null);
  const upgraded = await f.read();
  assert.equal(upgraded.settings.enabled, false);
  assert.equal(upgraded.observation, null);
  error(await f.save(upgraded.settings.revision), 'bot/personal-unavailable');
  ok(await f.report());
  const ready = await f.read();
  ok(await f.catalog(3));
  assert.equal((await f.read()).desiredRevision, ready.desiredRevision);
  await f.restart();
  assert.deepEqual(await f.read(), ready);
  assert.equal((await f.drain()).at(-1).snapshot.payload.localReview.enabled, false);
});

test('a reserved model in a legacy catalog or signed policy is isolated without disabling ordinary chat', async t => {
  const f = await fixture(t);
  ok(await f.catalog(1, caps));
  ok(await f.policy());
  const legacy = (await f.drain()).at(-1);
  const db = new DatabaseSync(f.db.location());
  try {
    const stale = { ...legacy.snapshot.payload.accountPolicies[0], allowedModels: [chat.id, key], defaultModel: key };
    const snapshot = { ...legacy.snapshot.payload, accountPolicies: [stale] };
    db.prepare('UPDATE platform_bot_node_catalogs SET models_json=?').run(botCanonicalJson([chat, { ...chat, id: key }]));
    db.prepare('UPDATE platform_bot_account_policies SET allowed_models_json=?,default_model=?').run(botCanonicalJson(stale.allowedModels), key);
    db.prepare('UPDATE platform_bot_node_policies SET body=? WHERE revision=?').run(botCanonicalJson(snapshot), snapshot.policyRevision);
    db.prepare("UPDATE platform_bot_node_outbox SET body=json_set(body,'$.snapshot',json(?)) WHERE operation_id=?")
      .run(botCanonicalJson(snapshot), legacy.operationId);
  } finally { db.close(); }
  const view = ok(await f.admin(`/api/v1/admin/bot-accounts/${f.accountId}`));
  assert.deepEqual(view.nodes[0].models, [chat]);
  assert.deepEqual(view.policy.allowedModels, [chat.id]);
  assert.equal(view.policy.defaultModel, null);
  const replacement = await f.poll([legacy.operationId]);
  assert.equal(replacement.reconciliation[0].delivery.snapshot, null);
  assert.equal(replacement.restrictionPendingRevision, replacement.delivery.desiredRevision);
  assert.deepEqual(replacement.delivery.snapshot.payload.accountPolicies[0].allowedModels, [chat.id]);
  assert.equal(replacement.delivery.snapshot.payload.accountPolicies[0].defaultModel, null);
  assert.equal(Object.hasOwn(replacement.delivery.snapshot.payload, 'localReview'), false);
  await f.ack(replacement.delivery);
});

test('both supported SQLite versions migrate idempotently and preserve signed review state through backup', async t => {
  const f = await fixture(t);
  await f.start();
  ok(await f.save());
  await f.drain();
  const root = mkdtempSync(join(tmpdir(), 'cetus-review-'));
  t.after(() => rmSync(root, { force: true, recursive: true, maxRetries: 5 }));
  const options = { origin: f.origin, clock: f.clock, dbPath: join(root, 'new', 'platform.sqlite'), witnessPath: join(root, 'witness.sqlite') };
  const witness = new DatabaseSync(join(dirname(dirname(f.db.location())), 'witness', 'platform.sqlite'), { readOnly: true });
  try { await backup(witness, options.witnessPath); } finally { witness.close(); }
  const restored = new PlatformStore({ ...options, initialize: true, witnessPath: join(root, 'empty-witness.sqlite') });
  try {
    for (const version of [24, 25]) {
      if (version === 25) restored.db.exec(BOT_TASK_SCHEMA);
      for (const table of BOT_REVIEW_TABLES) restored.db.exec(`DROP TABLE ${table}`);
      const upgraded = new PlatformStore({ ...options, witnessPath: join(root, 'empty-witness.sqlite') });
      try {
        assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, version);
        for (const table of BOT_REVIEW_TABLES) assert.equal(upgraded.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
      } finally { upgraded.close(); }
    }
  } finally { restored.close(); }
  await backup(f.db, join(root, 'new', 'copy.sqlite'));
  const check = { ...options, dbPath: join(root, 'new', 'copy.sqlite') };
  const copy = new PlatformStore({ ...check, fault: point => { if (point === 'before-commit') throw new Error('simulated outage'); } });
  try {
    assert.equal(copy.issuer, f.issuer);
    assert.equal(copy.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(copy.db.prepare('PRAGMA foreign_key_check').all(), []);
    for (const table of BOT_REVIEW_TABLES) {
      const rows = db => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
      assert.deepEqual(rows(copy.db), rows(f.db));
    }
    assert.equal(copy.db.prepare(`SELECT json_extract(p.body,'$.localReview.enabled') AS enabled FROM platform_bot_node_policies p
      JOIN platform_bot_nodes n ON n.node_id=p.node_id AND n.applied_revision=p.revision`).get().enabled, 1);
    const { bots } = platformServices(copy);
    const state = () => copy.db.prepare(`SELECT s.revision,s.enabled,n.desired_revision,n.next_cursor,
      (SELECT COUNT(*) FROM platform_audit) AS audits,(SELECT COUNT(*) FROM platform_bot_node_outbox) AS outbox
      FROM platform_bot_review_settings s JOIN platform_bot_nodes n ON s.node_id=n.node_id`).get();
    const before = state();
    assert.throws(() => bots.setReview(f.accountId, f.nodeId, f.change(1, { enabled: false })), /simulated outage/);
    assert.deepEqual(state(), before, 'settings, audit and queued delivery must roll back together');
    copy.db.exec('DROP TABLE platform_bot_review_observations');
  } finally { copy.close(); }
  assert.throws(() => PlatformStore.inspect(check.dbPath), /incomplete Bot review schema/);
  assert.throws(() => new PlatformStore(check), /incomplete Bot review schema/);
});
