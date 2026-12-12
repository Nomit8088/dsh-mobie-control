// Shared isolated Skill probe helpers for P1-E and P1-F. No DSH profile, real skill root, service or credential is used.
// Real: Gateway PlatformApi over HTTPS (temporary certificate, SQLite, keys, random port), the Bridge PlatformPlane
// resource channel and `startHostSkills`, the shared SkillConsumer and Bot Runtime projection. Simulated: the DSH
// SkillRegistry and agent list, and local host/node policy snapshots that are set directly.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import {
  CAP_RESOURCES_V1, parseHostPolicySnapshot, platformCanonicalJson,
} from '../../packages/mobile-protocol/src/index.ts';
import { packSkillBundle, verifySkillBundle } from '../../packages/mobile-protocol/src/skill-bundle.ts';
import { SkillConsumer } from '../../packages/mobile-protocol/src/skill-consumer.ts';
import { sha256 } from '../../packages/gateway/src/platform-common.ts';
import { verifyEd25519 } from '../../packages/gateway/src/platform-signing.ts';
import { hostname, ok, operationId, origin } from '../../packages/gateway/test/skill-https-fixture.mjs';
import { PlatformPlane } from '../../packages/dsh-mobile-bridge/src/platform-plane.ts';
import { startHostSkills } from '../../packages/dsh-mobile-bridge/src/platform-skills.ts';
import {
  BotLedger, BotManagedSkills, BotSkillManager, botManifestAllowed, botSkillAuthority, projectBotSkill,
} from '../../packages/bot-runtime/lib/index.js';

export const big = 'synthetic design template line for chunk coverage\n'.repeat(1500);

/** Gateway client for one synthetic account: upload, update and approve releases through the App channel. */
export function publisher(f) {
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
    async retarget(skillId, targets, grants = []) {
      const current = await item(skillId);
      const change = { skillId, targets, grants, publishMode: 'confirm' };
      const preview = await call('preview', { operationId: operationId(), expectedRevision: current.revision, action: 'configure', change });
      await call('configure', { operationId: operationId(), expectedRevision: current.revision, ...change,
        confirmationId: preview.confirmationId, changeDigest: preview.changeDigest });
    },
    approve,
    /** P1-F lifecycle through the App channel: preview, then confirm with a new operation ID. */
    async lifecycle(method, change) {
      const current = await item(change.skillId);
      const preview = await call('preview', { operationId: operationId(), expectedRevision: current.revision, action: method, change });
      const result = await call(method, { operationId: operationId(), expectedRevision: current.revision, ...change, confirmationId: preview.confirmationId });
      return { preview, result };
    },
  };
}

/** Real TLS to the random port. Bridge's own transport only allows loopback HTTP for tests, so pin the fixture CA here. */
export function transport(f, log) {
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
export function registry() {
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
export function bridge(t, f, hostId, root = mkdtempSync(join(f.root, 'host-root-')), settings = {}) {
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
    upload: (method, data) => state.upload ? state.upload(method, data, channel.upload) : channel.upload(method, data),
    trust: () => ({ issuer: f.store.issuer, keyset: state.keyset(), time: plane.time(), verify: verifyEd25519 }) }) };
  const warnings = [];
  let running;
  const start = () => {
    running = startHostSkills(ctx, wrapped, root, () => warnings.push('warn'), settings);
    t.after(() => running());
    return running;
  };
  start();
  return { state, ctx, skills, agents, calls, root, warnings, start, get h() { return running; },
    downloads: () => calls.filter(path => path.endsWith('/download')).length };
}

export function renewHostPolicy(f, hostId, revision) {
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

export const installs = async (p, skillId) => (await p.item(skillId)).installs;
export const deliveryOf = async (p, skillId, targetId) => (await installs(p, skillId)).find(entry => entry.target.targetId === targetId);
export async function deliveryId(f, skillId, targetId) {
  return f.store.db.prepare(`SELECT delivery_id FROM platform_skill_deliveries WHERE skill_id=? AND target_id=? ORDER BY revision DESC LIMIT 1`)
    .get(skillId, targetId).delivery_id;
}

/** Bot Runtime side: the exact SkillConsumer options BotPlatformSync builds, with real node proofs over HTTPS. */
export function botNode(t, f, overrides = {}) {
  const root = overrides.root ?? mkdtempSync(join(f.root, 'bot-'));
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
    ...overrides.consumer });
  const ledger = new BotLedger(join(root, '..', `ledger-${Math.random()}.sqlite`));
  t.after(() => ledger.close());
  const managed = new BotManagedSkills(admission, ledger.skills, () => consumer.active(), () => consumer.removed());
  const skills = new BotSkillManager({ store: ledger.skills, managed, publicDir: overrides.publicDir });
  const ctx = { accountId: space.accountId, botId: space.botId, managedSkillSpaceId: space.spaceId, permissions: { connectors: true },
    managedAccess: () => live.session, managedConnector: () => live.connector, isConnectorAuthorized: () => live.connector };
  return { consumer, managed, skills, ctx, live, root };
}
