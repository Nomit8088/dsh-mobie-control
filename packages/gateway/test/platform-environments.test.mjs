import test from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import {
  ENVIRONMENT_HEADER, CAP_ENVIRONMENTS_V1, ENVIRONMENT_PATHS as paths, ENVIRONMENT_CHECKS, platformSigningBytes,
  platformCanonicalJson, verifyEnvironmentConfig
} from '@dsh-mobile/protocol';
import { fixture } from './skill-https-fixture.mjs';
import { platformId, sha256 } from '../src/platform-common.ts';
import { verifyEd25519 } from '../src/platform-signing.ts';
const headers = { [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 };
const encode = v => Buffer.from(platformCanonicalJson(v)).toString('base64url');
function ok(r, status = 200) { assert.equal(r.status, status, r.text); assert.equal(r.headers[ENVIRONMENT_HEADER], CAP_ENVIRONMENTS_V1); return JSON.parse(r.text); }
const op = () => 'op_' + sha256(platformId('op_')).slice(0, 32);
async function setup(t) {
  const f = await fixture(t, true, { environment: true });
  const { accountId, hostId, post, admin, hosts } = f;
  const web = (method, body, extra = {}) => post(paths[method], body, { ...admin, ...headers, ...extra });
  assert.deepEqual(ok(await web('list', {})).items, []);
  f.store.db.prepare("UPDATE platform_login_sessions SET account_id=? WHERE client_type='web'").run(accountId);
  async function bridge(method, body, id = hostId) {
    const identity = { hostId: id, deviceId: null, registrationId: null, publicKey: null };
    const challenge = ok(await post('/api/v1/auth/challenges', { ...identity, path: paths[method], bodyDigest: sha256(platformCanonicalJson(body)) }, headers), 201);
    const key = hosts.get(id), unsigned = {
      schemaVersion: 1, purpose: 'host-proof', issuer: id, audience: challenge.audience, kid: key.fingerprint,
      payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge }
    };
    return post(paths[method], body, {
      ...headers, 'x-platform-identity': encode(identity), 'x-platform-proof': encode({
        ...unsigned,
        signature: sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url')
      })
    });
  }
  const save = (kind, value, expectedRevision = 0, operationId = op()) => web('save', { kind, value, expectedRevision, operationId });
  const projectId = 'demo', template = { projectId, versionFamily: '4.5.x', platforms: ['darwin'], requirements: { inspect: [], test: ['privateDependencies'], deliver: ['glab'] } };
  const token = op(), created = ok(await save('template', template, 0, token));
  assert.deepEqual(ok(await save('template', template, 0, token)), created);
  assert.equal((await save('template', { ...template, projectId: 'other' }, 0, token)).status, 409);
  const host = { hostId, platform: 'darwin', arch: 'arm64', roots: [{ ref: 'r', path: '/example data' }], worktreeRootRef: 'r', maxParallel: 2, maxWriters: 1 };
  ok(await save('host', host));
  const instance = { projectId, templateId: created.id, hostId, workspaceId: 'w1', rootRef: 'r', runtime: 'native', preferred: true, repoKey: sha256('demo') };
  const { id } = ok(await save('instance', instance));
  return { f, web, save, bridge, host, instance, id, template, token };
}

const readyReport = ({ payload: p }) => ({
  operationId: op(), instanceId: p.instance.instanceId, expectedRevision: p.environmentRevision,
  probeSeq: p.probeSeq, configDigest: p.configDigest,
  probe: { observedAt: Date.now(), checks: ENVIRONMENT_CHECKS.map(name => ({ name, state: 'ready' })) }
});
const disconnect = f => f.control.hostContacts.set(f.hostId, Date.now() - 60000);

test('web login alone cannot create a template before the first eligible host', async t => {
  const f = await fixture(t, true, { environment: true });
  const value = { projectId: 'demo', versionFamily: '4.5.x', platforms: ['darwin'], requirements: { inspect: [], test: [], deliver: [] } };
  const r = await f.post(paths.save, { kind: 'template', value, operationId: op(), expectedRevision: 0 }, { ...f.admin, ...headers });
  assert.equal(r.status, 403);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM platform_environment_operations').get().n, 0);
});

for (const partial of [true, false]) test(`template authorization and receipts after ${partial ? 'partial' : 'total'} revocation`, async t => {
  const { f, web, save, bridge, instance, host, template, token } = await setup(t);
  const { db } = f.store, hostId = partial ? f.targets[1].targetId : f.hostId;
  if (partial) ok(await save('host', { ...host, hostId }));
  ok(await save('instance', { ...instance, hostId, workspaceId: 'w2', preferred: false }));
  const edit = { ...template, templateId: instance.templateId }, editToken = op();
  ok(await save('template', edit, 1, editToken));
  ok(await bridge('plan', {}));
  const snapshot = () => ['templates','instances','operations'].map(table => db.prepare(`SELECT * FROM platform_environment_${table} ORDER BY rowid`).all());
  const before = snapshot();
  assert.ok(before[1].some(i => i.plan));
  assert.deepEqual(before[1].map(i => i.revision), [2, 2]);
  db.prepare(`UPDATE platform_control_members SET entity=json_set(entity,'$.status','disabled') WHERE host_id=? OR ?=0`).run(hostId, +partial);
  const items = ok(await web('list', {})).items;
  assert.equal(items.filter(i => i.kind === 'template').length, +partial);
  assert.equal(items.filter(i => i.kind === 'instance').length, +partial);
  assert.equal((await save('template', edit, 2)).status, 403);
  assert.equal((await save('template', edit, 1, editToken)).status, 403);
  assert.equal((await save('template', template, 0, token)).status, 403);
  assert.deepEqual(snapshot(), before);
  if (!partial) assert.equal((await save('template', template)).status, 403);
  else {
    const { id } = ok(await save('template', template));
    ok(await save('instance', { ...instance, workspaceId: 'w3', preferred: false, templateId: id }));
    ok(await save('template', { ...template, templateId: id }, 1));
  }
});

for (const gap of ['offline','unobserved','restart']) test(`each instance requires a new plan after ${gap}`, async t => {
  const { f, web, save, bridge, instance } = await setup(t);
  ok(await save('instance', { ...instance, workspaceId: 'w2', preferred: false }));
  const view = async () => ok(await web('list', {})).items.filter(i => i.kind === 'instance');
  const states = async () => (await view()).map(i => i.readiness.inspect);
  const plan = async (cursor) => ok(await bridge('plan', cursor ? { cursor } : {}));
  const first = await plan(), second = await plan(first.nextCursor);
  const original = readyReport(first.items[0]), receipt = ok(await bridge('report', original));
  ok(await bridge('report', readyReport(second.items[0])));
  assert.deepEqual(await states(), ['ready','ready']);
  const pending = readyReport((await plan()).items[0]);
  if (gap === 'restart') f.reopen(); else disconnect(f);
  if (gap !== 'unobserved') assert.deepEqual(await states(), ['unknown','unknown']);
  f.control.noteHostContact(f.hostId, Date.now());
  assert.deepEqual(ok(await bridge('report', original)), receipt);
  assert.deepEqual(await states(), ['unknown','unknown']);
  assert.ok((await view()).every(i => i.stale && i.probe && i.remainingMs === 0));
  assert.equal((await bridge('report', pending)).status, 409);
  const fresh = await plan();
  ok(await bridge('report', readyReport(fresh.items[0])));
  assert.deepEqual(await states(), ['ready','unknown']);
  ok(await bridge('report', readyReport((await plan(fresh.nextCursor)).items[0])));
  assert.deepEqual(await states(), ['ready','ready']);
});

test('unmarked v24 probes are history only, and rejected plans or duplicate reports do not refresh contact', async t => {
  const { f, web, bridge } = await setup(t);
  const plan = async () => readyReport(ok(await bridge('plan', {})).items[0]);
  const first = await plan(), receipt = ok(await bridge('report', first));
  const view = async () => ok(await web('list', {})).items.find(i => i.kind === 'instance');
  assert.deepEqual((await view()).probe, first.probe);
  f.store.db.prepare('UPDATE platform_environment_probes SET body=?').run(JSON.stringify(first.probe));
  const legacy = await view();
  assert.deepEqual(legacy.probe, first.probe);
  assert.equal(legacy.readiness.inspect, 'unknown');
  const pending = await plan();
  disconnect(f);
  assert.equal((await bridge('report', pending)).status, 409);
  assert.deepEqual(ok(await bridge('report', first)), receipt);
  assert.equal(f.control.hostContact(f.hostId, Date.now()).contact, 'offline');
  ok(await bridge('report', await plan()));
  assert.equal((await view()).readiness.inspect, 'ready');
});

test('contact deadline caps the console TTL and continuous contact cannot renew a five-minute sample', async t => {
  const { f, web, bridge } = await setup(t);
  const view = async () => ok(await web('list', {})).items.find(i => i.kind === 'instance');
  ok(await bridge('report', readyReport(ok(await bridge('plan', {})).items[0])));
  f.control.hostContacts.set(f.hostId, Date.now() - 40000);
  const item = await view();
  assert.ok(item.remainingMs > 0 && item.remainingMs <= 20000);
  f.control.noteHostContact(f.hostId, Date.now());
  assert.equal((await view()).readiness.inspect, 'ready');
  f.store.db.exec('UPDATE platform_environment_probes SET received_at=received_at-300001');
  f.control.noteHostContact(f.hostId, Date.now());
  assert.equal((await view()).readiness.inspect, 'unknown');
});
test('environment HTTPS: owner, host signature, stale reports, durable receipts and revocation', async t => {
  const { f, bridge, save, web, host, instance, id } = await setup(t);
  assert.equal((await save('instance', { ...instance, workspaceId: 'w2' })).status, 409);
  assert.equal((await web('list', {}, { 'x-csrf-token': 'bad' })).status, 403);
  assert.equal((await web('list', {}, { [ENVIRONMENT_HEADER]: 'old' })).status, 400);
  const plan = async () => ok(await bridge('plan', {})).items[0];
  const first = await plan(), latest = await plan(), now = Date.now();
  const ctx = {
    issuer: f.store.issuer, keyset: f.signing.trust.currentKeyset(), time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519,
    hostId: f.hostId, accountId: f.accountId, grantEpoch: 1, hostEpoch: 1, policyRevision: 1
  };
  assert.ok(verifyEnvironmentConfig(latest, ctx));
  assert.equal(verifyEnvironmentConfig({ ...latest, signature: first.signature }, ctx), null);
  assert.equal(verifyEnvironmentConfig(latest, { ...ctx, grantEpoch: 2 }), null);
  assert.equal(verifyEnvironmentConfig(latest, { ...ctx, time: { ...ctx.time, now: now + 301000 } }), null);
  const report = ({ payload: p }) => ({
    operationId: op(), instanceId: id, expectedRevision: p.environmentRevision, probeSeq: p.probeSeq, configDigest: p.configDigest,
    probe: { observedAt: Date.now(), checks: ENVIRONMENT_CHECKS.map(name => ({ name, state: ['privateDependencies', 'gitlabAuth'].includes(name) ? 'blocked' : 'ready' })) }
  });
  const body = report(latest);
  assert.equal((await bridge('report', body, f.targets[1].targetId)).status, 403);
  const result = ok(await bridge('report', body));
  const view = async () => ok(await web('list', {})).items.find(i => i.kind === 'instance');
  assert.deepEqual((await view()).readiness, { inspect: 'ready', test: 'blocked', deliver: 'blocked', overall: 'partial' });
  assert.equal((await bridge('report', report(first))).status, 409);
  f.reopen(); assert.deepEqual(ok(await bridge('report', body)), result);
  assert.equal((await view()).stale, true, 'no contact after restart');
  ok(await bridge('report', report(await plan())));
  assert.equal((await view()).stale, false);
  f.store.db.exec('UPDATE platform_environment_probes SET received_at=received_at-300001');
  assert.equal((await view()).readiness.inspect, 'unknown');
  ok(await bridge('report', report(await plan())));
  assert.equal((await view()).readiness.inspect, 'ready');
  const pending = report(await plan()); ok(await save('host', { ...host, maxParallel: 3 }, 1));
  assert.equal((await bridge('report', pending)).status, 409);
  assert.equal((await view()).readiness.inspect, 'unknown');
  f.store.db.prepare("UPDATE platform_control_members SET entity=json_set(entity,'$.status','disabled')").run();
  assert.equal((await bridge('plan', {})).status, 403);
  assert.equal(await view(), undefined);
});

test('Bridge polls only signed plans over HTTPS, retries a lost receipt and rejects a downgrade', async t => {
  const { syncEnvironments } = await import('../../dsh-mobile-bridge/src/platform-environments.ts');
  const argumentsForSync = await setup(t);
  const { f, web } = argumentsForSync;
  const key = f.hosts.get(f.hostId);
  let lost = true, probes = 0, downgrade = false;
  const channel = {
    signer: { fingerprint: key.fingerprint, sign: bytes => sign(null, bytes, key.privateKey) },
    authority: () => ({
      issuer: f.store.issuer, keyset: f.signing.trust.currentKeyset(), time: { now: Date.now(), lastTrustedNow: Date.now(), trusted: true },
      verify: verifyEd25519, hostId: f.hostId, accountId: f.accountId, grantEpoch: 1, hostEpoch: 1, policyRevision: 1
    }),
    transport: {
      origin: f.store.origin, async send({ path, body, headers }) {
        const r = await f.post(path, JSON.parse(body), headers);
        if (lost && path === paths.report) { lost = false; throw new Error('lost receipt'); }
        return { ...r, headers: downgrade ? {} : r.headers, json: () => JSON.parse(r.text) };
      }
    }
  };
  const probe = async () => { probes++; return { observedAt: Date.now(), checks: [{ name: 'volume', state: 'blocked', reason: 'volume-missing' }] }; };
  await syncEnvironments(channel, probe);
  assert.equal(probes, 1); assert.equal(lost, false);
  assert.equal(ok(await web('list', {})).items.find(i => i.kind === 'instance').readiness.inspect, 'blocked');
  downgrade = true; await assert.rejects(syncEnvironments(channel, probe)); assert.equal(probes, 1);
  downgrade = false;
  const { startEnvironmentSync } = await import('../../dsh-mobile-bridge/src/platform-environments.ts');
  const { writeFile, realpath, access } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const missing = join(await realpath(f.root), 'disconnected disk');
  const mapping = join(f.root, 'local.json');
  const { id, instance, save, host } = argumentsForSync;
  const template = ok(await web('list', {})).items.find(i => i.kind === 'template').value;
  const { revision, ...editable } = template;
  ok(await save('template', { ...editable, platforms: [...new Set(['darwin', process.platform])] }, revision));
  ok(await save('host', { ...host, platform: process.platform, arch: process.arch, roots: [{ ref: 'r' }] }, 1));
  await writeFile(mapping, JSON.stringify({
    roots: { r: { path: missing, identity: sha256('pin') } },
    projects: { [id]: { root: join(missing, 'demo'), repoKey: instance.repoKey, version: '4.5.x', runtime: 'native' } }
  }));
  const completed = Promise.withResolvers(), send = channel.transport.send.bind(channel.transport);
  channel.transport.send = async request => {
    const response = await send(request);
    if (request.path === paths.report) completed.resolve(response);
    return response;
  };
  const stop = startEnvironmentSync(channel, mapping, () => { throw new Error('unregistered'); });
  const timer = setTimeout(() => completed.reject(new Error('report timeout')), 5000);
  try { ok(await completed.promise); } finally { clearTimeout(timer); await stop(); }
  const item = ok(await web('list', {})).items.find(i => i.kind === 'instance');
  assert.equal(item.probe.checks.find(c => c.name === 'volume').reason, 'volume-missing');
  assert.ok(!JSON.stringify(item.probe).includes(missing));
  await assert.rejects(access(missing), { code: 'ENOENT' });
});

test('node proof requires both applied projections, redacts results and loses access immediately', async t => {
  const { BOT_NODE_PROOF_HEADER, BOT_NODE_IDENTITY_HEADER, PLATFORM_BOT_NODE_CHALLENGES_PATH, botNodeHttpProofSigningBytes, isEnvironmentSummaryList } = await import('@dsh-mobile/protocol');
  const { f, bridge } = await setup(t);
  const { hostId, accountId, nodeTarget: { targetId: nodeId, botId, spaceId }, node, post, store: { db } } = f;
  async function query(grantEpoch = 1) {
    const body = { accountId, botId, spaceId, hostId, grantEpoch }, identity = { nodeId, publicKey: null };
    const challenge = ok(await post(PLATFORM_BOT_NODE_CHALLENGES_PATH, { ...identity, path: paths.nodeList, bodyDigest: sha256(platformCanonicalJson(body)) }, headers), 201);
    const unsigned = {
      schemaVersion: 1, purpose: 'bot-node-http-proof', issuer: nodeId, audience: challenge.audience, kid: node.fingerprint,
      payload: { schemaVersion: 1, keyFingerprint: node.fingerprint, challenge }
    };
    const signature = sign(null, botNodeHttpProofSigningBytes(unsigned), node.privateKey).toString('base64url');
    return post(paths.nodeList, body, { ...headers, [BOT_NODE_IDENTITY_HEADER]: encode(identity), [BOT_NODE_PROOF_HEADER]: encode({ ...unsigned, signature }) });
  }
  assert.equal((await query()).status, 403);
  db.prepare(`INSERT INTO platform_bot_node_catalogs VALUES (?, '{"dshDispatch":true}', '[]',1,1)`).run(nodeId);
  db.prepare(`UPDATE platform_bot_account_policies SET permissions_json=json_set(permissions_json,'$.dshDispatch',json('true'))`).run();
  db.prepare(`INSERT INTO platform_bot_dsh_endpoints VALUES (?,'wss://host.tailnet.ts.net:8443/mobile/bot-v1',?)`).run(hostId, Buffer.alloc(32, 255).toString('base64url'));
  db.prepare(`INSERT INTO platform_bot_host_grants VALUES (?,?,?,'enabled',1,1,1,1,1,1,?,1)`).run(accountId, nodeId, hostId, accountId);
  assert.equal((await query()).status, 403, 'unapplied host grant');
  const grant = { accountId, nodeId, nodePublicKey: node.publicKey, nodeKeyFingerprint: node.fingerprint, grantEpoch: 1, authEpoch: { account: 1, node: 1, host: 1, membership: 1 } };
  db.prepare(`UPDATE platform_control_policies SET body=json_set(body,'$.botHostGrants',json(?)) WHERE host_id=?`).run(JSON.stringify([grant]), hostId);
  assert.equal((await query()).status, 403, 'unapplied node grant');
  const hosts = f.control.botDsh.nodeHosts(accountId, nodeId, Date.now());
  db.prepare(`UPDATE platform_bot_node_policies SET body=json_set(body,'$.accountPolicies[0].permissions.dshDispatch',json('true'),'$.accountPolicies[0].dshHosts',json(?))`).run(JSON.stringify(hosts));
  f.control.botDsh.checkAppliedGrant(nodeId, node.fingerprint, { hostId, accountId, grantEpoch: 1 }, Date.now());
  const policy = JSON.parse(db.prepare('SELECT body FROM platform_bot_node_policies').get().body);
  assert.ok((await import('@dsh-mobile/protocol')).parseBotNodePolicySnapshot(policy));
  const result = ok(await query());
  assert.ok(isEnvironmentSummaryList(result)); assert.equal(result.items.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /example|repoKey|workspace|hostId|rootRef|branch|head|path|observedAt/);
  ok(await bridge('report', readyReport(ok(await bridge('plan', {})).items[0])));
  assert.equal(ok(await query()).items[0].readiness.inspect, 'ready');
  disconnect(f);
  f.control.noteHostContact(hostId, Date.now());
  const stale = ok(await query()).items[0];
  assert.equal(stale.readiness.inspect, 'unknown');
  assert.deepEqual(stale.missing, []);
  assert.equal((await query(2)).status, 403);
  db.exec("UPDATE platform_bot_host_grants SET status='revoked'");
  assert.equal((await query()).status, 403);
});
