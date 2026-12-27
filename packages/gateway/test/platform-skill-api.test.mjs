import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import {
  BOT_NODE_IDENTITY_HEADER, BOT_NODE_PROOF_HEADER, CAP_RESOURCES_V1, PLATFORM_BOT_NODE_CHALLENGES_PATH,
  SKILL_MAX_CHUNK_BYTES, isSkillStatus, platformCanonicalJson, verifySkillDelivery, verifySkillRelease,
} from '@dsh-mobile/protocol';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { platformId, sha256 } from '../src/platform-common.ts';
import { verifyEd25519 } from '../src/platform-signing.ts';
import { packSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';
import { candidate, cap, fixture, key, ok, operationId, path } from './skill-https-fixture.mjs';


test('HTTPS host upload uses fresh proofs, preserves receipts and rechecks the pinned key', async t => {
  const { root, hostId, accountId, prepare, control, api } = await fixture(t);
  const dir = join(root, 'bundle');
  mkdirSync(dir);
  const metadata = { name: 'review-commit', slug: 'review-commit', description: 'fixture' };
  writeFileSync(join(dir, 'SKILL.md'), '# Fixture\n'.repeat(3000));
  writeFileSync(join(dir, 'manifest.yaml'), JSON.stringify({ ...metadata, schema: 1, version: '1.0.0', executors: ['dsh'], platforms: ['darwin'],
    requiredConnectors: [], requiresSkills: [], resources: [], modelInvocable: false }));
  const bytes = await packSkillBundle(dir);
  const { manifest, manifestDigest, bundleDigest } = verifySkillBundle(bytes);
  const begin = { operationId: operationId(), expectedRevision: 0, totalBytes: bytes.length, bundleDigest,
    newSkill: { ...metadata, ownerKind: 'personal', ownerId: accountId, targets: [{ targetKind: 'host', targetId: hostId, accountId }] } };
  const send = await prepare('bridge', 'begin', begin);
  assert.equal((await send({ cookie: 'mixed=1' })).status, 400);
  assert.equal((await send({}, { ...begin, totalBytes: 1 })).status, 401);
  const started = ok(await send());
  assert.deepEqual(JSON.parse((await send()).text), { error: 'auth/replay' });
  const call = async (method, body) => ok(await (await prepare('bridge', method, body))());
  assert.deepEqual(await call('begin', begin), started);
  const { uploadId } = started;
  assert.equal(started.maxChunkBytes, SKILL_MAX_CHUNK_BYTES);
  assert.ok(bytes.length > started.maxChunkBytes);
  for (let offset = 0; offset < bytes.length; offset += started.maxChunkBytes) {
    const part = bytes.subarray(offset, offset + started.maxChunkBytes);
    const body = { operationId: operationId(), uploadId, offset, chunk: part.toString('base64url'), chunkDigest: sha256(part) };
    assert.ok(Buffer.byteLength(platformCanonicalJson(body)) <= 65536);
    const chunk = await call('upload', body);
    assert.equal(chunk.nextOffset, offset + part.length);
  }
  const candidate = { operationId: operationId(), expectedRevision: started.revision, uploadId, manifest, manifestDigest };
  const result = await call('candidate', candidate);
  assert.equal(result.state, 'pending');
  const query = { method: 'candidate', operationId: candidate.operationId };
  const status = await call('status', query);
  assert.ok(isSkillStatus(status, query));
  assert.deepEqual(status.receipt.result, result);
  const pending = await prepare('bridge', 'status', query);
  const replacement = key();
  // Rotate only after successful proof consumption, just before the service's transaction.
  const execute = api.skillUploads.execute.bind(api.skillUploads);
  const dispatch = t.mock.method(api.skillUploads, 'execute', (...args) => {
    t.mock.method(control, 'hostShareKey', () => ({ publicKey: replacement.publicKey, keyFingerprint: replacement.fingerprint }));
    return execute(...args);
  });
  assert.equal((await pending()).status, 401);
  assert.equal(dispatch.mock.callCount(), 1);
});

test('HTTPS skill endpoints separate approved App, admin, host and node identities', async t => {
  const { accountId, admin, post, prepare, registrationId, control } = await fixture(t);
  const begin = { operationId: operationId(), expectedRevision: 0, totalBytes: 1, bundleDigest: sha256('x'),
    newSkill: { name: 'fixture', slug: 'fixture', description: 'fixture', ownerId: accountId, ownerKind: 'personal', targets: [] } };
  const app = await prepare('app', 'begin', begin);
  assert.equal((await app({ cookie: admin.cookie })).status, 401);
  assert.equal((await app({ 'x-bot-node-proof': 'mixed' })).status, 400);
  assert.ok(ok(await app()).uploadId);
  const pending = await prepare('app', 'status', { method: 'begin', operationId: begin.operationId });
  control.submit(accountId, { type: 'registration.status.set', payload: { registrationId, status: 'revoked' },
    operationId: platformId('op_'), expectedRevision: 1 });
  assert.equal((await pending()).status, 403);
  const url = path('admin', 'begin');
  const builtin = { ...begin, operationId: operationId(), newSkill: { ...begin.newSkill, ownerKind: 'builtin', ownerId: 'platform' } };
  for (const extra of [{ origin: 'https://other.example.com' }, { 'x-csrf-token': 'wrong' }, { authorization: 'Bearer mixed' }]) {
    assert.equal((await post(url, builtin, { ...admin, ...extra })).status, 403);
  }
  assert.equal((await post(url, builtin, { ...admin, [cap]: 'resources/v2' })).status, 400);
  assert.equal((await post(url, builtin, { ...admin, 'x-platform-proof': 'mixed' })).status, 400);
  assert.equal((await post(url, { padding: 'x'.repeat(65536) }, admin)).status, 413);
  assert.ok(ok(await post(url, builtin, admin)).uploadId);
  assert.equal((await post(path('bridge', 'begin'), begin, admin)).status, 401);
  assert.equal((await post(path('bot-nodes', 'begin'), begin)).status, 404);
  assert.equal((await post(path('bridge', 'review'), {})).status, 404);
});

test('HTTPS node challenges require capability, approved key and unmixed proof bound to the exact request', async t => {
  const { post, nodeTarget, prepareNode, store, admin, api } = await fixture(t, true);
  const nodeId = nodeTarget.targetId;
  const plan = { targetId: nodeId, sinceRevision: 0 };
  const challenge = { nodeId, publicKey: null, path: path('bot-nodes', 'plan'), bodyDigest: sha256(platformCanonicalJson(plan)) };
  for (const headers of [{ [cap]: 'resources/v2' }, { 'x-platform-identity': 'mixed' }, { [BOT_NODE_PROOF_HEADER]: 'mixed' }]) {
    assert.equal((await post(PLATFORM_BOT_NODE_CHALLENGES_PATH, challenge, headers)).status, 400);
  }
  const send = await prepareNode('plan', plan);
  for (const headers of [{ [cap]: 'resources/v2' }, { 'x-platform-proof': 'mixed' }, { 'x-platform-poll': 'mixed' }]) {
    assert.equal((await send(headers)).status, 400);
  }
  assert.equal((await send(admin)).status, 401);
  assert.equal((await send({ authorization: 'Bearer mixed' })).status, 401);
  assert.equal((await send({}, { ...plan, sinceRevision: 1 })).status, 401);
  assert.deepEqual(ok(await send()).signedChanges, []);
  assert.deepEqual(JSON.parse((await send()).text), { error: 'auth/replay' });
  const pending = await prepareNode('plan', plan);
  const rotating = await prepareNode('plan', plan);
  const pinned = store.db.prepare('SELECT public_key,key_fingerprint FROM platform_bot_nodes WHERE node_id=?').get(nodeId);
  const execute = api.skillUploads.execute.bind(api.skillUploads);
  t.mock.method(api.skillUploads, 'execute', (...args) => {
    const replacement = key();
    store.db.prepare('UPDATE platform_bot_nodes SET public_key=?,key_fingerprint=? WHERE node_id=?')
      .run(replacement.publicKey, replacement.fingerprint, nodeId);
    return execute(...args);
  }, { times: 1 });
  assert.equal((await rotating()).status, 401);
  store.db.prepare(`UPDATE platform_bot_nodes SET status='disabled',public_key=?,key_fingerprint=? WHERE node_id=?`)
    .run(pinned.public_key, pinned.key_fingerprint, nodeId);
  assert.equal((await pending()).status, 401);
  assert.equal((await post(PLATFORM_BOT_NODE_CHALLENGES_PATH, challenge)).status, 401);
});

test('HTTPS admin maintains builtins without granting the phone administrative rights', async t => {
  const { root, app, admin, post } = await fixture(t);
  const manage = (method, data) => post(path('admin', method), data, admin);
  const { skillId, candidateId, revision } = await candidate(root, manage, { ownerKind: 'builtin', ownerId: 'platform', targets: [] });
  const preview = { operationId: operationId(), expectedRevision: revision, action: 'publish', change: { candidateId } };
  assert.equal((await app('preview', preview)).status, 403);
  const { changeDigest, confirmationId } = ok(await manage('preview', preview));
  const review = { operationId: operationId(), expectedRevision: revision, candidateId, action: 'publish', changeDigest, confirmationId };
  assert.equal((await app('review', review)).status, 403);
  const published = ok(await manage('review', review));
  assert.equal(published.state, 'published');
  const query = { method: 'review', operationId: review.operationId };
  assert.deepEqual(ok(await manage('status', query)).receipt.result, published);
  assert.equal(ok(await manage('list', { ownerKind: 'builtin' })).items[0].skillId, skillId);
  assert.deepEqual(ok(await app('list', { ownerKind: 'builtin' })).items, []);
});

test('HTTPS phone publishes to two hosts and one Bot, recipients verify each release and stop on revocation', async t => {
  const { root, accountId, app, admin, post, targets, nodeTarget, endpoint, signing, store } = await fixture(t, true);
  const [first, second] = targets;
  const recipients = [...targets, nodeTarget];
  const { skillId, candidateId, revision, bytes, manifestDigest, bundleDigest, treeDigest } = await candidate(root, app,
    { ownerKind: 'personal', ownerId: accountId, targets: recipients }, 'cw-design');
  const plan = target => ({ targetId: target.targetId, sinceRevision: 0, limit: 1 });
  assert.deepEqual(ok(await endpoint(first, 'plan', plan(first))).signedChanges, []);
  const preview = { action: 'publish', change: { candidateId }, operationId: operationId(), expectedRevision: revision };
  assert.deepEqual(ok(await post(path('admin', 'list'), {}, admin)).items, []);
  assert.equal((await post(path('admin', 'preview'), preview, admin)).status, 403);
  const { changeDigest, confirmationId } = ok(await app('preview', preview));
  const review = { action: 'publish', candidateId, operationId: operationId(), expectedRevision: revision, changeDigest, confirmationId };
  const published = ok(await app('review', review));
  assert.equal(published.state, 'published');
  assert.deepEqual(ok(await app('review', review)), published);
  const { releaseId } = published;
  assert.equal(ok(await app('list', { ownerKind: 'personal' })).items[0].currentReleaseId, releaseId);
  assert.deepEqual(ok(await app('diff', { skillId, fromId: candidateId, toId: releaseId })).files, []);
  const extra = await candidate(root, app, { ownerKind: 'personal', ownerId: accountId, targets: [second, nodeTarget] }, 'extra');
  const confirm = ok(await app('preview', { ...preview, change: { candidateId: extra.candidateId }, operationId: operationId(),
    expectedRevision: extra.revision }));
  const more = ok(await app('review', { action: 'publish', candidateId: extra.candidateId, operationId: operationId(),
    expectedRevision: extra.revision, changeDigest: confirm.changeDigest, confirmationId: confirm.confirmationId }));
  assert.equal((await endpoint(first, 'plan', plan(second))).status, 403);
  assert.equal((await endpoint(first, 'plan', { ...plan(first), limit: 21 })).status, 400);
  assert.equal((await endpoint(nodeTarget, 'plan', { ...plan(nodeTarget), targetId: `bn_${'8'.repeat(32)}` })).status, 403);
  const deliveries = new Set();
  const pending = [];
  for (const target of recipients) {
    const page = ok(await endpoint(target, 'plan', plan(target)));
    assert.equal(page.hasMore, target !== first);
    assert.equal(page.signedChanges.length, 1);
    assert.equal(page.releases.length, 1);
    const now = Date.now();
    const context = { issuer: store.issuer, keyset: signing.trust.currentKeyset(), verify: verifyEd25519,
      time: { now, lastTrustedNow: now, trusted: true }, target, grantEpoch: 1, policyRevision: 1 };
    const release = verifySkillRelease(page.releases[0], context);
    assert.ok(release.ok);
    const signed = page.signedChanges[0];
    const delivery = verifySkillDelivery(signed, context);
    assert.ok(delivery.ok);
    const other = target === first ? second : target === second ? nodeTarget : first;
    assert.equal(verifySkillDelivery(signed, { ...context, target: other }).ok, false);
    const { deliveryId, desiredRevision } = delivery.value;
    deliveries.add(deliveryId);
    for (const [field, value] of Object.entries({ skillId, releaseId, bundleDigest, manifestDigest, treeDigest, bytes: bytes.length })) {
      assert.equal(release.value[field], value);
      assert.equal(delivery.value[field], value);
    }
    const request = { deliveryId, releaseId, offset: 0, length: SKILL_MAX_CHUNK_BYTES };
    assert.equal((await endpoint(other, 'download', request)).status, 403);
    const start = ok(await endpoint(target, 'download', request));
    assert.equal(start.eof, false);
    assert.equal(Buffer.from(start.bytes,'base64url').length,SKILL_MAX_CHUNK_BYTES);
    assert.deepEqual(ok(await endpoint(target,'download',request)),start);
    assert.equal((await endpoint(target,'download',{ ...request,length:SKILL_MAX_CHUNK_BYTES+1 })).status,400);
    assert.equal((await endpoint(target,'download',{ ...request,offset:bytes.length })).status,400);
    const next = { ...request, offset: SKILL_MAX_CHUNK_BYTES };
    const end = ok(await endpoint(target, 'download', next));
    assert.equal(end.eof, true);
    const downloaded = Buffer.concat([start, end].map(chunk => Buffer.from(chunk.bytes, 'base64url')));
    assert.deepEqual(downloaded, bytes);
    assert.equal(sha256(downloaded),delivery.value.bundleDigest);
    const report = { operationId: operationId(), deliveryId, desiredRevision, releaseId, state: 'applied',
      observedDigest: verifySkillBundle(downloaded).treeDigest };
    assert.equal((await endpoint(other, 'report', report)).status, 403);
    for (const patch of [{ observedDigest:sha256('bad') }, { desiredRevision:desiredRevision+1 }, { releaseId:more.releaseId }]) {
      assert.equal((await endpoint(target,'report',{ ...report,...patch })).status,409);
    }
    const receipt = ok(await endpoint(target, 'report', report));
    assert.deepEqual(ok(await endpoint(target, 'report', report)), receipt);
    const status = { method: 'report', operationId: report.operationId };
    assert.deepEqual(ok(await endpoint(target, 'status', status)).receipt.result, receipt);
    // P1-G: an applied delivery may be fetched again by its own target only (state loss recovery). Others stay refused.
    assert.deepEqual(ok(await endpoint(target, 'download', request)), start);
    assert.equal((await endpoint(other, 'download', request)).status, 403);
    // Cursor 0 re-offers the applied delivery; a later cursor does not.
    const again = ok(await endpoint(target, 'plan', { ...plan(target), limit: 20 }));
    assert.ok(again.signedChanges.some(change => change.payload.deliveryId === deliveryId));
    if (target === first) {
      assert.deepEqual(ok(await endpoint(target, 'plan', { ...plan(target), sinceRevision: page.nextRevision })).signedChanges, []);
      continue;
    }
    const nextPage = ok(await endpoint(target, 'plan', { ...plan(target), sinceRevision: page.nextRevision }));
    assert.equal(nextPage.hasMore, false);
    assert.ok(nextPage.nextRevision > page.nextRevision);
    // Verify the later page at receipt time, after the intervening download and report requests.
    const pendingDelivery = verifySkillDelivery(nextPage.signedChanges[0], { ...context, time: { ...context.time, now: Date.now() } });
    assert.ok(pendingDelivery.ok);
    assert.equal(pendingDelivery.value.releaseId, more.releaseId);
    const partial = { ...request, length: 32, deliveryId: pendingDelivery.value.deliveryId, releaseId: more.releaseId };
    assert.equal(ok(await endpoint(target, 'download', partial)).eof, false);
    pending.push({ target, partial, desiredRevision: pendingDelivery.value.desiredRevision });
  }
  assert.equal(deliveries.size, 3);
  const change = { skillId: extra.skillId, targets: [], grants: [], publishMode: 'confirm' };
  const config = ok(await app('preview', { operationId: operationId(), expectedRevision: more.revision, action: 'configure', change }));
  ok(await app('configure', { operationId: operationId(), expectedRevision: more.revision, ...change,
    confirmationId: config.confirmationId, changeDigest: config.changeDigest }));
  for (const { target, partial, desiredRevision } of pending) {
    assert.equal((await endpoint(target, 'download', { ...partial, offset: 32 })).status, 403);
    assert.equal((await endpoint(target, 'report', { operationId: operationId(), deliveryId: partial.deliveryId,
      releaseId: more.releaseId, desiredRevision, state: 'applied', observedDigest: extra.treeDigest })).status, 403);
    const page = ok(await endpoint(target, 'plan', { ...plan(target), limit: 20 }));
    // Only the applied cw-design install is re-offered from cursor 0. The untargeted skill sends removal only.
    assert.deepEqual(page.releases.map(release => release.payload.skillId), [skillId]);
    assert.ok(page.signedChanges.filter(change => change.payload.skillId === extra.skillId).every(change => change.payload.action === 'remove'));
  }
});
