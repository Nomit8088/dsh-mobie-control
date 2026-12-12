// P1-E cross-product acceptance, ISOLATED: no DSH profile, real skill root, service or credential is touched.
//
// Real: Gateway PlatformApi over HTTPS with a temporary certificate, SQLite, keys and random port; the Bridge
// PlatformPlane resource channel (fresh host-control proofs) and `startHostSkills`; the shared SkillConsumer;
// Bot Runtime projection, ledger and live permission checks. Simulated: the DSH SkillRegistry and agent list
// (the installed registry is exercised by the gated test in packages/dsh-mobile-bridge), and local host/node
// policy snapshots, which are set directly instead of being synchronized from the control plane.
// Skill names are synthetic fixture data. No same-name local skill is read.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CAP_RESOURCES_V1, parseHostPolicySnapshot, platformCanonicalJson,
} from '../../packages/mobile-protocol/src/index.ts';
import { packSkillBundle, verifySkillBundle } from '../../packages/mobile-protocol/src/skill-bundle.ts';
import { SkillConsumer } from '../../packages/mobile-protocol/src/skill-consumer.ts';
import { sha256 } from '../../packages/gateway/src/platform-common.ts';
import { verifyEd25519 } from '../../packages/gateway/src/platform-signing.ts';
import { fixture, hostname, key, ok, operationId, origin } from '../../packages/gateway/test/skill-https-fixture.mjs';
import { PlatformPlane } from '../../packages/dsh-mobile-bridge/src/platform-plane.ts';
import { startHostSkills } from '../../packages/dsh-mobile-bridge/src/platform-skills.ts';
import {
  BotLedger, BotManagedSkills, BotSkillManager, botManifestAllowed, botSkillAuthority, projectBotSkill,
} from '../../packages/bot-runtime/lib/index.js';

const big = 'synthetic design template line for chunk coverage\n'.repeat(1500);

/** Gateway client for one synthetic account: upload, update and approve releases through the App channel. */
function publisher(f) {
  const call = async (method, body) => ok(await f.app(method, body));
  const item = async skillId => (await call('list', {})).items.find(entry => entry.skillId === skillId);
  async function approve(skillId, candidateId, expectedRevision) {
    const preview = { operationId: operationId(), expectedRevision, action: 'publish', change: { candidateId } };
    const { changeDigest, confirmationId } = await call('preview', preview);
    const review = await call('review', { operationId: operationId(), expectedRevision, candidateId, action: 'publish', changeDigest, confirmationId });
    assert.equal(review.state, 'published');
    return { skillId, releaseId: review.releaseId };
  }
  return {
    call, item,
    async release(slug, { fields = {}, files = {}, body = `# ${slug}\n\nSynthetic fixture instructions.\n`, version = '1.0.0', targets, skillId } = {}) {
      const dir = mkdtempSync(join(f.root, `${slug}-`));
      writeFileSync(join(dir, 'SKILL.md'), body);
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(dir, name, '..'), { recursive: true });
        writeFileSync(join(dir, name), text);
      }
      writeFileSync(join(dir, 'manifest.yaml'), JSON.stringify({ name: slug, slug, description: 'Synthetic fixture', schema: 1, version,
        executors: ['bot', 'dsh'], platforms: ['darwin', 'linux', 'windows'], requiredConnectors: [], requiresSkills: [], resources: [],
        modelInvocable: true, ...fields }));
      const bytes = await packSkillBundle(dir);
      const { manifest, manifestDigest, bundleDigest } = verifySkillBundle(bytes);
      const current = skillId && await item(skillId);
      const started = await call('begin', { operationId: operationId(), expectedRevision: current ? current.revision : 0, totalBytes: bytes.length,
        bundleDigest, ...(skillId ? { skillId } : { newSkill: { slug, name: slug, description: 'Synthetic fixture', ownerKind: 'personal',
          ownerId: f.accountId, targets } }) });
      for (let offset = 0; offset < bytes.length; offset += started.maxChunkBytes) {
        const part = bytes.subarray(offset, offset + started.maxChunkBytes);
        await call('upload', { operationId: operationId(), uploadId: started.uploadId, offset, chunk: part.toString('base64url'), chunkDigest: sha256(part) });
      }
      const candidate = await call('candidate', { operationId: operationId(), expectedRevision: started.revision, uploadId: started.uploadId,
        manifest, manifestDigest, ...(current ? { baseReleaseId: current.currentReleaseId } : {}) });
      return { ...await approve(candidate.skillId, candidate.candidateId, candidate.revision), treeDigest: verifySkillBundle(bytes).treeDigest, bytes: bytes.length };
    },
    async retarget(skillId, targets) {
      const current = await item(skillId);
      const change = { skillId, targets, grants: [], publishMode: 'confirm' };
      const preview = await call('preview', { operationId: operationId(), expectedRevision: current.revision, action: 'configure', change });
      await call('configure', { operationId: operationId(), expectedRevision: current.revision, ...change,
        confirmationId: preview.confirmationId, changeDigest: preview.changeDigest });
    },
  };
}

/** Real TLS to the random port. Bridge's own transport only allows loopback HTTP for tests, so pin the fixture CA here. */
function transport(f, log) {
  return { origin, send(input) {
    log?.(input);
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: f.port, servername: hostname, ca: f.cert, agent: false, method: input.method, path: input.path,
        headers: { host: hostname, accept: 'application/json', ...(input.body ? { 'content-type': 'application/json' } : {}), ...input.headers } }, res => {
        let text = '';
        res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('error', reject)
          .on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
      });
      req.on('error', reject).end(input.body);
    });
  } };
}

/** In-memory stand-in for DSH's SkillRegistry contract used by HostSkillProvider. */
function registry() {
  let provider;
  const r = {
    fail: undefined,
    registerProvider(create) {
      provider = create({ invalidate() {}, signal: new AbortController().signal });
      return () => { provider = undefined; };
    },
    async snapshot(options) {
      if (r.fail === 'incomplete') return { complete: false, skills: [] };
      return { complete: true, skills: provider ? await provider.list(options) : [] };
    },
    async get(name, options = {}) {
      if (r.fail === 'throw') throw new Error('synthetic registry failure');
      const item = provider && (await provider.list(options)).find(entry => entry.name === name);
      return item && provider.get(item, options);
    },
  };
  return r;
}

/** One Bridge with the real resource channel. Only the locally applied policy and trust bootstrap are injected. */
function bridge(t, f, hostId, root = mkdtempSync(join(f.root, 'host-root-'))) {
  const host = f.hosts.get(hostId);
  const policy = { hostId, mode: 'exclusive', exclusiveOwnerAccountId: f.accountId, policyRevision: 1,
    members: [{ accountId: f.accountId, status: 'enabled', membershipEpoch: 1 }] };
  const calls = [];
  const plane = new PlatformPlane({ hostId, hostName: 'fixture', platformId: f.store.issuer, origin, dataDir: mkdtempSync(join(f.root, 'plane-')),
    transport: transport(f, input => calls.push(input.path)), dshVersion: 'test', bridgeVersion: 'test',
    hostIdentity: { publicKey: Buffer.from(host.publicKey, 'base64url'), privateKey: host.privateKey.export({ format: 'der', type: 'pkcs8' }) } });
  const state = { policy, skew: 0, keyset: () => f.signing.trust.currentKeyset() };
  plane.time = () => ({ trusted: true, now: Date.now() + state.skew, lastTrustedNow: 0 });
  plane.claim = { ownerId: f.accountId };
  plane.currentBusinessPolicy = () => state.policy && { policy: state.policy, checkedAt: Date.now() };
  t.after(() => plane.stop());
  const agents = [];
  const skills = registry();
  const ctx = { get: name => name === 'agents' ? { list: () => state.agents?.() ?? agents } : name === 'skills' ? skills : undefined };
  const channel = plane.skillChannel();
  const wrapped = { skillChannel: () => ({ ...channel,
    request: (method, data) => state.request ? state.request(method, data, channel.request) : channel.request(method, data),
    trust: () => ({ issuer: f.store.issuer, keyset: state.keyset(), time: plane.time(), verify: verifyEd25519 }) }) };
  const warnings = [];
  let running;
  const start = () => {
    running = startHostSkills(ctx, wrapped, root, () => warnings.push('warn'));
    t.after(() => running());
    return running;
  };
  start();
  return { state, ctx, skills, agents, calls, root, warnings, start, get h() { return running; },
    downloads: () => calls.filter(path => path.endsWith('/download')).length };
}

function renewHostPolicy(f, hostId, revision) {
  const now = Date.now();
  f.store.transaction(() => {
    const row = f.store.db.prepare('SELECT entity FROM platform_control_hosts WHERE host_id=?').get(hostId);
    const entity = JSON.parse(row.entity);
    f.store.db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(platformCanonicalJson({ ...entity,
      desiredRevision: revision, appliedRevision: revision, policyIssuedAt: now, policyExpiresAt: now + 900000 }), hostId);
    const snapshot = parseHostPolicySnapshot({ schemaVersion: 1, hostId, policyRevision: revision, mode: 'exclusive', hostEpoch: 1,
      hostStatus: 'enabled', hostApproval: 'approved', exclusiveOwnerAccountId: f.accountId, issuedAt: now, expiresAt: now + 900000,
      members: [{ accountId: f.accountId, status: 'enabled', membershipEpoch: 1 }], phoneGrants: [], subjectEpochs: [],
      revokedLoginSessions: [], fixedOwnerDomainId: sha256(hostId) });
    f.store.db.prepare('INSERT INTO platform_control_policies(host_id,revision,body) VALUES (?,?,?)').run(hostId, revision, platformCanonicalJson(snapshot));
  });
}

const installs = async (p, skillId) => (await p.item(skillId)).installs;
const deliveryOf = async (p, skillId, targetId) => (await installs(p, skillId)).find(entry => entry.target.targetId === targetId);
async function deliveryId(f, skillId, targetId) {
  return f.store.db.prepare(`SELECT delivery_id FROM platform_skill_deliveries WHERE skill_id=? AND target_id=? ORDER BY revision DESC LIMIT 1`)
    .get(skillId, targetId).delivery_id;
}

/** Bot Runtime side: the exact SkillConsumer options BotPlatformSync builds, with real node proofs over HTTPS. */
function botNode(t, f, overrides = {}) {
  const root = mkdtempSync(join(f.root, 'bot-'));
  const space = { accountId: f.accountId, botId: f.nodeTarget.botId, spaceId: f.nodeTarget.spaceId, resources: [] };
  const live = { allowed: true, epoch: 1, connector: true, session: true };
  const admission = { nodeId: f.nodeTarget.targetId,
    managedSkillSpace: (accountId, botId) => accountId === space.accountId && botId === space.botId ? space : undefined,
    checkAccountBotAccess: () => ({ allowed: live.allowed, policy: { policyRevision: 1,
      grants: [{ accountId: space.accountId, botId: space.botId, status: 'enabled', grantEpoch: live.epoch }] } }) };
  const consumer = new SkillConsumer({ kind: 'node', targetId: f.nodeTarget.targetId, root,
    capabilities: () => [CAP_RESOURCES_V1],
    trust: () => ({ issuer: f.store.issuer, keyset: f.signing.trust.currentKeyset(), time: { trusted: true, now: Date.now(), lastTrustedNow: 0 }, verify: verifyEd25519 }),
    request: async (method, body) => {
      const res = await f.endpoint(f.nodeTarget, method, body);
      const parsed = JSON.parse(res.text);
      if (res.status !== 200) throw Object.assign(new Error(parsed.error), { code: parsed.error });
      return parsed;
    },
    authority: target => botSkillAuthority(admission, target),
    available: (_target, manifest) => botManifestAllowed(manifest),
    validate: skill => { try { projectBotSkill(skill); return true; } catch { return false; } },
    ...overrides });
  const ledger = new BotLedger(join(root, '..', `ledger-${Math.random()}.sqlite`));
  t.after(() => ledger.close());
  const managed = new BotManagedSkills(admission, ledger.skills, () => consumer.active());
  const skills = new BotSkillManager({ store: ledger.skills, managed });
  const ctx = { accountId: space.accountId, botId: space.botId, managedSkillSpaceId: space.spaceId, permissions: { connectors: true },
    managedAccess: () => live.session, managedConnector: () => live.connector, isConnectorAuthorized: () => live.connector };
  return { consumer, managed, skills, ctx, live, root };
}

test('one release reaches two hosts and one Bot with target-bound signatures, verified trees and exact reports', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const [first, second] = f.targets;
  const design = await p.release('cw-design', { targets: [first, second, f.nodeTarget], files: { 'templates/design.md': big } });
  assert.ok(design.bytes > 2 * 32 * 1024, 'fixture must need at least three chunks');
  const review = await p.release('review-commit', { targets: [first, f.nodeTarget] });

  const hosts = [bridge(t, f, first.targetId), bridge(t, f, second.targetId)];
  for (const host of hosts) await host.h.sync();
  for (const [index, host] of hosts.entries()) {
    const id = await deliveryId(f, design.skillId, f.targets[index].targetId);
    assert.equal(host.h.phase(id), 'done');
    const loaded = await host.skills.get('cw-design');
    assert.equal(loaded.content, '# cw-design\n\nSynthetic fixture instructions.\n');
    // The tree served to DSH is re-derived from disk and equals the signed tree digest.
    const tree = verifySkillBundle(await packSkillBundle(join(host.root, 'releases', id))).treeDigest;
    assert.equal(tree, design.treeDigest);
    assert.ok(host.downloads() >= 3);
    assert.deepEqual(host.warnings, []);
  }
  assert.equal((await hosts[1].skills.get('review-commit')), undefined, 'second host is not a target of review-commit');
  assert.ok(await hosts[0].skills.get('review-commit'));
  for (const target of [first, second]) {
    const install = await deliveryOf(p, design.skillId, target.targetId);
    assert.equal(install.state, 'applied');
    assert.equal(install.observedDigest, design.treeDigest);
  }

  // A consumer bound to host 2 receives host 1's envelopes: it ignores them instead of staging or reporting.
  const foreign = bridge(t, f, second.targetId);
  foreign.state.request = (method, data, real) => method === 'plan'
    ? f.endpoint(first, 'plan', { ...data, targetId: first.targetId }).then(res => JSON.parse(res.text)) : real(method, data);
  await foreign.h.sync();
  assert.equal(foreign.h.phase(await deliveryId(f, design.skillId, first.targetId)), undefined);
  assert.equal(await foreign.skills.get('cw-design'), undefined);

  const bot = botNode(t, f);
  await bot.consumer.sync();
  const listed = bot.managed.list(bot.ctx);
  assert.deepEqual(listed.map(item => [item.slug, item.available]).sort(), [['cw-design', true], ['review-commit', true]]);
  assert.match(bot.skills.readForTool(bot.ctx, [], design.skillId).content, /Synthetic fixture instructions/);
  assert.ok(!JSON.stringify(listed).includes(bot.root), 'no node path reaches the App');
  assert.equal((await deliveryOf(p, review.skillId, f.nodeTarget.targetId)).state, 'applied');

  // Routine policy renewal changes the revision. Installed skills stay authorized under the new permit.
  renewHostPolicy(f, first.targetId, 2);
  hosts[0].state.policy = { ...hosts[0].state.policy, policyRevision: 2 };
  assert.equal(await hosts[0].skills.get('cw-design'), undefined, 'old permit no longer matches the local policy');
  await hosts[0].h.sync();
  assert.ok(await hosts[0].skills.get('cw-design'));

  // Local revocation blocks reads immediately, before any directory cleanup or network round trip.
  hosts[0].state.policy = { ...hosts[0].state.policy, members: [{ accountId: f.accountId, status: 'disabled', membershipEpoch: 1 }] };
  assert.equal(await hosts[0].skills.get('cw-design'), undefined);
  assert.deepEqual(hosts[0].h.active(), []);
  bot.live.allowed = false;
  assert.throws(() => bot.skills.readForTool(bot.ctx, [], design.skillId));
});

test('interrupted, duplicated and tampered downloads, wrong keys and expired permits never replace the current version', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('cw-design', { targets: [first], files: { 'templates/design.md': big } });
  const host = bridge(t, f, first.targetId);
  await host.h.sync();
  assert.match((await host.skills.get('cw-design')).content, /Synthetic/);

  // v2: the second chunk fails, then the process restarts and resumes from the persisted partial file.
  const two = await p.release('cw-design', { skillId: one.skillId, version: '2.0.0', body: '# cw-design v2\n', files: { 'templates/design.md': big + 'v2\n' } });
  const v2 = await deliveryId(f, one.skillId, first.targetId);
  let chunks = 0;
  host.state.request = (method, data, real) => method === 'download' && ++chunks === 2 ? Promise.reject(new Error('network')) : real(method, data);
  await host.h.sync();
  assert.equal(host.h.phase(v2), 'downloading');
  assert.match((await host.skills.get('cw-design')).content, /Synthetic fixture/, 'v1 still served');
  await host.h();
  const offsets = [];
  const restarted = bridge(t, f, first.targetId, host.root);
  restarted.state.request = async (method, data, real) => {
    if (method !== 'download') return real(method, data);
    offsets.push(data.offset);
    await real(method, data);
    return real(method, data); // A duplicated chunk is written at the same offset.
  };
  await restarted.h.sync();
  assert.equal(offsets[0], 32 * 1024, 'resumed after the first verified chunk');
  assert.equal(restarted.h.phase(v2), 'done');
  assert.equal((await restarted.skills.get('cw-design')).content, '# cw-design v2\n');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).observedDigest, two.treeDigest);

  // v3: one flipped byte in every response. Two full attempts fail, then the exact failure is reported.
  await p.release('cw-design', { skillId: one.skillId, version: '3.0.0', body: '# cw-design v3\n' });
  const v3 = await deliveryId(f, one.skillId, first.targetId);
  restarted.state.request = async (method, data, real) => {
    const result = await real(method, data);
    if (method !== 'download') return result;
    const bytes = Buffer.from(result.bytes, 'base64url');
    bytes[0] ^= 1;
    return { ...result, bytes: bytes.toString('base64url') };
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v3), 'failed');
  const failed = await deliveryOf(p, one.skillId, first.targetId);
  assert.deepEqual([failed.state, failed.error, failed.appliedVersion], ['failed', 'digest-mismatch', '2.0.0']);
  restarted.state.request = undefined;
  await restarted.h.sync();
  assert.equal((await restarted.skills.get('cw-design')).content, '# cw-design v2\n', 'a failed update keeps the authorized v2');

  // v4 under a foreign trust root, then with an expired local clock: nothing is staged or reported.
  await p.release('cw-design', { skillId: one.skillId, version: '4.0.0', body: '# cw-design v4\n' });
  const v4 = await deliveryId(f, one.skillId, first.targetId);
  // Trust that does not contain Gateway's signing key: verification fails and nothing is reported as ours.
  const stranger = key();
  restarted.state.keyset = () => {
    const keyset = f.signing.trust.currentKeyset();
    return { ...keyset, keys: keyset.keys.map(entry => ({ ...entry, kid: stranger.fingerprint, publicKey: stranger.publicKey })) };
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v4), undefined);
  restarted.state.keyset = () => f.signing.trust.currentKeyset();
  restarted.state.skew = 10 * 60_000;
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v4), undefined);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'pending');
  restarted.state.skew = 0;
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v4), 'done');

  // A forged envelope signature is rejected locally and reported as an exact signature failure.
  await p.release('cw-design', { skillId: one.skillId, version: '5.0.0', body: '# cw-design v5\n' });
  const v5 = await deliveryId(f, one.skillId, first.targetId);
  restarted.state.request = async (method, data, real) => {
    const result = await real(method, data);
    if (method !== 'plan' || data.inspectDeliveryId) return result;
    return { ...result, signedChanges: result.signedChanges.map(change => ({ ...change, signature: 'A' + change.signature.slice(1) })) };
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v5), 'failed');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).error, 'signature-invalid');
  assert.equal((await restarted.skills.get('cw-design')).content, '# cw-design v4\n');
});

test('busy or unknown idleness defers, failed rediscovery keeps the old version, and lost reports are only re-sent', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('review-commit', { targets: [first] });
  const host = bridge(t, f, first.targetId);
  await host.h.sync();
  const body = async () => (await host.skills.get('review-commit'))?.content;
  const update = async version => {
    await p.release('review-commit', { skillId: one.skillId, version, body: `# review-commit ${version}\n` });
    return deliveryId(f, one.skillId, first.targetId);
  };

  let id = await update('2.0.0');
  host.agents.push({ status: 'running' });
  await host.h.sync();
  assert.equal(host.h.phase(id), 'waiting');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'deferred');
  assert.match(await body(), /Synthetic/, 'busy host keeps v1');
  host.agents[0].status = 'starting';
  await host.h.sync();
  assert.equal(host.h.phase(id), 'waiting', 'unknown idleness defers');
  host.agents.pop();
  host.skills.fail = 'incomplete';
  await host.h.sync();
  assert.equal(host.h.phase(id), 'waiting', 'rediscovery not confirmed');
  host.skills.fail = undefined;
  assert.match(await body(), /Synthetic/);
  await host.h.sync();
  assert.equal(await body(), '# review-commit 2.0.0\n');

  // Interrupt immediately before the switch: the fresh re-authorization fails. Restart activates without downloading.
  id = await update('3.0.0');
  host.state.request = (method, data, real) => method === 'plan' && data.inspectDeliveryId === id ? Promise.reject(new Error('lost')) : real(method, data);
  await host.h.sync();
  assert.equal(host.h.phase(id), 'verified');
  await host.h();
  let restarted = bridge(t, f, first.targetId, host.root);
  await restarted.h.sync();
  assert.equal(restarted.h.phase(id), 'done');
  assert.equal(restarted.downloads(), 0);
  assert.equal((await restarted.skills.get('review-commit')).content, '# review-commit 3.0.0\n');

  // Report reaches Gateway, but its response and the status query are lost. Restart re-sends the same operation only.
  id = await update('4.0.0');
  const reports = [];
  restarted.state.request = async (method, data, real) => {
    if (method === 'report') {
      reports.push(data);
      await real(method, data);
      throw new Error('response lost');
    }
    if (method === 'status') throw new Error('offline');
    return real(method, data);
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(id), 'applied');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'applied');
  await restarted.h();
  const again = bridge(t, f, first.targetId, host.root);
  again.state.request = (method, data, real) => {
    if (method === 'report') reports.push(data);
    return real(method, data);
  };
  await again.h.sync();
  assert.equal(again.h.phase(id), 'done');
  assert.equal(again.downloads(), 0);
  assert.ok(reports.length >= 2);
  assert.equal(new Set(reports.map(report => JSON.stringify(report))).size, 1, 'same operationId and parameters every time');

  // Rediscovery throws: the result is unknown. The old version is restored and Gateway does not redistribute.
  id = await update('5.0.0');
  again.skills.fail = 'throw';
  await again.h.sync();
  assert.equal(again.h.phase(id), 'unknown');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'unknown');
  again.skills.fail = undefined;
  await again.h.sync();
  assert.equal(again.h.phase(id), 'unknown', 'unknown is never retried or treated as failed');
  assert.equal(await (async () => (await again.skills.get('review-commit')).content)(), '# review-commit 4.0.0\n');
  assert.deepEqual(again.warnings, []);

  // Restart re-derives the active tree from disk. One changed byte or an injected symlink is never served.
  const current = Object.values(JSON.parse(readFileSync(join(host.root, 'state.json'), 'utf8')).active)[0];
  await again.h();
  writeFileSync(join(host.root, 'releases', current, 'SKILL.md'), '# review-commit 4.0.1\n');
  const tampered = bridge(t, f, first.targetId, host.root);
  await tampered.h.sync();
  assert.equal(await tampered.skills.get('review-commit'), undefined);
  assert.equal(tampered.h.phase(current), 'failed');
  id = await update('6.0.0');
  await tampered.h.sync();
  assert.equal((await tampered.skills.get('review-commit')).content, '# review-commit 6.0.0\n');
  await tampered.h();
  mkdirSync(join(f.root, 'outside'));
  symlinkSync(join(f.root, 'outside'), join(host.root, 'releases', id, 'references'));
  const linked = bridge(t, f, first.targetId, host.root);
  await linked.h.sync();
  assert.equal(await linked.skills.get('review-commit'), undefined);
  assert.equal(linked.h.phase(id), 'failed');
  restarted = undefined;
});

test('revocation during download, after staging, before switch, before report and after activation blocks access', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const disable = host => { host.state.policy = { ...host.state.policy, members: [{ accountId: f.accountId, status: 'disabled', membershipEpoch: 1 }] }; };
  const enable = host => { host.state.policy = { ...host.state.policy, members: [{ accountId: f.accountId, status: 'enabled', membershipEpoch: 1 }] }; };

  const design = await p.release('cw-design', { targets: [first], files: { 'templates/design.md': big } });
  const host = bridge(t, f, first.targetId);
  const id = await deliveryId(f, design.skillId, first.targetId);
  let chunks = 0;
  host.state.request = (method, data, real) => {
    if (method === 'download' && ++chunks === 2) disable(host);
    return real(method, data);
  };
  await host.h.sync();
  assert.notEqual(host.h.phase(id), 'done');
  assert.equal(await host.skills.get('cw-design'), undefined);
  assert.equal(chunks, 2, 'no further chunk after revocation');
  enable(host);
  host.state.request = undefined;
  await host.h.sync();
  assert.equal(host.h.phase(id), 'done', 'a fresh permit revives the same delivery');

  // After staging, before idle confirmation: the idle probe sees the revocation.
  const two = await p.release('cw-design', { skillId: design.skillId, version: '2.0.0', body: '# v2\n' });
  const v2 = await deliveryId(f, two.skillId, first.targetId);
  host.state.agents = () => { disable(host); return []; };
  await host.h.sync();
  assert.equal(host.h.phase(v2), 'revoked');
  host.state.agents = undefined;
  enable(host);

  // Before switch at Gateway: targets removed while v2 waits for idle.
  await host.h.sync();
  assert.equal(host.h.phase(v2), 'done');
  const other = await p.release('grill-me', { targets: [first], fields: { modelInvocable: false, executors: ['dsh'] } });
  const alias = await deliveryId(f, other.skillId, first.targetId);
  host.agents.push({ status: 'running' });
  await host.h.sync();
  assert.equal(host.h.phase(alias), 'waiting');
  await p.retarget(other.skillId, []);
  host.agents.pop();
  await host.h.sync();
  assert.equal(host.h.phase(alias), 'revoked');
  assert.equal(await host.skills.get('grill-me'), undefined);

  // Before report: the local policy changes during rediscovery. The attempt is rolled back.
  const second3 = await p.release('cw-design', { skillId: design.skillId, version: '3.0.0', body: '# v3\n' });
  const v3 = await deliveryId(f, second3.skillId, first.targetId);
  const snapshot = host.skills.snapshot;
  host.skills.snapshot = async options => { disable(host); return snapshot(options); };
  await host.h.sync();
  host.skills.snapshot = snapshot;
  assert.equal(host.h.phase(v3), 'revoked');
  assert.equal(await host.skills.get('cw-design'), undefined, 'nothing is served while revoked');
  assert.notEqual((await deliveryOf(p, design.skillId, first.targetId)).state, 'applied', 'no success was reported');
  enable(host);
  await host.h.sync();
  assert.equal(host.h.phase(v3), 'done', 'the same delivery completes once Gateway re-authorizes it');
  assert.equal((await host.skills.get('cw-design')).content, '# v3\n');

  // After activation: Gateway removes the target. The next pass drops the lease, before any cleanup.
  await p.retarget(design.skillId, []);
  await host.h.sync();
  assert.equal(await host.skills.get('cw-design'), undefined);
  assert.ok(readFileSync(join(host.root, 'releases', v2, 'SKILL.md'), 'utf8'), 'files are kept for P1-F, but not served');
});

test('dependencies resolve by exact skill ID on hosts and Bots, and legacy endpoints without resources/v1 stay untouched', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const [first] = f.targets;
  const env = await p.release('cw-dev-env', { targets: [first, f.nodeTarget] });
  const fix = await p.release('cw-bugfix', { targets: [first, f.nodeTarget], fields: { requiresSkills: [env.skillId] } });
  const grilling = await p.release('grilling', { targets: [first] });
  await p.release('grill-me', { targets: [first], fields: { modelInvocable: false, executors: ['dsh'], requiresSkills: [grilling.skillId] } });
  const host = bridge(t, f, first.targetId);
  await host.h.sync();
  for (const name of ['cw-dev-env', 'cw-bugfix', 'grilling', 'grill-me']) assert.ok(await host.skills.get(name), name);
  assert.equal((await host.skills.get('grill-me')).invocation.modelInvocable, false, 'user-only alias stays user-only');

  const bot = botNode(t, f);
  await bot.consumer.sync();
  assert.ok(bot.skills.readForTool(bot.ctx, [], fix.skillId));
  const devEnv = bot.managed.list(bot.ctx).find(item => item.skillId === env.skillId);
  bot.managed.set(bot.ctx, { skillId: env.skillId, spaceId: devEnv.spaceId, enabled: false, expectedRevision: devEnv.revision });
  assert.equal(bot.managed.list(bot.ctx).find(item => item.skillId === fix.skillId).unavailableReason, 'dependency');
  assert.throws(() => bot.skills.readForTool(bot.ctx, [], fix.skillId));
  assert.throws(() => bot.skills.readForTool(bot.ctx, [], 'cw-dev-env'), 'disabled entry does not fall back by slug');

  let requests = 0;
  const legacyRoot = mkdtempSync(join(tmpdir(), 'legacy-'));
  t.after(() => rmSync(legacyRoot, { force: true, recursive: true }));
  const legacy = new SkillConsumer({ kind: 'node', targetId: f.nodeTarget.targetId, root: legacyRoot,
    capabilities: () => [], trust: () => { throw new Error('unused'); }, request: async () => { requests++; },
    authority: () => undefined, available: () => true });
  await legacy.sync();
  assert.equal(requests, 0);
  assert.deepEqual(legacy.active(), []);
});
