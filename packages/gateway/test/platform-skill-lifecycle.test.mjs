import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isSkillStatus, parseSkillSigned } from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformSkillUploads } from '../src/platform-skill-uploads.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { packSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';

const operationId = () => `operation_${randomBytes(16).toString('hex')}`;
const denied = { code: 'permission/denied' };
const conflict = { code: 'revision/conflict' };
const applied = ({ deliveryId, releaseId, desiredRevision, treeDigest }) => ({ operationId: operationId(), deliveryId, releaseId,
  desiredRevision, state: 'applied', observedDigest: treeDigest });
const removed = ({ deliveryId, desiredRevision }) => ({ operationId: operationId(), deliveryId, desiredRevision, state: 'removed' });

/** Synthetic accounts, hosts and keys. Bundles are real, packed from temporary directories into the artifact store. */
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-lifecycle-'));
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const dbPath = join(dir, 'data/platform.sqlite');
  const f = { now: Date.now(), open(initialize = false) {
    f.store = new PlatformStore({ dbPath, witnessPath: join(dir, 'witness.sqlite'), origin: 'https://fixture.example.com', initialize,
      clock: { wall: () => f.now, monotonic: () => 0 } });
    const signing = new PlatformSigning(f.store, pem);
    signing.initialize();
    f.service = new PlatformSkillUploads(f.store, signing);
  } };
  f.open(true);
  t.after(() => { f.store.close(); rmSync(dir, { recursive: true, force: true }); });
  const db = f.store.db, expiresAt = f.now + 600000;
  const account = () => ({ accountId: platformId('acc_'), loginSessionId: platformId('login_') });
  f.alice = account(); f.bob = account();
  for (const actor of [f.alice, f.bob]) {
    db.prepare(`INSERT INTO platform_users VALUES (?,?,?,'user','active',1,1,'fixture',1,1)`).run(actor.accountId, actor.accountId, 'user');
    db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'web',NULL,?,NULL,1,1,1,?,?,NULL)`).run(actor.loginSessionId, actor.accountId, actor.loginSessionId, expiresAt, expiresAt);
  }
  const host = owner => {
    const hostId = `h_${randomBytes(16).toString('hex')}`, { accountId } = owner;
    const member = { accountId, status: 'enabled', membershipEpoch: 1 };
    const policy = { schemaVersion: 1, hostId, policyRevision: 1, mode: 'exclusive', hostEpoch: 1, hostStatus: 'enabled',
      hostApproval: 'approved', exclusiveOwnerAccountId: accountId, issuedAt: f.now, expiresAt, members: [member], phoneGrants: [],
      subjectEpochs: [], revokedLoginSessions: [], fixedOwnerDomainId: sha256(hostId) };
    db.prepare('INSERT INTO platform_control_hosts(host_id,entity) VALUES (?,?)').run(hostId, JSON.stringify({ approval: 'approved', status: 'enabled',
      hostKeyFingerprint: sha256(hostId), mode: 'exclusive', exclusiveOwnerAccountId: accountId, pendingModeOperationId: null, hostEpoch: 1,
      desiredRevision: 1, appliedRevision: 1, policyExpiresAt: expiresAt }));
    db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(sha256(hostId), hostId, accountId, hostId, accountId);
    db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId, accountId, JSON.stringify(member));
    db.prepare('INSERT INTO platform_control_policies VALUES (?,1,?)').run(hostId, JSON.stringify(policy));
    return { targetKind: 'host', targetId: hostId, accountId };
  };
  f.hostA = host(f.alice); f.hostB = host(f.alice); f.hostC = host(f.bob);
  f.run = (actor, method, data) => f.service.execute(actor, method, data, () => {});
  f.pull = (target, method, data) => f.service.execute({ hostId: target.targetId, keyFingerprint: sha256(target.targetId) }, method, data, () => {});
  f.plan = (target, sinceRevision = 0) => f.pull(target, 'plan', { targetId: target.targetId, sinceRevision });
  f.item = async (actor, skillId) => (await f.run(actor, 'list', {})).items.find(item => item.skillId === skillId);
  /** Preview, then confirm with a new operation ID, as the console and App do. */
  f.confirm = async (actor, method, action, change, expectedRevision) => {
    const preview = await f.run(actor, 'preview', { operationId: operationId(), expectedRevision, action, change });
    const input = method === 'review' || method === 'configure'
      ? { ...change, ...(method === 'review' ? { action } : {}), changeDigest: preview.changeDigest }
      : change;
    return { preview, result: await f.run(actor, method, { ...input, operationId: operationId(), expectedRevision, confirmationId: preview.confirmationId }) };
  };
  let packs = 0;
  f.pack = async (slug, version, body = 'Synthetic content') => {
    const source = join(dir, `pack-${packs++}`);
    mkdirSync(source);
    writeFileSync(join(source, 'SKILL.md'), body);
    writeFileSync(join(source, 'manifest.yaml'), JSON.stringify({ slug, name: slug, description: 'Synthetic fixture', version, schema: 1,
      executors: ['dsh'], requiredConnectors: [], requiresSkills: [], resources: [], modelInvocable: true, platforms: ['darwin'] }));
    const data = await packSkillBundle(source);
    const facts = verifySkillBundle(data);
    mkdirSync(join(`${dbPath}.skills`, 'sha256'), { recursive: true });
    writeFileSync(join(`${dbPath}.skills`, 'sha256', facts.bundleDigest), data);
    return { manifest: facts.manifest, bundleDigest: facts.bundleDigest, treeDigest: facts.treeDigest, bytes: data.length };
  };
  f.create = (actor, slug, ownerKind = 'personal') => f.service.create(actor, { operationId: operationId(), expectedRevision: 0,
    newSkill: { slug, name: slug, description: 'Synthetic fixture', ownerKind, ownerId: actor.accountId, targets: [] } });
  f.publish = async (actor, skillId, version, baseReleaseId, body) => {
    const item = await f.item(actor, skillId);
    const pack = await f.pack(item.slug, version, body);
    const candidate = f.service.candidate(actor, { operationId: operationId(), expectedRevision: item.revision, skillId,
      ...(baseReleaseId ? { baseReleaseId } : {}), ...pack });
    if (candidate.state !== 'pending') return candidate;
    return (await f.confirm(actor, 'review', 'publish', { candidateId: candidate.candidateId }, candidate.revision)).result;
  };
  f.configure = async (actor, skillId, targets, grants = []) => {
    const item = await f.item(actor, skillId);
    return (await f.confirm(actor, 'configure', 'configure', { skillId, grants, targets, publishMode: 'confirm' }, item.revision)).result;
  };
  /** Deliver every pending change to one host and report it, as a current consumer does. */
  f.apply = async target => {
    const plan = await f.plan(target);
    for (const signed of plan.signedChanges) await f.pull(target, 'report', signed.payload.action === 'remove' ? removed(signed.payload) : applied(signed.payload));
    return plan.signedChanges.map(signed => signed.payload);
  };
  return f;
}

test('rollback re-validates the old release, distributes it with a higher revision and keeps history', async t => {
  const f = fixture(t), { alice } = f;
  const { skillId } = f.create(alice, 'review-commit');
  const v1 = await f.publish(alice, skillId, '1.0.0');
  await f.configure(alice, skillId, [f.hostA]);
  const [first] = await f.apply(f.hostA);
  const v2 = await f.publish(alice, skillId, '2.0.0', v1.releaseId);
  const [second] = await f.apply(f.hostA);
  assert.ok(second.desiredRevision > first.desiredRevision);
  const item = await f.item(alice, skillId);
  assert.deepEqual(item.releases.map(r => r.version), ['2.0.0', '1.0.0']);
  const change = { skillId, releaseId: v1.releaseId };
  const preview = await f.run(alice, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'rollback', change });
  assert.equal(preview.diff.before.version, '2.0.0');
  assert.equal(preview.diff.after.version, '1.0.0');
  assert.deepEqual(preview.diff.targets, [f.hostA]);
  // A preview binds the exact revision and is single use.
  const commit = { ...change, operationId: operationId(), expectedRevision: item.revision, confirmationId: preview.confirmationId };
  await assert.rejects(f.run(f.bob, 'rollback', commit), denied);
  const done = await f.run(alice, 'rollback', commit);
  assert.deepEqual(await f.run(alice, 'rollback', commit), done);
  await assert.rejects(f.run(alice, 'rollback', { ...commit, operationId: operationId() }), conflict);
  const status = await f.run(alice, 'status', { method: 'rollback', operationId: commit.operationId });
  assert.ok(isSkillStatus(status, { method: 'rollback', operationId: commit.operationId }));
  const plan = await f.plan(f.hostA, second.desiredRevision);
  assert.equal(plan.signedChanges.length, 1);
  const rollback = plan.signedChanges[0].payload;
  assert.equal(rollback.action, 'rollback');
  assert.equal(rollback.releaseId, v1.releaseId);
  assert.ok(rollback.desiredRevision > second.desiredRevision);
  assert.equal(plan.releases[0].payload.releaseId, v1.releaseId);
  // The superseded v2 delivery cannot report any more. The rollback downloads and applies like an install.
  await assert.rejects(f.pull(f.hostA, 'report', applied(second)), denied);
  await f.pull(f.hostA, 'download', { deliveryId: rollback.deliveryId, releaseId: rollback.releaseId, offset: 0, length: 16 });
  await f.pull(f.hostA, 'report', applied(rollback));
  const after = await f.item(alice, skillId);
  assert.equal(after.currentReleaseId, v1.releaseId);
  assert.deepEqual(after.installs.map(i => [i.action, i.state, i.appliedReleaseId]), [['rollback', 'applied', v1.releaseId]]);
  assert.equal(after.releases.length, 2);
  await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: after.revision, action: 'rollback',
    change: { skillId, releaseId: v1.releaseId } }), conflict);
  assert.ok(v2.releaseId);
});

test('local uninstall removes one target, survives new versions and configuration, and the owner restores it', async t => {
  const f = fixture(t), { alice, bob } = f;
  const { skillId } = f.create(alice, 'cw-design');
  const v1 = await f.publish(alice, skillId, '1.0.0');
  await f.configure(alice, skillId, [f.hostA, f.hostB]);
  const [installA] = await f.apply(f.hostA);
  await f.apply(f.hostB);
  let item = await f.item(alice, skillId);
  const change = { skillId, mode: 'local', targetId: f.hostA.targetId };
  await assert.rejects(f.run(bob, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'remove', change }), denied);
  const { preview, result } = await f.confirm(alice, 'remove', 'remove', change, item.revision);
  assert.deepEqual(preview.diff.targets, [f.hostA]);
  assert.equal(result.state, 'uninstalled');
  const plan = await f.plan(f.hostA, installA.desiredRevision);
  assert.deepEqual(plan.signedChanges.map(s => s.payload.action), ['remove']);
  assert.deepEqual(plan.releases, []);
  const removal = plan.signedChanges[0].payload;
  assert.ok(removal.desiredRevision > installA.desiredRevision);
  assert.equal(parseSkillSigned(plan.signedChanges[0])?.purpose, 'host-skill-delivery');
  // Old reports, downloads and receipts of the replaced install cannot revive it.
  await assert.rejects(f.pull(f.hostA, 'report', applied(installA)), denied);
  await assert.rejects(f.pull(f.hostA, 'download', { deliveryId: installA.deliveryId, releaseId: v1.releaseId, offset: 0, length: 8 }), denied);
  await assert.rejects(f.pull(f.hostA, 'report', { ...removed(removal), releaseId: v1.releaseId }));
  const inspected = await f.pull(f.hostA, 'plan', { targetId: f.hostA.targetId, sinceRevision: 0, inspectDeliveryId: removal.deliveryId });
  assert.equal(inspected.inspection.state, 'pending');
  const report = removed(removal);
  await f.pull(f.hostA, 'report', report);
  assert.deepEqual(await f.pull(f.hostA, 'report', report), { revision: removal.desiredRevision });
  item = await f.item(alice, skillId);
  assert.deepEqual(item.installs.map(i => [i.target.targetId, i.action, i.state]).sort(),
    [[f.hostA.targetId, 'remove', 'removed'], [f.hostB.targetId, 'install', 'applied']].sort());
  assert.deepEqual(item.removals.map(r => [r.mode, r.target?.targetId, !!r.restoredAt]), [['local', f.hostA.targetId, false]]);
  // A new version and a repeated configuration reach host B only.
  await f.publish(alice, skillId, '1.1.0', v1.releaseId);
  await f.configure(alice, skillId, [f.hostA, f.hostB]);
  assert.deepEqual((await f.plan(f.hostA)).signedChanges, []);
  assert.equal((await f.apply(f.hostB)).length, 1);
  await assert.rejects(f.confirm(alice, 'remove', 'remove', change, (await f.item(alice, skillId)).revision), conflict);
  // Restore by the target's owner reinstalls the current release with a higher revision.
  item = await f.item(alice, skillId);
  const restored = await f.confirm(alice, 'restore', 'restore', change, item.revision);
  assert.equal(restored.result.state, 'restored');
  const back = await f.apply(f.hostA);
  assert.deepEqual(back.map(p => p.action), ['install']);
  assert.ok(back[0].desiredRevision > removal.desiredRevision);
  item = await f.item(alice, skillId);
  assert.equal(item.removals[0].restoreRevision, restored.result.revision);
});

test('retirement removes every target, blocks writes and old evidence; restore redistributes except local uninstalls', async t => {
  const f = fixture(t), { alice } = f;
  const { skillId } = f.create(alice, 'grilling');
  const v1 = await f.publish(alice, skillId, '1.0.0');
  await f.configure(alice, skillId, [f.hostA, f.hostB]);
  const [installA] = await f.apply(f.hostA);
  const [installB] = await f.apply(f.hostB);
  let item = await f.item(alice, skillId);
  await f.confirm(alice, 'remove', 'remove', { skillId, mode: 'local', targetId: f.hostB.targetId }, item.revision);
  await f.apply(f.hostB);
  item = await f.item(alice, skillId);
  const retire = await f.confirm(alice, 'remove', 'remove', { skillId, mode: 'retire' }, item.revision);
  assert.equal(retire.result.state, 'retired');
  assert.deepEqual(retire.preview.diff.targets, [f.hostA]);
  const plan = await f.plan(f.hostA);
  assert.deepEqual(plan.signedChanges.map(s => s.payload.action), ['remove']);
  await assert.rejects(f.pull(f.hostA, 'report', applied(installA)), denied);
  assert.deepEqual(await f.pull(f.hostA, 'status', { method: 'report', operationId: operationId() }), { state: 'unknown' });
  await assert.rejects(f.pull(f.hostA, 'plan', { targetId: f.hostA.targetId, sinceRevision: 0, inspectDeliveryId: installA.deliveryId }), denied);
  await f.apply(f.hostA);
  item = await f.item(alice, skillId);
  assert.equal(item.retiredRevision, retire.result.revision);
  assert.deepEqual(item.installs.map(i => i.state), ['removed', 'removed']);
  // Nothing can be published, uploaded, rolled back or forked while retired.
  await assert.rejects(f.publish(alice, skillId, '2.0.0', v1.releaseId), conflict);
  await assert.rejects(f.run({ hostId: f.hostA.targetId, keyFingerprint: sha256(f.hostA.targetId) }, 'begin',
    { operationId: operationId(), expectedRevision: 0, skillId, totalBytes: 10, bundleDigest: sha256('x') }), conflict);
  await assert.rejects(f.configure(alice, skillId, [f.hostA]), conflict);
  const restore = await f.confirm(alice, 'restore', 'restore', { skillId, mode: 'retire' }, (await f.item(alice, skillId)).revision);
  assert.equal(restore.result.state, 'restored');
  const back = await f.apply(f.hostA);
  assert.deepEqual(back.map(p => [p.action, p.releaseId]), [['install', v1.releaseId]]);
  assert.deepEqual((await f.plan(f.hostB)).signedChanges, []);
  assert.ok(installB);
});

test('forks copy the upstream artifact, track updates, ignore once, fast-forward or keep local edits, and stop on revocation', async t => {
  const f = fixture(t), { alice, bob } = f;
  const { skillId: upstreamId } = f.create(bob, 'cw-bugfix', 'shared');
  const u1 = await f.publish(bob, upstreamId, '1.0.0');
  await f.configure(bob, upstreamId, [], [{ subjectId: alice.accountId, role: 'use', allowFork: true }]);
  const shared = await f.item(alice, upstreamId);
  assert.equal(shared.canFork, true);
  const fork = await f.run(alice, 'fork', { operationId: operationId(), expectedRevision: shared.revision, skillId: upstreamId, releaseId: u1.releaseId });
  assert.equal(fork.baseReleaseId, u1.releaseId);
  let copy = await f.item(alice, fork.skillId);
  assert.equal(copy.ownerKind, 'personal');
  assert.notEqual(copy.currentReleaseId, u1.releaseId);
  assert.deepEqual(copy.upstream, { state: 'current', releaseId: u1.releaseId, version: '1.0.0', modified: false });
  await f.configure(alice, fork.skillId, [f.hostA]);
  await f.apply(f.hostA);
  // Upstream update: visible, diffable, ignorable once.
  const u2 = await f.publish(bob, upstreamId, '1.1.0', u1.releaseId, 'Upstream change');
  copy = await f.item(alice, fork.skillId);
  assert.equal(copy.upstream.state, 'available');
  const diff = await f.run(alice, 'diff', { skillId: fork.skillId, fromId: u1.releaseId, toId: u2.releaseId });
  assert.deepEqual(diff.files.map(x => x.path), ['SKILL.md', 'manifest.yaml']);
  const ignore = await f.confirm(alice, 'track', 'track', { skillId: fork.skillId, upstreamReleaseId: u2.releaseId, decision: 'ignore' }, copy.revision);
  assert.equal(ignore.result.state, 'ignored');
  assert.deepEqual(ignore.preview.diff.threeWay.ours, []);
  copy = await f.item(alice, fork.skillId);
  assert.equal(copy.upstream.state, 'ignored');
  assert.deepEqual((await f.plan(f.hostA, 99)).signedChanges.filter(s => s.payload.skillId === fork.skillId && s.payload.releaseId === u2.releaseId), []);
  // Adopting an unmodified copy fast-forwards it to a new release of the fork with the upstream artifact.
  const adopt = await f.confirm(alice, 'track', 'track', { skillId: fork.skillId, upstreamReleaseId: u2.releaseId, decision: 'adopt' }, copy.revision);
  assert.equal(adopt.result.state, 'adopted');
  assert.ok(adopt.result.releaseId);
  const [ff] = await f.apply(f.hostA);
  assert.equal(ff.releaseId, adopt.result.releaseId);
  copy = await f.item(alice, fork.skillId);
  assert.deepEqual(copy.upstream, { state: 'current', releaseId: u2.releaseId, version: '1.1.0', modified: false });
  // Personal edits survive a later upstream update; adopting only moves the baseline.
  const mine = await f.publish(alice, fork.skillId, '1.2.0', copy.currentReleaseId, 'My edit');
  const u3 = await f.publish(bob, upstreamId, '1.3.0', u2.releaseId, 'Another upstream change');
  copy = await f.item(alice, fork.skillId);
  assert.deepEqual(copy.upstream, { state: 'available', releaseId: u3.releaseId, version: '1.3.0', modified: true });
  const keep = await f.confirm(alice, 'track', 'track', { skillId: fork.skillId, upstreamReleaseId: u3.releaseId, decision: 'adopt' }, copy.revision);
  assert.equal(keep.result.releaseId, undefined);
  assert.deepEqual(keep.preview.diff.threeWay.ours.map(x => x.path), ['SKILL.md', 'manifest.yaml']);
  copy = await f.item(alice, fork.skillId);
  assert.equal(copy.currentReleaseId, mine.releaseId);
  // Revoking upstream access stops differences and tracking, without exposing upstream identifiers.
  const u4 = await f.publish(bob, upstreamId, '1.4.0', u3.releaseId);
  await f.configure(bob, upstreamId, [], []);
  copy = await f.item(alice, fork.skillId);
  assert.deepEqual(copy.upstream, { state: 'unavailable', modified: true });
  await assert.rejects(f.run(alice, 'diff', { skillId: fork.skillId, fromId: u3.releaseId, toId: u4.releaseId }), denied);
  await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: copy.revision, action: 'track',
    change: { skillId: fork.skillId, upstreamReleaseId: u4.releaseId, decision: 'adopt' } }), denied);
  await assert.rejects(f.run(alice, 'fork', { operationId: operationId(), expectedRevision: 1, skillId: upstreamId, releaseId: u4.releaseId }), denied);
});

test('one active skill per host name: switching to a personal copy needs a confirmed removal first', async t => {
  const f = fixture(t), { alice } = f;
  const { skillId: original } = f.create(alice, 'review-commit', 'shared');
  const v1 = await f.publish(alice, original, '1.0.0');
  await f.configure(alice, original, [f.hostA]);
  await f.apply(f.hostA);
  const { skillId: personal } = f.create(alice, 'review-commit');
  await f.publish(alice, personal, '1.0.0');
  await assert.rejects(f.configure(alice, personal, [f.hostA]), conflict);
  const item = await f.item(alice, original);
  await f.confirm(alice, 'remove', 'remove', { skillId: original, mode: 'local', targetId: f.hostA.targetId }, item.revision);
  // Still pending on the endpoint: the slot is not handed over yet.
  await assert.rejects(f.configure(alice, personal, [f.hostA]), conflict);
  await f.apply(f.hostA);
  await f.configure(alice, personal, [f.hostA]);
  const [install] = await f.apply(f.hostA);
  assert.equal(install.skillId, personal);
  assert.ok(v1.releaseId);
});

test('concurrent edits from two hosts keep both candidates and need a three-way confirmation', async t => {
  const f = fixture(t), { alice } = f;
  const { skillId } = f.create(alice, 'cw-design');
  const v1 = await f.publish(alice, skillId, '1.0.0');
  const item = await f.item(alice, skillId);
  const fromA = f.service.candidate(alice, { operationId: operationId(), expectedRevision: item.revision, skillId, baseReleaseId: v1.releaseId,
    ...await f.pack('cw-design', '1.1.0', 'Edited on host A') });
  const fromB = f.service.candidate(alice, { operationId: operationId(), expectedRevision: item.revision, skillId, baseReleaseId: v1.releaseId,
    ...await f.pack('cw-design', '1.2.0', 'Edited on host B') });
  assert.deepEqual([fromA.state, fromB.state], ['pending', 'pending']);
  await f.confirm(alice, 'review', 'publish', { candidateId: fromA.candidateId }, item.revision);
  const listed = await f.item(alice, skillId);
  assert.deepEqual(listed.candidates.map(c => [c.candidateId, c.state]), [[fromB.candidateId, 'conflict']]);
  const { preview, result } = await f.confirm(alice, 'review', 'publish', { candidateId: fromB.candidateId }, listed.revision);
  assert.deepEqual([preview.diff.threeWay.baseId, preview.diff.threeWay.theirsId, preview.diff.threeWay.oursId],
    [v1.releaseId, listed.currentReleaseId, fromB.candidateId]);
  assert.deepEqual(preview.diff.threeWay.theirs.map(x => x.path), ['SKILL.md', 'manifest.yaml']);
  assert.equal(result.state, 'published');
});
