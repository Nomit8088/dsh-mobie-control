import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import {
  closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_KEY_PREPUBLISH_MS,
  platformSigningBytes, verifyPlatformTimeResponse,
} from '@dsh-mobile/protocol';
import { GatewayDb } from '../src/db.ts';
import { PlatformSigning, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { removePushSchema, removeWebhookSchema } from './push-schema-fixture.mjs';

const origin = 'https://platform.fixture.example.com';
const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const storeUrl = new URL('../src/platform-store.ts', import.meta.url).href;
const serverUrl = new URL('../src/platform-server.ts', import.meta.url).href;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const pem = key => key.privateKey.export({ type: 'pkcs8', format: 'pem' });
const lifetime = PLATFORM_CHALLENGE_LIFETIME_MS;
const epoch = 1_800_000_000_000;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-platform-storage-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dataDir = join(root, 'authority');
  const witnessDir = join(root, 'witness');
  const key = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pem(key), { mode: 0o600 });
  const options = { dbPath: join(dataDir, 'platform.sqlite'), witnessPath: join(witnessDir, 'witness.sqlite'), origin };
  const dataArgs = ['--data-dir', dataDir];
  const writerArgs = [...dataArgs, '--origin', origin, '--witness', options.witnessPath];
  return { root, dataDir, witnessDir, options, key, dataArgs, writerArgs, initArgs: [...writerArgs, '--signing-key-file', keyPath] };
}

function withSqlite(path, fn) {
  const db = new DatabaseSync(path);
  try { return fn(db); } finally { db.close(); }
}

function files(dir) {
  if (!existsSync(dir)) return null;
  return Object.fromEntries(readdirSync(dir, { withFileTypes: true }).map(entry => {
    const path = join(dir, entry.name);
    return [entry.name, entry.isDirectory() ? files(path) : digest(readFileSync(path))];
  }));
}

function futureDb(path, schema, journal) {
  const db = new DatabaseSync(path);
  let keepOpen = false;
  try {
    if (journal !== 'rollback journal') db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    db.exec(`BEGIN; CREATE TABLE future_data (value TEXT NOT NULL); INSERT INTO future_data VALUES ('preserve me'); ${schema} COMMIT;`);
    if (journal === 'live WAL') {
      // Keep the future schema committed in WAL only. Copying just the primary would miss it.
      keepOpen = true;
      return db;
    }
  } finally {
    if (!keepOpen) db.close();
  }
}

// Numeric descriptors avoid the default pipes and IPC channel on Windows.
function startNode(root, label, args, env = process.env) {
  const stdoutPath = join(root, `${label}.stdout`);
  const stderrPath = join(root, `${label}.stderr`);
  const stdout = openSync(stdoutPath, 'wx', 0o600);
  const stderr = openSync(stderrPath, 'wx', 0o600);
  const flags = process.execArgv.filter(arg => arg === '--experimental-transform-types');
  let child;
  try { child = spawn(process.execPath, [...flags, ...args], { env, stdio: ['ignore', stdout, stderr] }); }
  finally { closeSync(stdout); closeSync(stderr); }
  return new Promise((resolve, reject) => {
    let spawnError;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 15_000);
    child.once('error', error => { spawnError = error; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (spawnError) return reject(spawnError);
      const stderr = readFileSync(stderrPath, 'utf8');
      if (timedOut) return reject(new Error(`${label} timed out (${signal}): ${stderr}`));
      resolve({ code, signal, stdout: readFileSync(stdoutPath, 'utf8'), stderr });
    });
  });
}

function cli(f, label, command, args) {
  return startNode(f.root, label, [cliPath, command, ...args]);
}

function success(result) {
  assert.equal(result.signal, null);
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function failure(result, error) {
  assert.equal(result.signal, null);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, error);
  assert.equal(result.stdout, '');
}

const platformFuture = 'PRAGMA application_id=0x43455450; PRAGMA user_version=11;';
const distributionFuture = `CREATE TABLE gateway_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT INTO gateway_meta VALUES ('distribution_schema', '2');`;

for (const journal of ['rollback journal', 'live WAL', 'closed WAL']) {
  test(`future schemas are rejected without changing files (${journal})`, async t => {
    for (const [command, file, schema, error] of [
      ['platform-status', 'platform.sqlite', platformFuture, /unsupported or foreign platform SQLite schema/],
      ['platform-audit', 'platform.sqlite', platformFuture, /unsupported or foreign platform SQLite schema/],
      ['platform-init', 'platform.sqlite', platformFuture, /unsupported or foreign platform SQLite schema/],
      ['status', 'gateway.sqlite', distributionFuture, /unsupported distribution SQLite schema/],
      ['audit', 'gateway.sqlite', distributionFuture, /unsupported distribution SQLite schema/],
      ['distribution init', 'gateway.sqlite', distributionFuture, /unsupported distribution SQLite schema/],
    ]) {
      await t.test(command, async context => {
        const f = fixture(context);
        mkdirSync(f.dataDir);
        const path = join(f.dataDir, file);
        const db = futureDb(path, schema, journal);
        try {
          const before = files(f.dataDir);
          const expected = journal === 'live WAL' ? [file, `${file}-shm`, `${file}-wal`] : [file];
          assert.deepEqual(Object.keys(before).sort(), expected);
          if (command === 'distribution init') {
            // GatewayDb's writer constructor is the distribution initializer used by start.
            assert.throws(() => new GatewayDb(path).close(), error);
          } else {
            const args = command === 'platform-init' ? f.initArgs : f.dataArgs;
            failure(await cli(f, command, command, args), error);
          }
          assert.deepEqual(files(f.dataDir), before);
          assert.equal(files(f.witnessDir), null);
        } finally { db?.close(); }
      });
    }
  });
}

test('version 1 authority stores migrate the fixed-domain and version inventory schemas on open', async t => {
  const f = fixture(t);
  const store = new PlatformStore({ ...f.options, initialize: true });
  const issuer = store.issuer;
  store.close();
  // Reconstruct a version 1 authority: the pre-fixed-domain schema plus its user_version marker.
  withSqlite(f.options.dbPath, db => {
    removePushSchema(db);
    db.exec(`DROP TABLE platform_overlay_outbox; DROP TABLE platform_overlay_nodes; ALTER TABLE platform_control_hosts DROP COLUMN display_alias; ALTER TABLE platform_control_phones DROP COLUMN display_alias;
    DROP TABLE platform_resource_empty_reports; DROP TABLE platform_resource_operations; DROP TABLE platform_resource_grants; DROP TABLE platform_resource_registrations;
      DROP TABLE platform_host_versions; DROP TABLE platform_app_versions;
      DROP TABLE platform_fixed_claims; DROP TABLE platform_fixed_hosts;
      DROP INDEX platform_control_parent_deliveries;
      ALTER TABLE platform_control_outbox DROP COLUMN parent_operation_id;
      ALTER TABLE platform_control_outbox DROP COLUMN queued_at;
      ALTER TABLE platform_control_outbox DROP COLUMN ack_at;
      ALTER TABLE platform_control_operations DROP COLUMN delivery_tracking;
      PRAGMA user_version=1;`);
  });
  const reopened = new PlatformStore(f.options);
  try {
    assert.equal(reopened.issuer, issuer);
    assert.deepEqual(withSqlite(f.options.dbPath, db => ({
      version: Number(db.prepare('PRAGMA user_version').get()?.user_version),
      tables: db.prepare(`SELECT name FROM sqlite_schema WHERE type='table'
        AND (name LIKE 'platform_fixed_%' OR name LIKE 'platform_%_versions') ORDER BY name`).all().map(row => row.name),
    })), { version: 11, tables: ['platform_app_versions', 'platform_fixed_claims', 'platform_fixed_hosts', 'platform_host_versions'] });
  } finally { reopened.close(); }
});

test('version 8 authority acquires empty push tables and retains the same authority identity', t => {
  const f = fixture(t);
  const original = new PlatformStore({ ...f.options, initialize: true });
  const issuer = original.issuer;
  original.close();
  withSqlite(f.options.dbPath, db => {
    removePushSchema(db);
    db.exec('PRAGMA user_version=8;');
  });
  const migrated = new PlatformStore(f.options);
  try {
    assert.equal(migrated.issuer, issuer);
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 11);
    assert.equal(migrated.db.prepare('SELECT count(*) AS n FROM platform_push_deliveries').get().n, 0);
    assert.equal(migrated.db.prepare('SELECT count(*) AS n FROM platform_push_channels').get().n, 0);
  } finally { migrated.close(); }
});

test('version 9 authorities migrate to the NAS catalog without importing grants', t => {
  const f = fixture(t);
  const original = new PlatformStore({ ...f.options, initialize: true });
  const issuer = original.issuer;
  original.close();
  withSqlite(f.options.dbPath, db => {
    removeWebhookSchema(db);
    db.exec(`DROP TABLE platform_nas_grants; DROP TABLE platform_nas_paths;
      DROP TABLE platform_nas_resources; PRAGMA user_version=9;`);
  });
  const migrated = new PlatformStore(f.options);
  try {
    assert.equal(migrated.issuer, issuer);
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 11);
    for (const table of ['platform_nas_resources', 'platform_nas_paths', 'platform_nas_grants']) {
      assert.equal(migrated.db.prepare(`SELECT count(*) AS total FROM ${table}`).get().total, 0);
    }
  } finally { migrated.close(); }
});

test('version 10 authorities migrate to the webhook push tables cleanly', t => {
  const f = fixture(t);
  const original = new PlatformStore({ ...f.options, initialize: true });
  const issuer = original.issuer;
  original.close();
  withSqlite(f.options.dbPath, db => {
    removeWebhookSchema(db);
    db.exec('PRAGMA user_version=10;');
  });
  const migrated = new PlatformStore(f.options);
  try {
    assert.equal(migrated.issuer, issuer);
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 11);
    for (const table of ['platform_push_webhooks', 'platform_webhook_deliveries']) {
      assert.equal(migrated.db.prepare(`SELECT count(*) AS total FROM ${table}`).get().total, 0);
    }
  } finally { migrated.close(); }
});

test('version 2 authority stores without fixed-domain tables are rejected', async t => {
  const f = fixture(t);
  new PlatformStore({ ...f.options, initialize: true }).close();
  // Keep the version 2 marker but remove the tables that marker now promises.
  withSqlite(f.options.dbPath, db => {
    removePushSchema(db);
    db.exec(`DROP TABLE platform_host_versions; DROP TABLE platform_app_versions;
      DROP TABLE platform_fixed_claims; DROP TABLE platform_fixed_hosts; PRAGMA user_version=2;`);
  });
  const error = /unsupported or foreign platform SQLite schema/;
  assert.throws(() => new PlatformStore(f.options), error);
  assert.throws(() => new PlatformStore({ ...f.options, initialize: true }), error);
  assert.throws(() => PlatformStore.inspect(f.options.dbPath), error);
});

const gateLoader = 'data:text/javascript,' + encodeURIComponent(`
  import { existsSync, writeFileSync } from 'node:fs';
  import { setTimeout as delay } from 'node:timers/promises';
  writeFileSync(process.env.CETUS_TEST_READY, String(process.pid));
  while (!existsSync(process.env.CETUS_TEST_GATE)) await delay(10);
`);

function platformSnapshot(f) {
  return withSqlite(f.options.dbPath, db => ({
    meta: db.prepare('SELECT issuer,generation,trusted_now FROM platform_meta').get(),
    users: db.prepare('SELECT account_id,username,role,status FROM platform_users ORDER BY username').all(),
    credentials: db.prepare('SELECT credential_id,account_id,purpose,token_hash,invalidated_at FROM platform_credentials ORDER BY rowid').all(),
    audit: db.prepare('SELECT event,actor,subject,detail FROM platform_audit ORDER BY id').all(),
    trust: db.prepare('SELECT state,envelope FROM platform_trust').get(),
    keysets: db.prepare('SELECT version,envelope FROM platform_keysets ORDER BY version').all(),
    deliveries: db.prepare('SELECT purpose,object_id,envelope FROM platform_signed_delivery ORDER BY purpose,object_id').all(),
    witness: withSqlite(f.options.witnessPath, witness => witness.prepare('SELECT issuer,generation FROM platform_witness').get()),
  }));
}

test('competing CLI bootstrap processes persist exactly one administrator and activation', async t => {
  const f = fixture(t);
  const initialized = success(await cli(f, 'init', 'platform-init', f.initArgs));
  const initial = platformSnapshot(f);
  const gate = join(f.root, 'go');
  const users = ['first.admin', 'second.admin'];
  const ready = users.map(user => join(f.root, `${user}.ready`));
  const contenders = users.map((user, index) => startNode(f.root, user,
    ['--import', gateLoader, cliPath, 'platform-bootstrap', ...f.writerArgs, '--username', user],
    { ...process.env, CETUS_TEST_READY: ready[index], CETUS_TEST_GATE: gate }));
  const joined = Promise.allSettled(contenders);
  let outcomes;
  try {
    const deadline = performance.now() + 5_000;
    while (!ready.every(existsSync) && performance.now() < deadline) await delay(10);
    assert.ok(ready.every(existsSync), 'both CLI children must reach the barrier');
    assert.notEqual(readFileSync(ready[0], 'utf8'), readFileSync(ready[1], 'utf8'));
  } finally {
    writeFileSync(gate, 'go');
    outcomes = await joined;
  }
  const results = outcomes.map(outcome => {
    if (outcome.status === 'rejected') throw outcome.reason;
    return outcome.value;
  });
  assert.deepEqual(results.map(result => result.code).sort(), [0, 1]);
  const winner = results.findIndex(result => result.code === 0);
  const issue = success(results[winner]);
  failure(results[1 - winner], /operation\/conflict/);
  assert.equal(issue.account.username, users[winner]);
  assert.equal(issue.purpose, 'activate');
  assert.equal(Buffer.from(issue.token, 'base64url').length, 32);

  const after = platformSnapshot(f);
  assert.equal(after.meta.issuer, initialized.issuer);
  assert.equal(after.meta.generation, initial.meta.generation + 1);
  assert.equal(after.witness.issuer, after.meta.issuer);
  assert.equal(after.witness.generation, after.meta.generation);
  assert.deepEqual(after.users.map(row => ({ ...row })), [{ account_id: issue.account.accountId,
    username: users[winner], role: 'admin', status: 'invited' }]);
  assert.equal(after.credentials.length, 1);
  assert.equal(after.credentials[0].credential_id, issue.credentialId);
  assert.equal(after.credentials[0].token_hash, digest(issue.token));
  const audit = success(await cli(f, 'audit', 'platform-audit', f.dataArgs));
  assert.equal(audit.filter(row => row.event === 'account.bootstrap').length, 1);
  assert.equal(JSON.stringify(audit).includes(issue.token), false);
});

const crashScript = `
  import { writeSync } from 'node:fs';
  import { PlatformStore } from ${JSON.stringify(storeUrl)};
  import { platformServices } from ${JSON.stringify(serverUrl)};
  const [rawOptions, point, exitCode] = process.argv.slice(1);
  const store = new PlatformStore({ ...JSON.parse(rawOptions), fault(reached) {
    if (reached === point) {
      writeSync(2, 'exiting at ' + reached + '\\n');
      process.exit(Number(exitCode));
    }
  } });
  try {
    const result = platformServices(store).auth.bootstrap('crash.admin');
    process.stdout.write(JSON.stringify(result));
  } finally { store.close(); }
`;

test('process exit around COMMIT recovers only durable bootstrap and fences an old primary restore', async t => {
  const f = fixture(t);
  success(await cli(f, 'init', 'platform-init', f.initArgs));
  const initial = platformSnapshot(f);
  const oldPrimary = join(f.root, 'old-primary.sqlite');
  copyFileSync(f.options.dbPath, oldPrimary);

  async function crash(point, code) {
    const child = await startNode(f.root, point, ['--input-type=module', '--eval', crashScript,
      JSON.stringify(f.options), point, String(code)]);
    assert.equal(child.signal, null);
    assert.equal(child.code, code, child.stderr);
    assert.ok(child.stderr.includes(`exiting at ${point}\n`));
    assert.equal(child.stdout, '');
  }

  await crash('before-commit', 71);
  assert.deepEqual(platformSnapshot(f), initial);

  await crash('after-commit', 72);
  const pending = platformSnapshot(f);
  assert.equal(pending.meta.generation, initial.meta.generation + 1);
  assert.deepEqual(pending.witness, initial.witness);
  assert.equal(pending.users.length, 1);
  assert.equal(pending.users[0].username, 'crash.admin');
  assert.equal(pending.credentials.length, 1);
  assert.equal(pending.credentials[0].invalidated_at, null);
  assert.deepEqual(pending.audit.map(row => row.event), ['keyset.initialized', 'account.bootstrap']);

  const recovered = success(await cli(f, 'recover', 'platform-recover', [...f.writerArgs, '--username', 'crash.admin']));
  const reconciled = platformSnapshot(f);
  assert.equal(recovered.account.accountId, pending.users[0].account_id);
  assert.equal(recovered.purpose, 'activate');
  assert.equal(reconciled.meta.generation, pending.meta.generation + 1);
  assert.equal(reconciled.witness.generation, reconciled.meta.generation);
  assert.equal(reconciled.witness.issuer, initial.meta.issuer);
  assert.deepEqual(reconciled.users, pending.users);
  assert.equal(reconciled.credentials.length, 2);
  assert.equal(reconciled.credentials[0].credential_id, pending.credentials[0].credential_id);
  assert.ok(reconciled.credentials[0].invalidated_at >= pending.meta.trusted_now);
  assert.equal(reconciled.credentials[1].credential_id, recovered.credentialId);
  assert.equal(reconciled.credentials[1].token_hash, digest(recovered.token));
  assert.equal(reconciled.credentials[1].invalidated_at, null);
  assert.deepEqual(reconciled.audit.map(row => row.event), ['keyset.initialized', 'account.bootstrap', 'account.local-recovery']);

  const retainedWitness = files(f.witnessDir);
  copyFileSync(oldPrimary, f.options.dbPath);
  const restoredAuthority = files(f.dataDir);
  assert.throws(() => new PlatformStore(f.options).close(), { code: 'trust/rollback' });
  failure(await cli(f, 'restored-bootstrap', 'platform-bootstrap', [...f.writerArgs, '--username', 'other.admin']), /trust\/rollback/);
  failure(await cli(f, 'restored-init', 'platform-init', f.initArgs), /trust\/rollback/);
  assert.deepEqual(files(f.dataDir), restoredAuthority);
  assert.deepEqual(files(f.witnessDir), retainedWitness);
});

function controlledClock() {
  let wall = epoch;
  let mono = 0;
  return { clock: { wall: () => wall, monotonic: () => mono },
    set(nextWall, nextMono) { wall = nextWall; mono = nextMono; } };
}

function timeRequest(issuer) {
  return { schemaVersion: 1, challengeId: `ch_${randomBytes(16).toString('base64url')}`,
    nonce: randomBytes(32).toString('base64url'), origin, audience: { kind: 'platform', platformId: issuer } };
}

function assertSignature(envelope, key) {
  assert.ok(verify(null, platformSigningBytes(envelope), key.publicKey, Buffer.from(envelope.signature, 'base64url')));
}

function clockState(snapshot, kid) {
  return JSON.parse(snapshot.trust.state).keyHistory.find(key => key.kid === kid);
}

test('real time signatures bind the challenge and enforce persisted key and keyset lifetime coverage', t => {
  const f = fixture(t);
  const clock = controlledClock();
  const options = { ...f.options, clock: clock.clock };
  const firstStore = new PlatformStore({ ...options, initialize: true });
  let original;
  let firstTime;
  try {
    const signer = new PlatformSigning(firstStore, pem(f.key));
    original = signer.initialize();
    assertSignature(original, f.key);
    const request = timeRequest(firstStore.issuer);
    firstTime = signer.time(request);
    assertSignature(firstTime, f.key);
    assert.deepEqual(firstTime.payload, { schemaVersion: 1, request, serverTime: epoch, issuedAt: epoch, expiresAt: epoch + lifetime });
    const started = { bootId: 'fixture', monotonicMs: 10, wallClockMs: epoch };
    const context = { keyset: original.payload, issuer: firstStore.issuer, expected: request, consumedChallengeIds: [],
      transport: { authenticatedHttps: true, origin, redirected: false }, started,
      received: { ...started, monotonicMs: 15 }, lastTrustedNow: 0, verify: verifyEd25519 };
    const verified = verifyPlatformTimeResponse(firstTime, context);
    assert.equal(verified.ok, true);
    assert.equal(verified.value.time.now, epoch + 5);
    assert.equal(verified.value.consumeChallengeId, request.challengeId);
    assert.deepEqual(verifyPlatformTimeResponse(firstTime, { ...context, expected: timeRequest(firstStore.issuer) }),
      { ok: false, error: 'auth/invalid' });
  } finally { firstStore.close(); }

  const before = platformSnapshot(f);
  assert.equal(clockState(before, original.kid).maxSignedExpiresAt, firstTime.payload.expiresAt);
  const store = new PlatformStore(options);
  try {
    const signer = new PlatformSigning(store, pem(f.key));
    const nextKey = generateKeyPairSync('ed25519');
    const nextSigner = new PlatformSigning(store, pem(nextKey));
    const notBefore = epoch + PLATFORM_KEY_PREPUBLISH_MS;
    const expiresAt = notBefore + 2 * lifetime;
    const next = { ...original.payload, version: 2, keys: [...original.payload.keys,
      { kid: nextSigner.kid, algorithm: 'Ed25519', publicKey: nextSigner.publicKey, purposes: ['platform-time'], notBefore, expiresAt }] };
    assert.throws(() => signer.publish({ ...next, keys: original.payload.keys, expiresAt: firstTime.payload.expiresAt - 1 }),
      { code: 'trust/key-conflict' });
    assert.deepEqual(platformSnapshot(f), before);
    assert.throws(() => signer.publish({ ...next, keys: [next.keys[0], { ...next.keys[1], notBefore: notBefore - 1 }] }),
      { code: 'trust/key-conflict' });
    assert.deepEqual(platformSnapshot(f), before);
    const published = signer.publish(next);
    assertSignature(published, f.key);
    assert.deepEqual(signer.keyset(0), { latestVersion: 2, keyset: original });
    assert.deepEqual(signer.keyset(1), { latestVersion: 2, keyset: published });
    assert.throws(() => signer.keyset(3), { code: 'trust/rollback' });

    function at(now) { clock.set(now, now - epoch); }
    const request = timeRequest(store.issuer);
    at(notBefore - 1);
    assert.throws(() => nextSigner.time(request), { code: 'authority/unavailable' });
    at(expiresAt - lifetime);
    const atKeyLimit = nextSigner.time(request);
    assertSignature(atKeyLimit, nextKey);
    assert.equal(atKeyLimit.payload.expiresAt, expiresAt);
    const keyLimitState = platformSnapshot(f);
    assert.equal(clockState(keyLimitState, nextSigner.kid).maxSignedExpiresAt, expiresAt);
    at(expiresAt - lifetime + 1);
    assert.throws(() => nextSigner.time(timeRequest(store.issuer)), { code: 'authority/unavailable' });
    assert.deepEqual(platformSnapshot(f), keyLimitState);

    at(next.expiresAt - lifetime);
    assert.equal(signer.time(timeRequest(store.issuer)).payload.expiresAt, next.expiresAt);
    const keysetLimitState = platformSnapshot(f);
    assert.equal(clockState(keysetLimitState, signer.kid).maxSignedExpiresAt, next.expiresAt);
    at(next.expiresAt - lifetime + 1);
    assert.throws(() => signer.time(timeRequest(store.issuer)), { code: 'authority/unavailable' });
    assert.deepEqual(platformSnapshot(f), keysetLimitState);
  } finally { store.close(); }
});

test('trusted UTC advances with monotonic time and enforces its persisted floor on reopen', t => {
  const f = fixture(t);
  const clock = controlledClock();
  const options = { ...f.options, clock: clock.clock };
  const store = new PlatformStore({ ...options, initialize: true });
  let highWater;
  try {
    const signer = new PlatformSigning(store, pem(f.key));
    signer.initialize();
    clock.set(epoch - 100, 100);
    highWater = signer.time(timeRequest(store.issuer)).payload.serverTime;
    assert.equal(highWater, epoch + 100);
  } finally { store.close(); }
  assert.equal(platformSnapshot(f).meta.trusted_now, highWater);

  clock.set(highWater - PLATFORM_CLOCK_TOLERANCE_MS, 0);
  const reopened = new PlatformStore(options);
  try {
    const signer = new PlatformSigning(reopened, pem(f.key));
    assert.equal(signer.time(timeRequest(reopened.issuer)).payload.serverTime, highWater);
    const before = platformSnapshot(f);
    clock.set(highWater - PLATFORM_CLOCK_TOLERANCE_MS, 1);
    assert.throws(() => signer.time(timeRequest(reopened.issuer)), { code: 'auth/time-untrusted' });
    assert.deepEqual(platformSnapshot(f), before);
  } finally { reopened.close(); }

  const before = platformSnapshot(f);
  clock.set(highWater - PLATFORM_CLOCK_TOLERANCE_MS - 1, 0);
  assert.throws(() => new PlatformStore(options).close(), { code: 'auth/time-untrusted' });
  assert.deepEqual(platformSnapshot(f), before);
});

test('a fault after signing and before commit rolls back delivery, lifetime and audit together', t => {
  const f = fixture(t);
  const clock = controlledClock();
  const options = { ...f.options, clock: clock.clock };
  const fault = new Error('injected pre-commit signing fault');
  let armed = false;
  let uncommitted;
  const store = new PlatformStore({ ...options, initialize: true, fault(point) {
    if (!armed || point !== 'before-commit') return;
    const row = store.db.prepare('SELECT envelope FROM platform_signed_delivery WHERE object_id=?').get('fixture-delivery');
    uncommitted = JSON.parse(row.envelope);
    assertSignature(uncommitted, f.key);
    throw fault;
  } });
  const request = timeRequest(store.issuer);
  function issue(signer, activeStore) {
    return activeStore.transaction(now => {
      const signed = signer.issue({ schemaVersion: 1, purpose: 'platform-time', payload: {
        schemaVersion: 1, request, serverTime: now, issuedAt: now, expiresAt: now + lifetime,
      } }, request.audience, 'fixture-delivery');
      activeStore.audit(now, 'test.signed', 'test', null);
      return signed;
    });
  }
  let before;
  try {
    const signer = new PlatformSigning(store, pem(f.key));
    signer.initialize();
    before = platformSnapshot(f);
    clock.set(epoch + 500, 500);
    armed = true;
    assert.throws(() => issue(signer, store), error => error === fault);
    assert.equal(uncommitted.payload.expiresAt, epoch + 500 + lifetime);
  } finally { store.close(); }
  assert.deepEqual(platformSnapshot(f), before);

  clock.set(epoch + 501, 501);
  const reopened = new PlatformStore(options);
  try {
    const signer = new PlatformSigning(reopened, pem(f.key));
    const committed = issue(signer, reopened);
    assertSignature(committed, f.key);
    assert.notEqual(committed.signature, uncommitted.signature);
    const after = platformSnapshot(f);
    assert.equal(after.meta.generation, before.meta.generation + 1);
    assert.equal(after.witness.generation, after.meta.generation);
    assert.equal(after.meta.trusted_now, epoch + 501);
    assert.equal(clockState(after, signer.kid).maxSignedExpiresAt, committed.payload.expiresAt);
    assert.equal(after.audit.filter(row => row.event === 'test.signed').length, 1);
    assert.equal(after.deliveries.length, 1);
    assert.deepEqual(JSON.parse(after.deliveries[0].envelope), committed);
  } finally { reopened.close(); }
});
