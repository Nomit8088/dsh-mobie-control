import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CAP_UPGRADE_OBSERVATION, parseUpgradeObservation } from '@dsh-mobile/protocol';
import { PlatformBots } from '../src/platform-bots.ts';
import { platformId, sha256 } from '../src/platform-common.ts';
import { PlatformControl } from '../src/platform-control.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { PlatformVersionInventory } from '../src/platform-version.ts';
import { GATEWAY_VERSION } from '../src/types.ts';
import { removePushSchema } from './push-schema-fixture.mjs';

const NOW = 1_800_000_000_000;
const hostId = `h_${'1'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;
const hostInput = {
  hostId, publicKey: Buffer.alloc(32, 1).toString('base64url'), displayName: 'Host fixture', description: '',
  osVersion: 'fixture', bridgeVersion: '1.2.3', dshVersion: '0.2.3-rc.1',
};

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-version-inventory-'));
  let now = NOW;
  const options = { dbPath: join(dir, 'authority.sqlite'), witnessPath: join(dir, 'witness.sqlite'),
    origin: 'https://gateway.fixture.example.com', clock: { wall: () => now, monotonic: () => now - NOW } };
  let store = new PlatformStore({ ...options, initialize: true });
  t.after(() => { try { store.close(); } finally { rmSync(dir, { force: true, recursive: true }); } });
  return { get store() { return store; }, advance: ms => { now += ms; return now; }, reopen() {
    store.close();
    store = new PlatformStore(options);
  } };
}

function addAccount(store, username) {
  const accountId = platformId('acc_');
  store.transaction(now => store.db.prepare(`INSERT INTO platform_users
    (account_id,username,display_name,role,status,account_epoch,password_hash,created_at,updated_at)
    VALUES(?,?,?,'user','active',1,'fixture-hash',?,?)`).run(accountId, username, username, now, now));
  return accountId;
}

function reportHost(store, control, inventory, input = hostInput) {
  const now = store.transaction(now => {
    inventory.recordHostRegistration(control.registerHost(input), now);
    return now;
  });
  control.noteHostContact(input.hostId, now);
}

test('v2 migration keeps registered hosts and phones with honest never-reported timestamps', t => {
  const fixture = setup(t);
  const accountId = addAccount(fixture.store, 'legacy');
  const control = new PlatformControl(fixture.store);
  const host = control.registerHost(hostInput);
  const { registrationId } = control.registerPhone(accountId, { deviceId, publicKey: Buffer.alloc(32, 4).toString('base64url') });
  removePushSchema(fixture.store.db);
  fixture.store.db.exec(`DROP TABLE platform_overlay_outbox; DROP TABLE platform_overlay_nodes; ALTER TABLE platform_control_hosts DROP COLUMN display_alias; ALTER TABLE platform_control_phones DROP COLUMN display_alias;
    DROP TABLE platform_resource_empty_reports; DROP TABLE platform_resource_operations;
    DROP TABLE platform_resource_grants; DROP TABLE platform_resource_registrations;
    DROP TABLE platform_host_versions; DROP TABLE platform_app_versions;
    DROP INDEX IF EXISTS platform_control_recent_ack;
    DROP INDEX platform_control_parent_deliveries;
    ALTER TABLE platform_control_outbox DROP COLUMN parent_operation_id;
    ALTER TABLE platform_control_outbox DROP COLUMN queued_at;
    ALTER TABLE platform_control_outbox DROP COLUMN ack_at;
    ALTER TABLE platform_control_operations DROP COLUMN delivery_tracking;
    PRAGMA user_version=2;`);
  fixture.reopen();
  const { store } = fixture;
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 24);
  const inventory = new PlatformVersionInventory(store, new PlatformControl(store));
  assert.deepEqual(inventory.list({ hostId }).items.map(({ product, version, lastReportedAt, status }) =>
    [product, version, lastReportedAt, status]), [['bridge', null, null, 'never'], ['dsh', null, null, 'never']]);
  assert.deepEqual(inventory.list({ accountId, registrationId }).items.map(({ version, status }) => [version, status]), [[null, 'never']]);
  assert.deepEqual(new PlatformControl(store).hostKey(hostId), { publicKey: host.publicKey, keyFingerprint: host.hostKeyFingerprint });
});

test('host registrations deduplicate versions while polls advance presence only', t => {
  const fixture = setup(t);
  const { store } = fixture;
  const control = new PlatformControl(store);
  const inventory = new PlatformVersionInventory(store, control);
  reportHost(store, control, inventory);
  assert.deepEqual(inventory.list({ hostId }).items.map(({ product, version, lastReportedAt, lastSeenAt, status, hostContact }) =>
    [product, version, lastReportedAt, lastSeenAt, status, hostContact]),
  [['bridge', '1.2.3', NOW, NOW, 'reported', 'online'], ['dsh', '0.2.3-rc.1', NOW, NOW, 'reported', 'online']]);
  const seen = fixture.advance(59_000);
  store.transaction(now => inventory.recordHostContact(hostId, now));
  control.noteHostContact(hostId, seen);
  const assertContact = expected => {
    const [row] = inventory.list({ product: 'bridge' }).items;
    assert.equal(row.hostContact, expected);
    assert.equal(row.hostContact, control.hostContact(hostId, fixture.advance(0)).contact);
    assert.equal(row.status, 'reported');
    assert.equal(row.lastReportedAt, NOW);
    assert.equal(row.lastSeenAt, seen);
  };
  fixture.advance(59_999);
  assertContact('online');
  fixture.advance(1);
  assertContact('offline');
  fixture.advance(30_000);
  assertContact('offline');
  const reported = fixture.advance(1);
  reportHost(store, control, inventory, { ...hostInput, bridgeVersion: '1.2.4', dshVersion: 'unknown' });
  const rows = inventory.list({ hostId }).items;
  assert.deepEqual(rows.map(({ version, lastReportedAt, status }) => [version, lastReportedAt, status]),
    [['1.2.4', reported, 'reported'], [null, reported, 'reported']]);
  const gateway = inventory.list({ product: 'gateway' }).items[0];
  assert.equal(gateway.version, GATEWAY_VERSION);
  assert.equal(gateway.status, 'reported');
  assert.equal(gateway.lastReportedAt, NOW);
  fixture.reopen();
  const restartedControl = new PlatformControl(fixture.store);
  const restartedInventory = new PlatformVersionInventory(fixture.store, restartedControl);
  const [restarted] = restartedInventory.list({ product: 'bridge' }).items;
  assert.equal(restarted.hostContact, restartedControl.hostContact(hostId, reported).contact);
  assert.equal(restarted.hostContact, 'unobserved');
  assert.equal(restarted.lastSeenAt, reported);
  assert.equal(restarted.lastReportedAt, reported);
});

test('installation reports match account, device and key; updates, filters and pagination stay distinct', t => {
  const fixture = setup(t);
  const { store } = fixture;
  const control = new PlatformControl(store);
  const inventory = new PlatformVersionInventory(store, control);
  const accountId = addAccount(store, 'alice');
  const otherAccount = addAccount(store, 'bob');
  const publicKey = Buffer.alloc(32, 5).toString('base64url');
  const keyFingerprint = sha256(Buffer.from(publicKey, 'base64url'));
  const report = (identity, versionName, versionCode) => store.transaction(now =>
    inventory.recordApp({ deviceId, keyFingerprint, ...identity }, { versionName, versionCode }, now));
  report({ accountId }, '2.0.0', 20);
  report({ accountId: otherAccount }, '3.0.0', 30);
  const registration = store.transaction(() => {
    const result = control.registerPhone(accountId, { deviceId, publicKey });
    inventory.bindPhoneRegistration(result);
    return result;
  });
  const otherKey = 'f'.repeat(64);
  report({ accountId, keyFingerprint: otherKey }, '4.0.0', 40);
  const reverted = fixture.advance(1);
  report({ accountId }, '1.0.0', 10);
  fixture.advance(86_400_000);
  const alice = inventory.list({ accountId, deviceId, product: 'app' });
  assert.equal(alice.items.length, 2);
  const observed = alice.items.find(row => row.registrationId === registration.registrationId);
  assert.deepEqual([observed.version, observed.versionCode, observed.lastReportedAt, observed.status], ['1.0.0', 10, reverted, 'offline']);
  assert.equal(alice.items.find(row => row.registrationId === null).version, '4.0.0');
  const bob = inventory.list({ accountId: otherAccount, deviceId, product: 'app' });
  assert.deepEqual(bob.items.map(row => [row.registrationId, row.version]), [[null, '3.0.0']]);
  assert.deepEqual(inventory.list({ accountId: otherAccount, registrationId: registration.registrationId }).items, []);
  const first = inventory.list({ product: 'app', limit: 2 });
  const second = inventory.list({ product: 'app', limit: 2, cursor: first.nextCursor });
  assert.equal(first.items.length, 2);
  assert.equal(second.items.length, 1);
  assert.equal(second.nextCursor, null);
  assert.deepEqual([...first.items, ...second.items], inventory.list({ product: 'app' }).items);
  assert.throws(() => inventory.list({ limit: 101 }), { code: 'request/invalid' });
  assert.throws(() => inventory.list({ cursor: 'bad' }), { code: 'request/invalid' });
});

const observation = {
  capability: CAP_UPGRADE_OBSERVATION, protocol: 'bot/v1', capabilities: ['bot/v1/core'], databaseVersion: 2,
  actualReference: `sha256:${'a'.repeat(64)}`, health: 'healthy', busy: false, busyReasons: [], upgradeCapabilities: [],
};

test('observation validates strict bounded product-specific fields and preserves unknowns', () => {
  const unknown = { ...observation, health: 'unknown', busy: null, databaseVersion: null, actualReference: null };
  assert.deepEqual(parseUpgradeObservation(unknown, 'bot-runtime'), unknown);
  for (const patch of [{ capability: null }, { nodeId: 'spoof' }, { health: 'ok' }, { busy: true }, { busyReasons: ['chat'] },
    { busy: true, busyReasons: ['agent'] }, { busy: true, busyReasons: ['chat', 'chat'] }, { databaseVersion: 0 },
    { actualReference: 'repo:latest' }, { actualReference: `sha256:${'A'.repeat(64)}` }, { capabilities: ['a', 'a'] },
    { protocol: 'x'.repeat(129) }, { upgradeCapabilities: ['upgrade/v1/bridge-supervisor'] }, { capabilities: ['upgrade/v1/drain'] }]) {
    assert.equal(parseUpgradeObservation({ ...observation, ...patch }, 'bot-runtime'), null, JSON.stringify(patch));
  }
});

test('inventory isolates approved targets, registration, contact, freshness, restart and auth epochs', t => {
  const f = setup(t);
  const control = new PlatformControl(f.store);
  const inventory = new PlatformVersionInventory(f.store, control);
  const bots = new PlatformBots(f.store, control);
  const nodes = [1, 2].map(i => {
    const nodeId = `bn_${String(i).repeat(32)}`;
    const node = bots.registerNode({ schemaVersion: 1, nodeId, publicKey: Buffer.alloc(32, i).toString('base64url'),
      displayName: `Node ${i}`, transport: 'public-wss', endpoint: `wss://bots${i}.example.com/bot/v1`,
      tlsSpkiSha256B64: null, runtimeVersion: `1.0.${i}` });
    inventory.resetObservation(nodeId, node.nodeEpoch, NOW);
    return nodeId;
  });
  const [nodeId, other] = nodes;
  const row = () => inventory.list({ nodeId }).items[0];
  const send = value => f.store.transaction(now => inventory.recordObservation('bot-runtime', nodeId, value, now));
  assert.equal(row().authorized, false);
  assert.throws(() => send(observation), { code: 'permission/denied' });
  f.store.db.prepare("UPDATE platform_bot_nodes SET approval='approved',node_epoch=2 WHERE node_id=?").run(nodeId);
  assert.equal(row().observation, null);
  send(observation);
  assert.deepEqual(row().observation, observation);
  assert.equal(inventory.list({ nodeId: other }).items[0].observation, null);
  assert.deepEqual(inventory.list({ nodeId, hostId }).items, []);
  assert.deepEqual(inventory.list({ nodeId, accountId: platformId('acc_') }).items, []);
  assert.throws(() => inventory.list({ nodeId: hostId }), { code: 'request/invalid' });
  const first = inventory.list({ product: 'bot-runtime', limit: 1 });
  const second = inventory.list({ product: 'bot-runtime', limit: 1, cursor: first.nextCursor });
  assert.deepEqual([...first.items, ...second.items].map(i => [i.nodeId, i.version]), [[nodeId, '1.0.1'], [other, '1.0.2']]);
  assert.equal(second.nextCursor, null);
  const later = f.advance(1000);
  const busy = { ...observation, busy: true, busyReasons: ['chat'], health: 'degraded' };
  send(busy);
  assert.equal(row().lastReportedAt, NOW);
  assert.equal(row().observedAt, later);
  assert.deepEqual(row().observation, busy);
  f.advance(60_000);
  assert.equal(row().hostContact, 'offline');
  assert.equal(row().observation, null);
  f.store.db.prepare('UPDATE platform_bot_nodes SET last_contact_at=? WHERE node_id=?').run(f.advance(1), nodeId);
  assert.equal(row().hostContact, 'online');
  assert.equal(row().observation, null);
  send(observation);
  f.store.db.prepare('UPDATE platform_bot_nodes SET node_epoch=3 WHERE node_id=?').run(nodeId);
  assert.equal(row().observation, null);
  send(observation);
  inventory.resetObservation(nodeId, 3, f.advance(1));
  assert.throws(() => inventory.recordObservation('bot-runtime', nodeId, busy, f.advance(1), later), { code: 'permission/denied' });
  assert.equal(row().observation, null);
  reportHost(f.store, control, inventory);
  const bridge = { ...observation, protocol: 'mobile/v3', databaseVersion: null, capabilities: [], busy: true, busyReasons: ['agent'] };
  const host = () => inventory.list({ product: 'bridge' }).items[0];
  assert.throws(() => inventory.recordObservation('bridge', hostId, bridge, later), { code: 'permission/denied' });
  f.store.db.prepare("UPDATE platform_control_hosts SET entity=json_set(entity,'$.approval','approved') WHERE host_id=?").run(hostId);
  f.store.transaction(now => inventory.recordObservation('bridge', hostId, bridge, now));
  assert.deepEqual(host().observation, bridge);
  assert.equal(inventory.list({ product: 'dsh' }).items[0].observation, null);
  reportHost(f.store, control, inventory);
  assert.equal(host().observation, null);
  send(busy);
  f.reopen();
  const restored = new PlatformVersionInventory(f.store, new PlatformControl(f.store));
  assert.deepEqual(restored.list({ nodeId }).items[0].observation, busy);
  f.advance(60_000);
  assert.equal(restored.list({ nodeId }).items[0].observation, null);
});
