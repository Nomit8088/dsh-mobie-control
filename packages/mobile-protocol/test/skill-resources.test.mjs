import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { test } from 'node:test';
import * as p from '../src/index.ts';
import { newKey, trustKey, trustKeyset, verifyRaw } from './trust-fixtures.mjs';

const id = kind => `${kind}_${'a'.repeat(32)}`;
const accountId = `acc_${'A'.repeat(22)}`;
const host = { targetKind: 'host', targetId: id('h'), accountId };
const node = { targetKind: 'node', targetId: id('bn'), accountId, botId: 'demo', spaceId: id('space') };
const skillId = id('skill'), releaseId = id('release'), candidateId = id('candidate'), uploadId = id('upload');
const deliveryId = id('delivery'), confirmationId = id('confirmation'), operationId = id('operation');
const digest = '1'.repeat(64), manifestDigest = '2'.repeat(64), bundleDigest = '3'.repeat(64), treeDigest = '4'.repeat(64);
const metadata = { slug: 'demo', name: 'Demo', description: 'example' };
const newSkill = { ...metadata, ownerKind: 'personal', ownerId: accountId, targets: [host] };
const files = ['SKILL.md', 'manifest.yaml', 'templates/example.md'].map(path => ({ path, bytes: 5, digest }));
const manifest = { ...metadata, schema: 1, version: '1.0.0', executors: ['dsh'], requiredConnectors: ['dsh'],
  requiresSkills: [skillId], resources: ['project.root'], platforms: ['windows', 'darwin'], modelInvocable: false, files };
const write = { operationId, expectedRevision: 0 };
const requests = {
  list: { limit: 50 }, diff: { skillId, fromId: releaseId, toId: candidateId },
  begin: { ...write, newSkill, totalBytes: 15, bundleDigest },
  upload: { operationId, uploadId, offset: 0, chunk: 'YQ', chunkDigest: digest },
  candidate: { ...write, uploadId, manifest, manifestDigest },
  preview: { ...write, action: 'publish', change: { candidateId } },
  review: { ...write, action: 'publish', candidateId, changeDigest: digest, confirmationId },
  configure: { ...write, skillId, grants: [{ subjectId: accountId, role: 'use', allowFork: false }], targets: [node], publishMode: 'confirm', changeDigest: digest },
  fork: { ...write, skillId, releaseId }, rollback: { ...write, skillId, releaseId, confirmationId },
  remove: { ...write, skillId, mode: 'local', targetId: host.targetId, confirmationId },
  restore: { ...write, skillId, mode: 'retire', confirmationId },
  track: { ...write, skillId, upstreamReleaseId: releaseId, decision: 'ignore', confirmationId },
  plan: { targetId: host.targetId, sinceRevision: 0 }, download: { deliveryId, releaseId, offset: 0, length: 1 },
  report: { operationId, deliveryId, desiredRevision: 2, releaseId, state: 'applied', observedDigest: treeDigest },
  status: { method: 'report', operationId },
};

test('resources/v1 requires both peers and an exact method on the authenticated channel', () => {
  const caps = ['resources/v1'];
  assert.equal(p.supportsSkillResources(caps, caps), true);
  for (const old of [undefined, [], ['bot/v1/skills'], ['resources/v10'], 'resources/v1']) {
    assert.equal(p.supportsSkillResources(old, caps), false);
    assert.equal(p.supportsSkillResources(caps, old), false);
  }
  const management = 'list diff begin upload candidate preview review configure fork rollback remove restore track status';
  const methods = { host: 'begin upload candidate plan download report status', node: 'plan download report status', app: management, admin: management };
  for (const [channel, allowed] of Object.entries(methods)) {
    for (const [method, args] of Object.entries(requests)) {
      const value = method === 'status' && ['admin', 'app'].includes(channel) ? { operationId, method: 'review' }
        : method === 'plan' && channel === 'node' ? { ...args, targetId: node.targetId } : args;
      assert.equal(p.isSkillRequest(channel, method, value), allowed.split(' ').includes(method), `${channel}/${method}`);
      assert.equal(p.isSkillRequest(channel, method, { ...value, accountId }), false);
    }
  }
  assert.equal(p.isSkillRequest('node', 'plan', requests.plan), false);
  assert.equal(p.isSkillRequest('node', 'status', { method: 'review', operationId }), false);
  assert.equal(p.isSkillRequest('app', 'constructor', {}), false);
  for (const [channel, prefix, method] of [['host', 'bridge', 'plan'], ['node', 'bot-nodes', 'report'], ['app', 'app', 'review']]) {
    const path = `/api/v1/${prefix}/resources/skills/${method}`;
    assert.equal(p.skillMethodForPath(channel, path), method);
    for (const bad of [path + '/', path + '?x', path + '/..', path.replace(prefix, 'other')]) assert.equal(p.skillMethodForPath(channel, bad), null);
  }
  assert.equal(p.skillMethodForPath('node', '/api/v1/bot-nodes/resources/skills/review'), null);
  assert.deepEqual(p.parseBotSkillListArgs({ includePublic: false }), { includePublic: false });
  assert.equal(p.parseBotSkillListArgs({ resources: true }), null);
});

test('ownership, exact scope, canonical manifest paths, IDs and bounded chunks', () => {
  assert.ok(p.isSkillNew(newSkill));
  assert.ok(p.isSkillNew({ ...newSkill, ownerKind: 'builtin', ownerId: 'platform' }));
  for (const invalid of [{ ownerId: 'platform' }, { targets: [host, host] }, { targets: [{ ...node, spaceId: undefined }] },
    { targets: [{ ...host, botId: 'demo' }] }, { targets: [{ ...node, accountId: 'invalid' }] }]) assert.equal(p.isSkillNew({ ...newSkill, ...invalid }), false);
  for (const invalid of [{ files: files.toReversed() }, { files: [] }, { executors: ['both'] }, { requiresSkills: ['demo'] },
    { platforms: ['darwin', 'darwin'] }, { resources: ['/home'] }, { schema: 2 }, { root: '/tmp' }]) assert.equal(p.isSkillManifest({ ...manifest, ...invalid }), false);
  for (const path of ['../x', 'templates/../x', 'templates//x', 'templates/a\\b', 'templates/.git/x', 'templates/example.md', 'templates/example.MD', 'templates/example.md/x', 'templates/x:ads']) {
    const entries = [...files, { path, bytes: 1, digest }].sort((a, b) => a.path < b.path ? -1 : 1);
    assert.equal(p.isSkillManifest({ ...manifest, files: entries }), false, path);
  }
  assert.equal(p.isSkillRequest('host', 'begin', { ...requests.begin, skillId }), false);
  assert.equal(p.isSkillRequest('host', 'begin', { ...requests.begin, newSkill: { ...newSkill, targets: [node] } }), false);
  assert.equal(p.isSkillRequest('app', 'list', { limit: 51 }), false);
  for (const chunk of ['', 'YR', 'YQ==', 'A'.repeat(65536)]) assert.equal(p.isSkillRequest('host', 'upload', { ...requests.upload, chunk }), false);
  assert.ok(p.isSkillRequest('host', 'upload', { ...requests.upload, chunk: Buffer.alloc(p.SKILL_MAX_CHUNK_BYTES).toString('base64url') }));
  assert.equal(p.isSkillRequest('app', 'preview', { ...requests.preview, change: { candidateId, target: node } }), false);
  const { observedDigest, ...missing } = requests.report;
  assert.equal(p.isSkillRequest('host', 'report', missing), false);
  assert.equal(p.isSkillRequest('host', 'report', { ...missing, state: 'failed', error: '/local/secret' }), false);
  assert.equal(p.isSkillRequest('app', 'list', Object.defineProperty({}, 'limit', { get() { throw Error(); }, enumerable: true })), false);
});

test('explicit alias resolves exact transitive dependencies without enabling model or Bot access', () => {
  const aliasId = `skill_${'b'.repeat(32)}`, envId = `skill_${'c'.repeat(32)}`;
  const alias = { skillId: aliasId, manifest: { ...manifest, slug: 'grill-me', executors: ['dsh', 'bot'] } };
  const dependency = { skillId, manifest: { ...manifest, slug: 'grilling', modelInvocable: true, requiresSkills: [envId], requiredConnectors: ['cteam'] } };
  const env = { skillId: envId, manifest: { ...manifest, slug: 'cw-dev-env', modelInvocable: true, requiresSkills: [], resources: ['project.python'] } };
  const entries = [alias, dependency, env];
  const options = { executor: 'dsh', platform: 'darwin', invocation: 'user' };
  const resolve = (items, opts = {}) => p.resolveSkillDependencies(aliasId, items, { ...options, ...opts });
  assert.deepEqual(resolve(entries), { skillIds: [envId, skillId, aliasId], requiredConnectors: ['cteam', 'dsh'], resources: ['project.python', 'project.root'] });
  assert.equal(resolve(entries, { invocation: 'model' }), null);
  assert.equal(resolve(entries.map(e => ({ ...e, manifest: { ...e.manifest, executors: ['bot'] } })), { executor: 'bot' }), null);
  assert.equal(resolve([alias, dependency]), null);
  assert.equal(resolve([...entries, dependency]), null);
  for (const patch of [{ requiresSkills: [aliasId] }, { platforms: ['linux'] }, { executors: ['bot'] }, { slug: 'grilling' }]) {
    assert.equal(resolve([alias, dependency, { ...env, manifest: { ...env.manifest, ...patch } }]), null);
  }
});

test('status distinguishes unknown from an exact, method-bound write receipt', () => {
  const results = {
    begin: { uploadId, maxChunkBytes: p.SKILL_MAX_CHUNK_BYTES, expiresAt: 200 }, upload: { nextOffset: 8 },
    candidate: { skillId, candidateId, state: 'conflict' }, preview: { changeDigest: digest, diff: { files: [], scopeChanges: [] }, confirmationId, expiresAt: 300 },
    review: { releaseId, state: 'published' }, configure: {}, fork: { skillId, baseReleaseId: releaseId }, rollback: {},
    remove: { state: 'retired' }, report: {}, restore: { state: 'restored' }, track: { state: 'adopted', releaseId },
  };
  for (const [method, result] of Object.entries(results)) {
    const receipt = { method, operationId, parameterDigest: p.skillCanonicalDigest(requests[method]), result: { ...result, revision: 1 } };
    assert.ok(p.isSkillReceipt(receipt), method);
    assert.equal(p.isSkillReceipt({ ...receipt, result: { ...receipt.result, extra: true } }), false);
    assert.ok(p.isSkillStatus({ state: 'succeeded', receipt }, { method, operationId }));
    assert.equal(p.isSkillStatus({ state: 'succeeded', receipt }, { method, operationId: `operation_${'b'.repeat(32)}` }), false);
    assert.equal(p.isSkillStatus({ state: 'unknown', receipt }, { method, operationId }), false);
  }
  assert.ok(p.isSkillStatus({ state: 'unknown' }, requests.status));
  assert.equal(p.isSkillStatus({ state: 'succeeded' }, requests.status), false);
  assert.equal(p.isSkillStatus({ state: 'failed', error: 'revision/conflict' }, requests.status), true);
  assert.equal(p.isSkillStatus({ state: 'failed', error: 'opaque private detail' }, requests.status), false);
});

const issuer = 'test-platform', time = { now: 100, lastTrustedNow: 99, trusted: true };
const artifact = { skillId, releaseId, manifestDigest, bundleDigest, treeDigest, bytes: 15 };
const release = { ...artifact, version: '1.0.0', createdAt: 10 };
function fixture(domain) {
  const key = newKey();
  const context = { issuer, time, verify: verifyRaw, keyset: trustKeyset(issuer, [trustKey(key.publicKey, { domain })]) };
  return { context, signed(purpose, payload) {
    const unsigned = { schemaVersion: 1, issuer, purpose, kid: key.kid, payload };
    return { ...unsigned, signature: sign(null, p.skillSigningBytes(unsigned), key.privateKey).toString('base64url') };
  } };
}

test('release evidence does not authorize delivery and old domain keys cannot sign new purposes', () => {
  const { signed, context } = fixture('dsh');
  const evidence = signed('skill-release', release);
  assert.deepEqual(p.verifySkillRelease(evidence, context), { ok: true, value: release });
  assert.equal(p.verifySkillRelease({ ...evidence, payload: { ...release, bytes: 16 } }, context).ok, false);
  context.keyset.keys[0].purposes = ['host-policy'];
  assert.equal(p.verifySkillRelease(evidence, context).error, 'auth/purpose');
});

for (const [target, domain, purpose] of [[host, 'dsh', 'host-skill-delivery'], [node, 'bot', 'bot-skill-delivery']]) {
  test(`${domain} permit binds target, scope, epoch, policy, revision, content and trusted expiry`, () => {
    const { signed, context } = fixture(domain);
    const binding = { target, grantEpoch: 1, policyRevision: 3 };
    const ctx = { ...context, ...binding };
    const base = { ...binding, skillId, deliveryId, desiredRevision: 2, issuedAt: 90, expiresAt: 110 };
    const payload = { ...base, ...artifact, action: 'install' };
    const permit = signed(purpose, payload);
    assert.deepEqual(p.verifySkillDelivery(permit, ctx), { ok: true, value: payload });
    assert.ok(p.verifySkillDelivery(signed(purpose, { ...base, action: 'remove' }), ctx).ok);
    assert.equal(p.verifySkillDelivery(permit, { ...ctx, time: { ...time, now: 110 } }).error, 'auth/expired');
    for (const patch of [{ target: { ...target, accountId: `acc_${'Q'.repeat(22)}` } }, { grantEpoch: 2 }, { policyRevision: 4 },
      { target: { ...target, targetId: target.targetId.replaceAll('a', 'b') } }, { issuer: 'other' }, { time: { ...time, trusted: false } }]) {
      assert.equal(p.verifySkillDelivery(permit, { ...ctx, ...patch }).ok, false);
    }
    for (const patch of [{ desiredRevision: 3 }, { treeDigest: digest }, { action: 'rollback' }, { extra: 1 }]) {
      assert.equal(p.verifySkillDelivery({ ...permit, payload: { ...payload, ...patch } }, ctx).ok, false);
    }
    for (const patch of [{ kid: digest }, { signature: 'A'.repeat(86) }, { issuer: 'other' },
      { purpose: domain === 'bot' ? 'host-skill-delivery' : 'bot-skill-delivery' }]) {
      assert.equal(p.verifySkillDelivery({ ...permit, ...patch },ctx).ok,false);
    }
    if (domain === 'bot') for (const patch of [{ botId: 'another' }, { spaceId: `space_${'b'.repeat(32)}` }]) {
      assert.equal(p.verifySkillDelivery(permit,{ ...ctx,target:{ ...target,...patch } }).ok,false);
    }
    const wrong = fixture(domain === 'bot' ? 'dsh' : 'bot');
    assert.equal(p.verifySkillDelivery(wrong.signed(purpose, payload), { ...wrong.context, ...binding }).error, 'auth/purpose');
    assert.equal(p.verifySkillDelivery(signed('skill-release', release), ctx).ok, false);
    assert.ok(p.matchesSkillReport(requests.report, payload));
    for (const patch of [{ desiredRevision: 3 }, { observedDigest: digest }, { releaseId: id('release').replace(/a+$/, 'b'.repeat(32)) }]) {
      assert.equal(p.matchesSkillReport({ ...requests.report, ...patch }, payload), false);
    }
  });
}

test('resource plan page and admin path stay bounded and exact', () => {
  assert.equal(p.skillMethodForPath('admin', '/api/v1/admin/resources/skills/review'), 'review');
  assert.equal(p.skillMethodForPath('admin', '/api/v1/admin/resources/skills/download'), null);
  for (const limit of [0,1,20,21,1.5]) assert.equal(p.isSkillRequest('host','plan',{ ...requests.plan, limit }), [1,20].includes(limit));
});

test('lifecycle previews and confirmations are exact; P1-E fields stay valid and new diff parts are optional', () => {
  const preview = action => change => p.isSkillRequest('app', 'preview', { ...write, action, change });
  assert.ok(preview('remove')({ skillId, mode: 'local', targetId: node.targetId }));
  assert.ok(preview('restore')({ skillId, mode: 'retire' }));
  assert.ok(preview('track')({ skillId, upstreamReleaseId: releaseId, decision: 'adopt' }));
  assert.ok(preview('rollback')({ skillId, releaseId }));
  for (const [action, change] of [['remove', { skillId, mode: 'retire', targetId: host.targetId }], ['restore', { skillId, mode: 'local' }],
    ['track', { skillId, upstreamReleaseId: candidateId, decision: 'adopt' }], ['track', { skillId, upstreamReleaseId: releaseId, decision: 'merge' }],
    ['rollback', { skillId, releaseId: candidateId }], ['fork', { skillId, releaseId }]]) assert.equal(preview(action)(change), false, action);
  for (const method of ['rollback', 'remove', 'restore', 'track']) {
    const { confirmationId: _, ...missing } = requests[method];
    assert.equal(p.isSkillRequest('admin', method, missing), false, method);
    assert.equal(p.isSkillRequest('host', method, requests[method]), false, method);
    assert.equal(p.isSkillRequest('node', method, requests[method]), false, method);
  }
  const files = [{ path: 'SKILL.md', change: 'modified' }];
  const threeWay = { baseId: releaseId, theirsId: releaseId, oursId: candidateId, theirs: files, ours: [] };
  const receipt = diff => ({ method: 'preview', operationId, parameterDigest: digest,
    result: { revision: 1, changeDigest: digest, diff, confirmationId, expiresAt: 3 } });
  assert.ok(p.isSkillReceipt(receipt({ files: [], scopeChanges: [] })));
  assert.ok(p.isSkillReceipt(receipt({ files: [], scopeChanges: [], threeWay })));
  assert.ok(p.isSkillReceipt(receipt({ files: [], scopeChanges: [], threeWay: { ...threeWay, baseId: undefined } })) === false);
  const { baseId, ...firstImport } = threeWay;
  assert.ok(p.isSkillReceipt(receipt({ files: [], scopeChanges: [], threeWay: firstImport })));
  assert.equal(p.isSkillReceipt(receipt({ files: [], scopeChanges: [], threeWay: { ...threeWay, theirs: [{ path: '../x', change: 'added' }] } })), false);
  assert.equal(p.isSkillReceipt({ ...receipt({ files: [], scopeChanges: [] }), method: 'track', result: { revision: 1, state: 'ignored', releaseId } }), false);
  // Removal reports never carry a release. An install report never claims removal.
  const removal = { target: host, grantEpoch: 1, policyRevision: 3, skillId, deliveryId, desiredRevision: 4, issuedAt: 90, expiresAt: 110, action: 'remove' };
  assert.ok(p.matchesSkillReport({ operationId, deliveryId, desiredRevision: 4, state: 'removed' }, removal));
  assert.equal(p.matchesSkillReport({ operationId, deliveryId, desiredRevision: 4, state: 'applied', releaseId, observedDigest: treeDigest }, removal), false);
  assert.equal(p.matchesSkillReport({ operationId, deliveryId, desiredRevision: 4, state: 'removed' }, { ...removal, ...artifact, action: 'rollback' }), false);
});

test('list summaries and write results are exact, bounded and method-bound', () => {
  const upstreamId = id('skill').replace(/a+$/, 'c'.repeat(32));
  const summary = { ...metadata, skillId, ownerKind: 'personal', ownerId: accountId, revision: 7, publishMode: 'confirm', role: 'maintain',
    currentReleaseId: releaseId, currentVersion: '1.0.0', upstreamId, baseReleaseId: releaseId,
    grants: [{ subjectId: accountId, role: 'use', allowFork: true }], targets: [host, node],
    installs: [{ target: host, desiredReleaseId: releaseId, desiredVersion: '1.0.0', desiredRevision: 3, state: 'applied', action: 'install',
      appliedReleaseId: releaseId, appliedVersion: '1.0.0', appliedRevision: 3, observedDigest: treeDigest },
    { target: node, desiredRevision: 4, state: 'revoked', action: 'remove' }, { target: node, desiredRevision: 5, state: 'conflict' },
    { target: host, desiredRevision: 6, state: 'failed', error: 'install-failed' }],
    retiredRevision: 9, canFork: false, releases: [{ releaseId, version: '1.0.0', createdAt: 10 }],
    upstream: { state: 'available', releaseId, version: '1.1.0', modified: true },
    removals: [{ mode: 'local', target: host, revision: 8, removedAt: 20, restoredAt: 30, restoreRevision: 9 }, { mode: 'retire', revision: 9, removedAt: 40 }],
    candidates: [{ candidateId, state: 'conflict', version: '1.2.0', baseReleaseId: releaseId }] };
  const page = { items: [summary], nextCursor: 'abc_DEF-1' };
  assert.ok(p.isSkillSummary(summary));
  assert.ok(p.isSkillListResponse(page));
  assert.ok(p.isSkillListResponse({ items: [] }));
  const builtin = { ...metadata, skillId, ownerKind: 'builtin', ownerId: 'platform', revision: 1, publishMode: 'auto' };
  assert.ok(p.isSkillListResponse({ items: [builtin, { ...builtin, skillId: upstreamId, upstream: { state: 'unavailable', modified: false } }] }));
  const other = n => `skill_${n.toString(16).padStart(32, '0')}`;
  assert.ok(p.isSkillListResponse({ items: Array.from({ length: 50 }, (_, n) => ({ ...builtin, skillId: other(n) })) }));
  assert.equal(p.isSkillListResponse({ items: Array.from({ length: 51 }, (_, n) => ({ ...builtin, skillId: other(n) })) }), false);
  assert.equal(p.isSkillListResponse({ items: [builtin, builtin] }), false, 'duplicate skill');
  for (const nextCursor of ['', 'a/b', 'x'.repeat(513), 1]) assert.equal(p.isSkillListResponse({ items: [], nextCursor }), false, String(nextCursor));
  assert.equal(p.isSkillListResponse({ items: [], extra: true }), false);
  assert.equal(p.isSkillListResponse({ items: [], nextCursor: undefined }), false);
  for (const patch of [{ extra: true }, { ownerKind: 'team' }, { ownerId: 'someone' }, { revision: -1 }, { publishMode: 'manual' },
    { role: 'owner' }, { canFork: 1 }, { currentReleaseId: candidateId }, { upstreamId: releaseId },
    { installs: [{ ...summary.installs[0], state: 'installed' }] }, { installs: [{ ...summary.installs[1], extra: 1 }] },
    { installs: [{ target: host, state: 'pending' }] }, { installs: [{ ...summary.installs[3], error: '/private/path' }] },
    { installs: Array(501).fill(summary.installs[2]) }, { targets: [host, host] }, { grants: [...summary.grants, ...summary.grants] },
    { releases: Array.from({ length: 51 }, (_, n) => ({ releaseId: `release_${n.toString(16).padStart(32, '0')}`, version: '1', createdAt: n })) },
    { removals: [{ mode: 'purge', revision: 1, removedAt: 1 }] }, { removals: [{ mode: 'local', revision: 1 }] },
    { removals: Array(51).fill(summary.removals[1]) }, { upstream: { state: 'unavailable', modified: false, releaseId } },
    { upstream: { state: 'current', releaseId, modified: false } }, { candidates: [{ candidateId, state: 'published', version: '1' }] },
    { candidates: [summary.candidates[0], summary.candidates[0]] }]) {
    assert.equal(p.isSkillSummary({ ...summary, ...patch }), false, JSON.stringify(patch).slice(0, 80));
    assert.equal(p.isSkillListResponse({ items: [{ ...summary, ...patch }] }), false);
  }
  const { slug: _, ...noSlug } = summary;
  assert.equal(p.isSkillSummary(noSlug), false);
  assert.equal(p.isSkillListResponse({ items: [Object.defineProperty({ ...builtin }, 'name', { get: () => 'Demo', enumerable: true })] }), false);

  const results = {
    begin: [{ uploadId, maxChunkBytes: p.SKILL_MAX_CHUNK_BYTES, expiresAt: 200 }, { uploadId, maxChunkBytes: p.SKILL_MAX_CHUNK_BYTES + 1, expiresAt: 200 }],
    upload: [{ nextOffset: 8 }, { nextOffset: 0 }],
    candidate: [{ skillId, candidateId, state: 'published', releaseId }, { skillId, candidateId, state: 'pending', releaseId }],
    preview: [{ changeDigest: digest, diff: { files: [], scopeChanges: ['grants'] }, confirmationId, expiresAt: 300 }, { changeDigest: digest, diff: { files: [] }, confirmationId, expiresAt: 300 }],
    review: [{ state: 'rejected' }, { state: 'published' }],
    configure: [{}, { state: 'configured' }],
    fork: [{ skillId, baseReleaseId: releaseId }, { skillId, baseReleaseId: candidateId }],
    rollback: [{}, { releaseId }],
    remove: [{ state: 'uninstalled' }, { state: 'restored' }],
    restore: [{ state: 'restored' }, { state: 'retired' }],
    track: [{ state: 'adopted' }, { state: 'ignored', releaseId }],
    report: [{}, { state: 'applied' }],
  };
  for (const [method, [good, bad]] of Object.entries(results)) {
    assert.ok(p.isSkillWriteResult(method, { ...good, revision: 1 }), method);
    assert.equal(p.isSkillWriteResult(method, { ...bad, revision: 1 }), false, `${method} bad`);
    assert.equal(p.isSkillWriteResult(method, good), false, `${method} without revision`);
    assert.equal(p.isSkillWriteResult(method, { ...good, revision: 1, extra: true }), false, `${method} extra`);
    assert.equal(p.isSkillWriteResult(method, null), false);
    for (const [other, [result]] of Object.entries(results)) {
      if (JSON.stringify(result) !== JSON.stringify(good)) assert.equal(p.isSkillWriteResult(other, { ...good, revision: 1 }), false, `${method} as ${other}`);
    }
  }
  for (const method of ['list', 'diff', 'plan', 'download', 'status', 'constructor', 'toString']) {
    assert.equal(p.isSkillWriteResult(method, { revision: 1 }), false, method);
  }
});
