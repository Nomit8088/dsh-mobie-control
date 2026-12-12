import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isSkillStatus, skillCanonicalDigest } from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformSkillDelivery } from '../src/platform-skill-delivery.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { packSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';

const operationId = () => `operation_${randomBytes(16).toString('hex')}`;
const denied = { code: 'permission/denied' };
const expired = { code: 'auth/expired' };
const download = ({ deliveryId, releaseId }) => ({ deliveryId, releaseId, offset: 0, length: 32 });
const report = ({ deliveryId, releaseId, desiredRevision, treeDigest }) => ({ operationId: operationId(), deliveryId, releaseId,
  desiredRevision, state: 'applied', observedDigest: treeDigest });

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'skill-delivery-'));
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const accountId = platformId('acc_'), loginSessionId = platformId('login_'), owner = { accountId, loginSessionId };
  const dbPath = join(dir,'data/platform.sqlite');
  const f = { now: Date.now(), open(initialize = false) {
    f.store = new PlatformStore({ dbPath, witnessPath: join(dir,'witness.sqlite'), origin: 'https://fixture.example.com', initialize,
      clock: { wall: () => f.now, monotonic: () => 0 } });
    const signing = new PlatformSigning(f.store,pem);
    signing.initialize();
    f.service = new PlatformSkillDelivery(f.store,signing);
  } };
  f.open(true);
  t.after(() => { f.store.close(); rmSync(dir,{ recursive: true, force: true }); });
  const db = f.store.db, expiresAt = f.now + 600000;
  db.prepare(`INSERT INTO platform_users VALUES (?,?,?,'user','active',1,1,'fixture',1,1)`).run(accountId,accountId,'user');
  db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'web',NULL,?,NULL,1,1,1,?,?,NULL)`).run(loginSessionId,accountId,loginSessionId,expiresAt,expiresAt);
  const targets = [1,2].map(() => ({ targetKind: 'host', targetId: `h_${randomBytes(16).toString('hex')}`, accountId }));
  for (const { targetId: hostId } of targets) {
    const member = { accountId, status: 'enabled', membershipEpoch: 1 };
    const policy = { schemaVersion: 1, hostId, policyRevision: 1, mode: 'exclusive', hostEpoch: 1, hostStatus: 'enabled',
      hostApproval: 'approved', exclusiveOwnerAccountId: accountId, issuedAt: f.now, expiresAt, members: [member], phoneGrants: [],
      subjectEpochs: [], revokedLoginSessions: [], fixedOwnerDomainId: sha256(hostId) };
    db.prepare('INSERT INTO platform_control_hosts(host_id,entity) VALUES (?,?)').run(hostId,JSON.stringify({ approval: 'approved', status: 'enabled',
      hostKeyFingerprint: sha256(hostId), mode: 'exclusive', exclusiveOwnerAccountId: accountId, pendingModeOperationId: null, hostEpoch: 1,
      desiredRevision: 1, appliedRevision: 1, policyExpiresAt: expiresAt }));
    db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(sha256(hostId),hostId,accountId,hostId,accountId);
    db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId,accountId,JSON.stringify(member));
    db.prepare('INSERT INTO platform_control_policies VALUES (?,1,?)').run(hostId,JSON.stringify(policy));
  }
  function confirm({ skillId, revision }, change) {
    const request = { ...change, skillId, expectedRevision: revision, operationId: operationId() };
    const { confirmationId, changeDigest } = f.service.preview(owner,request);
    return f.service.commit(owner,{ ...request, confirmationId, changeDigest, operationId: operationId() });
  }
  f.configure = (item, selected) => confirm(item,{ action: 'configure', targets: selected, grants: [], publishMode: 'confirm' });
  f.publish = async (slug, requiresSkills = []) => {
    const metadata = { slug, name: slug, description: 'Synthetic fixture' };
    const source = join(dir,slug);
    mkdirSync(source);
    writeFileSync(join(source,'SKILL.md'),'Synthetic content');
    writeFileSync(join(source,'manifest.yaml'),JSON.stringify({ ...metadata, version: '1', schema: 1, executors: ['dsh'],
      requiredConnectors: [], requiresSkills, resources: [], modelInvocable: true, platforms: ['darwin'] }));
    const data = await packSkillBundle(source);
    const { manifest, bundleDigest, treeDigest } = verifySkillBundle(data);
    const path = join(`${dbPath}.skills`,'sha256',bundleDigest);
    mkdirSync(join(`${dbPath}.skills`,'sha256'),{ recursive: true });
    writeFileSync(path,data);
    const item = f.service.create(owner,{ operationId: operationId(), expectedRevision: 0,
      newSkill: { ...metadata, ownerKind: 'personal', ownerId: accountId, targets: [] } });
    const { candidateId } = f.service.candidate(owner,{ operationId: operationId(), expectedRevision: item.revision,
      skillId: item.skillId, manifest, bundleDigest, treeDigest, bytes: data.length });
    return { ...f.configure(confirm(item,{ action: 'publish', candidateId }),targets), path, data };
  };
  f.pull = (method, data, index = 0, auth = () => {}) => {
    const hostId = targets[index].targetId;
    return f.service.pull({ hostId, keyFingerprint: sha256(hostId) },method,data,auth);
  };
  f.plan = (sinceRevision = 0, limit = 20, index = 0) => f.pull('plan',{ targetId: targets[index].targetId, sinceRevision, limit },index);
  f.targets = targets;
  return f;
}

test('endpoint streams page independently, reset stale cursors and rediscover restored dependencies', async t => {
  const f = fixture(t);
  const dep = await f.publish('base');
  const alias = await f.publish('alias',[dep.skillId]);
  const page = await f.plan(0,1);
  assert.equal(page.nextRevision,1);
  assert.equal(page.hasMore,true);
  assert.equal(page.releases[0].payload.releaseId,page.signedChanges[0].payload.releaseId);
  const next = await f.plan(1,1);
  assert.equal(next.nextRevision,2);
  assert.equal(next.hasMore,false);
  const change = next.signedChanges[0].payload;
  assert.equal(change.skillId,alias.skillId);
  assert.equal((await f.plan(2)).signedChanges.length,0);
  assert.equal((await f.plan(999)).resetRequired,true);
  const peer = await f.plan(0,20,1);
  assert.equal(peer.nextRevision,2);
  assert.notEqual(peer.signedChanges[1].payload.deliveryId,change.deliveryId);
  await assert.rejects(f.pull('download',download(change),1),denied);
  await assert.rejects(f.pull('report',report(change),1),denied);
  await assert.rejects(f.pull('plan',{ targetId: f.targets[1].targetId, sinceRevision: 0 }),denied);
  await assert.rejects(f.plan(0,21));
  const revoked = f.configure(dep,[f.targets[1]]);
  assert.deepEqual((await f.plan()).signedChanges,[]);
  await assert.rejects(f.pull('download',download(change)),denied);
  f.configure(revoked,f.targets);
  await assert.rejects(f.pull('download',download(change)),denied);
  const reset = await f.plan(2);
  assert.equal(reset.resetRequired,true);
  assert.ok(reset.signedChanges.some(item => item.payload.skillId === alias.skillId));
  const replay = await f.plan(2);
  assert.deepEqual(replay.signedChanges.map(item => item.payload.deliveryId),reset.signedChanges.map(item => item.payload.deliveryId));
  assert.deepEqual((await f.plan(reset.nextRevision)).signedChanges,[]);
});

test('each chunk checks the permit, real object, end offset and live grants again after I/O', async t => {
  const f = fixture(t), pack = await f.publish('sample');
  const payload = (await f.plan()).signedChanges[0].payload;
  const first = download(payload);
  const result = await f.pull('download',first);
  assert.deepEqual(Buffer.from(result.bytes,'base64url'),pack.data.subarray(0,first.length));
  assert.equal(result.eof,false);
  const final = await f.pull('download',{ ...first, offset: pack.data.length-1 });
  assert.equal(final.eof,true);
  assert.equal(Buffer.from(final.bytes,'base64url').length,1);
  await assert.rejects(f.pull('download',{ ...first, offset: pack.data.length }));
  await assert.rejects(f.pull('download',{ ...first, releaseId: `release_${'a'.repeat(32)}` }),denied);
  writeFileSync(pack.path,Buffer.alloc(pack.data.length));
  await assert.rejects(f.pull('download',first));
  writeFileSync(pack.path,pack.data);
  const during = f.pull('download',first);
  f.store.db.exec(`UPDATE platform_control_members SET entity=json_set(entity,'$.membershipEpoch',2)`);
  await assert.rejects(during,denied);
  await assert.rejects(f.pull('report',report(payload)),denied);
});

test('a live issued permit is mandatory even after restart and exact expiry fences new reports', async t => {
  const f = fixture(t);
  await f.publish('sample');
  const payload = (await f.plan()).signedChanges[0].payload;
  const original = report(payload);
  f.store.close(); f.open();
  await f.pull('download',download(payload));
  await assert.rejects(f.pull('report',{ ...original, observedDigest: sha256('other') }),{ code: 'revision/conflict' });
  await assert.rejects(f.pull('report',{ ...original, desiredRevision: 2 }),{ code: 'revision/conflict' });
  await assert.rejects(f.pull('report',{ ...original, releaseId: `release_${'a'.repeat(32)}` }),{ code: 'revision/conflict' });
  f.now = payload.expiresAt;
  await assert.rejects(f.pull('download',download(payload)),expired);
  await assert.rejects(f.pull('report',original),expired);
  await f.plan();
  f.store.db.exec(`UPDATE platform_skill_operations SET receipt=json_set(receipt,'$.payload.issuedAt',1) WHERE method='permit'`);
  await assert.rejects(f.pull('report',original));
  await assert.rejects(f.pull('download',download(payload)));
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM platform_skill_installs WHERE state='pending'").get().n,2);
});

test('unknown suppresses redispatch, durable report status is scoped and exact retries are idempotent', async t => {
  const f = fixture(t);
  await f.publish('sample');
  const payload = (await f.plan()).signedChanges[0].payload;
  const applied = report(payload);
  const { observedDigest, ...pending } = applied;
  const unknown = { ...pending, state: 'unknown', operationId: operationId() };
  await f.pull('report',unknown);
  assert.deepEqual((await f.plan()).signedChanges,[]);
  await assert.rejects(f.pull('download',download(payload)),denied);
  await assert.rejects(f.pull('report',{ ...unknown, operationId: operationId(), state: 'deferred' }));
  const query = { method: 'report', operationId: applied.operationId };
  assert.deepEqual(await f.pull('status',query),{ state: 'unknown' });
  const receipt = await f.pull('report',applied);
  f.store.close(); f.open();
  assert.deepEqual(await f.pull('report',applied),receipt);
  await assert.rejects(f.pull('report',{ ...applied, observedDigest: sha256('bad') }),{ code: 'operation/conflict' });
  const status = await f.pull('status',query);
  assert.ok(isSkillStatus(status,query));
  assert.deepEqual(status.receipt.result,receipt);
  assert.equal(status.receipt.parameterDigest,skillCanonicalDigest(applied));
  assert.deepEqual(await f.pull('status',query,1),{ state: 'unknown' });
  await assert.rejects(f.pull('status',{ ...query, method: 'upload' }));
  f.store.db.exec(`UPDATE platform_control_hosts SET entity=json_set(entity,'$.desiredRevision',2)`);
  await assert.rejects(f.pull('status',query),denied);
});

test('deferred stays resumable, failed stays terminal and cannot overwrite another endpoint', async t => {
  const f = fixture(t);
  await f.publish('sample');
  const payload = (await f.plan()).signedChanges[0].payload;
  const { observedDigest, ...data } = report(payload);
  const deferred = { ...data,state:'deferred' };
  await f.pull('report',deferred);
  assert.equal((await f.plan()).signedChanges[0].payload.deliveryId,payload.deliveryId);
  const failure = { ...data, state:'failed',error:'storage-full',operationId:operationId() };
  await f.pull('report',failure);
  assert.deepEqual((await f.plan()).signedChanges,[]);
  await assert.rejects(f.pull('report',report(payload)));
  assert.equal((await f.plan(0,20,1)).signedChanges.length,1);
  assert.equal(f.store.db.prepare('SELECT error FROM platform_skill_installs WHERE delivery_id=?').get(payload.deliveryId).error,'storage-full');
});
