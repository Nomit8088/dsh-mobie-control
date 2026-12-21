import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PLATFORM_MAX_LIFETIME_MS, PLATFORM_REPLAY_RETENTION_MS } from '@dsh-mobile/protocol';
import { platformId } from '../src/platform-common.ts';
import { consoleAudit } from '../src/platform-console-audit.ts';
import { personalAccess } from '../src/platform-console-control.ts';
import { controlAckResultDigest, PlatformControl } from '../src/platform-control.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../src/platform-control-test-capability.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { removePushSchema } from './push-schema-fixture.mjs';

const NOW = 1_800_000_000_000;
const hostId = `h_${'1'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;
const accountId = platformId('acc_');
const anotherAccount = platformId('acc_');
const rawKey = key => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');

function setup(t, withFixture = true) {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-phase-b-control-'));
  let now = NOW;
  let fail;
  const options = {
    dbPath: join(dir, 'authority.sqlite'), witnessPath: join(dir, 'witness.sqlite'),
    origin: 'https://gateway.fixture.example.com', clock: { wall: () => now, monotonic: () => now - NOW },
    fault(point) { if (point === fail) throw new Error(`injected ${point}`); },
  };
  let store = new PlatformStore({ ...options, initialize: true });
  t.after(() => { store.close(); rmSync(dir, { force: true, recursive: true }); });
  const host = generateKeyPairSync('ed25519');
  const phone = generateKeyPairSync('ed25519');
  const publicKey = rawKey(host.publicKey);
  const pin = { hostId, publicKey };
  const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), host.privateKey).toString('base64url') };
  const capability = withFixture ? verifyPlatformControlFixtures([pin], [evidence]) : undefined;
  const control = new PlatformControl(store, capability);
  store.transaction(time => {
    const add = store.db.prepare(`INSERT INTO platform_users
      (account_id,username,display_name,role,status,account_epoch,password_hash,created_at,updated_at)
      VALUES(?,?,?,?,'active',1,'fixture-hash',?,?)`);
    add.run(accountId, 'admin', 'Admin', 'admin', time, time);
    add.run(anotherAccount, 'person', 'Person', 'user', time, time);
  });
  const registration = control.registerPhone(accountId, { deviceId, publicKey: rawKey(phone.publicKey) });
  control.registerHost({ hostId, publicKey, displayName: 'Fixture', description: 'Fixture host', osVersion: 'fixture',
    dshVersion: 'fixture', bridgeVersion: 'fixture' });
  const submit = (type, payload, expectedRevision, operationId = platformId('op_')) =>
    control.submit(accountId, { type, payload, expectedRevision, operationId });
  const ackFor = (delivery, status = 'applied', error = null) => {
    const result = { operationId: delivery.operationId, status,
      resultRevision: status === 'applied' ? delivery.desiredRevision : null, controlCursor: delivery.cursor, error };
    return { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) };
  };
  const applyNext = () => {
    const delivery = control.poll(hostId).deliveries[0];
    control.ack(hostId, ackFor(delivery));
    return delivery;
  };
  const addLogin = (lifetime = 7_200_000) => store.transaction(time => {
    const id = platformId('ls_');
    store.db.prepare(`INSERT INTO platform_login_sessions VALUES(?,?,'app',?,?,?,1,?,?,?,?,NULL)`)
      .run(id, accountId, registration.deviceKeyFingerprint, id + 'a', id + 'r', time, time, time + 60_000, time + lifetime);
    return id;
  });
  const init = () => {
    submit('instance.approval.set', { hostId, approved: true }, 0);
    const mode = submit('instance.mode.set', { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId }, 1);
    assert.equal(mode.status, 'pending_sync');
    assert.equal(control.snapshot(hostId), null);
    const proposal = applyNext().snapshot;
    // The delivery itself carries the signed proposal the host commits before it ACKs.
    assert.equal(proposal.mode, 'exclusive');
    assert.equal(proposal.exclusiveOwnerAccountId, accountId);
    assert.equal(proposal.policyRevision, 2);
    submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
    applyNext();
    submit('registration.approval.set', { registrationId: registration.registrationId, approved: true }, 0);
    submit('instance.phone-grant.set', { hostId, accountId, registrationId: registration.registrationId, deviceId, status: 'enabled' }, 3);
    applyNext();
  };
  return { store, control, registration, pin, evidence, submit, ackFor, applyNext, addLogin, init,
    advance: ms => { now += ms; }, fault: point => { fail = point; }, reopen() {
      store.close();
      store = new PlatformStore(options);
      return { store, control: new PlatformControl(store, capability) };
    } };
}

test('schema 5 hosts keep their Bridge names and Gateway aliases survive reopen and re-registration', t => {
  const { store, pin, reopen } = setup(t);
  removePushSchema(store.db);
  store.db.exec('DROP TABLE platform_overlay_outbox; DROP TABLE platform_overlay_nodes; ALTER TABLE platform_control_hosts DROP COLUMN display_alias; ALTER TABLE platform_control_phones DROP COLUMN display_alias; PRAGMA user_version=5;');
  const migrated = reopen();
  const views = control => control.consoleHosts(accountId, NOW, true);
  assert.equal(views(migrated.control)[0].displayName, 'Fixture');
  const registration = { ...pin, displayName: 'Fixture', description: 'Test', osVersion: 'Test', dshVersion: 'Test', bridgeVersion: 'Test' };
  migrated.control.registerHost({ ...registration, hostId: `h_${'2'.repeat(32)}` });
  migrated.control.setHostAlias(accountId, hostId, '  My computer  ');
  assert.throws(() => migrated.control.setHostAlias(anotherAccount, hostId, ''), /permission\/denied/);
  const { control } = reopen();
  const updated = control.registerHost({ ...registration, displayName: 'New Bridge name' });
  assert.equal(updated.displayName, 'New Bridge name');
  assert.equal(updated.desiredRevision, 0);
  assert.equal(control.instances(accountId, true)[0].displayName, updated.displayName);
  assert.deepEqual(views(control).map(row => row.displayName), ['My computer', 'Fixture']);
  control.setHostAlias(accountId, hostId, '');
  const reset = views(reopen().control)[0];
  assert.equal(reset.alias, null);
  assert.equal(reset.displayName, updated.displayName);
});

test('schema 7 phone registrations migrate and keep console aliases separate from identity', t => {
  const { store, registration, reopen } = setup(t);
  removePushSchema(store.db);
  store.db.exec('ALTER TABLE platform_control_phones DROP COLUMN display_alias; PRAGMA user_version=7;');
  const { control } = reopen();
  const [initial] = control.consolePhones(accountId, true);
  assert.equal(initial.alias, null);
  control.setPhoneAlias(accountId, registration.registrationId, '  值班手机 🐋  ');
  const migrated = reopen();
  assert.equal(migrated.store.db.prepare('PRAGMA user_version').get().user_version, 24);
  assert.equal(migrated.control.consolePhones(accountId, true)[0].alias, '值班手机 🐋');
  assert.deepEqual(migrated.control.registrations(accountId, true), [{ ...registration, revision: 0 }]);
  migrated.control.setPhoneAlias(accountId, registration.registrationId, ' ');
  assert.equal(reopen().control.consolePhones(accountId, true)[0].alias, null);
});

test('phone restrictions track exact deliveries and preserve historical evidence', t => {
  const { store, control, registration, submit, ackFor, init, advance, reopen } = setup(t);
  init();
  const registrationId = registration.registrationId;
  control.noteHostContact(hostId, NOW);
  const restriction = submit('registration.status.set', { registrationId, status: 'revoked' }, 1);
  const [queued] = control.poll(hostId).deliveries;
  assert.equal(queued.kind, 'policy');
  assert.notEqual(queued.operationId, restriction.operationId);
  const result = (operationId = restriction.operationId, now = NOW) => control.consoleOperation(accountId, operationId, now);
  assert.deepEqual(result().deliveries.map(({ hostId, operationId, state, queuedAt, terminalAckAt }) =>
    ({ hostId, operationId, state, queuedAt, terminalAckAt })),
  [{ hostId, operationId: queued.operationId, state: 'pending', queuedAt: NOW, terminalAckAt: null }]);
  assert.ok(control.consoleOperations(accountId, true).some(operation => operation.operationId === restriction.operationId));

  const provisional = ackFor(queued, 'unknown');
  control.ack(hostId, provisional);
  const [unknown] = result().deliveries;
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.terminalAck, null);
  assert.equal(unknown.terminalAckAt, null);
  assert.ok(control.consoleOperations(accountId, true).some(operation => operation.operationId === restriction.operationId));

  advance(10);
  const ack = ackFor(queued);
  control.ack(hostId, ack);
  advance(10);
  assert.deepEqual(control.ack(hostId, ack).delivery, queued);
  const [applied] = result(restriction.operationId, NOW + 20).deliveries;
  assert.deepEqual(applied.terminalAck, ack);
  assert.equal(applied.terminalAckAt, NOW + 10);
  assert.equal(applied.hostDesiredRevision, queued.desiredRevision);
  assert.equal(applied.hostAppliedRevision, ack.resultRevision);
  assert.ok(!control.consoleOperations(accountId, true).some(operation => operation.operationId === restriction.operationId));

  const context = { principal: { account: { role: 'admin', displayName: '测试管理员' } }, csrf: 'test' };
  const shareId = platformId('op_');
  const standaloneRevocationId = platformId('op_');
  store.transaction(now => {
    store.audit(now, 'session-share.issue', accountId, hostId, shareId);
    store.audit(now, 'revocation.signing-pending', 'local:signer', standaloneRevocationId);
    store.audit(now, 'control.login-revocation', accountId, hostId, standaloneRevocationId);
  });
  const audit = consoleAudit(context, store, hostId);
  assert.match(audit, new RegExp(`control\\.submit.*href="/console/operations/${restriction.operationId}"`));
  assert.match(audit, new RegExp(`control\\.ack.*${queued.operationId}.*href="/console/operations/${restriction.operationId}"`));
  for (const unrelatedId of [shareId, standaloneRevocationId, queued.operationId]) {
    assert.ok(!audit.includes(`href="/console/operations/${unrelatedId}"`));
  }
  assert.ok(consoleAudit(context, store, restriction.operationId).includes(queued.operationId));
  assert.ok(consoleAudit(context, store, standaloneRevocationId).includes('revocation.signing-pending'));

  const direct = submit('instance.member.set', { hostId, accountId, status: 'disabled' }, queued.desiredRevision);
  advance(10);
  const [directDelivery] = control.poll(hostId).deliveries;
  const directAck = ackFor(directDelivery);
  assert.equal(directDelivery.operationId, direct.operationId);
  control.ack(hostId, directAck);

  // Recreate the previous schema with its original operation, delivery, ACK and audit records.
  removePushSchema(store.db);
  store.db.exec(`DROP TABLE platform_overlay_outbox; DROP TABLE platform_overlay_nodes; ALTER TABLE platform_control_hosts DROP COLUMN display_alias; ALTER TABLE platform_control_phones DROP COLUMN display_alias;
    DROP TABLE platform_resource_empty_reports; DROP TABLE platform_resource_operations; DROP TABLE platform_resource_grants; DROP TABLE platform_resource_registrations;
    DROP INDEX platform_control_parent_deliveries;
    DROP INDEX platform_control_recent_ack;
    ALTER TABLE platform_control_outbox DROP COLUMN parent_operation_id;
    ALTER TABLE platform_control_outbox DROP COLUMN queued_at;
    ALTER TABLE platform_control_outbox DROP COLUMN ack_at;
    ALTER TABLE platform_control_operations DROP COLUMN delivery_tracking;
    PRAGMA user_version=3;`);
  const migrated = reopen();
  assert.equal(migrated.store.db.prepare('PRAGMA user_version').get().user_version, 24);
  const legacyResult = operationId => migrated.control.consoleOperation(accountId, operationId, NOW + 30);
  assert.deepEqual(legacyResult(restriction.operationId), { operation: restriction, deliveries: [], deliveryTracking: 'historical' });
  const legacyDirect = legacyResult(direct.operationId);
  assert.equal(legacyDirect.deliveryTracking, 'recorded');
  assert.deepEqual(legacyDirect.deliveries[0].terminalAck, directAck);
  assert.equal(legacyDirect.deliveries[0].queuedAt, NOW + 20);
  assert.equal(legacyDirect.deliveries[0].terminalAckAt, NOW + 30);

  migrated.store.transaction(() => migrated.store.db.prepare("UPDATE platform_users SET role='user' WHERE account_id=?").run(accountId));
  assert.deepEqual(legacyResult(direct.operationId), {
    operation: legacyDirect.operation, deliveries: [], deliveryTracking: 'restricted',
  });
  const memberships = migrated.control.consoleHosts(accountId, NOW + 30)
    .map(view => ({ view, access: migrated.control.consoleHostAccess(accountId, view) }));
  const personal = personalAccess(accountId, migrated.control.consolePhones(accountId), memberships, new Map());
  assert.match(personal, /受限成员/);
  assert.ok(personal.includes(registrationId));
  assert.ok(!personal.includes(hostId));
  assert.doesNotMatch(personal, /Fixture|在线状态|生效修订|生效模式/);
});

test('production leaves mode unapplied and does not accept fixture claims', t => {
  const { control, pin, evidence, submit, registration, addLogin } = setup(t, false);
  const otherHost = `h_${'4'.repeat(32)}`;
  assert.throws(() => verifyPlatformControlFixtures([{ ...pin, hostId: otherHost }], [{ ...evidence, hostId: otherHost }]), /fixture evidence/);
  assert.equal(control.hostKey(hostId).publicKey, pin.publicKey);
  assert.equal(control.phoneKey(anotherAccount, registration.registrationId), null);
  submit('instance.approval.set', { hostId, approved: true }, 0);
  const blocked = submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  assert.equal(blocked.status, 'blocked');
  assert.equal(submit(blocked.type, blocked.payload, blocked.expectedRevision, blocked.operationId).status, 'blocked');
  assert.equal(control.snapshot(hostId), null);
  assert.deepEqual(control.poll(hostId).deliveries, []);
  assert.throws(() => control.leaseEligibility({ hostId, accountId, registrationId: registration.registrationId, loginSessionId: addLogin() }),
    { code: 'instance/mode-blocked' });
});

test('scope, epochs, stable bytes, unknown mode and later restriction are independent', t => {
  const { store, control, registration, submit, ackFor, applyNext, init } = setup(t);
  init();
  const applied = control.snapshot(hostId);
  assert.equal(applied.policyRevision, 4);
  assert.equal(applied.mode, 'exclusive');
  assert.throws(() => submit('instance.member.set', { hostId, accountId: anotherAccount, status: 'enabled' }, 4), { code: 'permission/denied' });
  const pending = submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 4);
  assert.throws(() => submit(pending.type, { ...pending.payload, mode: 'exclusive', exclusiveOwnerAccountId: accountId }, 4, pending.operationId),
    { code: 'operation/conflict' });
  assert.throws(() => control.ack(hostId, ackFor({ ...pending, cursor: pending.controlCursor })), { code: 'revision/conflict' });
  const delivered = control.poll(hostId).deliveries[0];
  assert.throws(() => control.poll(hostId, delivered.cursor), { code: 'revision/conflict' });
  const unknown = ackFor(delivered, 'unknown');
  control.ack(hostId, unknown);
  const [reconciled] = control.poll(hostId, 0, 1, [delivered.operationId]).reconciliation;
  assert.deepEqual(reconciled.delivery, delivered);
  assert.deepEqual(reconciled.ack, unknown);
  assert.equal(reconciled.operation.status, 'unknown');
  assert.deepEqual(control.poll(hostId).reconciliation, []);
  assert.deepEqual(control.poll(hostId).deliveries, []);
  const restrict = submit('instance.phone-grant.set', { hostId, accountId, registrationId: registration.registrationId, deviceId, status: 'revoked' }, 5);
  assert.equal(restrict.status, 'pending_sync');
  const restrictiveDelivery = control.poll(hostId).deliveries[0];
  // This later snapshot has already been offered with the original mode. Keep it immutable.
  assert.throws(() => control.ack(hostId, ackFor(delivered)), { code: 'revision/conflict' });
  assert.deepEqual(control.poll(hostId).deliveries, [restrictiveDelivery]);
  assert.throws(() => new PlatformControl(store).ack(hostId, ackFor(restrictiveDelivery)), { code: 'instance/mode-blocked' });
  control.ack(hostId, ackFor(restrictiveDelivery));
  assert.equal(control.snapshot(hostId).policyRevision, 6);
  assert.equal(control.snapshot(hostId).mode, 'exclusive');
  assert.equal(control.snapshot(hostId).exclusiveOwnerAccountId, accountId);
  assert.equal(control.snapshot(hostId).phoneGrants[0].status, 'revoked');
  assert.deepEqual(control.snapshot(hostId, 4), applied);
  assert.deepEqual(control.ack(hostId, ackFor(restrictiveDelivery)).delivery, restrictiveDelivery);
  assert.throws(() => control.ack(hostId, { ...ackFor(restrictiveDelivery), resultDigest: '0'.repeat(64) }), { code: 'operation/conflict' });
  assert.throws(() => control.ack(hostId, ackFor(delivered)), { code: 'revision/conflict' });
  assert.equal(control.operation(accountId, pending.operationId).status, 'unknown');
  control.ack(hostId, ackFor(delivered, 'failed', 'revision/conflict'));
  assert.equal(control.operation(accountId, pending.operationId).status, 'failed');
  assert.deepEqual(control.poll(hostId).reconciliation, []);
  assert.equal(submit(pending.type, pending.payload, pending.expectedRevision, pending.operationId).status, 'failed');
  store.transaction(() => store.db.prepare("UPDATE platform_users SET role='user' WHERE account_id=?").run(accountId));
  assert.throws(() => submit(pending.type, pending.payload, pending.expectedRevision, pending.operationId), { code: 'permission/denied' });
});

test('r8 blocked mode stays blocked after r9 revocation advances beyond r7', t => {
  const { control, registration, submit, ackFor, applyNext, init } = setup(t);
  init();
  const grant = { hostId, accountId, registrationId: registration.registrationId, deviceId };
  for (const [expectedRevision, status] of [[4, 'disabled'], [5, 'enabled'], [6, 'disabled']]) {
    submit('instance.phone-grant.set', { ...grant, status }, expectedRevision);
    applyNext();
  }
  const r7 = control.snapshot(hostId);
  assert.equal(r7.policyRevision, 7);
  const mode = submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 7);
  const r8 = control.poll(hostId).deliveries[0];
  assert.equal(r8.desiredRevision, 8);
  const blocked = ackFor(r8, 'blocked', 'instance/mode-blocked');
  control.ack(hostId, blocked);
  assert.deepEqual(control.snapshot(hostId), r7);
  const revoke = submit('instance.phone-grant.set', { ...grant, status: 'revoked' }, 8);
  const r9 = applyNext();
  assert.equal(r9.desiredRevision, 9);
  assert.equal(r9.baseAppliedRevision, 7);
  assert.equal(control.operation(accountId, revoke.operationId).status, 'applied');
  assert.equal(control.operation(accountId, mode.operationId).status, 'blocked');
  assert.deepEqual(control.ack(hostId, blocked).ack, blocked);
  const [view] = control.consoleOperation(accountId, mode.operationId, NOW).deliveries;
  assert.equal(view.hostAppliedRevision, 9);
  assert.equal(view.desiredRevision, 8);
  assert.equal(view.state, 'blocked');
  assert.deepEqual(view.terminalAck, blocked);
  const effective = control.snapshot(hostId);
  assert.equal(effective.policyRevision, 9);
  assert.equal(effective.mode, r7.mode);
  assert.equal(effective.exclusiveOwnerAccountId, r7.exclusiveOwnerAccountId);
  assert.equal(effective.phoneGrants[0].status, 'revoked');
});

for (const restriction of ['logout', 'phone-grant', 'host-disabled', 'owner-disabled']) {
  test(`a delivered mode ACK allows a concurrent ${restriction} to reach the next cursor`, t => {
    const { store, control, registration, submit, ackFor, addLogin, init } = setup(t);
    init();
    const loginSessionId = addLogin();
    const lease = control.leaseEligibility({ hostId, accountId, registrationId: registration.registrationId, loginSessionId });
    control.recordLease({ ...lease, leaseId: platformId('lease_') });
    const exclusive = restriction === 'owner-disabled';
    const mode = submit('instance.mode.set', { hostId, mode: exclusive ? 'exclusive' : 'shared',
      exclusiveOwnerAccountId: exclusive ? accountId : null }, 4);
    const [delivery] = control.poll(hostId).deliveries;
    assert.equal(delivery.operationId, mode.operationId);

    switch (restriction) {
      case 'logout':
        store.transaction(now => {
          store.db.prepare('UPDATE platform_login_sessions SET revoked_at=? WHERE login_session_id=?').run(now, loginSessionId);
          control.projectLoginRevocation(now, accountId, loginSessionId);
        });
        break;
      case 'phone-grant':
        submit('instance.phone-grant.set', { hostId, accountId, registrationId: registration.registrationId, deviceId, status: 'revoked' }, 5);
        break;
      case 'host-disabled':
        submit('instance.status.set', { hostId, status: 'disabled' }, 5);
        break;
      case 'owner-disabled':
        store.transaction(now => {
          store.db.prepare("UPDATE platform_users SET status='disabled', account_epoch=2 WHERE account_id=?").run(accountId);
          control.projectAccountPolicy(now, accountId);
        });
        break;
    }
    const stalled = control.poll(hostId);
    assert.equal(stalled.desiredRevision, 6);
    assert.equal(stalled.appliedRevision, 4);
    assert.equal(stalled.restrictionPendingRevision, 6);
    assert.deepEqual(stalled.deliveries, [delivery]);
    const result = control.ack(hostId, ackFor(delivery));
    assert.equal(result.operation.status, 'applied');
    const confirmed = control.snapshot(hostId);
    assert.equal(confirmed.policyRevision, 5);
    assert.equal(confirmed.mode, mode.payload.mode);
    assert.equal(confirmed.exclusiveOwnerAccountId, mode.payload.exclusiveOwnerAccountId);
    // The confirmed bytes are exactly the signed proposal carried by the delivery: the host
    // could only ACK after durably committing them, so the center must not rebuild them.
    // The concurrent restriction keeps its own higher revision and converges right after.
    if (restriction === 'logout') assert.deepEqual(confirmed.revokedLoginSessions, []);
    if (restriction === 'phone-grant') assert.equal(confirmed.phoneGrants[0].status, 'enabled');
    if (restriction === 'host-disabled') assert.equal(confirmed.hostStatus, 'enabled');
    if (restriction === 'owner-disabled') assert.equal(confirmed.subjectEpochs[0].accountStatus, 'active');

    const afterMode = control.poll(hostId, delivery.cursor);
    assert.equal(afterMode.restrictionPendingRevision, 6);
    const [next] = afterMode.deliveries;
    assert.equal(next.cursor, delivery.cursor + 1);
    assert.equal(next.desiredRevision, 6);
    if (restriction === 'logout') assert.equal(next.revocation.loginSessionId, loginSessionId);
    else {
      assert.equal(next.snapshot.mode, confirmed.mode);
      assert.equal(next.snapshot.exclusiveOwnerAccountId, confirmed.exclusiveOwnerAccountId);
      if (restriction === 'phone-grant') assert.equal(next.snapshot.phoneGrants[0].status, 'revoked');
      if (restriction === 'host-disabled') assert.equal(next.snapshot.hostStatus, 'disabled');
      if (restriction === 'owner-disabled') assert.equal(next.snapshot.subjectEpochs[0].accountStatus, 'disabled');
    }
    control.ack(hostId, ackFor(next));
    const settled = control.poll(hostId, next.cursor);
    assert.equal(settled.controlCursor, next.cursor);
    assert.equal(settled.restrictionPendingRevision, null);
    const restrictedPolicy = control.snapshot(hostId);
    assert.deepEqual(control.ack(hostId, ackFor(delivery)), result);
    assert.deepEqual(control.snapshot(hostId), restrictedPolicy);
  });
}

test('an unknown r8 mode reconciles by ID after a standalone r9 revocation ACK', t => {
  const { store, control, registration, submit, ackFor, applyNext, addLogin, init } = setup(t);
  init();
  for (const revision of [4, 5, 6]) {
    submit('instance.member.set', { hostId, accountId: anotherAccount, status: 'revoked' }, revision);
    applyNext();
  }
  const loginSessionId = addLogin();
  const lease = control.leaseEligibility({ hostId, accountId, registrationId: registration.registrationId, loginSessionId });
  control.recordLease({ ...lease, leaseId: platformId('lease_') });
  submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 7);
  const [mode] = control.poll(hostId).deliveries;
  control.ack(hostId, ackFor(mode, 'unknown'));
  store.transaction(now => {
    store.db.prepare('UPDATE platform_login_sessions SET revoked_at=? WHERE login_session_id=?').run(now, loginSessionId);
    control.projectLoginRevocation(now, accountId, loginSessionId);
  });
  const revocation = applyNext();
  assert.equal(revocation.desiredRevision, 9);
  assert.equal(revocation.snapshot, null);
  assert.equal(control.snapshot(hostId).policyRevision, 7);
  assert.equal(control.ack(hostId, ackFor(mode)).operation.status, 'applied');
  const result = control.poll(hostId, revocation.cursor, 1, [mode.operationId]);
  assert.equal(result.controlCursor, revocation.cursor);
  assert.equal(result.appliedRevision, 8);
  assert.equal(result.desiredRevision, 9);
  assert.equal(result.reconciliation[0].operation.status, 'applied');
  assert.equal(control.snapshot(hostId).mode, 'shared');
  // Confirmed bytes are the signed proposal; the login revocation keeps its standalone
  // overlay and is carried by the next policy revision.
  assert.deepEqual(control.snapshot(hostId).revokedLoginSessions, []);
});

test('a later restriction preserves a grant acknowledged immediately before delivery', t => {
  const { control, registration, submit, ackFor, applyNext, init, advance } = setup(t);
  init();
  const grant = { hostId, accountId, registrationId: registration.registrationId, deviceId };
  submit('instance.phone-grant.set', { ...grant, status: 'disabled' }, 4);
  applyNext();
  submit('instance.phone-grant.set', { ...grant, status: 'enabled' }, 5);
  submit('instance.member.set', { hostId, accountId: anotherAccount, status: 'revoked' }, 6);
  assert.deepEqual(control.poll(hostId, 0, 100).deliveries.map(d => d.desiredRevision), [6]);
  applyNext();
  const restriction = control.poll(hostId).deliveries[0];
  assert.equal(restriction.desiredRevision, 7);
  assert.equal(restriction.baseAppliedRevision, 6);
  assert.equal(restriction.snapshot.phoneGrants[0].status, 'enabled');
  assert.equal(restriction.snapshot.members.find(member => member.accountId === anotherAccount).status, 'revoked');
  advance(1_000);
  assert.deepEqual(control.poll(hostId).deliveries, [restriction]);
  control.ack(hostId, ackFor(restriction));
  assert.deepEqual(control.snapshot(hostId), restriction.snapshot);
});

test('lease recording and logout projection roll back atomically and affect only the original login', t => {
  const { store, control, registration, init, addLogin, ackFor, fault } = setup(t);
  init();
  const signingKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });
  const signing = new PlatformSigning(store, signingKey);
  signing.initialize();
  const audience = { kind: 'host', hostId };
  const l1 = addLogin(), l2 = addLogin();
  const scope = { accountId, hostId, registrationId: registration.registrationId };
  const issue = loginSessionId => store.transaction(() => {
    const lease = { ...control.leaseEligibility({ ...scope, loginSessionId }), leaseId: platformId('lease_') };
    const signed = signing.issue({ schemaVersion: 1, purpose: 'business-lease', payload: lease }, audience);
    control.recordLease(lease);
    return signed.payload;
  });
  const lease = issue(l1);
  const unaffected = issue(l2);
  assert.equal(lease.expiresAt, NOW + 7_200_000);
  const logout = () => store.transaction(now => {
    store.db.prepare('UPDATE platform_login_sessions SET revoked_at=? WHERE login_session_id=?').run(now, l1);
    control.projectLoginRevocation(now, accountId, l1);
  });
  fault('before-commit');
  assert.throws(logout, /injected before-commit/);
  fault(undefined);
  assert.equal(control.poll(hostId).deliveries.length, 0);
  assert.deepEqual(issue(l1).authEpoch, lease.authEpoch);
  logout();
  assert.throws(() => issue(l1), { code: 'auth/invalid' });
  assert.deepEqual(issue(l2).authEpoch, unaffected.authEpoch);
  const delivery = control.poll(hostId).deliveries[0];
  assert.equal(delivery.kind, 'login-revocation');
  const signRevocation = () => signing.issue({ schemaVersion: 1, purpose: 'login-revocation', payload: delivery.revocation },
    audience, delivery.operationId);
  const signed = signRevocation();
  assert.deepEqual(signed.payload, delivery.revocation);
  assert.deepEqual(signRevocation(), signed);
  assert.equal(delivery.revocation.loginSessionId, l1);
  assert.equal(delivery.revocation.maxIssuedLeaseExpiresAt, lease.expiresAt);
  assert.equal(delivery.revocation.retainUntil, lease.expiresAt + 300_000);
  const ack = ackFor(delivery);
  fault('before-commit');
  assert.throws(() => control.ack(hostId, ack), /injected before-commit/);
  fault(undefined);
  assert.deepEqual(control.poll(hostId).deliveries, [delivery]);
  control.ack(hostId, ack);
  assert.deepEqual(control.ack(hostId, ack).delivery, delivery);
  assert.equal(delivery.snapshot, null);
  assert.equal(control.snapshot(hostId).policyRevision, unaffected.policyRevision);
  assert.deepEqual(issue(l2).authEpoch, unaffected.authEpoch);
});

test('ACK verifies the exact canonical result against the original delivery before consuming its cursor', t => {
  const { control, init, submit, ackFor } = setup(t);
  init();
  submit('instance.member.set', { hostId, accountId: anotherAccount, status: 'revoked' }, 4);
  const delivery = control.poll(hostId).deliveries[0];
  const { resultDigest, ...result } = ackFor(delivery, 'failed', 'revision/conflict');
  const canonical = `{"controlCursor":${delivery.cursor},"desiredRevision":${delivery.desiredRevision},"error":"revision/conflict","hostId":"${hostId}","operationId":"${delivery.operationId}","resultRevision":null,"status":"failed"}`;
  assert.equal(resultDigest, createHash('sha256').update(canonical).digest('hex'));
  const ack = { ...result, resultDigest };
  assert.throws(() => control.ack(hostId, { ...ack, controlCursor: delivery.cursor + 1 }), { code: 'revision/conflict' });
  assert.throws(() => control.ack(hostId, { ...ack, resultDigest: 'bad' }), { code: 'request/invalid' });
  assert.throws(() => control.ack(hostId, { ...ack, error: 'permission/denied' }), { code: 'operation/conflict' });
  assert.throws(() => control.ack(hostId, { ...ack, resultDigest: controlAckResultDigest(`h_${'9'.repeat(32)}`, delivery, result) }),
    { code: 'operation/conflict' });
  const { deliveries, reconciliation } = control.poll(hostId, 0, 100, [delivery.operationId]);
  assert.deepEqual(deliveries, [delivery]);
  assert.deepEqual(reconciliation, []);
  const durable = control.ack(hostId, ack);
  assert.deepEqual(control.ack(hostId, ack), durable);
  assert.deepEqual(control.poll(hostId, 0, 100, [delivery.operationId]).reconciliation, [durable]);
});

test('poll returns one head and one explicitly requested durable full-snapshot result', t => {
  const { control, init, submit, ackFor } = setup(t);
  init();
  for (let revision = 4; revision < 7; revision++) {
    submit('instance.member.set', { hostId, accountId: anotherAccount, status: 'revoked' }, revision);
  }
  const first = control.poll(hostId).deliveries[0];
  const known = control.ack(hostId, ackFor(first));
  const second = control.poll(hostId).deliveries[0];
  const unknown = control.ack(hostId, ackFor(second, 'unknown'));
  const head = control.poll(hostId).deliveries[0];
  assert.ok(first.snapshot && second.snapshot && head.snapshot);
  assert.deepEqual(control.poll(hostId, 0, 100, []).reconciliation, []);
  assert.deepEqual(control.poll(hostId, 0, 100, [platformId('op_'), head.operationId]).reconciliation, []);
  const poll = control.poll(hostId, 0, 100, [second.operationId, first.operationId]);
  assert.deepEqual(poll.deliveries, [head]);
  assert.deepEqual(poll.reconciliation, [known]);
  assert.deepEqual(control.poll(hostId, 0, 100, [second.operationId]).reconciliation, [unknown]);
});

test('a revocation projected after the issuing key stopped signing is signed by its successor; a later policy carries it', t => {
  const { store, control, registration, init, addLogin, ackFor, advance, submit } = setup(t);
  const signing = new PlatformSigning(store, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const dshKey = signing.initialize().keyset.payload.keys.find(key => key.domain === 'dsh');
  // Last second of the first key's signing period; the planner has already pre-published its successor.
  advance(dshKey.signUntil - NOW - 1000);
  signing.trust.run();
  init();
  const audience = { kind: 'host', hostId };
  const loginSessionId = addLogin(PLATFORM_MAX_LIFETIME_MS + 60_000);
  const lease = store.transaction(() => {
    const payload = { ...control.leaseEligibility({ hostId, registrationId: registration.registrationId, accountId, loginSessionId }),
      leaseId: platformId('lease_') };
    const signed = signing.issue({ schemaVersion: 1, purpose: 'business-lease', payload }, audience);
    assert.equal(signed.kid, dshKey.kid);
    control.recordLease(payload);
    return payload;
  });
  advance(2 * PLATFORM_REPLAY_RETENTION_MS);
  signing.trust.run();
  store.transaction(now => {
    store.db.prepare('UPDATE platform_login_sessions SET revoked_at=? WHERE login_session_id=?').run(now, loginSessionId);
    control.projectLoginRevocation(now, accountId, loginSessionId);
  });
  const delivery = control.poll(hostId).deliveries[0];
  assert.equal(delivery.kind, 'login-revocation');
  assert.equal(delivery.snapshot, null);
  assert.equal(delivery.revocation.retainUntil, lease.expiresAt + PLATFORM_REPLAY_RETENTION_MS);
  assert.equal(delivery.revocation.maxIssuedLeaseExpiresAt, lease.expiresAt);
  const envelope = signing.issue({ schemaVersion: 1, purpose: 'login-revocation', payload: delivery.revocation }, audience, delivery.operationId);
  assert.deepEqual(envelope.payload, delivery.revocation);
  assert.notEqual(envelope.kid, dshKey.kid);
  assert.ok(delivery.revocation.retainUntil <= signing.trust.currentKeyset().keys.find(key => key.kid === envelope.kid).verifyUntil);
  const unknown = control.ack(hostId, ackFor(delivery, 'unknown'));
  submit('instance.member.set', { hostId, accountId: anotherAccount, status: 'revoked' }, delivery.desiredRevision);
  const update = control.poll(hostId).deliveries[0];
  assert.deepEqual(update.snapshot.revokedLoginSessions, [delivery.revocation]);
  control.ack(hostId, ackFor(update));
  assert.deepEqual(control.poll(hostId, 0, 1, [delivery.operationId]).reconciliation, [unknown]);
  const late = control.ack(hostId, ackFor(delivery));
  assert.equal(late.ack.status, 'applied');
  assert.equal(control.snapshot(hostId).policyRevision, update.desiredRevision);
});

test('expired revocation cleanup is host-scoped and waits for a durable terminal ACK', t => {
  const { store, control, pin, addLogin, advance, fault } = setup(t);
  const signing = new PlatformSigning(store, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }));
  signing.initialize();
  const otherHostId = `h_${'4'.repeat(32)}`;
  control.registerHost({ ...pin, hostId: otherHostId, displayName: 'Other', description: 'Other host',
    osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' });
  const loginSessionId = addLogin();
  store.transaction(now => {
    // Seed the same session's historical lease maxima for two hosts.
    const record = store.db.prepare('INSERT INTO platform_control_lease_max VALUES (?,?,?,?)');
    record.run(hostId, loginSessionId, accountId, NOW + 60_000);
    record.run(otherHostId, loginSessionId, accountId, NOW + 60_000);
    store.db.prepare('UPDATE platform_login_sessions SET revoked_at=? WHERE login_session_id=?').run(now, loginSessionId);
    control.projectLoginRevocation(now, accountId, loginSessionId);
  });
  const rows = () => store.db.prepare('SELECT host_id FROM platform_control_revocations ORDER BY host_id').all().map(row => row.host_id);
  const ack = (delivery, host, status, error) => {
    const result = { operationId: delivery.operationId, status, resultRevision: null, controlCursor: delivery.cursor, error };
    return { ...result, resultDigest: controlAckResultDigest(host, delivery, result) };
  };
  const original = control.poll(hostId).deliveries[0];
  const other = control.poll(otherHostId).deliveries[0];
  const envelope = signing.issue({ schemaVersion: 1, purpose: 'login-revocation', payload: original.revocation },
    { kind: 'host', hostId }, original.operationId);
  const otherAck = ack(other, otherHostId, 'blocked', 'instance/mode-blocked');
  control.ack(otherHostId, otherAck);
  advance(original.revocation.retainUntil - NOW - 1);
  control.poll(otherHostId);
  assert.deepEqual(rows(), [hostId, otherHostId]);
  advance(1);
  assert.deepEqual(control.poll(hostId).deliveries, [original]);
  const unknown = control.ack(hostId, ack(original, hostId, 'unknown', null));
  assert.deepEqual(control.poll(hostId, 0, 1, [original.operationId, other.operationId]).reconciliation, [unknown]);
  assert.deepEqual(rows(), [hostId, otherHostId]);
  const terminal = ack(original, hostId, 'failed', 'auth/expired');
  fault('before-commit');
  assert.throws(() => control.ack(hostId, terminal), /injected before-commit/);
  fault(undefined);
  assert.deepEqual(control.poll(hostId, 0, 1, [original.operationId]).reconciliation, [unknown]);
  assert.deepEqual(rows(), [hostId, otherHostId]);
  fault('after-commit');
  assert.throws(() => control.ack(hostId, terminal), /injected after-commit/);
  fault(undefined);
  const retained = control.ack(hostId, terminal);
  assert.deepEqual(retained, { delivery: original, ack: terminal, operation: null });
  assert.deepEqual(rows(), [otherHostId]);
  assert.deepEqual(control.poll(hostId, 0, 1, [original.operationId]).reconciliation, [retained]);
  assert.deepEqual(control.poll(hostId, 0, 1, [other.operationId]).reconciliation, []);
  assert.deepEqual(signing.cachedDelivery('login-revocation', original.operationId), envelope);
  control.poll(otherHostId);
  assert.deepEqual(rows(), []);
  assert.deepEqual(control.ack(otherHostId, otherAck).delivery, other);
  for (const delivery of [original, other]) {
    const view = control.consoleOperation(accountId, delivery.operationId, original.revocation.retainUntil);
    assert.deepEqual(view.revocation, { operationId: delivery.operationId, accountId, revokedAt: NOW });
    assert.deepEqual(view.deliveries.map(row => row.terminalAck), [terminal, otherAck]);
  }
  store.transaction(now => control.projectLoginRevocation(now, accountId, loginSessionId, NOW));
  assert.deepEqual(control.poll(hostId).deliveries, []);
  assert.deepEqual(control.poll(otherHostId).deliveries, []);
});
