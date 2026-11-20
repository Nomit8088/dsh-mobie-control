import assert from 'node:assert/strict';
import { argon2Sync, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseControlOperation, platformCanonicalJson } from '@dsh-mobile/protocol';
import { PlatformAuth } from '../src/platform-auth.ts';
import { platformId } from '../src/platform-common.ts';
import { consoleCredential, consoleLogin, consoleUsers } from '../src/platform-console.ts';
import { PlatformStore } from '../src/platform-store.ts';

const minute = 60_000;
const day = 24 * 60 * minute;
const password = ' fixtüre 密码 ';
const replacement = ' replacement 密码 ';
const key = 'a'.repeat(64);
const otherKey = 'b'.repeat(64);
const body = 'c'.repeat(64);
const hasCode = code => error => error.code === code;
const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-identity-'));
  const start = 1_800_000_000_000;
  let now = start;
  const options = {
    dbPath: join(dir, 'authority.sqlite'), witnessPath: join(dir, 'witness.sqlite'),
    origin: 'https://gateway.fixture.example.com', clock: { wall: () => now, monotonic: () => now - start },
  };
  const openStore = () => new PlatformStore(options);
  const store = new PlatformStore({ ...options, initialize: true });
  const { db } = store;
  t.after(() => { store.close(); rmSync(dir, { force: true, recursive: true }); });
  db.exec('CREATE TABLE effects(kind TEXT, session TEXT, account TEXT)');
  const revoke = (session, account) => db.prepare("INSERT INTO effects VALUES ('revoke', ?, ?)").run(session, account);
  const accountChanged = account => db.prepare("INSERT INTO effects VALUES ('account', NULL, ?)").run(account);
  return { db, store, revoke, accountChanged, openStore,
    auth: new PlatformAuth(store, revoke, accountChanged), advance: ms => { now += ms; } };
}

async function activeAdmin(auth) {
  const issue = auth.bootstrap('root.admin', 'Admin');
  await auth.completeCredential(issue.token, password, 'test-source', 'activate');
  return auth.openWeb(await auth.authenticate(issue.account.username, password, 'test-source'));
}

test('local bootstrap, one-time recovery, canonical credentials and local audit', async t => {
  const { auth, db, advance } = fixture(t);
  assert.throws(() => auth.bootstrap('UPPER', 'Admin'), hasCode('request/invalid'));
  assert.throws(() => auth.bootstrap('first.admin', 'Bad\u0000name'), hasCode('request/invalid'));
  const first = auth.bootstrap('first.admin');
  assert.equal(first.account.status, 'invited');
  assert.equal(first.account.role, 'admin');
  assert.equal(first.expiresAt - first.account.createdAt, day);
  assert.equal(Buffer.from(first.token, 'base64url').length, 32);
  assert.equal(db.prepare('SELECT token_hash FROM platform_credentials').get().token_hash, digest(first.token));
  assert.throws(() => auth.bootstrap('other.admin'), hasCode('operation/conflict'));
  await assert.rejects(auth.authenticate('first.admin', password, 'source'), hasCode('auth/invalid'));
  advance(day);
  await assert.rejects(auth.completeCredential(first.token, password, 'source', 'activate'), hasCode('auth/invalid'));
  const recovery = auth.localRecovery('first.admin');
  assert.equal(recovery.purpose, 'activate');
  await assert.rejects(auth.completeCredential(recovery.token, password, 'source', 'password-reset'), hasCode('auth/invalid'));
  const results = await Promise.allSettled([
    auth.completeCredential(recovery.token, password, 'source', 'activate'),
    auth.completeCredential(recovery.token, replacement, 'source', 'activate'),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'auth/invalid');
  const stored = db.prepare('SELECT password_hash FROM platform_users').get().password_hash;
  assert.match(stored, /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
  const [, , , , salt, tag] = stored.split('$');
  const acceptedPassword = results[0].status === 'fulfilled' ? password : replacement;
  assert.deepEqual(Buffer.from(tag, 'base64'), argon2Sync('argon2id', {
    message: Buffer.from(acceptedPassword), nonce: Buffer.from(salt, 'base64'),
    memory: 65_536, passes: 3, parallelism: 1, tagLength: 32,
  }));
  await assert.rejects(auth.authenticate('first.admin', acceptedPassword.trim(), 'source'), hasCode('auth/invalid'));
  const login = auth.openWeb(await auth.authenticate('first.admin', acceptedPassword, 'source'));
  const reset = auth.localRecovery('first.admin');
  assert.equal(reset.purpose, 'local-recovery');
  assert.equal(reset.expiresAt - reset.account.updatedAt, 30 * minute);
  await auth.completeCredential(reset.token, replacement, 'source', ['local-recovery', 'password-reset']);
  assert.equal(auth.webPrincipal(login.accessToken), null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM platform_audit WHERE actor = ? AND event = ?').get('local', 'account.local-recovery').n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM effects WHERE kind = ? AND session = ?').get('revoke', login.principal.loginSessionId).n, 1);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM platform_audit').all()).includes(reset.token), false);
});

test('idempotent credential administration, last admin, and stale password tickets', async t => {
  const { auth, db } = fixture(t);
  const { principal: admin } = await activeAdmin(auth);
  const input = { username: 'backup.admin', displayName: 'Backup', role: 'admin', requestId: 'create:1' };
  const first = auth.createAccount(admin, input);
  const same = auth.createAccount(admin, input);
  assert.deepEqual(same, { ...first, token: null, replayed: true });
  assert.throws(() => auth.createAccount(admin, { ...input, displayName: 'Changed' }), hasCode('operation/conflict'));
  assert.throws(() => auth.changeAccount(admin, admin.account.accountId, { role: 'user' }), hasCode('account/last-admin'));
  assert.throws(() => auth.changeAccount(admin, first.account.accountId, { status: 'active' }), hasCode('operation/conflict'));
  assert.equal(auth.changeAccount(admin, first.account.accountId, { status: 'disabled' }).status, 'disabled');
  assert.equal(auth.changeAccount(admin, first.account.accountId, { status: 'active' }).status, 'invited');
  const resent = auth.reinvite(admin, first.account.accountId, 'reinvite:1');
  assert.notEqual(resent.token, first.token);
  assert.equal(auth.reinvite(admin, first.account.accountId, 'reinvite:1').token, null);
  await assert.rejects(auth.completeCredential(first.token, password, 'test-source', 'activate'), hasCode('auth/invalid'));
  await auth.completeCredential(resent.token, password, 'test-source', 'activate');
  const second = auth.openWeb(await auth.authenticate(input.username, password, 'test-source'));
  const ticket = await auth.authenticate(input.username, password, 'test-source');
  const reset = auth.resetPassword(admin, first.account.accountId, 'reset:1');
  assert.equal(auth.resetPassword(admin, first.account.accountId, 'reset:1').token, null);
  assert.throws(() => auth.resetPassword(admin, admin.account.accountId, 'reset:1'), hasCode('operation/conflict'));
  await auth.completeCredential(reset.token, replacement, 'test-source', 'password-reset');
  assert.equal(auth.webPrincipal(second.accessToken), null);
  assert.throws(() => auth.openWeb(ticket), hasCode('auth/invalid'));
  const fresh = auth.openWeb(await auth.authenticate(input.username, replacement, 'test-source'));
  const demoted = auth.changeAccount(fresh.principal, admin.account.accountId, { role: 'user' });
  assert.equal(demoted.role, 'user');
  assert.throws(() => auth.changeAccount(admin, first.account.accountId, { role: 'user' }), hasCode('auth/invalid'));
  assert.throws(() => auth.changeAccount(fresh.principal, first.account.accountId, { status: 'disabled' }), hasCode('account/last-admin'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM platform_users WHERE status='active' AND role='admin'").get().n, 1);
});

test('user operations share a global ledger, compare account revisions, and check current admin access before replay', async t => {
  const { auth, db, store } = fixture(t);
  const { principal: admin } = await activeAdmin(auth);
  const accountId = admin.account.accountId;
  const intent = (type, payload, expectedRevision, operationId = platformId('op_')) => ({ type, payload, expectedRevision, operationId });
  const profile = intent('user.profile.set', { accountId, displayName: 'New name' }, admin.account.accountRevision);
  assert.throws(() => auth.submitUserOperation(admin, { ...profile, status: 'applied' }), hasCode('request/invalid'));
  assert.throws(() => auth.submitUserOperation(admin, { ...profile, payload: { ...profile.payload, role: 'admin' } }), hasCode('request/invalid'));
  assert.throws(() => auth.submitUserOperation(admin, { ...profile, get payload() { assert.fail('unexpected input getter'); } }), hasCode('request/invalid'));
  const applied = auth.submitUserOperation(admin, profile);
  assert.deepEqual(parseControlOperation(applied), applied);
  assert.equal(applied.status, 'applied');
  assert.equal(applied.resultRevision, profile.expectedRevision + 1);
  assert.equal(applied.controlCursor, 0);
  assert.equal(applied.payloadHash, digest(platformCanonicalJson({ type: profile.type, payload: profile.payload, expectedRevision: profile.expectedRevision })));
  const revised = auth.listAccounts(admin)[0];
  assert.equal(revised.displayName, 'New name');
  assert.equal(revised.accountRevision, applied.resultRevision);
  assert.equal(revised.accountEpoch, admin.account.accountEpoch);
  assert.throws(() => auth.submitUserOperation(admin, { ...profile, operationId: platformId('op_') }), hasCode('revision/conflict'));
  assert.throws(() => auth.submitUserOperation(admin, { ...profile, payload: { accountId, displayName: 'Other' } }), hasCode('operation/conflict'));
  const unchanged = auth.submitUserOperation(admin, { ...profile, operationId: platformId('op_'), expectedRevision: revised.accountRevision });
  assert.equal(unchanged.resultRevision, revised.accountRevision + 1);
  assert.equal(auth.changeAccount(admin, accountId, { displayName: 'Direct name' }).accountRevision, unchanged.resultRevision + 1);
  assert.deepEqual(auth.submitUserOperation(admin, profile), applied);
  assert.equal(db.prepare('SELECT count(*) AS n FROM platform_audit WHERE event=? AND detail=?').get('control.submit', applied.operationId).n, 1);
  assert.equal(db.prepare('SELECT host_id FROM platform_control_operations WHERE operation_id=?').get(applied.operationId).host_id, null);

  const other = intent('registration.approval.set', { registrationId: platformId('reg_'), approved: true }, 0);
  assert.throws(() => auth.submitUserOperation(admin, other), hasCode('request/invalid'));
  const prior = { ...applied, ...other, desiredRevision: 1, resultRevision: 1 };
  store.transaction(() => db.prepare('INSERT INTO platform_control_operations (operation_id, host_id, body) VALUES (?, NULL, ?)')
    .run(other.operationId, platformCanonicalJson(prior)));
  assert.throws(() => auth.submitUserOperation(admin, { ...profile, operationId: other.operationId }), hasCode('operation/conflict'));

  const member = auth.createAccount(admin, { username: 'member.op', displayName: 'Member', role: 'user', requestId: 'create' });
  const activateWithoutPassword = intent('user.status.set', { accountId: member.account.accountId, status: 'active' }, member.account.accountRevision);
  assert.throws(() => auth.submitUserOperation(admin, activateWithoutPassword), hasCode('operation/conflict'));
  const initial = await auth.completeCredential(member.token, password, 'member-source', 'activate');
  assert.equal(initial.accountRevision, member.account.accountRevision + 1);
  const login = auth.openWeb(await auth.authenticate('member.op', password, 'member-source'));
  assert.throws(() => auth.submitUserOperation(login.principal, profile), hasCode('permission/denied'));
  const promote = auth.submitUserOperation(admin, intent('user.role.set', { accountId: initial.accountId, role: 'admin' }, initial.accountRevision));
  assert.equal(auth.webPrincipal(login.accessToken), null);
  const promoted = auth.openWeb(await auth.authenticate('member.op', password, 'member-source')).principal;
  assert.equal(promoted.account.accountEpoch, initial.accountEpoch + 1);
  assert.equal(promoted.account.accountRevision, promote.resultRevision);
  assert.throws(() => auth.submitUserOperation(promoted, profile), hasCode('operation/conflict'));
  const disable = auth.submitUserOperation(promoted, intent('user.status.set', { accountId, status: 'disabled' }, unchanged.resultRevision + 1));
  assert.equal(disable.status, 'applied');
  assert.throws(() => auth.submitUserOperation(admin, profile), hasCode('auth/invalid'));
  const lastAdminStatus = intent('user.status.set', { accountId: initial.accountId, status: 'disabled' }, promote.resultRevision);
  assert.throws(() => auth.submitUserOperation(promoted, lastAdminStatus), hasCode('account/last-admin'));
  assert.equal(db.prepare('SELECT 1 FROM platform_control_operations WHERE operation_id=?').get(lastAdminStatus.operationId), undefined);
});

test('Web inactivity slides up to the absolute limit and change password revokes every login', async t => {
  const { auth, advance } = fixture(t);
  const login = await activeAdmin(auth);
  assert.equal(login.refreshToken, null);
  assert.equal(login.principal.absoluteExpiresAt - login.principal.accessExpiresAt, 11.5 * 60 * minute);
  assert.equal(auth.appAccessPrincipal(login.accessToken), null);
  const absolute = login.principal.absoluteExpiresAt;
  for (let elapsed = 0; elapsed + 20 < 12 * 60; elapsed += 20) {
    advance(20 * minute);
    assert.ok(auth.webPrincipal(login.accessToken).accessExpiresAt <= absolute);
  }
  advance(20 * minute);
  assert.equal(auth.webPrincipal(login.accessToken), null);
  const idle = auth.openWeb(await auth.authenticate('root.admin', password, 'source'));
  advance(29 * minute);
  assert.ok(auth.webPrincipal(idle.accessToken, false));
  advance(minute);
  assert.equal(auth.webPrincipal(idle.accessToken), null);
  const web = auth.openWeb(await auth.authenticate('root.admin', password, 'source'));
  const app = auth.openApp(await auth.authenticate('root.admin', password, 'source'), key);
  await auth.changePassword(web.principal, password, replacement, 'source');
  assert.equal(auth.webPrincipal(web.accessToken), null);
  assert.equal(auth.appRefreshPrincipal(app.refreshToken), null);
  await assert.rejects(auth.authenticate('root.admin', password, 'source'), hasCode('auth/invalid'));
  assert.ok(await auth.authenticate('root.admin', replacement, 'source'));
});

test('App rotation is digest-only, recoverable by exact retry, and safe on rollback or wrong proof subject', async t => {
  const { auth, db, store, revoke, accountChanged, advance } = fixture(t);
  const web = await activeAdmin(auth);
  const app = auth.openApp(await auth.authenticate('root.admin', password, 'source'), key);
  const row = db.prepare("SELECT * FROM platform_login_sessions WHERE client_type='app'").get();
  assert.equal(row.access_token_hash, digest(app.accessToken));
  assert.equal(row.refresh_token_hash, digest(app.refreshToken));
  assert.equal(row.access_expires_at - row.created_at, 15 * minute);
  assert.equal(row.absolute_expires_at - row.created_at, 30 * day);
  assert.equal(auth.webPrincipal(app.accessToken), null);
  assert.equal(auth.appAccessPrincipal(app.accessToken, otherKey), null);
  assert.equal(auth.appRefreshPrincipal(app.refreshToken, otherKey), null);
  assert.equal(auth.appRefreshPrincipal(digest(app.refreshToken)), null);
  advance(15 * minute);
  assert.equal(auth.appAccessPrincipal(app.accessToken, key), null);
  assert.ok(auth.appRefreshPrincipal(app.refreshToken, key));
  let aborted;
  assert.throws(() => store.transaction(() => {
    aborted = auth.refreshApp(app.refreshToken, key, 'request-1', body);
    throw Error('proof transaction rolls back');
  }), /proof transaction rolls back/);
  assert.equal(auth.appAccessPrincipal(aborted.accessToken), null);
  const rotated = auth.refreshApp(app.refreshToken, key, 'request-1', body);
  assert.notEqual(rotated.refreshToken, aborted.refreshToken);
  assert.equal(rotated.rotation, 2);
  assert.equal(rotated.principal.absoluteExpiresAt, app.principal.absoluteExpiresAt);
  assert.equal(auth.appAccessPrincipal(app.accessToken), null);
  assert.throws(() => auth.refreshApp(app.refreshToken, key, 'request-2', body), hasCode('operation/conflict'));
  assert.throws(() => auth.refreshApp(app.refreshToken, key, 'request-1', otherKey), hasCode('operation/conflict'));
  assert.throws(() => auth.refreshApp(app.refreshToken, otherKey, 'request-1', body), hasCode('auth/invalid'));
  auth.changeAccount(web.principal, web.principal.account.accountId, { displayName: 'Updated admin' });
  const retried = auth.refreshApp(app.refreshToken, key, 'request-1', body);
  assert.deepEqual(retried, rotated);
  retried.principal.account.displayName = 'Caller mutation';
  assert.deepEqual(auth.refreshApp(app.refreshToken, key, 'request-1', body), rotated);
  assert.throws(() => store.transaction(() => {
    auth.refreshApp(rotated.refreshToken, key, 'request-2', body);
    throw Error('later transaction rolls back');
  }), /later transaction rolls back/);
  assert.deepEqual(auth.refreshApp(app.refreshToken, key, 'request-1', body), rotated);
  assert.equal(new PlatformAuth(store, revoke, accountChanged).appRefreshPrincipal(app.refreshToken, key), null);
  advance(30_000);
  assert.throws(() => auth.refreshApp(app.refreshToken, key, 'request-1', body), hasCode('auth/invalid'));
  assert.ok(auth.appAccessPrincipal(rotated.accessToken, key));
  auth.logout(rotated.principal);
  assert.equal(auth.appRefreshPrincipal(rotated.refreshToken, key), null);
  assert.ok(auth.webPrincipal(web.accessToken));
});

test('login, credential and password-change limits persist across separate and reopened stores', async t => {
  const { auth, db, openStore, advance } = fixture(t);
  const { principal } = await activeAdmin(auth);
  const issued = auth.createAccount(principal, { username: 'rate.member', displayName: 'Member', role: 'user', requestId: 'rate-1' });
  const noEffect = () => {};
  const peerStore = openStore();
  try {
    const peer = new PlatformAuth(peerStore, noEffect, noEffect);
    for (let i = 0; i < 8; i++) {
      const instance = i % 2 === 0 ? auth : peer;
      await assert.rejects(instance.authenticate('unknown.user', 'short', `login-${i}`), hasCode('auth/invalid'));
      await assert.rejects(instance.changePassword(principal, password, 'short', `password-${i}`), hasCode('request/invalid'));
      if (i < 5) await assert.rejects(instance.completeCredential(issued.token, 'short', `credential-${i}`), hasCode('request/invalid'));
    }
  } finally { peerStore.close(); }
  const reopened = openStore();
  try {
    const restarted = new PlatformAuth(reopened, noEffect, noEffect);
    await assert.rejects(restarted.authenticate('unknown.user', 'short', 'new-login-source'), hasCode('rate/limited'));
    await assert.rejects(restarted.changePassword(principal, password, 'short', 'new-password-source'), hasCode('rate/limited'));
    await assert.rejects(restarted.completeCredential(issued.token, 'short', 'new-credential-source'), hasCode('rate/limited'));
    assert.ok(db.prepare('SELECT count(*) AS n FROM platform_rate').get().n > 0);
    const buckets = JSON.stringify(db.prepare('SELECT bucket FROM platform_rate').all());
    for (const value of [issued.token, principal.account.accountId, 'unknown.user', 'login-1']) assert.equal(buckets.includes(value), false);
    advance(5 * minute);
    await assert.rejects(restarted.authenticate('unknown.user', 'short', 'new-login-source'), hasCode('auth/invalid'));
    await assert.rejects(restarted.changePassword(principal, password, 'short', 'new-password-source'), hasCode('request/invalid'));
    await assert.rejects(restarted.completeCredential(issued.token, 'short', 'new-credential-source'), hasCode('request/invalid'));
  } finally { reopened.close(); }
});

test('attempt limits count rejected authentication and HTML escapes user content', async t => {
  const { auth } = fixture(t);
  for (let i = 0; i < 8; i++) {
    await assert.rejects(auth.authenticate('unknown.user', 'short', `source-${i}`), hasCode('auth/invalid'));
  }
  await assert.rejects(auth.authenticate('unknown.user', password, 'new-source'), hasCode('rate/limited'));
  for (let i = 0; i < 30; i++) {
    await assert.rejects(auth.authenticate(`unknown-${i}`, 'short', 'same-source'), hasCode('auth/invalid'));
  }
  await assert.rejects(auth.authenticate('new.subject', password, 'same-source'), hasCode('rate/limited'));
  const login = await activeAdmin(auth);
  const displayName = '"><img src=x onerror=alert(1)>';
  const issue = auth.createAccount(login.principal, { username: 'member.one', displayName, role: 'user', requestId: 'create-1' });
  const html = consoleUsers({ principal: login.principal, csrf: '"<csrf>' }, [issue.account], issue);
  assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&quot;&lt;csrf&gt;'));
  assert.ok(consoleLogin('csrf', '<Done>').includes('&lt;Done&gt;'));
  assert.ok(html.includes(`<code>${issue.token}</code>`));
  assert.equal(html.includes(`href="${issue.token}`), false);
  assert.equal([...html.matchAll(/<script>/g)].length, 1);
  assert.doesNotMatch(html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '', /onerror|member\.one|csrf/);
  assert.match(consoleLogin('csrf'), /autocomplete="current-password"/);
  assert.match(consoleCredential('csrf', 'activate'), /autocomplete="new-password"/);
  assert.match(consoleCredential('csrf', 'password-reset'), /method="post" action="\/reset"/);
});
