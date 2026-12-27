// P8 cross-host end-to-end fixture: the isolated HTTPS Gateway (temporary SQLite, loopback port) plus one or more
// synthetic hosts, each a mkdtemp tree with fake node tools, a real owner mapping file, the real read-only preview,
// the real executor and the real Bridge sync layer. Nothing outside the temporary directories is read or written.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { sign } from 'node:crypto';
import { lstat, readdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, relative } from 'node:path';
import {
  CAP_ENVIRONMENTS_V1, CAP_ENVIRONMENT_SETUP_V1, ENVIRONMENT_HEADER, ENVIRONMENT_PATHS as envPaths, ENVIRONMENT_SETUP_HEADER as H,
  ENVIRONMENT_SETUP_PATHS as paths, platformCanonicalJson, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { fixture } from './skill-https-fixture.mjs';
import { platformId, sha256 } from '../src/platform-common.ts';
import { verifyEd25519 } from '../src/platform-signing.ts';
import { remote, setupFixture } from '../../dsh-mobile-bridge/test/fixtures/environment-setup-fixture.mjs';
import { environmentRepoKey } from '../../dsh-mobile-bridge/src/environment-probe.ts';
import { syncEnvironmentSetup, startEnvironmentSetup } from '../../dsh-mobile-bridge/src/platform-environment-setup.ts';
import { parseSetupMapping, previewSetup } from '../../dsh-mobile-bridge/src/environment-setup-preview.ts';
import { createSetupExecutor } from '../../dsh-mobile-bridge/src/environment-setup-executor.ts';
import { readSetupJournal, toJournalReport } from '../../dsh-mobile-bridge/src/environment-setup-journal.ts';
import { processToolbox } from '../../dsh-mobile-bridge/src/environment-setup-toolbox.ts';

export { H, paths };
export const op = () => 'op_' + sha256(platformId('op_')).slice(0, 32);
const encode = v => Buffer.from(platformCanonicalJson(v)).toString('base64url');
export const relativePath = 'projects/demo';
export const crash = () => { throw new Error('simulated crash'); };

// Windows does not honor the fake tools' Node shebang. Keep the real toolbox, argv and pins, including staged copies.
const scriptsByTest = new WeakMap();
function useNodeForFixtureScripts(t, sf) {
  let scripts = scriptsByTest.get(t);
  if (!scripts) {
    scripts = new Set();
    scriptsByTest.set(t, scripts);
    const original = childProcess.execFile;
    const launch = t.mock.method(childProcess, 'execFile', (file, args, ...rest) => scripts.has(file)
      ? original(process.execPath, [file, ...args], ...rest) : original(file, args, ...rest));
    syncBuiltinESMExports();
    t.after(() => { launch.mock.restore(); syncBuiltinESMExports(); });
  }
  scripts.add(sf.interpreter.path);
  for (const [name, pin] of Object.entries(sf.ctx.mapping.tools)) {
    scripts.add(pin.stage ? join(sf.toolsPath, `${name}-${pin.stage.version}`, name) : pin.path);
  }
}

export function ok(r, status = 200) {
  assert.equal(r.status, status, r.text);
  assert.equal(r.headers[H], CAP_ENVIRONMENT_SETUP_V1);
  return JSON.parse(r.text);
}
export function fail(r, status, code) {
  assert.equal(r.status, status, r.text);
  if (code) assert.equal(JSON.parse(r.text).error, code);
}
/** Every entry below root with type, size, mtime, ctime and inode: any write shows up. */
export async function tree(root, skip = []) {
  const out = [];
  async function visit(path) {
    const s = await lstat(path, { bigint: true });
    const rel = relative(root, path);
    if (skip.includes(rel)) return;
    out.push([rel, s.isDirectory() ? 'd' : s.isSymbolicLink() ? 'l' : s.isFile() ? 'f' : '?', s.size, s.mtimeNs, s.ctimeNs, s.ino].map(String).join(' '));
    if (s.isDirectory()) for (const name of (await readdir(path)).sort()) await visit(join(path, name));
  }
  await visit(root);
  return out;
}
export const names = async root => (await tree(root)).map(l => l.split(' ').slice(0, 2).join(' '));

/** Applies a new host policy revision, optionally with a new membership (grant) epoch. Same as the Gateway setup test. */
export function renewPolicy(gw, hostId, grantEpoch) {
  const { db } = gw.store, row = db.prepare('SELECT body FROM platform_control_policies WHERE host_id=? ORDER BY revision DESC LIMIT 1').get(hostId);
  const policy = JSON.parse(row.body), revision = policy.policyRevision + 1;
  if (grantEpoch) {
    policy.members = policy.members.map(m => ({ ...m, membershipEpoch: grantEpoch }));
    db.prepare("UPDATE platform_control_members SET entity=json_set(entity,'$.membershipEpoch',?) WHERE host_id=?").run(grantEpoch, hostId);
  }
  db.prepare("UPDATE platform_control_hosts SET entity=json_set(entity,'$.appliedRevision',?,'$.desiredRevision',?) WHERE host_id=?").run(revision, revision, hostId);
  db.prepare('INSERT INTO platform_control_policies(host_id,revision,body) VALUES (?,?,?)').run(hostId, revision, platformCanonicalJson({ ...policy, policyRevision: revision }));
}

/**
 * The Gateway with one saved template, plus `addHost` for every synthetic host. Each host gets its own host
 * configuration and instance on the Gateway, and its own temporary tree, mapping file, journal and channel.
 */
export async function e2e(t) {
  const gw = await fixture(t, true, { environment: true });
  gw.store.db.prepare("UPDATE platform_login_sessions SET account_id=? WHERE client_type='web'").run(gw.accountId);
  const env = (method, body) => gw.post(envPaths[method], body, { ...gw.admin, [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 });
  const web = (method, body, extra = {}) => gw.post(paths[method], body, { ...gw.admin, [H]: CAP_ENVIRONMENT_SETUP_V1, ...extra });
  async function save(kind, value, expectedRevision = 0) {
    const r = await env('save', { kind, value, expectedRevision, operationId: op() });
    assert.equal(r.status, 200, r.text);
    return JSON.parse(r.text);
  }
  const repoKey = environmentRepoKey(remote);
  const template = { projectId: 'kingeye-v5', versionFamily: '5.3.x', platforms: ['darwin'],
    requirements: { inspect: ['git', 'repoIdentity', 'versionMatch'], test: ['python', 'uv', 'task'], deliver: [] } };
  let templateId;
  const revision = id => Number(gw.store.db.prepare('SELECT revision FROM platform_environment_instances WHERE id=?').get(id).revision);
  const status = async (body = {}) => ok(await web('status', body));
  const view = async runId => (await status({ runId })).items[0];
  const row = runId => gw.store.db.prepare('SELECT * FROM platform_environment_setup_runs WHERE id=?').get(runId);
  const applyBody = (v, extra = {}) => ({ operationId: op(), runId: v.runId, recipeDigest: v.recipeDigest, previewDigest: v.preview.previewDigest,
    acknowledgements: v.preview.acknowledgements, ttlMs: 600_000, ...extra });
  const expire = runId => gw.store.db.prepare(`UPDATE platform_environment_setup_runs SET approval=json_set(approval,'$.approvedAt',?,'$.expiresAt',?) WHERE id=?`)
    .run(Date.now() - 61_000, Date.now() - 1000, runId);
  const livePolicy = hostId => {
    const r = gw.store.db.prepare(`SELECT json_extract(h.entity,'$.appliedRevision') AS policyRevision, json_extract(m.entity,'$.membershipEpoch') AS grantEpoch
      FROM platform_control_hosts h JOIN platform_control_members m USING(host_id) WHERE h.host_id=?`).get(hostId);
    return { policyRevision: Number(r.policyRevision), grantEpoch: Number(r.grantEpoch) };
  };

  /** Raw signed host request, for requests the Bridge sync never makes (another host's ids, foreign reports). */
  async function hostCall(hostId, method, body) {
    const identity = { hostId, deviceId: null, registrationId: null, publicKey: null };
    const challenge = ok(await gw.post('/api/v1/auth/challenges', { ...identity, path: paths[method], bodyDigest: sha256(platformCanonicalJson(body)) },
      { [H]: CAP_ENVIRONMENT_SETUP_V1 }), 201);
    const key = gw.hosts.get(hostId), unsigned = { schemaVersion: 1, purpose: 'host-proof', issuer: hostId, audience: challenge.audience, kid: key.fingerprint,
      payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge } };
    return gw.post(paths[method], body, { [H]: CAP_ENVIRONMENT_SETUP_V1, 'x-platform-identity': encode(identity),
      'x-platform-proof': encode({ ...unsigned, signature: sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url') }) });
  }

  /**
   * opts: hostId, fixture (setupFixture options: target, staged, register, cetus), executor (default true),
   * workspaceId, instance (extra instance fields).
   */
  async function addHost(opts = {}) {
    const hostId = opts.hostId ?? gw.hostId;
    if (!templateId) ({ id: templateId } = await save('template', template));
    const host = { hostId, platform: 'darwin', arch: 'arm64', roots: [{ ref: 'ext' }], worktreeRootRef: 'ext', maxParallel: 2, maxWriters: 1 };
    await save('host', host);
    const instance = { projectId: template.projectId, templateId, hostId, workspaceId: opts.workspaceId ?? 'ws1', rootRef: 'ext', runtime: 'native',
      preferred: true, repoKey, branch: 'develop/5.3.0', ...opts.instance };
    const { id: instanceId } = await save('instance', instance);
    const sf = await setupFixture(t, opts.fixture ?? {});
    if (process.platform === 'win32') useNodeForFixtureScripts(t, sf);
    // The owner's mapping file in the shape Bridge parses: roots plus the setup section.
    const mappingFile = join(sf.home, 'environments.json');
    const m = sf.ctx.mapping;
    await writeFile(mappingFile, JSON.stringify({ roots: m.roots, setup: { repositories: m.repositories, interpreters: m.interpreters, tools: m.tools } }));
    const mapping = parseSetupMapping(JSON.parse(JSON.stringify({ roots: m.roots, setup: { repositories: m.repositories, interpreters: m.interpreters, tools: m.tools } })));
    assert.ok(mapping, 'mapping parses');
    const hostFacts = { platform: 'darwin', arch: 'arm64', freeBytes: async () => 10n ** 12n };
    const key = gw.hosts.get(hostId);
    /** Fault switches for the host's transport. */
    const net = { strip: false, offline: null, drop: null, log: [], grantEpoch: null, revoked: false };
    const channel = {
      signer: { fingerprint: key.fingerprint, publicKey: key.publicKey, sign: bytes => sign(null, bytes, key.privateKey) },
      authority: () => {
        if (net.revoked) return undefined;
        const live = livePolicy(hostId), now = Date.now();
        return { issuer: gw.store.issuer, keyset: gw.signing.trust.currentKeyset(), time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519,
          hostId, accountId: gw.accountId, hostEpoch: 1, grantEpoch: net.grantEpoch ?? live.grantEpoch, policyRevision: live.policyRevision };
      },
      transport: {
        get origin() { return gw.store.origin; },
        async send({ path, body, headers }) {
          const parsed = body === undefined ? undefined : JSON.parse(body);
          if (net.offline?.(path, parsed)) { net.log.push({ path, body: parsed, lost: 'request' }); throw new Error('offline'); }
          const r = await gw.post(path, parsed, headers);
          const entry = { path, body: parsed, status: r.status, json: r.status === 200 || r.status === 201 ? JSON.parse(r.text) : r.text };
          net.log.push(entry);
          if (net.drop?.(path, parsed, entry)) { entry.lost = 'response'; throw new Error('response lost'); }
          return { ...r, headers: net.strip ? {} : r.headers, json: () => JSON.parse(r.text) };
        },
      },
    };
    const ctx = { mapping, workspaces: sf.ctx.workspaces, occupancy: sf.occupancy, ...hostFacts, executor: 'enabled' };
    const previews = [];
    const preview = async (d, c) => { previews.push(d.runId); return previewSetup(d, c); };
    const executor = (hooks, extra = {}) => createSetupExecutor({
      ctx, journalDir: sf.journalDir, toolbox: processToolbox(), preview,
      // Local authority: the host still holds an authority at all. Epoch changes are judged by the sync layer and Gateway.
      authority: () => !!channel.authority(),
      ...(hooks ? { hooks } : {}), ...extra,
    });
    const deps = (o = {}) => ({
      mappingFile, parseMapping: parseSetupMapping, preview, workspaces: sf.ctx.workspaces, occupancy: sf.occupancy, host: hostFacts,
      ...(o.executor === false || opts.executor === false ? {} : { executor: o.executor ?? executor(o.hooks) }),
    });
    const sync = (o = {}) => syncEnvironmentSetup(channel, deps(o));
    const start = (o = {}) => startEnvironmentSetup(channel, deps(o));
    /** Reports the Bridge sent, in order, with the Gateway's answer. */
    const reports = () => net.log.filter(e => e.path === paths.report);
    const plans = () => net.log.filter(e => e.path === paths.plan);
    async function tally() {
      const out = {};
      for (const c of await sf.calls()) out[`${c.tool}:${c.verb}`] = (out[`${c.tool}:${c.verb}`] ?? 0) + 1;
      return out;
    }
    const journal = async runId => readSetupJournal(sf.journalDir, runId);
    const hostReport = async runId => { const j = await journal(runId); return j && j !== 'corrupt' ? toJournalReport(j) : j; };
    const prepareBody = (extra = {}) => ({ operationId: op(), instanceId, expectedRevision: revision(instanceId), recipeId: 'uv-python311-darwin', scope: 'test',
      target: { relativePath }, ...extra });
    const prepare = async (extra = {}) => ok(await web('prepare', prepareBody(extra)));
    /** Host volume and its whole temporary tree, excluding the fake tool call log. */
    const snapshot = () => tree(sf.home, ['calls.jsonl']);
    return { hostId, host, instance, instanceId, sf, mapping, mappingFile, channel, net, ctx, executor, deps, sync, start, reports, plans, tally, journal,
      hostReport, prepare, prepareBody, snapshot, previews };
  }
  return { gw, env, web, save, template, revision, status, view, row, applyBody, expire, hostCall, addHost, livePolicy, repoKey,
    get templateId() { return templateId; } };
}
