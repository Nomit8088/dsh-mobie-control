import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { b64urlEncode, CAP_UPGRADE_OBSERVATION, generateEd25519Identity, platformCanonicalJson,
  RELEASE_MANIFEST_VERSION, signReleaseManifest, UPGRADE_CAPABILITIES } from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { PlatformReleaseCatalog } from '../src/platform-release.ts';
import { PlatformSigning, ed25519Fingerprint } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { PlatformUpgradeLedger } from '../src/platform-upgrade-ledger.ts';
import { PlatformVersionInventory } from '../src/platform-version.ts';

const actor = 'admin', targetId = `bn_${'a'.repeat(32)}`, product = 'bot-runtime';
const repo = 'registry.example.org/cetus/bot';
const current = { currentVersion: '1.0.0', currentReference: `${repo}@sha256:${sha256('old OCI')}`, buildReference: `sha256:${sha256('old JS')}` };
const next = { currentVersion: '1.1.0', currentReference: `${repo}@sha256:${sha256('next OCI')}`, buildReference: `sha256:${sha256('next JS')}` };
const compatibility = { protocol: 'bot/v1', capabilities: ['tasks'], minDatabaseVersion: 2 };
const pub = () => generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x;
const nodeKey = pub();
const proof = () => ({ executorId: platformId('uag_'), targetId, publicKey: pub() });
const binding = ({ executorId, publicKey }) => ({ agentId: executorId, nodeId: targetId, fingerprint: ed25519Fingerprint(publicKey) });
const conflict = /operation\/conflict|revision\/conflict/;

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-upgrade-'));
  let now = 1_800_000_000_000, loseReply = false;
  const opts = { origin: 'https://fixture.example.org', initialize: true, dbPath: join(root, 'db', 'platform.sqlite'),
    witnessPath: join(root, 'witness.sqlite'), clock: { wall: () => now, monotonic: () => now },
    fault(point) { if (loseReply && point === 'after-commit') { loseReply = false; throw new Error('lost response'); } } };
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const offline = await generateEd25519Identity();
  const options = { releasePublicKey: b64urlEncode(offline.publicKey), botRepositories: [repo] };
  let store, catalog, versions, ledger, signing;
  function close() { catalog?.close(); store?.close(); }
  t.after(() => { close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  function open() {
    store = new PlatformStore(opts);
    versions = new PlatformVersionInventory(store, {});
    catalog = new PlatformReleaseCatalog(store, join(root, 'feed'), null, options);
    catalog.recover();
    signing = new PlatformSigning(store, pem);
    signing.initialize();
  }
  open();
  const image = { target: 'linux-amd64', reference: next.currentReference, sha256: sha256('next OCI') };
  const metadata = { product, version: next.currentVersion, compatibility };
  const manifest = await signReleaseManifest(offline, { v: RELEASE_MANIFEST_VERSION, ...metadata, ...image, issuedAt: now, expiresAt: now + 3_600_000 });
  const draft = catalog.createDraft({ ...metadata, upgradeInstructions: 'local', artifacts: [{ ...image, kind: 'image', manifest }] }, actor, () => {});
  const { releaseId, revision } = await catalog.validate(draft.releaseId, actor, () => {});
  catalog.operate({ operationId: 'fixture', releaseId, action: 'publish', expectedRevision: revision, expectedFeedRevision: 0 }, actor, () => {});
  const target = { targetProduct: product, targetId, releaseId };
  store.db.prepare(`INSERT INTO platform_bot_nodes(node_id,public_key,key_fingerprint,transport,endpoint,display_name,
    approval,status,node_epoch,last_contact_at,runtime_version,created_at,updated_at)
    VALUES(?,?,?,'public-wss','wss://node.example.org','test','approved','enabled',3,?,?,?,?)`)
    .run(targetId, nodeKey, ed25519Fingerprint(nodeKey), now, current.currentVersion, now, now);
  function observe(facts = current, patch = {}) {
    store.transaction(() => versions.recordObservation(product, targetId, { capability: CAP_UPGRADE_OBSERVATION, health: 'healthy',
      busy: false, busyReasons: [], actualReference: facts.buildReference, protocol: 'bot/v1', capabilities: ['tasks'],
      upgradeCapabilities: UPGRADE_CAPABILITIES[product], databaseVersion: 2, ...patch }, now));
  }
  function registerNode(facts) {
    store.transaction(() => {
      store.db.prepare('UPDATE platform_bot_nodes SET runtime_version=? WHERE node_id=?').run(facts.currentVersion, targetId);
      versions.resetObservation(targetId, 3, now);
      observe(facts);
    });
  }
  registerNode(current);
  const version = () => store.db.prepare('PRAGMA user_version').get().user_version;
  const prior = version();
  ledger = new PlatformUpgradeLedger(store, versions, catalog, signing);
  assert.equal(version(), prior);
  assert.equal(store.db.prepare('PRAGMA foreign_key_check').get(), undefined);
  const agent = proof();
  const pull = (facts = current) => ledger.pull({ ...facts, executorId: agent.executorId, targetId });
  assert.equal(ledger.register(agent).status, 'pending');
  assert.throws(() => pull(), /permission\/denied/);
  ledger.approve(actor, binding(agent));
  assert.equal(ledger.register(agent).authEpoch, 3);
  assert.equal(pull().intent, null);
  const preflight = () => ledger.preflight(actor, target);
  function queue() { return ledger.confirm(actor, preflight()); }
  function deliver() {
    const { operationId, executorId, expectedAuthEpoch, targetVersion, targetReference, targetSha256 } = queue();
    assert.equal(pull().intent.payload.operationId, operationId);
    return { operationId, executorId, expectedAuthEpoch, targetVersion, targetReference, targetSha256, targetId, releaseId };
  }
  function report(id, seq, phase, patch = {}) {
    const changed = ['running','verifying','reconciled','rolled-back'].includes(phase);
    const done = phase === 'reconciled' ? next : phase === 'rolled-back' ? current : null;
    const body = { ...id, seq, phase, reportedAt: now, executionStarted: changed,
      actualVersion: done?.currentVersion ?? null, actualReference: done?.currentReference ?? null, buildReference: done?.buildReference ?? null,
      health: done ? 'healthy' : 'unknown', rollbackReference: changed ? 'rp_123' : null,
      rollbackEvidence: phase === 'rolled-back' ? 'verified' : null, resultDigest: null,
      errorCode: phase === 'failed' ? 'upgrade/busy' : ['unknown','rolled-back'].includes(phase) ? 'upgrade/test' : null, ...patch };
    if (done && !body.resultDigest) body.resultDigest = sha256(platformCanonicalJson(body));
    return ledger.report(body);
  }
  function running() {
    const id = deliver();
    assert.equal(ledger.accept(id).phase, 'accepted');
    assert.equal(report(id, 1, 'draining').phase, 'draining');
    assert.equal(report(id, 2, 'running').phase, 'running');
    return id;
  }
  return { get ledger() { return ledger; }, get db() { return store.db; }, agent, observe, registerNode, preflight, pull, queue, deliver, report, running,
    loseReply() { loseReply = true; }, tick: delta => { now += delta; },
    restart() { close(); open(); ledger = new PlatformUpgradeLedger(store, versions, catalog, signing); ledger.recover(); } };
}

test('additive migration, one approved binding, independent keys, revocation and node epoch invalidate delivered work', async t => {
  const f = await fixture(t);
  const other = proof();
  assert.throws(() => f.ledger.register({ ...other, publicKey: nodeKey }), /permission\/denied/);
  assert.throws(() => f.ledger.register({ ...other, publicKey: f.agent.publicKey }), conflict);
  f.ledger.register(other);
  assert.throws(() => f.ledger.approve(actor, binding(other)), conflict);
  const id = f.deliver();
  f.ledger.revoke(actor, binding(f.agent));
  assert.equal(f.ledger.detail(id.operationId).phase, 'unknown');
  assert.throws(() => f.ledger.accept(id), /permission\/denied/);
  assert.throws(() => f.ledger.register(f.agent), /permission\/denied/);
  f.ledger.approve(actor, binding(other));
  f.db.exec('UPDATE platform_bot_nodes SET node_epoch=node_epoch+1');
  assert.equal(f.ledger.agent(other.executorId).authorized, false);
  assert.ok(f.ledger.snapshot().agents.every(a => !('publicKey' in a)));
});

test('preflight enforces independent facts, capability, busy, semantic revision, signed artifact and time', async t => {
  const f = await fixture(t);
  for (const patch of [{ busy: null }, { health: 'unknown' }, { busy: true, busyReasons: ['chat'] }, { upgradeCapabilities: [] },
    { capabilities: [] }, { databaseVersion: 1 }, { actualReference: next.buildReference }]) {
    f.observe(current, patch);
    assert.throws(f.preflight, conflict);
  }
  f.observe();
  const op = f.preflight();
  assert.throws(f.preflight, conflict);
  assert.throws(() => f.ledger.confirm(actor, { ...op, confirmationDigest: sha256('other') }), conflict);
  f.observe(current, { busy: true, busyReasons: ['chat'] });
  f.observe();
  assert.throws(() => f.ledger.confirm(actor, op), conflict);
  f.tick(600_000);
  assert.throws(() => f.ledger.confirm(actor, op), conflict);
  f.restart();
  assert.equal(f.ledger.detail(op.operationId).phase, 'expired');
  f.observe();
  assert.throws(f.preflight, conflict);
  f.pull();
  const nextOp = f.preflight();
  f.db.exec(`UPDATE platform_release_artifacts SET manifest=json_set(manifest,'$.sha256','${sha256('tampered')}')`);
  assert.throws(() => f.ledger.confirm(actor, nextOp), conflict);
});

test('serialized duplicate confirms sign once, cancellation before and after pull and accept never race to success', async t => {
  const f = await fixture(t);
  const op = f.preflight();
  f.observe();
  const results = await Promise.all([1,2].map(() => Promise.resolve().then(() => f.ledger.confirm(actor, op))));
  assert.deepEqual(results[0], results[1]);
  assert.equal(f.ledger.detail(op.operationId).events.filter(e => e.phase === 'queued').length, 1);
  assert.equal(f.ledger.cancel(actor, op).phase, 'cancelled');
  assert.equal(f.pull().intent, null);
  const id = f.deliver();
  f.restart();
  assert.equal(f.pull().intent, null);
  assert.equal(f.ledger.cancel(actor, id).phase, 'cancel-requested');
  assert.deepEqual(f.pull().cancel, id);
  assert.equal(f.ledger.accept(id).phase, 'cancel-requested');
  assert.throws(() => f.report(id, 1, 'cancelled', { executionStarted: 1 }), /request\/invalid/);
  assert.equal(f.report(id, 1, 'cancelled').phase, 'cancelled');
  const accepted = f.deliver();
  assert.equal(f.ledger.accept(accepted).phase, 'accepted');
  assert.equal(f.ledger.accept(accepted).phase, 'accepted');
  assert.throws(() => f.ledger.cancel(actor, accepted), conflict);
  assert.throws(() => f.report(accepted, 1, 'failed'), conflict);
  assert.equal(f.report(accepted, 1, 'draining').phase, 'draining');
  assert.equal(f.report(accepted, 2, 'failed').phase, 'failed');
});

test('an executed cancellation claim freezes the target and cannot be corrected by a later receipt', async t => {
  const f = await fixture(t);
  const id = f.deliver();
  f.ledger.cancel(actor, id);
  assert.equal(f.report(id, 1, 'cancelled', { executionStarted: true }).phase, 'unknown');
  assert.throws(() => f.report(id, 2, 'cancelled'), conflict);
  assert.throws(f.preflight, conflict);
});

test('disconnection is not evidence of a clean abort while draining', async t => {
  const f = await fixture(t);
  const id = f.deliver();
  f.ledger.accept(id);
  f.report(id, 1, 'draining');
  assert.equal(f.report(id, 2, 'failed', { errorCode: 'upgrade/disconnected' }).phase, 'unknown');
  assert.throws(f.preflight, conflict);
});

test('a contradictory not-started receipt after running cannot unlock the target', async t => {
  const f = await fixture(t);
  const id = f.running();
  assert.equal(f.report(id, 3, 'failed').phase, 'unknown');
  assert.throws(f.preflight, conflict);
});

test('delivery and acceptance recheck both signatures, binding evidence and idle state', async t => {
  const f = await fixture(t);
  const first = f.queue();
  assert.throws(() => f.pull({ ...current, currentReference: next.currentReference }), conflict);
  f.db.exec(`UPDATE platform_upgrade_operations SET signed_intent=json_set(signed_intent,'$.signature','bad')`);
  assert.throws(() => f.pull(), conflict);
  assert.equal(f.ledger.cancel(actor, first).phase, 'cancelled');
  const id = f.deliver();
  assert.throws(() => f.ledger.accept({ ...id, expectedAuthEpoch: 4 }), conflict);
  f.db.exec('UPDATE platform_release_feeds SET frozen=1');
  assert.throws(() => f.ledger.accept(id), conflict);
  f.db.exec('UPDATE platform_release_feeds SET frozen=0');
  f.observe(current, { busy: true, busyReasons: ['task'] });
  assert.throws(() => f.ledger.accept(id), conflict);
  assert.equal(f.ledger.detail(id.operationId).phase, 'queued');
  f.db.exec('UPDATE platform_bot_nodes SET node_epoch=node_epoch+1');
  f.ledger.recover();
  assert.equal(f.ledger.detail(id.operationId).phase, 'unknown');
});

test('lost commit acknowledgements never sign or deliver a second intent after reopening the authority', async t => {
  const f = await fixture(t);
  const op = f.preflight();
  f.loseReply();
  assert.throws(() => f.ledger.confirm(actor, op), /lost response/);
  f.restart();
  assert.equal(f.ledger.confirm(actor, op).phase, 'queued');
  assert.equal(f.ledger.detail(op.operationId).events.length, 2);
  f.loseReply();
  assert.throws(() => f.pull(), /lost response/);
  f.restart();
  assert.equal(f.pull().intent, null);
  assert.equal(f.ledger.cancel(actor, op).phase, 'cancel-requested');
  f.tick(600_000);
  f.ledger.recover();
  assert.equal(f.ledger.detail(op.operationId).phase, 'unknown');
  const columns = f.db.prepare('PRAGMA table_info(platform_upgrade_operations)').all().map(row => row.name);
  const values = columns.map(name => name === 'operation_id' ? "'another'" : name);
  assert.throws(() => f.db.exec(`INSERT INTO platform_upgrade_operations SELECT ${values.join(',')} FROM platform_upgrade_operations`), /UNIQUE/);
});

test('abnormal report times and invalid result digest cannot settle as success', async t => {
  const f = await fixture(t);
  const id = f.running();
  for (const reportedAt of [1, 1_800_000_006_000]) assert.throws(() => f.report(id, 3, 'verifying', { reportedAt }), conflict);
  f.report(id, 3, 'verifying');
  f.registerNode(next);
  assert.equal(f.report(id, 4, 'reconciled', { resultDigest: sha256('incorrect') }).phase, 'unknown');
});

test('ordered reports, heartbeat renewal, restart, independent target registration and idempotent final receipt', async t => {
  const f = await fixture(t);
  const id = f.running();
  assert.throws(() => f.report(id, 1, 'draining'), conflict);
  assert.throws(() => f.report(id, 3, 'reconciled'), conflict);
  f.tick(590_000);
  assert.equal(f.report(id, 3, 'running').phase, 'running');
  f.tick(590_000);
  f.restart();
  assert.equal(f.report(id, 4, 'verifying').phase, 'verifying');
  f.registerNode(next);
  assert.equal(f.report(id, 5, 'reconciled').phase, 'reconciled');
  assert.equal(f.report(id, 5, 'reconciled').phase, 'reconciled');
  assert.throws(() => f.report(id, 5, 'reconciled', { resultDigest: sha256('changed') }), conflict);
  assert.throws(() => f.report(id, 6, 'unknown'), conflict);
  const result = f.ledger.detail(id.operationId);
  assert.equal(result.actualReference, next.currentReference);
  assert.equal(result.actualBuildReference, next.buildReference);
  assert.equal(result.events.filter(e => e.phase === 'reconciled').length, 1);
  assert.ok(!('signedIntent' in result));
});

for (const outcome of ['rolled-back', 'stale', 'mismatch', 'rollback-mismatch']) test(`terminal cross-check ${outcome}`, async t => {
  const f = await fixture(t);
  const id = f.running();
  if (outcome === 'rolled-back') f.registerNode(current);
  if (outcome === 'mismatch') {
    f.report(id, 3, 'verifying');
    f.registerNode({ ...next, buildReference: current.buildReference });
  }
  if (outcome === 'rollback-mismatch') f.registerNode(next);
  const result = f.report(id, 4, outcome === 'mismatch' ? 'reconciled' : 'rolled-back');
  assert.equal(result.phase, outcome === 'rolled-back' ? 'rolled-back' : 'unknown');
});

for (const state of ['queued','delivered','cancel-requested','running']) test(`restart at ${state} deadline preserves uncertainty and audit`, async t => {
  const f = await fixture(t);
  const id = state === 'queued' ? f.queue() : state === 'running' ? f.running() : f.deliver();
  if (state === 'cancel-requested') f.ledger.cancel(actor, id);
  f.tick(['queued','delivered'].includes(state) ? 900_000 : 600_000);
  f.restart();
  assert.equal(f.ledger.detail(id.operationId).phase, state === 'queued' ? 'expired' : 'unknown');
  if (state === 'queued') return;
  assert.throws(() => f.report(id, 4, 'unknown'), conflict);
  const resolution = { operationId: id.operationId, observedVersion: current.currentVersion, observedReference: current.buildReference,
    note: '人工核对原实例、当前健康状态与恢复点', evidenceDigest: sha256('operator evidence') };
  assert.throws(() => f.ledger.resolve(actor, resolution), conflict);
  f.tick(1);
  f.observe();
  f.pull();
  assert.throws(f.preflight, conflict);
  assert.throws(() => f.ledger.resolve(actor, { ...resolution, note: '  ' }), /request\/invalid/);
  assert.throws(() => f.ledger.resolve(actor, { ...resolution, observedReference: next.buildReference }), conflict);
  assert.equal(f.ledger.resolve(actor, resolution).phase, 'resolved');
  assert.throws(() => f.ledger.resolve(actor, resolution), conflict);
  assert.ok(f.ledger.detail(id.operationId).events.at(-1).detail.includes(resolution.evidenceDigest));
  assert.throws(() => f.db.exec('DELETE FROM platform_upgrade_events'), /immutable/);
  assert.equal(f.preflight().phase, 'awaiting-confirmation');
});
