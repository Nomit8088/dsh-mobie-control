import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { platformCanonicalJson, verifySkillDelivery, verifySkillRelease } from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { PlatformSigning, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { PlatformSkills } from '../src/platform-skills.ts';

const id = prefix => `${prefix}_${randomBytes(16).toString('hex')}`;
const write = expectedRevision => ({ expectedRevision, operationId: id('operation') });
const denied = { code: 'permission/denied' };
const conflict = { code: 'revision/conflict' };
const account = () => ({ accountId: platformId('acc_'), loginSessionId: platformId('login_') });
const alice = account(), bob = account(), admin = account();
const host = { targetKind: 'host', targetId: id('h'), accountId: alice.accountId };
const other = { ...host, targetId: id('h') };
const node = { targetKind: 'node', targetId: id('bn'), accountId: alice.accountId, botId: 'demo', spaceId: id('space') };
const skill = (slug = 'review-commit', owner = alice, ownerKind = 'personal') => ({ slug, name: slug, description: 'fixture',
  ownerId: ownerKind === 'builtin' ? 'platform' : owner.accountId, ownerKind, targets: [] });
function artifact(slug, extra = {}) {
  const entries = ['SKILL.md', 'manifest.yaml'];
  if (slug === 'cw-design') entries.push('templates/design.md');
  const files = entries.map(path => ({ path, digest: sha256(path), bytes: path.length }));
  const manifest = { schema: 1, name: slug, slug, description: 'fixture', version: '1.0.0', executors: ['dsh'], platforms: ['darwin'],
    requiredConnectors: ['dsh'], requiresSkills: [], resources: [], modelInvocable: true, files, ...extra };
  const bytes = Buffer.from(platformCanonicalJson(manifest));
  return { manifest, bundleDigest: sha256(bytes), bytes: bytes.length, treeDigest: sha256(platformCanonicalJson(files)) };
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-skills-'));
  const options = { dbPath: join(root, 'data/platform.sqlite'), witnessPath: join(root, 'witness.sqlite'), origin: 'https://fixture.example.com' };
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const f = { open(initialize = false) {
    f.store = new PlatformStore({ ...options, initialize, fault: phase => f.fault?.(phase) });
    f.signing = new PlatformSigning(f.store, pem);
    f.signing.initialize();
    f.skills = new PlatformSkills(f.store, f.signing);
  } };
  f.open(true);
  t.after(() => { f.store.close(); rmSync(root, { recursive: true, force: true }); });
  const db = f.store.db;
  for (const actor of [alice, bob, admin]) {
    db.prepare(`INSERT INTO platform_users VALUES (?,?,?,?,'active',1,1,'fixture',1,1)`).run(actor.accountId, actor.accountId, 'user', actor === admin ? 'admin' : 'user');
    db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'web',NULL,?,NULL,1,1,1,?,?,NULL)`).run(actor.loginSessionId, actor.accountId, actor.loginSessionId, Date.now()+600000, Date.now()+700000);
  }
  for (const { targetId, accountId } of [host, other]) {
    db.prepare('INSERT INTO platform_control_hosts(host_id,entity) VALUES (?,?)').run(targetId, JSON.stringify({ approval: 'approved', status: 'enabled',
      mode: 'exclusive', exclusiveOwnerAccountId: accountId, pendingModeOperationId: null, hostEpoch: 1, desiredRevision: 1, appliedRevision: 1, policyExpiresAt: Date.now()+600000 }));
    db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(targetId, targetId, accountId, targetId, admin.accountId);
    db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(targetId, accountId, JSON.stringify({ status: 'enabled', membershipEpoch: 1 }));
  }
  db.prepare(`INSERT INTO platform_bot_nodes(node_id,public_key,key_fingerprint,transport,endpoint,display_name,approval,status,node_epoch,runtime_version,created_at,updated_at)
    VALUES (?,'key','fingerprint','public-wss','wss://example.com','node','approved','enabled',1,'test',1,1)`).run(node.targetId);
  db.prepare('UPDATE platform_bot_nodes SET desired_revision=1, applied_revision=1, policy_expires_at=?').run(Date.now()+600000);
  for (const [owner, bot] of [[alice, 'demo'], [bob, 'second']]) {
    db.prepare(`INSERT INTO platform_bot_account_policies VALUES (?,?,'enabled',1,1,'{}','[]',NULL,'{}',1,1)`).run(owner.accountId,node.targetId);
    db.prepare(`INSERT INTO platform_bot_personal_items VALUES (?,?,?,'bot','icon','op','ready',1,1,1,1)`).run(node.targetId,bot,owner.accountId);
    db.prepare(`INSERT INTO platform_bot_registrations VALUES (?,?,'bot','',NULL,'{}','[]','enabled',1,1,1)`).run(node.targetId,bot);
    db.prepare(`INSERT INTO platform_bot_grants VALUES (?,?,?,'user','enabled',1,1,?,1)`).run(node.targetId,bot,owner.accountId,owner.accountId);
  }
  return f;
}
function confirmed(s, actor, change) {
  const preview = s.preview(actor, { ...change, operationId: id('operation') });
  return { ...change, confirmationId: preview.confirmationId, changeDigest: preview.changeDigest };
}
const config = (item, targets, grants = []) => ({ ...write(item.revision), skillId: item.skillId, action: 'configure', targets, grants, publishMode: 'confirm' });
function publish(s, actor, item, pack) {
  const candidate = s.candidate(actor, { ...write(item.revision), skillId: item.skillId, ...pack });
  const review = confirmed(s, actor, { ...write(candidate.revision), skillId: item.skillId, candidateId: candidate.candidateId, action: 'publish' });
  return s.commit(actor, review);
}

test('personal metadata and durable receipts are isolated by authenticated subject, login and parameters', t => {
  const f = fixture(t), request = { ...write(0), newSkill: skill() };
  const item = f.skills.create(alice, request);
  f.store.close(); f.open();
  const s = f.skills;
  assert.deepEqual(s.create(alice, request), item);
  assert.throws(() => s.create(alice, { ...request, newSkill: skill('other') }), { code: 'operation/conflict' });
  assert.deepEqual(s.status(alice, 'create', request.operationId), item);
  assert.equal(s.status(bob, 'create', request.operationId), null);
  assert.equal(s.list(alice).length, 1);
  for (const actor of [bob, admin]) {
    assert.deepEqual(s.list(actor), []);
    assert.throws(() => s.create(actor, request), denied);
    assert.throws(() => s.candidate(actor, { ...write(1), skillId: item.skillId, ...artifact('review-commit') }), denied);
  }
  assert.throws(() => s.list({ ...alice, loginSessionId: bob.loginSessionId }), denied);
  f.store.db.prepare('UPDATE platform_login_sessions SET revoked_at=1 WHERE login_session_id=?').run(alice.loginSessionId);
  assert.throws(() => s.create(alice, request), denied);
});

test('exact confirmation, immutable evidence, target-specific signatures and report after restart', t => {
  const f = fixture(t), s = f.skills;
  const item = s.create(alice, { ...write(0), newSkill: skill() });
  const pack = artifact('review-commit');
  const release = publish(s, alice, item, pack);
  const change = confirmed(s, alice, config(release, [host]));
  assert.throws(() => s.commit(alice, { ...change, targets: [other] }), denied);
  const result = s.commit(alice, change);
  assert.deepEqual(s.commit(alice, change), result);
  assert.throws(() => s.commit(alice, { ...change, operationId: id('operation') }));
  const db = f.store.db;
  assert.throws(() => db.exec("UPDATE platform_skill_releases SET version='2.0.0'"), /immutable/);
  assert.throws(() => db.exec('DELETE FROM platform_skill_releases'), /immutable/);
  const now = f.store.trustedNow();
  const context = { issuer: f.store.issuer, keyset: f.signing.trust.currentKeyset(), verify: verifyEd25519, time: { now, lastTrustedNow: now, trusted: true } };
  const evidence = JSON.parse(db.prepare('SELECT signature FROM platform_skill_releases').get().signature);
  assert.ok(verifySkillRelease(evidence, context).ok);
  const [delivery] = s.plan(host, 0);
  const { grantEpoch, policyRevision, deliveryId, desiredRevision, releaseId } = delivery.payload;
  assert.equal(releaseId, release.releaseId);
  assert.ok(verifySkillDelivery(delivery, { ...context, target: host, grantEpoch, policyRevision }).ok);
  assert.equal(verifySkillDelivery(delivery, { ...context, target: other, grantEpoch, policyRevision }).ok, false);
  assert.deepEqual(s.plan(other, 0), []);
  assert.deepEqual(s.plan(host, desiredRevision), []);
  const report = { operationId: id('operation'), deliveryId, desiredRevision, releaseId, state: 'applied', observedDigest: pack.treeDigest };
  assert.throws(() => s.report(other, report), denied);
  assert.throws(() => s.report(host, { ...report, observedDigest: pack.bundleDigest }));
  const receipt = s.report(host, report);
  assert.equal(db.prepare('SELECT applied_release_id FROM platform_skill_installs').get().applied_release_id, releaseId);
  f.store.close(); f.open();
  assert.deepEqual(f.skills.report(host, report), receipt);
  f.store.db.exec('UPDATE platform_control_members SET entity=\'{}\'');
  assert.throws(() => f.skills.report(host, report), denied);
  assert.throws(() => f.skills.plan(host, 0), denied);
});

test('shared access, upstream revocation and same-name host conflict do not replace a personal copy', t => {
  const { skills: s, store } = fixture(t);
  const shared = s.create(bob, { ...write(0), newSkill: skill('cw-design', bob, 'shared') });
  const release = publish(s, bob, shared, artifact('cw-design', { requiredConnectors: ['dsh','cteam'] }));
  const grant = { subjectId: alice.accountId, role: 'suggest', allowFork: true };
  const visible = s.commit(bob, confirmed(s, bob, config(release, [], [grant])));
  const fork = { ...write(visible.revision), skillId: shared.skillId, releaseId: release.releaseId };
  const copy = s.fork(alice, fork);
  assert.equal(copy.baseReleaseId, release.releaseId);
  assert.equal(store.db.prepare('SELECT upstream_id FROM platform_skills WHERE skill_id=?').get(copy.skillId).upstream_id, shared.skillId);
  assert.notEqual(copy.skillId, shared.skillId);
  // The copy starts with its own immutable release of the exact upstream artifact.
  const copied = s.list(alice).find(row => row.skillId === copy.skillId).releaseId;
  assert.notEqual(copied, release.releaseId);
  assert.throws(() => s.preview(alice, config(visible, [])), denied);
  const mine = publish(s, alice, copy, { ...artifact('cw-design', { version: '1.1.0' }), baseReleaseId: copied });
  s.commit(alice, confirmed(s, alice, config(mine, [host])));
  const elevated = s.commit(bob, confirmed(s, bob, config(visible, [], [{ ...grant, role: 'maintain' }])));
  assert.throws(() => s.commit(alice, confirmed(s, alice, config(elevated, [host], [{ ...grant, role: 'maintain' }]))), conflict);
  s.commit(bob, confirmed(s, bob, config(elevated, [])));
  assert.throws(() => s.fork(alice, fork), denied);
  assert.deepEqual(s.list(alice).map(row => row.skillId), [copy.skillId]);
  assert.equal(s.plan(host, 0)[0].payload.skillId, copy.skillId);
});

test('node deliveries are scoped by owner, Bot and space, then fenced by grant epoch', t => {
  const { skills: s, store } = fixture(t);
  const item = s.create(alice, { ...write(0), newSkill: skill('grilling') });
  const release = publish(s, alice, item, artifact('grilling', { executors: ['bot'], requiredConnectors: [] }));
  for (const bad of [{ ...node, botId: 'second' }, { ...node, accountId: bob.accountId, botId: 'second' }]) {
    assert.throws(() => s.commit(alice, confirmed(s, alice, config(release, [bad]))), denied);
  }
  s.commit(alice, confirmed(s, alice, config(release, [node])));
  assert.equal(s.plan(node, 0).length, 1);
  assert.deepEqual(s.plan({ ...node, spaceId: id('space') }, 0), []);
  assert.deepEqual(s.plan({ ...node, accountId: bob.accountId, botId: 'second' }, 0), []);
  store.db.exec('UPDATE platform_bot_grants SET grant_epoch=2');
  assert.deepEqual(s.plan(node, 0), []);
});

test('builtin publication requires admin and concurrent candidates preserve stale baselines', t => {
  const { skills: s } = fixture(t);
  const create = { ...write(0), newSkill: skill('cw-dev-env', admin, 'builtin') };
  assert.throws(() => s.create(alice, create), denied);
  const item = s.create(admin, create);
  const release = publish(s, admin, item, artifact('cw-dev-env'));
  const stale = s.candidate(admin, { ...write(release.revision), skillId: item.skillId, ...artifact('cw-dev-env') });
  assert.equal(stale.state, 'conflict');
  // A stale baseline is never published silently. Its preview shows base, current and local side by side.
  const change = { ...write(stale.revision), skillId: item.skillId, candidateId: stale.candidateId, action: 'publish' };
  const preview = s.preview(admin, change);
  assert.deepEqual({ theirs: preview.diff.threeWay.theirsId, ours: preview.diff.threeWay.oursId, base: preview.diff.threeWay.baseId },
    { theirs: release.releaseId, ours: stale.candidateId, base: undefined });
  // Same version as the current release: confirmation cannot overwrite it.
  assert.throws(() => s.commit(admin, { ...change, confirmationId: preview.confirmationId, changeDigest: preview.changeDigest }), conflict);
  const merged = s.candidate(admin, { ...write(release.revision), skillId: item.skillId, ...artifact('cw-dev-env', { version: '1.1.0' }) });
  assert.equal(merged.state, 'conflict');
  const confirmedMerge = confirmed(s, admin, { ...write(merged.revision), skillId: item.skillId, candidateId: merged.candidateId, action: 'publish' });
  assert.equal(s.commit(admin, confirmedMerge).state, 'published');
});

test('App proofs cannot cross devices, revive an old confirmation or confer builtin maintenance', t => {
  const { skills: s, store } = fixture(t);
  const app = { ...account(), accountId: admin.accountId, deviceId: id('device'), registrationId: id('registration'), deviceKeyFingerprint: sha256('phone') };
  const { accountId, loginSessionId, deviceId, registrationId, deviceKeyFingerprint } = app;
  store.db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'app',?,?,?,1,1,1,?,?,NULL)`)
    .run(loginSessionId,accountId,deviceKeyFingerprint,loginSessionId,loginSessionId,Date.now()+600000,Date.now()+700000);
  store.db.prepare(`INSERT INTO platform_control_phones(registration_id,account_id,device_id,status,entity) VALUES (?,?,?,'enabled',?)`)
    .run(registrationId,accountId,deviceId,JSON.stringify({ status: 'enabled', approval: 'approved', registrationEpoch: 1, deviceKeyFingerprint }));
  assert.throws(() => s.create(app, { ...write(0), newSkill: skill('demo', admin, 'builtin') }), denied);
  const item = s.create(app, { ...write(0), newSkill: skill('demo', admin) });
  const change = confirmed(s, app, config(item, []));
  assert.throws(() => s.list({ ...app, deviceId: id('device') }), denied);
  assert.throws(() => s.commit(admin, change), denied);
  store.db.exec("UPDATE platform_control_phones SET entity=json_set(entity,'$.registrationEpoch',2)");
  assert.throws(() => s.commit(app, change), denied);
  store.db.exec("UPDATE platform_control_phones SET status='disabled'");
  assert.throws(() => s.list(app), denied);
});

for (const [slug, dependency] of [['grill-me','grilling'], ['cw-bugfix','cw-dev-env']]) {
  test(`${slug} requires the exact authorized ${dependency} on each target`, t => {
    const { skills: s } = fixture(t);
    const create = name => s.create(alice, { ...write(0), newSkill: skill(name) });
    const dep = publish(s,alice,create(dependency),artifact(dependency));
    const release = publish(s,alice,create(slug),artifact(slug,{ requiresSkills: [dep.skillId], modelInvocable: slug !== 'grill-me',
      requiredConnectors: slug === 'cw-bugfix' ? ['dsh','cteam'] : ['dsh'] }));
    assert.throws(() => s.commit(alice,confirmed(s,alice,config(release,[host]))),denied);
    const installed = s.commit(alice,confirmed(s,alice,config(dep,[host,other])));
    s.commit(alice,confirmed(s,alice,config(release,[host])));
    const changes = s.plan(host,0).map(row => row.payload);
    assert.deepEqual(changes.map(change => change.skillId), [dep.skillId,release.skillId]);
    assert.deepEqual(changes.map(change => change.desiredRevision), [1,2]);
    assert.equal(s.plan(other,0).length,1);
    assert.equal(s.plan(host,1).length,1);
    s.commit(alice,confirmed(s,alice,config(installed,[])));
    assert.deepEqual(s.plan(host,0),[]);
  });
}

test('mock package verifies bytes before report, stale and unknown results never cause automatic redispatch', t => {
  const { skills: s, store, signing } = fixture(t);
  const item = s.create(alice, { ...write(0), newSkill: skill() });
  const pack = artifact('review-commit');
  const bundle = Buffer.from(platformCanonicalJson(pack.manifest));
  const release = publish(s,alice,item,pack);
  const config1 = s.commit(alice,confirmed(s,alice,config(release,[host])));
  const [signed] = s.plan(host,0);
  const now = store.trustedNow();
  function verifyMock(bytes) {
    const result = verifySkillDelivery(signed,{ issuer: store.issuer, keyset: signing.trust.currentKeyset(), verify: verifyEd25519,
      time: { now, lastTrustedNow: now, trusted: true }, target: host, grantEpoch: 1, policyRevision: 1 });
    assert.ok(result.ok);
    const d = result.value;
    assert.equal(bytes.length,d.bytes);
    assert.equal(sha256(bytes),d.bundleDigest);
    const manifest = JSON.parse(bytes.toString());
    assert.equal(sha256(platformCanonicalJson(manifest)),d.manifestDigest);
    const files = manifest.files.map(({ path }) => ({ path, bytes: Buffer.byteLength(path), digest: sha256(Buffer.from(path)) }));
    const observedDigest = sha256(platformCanonicalJson(files));
    assert.equal(observedDigest,d.treeDigest);
    return { deliveryId: d.deliveryId, desiredRevision: d.desiredRevision, releaseId: d.releaseId, observedDigest, state: 'applied', operationId: id('operation') };
  }
  assert.throws(() => verifyMock(Buffer.alloc(bundle.length)));
  const report = verifyMock(bundle);
  const unknown = { deliveryId: report.deliveryId, desiredRevision: report.desiredRevision, releaseId: report.releaseId, state: 'unknown', operationId: id('operation') };
  s.report(host,unknown);
  assert.deepEqual(s.plan(host,0),[]);
  s.report(host,report);
  assert.throws(() => s.report(host,{ ...report, observedDigest: sha256('wrong') }),{ code: 'operation/conflict' });
  const next = publish(s,alice,config1,{ ...artifact('review-commit',{ version: '1.1.0' }), baseReleaseId: release.releaseId });
  assert.equal(s.plan(host,0)[0].payload.releaseId,next.releaseId);
  assert.throws(() => s.report(host,{ ...report, operationId: id('operation') }),denied);
});

test('role downgrade blocks maintenance receipts and fork permission is independent of role', t => {
  const { skills: s, store } = fixture(t);
  const item = s.create(bob, { ...write(0), newSkill: skill('cw-design', bob, 'shared') });
  const release = publish(s,bob,item,artifact('cw-design'));
  assert.throws(() => store.db.exec("UPDATE platform_skill_candidates SET manifest='{}'"), /immutable/);
  const grant = { subjectId: alice.accountId, role: 'maintain', allowFork: false };
  const shared = s.commit(bob,confirmed(s,bob,config(release,[],[grant])));
  assert.throws(() => s.fork(alice,{ ...write(shared.revision), skillId: shared.skillId, releaseId: release.releaseId }),denied);
  const change = config(shared,[host],[grant]);
  assert.deepEqual(s.preview(alice,change).diff.scopeChanges,['targets']);
  s.commit(bob,confirmed(s,bob,config(shared,[],[{ ...grant, role: 'use' }])));
  assert.throws(() => s.preview(alice,change),denied);
  assert.throws(() => s.status(alice,'preview',change.operationId),denied);
});

async function realPack(t, slug = 'review-commit', extra = {}, content = {}) {
  const { packSkillBundle, verifySkillBundle } = await import('../src/skill-bundle.ts');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'skill-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { files, ...metadata } = artifact(slug, extra).manifest;
  writeFileSync(join(root, 'SKILL.md'), 'Synthetic fixture\n');
  writeFileSync(join(root, 'manifest.yaml'), JSON.stringify(metadata));
  for (const [path,text] of Object.entries(content)) {
    mkdirSync(join(root,path,'..'),{ recursive: true });
    writeFileSync(join(root,path),text);
  }
  const bytes = await packSkillBundle(root);
  const { manifest, manifestDigest, bundleDigest } = verifySkillBundle(bytes);
  return { bytes, begin: { ...write(0), totalBytes: bytes.length, bundleDigest, newSkill: skill(slug) },
    candidate: { ...write(1), manifest, manifestDigest } };
}
const chunk = (uploadId, bytes, offset = 0) => ({ operationId: id('operation'), uploadId, offset,
  chunk: bytes.toString('base64url'), chunkDigest: sha256(bytes) });
async function uploads(f) {
  const { PlatformSkillUploads } = await import('../src/platform-skill-uploads.ts');
  const service = new PlatformSkillUploads(f.store, f.signing);
  return (method, data, actor = alice, check = () => {}) => service.execute(actor, method, data, check);
}

test('upload reservations survive restart, recheck identity and produce exactly one immutable pending candidate', async t => {
  const f = fixture(t);
  let run = await uploads(f);
  const { begin, bytes, candidate } = await realPack(t);
  const started = await run('begin', begin);
  const { uploadId } = started;
  assert.deepEqual(await run('begin', begin), started);
  await assert.rejects(run('begin', { ...begin, totalBytes: 2 }), { code: 'operation/conflict' });
  const first = chunk(uploadId, bytes.subarray(0, 10));
  await assert.rejects(run('upload', first, bob), denied);
  await assert.rejects(run('upload', { ...first, chunkDigest: sha256('bad') }));
  await assert.rejects(run('upload', { ...first, offset: 1 }));
  let calls = 0;
  await assert.rejects(run('upload', first, alice, () => { if (++calls === 2) throw Error('interrupt'); }), /interrupt/);
  const status = { method: 'upload', operationId: first.operationId };
  assert.equal((await run('status', status)).state, 'pending');
  f.store.close(); f.open(); run = await uploads(f);
  const result = await run('upload', first);
  assert.equal(result.nextOffset, 10);
  assert.deepEqual(await run('upload', { ...first, operationId: id('operation') }), result);
  await assert.rejects(run('upload', chunk(uploadId, bytes.subarray(0, 9))));
  const { isSkillStatus } = await import('@dsh-mobile/protocol');
  assert.ok(isSkillStatus(await run('status', status), status));
  await assert.rejects(run('candidate', { ...candidate, uploadId }));
  await run('upload', chunk(uploadId, bytes.subarray(10), 10));
  await assert.rejects(run('candidate', { ...candidate, operationId: id('operation'), uploadId, manifestDigest: sha256('wrong') }));
  const saved = await run('candidate', { ...candidate, uploadId });
  assert.equal(saved.state, 'pending');
  assert.deepEqual(await run('candidate', { ...candidate, uploadId }), saved);
  await assert.rejects(run('candidate', { ...candidate, uploadId, operationId: id('operation') }));
  assert.equal(f.skills.list(alice)[0].releaseId, null);
  assert.throws(() => f.store.db.exec("UPDATE platform_skill_candidates SET bytes=1"), /immutable/);
});

test('independent authorities, concurrent hosts, missing reserved file and cleanup remain isolated', async t => {
  const f = fixture(t), second = fixture(t);
  const run = await uploads(f), isolated = await uploads(second);
  const { begin, bytes, candidate } = await realPack(t);
  const actor = { hostId: host.targetId, keyFingerprint: sha256('host') }, peer = { hostId: other.targetId, keyFingerprint: sha256('peer') };
  const start = target => ({ ...begin, newSkill: { ...begin.newSkill, targets: [target] } });
  await assert.rejects(run('begin', start(other), actor), denied);
  const [a, b] = await Promise.all([run('begin', start(host), actor), run('begin', start(other), peer)]);
  const first = chunk(a.uploadId, bytes);
  await assert.rejects(isolated('upload', first, actor), denied);
  await assert.rejects(run('upload', first, peer), denied);
  let count = 0;
  await assert.rejects(run('upload', first, actor, () => { if (++count === 2) throw Error('interrupted'); }));
  const root = `${f.store.db.location()}.skills`;
  const { existsSync, unlinkSync, readFileSync } = await import('node:fs');
  const staged = join(root, 'staging', a.uploadId, '0');
  unlinkSync(staged);
  f.store.close(); f.open();
  const resumed = await uploads(f);
  await Promise.all([resumed('upload', first, actor), resumed('upload', chunk(b.uploadId, bytes), peer)]);
  assert.deepEqual(readFileSync(staged), bytes);
  f.store.db.prepare('UPDATE platform_skill_uploads SET expires_at=1 WHERE upload_id=?').run(a.uploadId);
  await assert.rejects(resumed('upload', first, actor), denied);
  await assert.rejects(resumed('candidate', { ...candidate, uploadId: a.uploadId }, actor), denied);
  const saved = await resumed('candidate', { ...candidate, uploadId: b.uploadId }, peer);
  assert.equal(saved.state, 'pending');
  assert.equal(existsSync(staged), false);
  assert.deepEqual(readFileSync(join(root, 'sha256', begin.bundleDigest)), bytes);
  assert.equal(second.skills.list(alice).length, 0);
});

test('invalid package has a durable failed status and cannot overwrite a good artifact', async t => {
  const f = fixture(t), run = await uploads(f);
  const { begin, bytes, candidate } = await realPack(t);
  const { uploadId } = await run('begin', begin);
  const bad = Buffer.from(bytes); bad[0] ^= 1;
  await run('upload', chunk(uploadId, bad));
  await assert.rejects(run('candidate', { ...candidate, uploadId }), { code: 'request/invalid' });
  const query = { method: 'candidate', operationId: candidate.operationId };
  assert.deepEqual(await run('status', query), { state: 'failed', error: 'request/invalid' });
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM platform_skill_candidates').get().n, 0);
  await assert.rejects(run('begin', { ...begin, operationId: id('operation'), totalBytes: 9 * 1024 ** 2 }), { code: 'request/too-large' });
  await assert.rejects(run('begin', { ...begin, operationId: id('operation'), newSkill: { ...skill('unsafe'), description: '/custom/fixture' } }));
  assert.equal(f.skills.list(alice).length, 1);
});

test('revoked suggest grant blocks transfer and receipts, stale publication keeps the uploaded conflict', async t => {
  const f = fixture(t), run = await uploads(f), s = f.skills;
  const item = s.create(alice, { ...write(0), newSkill: skill('review-commit', alice, 'shared') });
  const grant = { subjectId: bob.accountId, role: 'suggest', allowFork: false };
  const configure = (revision, grants) => s.commit(alice, confirmed(s, alice, config({ ...item, revision }, [], grants)));
  const start = async (actor, pack) => run('begin', { ...write(s.list(actor)[0].revision), skillId: item.skillId,
    bundleDigest: pack.begin.bundleDigest, totalBytes: pack.bytes.length }, actor);
  configure(1, [grant]);
  const pack = await realPack(t);
  const a = await start(bob, pack);
  const first = chunk(a.uploadId, pack.bytes.subarray(0, 10));
  await run('upload', first, bob);
  configure(2, []);
  await assert.rejects(run('upload', chunk(a.uploadId, pack.bytes.subarray(10), 10), bob), denied);
  await assert.rejects(run('status', { operationId: first.operationId, method: 'upload' }, bob), denied);
  configure(3, [grant]);
  await assert.rejects(run('upload', chunk(a.uploadId, pack.bytes.subarray(10), 10), bob), denied);
  const v1 = publish(s, alice, { ...item, revision: 4 }, artifact('review-commit'));
  const b = await start(alice, pack);
  await run('upload', chunk(b.uploadId, pack.bytes));
  const v2 = publish(s, alice, { ...item, revision: v1.revision }, { ...artifact('review-commit', { version: '2' }), baseReleaseId: v1.releaseId });
  const result = await run('candidate', { ...pack.candidate, expectedRevision: b.revision, uploadId: b.uploadId, baseReleaseId: v1.releaseId });
  assert.equal(result.state, 'conflict');
  assert.equal(s.list(alice)[0].releaseId, v2.releaseId);
});

test('uploaded aliases require exact published dependencies and reject cycles', async t => {
  const f = fixture(t), run = await uploads(f);
  const dependency = f.skills.create(alice, { ...write(0), newSkill: skill('grilling') });
  const pack = await realPack(t, 'grill-me', { modelInvocable: false, requiresSkills: [dependency.skillId] });
  const { uploadId } = await run('begin', pack.begin);
  await run('upload', chunk(uploadId, pack.bytes));
  await assert.rejects(run('candidate', { ...pack.candidate, uploadId }), denied);
  publish(f.skills, alice, dependency, artifact('grilling'));
  const alias = await run('candidate', { ...pack.candidate, operationId: id('operation'), uploadId });
  assert.equal(alias.state, 'pending');
  const cycle = await realPack(t, 'grill-me', { requiresSkills: [alias.skillId] });
  const b = await run('begin', { ...write(1), skillId: alias.skillId, totalBytes: cycle.bytes.length, bundleDigest: cycle.begin.bundleDigest });
  await run('upload', chunk(b.uploadId, cycle.bytes));
  await assert.rejects(run('candidate', { ...cycle.candidate, uploadId: b.uploadId }), { code: 'request/invalid' });
});

test('configuration revisions fence a reserved chunk before its offset is committed', async t => {
  const f = fixture(t), run = await uploads(f);
  const { begin, bytes } = await realPack(t);
  const { uploadId } = await run('begin', begin);
  const item = f.skills.list(alice)[0];
  const change = confirmed(f.skills, alice, config(item, []));
  const pending = run('upload', chunk(uploadId, bytes));
  f.skills.commit(alice, change);
  await assert.rejects(pending, conflict);
  assert.equal(f.store.db.prepare('SELECT next_offset FROM platform_skill_uploads').get().next_offset, 0);
});

test('parallel candidate retries acknowledge the same operation once', async t => {
  const f = fixture(t), run = await uploads(f);
  const { begin, bytes, candidate } = await realPack(t);
  const { uploadId } = await run('begin', begin);
  await run('upload', chunk(uploadId, bytes));
  const results = await Promise.all(Array.from({ length: 5 }, () => run('candidate', { ...candidate, uploadId })));
  assert.equal(new Set(results.map(r => r.candidateId)).size, 1);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM platform_skill_candidates').get().n, 1);
});

test('new skill declaration must match the verified package and a host cannot switch keys', async t => {
  const f = fixture(t), run = await uploads(f);
  const { begin, bytes, candidate } = await realPack(t);
  const actor = { hostId: host.targetId, keyFingerprint: sha256('key') };
  const { uploadId } = await run('begin', { ...begin, newSkill: { ...begin.newSkill, name: 'other', targets: [host] } }, actor);
  await assert.rejects(run('upload', chunk(uploadId, bytes), { ...actor, keyFingerprint: sha256('changed') }), denied);
  await run('upload', chunk(uploadId, bytes), actor);
  await assert.rejects(run('candidate', { ...candidate, uploadId }, actor), { code: 'request/invalid' });
});

async function submit(run, pack, previous, actor = alice) {
  const { bytes, begin, candidate } = pack;
  const start = previous ? { ...write(previous.revision), skillId: previous.skillId, totalBytes: bytes.length, bundleDigest: begin.bundleDigest } : begin;
  const { uploadId, revision } = await run('begin', start, actor);
  await run('upload', chunk(uploadId, bytes), actor);
  return run('candidate', { ...candidate, uploadId, expectedRevision: revision, ...(previous?.releaseId ? { baseReleaseId: previous.releaseId } : {}) }, actor);
}
async function approve(run, item, action = 'publish', configuration, actor = alice) {
  const change = configuration ?? { candidateId: item.candidateId };
  const preview = { ...write(item.revision), action, change };
  const { confirmationId, changeDigest } = await run('preview', preview, actor);
  return { ...write(item.revision), ...change, ...(configuration ? {} : { action }), confirmationId, changeDigest };
}
test('resource review binds uploaded bytes, confirmation, revision and wire receipt after reopen', async t => {
  const f = fixture(t), run = await uploads(f), pack = await realPack(t);
  pack.begin.newSkill.targets = [host,other];
  const item = await submit(run,pack);
  assert.deepEqual((await run('list',{},bob)).items,[]);
  const [row] = (await run('list',{})).items;
  assert.equal(row.candidates[0].candidateId,item.candidateId);
  const request = await approve(run,item);
  await assert.rejects(run('review',request,bob),denied);
  await assert.rejects(run('review',{ ...request, changeDigest: sha256('bad') }),denied);
  const results = await Promise.all([run('review',request),run('review',request)]);
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[0].state,'published');
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM platform_skill_installs').get().n,2);
  await assert.rejects(run('review',{ ...request, action: 'reject' }),{ code: 'operation/conflict' });
  await assert.rejects(run('review',{ ...request, operationId: id('operation') }));
  f.store.close(); f.open();
  const resumed = await uploads(f), query = { method: 'review', operationId: request.operationId };
  const status = await resumed('status',query);
  assert.equal((await import('@dsh-mobile/protocol')).isSkillStatus(status,query),true);
  assert.equal(status.receipt.parameterDigest,sha256(platformCanonicalJson(request)));
  assert.deepEqual(status.receipt.result,results[0]);
});

async function published(run, pack) {
  const item = await submit(run,pack);
  const release = await run('review',await approve(run,item));
  return { ...release, skillId: item.skillId };
}
async function configure(run, item, publishMode, grants = [], targets = []) {
  const request = await approve(run,item,'configure',{ skillId: item.skillId, grants, targets, publishMode });
  const result = await run('configure',request);
  assert.deepEqual(await run('configure',request),result);
  return { ...item,...result };
}
test('explicit auto policy publishes only low-risk maintainer updates and stops on scope changes or revocation', async t => {
  const f = fixture(t), run = await uploads(f);
  const base = await published(run,await realPack(t));
  const auto = await configure(run,base,'auto');
  const next = await submit(run,await realPack(t,'review-commit',{ version:'2' },{ 'SKILL.md':'new text' }),auto);
  assert.equal(next.state,'published');
  for (const [meta,content] of [[{}, { 'scripts/check.sh':'echo fixture' }], [{ platforms:['darwin','linux'] }],
    [{ resources:['project.root'] }], [{ requiredConnectors:['dsh','cteam'] }], [{ executors:['bot','dsh'] }]]) {
    const pending = await submit(run,await realPack(t,'review-commit',{ version:'3',...meta },content),next);
    assert.equal(pending.state,'pending');
  }
  const revoked = await configure(run,next,'confirm');
  assert.equal((await submit(run,await realPack(t,'review-commit',{ version:'4' }),revoked)).state,'pending');
});
test('publication refuses absent, corrupted or linked artifacts, expired confirmation and changed target epochs', async t => {
  const f = fixture(t), run = await uploads(f), pack = await realPack(t);
  pack.begin.newSkill.targets = [host];
  const item = await submit(run,pack), request = await approve(run,item);
  const path = join(`${f.store.db.location()}.skills`,'sha256',pack.begin.bundleDigest);
  const { renameSync, writeFileSync, unlinkSync, symlinkSync, linkSync } = await import('node:fs');
  renameSync(path,path+'.orig');
  await assert.rejects(run('review',request));
  writeFileSync(path,Buffer.alloc(pack.bytes.length));
  await assert.rejects(run('review',request));
  unlinkSync(path);
  for (const link of [linkSync,...(process.platform === 'win32' ? [] : [symlinkSync])]) {
    link(path+'.orig',path);
    await assert.rejects(run('review',request));
    unlinkSync(path);
  }
  renameSync(path+'.orig',path);
  f.store.db.exec(`UPDATE platform_skill_confirmations SET expires_at=1`);
  await assert.rejects(run('review',request),denied);
  const fresh = await approve(run,item);
  f.store.db.exec(`UPDATE platform_control_members SET entity=json_set(entity,'$.membershipEpoch',2)`);
  await assert.rejects(run('review',fresh),denied);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM platform_skill_releases').get().n,0);
});
test('list cursor binds subject and filter, diff enforces candidate access and compares verified manifests', async t => {
  const f = fixture(t), run = await uploads(f);
  const first = await published(run,await realPack(t,'cw-design',{}, { 'templates/a.md':'a', 'references/b.md':'b' }));
  await published(run,await realPack(t));
  const page = await run('list',{ ownerKind:'personal',limit:1 });
  assert.equal(page.items[0].skillId,first.skillId);
  assert.equal((await run('list',{ ownerKind:'personal',cursor:page.nextCursor })).items[0].slug,'review-commit');
  await assert.rejects(run('list',{ cursor:page.nextCursor }));
  await assert.rejects(run('list',{ ownerKind:'personal',cursor:page.nextCursor },bob));
  const current = await configure(run,first,'confirm',[{ subjectId:bob.accountId,role:'use',allowFork:false }]);
  const item = await submit(run,await realPack(t,'cw-design',{ version:'2',modelInvocable:false,resources:['project.root'] },
    { 'templates/a.md':'changed','scripts/tool.py':'fixture' }),current);
  const request = { skillId:first.skillId,fromId:first.releaseId,toId:item.candidateId };
  await assert.rejects(run('diff',request,bob),denied);
  assert.equal((await run('list',{},bob)).items[0].candidates,undefined);
  const diff = await run('diff',request);
  assert.deepEqual(new Set(diff.files.map(row=>row.change)),new Set(['modified','added','removed']));
  assert.deepEqual(diff.after.resources,['project.root']);
  for (const change of ['modelInvocable','resources','metadata','scripts']) assert.ok(diff.scopeChanges.includes(change));
  assert.equal((await run('review',await approve(run,item,'reject'))).state,'rejected');
});

for (const phase of ['before-commit','after-commit']) test(`review ${phase} fault reconciles using original operation and immutable release`, async t => {
  const f = fixture(t), run = await uploads(f), item = await submit(run,await realPack(t));
  const request = await approve(run,item);
  f.fault = point => {
    if (point === phase && f.store.db.prepare('SELECT 1 FROM platform_skill_releases').get()) throw Error('fixture crash');
  };
  await assert.rejects(run('review',request),/fixture crash/);
  f.fault = undefined;
  f.store.close(); f.open();
  const resumed = await uploads(f);
  const status = await resumed('status',{ method:'review',operationId:request.operationId });
  assert.equal(status.state,phase === 'before-commit' ? 'unknown' : 'succeeded');
  const result = await resumed('review',request);
  if (status.receipt) assert.deepEqual(status.receipt.result,result);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM platform_skill_releases').get().n,1);
});

test('competing reviews and reused versions cannot consume a second release or lose a candidate', async t => {
  const f = fixture(t), run = await uploads(f);
  const base = await published(run,await realPack(t));
  const same = await submit(run,await realPack(t),base);
  await assert.rejects(run('review',await approve(run,same)),conflict);
  const a = await submit(run,await realPack(t,'review-commit',{ version:'2' }),base);
  const b = await submit(run,await realPack(t,'review-commit',{ version:'3' }),base);
  const asks = await Promise.all([approve(run,a),approve(run,b)]);
  const results = await Promise.allSettled(asks.map(input => run('review',input)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code,conflict.code);
  assert.equal(f.store.db.prepare(`SELECT count(*) AS n FROM platform_skill_candidates WHERE state='conflict'`).get().n,2);
});

test('shared suggest cannot auto-publish, preview receipt is fenced by live maintenance and grant epochs', async t => {
  const f = fixture(t), run = await uploads(f), pack = await realPack(t);
  pack.begin.newSkill.ownerKind = 'shared';
  const first = await published(run,pack);
  const grant = role => ({ subjectId:bob.accountId, role, allowFork:false });
  const shared = await configure(run,first,'auto',[grant('suggest')]);
  const item = await submit(run,await realPack(t,'review-commit',{ version:'2' }),shared,bob);
  assert.equal(item.state,'pending');
  await assert.rejects(approve(run,item,'publish',undefined,bob),denied);
  const updated = await configure(run,shared,'confirm',[grant('maintain')]);
  const preview = { ...write(updated.revision),action:'publish',change:{ candidateId:item.candidateId } };
  const confirmed = await run('preview',preview,bob);
  const status = { method:'preview',operationId:preview.operationId };
  assert.ok((await import('@dsh-mobile/protocol')).isSkillStatus(await run('status',status,bob),status));
  const review = { ...write(updated.revision),...preview.change,action:'publish',changeDigest:confirmed.changeDigest,confirmationId:confirmed.confirmationId };
  await assert.rejects(run('review',review),denied);
  const config = await approve(run,updated,'configure',{ skillId:first.skillId,grants:[grant('use')],targets:[],publishMode:'confirm' });
  f.store.db.prepare('UPDATE platform_users SET account_epoch=account_epoch+1 WHERE account_id=?').run(bob.accountId);
  await assert.rejects(run('configure',config),denied);
  f.store.db.prepare('UPDATE platform_users SET account_epoch=account_epoch-1 WHERE account_id=?').run(bob.accountId);
  await configure(run,updated,'confirm',[grant('use')]);
  await assert.rejects(run('status',status,bob),denied);
});

for (const [slug,dependency] of [['grill-me','grilling'],['cw-bugfix','cw-dev-env']]) {
  test(`${slug} approval binds real dependency bytes and target selection`, async t => {
    const f = fixture(t), run = await uploads(f);
    const source = await realPack(t,dependency);
    source.begin.newSkill.targets = [host];
    const base = await published(run,source);
    const pack = await realPack(t,slug,{ requiresSkills:[base.skillId], ...(slug === 'grill-me' ? { modelInvocable:false }
      : { requiredConnectors:['dsh','cteam'],resources:['project.root'] }) });
    pack.begin.newSkill.targets = [host];
    const item = await submit(run,pack);
    const old = await approve(run,item);
    const removed = await configure(run,base,'confirm');
    await assert.rejects(run('review',old),denied);
    await configure(run,removed,'confirm',[],[host]);
    const updated = await run('review',await approve(run,item));
    assert.equal(updated.state,'published');
    assert.equal(f.skills.plan(host,0).length,2);
    const path = join(`${f.store.db.location()}.skills`,'sha256',source.begin.bundleDigest);
    (await import('node:fs')).writeFileSync(path,Buffer.alloc(source.bytes.length));
    await assert.rejects(approve(run,updated,'configure',{ skillId:item.skillId,grants:[],targets:[host],publishMode:'auto' }),{ code:'authority/unavailable' });
  });
}
