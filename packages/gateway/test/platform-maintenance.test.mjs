import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { platformRevocationRetainUntil } from '@dsh-mobile/protocol';
import { runPlatformCommand } from '../src/platform-cli.ts';
import { platformId } from '../src/platform-common.ts';
import { consoleAudit } from '../src/platform-console-audit.ts';
import { consoleOperation } from '../src/platform-console-control.ts';
import { controlAckResultDigest, PlatformControl } from '../src/platform-control.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../src/platform-control-test-capability.ts';
import { maintainControl, platformServiceLock, retention, scheduleControlMaintenance } from '../src/platform-maintenance.ts';
import { PlatformReleaseCatalog } from '../src/platform-release.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';

const day = 86400000;
const old = Date.now() - 45 * day;
const now = old + 45 * day;
const admin = platformId('acc_');
const context = { principal: { account: { role: 'admin', displayName: 'Admin' } }, csrf: 'test' };
const hosts = ['1', '2'].map(d => `h_${d.repeat(32)}`);
const [first, second] = hosts;
function ack(host, delivery, status = 'applied') {
  const result = { operationId: delivery.operationId, status, controlCursor: delivery.cursor,
    resultRevision: status === 'applied' ? delivery.desiredRevision : null, error: null };
  return { ...result, resultDigest: controlAckResultDigest(host, delivery, result) };
}

function fixture(t, count = 0, issuedAt = old) {
  const root = mkdtempSync(join(tmpdir(), 'control-maintenance-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const options = { dbPath: join(root, 'data', 'platform.sqlite'), witnessPath: join(root, 'witness.sqlite'),
    origin: 'https://maintenance.example.com', clock: { wall: () => now, monotonic: () => 0 } };
  const store = new PlatformStore({ ...options, initialize: true, clock: { wall: () => issuedAt, monotonic: () => 0 } });
  const pair = generateKeyPairSync('ed25519');
  const pins = hosts.map(hostId => ({ hostId, publicKey: pair.publicKey.export({ format: 'jwk' }).x }));
  const capability = verifyPlatformControlFixtures(pins, pins.map(pin => ({ ...pin,
    signature: sign(null, platformControlFixtureBytes(pin), pair.privateKey).toString('base64url') })));
  const signing = new PlatformSigning(store, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const control = new PlatformControl(store, capability);
  const deliveries = [];
  try {
    signing.initialize();
    store.transaction(() => {
      store.db.prepare(`INSERT INTO platform_users (account_id,username,display_name,role,status,account_epoch,password_hash,created_at,updated_at)
        VALUES(?,'admin','Admin','admin','active',1,'test',?,?)`).run(admin, old, old);
      for (const pin of pins) {
        if (!count) break;
        const { hostId } = pin;
        control.registerHost({ ...pin, displayName: 'test', description: 'test', osVersion: 'os', dshVersion: '1', bridgeVersion: '1' });
        control.submit(admin, { operationId: platformId('op_'), type: 'instance.approval.set', expectedRevision: 0, payload: { hostId, approved: true } });
        control.submit(admin, { operationId: platformId('op_'), type: 'instance.mode.set', expectedRevision: 1,
          payload: { hostId, mode: 'exclusive', exclusiveOwnerAccountId: admin } });
        for (let i = 0; i < count; i++) {
          if (i === 1) control.submit(admin, { operationId: platformId('op_'), type: 'instance.member.set', expectedRevision: 2,
            payload: { hostId, accountId: admin, status: 'enabled' } });
          const [delivery] = control.poll(hostId, 0, 1, [], () => false).deliveries;
          signing.issue({ schemaVersion: 1, purpose: 'host-policy', payload: delivery.snapshot }, { kind: 'host', hostId }, `${hostId}:${delivery.desiredRevision}`);
          control.ack(hostId, ack(hostId, delivery));
          if (hostId === first) deliveries.push(delivery);
        }
      }
    });
  } finally { store.close(); }
  return { options, root, deliveries, capability };
}

function inspectDb(path, action) {
  const db = new DatabaseSync(path);
  try { return action(db); } finally { db.close(); }
}

const execute = { execute: true };
const vacuum = { ...execute, vacuum: true, offline: true };
test('isolated copy: dry run is read-only, real VACUUM preserves witness, audit, authority and ACK reconciliation', t => {
  const { root, options, capability, deliveries } = fixture(t, 160);
  const copy = { ...options, dbPath: join(root, 'copy', 'platform.sqlite'), witnessPath: join(root, 'copy-witness.sqlite') };
  mkdirSync(dirname(copy.dbPath));
  for (const key of ['dbPath', 'witnessPath']) copyFileSync(options[key], copy[key]);
  const audit = db => db.prepare('SELECT * FROM platform_audit ORDER BY id').all();
  const originalAudit = inspectDb(copy.dbPath, audit);
  const witness = readFileSync(copy.witnessPath);
  const dry = maintainControl(copy, { execute: false });
  assert.deepEqual(dry.removed, { platform_control_outbox: 220, platform_control_policies: 220, platform_signed_delivery: 220 });
  assert.deepEqual(readFileSync(copy.dbPath), readFileSync(options.dbPath));
  assert.deepEqual(readdirSync(dirname(copy.dbPath)), ['platform.sqlite']);
  const result = maintainControl(copy, vacuum);
  t.diagnostic(JSON.stringify(result));
  assert.deepEqual(result.removed, dry.removed);
  assert.ok(result.after.bytes < result.before.bytes && result.after.pages < result.before.pages);
  assert.equal(result.after.foreignKeyErrors, 0);
  assert.equal(result.after.integrity, 'ok');
  assert.ok(Object.values(maintainControl(copy, execute).removed).every(n => !n));
  assert.deepEqual(readFileSync(copy.witnessPath), witness);
  const store = new PlatformStore(copy);
  try {
    assert.deepEqual(audit(store.db), originalAudit);
    const control = new PlatformControl(store, capability);
    const id = deliveries[0].operationId;
    const view = control.consoleOperation(admin, id, now);
    assert.equal(view.deliveryTracking, 'historical');
    assert.equal(view.operation.status, 'applied');
    assert.match(consoleOperation(context, view), /历史请求缺少/);
    assert.match(consoleAudit(context, store, id), /control.submit.*操作状态.*applied/);
    assert.match(consoleAudit(context, store, id), /control.ack.*Bridge 已生效/);
    assert.match(consoleAudit(context, store, id), /control.ack.*投递明细不可用/);
    const last = deliveries.at(-1);
    const poll = control.poll(first, 0, 1, [last.operationId]);
    assert.deepEqual(poll.reconciliation[0].delivery, last);
    assert.equal(poll.deliveries[0].cursor, last.cursor + 1);
    const next = ack(first, poll.deliveries[0]);
    control.ack(first, next);
    assert.deepEqual(control.ack(first, next).ack, next);
    assert.equal(control.snapshot(first).policyRevision, next.resultRevision);
    const host = control.consoleHosts(admin, now, true).find(row => row.host.hostId === first);
    assert.equal(control.consoleHostAccess(admin, host, true).members[0].current, true);
  } finally { store.close(); }
});

test('independent retention guards, exact host and revision, malformed or untrusted evidence retained', t => {
  const { options, deliveries } = fixture(t, 70);
  inspectDb(options.dbPath, db => {
    const change = (cursor, sql, ...params) => db.prepare(`UPDATE platform_control_outbox SET ${sql} WHERE host_id=? AND cursor=?`).run(...params, first, cursor);
    change(2, 'ack=NULL');
    change(3, 'ack=?', JSON.stringify(ack(first, deliveries[2], 'unknown')));
    change(4, 'ack_at=NULL');
    change(5, 'ack_at=?', now - 30 * day);
    change(6, "ack='{' ");
    change(7, "body='{' ");
    change(8, 'queued_at=NULL');
    const loginSessionId = platformId('ls_');
    const revocation = { schemaVersion: 1, accountId: admin, hostId: first, operationId: deliveries[8].operationId, loginSessionId,
      revokedAt: old, maxIssuedLeaseExpiresAt: old + 1000, retainUntil: platformRevocationRetainUntil(old + 1000, old) };
    db.prepare('INSERT INTO platform_control_revocations VALUES(?,?,?,?)').run(first, loginSessionId, revocation.retainUntil, JSON.stringify(revocation));
    const other = JSON.parse(db.prepare('SELECT body FROM platform_control_outbox WHERE host_id=? AND cursor=9').get(second).body);
    other.operationId = revocation.operationId;
    db.prepare('UPDATE platform_control_outbox SET operation_id=?,body=?,ack=? WHERE host_id=? AND cursor=9')
      .run(other.operationId, JSON.stringify(other), JSON.stringify(ack(second, other)), second);
    db.prepare('UPDATE platform_control_hosts SET consumed_cursor=10 WHERE host_id=?').run(first);
    db.prepare(`UPDATE platform_control_hosts SET entity=json_set(entity,'$.appliedRevision',12) WHERE host_id=?`).run(second);
    db.prepare(`UPDATE platform_signed_delivery SET envelope='{' WHERE object_id=?`).run(`${second}:2`);
    db.prepare(`UPDATE platform_signed_delivery SET envelope=json_set(envelope,'$.payload.hostId',?) WHERE object_id=?`).run(first, `${second}:3`);
    db.prepare(`INSERT INTO platform_signed_delivery VALUES('login-revocation','untouched','{}')`).run();
  });
  maintainControl(options, execute);
  inspectDb(options.dbPath, db => {
    const retained = (host, cursor) => !!db.prepare('SELECT 1 FROM platform_control_outbox WHERE host_id=? AND cursor=?').get(host, cursor);
    for (const cursor of [2,3,4,5,6,7,8,9,11,12,21,70]) assert.ok(retained(first, cursor), `protected ${cursor}`);
    assert.ok(!retained(first, 1) && !retained(first, 10));
    assert.ok(!retained(second, 9) && !retained(second, 10) && retained(second, 11));
    assert.ok(db.prepare('SELECT 1 FROM platform_control_policies WHERE host_id=? AND revision=3').get(first));
    const envelope = db.prepare('SELECT 1 FROM platform_signed_delivery WHERE object_id=?');
    for (const id of ['untouched', `${second}:2`, `${second}:3`, `${first}:3`, `${second}:12`]) assert.ok(envelope.get(id));
    assert.equal(envelope.get(`${second}:4`), undefined);
    assert.doesNotThrow(() => consoleAudit(context, { db }));
  });
});

test('unexpired host-policy envelopes survive even if both history references are retired', t => {
  const { options } = fixture(t, 4, now);
  inspectDb(options.dbPath, db => db.prepare('UPDATE platform_control_outbox SET queued_at=?,ack_at=?').run(old, old));
  const result = maintainControl(options, { execute: true, policy: { keep: 1, days: 10 } });
  assert.deepEqual(result.removed, { platform_control_outbox: 6, platform_control_policies: 6, platform_signed_delivery: 0 });
});

test('timer bounds scans, advances past protected rows and leaves recent and invalid hosts alone', t => {
  const { options } = fixture(t, 75);
  const witness = readFileSync(options.witnessPath);
  inspectDb(options.dbPath, db => {
    db.prepare(`UPDATE platform_control_hosts SET entity='{' WHERE host_id=?`).run(first);
    db.prepare(`UPDATE platform_control_outbox SET ack_at=? WHERE host_id=? AND cursor=1`).run(now - 29 * day, second);
    db.prepare(`UPDATE platform_control_outbox SET ack_at=? WHERE host_id=? AND cursor=2`).run(now - 30 * day, second);
  });
  t.mock.timers.enable({ apis: ['setInterval'] });
  const timer = scheduleControlMaintenance(options);
  try {
    t.mock.timers.tick(600000);
    inspectDb(options.dbPath, db => {
      const cursors = host => db.prepare('SELECT cursor FROM platform_control_outbox WHERE host_id=? ORDER BY cursor').all(host).map(r => r.cursor);
      assert.equal(cursors(first).length, 75);
      assert.deepEqual(cursors(second).slice(0, 4), [1, 2, 26, 27]);
      db.prepare('UPDATE platform_control_outbox SET ack_at=? WHERE host_id=? AND cursor<=2').run(old, second);
    });
    t.mock.timers.tick(600000);
    t.mock.timers.tick(600000);
    inspectDb(options.dbPath, db => assert.equal(db.prepare('SELECT count(*) AS n FROM platform_control_outbox WHERE host_id=?').get(second).n, 50));
  } finally { clearInterval(timer); }
  assert.deepEqual(readFileSync(options.witnessPath), witness);
});

test('closed WAL is refused without creating sidecars', t => {
  const { options } = fixture(t);
  inspectDb(options.dbPath, db => db.exec('PRAGMA journal_mode=WAL'));
  assert.throws(() => maintainControl(options, { execute: false }), /rollback-journal/);
  assert.deepEqual(readdirSync(dirname(options.dbPath)), ['platform.sqlite']);
});

test('lock, invalid policy, trigger failure and generation gap all fail closed', t => {
  const { options } = fixture(t, 4);
  const mode = { execute: true, policy: retention('1', '1') };
  const lock = platformServiceLock(options.dbPath);
  try { assert.throws(() => maintainControl(options, vacuum), /stop the platform/); } finally { lock.close(); }
  assert.throws(() => maintainControl(options, { ...execute, vacuum: true }), /offline/);
  assert.throws(() => retention('0', '30'), /positive/);
  inspectDb(options.dbPath, db => db.exec(`CREATE TRIGGER deny BEFORE DELETE ON platform_control_policies BEGIN SELECT RAISE(ABORT,'deny'); END`));
  const witness = readFileSync(options.witnessPath);
  assert.throws(() => maintainControl(options, mode), /deny/);
  inspectDb(options.dbPath, db => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM platform_control_outbox').get().n, 8);
    db.exec('UPDATE platform_meta SET generation=generation+1');
  });
  assert.throws(() => maintainControl(options, mode), { code: 'trust/rollback' });
  assert.deepEqual(readFileSync(options.witnessPath), witness);
});

test('CLI rejects ambiguous modes and discards only the requested draft revision with audit', async t => {
  const { options } = fixture(t);
  const args = { 'data-dir': dirname(options.dbPath), origin: options.origin, witness: options.witnessPath };
  await assert.rejects(runPlatformCommand('platform-maintain', { ...args, target: 'control', execute: true, 'dry-run': true }), /exactly one/);
  const store = new PlatformStore(options);
  const catalog = new PlatformReleaseCatalog(store, join(args['data-dir'], 'release-catalog'));
  let draft;
  try {
    catalog.recover();
    draft = catalog.createDraft({ product: 'app', version: '1.2.3', versionCode: 12, compatibility: { protocol: 'mobile/v3', capabilities: ['mobile-update'] } }, 'test', () => {});
  } finally { catalog.close(); store.close(); }
  const discard = revision => runPlatformCommand('platform-discard-draft', { ...args, execute: true, 'release-id': draft.releaseId, 'expected-revision': String(revision) });
  await assert.rejects(discard(draft.revision + 1), { code: 'release/revision-conflict' });
  await discard(draft.revision);
  inspectDb(options.dbPath, db => assert.equal(db.prepare("SELECT actor FROM platform_audit WHERE event='release/draft-discarded' AND subject=?").get(draft.releaseId).actor, 'local:operator'));
});
