// P1-H personal skill library mode. Synthetic accounts, hosts, node and keys in a temporary SQLite and artifact store.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CAP_SKILL_LIBRARY_V1, DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS, SKILL_LIBRARY_HEADER,
  isSkillInventoryResponse, isSkillLibraryHostHealth, isSkillListResponse, isSkillStatus, parseBotNodePolicySnapshot, platformCanonicalJson, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { PlatformApi } from '../src/platform-api.ts';
import { platformId, sha256 } from '../src/platform-common.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../src/platform-control-test-capability.ts';
import { safeHeaders } from '../src/platform-http-wire.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { packSkillBundle, unpackSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';
import { cap, fixture as https, ok, operationId, path } from './skill-https-fixture.mjs';

const denied = { code: 'permission/denied' };
const conflict = { code: 'revision/conflict' };
const invalid = { code: 'request/invalid' };
const rawKey = key => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const applied = ({ deliveryId, releaseId, desiredRevision, treeDigest }) => ({ operationId: operationId(), deliveryId, releaseId,
  desiredRevision, state: 'applied', observedDigest: treeDigest });
const removed = ({ deliveryId, desiredRevision }) => ({ operationId: operationId(), deliveryId, desiredRevision, state: 'removed' });

/** Service-level fixture. `library` is the Gateway switch, passed exactly as `startPlatform` passes it. */
function fixture(t, library = true) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-library-'));
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const dbPath = join(dir, 'data/platform.sqlite');
  const f = { now: Date.now(), dir };
  f.store = new PlatformStore({ dbPath, witnessPath: join(dir, 'witness.sqlite'), origin: 'https://library.fixture.example.com', initialize: true,
    clock: { wall: () => f.now, monotonic: () => 0 } });
  t.after(() => { f.store.close(); rmSync(dir, { recursive: true, force: true }); });
  const signing = new PlatformSigning(f.store, pem);
  signing.initialize();
  // One host registered through the real control flow, so its policy ACK can be observed.
  const joining = generateKeyPairSync('ed25519');
  f.hostD = { targetKind: 'host', targetId: `h_${'d'.repeat(32)}`, accountId: null };
  const pin = { hostId: f.hostD.targetId, publicKey: rawKey(joining.publicKey) };
  const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), joining.privateKey).toString('base64url') };
  const { auth, control } = platformServices(f.store, verifyPlatformControlFixtures([pin], [evidence]), signing);
  f.control = control;
  f.api = new PlatformApi(f.store, auth, control, signing, undefined, undefined, undefined, undefined, undefined, { skillLibrary: library });
  f.service = f.api.skillUploads;
  const db = f.store.db, expiresAt = f.now + 3_600_000;
  const account = role => {
    const actor = { accountId: platformId('acc_'), loginSessionId: platformId('login_') };
    db.prepare(`INSERT INTO platform_users VALUES (?,?,?,?,'active',1,1,'fixture',1,1)`).run(actor.accountId, actor.accountId, 'user', role);
    db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'web',NULL,?,NULL,1,1,1,?,?,NULL)`).run(actor.loginSessionId, actor.accountId, actor.loginSessionId, expiresAt, expiresAt);
    return actor;
  };
  f.alice = account('admin'); f.bob = account('user');
  f.hostD.accountId = f.alice.accountId;
  const host = (owner, mode = 'exclusive') => {
    const hostId = `h_${randomBytes(16).toString('hex')}`, { accountId } = owner;
    const member = { accountId, status: 'enabled', membershipEpoch: 1 };
    const policy = { schemaVersion: 1, hostId, policyRevision: 1, mode, hostEpoch: 1, hostStatus: 'enabled',
      hostApproval: 'approved', exclusiveOwnerAccountId: mode === 'exclusive' ? accountId : null, issuedAt: f.now, expiresAt, members: [member], phoneGrants: [],
      subjectEpochs: [], revokedLoginSessions: [], fixedOwnerDomainId: sha256(hostId) };
    db.prepare('INSERT INTO platform_control_hosts(host_id,entity) VALUES (?,?)').run(hostId, JSON.stringify({ approval: 'approved', status: 'enabled',
      hostKeyFingerprint: sha256(hostId), mode, exclusiveOwnerAccountId: mode === 'exclusive' ? accountId : null, pendingModeOperationId: null, hostEpoch: 1,
      schemaVersion: 1, hostId, publicKey: rawKey(generateKeyPairSync('ed25519').publicKey), displayName: 'Laptop', description: '',
      osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture', createdAt: f.now, updatedAt: f.now,
      desiredRevision: 1, appliedRevision: 1, policyIssuedAt: f.now, policyExpiresAt: expiresAt }));
    db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(sha256(hostId), hostId, accountId, hostId, accountId);
    db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId, accountId, JSON.stringify(member));
    db.prepare('INSERT INTO platform_control_policies VALUES (?,1,?)').run(hostId, JSON.stringify(policy));
    return { targetKind: 'host', targetId: hostId, accountId };
  };
  f.hostA = host(f.alice); f.hostB = host(f.alice); f.hostC = host(f.bob); f.hostS = host(f.alice, 'shared');
  // One approved node with Bot `demo` granted to alice.
  const node = generateKeyPairSync('ed25519'), nodePublic = rawKey(node.publicKey);
  const nodeFingerprint = sha256(Buffer.from(nodePublic, 'base64url'));
  const nodeId = `bn_${'4'.repeat(32)}`;
  f.nodeTarget = { targetKind: 'node', targetId: nodeId, accountId: f.alice.accountId, botId: 'demo', spaceId: `space_${'5'.repeat(32)}` };
  f.nodeActor = { nodeId, keyFingerprint: nodeFingerprint };
  f.store.transaction(now => {
    const accountId = f.alice.accountId;
    db.prepare(`INSERT INTO platform_bot_nodes(node_id,public_key,key_fingerprint,transport,endpoint,display_name,approval,status,
      node_epoch,runtime_version,created_at,updated_at,desired_revision,applied_revision,policy_expires_at)
      VALUES (?,?,?,'public-wss','wss://example.com','node','approved','enabled',1,'test',?,?,1,1,?)`)
      .run(nodeId, nodePublic, nodeFingerprint, now, now, expiresAt);
    const permissions = DEFAULT_BOT_ACCOUNT_PERMISSIONS, quotas = DEFAULT_BOT_ACCOUNT_QUOTAS;
    const snapshot = parseBotNodePolicySnapshot({ schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: 'enabled',
      nodeApproval: 'approved', issuedAt: now, expiresAt, subjectEpochs: [], revokedLoginSessions: [],
      bots: [{ botId: 'demo', status: 'enabled', definitionRevision: 1, allowedModels: [], capabilityPacks: [] }],
      grants: [{ botId: 'demo', accountId, role: 'user', status: 'enabled', grantEpoch: 1 }],
      accountPolicies: [{ accountId, status: 'enabled', permissions, allowedModels: [], defaultModel: null, quotas, policyRevision: 1 }] });
    assert.ok(snapshot);
    db.prepare('INSERT INTO platform_bot_node_policies(node_id,revision,body) VALUES (?,1,?)').run(nodeId, platformCanonicalJson(snapshot));
    db.prepare(`INSERT INTO platform_bot_account_policies VALUES (?,?,'enabled',1,1,?,'[]',NULL,?,1,1)`)
      .run(accountId, nodeId, platformCanonicalJson(permissions), platformCanonicalJson(quotas));
    db.prepare(`INSERT INTO platform_bot_personal_items VALUES (?,'demo',?,'bot','icon','op','ready',1,1,1,1)`).run(nodeId, accountId);
    db.prepare(`INSERT INTO platform_bot_registrations VALUES (?,'demo','bot','',NULL,'{}','[]','enabled',1,1,1)`).run(nodeId);
    db.prepare(`INSERT INTO platform_bot_grants VALUES (?,'demo',?,'user','enabled',1,1,?,1)`).run(nodeId, accountId, accountId);
  });
  f.run = (actor, method, data) => f.service.execute(actor, method, data, () => {});
  f.keys = new Map();
  f.hostActor = target => ({ hostId: target.targetId, keyFingerprint: f.keys.get(target.targetId) ?? sha256(target.targetId) });
  f.lib = target => ({ ...f.hostActor(target), library: true });
  f.pull = (target, method, data) => f.run(target.targetKind === 'node' ? f.nodeActor : f.hostActor(target), method, data);
  f.plan = (target, sinceRevision = 0) => f.pull(target, 'plan', { targetId: target.targetId, sinceRevision });
  f.items = async actor => (await f.run(actor, 'list', {})).items;
  f.item = async (actor, skillId) => (await f.items(actor)).find(item => item.skillId === skillId);
  f.apply = async (target, report = applied) => {
    const plan = await f.plan(target);
    for (const signed of plan.signedChanges) await f.pull(target, 'report', signed.payload.action === 'remove' ? removed(signed.payload) : report(signed.payload));
    return plan.signedChanges.map(signed => signed.payload);
  };
  f.confirm = async (actor, method, action, change, expectedRevision) => {
    const preview = await f.run(actor, 'preview', { operationId: operationId(), expectedRevision, action, change });
    const input = method === 'review' ? { ...change, action, changeDigest: preview.changeDigest }
      : method === 'kind' ? { ...change, changeDigest: preview.changeDigest } : change;
    return { preview, result: await f.run(actor, method, { ...input, operationId: operationId(), expectedRevision, confirmationId: preview.confirmationId }) };
  };
  let packs = 0;
  f.pack = async ({ slug, version = '1.0.0', body = 'Synthetic content', files = {}, fields = {}, rules = {} }) => {
    const source = join(dir, `pack-${packs++}`);
    mkdirSync(source);
    writeFileSync(join(source, 'SKILL.md'), body);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(source, name, '..'), { recursive: true });
      writeFileSync(join(source, name), text);
    }
    writeFileSync(join(source, 'manifest.yaml'), JSON.stringify({ slug, name: slug, description: 'Synthetic fixture', version, schema: 1,
      executors: ['dsh'], requiredConnectors: [], requiresSkills: [], resources: [], modelInvocable: true, platforms: ['darwin'], ...fields }));
    return packSkillBundle(source, rules);
  };
  /** Bridge upload: first import with `newSkill`, later edits with `skillId` and an optional baseline. */
  f.upload = async (target, { skillId, baseReleaseId, ...pack }) => {
    const bytes = await f.pack(pack);
    const { manifest, manifestDigest, bundleDigest } = verifySkillBundle(bytes, pack.rules);
    const actor = f.hostActor(target);
    const begin = await f.run(actor, 'begin', { operationId: operationId(), expectedRevision: 0, totalBytes: bytes.length, bundleDigest,
      ...(skillId ? { skillId } : { newSkill: { slug: pack.slug, name: manifest.name, description: manifest.description, ownerKind: 'personal',
        ownerId: target.accountId, targets: [{ targetKind: 'host', targetId: target.targetId, accountId: target.accountId }] } }) });
    for (let offset = 0; offset < bytes.length; offset += begin.maxChunkBytes) {
      const part = bytes.subarray(offset, offset + begin.maxChunkBytes);
      await f.run(actor, 'upload', { operationId: operationId(), uploadId: begin.uploadId, offset, chunk: part.toString('base64url'), chunkDigest: sha256(part) });
    }
    return f.run(actor, 'candidate', { operationId: operationId(), expectedRevision: begin.revision, uploadId: begin.uploadId, manifest, manifestDigest,
      ...(baseReleaseId ? { baseReleaseId } : {}) });
  };
  f.releases = skillId => db.prepare('SELECT count(*) AS n FROM platform_skill_releases WHERE skill_id=?').get(skillId).n;
  f.deliveries = (target, skillId) => db.prepare(`SELECT action,release_id AS releaseId FROM platform_skill_deliveries WHERE scope=? AND skill_id=?
    ORDER BY revision`).all(platformCanonicalJson(target), skillId).map(row => ({ ...row }));
  /** Bring the control-flow host into alice's exclusive ownership. The final membership ACK makes it eligible. */
  f.join = () => {
    const hostId = f.hostD.targetId;
    control.registerHost({ hostId, publicKey: pin.publicKey, displayName: 'Joining', description: 'Joining host', osVersion: 'fixture',
      dshVersion: 'fixture', bridgeVersion: 'fixture' });
    const submit = (type, payload, expectedRevision, operationId = platformId('op_')) =>
      control.submit(f.alice.accountId, { type, payload, expectedRevision, operationId });
    const applyNext = () => {
      const delivery = control.poll(hostId).deliveries[0];
      const result = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision, controlCursor: delivery.cursor, error: null };
      control.ack(hostId, { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) });
    };
    // The administrator's fixed-owner claim reserves exactly the first exclusive mode operation.
    const mode = platformId('op_');
    f.store.transaction(now => db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,?)')
      .run(sha256(hostId), hostId, f.alice.accountId, mode, f.alice.accountId, now));
    submit('instance.approval.set', { hostId, approved: true }, 0);
    submit('instance.mode.set', { hostId, mode: 'exclusive', exclusiveOwnerAccountId: f.alice.accountId }, 1, mode);
    applyNext();
    f.keys.set(hostId, control.hostKey(hostId).keyFingerprint);
    return { submit, applyNext };
  };
  return f;
}

test('switch off: host uploads keep confirm mode, the service has no library channel, kind or inventory', async t => {
  const f = fixture(t, false), { alice } = f;
  const first = await f.upload(f.hostA, { slug: 'off-skill' });
  assert.equal(first.state, 'pending');
  assert.equal(f.store.db.prepare('SELECT publish_mode FROM platform_skills WHERE skill_id=?').get(first.skillId).publish_mode, 'confirm');
  await assert.rejects(f.run(f.lib(f.hostA), 'list', {}), { code: 'resource/not-found' });
  await assert.rejects(f.run(alice, 'kind', { operationId: operationId(), expectedRevision: 1, skillId: first.skillId, executors: ['dsh'], bots: [],
    changeDigest: sha256('x'), confirmationId: `confirmation_${'0'.repeat(32)}` }), { code: 'resource/not-found' });
  await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: 1, action: 'kind',
    change: { skillId: first.skillId, executors: ['dsh'], bots: [] } }), invalid);
  await assert.rejects(f.run(f.nodeActor, 'inventory', { targetId: f.nodeTarget.targetId }), { code: 'resource/not-found' });
  // A published skill does not reach other hosts on its own, and plans do not add targets.
  const preview = await f.run(alice, 'preview', { operationId: operationId(), expectedRevision: first.revision, action: 'publish', change: { candidateId: first.candidateId } });
  assert.deepEqual(preview.diff.targets, [f.hostA]);
  assert.deepEqual((await f.plan(f.hostB)).signedChanges, []);
});

test('library identity: the host maps to its owner only while exclusive, member enabled and policy applied, and only for personal skills', async t => {
  const f = fixture(t), { alice, bob, store } = f, db = store.db;
  const mine = await f.upload(f.hostA, { slug: 'mine' });
  const shared = f.service.create(alice, { operationId: operationId(), expectedRevision: 0,
    newSkill: { slug: 'team', name: 'team', description: 'Synthetic fixture', ownerKind: 'shared', ownerId: alice.accountId, targets: [] } });
  const theirs = await f.upload(f.hostC, { slug: 'theirs' });
  const listed = await f.items(f.lib(f.hostA));
  assert.deepEqual(listed.map(item => item.skillId), [mine.skillId]);
  assert.equal(listed[0].role, 'maintain');
  assert.ok(shared.skillId && theirs.skillId);
  // Other owners' skills and non-personal skills are not reachable through the host identity.
  await assert.rejects(f.run(f.lib(f.hostA), 'diff', { skillId: theirs.skillId, fromId: theirs.releaseId, toId: theirs.releaseId }), denied);
  await assert.rejects(f.run(f.lib(f.hostA), 'preview', { operationId: operationId(), expectedRevision: 1, action: 'remove',
    change: { skillId: shared.skillId, mode: 'retire' } }), denied);
  await assert.rejects(f.run(f.lib(f.hostA), 'preview', { operationId: operationId(), expectedRevision: 1, action: 'remove',
    change: { skillId: theirs.skillId, mode: 'retire' } }), denied);
  // Shared-mode host, disabled member and an unapplied policy all deny.
  await assert.rejects(f.run(f.lib(f.hostS), 'list', {}), denied);
  const entity = host => JSON.parse(db.prepare('SELECT entity FROM platform_control_hosts WHERE host_id=?').get(host.targetId).entity);
  const save = (host, value) => db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(JSON.stringify(value), host.targetId);
  const original = entity(f.hostB);
  save(f.hostB, { ...original, desiredRevision: 2 });
  await assert.rejects(f.run(f.lib(f.hostB), 'list', {}), denied);
  save(f.hostB, original);
  assert.equal((await f.items(f.lib(f.hostB))).length, 1);
  db.prepare('UPDATE platform_control_members SET entity=? WHERE host_id=?').run(JSON.stringify({ accountId: alice.accountId, status: 'disabled', membershipEpoch: 1 }), f.hostB.targetId);
  await assert.rejects(f.run(f.lib(f.hostB), 'list', {}), denied);
  // A wrong key never maps to the owner.
  await assert.rejects(f.run({ ...f.lib(f.hostA), keyFingerprint: sha256('other') }, 'list', {}), denied);
  // Grants, targets, forks, tracking and local uninstall stay out of the library channel.
  for (const [method, data] of [['configure', { operationId: operationId(), expectedRevision: 1, skillId: mine.skillId, grants: [], targets: [], publishMode: 'auto', changeDigest: sha256('x') }],
    ['fork', { operationId: operationId(), expectedRevision: 1, skillId: mine.skillId, releaseId: mine.releaseId }],
    ['preview', { operationId: operationId(), expectedRevision: 1, action: 'configure', change: { skillId: mine.skillId, grants: [], targets: [], publishMode: 'auto' } }],
    ['preview', { operationId: operationId(), expectedRevision: 1, action: 'remove', change: { skillId: mine.skillId, mode: 'local', targetId: f.hostA.targetId } }],
    ['plan', { targetId: f.hostA.targetId, sinceRevision: 0 }], ['begin', { operationId: operationId(), expectedRevision: 0, skillId: mine.skillId, totalBytes: 1, bundleDigest: sha256('x') }]]) {
    await assert.rejects(f.run(f.lib(f.hostA), method, data), invalid, method);
  }
  assert.ok(bob);
});

test('library uploads auto-publish: first import reaches every eligible host, edits publish despite scripts, names and unknown installs', async t => {
  const f = fixture(t), { alice, store } = f;
  const first = await f.upload(f.hostA, { slug: 'cw-notes' });
  assert.equal(first.state, 'published');
  assert.ok(first.releaseId);
  assert.equal(store.db.prepare('SELECT publish_mode FROM platform_skills WHERE skill_id=?').get(first.skillId).publish_mode, 'auto');
  const item = await f.item(alice, first.skillId);
  assert.deepEqual(item.targets.map(t => t.targetId).sort(), [f.hostA.targetId, f.hostB.targetId].sort());
  const [onA] = await f.apply(f.hostA);
  assert.equal(onA.releaseId, first.releaseId);
  // Host B never uploaded it but receives it; bob's host and alice's shared-mode host do not.
  const [onB] = await f.apply(f.hostB, payload => ({ operationId: operationId(), deliveryId: payload.deliveryId, desiredRevision: payload.desiredRevision,
    releaseId: payload.releaseId, state: 'unknown' }));
  assert.equal(onB.releaseId, first.releaseId);
  assert.deepEqual((await f.plan(f.hostC)).signedChanges, []);
  // A shared-mode host of the owner is never a library target and cannot plan at all.
  assert.deepEqual(f.deliveries(f.hostS, first.skillId), []);
  await assert.rejects(f.plan(f.hostS), denied);
  // Scripts, a new name and an unknown install on another target do not stop the next publication.
  const edit = await f.upload(f.hostA, { slug: 'cw-notes', skillId: first.skillId, baseReleaseId: first.releaseId, version: '2.0.0',
    body: 'Edited on A', files: { 'scripts/run.sh': '# synthetic\n' }, fields: { name: 'Renamed notes', description: 'New description' } });
  assert.equal(edit.state, 'published');
  assert.notEqual(edit.releaseId, first.releaseId);
  const [next] = await f.apply(f.hostA);
  assert.equal(next.releaseId, edit.releaseId);
  const after = await f.item(alice, first.skillId);
  assert.equal(after.name, 'Renamed notes');
  assert.equal(after.currentVersion, '2.0.0');
  // The stored receipt reports the publication, so a lost response is reconciled without a second release.
  const status = await f.run(f.hostActor(f.hostA), 'status', { method: 'candidate', operationId: operationId() });
  assert.deepEqual(status, { state: 'unknown' });
});

test('library package rules: agents/, assets/, README.md and local paths publish; Bot kinds and the strict Gateway still refuse local paths', async t => {
  const local = { localPaths: true };
  const files = { 'README.md': 'Readme\n', 'agents/openai.yaml': 'display: x\n', 'assets/a.svg': '<svg/>\n', 'scripts/run.py': 'open("/Users/me/x")\n' };
  const f = fixture(t), { alice, nodeTarget } = f;
  const first = await f.upload(f.hostA, { slug: 'tooling', body: 'Run from /Volumes/EXT/tool\n', files, rules: local });
  assert.equal(first.state, 'published');
  const [onB] = await f.apply(f.hostB);
  assert.equal(onB.releaseId, first.releaseId);
  const download = await f.pull(f.hostB, 'download', { deliveryId: onB.deliveryId, releaseId: onB.releaseId, offset: 0, length: 32768 });
  assert.ok(download.bytes);
  // A Bot executor needs plain text: adding it to a skill with local paths is refused, so is an upload that declares it.
  const item = await f.item(alice, first.skillId);
  await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'kind',
    change: { skillId: first.skillId, executors: ['bot', 'dsh'], bots: [nodeTarget] } }), denied);
  await assert.rejects(f.upload(f.hostA, { slug: 'botty', body: 'See /Users/me\n', fields: { executors: ['bot', 'dsh'] }, rules: local }), invalid);
  // New directories are part of the package format everywhere; local paths are not, without library mode.
  const strict = fixture(t, false);
  const plain = await strict.upload(strict.hostA, { slug: 'plain', files: { 'README.md': 'Readme\n', 'agents/a.yaml': 'x: 1\n' } });
  assert.equal(plain.state, 'pending');
  await assert.rejects(strict.upload(strict.hostA, { slug: 'leaky', body: 'Run from /Volumes/EXT/tool\n', rules: local }), invalid);
  // Credential references and example file names: library mode only. Literal values stay refused.
  const refs = { localPaths: true, credentialReferences: true };
  const coded = { 'scripts/run.py': 'token = get_token()\n', 'references/cw-env.example.json': '{}\n' };
  assert.equal((await f.upload(f.hostA, { slug: 'coded', files: coded, rules: refs })).state, 'published');
  await assert.rejects(strict.upload(strict.hostA, { slug: 'coded', files: coded, rules: refs }), invalid);
});

test('identical content is already published and a stale concurrent edit stays as a retrievable conflict', async t => {
  const f = fixture(t), { alice } = f;
  const first = await f.upload(f.hostA, { slug: 'sync-me', body: 'Version one' });
  const r1 = first.releaseId;
  // An ordinary pending candidate (direct metadata path) must not be turned into a conflict by an unchanged upload.
  const item = await f.item(alice, first.skillId);
  const bytes = await f.pack({ slug: 'sync-me', version: '9.9.9', body: 'Pending elsewhere' });
  const facts = verifySkillBundle(bytes);
  mkdirSync(join(`${f.dir}/data/platform.sqlite.skills`, 'sha256'), { recursive: true });
  writeFileSync(join(`${f.dir}/data/platform.sqlite.skills`, 'sha256', facts.bundleDigest), bytes);
  const pending = f.service.candidate(alice, { operationId: operationId(), expectedRevision: item.revision, skillId: first.skillId, baseReleaseId: r1,
    manifest: facts.manifest, bundleDigest: facts.bundleDigest, treeDigest: facts.treeDigest, bytes: bytes.length });
  assert.equal(pending.state, 'pending');
  // Same files on host B with another generated version, even without a baseline: no new version.
  const same = await f.upload(f.hostB, { slug: 'sync-me', skillId: first.skillId, version: 'p.20261212000000.abcdef01', body: 'Version one' });
  assert.equal(same.state, 'published');
  assert.equal(same.releaseId, r1);
  assert.equal(same.revision, item.revision);
  assert.equal(f.releases(first.skillId), 1);
  let listed = await f.item(alice, first.skillId);
  assert.deepEqual(listed.candidates.map(c => [c.candidateId, c.state]), [[pending.candidateId, 'pending']]);
  // Takeover on another computer: an existing skill uploaded without a baseline and with other content is a conflict.
  const takeover = await f.upload(f.hostB, { slug: 'sync-me', skillId: first.skillId, version: 'p.20261212000001.abcdef02', body: 'Local copy on B' });
  assert.equal(takeover.state, 'conflict');
  assert.equal((await f.item(alice, first.skillId)).currentReleaseId, r1);
  // Two hosts edit the same baseline: the first publishes, the later one is kept as a conflict.
  const fromA = await f.upload(f.hostA, { slug: 'sync-me', skillId: first.skillId, baseReleaseId: r1, version: '2.0.0', body: 'Edited on A' });
  const fromB = await f.upload(f.hostB, { slug: 'sync-me', skillId: first.skillId, baseReleaseId: r1, version: '2.1.0', body: 'Edited on B' });
  assert.equal(fromA.state, 'published');
  assert.equal(fromB.state, 'conflict');
  listed = await f.item(f.lib(f.hostB), first.skillId);
  assert.equal(listed.currentReleaseId, fromA.releaseId);
  assert.ok(listed.candidates.some(c => c.candidateId === fromB.candidateId && c.state === 'conflict'));
  // Both versions stay retrievable through the host's library identity.
  const theirs = await f.run(f.lib(f.hostB), 'diff', { skillId: first.skillId, fromId: r1, toId: fromA.releaseId });
  const ours = await f.run(f.lib(f.hostB), 'diff', { skillId: first.skillId, fromId: r1, toId: fromB.candidateId });
  assert.deepEqual([theirs.after.version, ours.after.version], ['2.0.0', '2.1.0']);
  // Keep the Gateway version: reject the conflict. The local version can still be published on another conflict.
  const keep = await f.confirm(f.lib(f.hostB), 'review', 'reject', { candidateId: fromB.candidateId }, listed.revision);
  assert.equal(keep.result.state, 'rejected');
  const again = await f.upload(f.hostB, { slug: 'sync-me', skillId: first.skillId, baseReleaseId: r1, version: '2.2.0', body: 'Edited on B again' });
  assert.equal(again.state, 'conflict');
  listed = await f.item(alice, first.skillId);
  const mine = await f.confirm(f.lib(f.hostB), 'review', 'publish', { candidateId: again.candidateId }, listed.revision);
  assert.equal(mine.result.state, 'published');
  assert.ok(mine.preview.diff.threeWay);
  assert.equal((await f.item(alice, first.skillId)).currentVersion, '2.2.0');
});

test('a host that becomes eligible receives every live library skill on its policy ACK, and plans fill gaps', async t => {
  const f = fixture(t), { alice, store } = f;
  const keep = await f.upload(f.hostA, { slug: 'keep-me' });
  const retired = await f.upload(f.hostA, { slug: 'retire-me' });
  let item = await f.item(alice, retired.skillId);
  await f.confirm(f.lib(f.hostA), 'remove', 'remove', { skillId: retired.skillId, mode: 'retire' }, item.revision);
  const { submit, applyNext } = f.join();
  assert.deepEqual(f.deliveries(f.hostD, keep.skillId), []);
  submit('instance.member.set', { hostId: f.hostD.targetId, accountId: alice.accountId, status: 'enabled' }, 2);
  applyNext();
  // The ACK itself added the target and queued the current release, before any plan.
  assert.deepEqual(f.deliveries(f.hostD, keep.skillId), [{ action: 'install', releaseId: keep.releaseId }]);
  assert.deepEqual(f.deliveries(f.hostD, retired.skillId), []);
  assert.ok((await f.item(alice, keep.skillId)).targets.some(t => t.targetId === f.hostD.targetId));
  const installed = await f.apply(f.hostD);
  assert.deepEqual(installed.map(p => p.skillId), [keep.skillId]);
  // A plan from cursor 0 after state loss re-offers it without a second delivery.
  assert.equal((await f.plan(f.hostD)).signedChanges.length, 1);
  assert.equal(f.deliveries(f.hostD, keep.skillId).length, 1);
  // Plan-time check: a skill published while host B was briefly unapplied reaches it on its next plan.
  const db = store.db;
  const entity = JSON.parse(db.prepare('SELECT entity FROM platform_control_hosts WHERE host_id=?').get(f.hostB.targetId).entity);
  db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(JSON.stringify({ ...entity, desiredRevision: 2 }), f.hostB.targetId);
  const late = await f.upload(f.hostA, { slug: 'late' });
  assert.equal(late.state, 'published');
  assert.deepEqual(f.deliveries(f.hostB, late.skillId), []);
  db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(JSON.stringify(entity), f.hostB.targetId);
  const plan = await f.plan(f.hostB);
  assert.ok(plan.signedChanges.some(change => change.payload.skillId === late.skillId && change.payload.releaseId === late.releaseId));
  // A local uninstall on a host is respected by the gap filler.
  item = await f.item(alice, late.skillId);
  await f.confirm(alice, 'remove', 'remove', { skillId: late.skillId, mode: 'local', targetId: f.hostB.targetId }, item.revision);
  await f.apply(f.hostB);
  await f.plan(f.hostB);
  assert.deepEqual(f.deliveries(f.hostB, late.skillId).map(d => d.action), ['install', 'remove']);
});

test('library channel retires, restores and rolls back with confirmation and receipts', async t => {
  const f = fixture(t), { alice } = f, lib = f.lib(f.hostA);
  const first = await f.upload(f.hostA, { slug: 'life' });
  await f.apply(f.hostA); await f.apply(f.hostB);
  const second = await f.upload(f.hostA, { slug: 'life', skillId: first.skillId, baseReleaseId: first.releaseId, version: '2.0.0', body: 'v2' });
  await f.apply(f.hostA); await f.apply(f.hostB);
  let item = await f.item(lib, first.skillId);
  const back = await f.confirm(lib, 'rollback', 'rollback', { skillId: first.skillId, releaseId: first.releaseId }, item.revision);
  assert.deepEqual(back.preview.diff.targets.map(t => t.targetId).sort(), [f.hostA.targetId, f.hostB.targetId].sort());
  const status = await f.run(lib, 'status', { method: 'rollback', operationId: operationId() });
  assert.deepEqual(status, { state: 'unknown' });
  for (const host of [f.hostA, f.hostB]) assert.deepEqual((await f.apply(host)).map(p => [p.action, p.releaseId]), [['rollback', first.releaseId]]);
  item = await f.item(lib, first.skillId);
  const retire = await f.confirm(lib, 'remove', 'remove', { skillId: first.skillId, mode: 'retire' }, item.revision);
  assert.equal(retire.result.state, 'retired');
  const query = { method: 'remove', operationId: operationId() };
  assert.deepEqual(await f.run(lib, 'status', query), { state: 'unknown' });
  for (const host of [f.hostA, f.hostB]) assert.deepEqual((await f.apply(host)).map(p => p.action), ['remove']);
  item = await f.item(lib, first.skillId);
  const restore = await f.confirm(lib, 'restore', 'restore', { skillId: first.skillId, mode: 'retire' }, item.revision);
  assert.equal(restore.result.state, 'restored');
  for (const host of [f.hostA, f.hostB]) assert.deepEqual((await f.apply(host)).map(p => [p.action, p.releaseId]), [['install', first.releaseId]]);
  // A confirmation is bound to the host that previewed it.
  item = await f.item(lib, first.skillId);
  const preview = await f.run(lib, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'rollback',
    change: { skillId: first.skillId, releaseId: second.releaseId } });
  await assert.rejects(f.run(f.lib(f.hostB), 'rollback', { operationId: operationId(), expectedRevision: item.revision, skillId: first.skillId,
    releaseId: second.releaseId, confirmationId: preview.confirmationId }), denied);
  const commit = { operationId: operationId(), expectedRevision: item.revision, skillId: first.skillId, releaseId: second.releaseId, confirmationId: preview.confirmationId };
  const done = await f.run(lib, 'rollback', commit);
  const receipt = await f.run(lib, 'status', { method: 'rollback', operationId: commit.operationId });
  assert.ok(isSkillStatus(receipt, { method: 'rollback', operationId: commit.operationId }));
  assert.deepEqual(receipt.receipt.result, done);
  assert.ok(alice);
});

test('kind: executors rewrite the manifest into a signed release for hosts and node, bots alone publish nothing, unsafe kinds are refused', async t => {
  const f = fixture(t), { alice, nodeTarget } = f;
  const first = await f.upload(f.hostA, { slug: 'notes', body: '# Notes\n\nTake synthetic notes.\n' });
  await f.apply(f.hostA);
  let item = await f.item(alice, first.skillId);
  // Bot direct: [bot, dsh] plus the node target. A new release with a Gateway-generated version.
  const direct = await f.confirm(f.lib(f.hostA), 'kind', 'kind', { skillId: first.skillId, executors: ['bot', 'dsh'], bots: [nodeTarget] }, item.revision);
  assert.ok(direct.preview.diff.scopeChanges.includes('executors'));
  assert.ok(direct.preview.diff.scopeChanges.includes('targets'));
  assert.match(direct.preview.diff.after.version, /^k\.\d{14}\.[0-9a-f]{8}$/);
  assert.ok(direct.result.releaseId);
  item = await f.item(alice, first.skillId);
  assert.equal(item.currentVersion, direct.preview.diff.after.version);
  const diff = await f.run(alice, 'diff', { skillId: first.skillId, fromId: first.releaseId, toId: direct.result.releaseId });
  assert.deepEqual(diff.after.executors, ['bot', 'dsh']);
  assert.deepEqual(diff.files.map(x => x.path), ['manifest.yaml']);
  const [toNode] = await f.apply(nodeTarget);
  assert.equal(toNode.releaseId, direct.result.releaseId);
  const download = await f.pull(nodeTarget, 'download', { deliveryId: toNode.deliveryId, releaseId: toNode.releaseId, offset: 0, length: 32768 });
  assert.ok(download.bytes);
  const [toHost] = await f.apply(f.hostA);
  assert.equal(toHost.releaseId, direct.result.releaseId);
  assert.equal((await f.plan(f.hostB)).signedChanges.find(change => change.payload.skillId === first.skillId).payload.releaseId, direct.result.releaseId);
  // The rebuilt artifact passes the same verification as an upload.
  const stored = f.store.db.prepare('SELECT bundle_digest FROM platform_skill_releases WHERE release_id=?').get(direct.result.releaseId).bundle_digest;
  const { files } = unpackSkillBundle((await f.service.files.inspect(f.store.db.prepare(`SELECT manifest_digest,bundle_digest,tree_digest,bytes
    FROM platform_skill_releases WHERE release_id=?`).get(direct.result.releaseId))).data);
  assert.equal(JSON.parse(files.find(file => file.path === 'manifest.yaml').data.toString()).executors.join(), 'bot,dsh');
  assert.ok(stored);
  // Bots only: the node target goes away, no new version.
  item = await f.item(alice, first.skillId);
  const releases = f.releases(first.skillId);
  const unbind = await f.confirm(alice, 'kind', 'kind', { skillId: first.skillId, executors: ['bot', 'dsh'], bots: [] }, item.revision);
  assert.equal(unbind.result.releaseId, undefined);
  assert.deepEqual(unbind.preview.diff.scopeChanges, ['targets']);
  assert.equal(f.releases(first.skillId), releases);
  assert.deepEqual((await f.apply(nodeTarget)).map(p => p.action), ['remove']);
  // Bot starts, computer runs: [dsh] plus a recorded node target. A new release, no node delivery.
  item = await f.item(alice, first.skillId);
  const dispatch = await f.confirm(alice, 'kind', 'kind', { skillId: first.skillId, executors: ['dsh'], bots: [nodeTarget] }, item.revision);
  assert.ok(dispatch.result.releaseId);
  assert.deepEqual((await f.plan(nodeTarget)).signedChanges, []);
  assert.ok((await f.item(alice, first.skillId)).targets.some(t => t.targetKind === 'node'));
  await f.apply(f.hostA);
  // Bot rules: scripts or a model-disabled skill cannot gain the bot executor. Dropping dsh is refused.
  const scripted = await f.upload(f.hostA, { slug: 'scripted', files: { 'scripts/run.sh': '# synthetic\n' } });
  const hidden = await f.upload(f.hostA, { slug: 'hidden', fields: { modelInvocable: false } });
  for (const skill of [scripted, hidden]) {
    item = await f.item(alice, skill.skillId);
    await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'kind',
      change: { skillId: skill.skillId, executors: ['bot', 'dsh'], bots: [nodeTarget] } }), denied);
  }
  item = await f.item(alice, first.skillId);
  await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'kind',
    change: { skillId: first.skillId, executors: ['bot'], bots: [nodeTarget] } }), denied);
  // A Bot of another account cannot be bound, and a no-op is not a change.
  await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'kind',
    change: { skillId: first.skillId, executors: ['dsh'], bots: [{ ...nodeTarget, accountId: f.bob.accountId }] } }), denied);
  await assert.rejects(f.run(alice, 'preview', { operationId: operationId(), expectedRevision: item.revision, action: 'kind',
    change: { skillId: first.skillId, executors: ['dsh'], bots: [nodeTarget] } }), invalid);
});

test('inventory lists DSH-only skills this node may start, with the owner hosts and installation, and drops lost authority', async t => {
  const f = fixture(t), { alice, nodeTarget } = f;
  const first = await f.upload(f.hostA, { slug: 'dispatch-me', fields: { requiredConnectors: ['notion'] } });
  const plain = await f.upload(f.hostA, { slug: 'computer-only' });
  await f.apply(f.hostA);
  let item = await f.item(alice, first.skillId);
  await f.confirm(alice, 'kind', 'kind', { skillId: first.skillId, executors: ['dsh'], bots: [nodeTarget] }, item.revision);
  const inventory = await f.run(f.nodeActor, 'inventory', { targetId: nodeTarget.targetId });
  assert.ok(isSkillInventoryResponse(inventory));
  assert.deepEqual(inventory.items.map(i => i.skillId), [first.skillId]);
  const [entry] = inventory.items;
  assert.deepEqual({ ...entry, hosts: undefined }, { skillId: first.skillId, accountId: alice.accountId, slug: 'dispatch-me', name: 'dispatch-me',
    description: 'Synthetic fixture', version: '1.0.0', requiredConnectors: ['notion'], bots: [{ botId: 'demo', spaceId: nodeTarget.spaceId }], hosts: undefined });
  assert.deepEqual(entry.hosts.sort((a, b) => a.hostId.localeCompare(b.hostId)),
    [{ hostId: f.hostA.targetId, installed: true }, { hostId: f.hostB.targetId, installed: false }].sort((a, b) => a.hostId.localeCompare(b.hostId)));
  assert.ok(plain.skillId);
  await assert.rejects(f.run(f.nodeActor, 'inventory', { targetId: `bn_${'8'.repeat(32)}` }), denied);
  // A Bot skill is not a dispatch row. Losing the Bot grant removes the row.
  f.store.db.prepare(`UPDATE platform_bot_grants SET status='disabled'`).run();
  assert.deepEqual((await f.run(f.nodeActor, 'inventory', { targetId: nodeTarget.targetId })).items, []);
});

const libraryPaths = ['list', 'diff', 'preview', 'review', 'rollback', 'remove', 'restore', 'kind', 'status', 'health'].map(m => path('bridge', `library/${m}`));
const challenge = (f, target) => f.post('/api/v1/auth/challenges', { path: target, bodyDigest: sha256('{}'), hostId: f.hostId, deviceId: null,
  registrationId: null, publicKey: null });

test('HTTPS switch off: library paths answer like unknown paths, kind and inventory stay unknown, headers are not echoed', async t => {
  const f = await https(t, true);
  const unknown = await f.post(path('bridge', 'library/unknown'), {});
  const unknownChallenge = await challenge(f, path('bridge', 'library/unknown'));
  assert.equal(unknown.status, 404);
  for (const target of [...libraryPaths, path('app', 'kind'), path('admin', 'kind')]) {
    const direct = await f.post(target, {}, { [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 });
    assert.deepEqual([direct.status, direct.text], [unknown.status, unknown.text], target);
    assert.equal(direct.headers[SKILL_LIBRARY_HEADER], undefined);
    const proof = await challenge(f, target);
    assert.deepEqual([proof.status, proof.text], [unknownChallenge.status, unknownChallenge.text], target);
  }
  const inventory = await f.post('/api/v1/bot-nodes/challenges', { nodeId: f.nodeTarget.targetId, publicKey: null,
    path: path('bot-nodes', 'inventory'), bodyDigest: sha256('{}') });
  assert.equal(inventory.status, 400);
  const plan = { targetId: f.hostId, sinceRevision: 0 };
  const response = await (await f.prepare('bridge', 'plan', plan))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 });
  assert.deepEqual(ok(response).signedChanges, []);
  assert.equal(response.headers[SKILL_LIBRARY_HEADER], undefined);
  const list = await (await f.prepare('app', 'list', {}))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 });
  assert.equal(list.text, '{"items":[]}');
  assert.equal(list.headers[SKILL_LIBRARY_HEADER], undefined);
});

test('HTTPS switch on: library channel always echoes, other skill channels echo on request, kind and inventory are served', async t => {
  const f = await https(t, true, { skillLibrary: true });
  const echo = response => response.headers[SKILL_LIBRARY_HEADER];
  const listed = await (await f.prepare('bridge', 'library/list', {}))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 });
  assert.deepEqual(ok(listed).items, []);
  assert.equal(echo(listed), CAP_SKILL_LIBRARY_V1);
  const plan = { targetId: f.hostId, sinceRevision: 0 };
  assert.equal(echo(await (await f.prepare('bridge', 'plan', plan))()), undefined);
  assert.equal(echo(await (await f.prepare('bridge', 'plan', plan))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 })), CAP_SKILL_LIBRARY_V1);
  assert.equal(echo(await f.app('list', {})), undefined);
  assert.equal(echo(await (await f.prepare('app', 'list', {}))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 })), CAP_SKILL_LIBRARY_V1);
  const admin = await f.post(path('admin', 'list'), {}, { ...f.admin, [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 });
  assert.equal(echo(admin), CAP_SKILL_LIBRARY_V1);
  // Android transport cannot read headers: list bodies carry `library: true` only when asked for, so older Apps get the same bytes.
  assert.deepEqual(ok(admin), { items: [], library: true });
  assert.deepEqual(ok(listed), { items: [], library: true });
  assert.deepEqual(ok(await f.app('list', {})), { items: [] });
  assert.deepEqual(ok(await (await f.prepare('app', 'list', {}))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 })), { items: [], library: true });
  assert.deepEqual(ok(await f.post(path('admin', 'list'), {}, f.admin)), { items: [] });
  // A host upload through the plain bridge channel is auto-published and the library list sees it.
  const dir = join(f.root, 'library-skill');
  mkdirSync(dir);
  writeFileSync(join(dir, 'SKILL.md'), '# Synthetic\n');
  writeFileSync(join(dir, 'manifest.yaml'), JSON.stringify({ slug: 'lib-one', name: 'lib-one', description: 'fixture', schema: 1, version: '1.0.0',
    executors: ['dsh'], platforms: ['darwin'], requiredConnectors: [], requiresSkills: [], resources: [], modelInvocable: true }));
  const bytes = await packSkillBundle(dir);
  const { manifest, manifestDigest, bundleDigest } = verifySkillBundle(bytes);
  const call = async (method, body) => ok(await (await f.prepare('bridge', method, body))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 }));
  const begin = await call('begin', { operationId: operationId(), expectedRevision: 0, totalBytes: bytes.length, bundleDigest,
    newSkill: { slug: 'lib-one', name: 'lib-one', description: 'fixture', ownerKind: 'personal', ownerId: f.accountId,
      targets: [{ targetKind: 'host', targetId: f.hostId, accountId: f.accountId }] } });
  await call('upload', { operationId: operationId(), uploadId: begin.uploadId, offset: 0, chunk: bytes.toString('base64url'), chunkDigest: sha256(bytes) });
  const published = await call('candidate', { operationId: operationId(), expectedRevision: begin.revision, uploadId: begin.uploadId, manifest, manifestDigest });
  assert.equal(published.state, 'published');
  const [item] = ok(await (await f.prepare('bridge', 'library/list', {}))()).items;
  assert.equal(item.skillId, published.skillId);
  assert.deepEqual(item.targets.map(t => t.targetId).sort(), f.targets.map(t => t.targetId).sort());
  // kind over the App channel and inventory over the node channel are reachable.
  const kindPreview = { operationId: operationId(), expectedRevision: item.revision, action: 'kind',
    change: { skillId: item.skillId, executors: ['dsh'], bots: [f.nodeTarget] } };
  const preview = ok(await f.app('preview', kindPreview));
  const kind = await f.app('kind', { operationId: operationId(), expectedRevision: item.revision, skillId: item.skillId, executors: ['dsh'],
    bots: [f.nodeTarget], changeDigest: preview.changeDigest, confirmationId: preview.confirmationId });
  assert.ok(ok(kind).releaseId === undefined);
  const inventory = ok(await (await f.prepareNode('inventory', { targetId: f.nodeTarget.targetId }))());
  assert.deepEqual(inventory.items.map(i => i.skillId), [item.skillId]);
  assert.ok(cap && platformSigningBytes && randomBytes);
});

test('Chromium library console hides multi-user controls and changes kind, resolves a conflict, rolls back, deletes and restores', async t => {
  const f = fixture(t), { alice, store } = f;
  const alias = store.db.prepare('UPDATE platform_control_hosts SET display_alias=? WHERE host_id=?');
  alias.run('工作电脑 <A>', f.hostA.targetId);
  alias.run('其他账号电脑', f.hostC.targetId);
  const first = await f.upload(f.hostA, { slug: 'notes', body: '# Notes\n\nSynthetic notes.\n' });
  await f.apply(f.hostA);
  const second = await f.upload(f.hostA, { slug: 'notes', skillId: first.skillId, baseReleaseId: first.releaseId, version: '2.0.0', body: 'Version two' });
  await f.apply(f.hostA);
  const stale = await f.upload(f.hostB, { slug: 'notes', skillId: first.skillId, baseReleaseId: first.releaseId, version: '2.1.0', body: 'Edited on B' });
  assert.deepEqual([second.state, stale.state], ['published', 'conflict']);
  const token = randomBytes(32).toString('base64url'), now = f.now;
  store.db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'web',NULL,?,NULL,1,?,?,?,?,NULL)`)
    .run(platformId('ls_'), alice.accountId, sha256(token), now, now, now + 600000, now + 600000);
  const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
  const hostname = 'library.fixture.example.com', origin = `https://${hostname}`;
  const key = join(f.dir, 'browse.pem');
  const cert = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${hostname}`, '-keyout', key], { stdio: ['ignore', 'pipe', 'ignore'] });
  const server = createServer({ cert, key: readFileSync(key) }, (req, res) => {
    safeHeaders(res);
    f.api.handle(req, res, req.url).catch(error => { res.writeHead(error.status || 500); res.end(JSON.stringify({ error: error.code })); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    try {
      const response = await route.fetch({ url: `https://127.0.0.1:${server.address().port}${url.pathname}`, headers: await route.request().allHeaders(), maxRedirects: 0 });
      await route.fulfill({ response });
    } catch { await route.abort(); }
  });
  await context.addCookies([{ name: '__Host-cetus-platform', url: origin, value: token, secure: true, httpOnly: true }]);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  assert.equal((await page.goto(origin + '/console/skills')).status(), 200);
  const click = name => page.getByRole('button', { name, exact: true }).first().click();
  const feedback = text => page.locator('#skills:not([aria-busy]) #feedback').filter({ hasText: text }).waitFor();
  const tab = name => page.getByRole('tab', {name, exact:true}).click();
  await feedback('本页共 1 项');
  await click('处理冲突');
  const text = await page.locator('main').innerText();
  for (const hidden of ['归属', '授权、目标与发布策略', '创建个人副本', '预览拒绝', '待审核', '发布模式', '预览本机卸载', '共享', '上游']) {
    assert.ok(!text.includes(hidden), hidden);
  }
  assert.equal(await page.locator('#ownership').count(), 0);
  for (const shown of ['种类 · 仅电脑', '当前版本 2.0.0', '工作电脑 <A>', 'Laptop', '冲突 · 本机版 2.1.0', '已装版本 2.0.0',
    '与当前版一致', '目标版本 2.0.0', '无安装记录', '电脑安装情况 · 3 台']) assert.ok(text.includes(shown), shown);
  assert.ok(!(await page.content()).includes('其他账号电脑'));
  assert.equal(await page.locator('#skill-detail').getByRole('link', { name: /工作电脑/ }).getAttribute('href'), '/console/instances/' + f.hostA.targetId);
  // Conflict: keep the Gateway version. The local copy stays retrievable as a rejected candidate.
  await click('预览保留 Gateway 版');
  await page.locator('#preview').getByText('三方核对').waitFor();
  await click('确认保留 Gateway 版');
  await feedback('保留 Gateway 版成功');
  assert.equal(await page.getByText('冲突 · 本机版').count(), 0);
  // Kind: Bot starts, computer runs. Choose the Bot and space, preview, confirm. No new version.
  await click('修改种类');
  await page.getByText('普通跨电脑同步').waitFor();
  await page.locator('#skill-detail').getByLabel('种类').selectOption('bot');
  await page.getByText('在自己的节点上直接运行').waitFor();
  await page.locator('#skill-detail').getByLabel('种类').selectOption('dispatch');
  await page.getByText('由电脑上的 DSH 执行').waitFor();
  await click('添加 Bot');
  await page.getByLabel('节点 ID').fill(f.nodeTarget.targetId);
  await page.getByLabel('Bot ID').fill(f.nodeTarget.botId);
  await page.getByLabel('空间 ID').fill(f.nodeTarget.spaceId);
  await click('预览修改种类');
  await page.getByRole('button', { name: '确认修改种类' }).waitFor();
  assert.ok((await page.locator('#preview').innerText()).includes('Bot demo'));
  await click('确认修改种类');
  await feedback('修改种类成功');
  await page.getByText('种类 · Bot 发起、电脑执行').waitFor();
  assert.equal(f.releases(first.skillId), 2);
  // Roll back, delete everywhere, restore.
  await tab('历史与恢复');
  await click('历史与恢复');
  await click('预览回退至 1.0.0');
  await click('确认回退');
  await feedback('回退成功');
  await click('历史与恢复');
  await page.locator('#skill-detail').getByText('当前版本 1.0.0').waitFor();
  await page.locator('#skill-detail').getByRole('button', { name: '预览全局下架' }).click();
  await page.locator('#preview').getByText(f.hostA.targetId).first().waitFor();
  await click('确认全局下架');
  await feedback('全局下架成功');
  await page.locator('#skills-library-history').getByText(/已全局下架 · 删除修订/).waitFor();
  await click('预览恢复上架');
  await click('确认恢复上架');
  await feedback('恢复上架成功');
  const [item] = await f.items(alice);
  assert.equal(item.retiredRevision, undefined);
  assert.equal(item.currentVersion, '1.0.0');
  assert.deepEqual(errors, []);
});

const sampleHealth = (overrides = {}) => ({
  enabled: true, configState: 'valid', platformControlEnabled: true, takenOver: true, gateway: 'supported',
  revoked: false, toolRegistered: true, approvalHookRegistered: true, nextAction: 'none',
  skillsCount: { managed: 2, conflict: 0, unmanaged: 1, excluded: 0 }, reportedAt: 12345, ...overrides,
});

test('library/health stores server-stamped health, rejects invalid/unauthorized requests, gates hostsHealth and filters revoked claims', async t => {
  const off = fixture(t, false);
  assert.throws(() => off.service.reportLibraryHealth(off.hostActor(off.hostA), sampleHealth()), { code: 'resource/not-found' });

  const f = await https(t, true, { skillLibrary: true });
  const before = Date.now();
  assert.equal(Number(f.store.db.prepare('PRAGMA user_version').get().user_version), 24);
  assert.ok(f.store.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='platform_skill_library_health'").get());

  // Non-host challenge for library/health is rejected.
  const badChallenge = await f.post('/api/v1/auth/challenges', {
    path: path('bridge', 'library/health'), bodyDigest: sha256('{}'),
    hostId: null, deviceId: `d_${'2'.repeat(32)}`, registrationId: f.registrationId, publicKey: null,
  });
  assert.equal(badChallenge.status, 400);

  // Invalid payloads (extra path field, bad status code, bad nextAction) are rejected with 400.
  for (const bad of [
    sampleHealth({ localPath: '/Users/me/secret' }),
    sampleHealth({ paused: 'BAD CODE!' }),
    sampleHealth({ nextAction: '../etc/passwd' }),
  ]) {
    const res = await (await f.prepare('bridge', 'library/health', bad))();
    assert.equal(res.status, 400, res.text);
  }

  // Valid heartbeat ignores skewed client reportedAt and stamps server time.
  const [hostOne, hostTwo] = f.targets.map(target => target.targetId);
  const posted = await (await f.prepare('bridge', 'library/health', sampleHealth({ reportedAt: 12345 }), hostOne))();
  const receipt = ok(posted);
  assert.equal(posted.headers[SKILL_LIBRARY_HEADER], CAP_SKILL_LIBRARY_V1);
  assert.equal(receipt.ok, true);
  assert.ok(receipt.reportedAt >= before && receipt.reportedAt <= Date.now());
  assert.notEqual(receipt.reportedAt, 12345);

  const second = ok(await (await f.prepare('bridge', 'library/health', sampleHealth({ paused: 'sync-paused', nextAction: 'resume-sync' }), hostTwo))());
  assert.equal(second.ok, true);

  // Without library header (admin/app) or on the library channel itself, hostsHealth is never returned.
  const ownerWebToken = randomBytes(32).toString('base64url');
  f.store.transaction(now => f.store.db.prepare('INSERT INTO platform_login_sessions VALUES (?,?,?,?,?,?,1,?,?,?,?,NULL)')
    .run(platformId('ls_'), f.accountId, 'web', null, sha256(ownerWebToken), null, now, now, now + 600000, now + 700000));
  const ownerAdmin = { cookie: `__Host-cetus-platform=${ownerWebToken}`, origin: f.store.origin,
    'x-csrf-token': Buffer.from(sha256(`cetus-web-csrf-v1:${ownerWebToken}`), 'hex').toString('base64url') };
  assert.equal(ok(await f.post(path('admin', 'list'), {}, ownerAdmin)).hostsHealth, undefined);
  assert.equal(ok(await f.app('list', {})).hostsHealth, undefined);
  assert.equal(ok(await (await f.prepare('bridge', 'library/list', {}))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 })).hostsHealth, undefined);
  // Another account (even an admin) does not receive the owner's host health rows.
  assert.equal(ok(await f.post(path('admin', 'list'), {}, { ...f.admin, [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 })).hostsHealth, undefined);

  // With library header on owner admin/app list, hostsHealth contains valid host records ordered by hostId.
  const withHeader = ok(await f.post(path('admin', 'list'), {}, { ...ownerAdmin, [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 }));
  assert.ok(isSkillListResponse(withHeader));
  assert.equal(withHeader.library, true);
  assert.deepEqual(withHeader.hostsHealth.map(h => h.hostId), [hostOne, hostTwo].sort());
  const oneEntry = withHeader.hostsHealth.find(h => h.hostId === hostOne);
  assert.ok(isSkillLibraryHostHealth(oneEntry));
  assert.equal(oneEntry.reportedAt, receipt.reportedAt);
  const appWithHeader = ok(await (await f.prepare('app', 'list', {}))({ [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 }));
  assert.deepEqual(appWithHeader.hostsHealth, withHeader.hostsHealth);

  // Reassigning a fixed claim to another owner or deleting it hides that host from hostsHealth.
  const other = platformId('acc_');
  f.store.db.prepare(`INSERT INTO platform_users VALUES (?,'other','Other','user','active',1,1,'fixture',1,1)`).run(other);
  f.store.db.prepare('UPDATE platform_fixed_claims SET owner_id=? WHERE host_id=?').run(other, hostTwo);
  const afterReassign = ok(await f.post(path('admin', 'list'), {}, { ...ownerAdmin, [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 }));
  assert.deepEqual(afterReassign.hostsHealth.map(h => h.hostId), [hostOne]);
  f.store.db.prepare('DELETE FROM platform_fixed_claims WHERE host_id=?').run(hostOne);
  const afterDelete = ok(await f.post(path('admin', 'list'), {}, { ...ownerAdmin, [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 }));
  assert.equal(afterDelete.hostsHealth, undefined);

  // Shared-mode host and wrong key are rejected with permission/denied.
  const svc = fixture(t);
  assert.throws(() => svc.service.reportLibraryHealth(svc.hostActor(svc.hostS), sampleHealth()), denied);
  assert.throws(() => svc.service.reportLibraryHealth({ ...svc.hostActor(svc.hostA), keyFingerprint: sha256('wrong') }, sampleHealth()), denied);

  // Additive upgrade check: dropping only the new table and reopening recreates it without bumping user_version.
  f.store.db.exec('DROP TABLE platform_skill_library_health');
  f.reopen();
  assert.equal(Number(f.store.db.prepare('PRAGMA user_version').get().user_version), 24);
  assert.ok(f.store.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='platform_skill_library_health'").get());
});

test('queryLibraryHostsHealth projects revoked status for ineligible hosts without mutating stored rows', async t => {
  const f = fixture(t), { alice, store } = f, db = store.db;
  const hostId = f.hostA.targetId;
  const report = f.service.reportLibraryHealth(f.hostActor(f.hostA), sampleHealth());
  assert.equal(report.ok, true);

  const rawRow = () => JSON.parse(db.prepare('SELECT report_json FROM platform_skill_library_health WHERE host_id=?').get(hostId).report_json);
  const readHost = () => {
    const entry = f.service.listLibraryHostsHealth(alice).find(h => h.hostId === hostId);
    assert.ok(entry && isSkillLibraryHostHealth(entry));
    return entry;
  };
  assert.equal(readHost().revoked, false);
  assert.equal(readHost().nextAction, 'none');

  const hostSql = () => JSON.parse(db.prepare('SELECT entity FROM platform_control_hosts WHERE host_id=?').get(hostId).entity);
  const saveHost = value => db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(JSON.stringify(value), hostId);
  const memberSql = () => db.prepare('SELECT entity FROM platform_control_members WHERE host_id=? AND account_id=?').get(hostId, alice.accountId).entity;
  const saveMember = value => db.prepare('UPDATE platform_control_members SET entity=? WHERE host_id=? AND account_id=?').run(value, hostId, alice.accountId);
  const origHost = hostSql();
  const origMember = memberSql();

  const cases = [
    ['switched to shared', () => saveHost({ ...origHost, mode: 'shared', exclusiveOwnerAccountId: null })],
    ['host disabled', () => saveHost({ ...origHost, status: 'disabled' })],
    ['policy unapplied', () => saveHost({ ...origHost, desiredRevision: origHost.desiredRevision + 1 })],
    ['policy expired', () => saveHost({ ...origHost, policyExpiresAt: f.now - 1 })],
    ['member disabled', () => { saveHost(origHost); saveMember(JSON.stringify({ accountId: alice.accountId, status: 'disabled', membershipEpoch: 1 })); }],
  ];
  for (const [label, mutate] of cases) {
    saveHost(origHost);
    saveMember(origMember);
    mutate();
    const projected = readHost();
    assert.equal(projected.revoked, true, label);
    assert.equal(projected.nextAction, 'restore-authorization', label);
    // Stored SQLite row must never be mutated by reads.
    assert.equal(rawRow().revoked, false, `${label}: stored revoked`);
    assert.equal(rawRow().nextAction, 'none', `${label}: stored nextAction`);
  }

  saveHost(origHost);
  saveMember(origMember);
  assert.equal(readHost().revoked, false);
  assert.equal(readHost().nextAction, 'none');
});
