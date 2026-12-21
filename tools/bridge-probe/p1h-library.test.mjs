// P1-H personal skill library, cross-module, ISOLATED: no DSH profile, real skill root, service or credential is touched.
//
// Real: Gateway PlatformApi over HTTPS with `skillLibrary` (temporary certificate, SQLite, witness, keys, random port),
// two Bridge `HostSkillLibrary` instances on the real `PlatformPlane.skillChannel({ library: true })` with host proofs,
// the shared SkillConsumer below each temporary `platformSkillRoot`, the `cetus_skill_sync` tool, a P1 provider-mode
// Bridge (`startHostSkills`), and the Bot Runtime inventory cache with node proofs. Simulated: the DSH tool pipeline
// and its approval answer (allowed once), and the locally applied host policy. Each user root is a mkdtemp directory;
// host A's is a symlink to it. Skill names and bodies are synthetic fixture data.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import test from 'node:test';
import { isSkillInventoryResponse } from '../../packages/mobile-protocol/src/index.ts';
import { unpackSkillBundle } from '../../packages/mobile-protocol/src/skill-bundle.ts';
import { verifyEd25519 } from '../../packages/gateway/src/platform-signing.ts';
import { candidate, fixture, hostname, origin } from '../../packages/gateway/test/skill-https-fixture.mjs';
import { PlatformPlane } from '../../packages/dsh-mobile-bridge/src/platform-plane.ts';
import { HostSkillLibrary, SkillSyncTool, SKILL_SYNC_TOOL } from '../../packages/dsh-mobile-bridge/src/platform-skill-library.ts';
import { BotSkillInventoryCache } from '../../packages/bot-runtime/lib/index.js';
import { bridge, deliveryOf, publisher } from './skill-probe-fixture.mjs';

const noWatch = () => ({ on() {}, close() {} });

function writeSkill(root, slug, body = `Synthetic ${slug} instructions.\n`) {
  mkdirSync(join(root, slug), { recursive: true });
  writeFileSync(join(root, slug, 'SKILL.md'), `---\nname: ${slug}\ndescription: Synthetic library skill\n---\n\n${body}`);
}
const bodyOf = (root, slug) => readFileSync(join(root, slug, 'SKILL.md'), 'utf8');

/** Every file below `dir` with its content, for byte-exact before/after comparisons. Bridge staging is skipped. */
function snapshot(dir) {
  const out = {};
  const walk = rel => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (!rel && entry.name === '.cetus-staging') continue;
      if (entry.isDirectory()) walk(path);
      else out[path] = entry.isSymbolicLink() ? 'link' : readFileSync(join(dir, path), 'utf8');
    }
  };
  if (existsSync(dir)) walk('');
  return out;
}

/** Simulated DSH tool pipeline: this plugin's `tools/pre-execute` listener, then an approval answer, then dispatch. */
function dsh() {
  const definitions = new Map();
  const listeners = [];
  const asked = [];
  let n = 0;
  return {
    asked,
    tools: { register(definition) { definitions.set(definition.name, definition); return () => definitions.delete(definition.name); } },
    on(event, handler) { if (event === 'tools/pre-execute') listeners.push(handler); return () => listeners.splice(listeners.indexOf(handler), 1); },
    async call(args, approval = 'allowed-once') {
      const callId = `call_${++n}`;
      const exec = { callId, name: SKILL_SYNC_TOOL, arguments: args, signal: new AbortController().signal };
      let gate = { kind: 'allow' };
      for (const listener of listeners) gate = await listener(exec, async () => gate);
      if (gate.kind === 'deny') return { ok: false, denied: gate.reason };
      if (gate.kind === 'ask') {
        asked.push(gate);
        if (approval !== 'allowed-once') return { ok: false, denied: approval };
      }
      return definitions.get(SKILL_SYNC_TOOL).execute(args, { callId, signal: exec.signal });
    },
  };
}

/** Gateway address for every Bridge of one test. `down()` points them at a closed port: a stopped Gateway. */
async function network(f) {
  const closed = createServer().listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const dead = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  const net = { port: f.port, down() { net.port = dead; }, up() { net.port = f.port; } };
  return net;
}
function transport(f, net, log) {
  return { origin, send(input) {
    log(input);
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: net.port, servername: hostname, ca: f.cert, agent: false, method: input.method, path: input.path,
        headers: { host: hostname, accept: 'application/json', ...(input.body ? { 'content-type': 'application/json' } : {}), ...input.headers } }, res => {
        let text = '';
        res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('error', reject)
          .on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
      });
      req.on('error', reject).end(input.body);
    });
  } };
}

/**
 * One library-mode Bridge on a fresh temporary user root and `platformSkillRoot`. `link` puts the user root behind a
 * symlink to the real directory. Only the applied policy and trust bootstrap are injected, as in the P1 probes.
 */
function libraryHost(t, f, net, hostId, { link = false } = {}) {
  const base = realpathSync(mkdtempSync(join(f.root, 'library-host-')));
  const real = join(base, 'skills-real');
  mkdirSync(real);
  const userRoot = link ? join(base, 'skills-link') : real;
  if (link) symlinkSync(real, userRoot, process.platform === 'win32' ? 'junction' : 'dir');
  const privateRoot = join(base, 'platform-skills');
  mkdirSync(privateRoot);
  const key = f.hosts.get(hostId);
  const policy = { hostId, mode: 'exclusive', exclusiveOwnerAccountId: f.accountId, policyRevision: 1,
    members: [{ accountId: f.accountId, status: 'enabled', membershipEpoch: 1 }] };
  const http = [];
  const plane = new PlatformPlane({ hostId, hostName: 'fixture', platformId: f.store.issuer, origin, dataDir: mkdtempSync(join(f.root, 'plane-')),
    transport: transport(f, net, input => http.push(input.path)), dshVersion: 'test', bridgeVersion: 'test',
    hostIdentity: { publicKey: Buffer.from(key.publicKey, 'base64url'), privateKey: key.privateKey.export({ format: 'der', type: 'pkcs8' }) } });
  plane.time = () => ({ trusted: true, now: Date.now(), lastTrustedNow: 0 });
  plane.claim = { ownerId: f.accountId };
  plane.currentBusinessPolicy = () => ({ policy, checkedAt: Date.now() });
  t.after(() => plane.stop());
  const channel = plane.skillChannel({ library: true });
  const calls = [];
  const logged = (kind, call) => (method, data) => { calls.push({ kind, method, data }); return call(method, data); };
  const wrapped = { ...channel,
    request: logged('request', channel.request), upload: logged('upload', channel.upload), library: logged('library', channel.library),
    trust: () => ({ issuer: f.store.issuer, keyset: f.signing.trust.currentKeyset(), time: plane.time(), verify: verifyEd25519 }) };
  const logs = [];
  const lib = new HostSkillLibrary({ privateRoot, userRoot, channel: wrapped, quietMs: 0, watch: noWatch,
    now: () => Math.floor(performance.timeOrigin + performance.now()),
    log: (level, message) => logs.push(`${level}: ${message}`) });
  t.after(() => lib.stop());
  const pipeline = dsh();
  new SkillSyncTool({ library: lib, tools: pipeline.tools, on: pipeline.on });
  const host = {
    hostId, base, real, userRoot, privateRoot, lib, channel: wrapped, calls, http, logs, pipeline,
    tool: args => pipeline.call(args),
    status: slug => lib.status().skills.find(item => item.slug === slug),
    uploads: () => calls.filter(call => call.kind === 'upload' && call.method === 'begin'),
    async sync(times = 3) { for (let i = 0; i < times; i++) await lib.sync(); },
    /** Preview through the tool, then confirm with the approval answered "allowed once". */
    async approve(args) {
      const preview = await host.tool(args);
      assert.equal(preview.ok, true, JSON.stringify(preview));
      const done = await host.tool({ action: 'confirm', previewToken: preview.previewToken });
      await lib.sync();
      return done;
    },
  };
  return host;
}

const settle = async (...hosts) => { for (let i = 0; i < 3; i++) for (const host of hosts) await host.lib.sync(); };
const libraryItems = async host => (await host.channel.library('list', { ownerKind: 'personal', limit: 50 })).items;
const releases = (f, skillId) => f.store.db.prepare('SELECT count(*) AS n FROM platform_skill_releases WHERE skill_id=?').get(skillId).n;
/** SKILL.md stored at Gateway for one candidate, read back from the artifact store. */
async function storedBody(f, candidateId) {
  const row = f.store.db.prepare('SELECT manifest_digest,bundle_digest,tree_digest,bytes FROM platform_skill_candidates WHERE candidate_id=?').get(candidateId);
  const { files } = unpackSkillBundle((await f.api.skillUploads.files.inspect(row)).data);
  return files.find(file => file.path === 'SKILL.md').data.toString('utf8');
}

/** A takes over alpha and beta; B takes over an empty root and receives both. */
async function baseline(t, withNode = false) {
  const f = await fixture(t, withNode, { skillLibrary: true });
  const net = await network(f);
  const [first, second] = f.targets;
  const a = libraryHost(t, f, net, first.targetId, { link: true });
  const b = libraryHost(t, f, net, second.targetId);
  writeSkill(a.real, 'alpha');
  writeSkill(a.real, 'beta');
  for (const host of [a, b]) {
    await host.lib.sync();
    assert.equal((await host.approve({ action: 'takeover' })).ok, true);
  }
  await settle(a, b);
  for (const host of [a, b]) for (const slug of ['alpha', 'beta']) assert.equal(host.status(slug)?.status, 'synced', `${host.hostId} ${slug}`);
  return { f, net, a, b, p: publisher(f) };
}

// ---- 1. takeover on two computers ---------------------------------------------------------------------------------

test('takeover: A backs up and publishes; on B same content is installed, different content conflicts, B-only skills reach A', async t => {
  const f = await fixture(t, false, { skillLibrary: true });
  const net = await network(f);
  const [first, second] = f.targets;
  const a = libraryHost(t, f, net, first.targetId, { link: true });
  const b = libraryHost(t, f, net, second.targetId);
  writeSkill(a.real, 'alpha', 'Shared alpha body.\n');
  writeSkill(a.real, 'beta', 'Beta as written on A.\n');
  writeSkill(b.real, 'alpha', 'Shared alpha body.\n');
  writeSkill(b.real, 'beta', 'Beta as written on B.\n');
  writeSkill(b.real, 'gamma', 'Only on B.\n');
  const beforeA = snapshot(a.real), beforeB = snapshot(b.real);
  // Before takeover nothing is uploaded and nothing is written.
  await a.sync(); await b.sync();
  assert.equal(a.calls.length + b.calls.length, 0);
  assert.equal(existsSync(join(a.privateRoot, 'library')), false);

  const takenA = await a.approve({ action: 'takeover' });
  assert.equal(takenA.ok, true, JSON.stringify(takenA));
  assert.deepEqual(takenA.imported, ['alpha', 'beta']);
  assert.match(a.pipeline.asked.at(-1).displayReason.en, /alpha, beta/);
  // Verified full backup of the real tree; the link target is recorded.
  const backups = join(a.privateRoot, 'library', 'backups');
  const [stamp] = readdirSync(backups);
  const listing = JSON.parse(readFileSync(join(backups, stamp, 'manifest.json'), 'utf8'));
  assert.equal(listing.link, a.real);
  assert.deepEqual(listing.files.map(file => file.path).sort(), Object.keys(beforeA).sort());
  for (const file of listing.files) assert.equal(readFileSync(join(backups, stamp, 'tree', file.path), 'utf8'), beforeA[file.path]);
  await a.sync();
  const items = await libraryItems(a);
  assert.deepEqual(items.map(item => item.slug).sort(), ['alpha', 'beta']);
  for (const item of items) {
    assert.equal(item.publishMode, 'auto');
    assert.match(item.currentVersion, /^p\.\d{14}\.[0-9a-f]{8}$/);
    assert.deepEqual(item.targets.map(target => target.targetId).sort(), [first.targetId, second.targetId].sort());
  }
  assert.equal(a.status('alpha').status, 'synced');
  assert.deepEqual(snapshot(a.real), beforeA, 'A is unchanged by its own publication');

  const takenB = await b.approve({ action: 'takeover' });
  assert.equal(takenB.ok, true, JSON.stringify(takenB));
  await settle(b, a);
  const skill = slug => items.find(item => item.slug === slug)?.skillId;
  // Same name, same content: installed, nothing uploaded for it.
  assert.equal(b.status('alpha').status, 'synced');
  assert.equal(b.status('alpha').skillId, skill('alpha'));
  assert.ok(!b.uploads().some(call => call.data.skillId === skill('alpha') || call.data.newSkill?.slug === 'alpha'));
  assert.equal((await deliveryOf(publisher(f), skill('alpha'), second.targetId)).state, 'applied');
  // Same name, other content: conflict, B's folder untouched; its copy waits at Gateway as a conflict candidate.
  assert.equal(b.status('beta').status, 'conflict');
  assert.equal(bodyOf(b.real, 'beta'), beforeB['beta/SKILL.md']);
  const beta = (await libraryItems(b)).find(item => item.slug === 'beta');
  assert.equal(beta.currentVersion, items.find(item => item.slug === 'beta').currentVersion, 'B did not replace the published beta');
  const betaConflict = beta.candidates.find(c => c.state === 'conflict');
  assert.ok(betaConflict, 'B\'s beta is kept at Gateway as a conflict');
  assert.match(await storedBody(f, betaConflict.candidateId), /Beta as written on B/);
  assert.match(bodyOf(a.real, 'beta'), /Beta as written on A/);
  // Only on B: imported as a new skill and installed on A.
  assert.equal(b.status('gamma').status, 'synced');
  assert.equal(bodyOf(a.real, 'gamma'), beforeB['gamma/SKILL.md']);
  assert.equal(a.status('gamma').status, 'synced');
  assert.equal(existsSync(join(a.real, 'gamma', 'manifest.yaml')), false);
  assert.deepEqual(snapshot(b.real), beforeB, 'B\'s user root is byte-identical');
});

// ---- 2. edit and propagate ----------------------------------------------------------------------------------------

test('an edit on A auto-publishes with a generated version, lands on B, and the landing never uploads again', async t => {
  const { a, b } = await baseline(t);
  const skillId = a.status('alpha').skillId;
  const before = (await libraryItems(a)).find(item => item.skillId === skillId);
  const uploadsA = a.uploads().length, uploadsB = b.uploads().length;
  writeSkill(a.real, 'alpha', 'Edited on A.\n');
  await a.sync();
  assert.equal(a.uploads().length, uploadsA + 1);
  const after = (await libraryItems(a)).find(item => item.skillId === skillId);
  assert.notEqual(after.currentReleaseId, before.currentReleaseId);
  assert.match(after.currentVersion, /^p\.\d{14}\.[0-9a-f]{8}$/);
  assert.notEqual(after.currentVersion, before.currentVersion);
  await settle(b, a);
  assert.match(bodyOf(b.real, 'alpha'), /Edited on A/);
  assert.equal(b.status('alpha').status, 'synced');
  assert.equal(existsSync(join(b.real, 'alpha', 'manifest.yaml')), false);
  await settle(b, a);
  assert.equal(b.uploads().length, uploadsB, 'B\'s landing is not uploaded back');
  assert.equal(a.uploads().length, uploadsA + 1, 'A\'s own release is not uploaded again');
  assert.equal((await libraryItems(a)).find(item => item.skillId === skillId).currentReleaseId, after.currentReleaseId);
});

// ---- 3. concurrent edits --------------------------------------------------------------------------------------------

test('concurrent edits: first publishes, the later stays local as a conflict; choosing Gateway keeps both retrievable', async t => {
  const { f, a, b } = await baseline(t);
  const skillId = a.status('alpha').skillId;
  const base = (await libraryItems(a)).find(item => item.skillId === skillId);
  writeSkill(a.real, 'alpha', 'Concurrent edit on A.\n');
  writeSkill(b.real, 'alpha', 'Concurrent edit on B.\n');
  await a.sync();
  await b.sync();
  const item = (await libraryItems(b)).find(entry => entry.skillId === skillId);
  assert.notEqual(item.currentReleaseId, base.currentReleaseId);
  const conflict = item.candidates.find(c => c.state === 'conflict');
  assert.ok(conflict, 'B\'s edit is a conflict candidate');
  assert.match(bodyOf(b.real, 'alpha'), /Concurrent edit on B/);
  assert.equal(b.status('alpha').status, 'conflict');
  await settle(a);
  assert.match(bodyOf(a.real, 'alpha'), /Concurrent edit on A/);
  const diff = await b.tool({ action: 'diff', slug: 'alpha' });
  assert.equal(diff.ok, true);
  assert.match(readFileSync(join(diff.locations.gateway, 'SKILL.md'), 'utf8'), /Concurrent edit on A/);
  assert.match(readFileSync(join(diff.locations.local, 'SKILL.md'), 'utf8'), /Concurrent edit on B/);

  const resolved = await b.approve({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  await settle(b);
  assert.match(bodyOf(b.real, 'alpha'), /Concurrent edit on A/);
  assert.equal(b.status('alpha').status, 'synced');
  // Both versions can be found again: Gateway's release and candidate, and the backup B made before replacing.
  const published = f.store.db.prepare('SELECT candidate_id FROM platform_skill_releases WHERE release_id=?').get(item.currentReleaseId).candidate_id;
  assert.match(await storedBody(f, published), /Concurrent edit on A/);
  assert.match(await storedBody(f, conflict.candidateId), /Concurrent edit on B/);
  const fromB = await b.channel.library('diff', { skillId, fromId: base.currentReleaseId, toId: conflict.candidateId });
  // The generated version also changes manifest.yaml.
  assert.deepEqual(fromB.files.filter(file => file.path !== 'manifest.yaml'), [{ path: 'SKILL.md', change: 'modified' }]);
  assert.match(fromB.after.version, /^p\.\d{14}\.[0-9a-f]{8}$/);
  const backups = join(b.privateRoot, 'library', 'backups');
  assert.ok(readdirSync(backups).some(stamp => existsSync(join(backups, stamp, 'alpha', 'SKILL.md'))
    && /Concurrent edit on B/.test(readFileSync(join(backups, stamp, 'alpha', 'SKILL.md'), 'utf8'))));
  const uploads = b.uploads().length;
  await settle(b, a);
  assert.equal(b.uploads().length, uploads, 'the landed Gateway version is not uploaded');
});

// ---- 4. local deletion ------------------------------------------------------------------------------------------------

test('a folder deleted on B waits for confirmation; confirming retires it everywhere, restoring brings it back on both', async t => {
  const { f, a, b } = await baseline(t);
  const skillId = b.status('beta').skillId;
  const beforeA = snapshot(a.real);
  rmSync(join(b.real, 'beta'), { recursive: true });
  await settle(b, a);
  assert.equal(b.status('beta').status, 'delete-pending');
  assert.equal(existsSync(join(b.real, 'beta')), false, 'not rebuilt');
  assert.deepEqual(snapshot(a.real), beforeA, 'A is unchanged');
  assert.ok(!b.calls.some(call => call.method === 'remove'));
  assert.equal((await libraryItems(a)).find(item => item.skillId === skillId).retiredRevision, undefined);

  const confirmed = await b.approve({ action: 'preview', operation: 'confirm-delete', slug: 'beta' });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  assert.deepEqual(b.calls.filter(call => call.method === 'remove').map(call => call.data.mode), ['retire']);
  await settle(a, b);
  assert.equal(existsSync(join(a.real, 'beta')), false, 'A\'s folder is removed by the verified removal');
  assert.ok(existsSync(join(a.real, 'alpha', 'SKILL.md')));
  assert.equal(a.status('beta').status, 'retired');
  assert.equal(b.status('beta').status, 'retired');
  assert.ok((await libraryItems(a)).find(item => item.skillId === skillId).retiredRevision > 0);

  const restored = await a.approve({ action: 'preview', operation: 'restore', slug: 'beta' });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  await settle(a, b);
  assert.equal(bodyOf(a.real, 'beta'), beforeA['beta/SKILL.md']);
  assert.equal(bodyOf(b.real, 'beta'), beforeA['beta/SKILL.md']);
  assert.equal(a.status('beta').status, 'synced');
  assert.equal(b.status('beta').status, 'synced');
  assert.ok(f);
});

// ---- 5. unplugged volume and Gateway outage ------------------------------------------------------------------------

test('an unplugged root pauses A without uploads or deletions; during a Gateway outage B\'s files stay as they are', async t => {
  const { net, a, b } = await baseline(t);
  const moved = `${a.real}-unplugged`;
  const beforeA = snapshot(a.real);
  renameSync(a.real, moved);
  const http = a.http.length;
  writeSkill(b.real, 'alpha', 'Edited on B while A is unplugged.\n');
  await settle(b, a);
  assert.equal(a.lib.status().paused, 'root-unavailable');
  assert.equal(a.http.length, http, 'no request at all while paused');
  assert.equal(existsSync(a.real), false, 'no substitute directory behind the link');
  assert.deepEqual(snapshot(moved), beforeA, 'nothing written or deleted on the unplugged volume');
  renameSync(moved, a.real);
  await settle(a);
  assert.equal(a.lib.status().paused, undefined);
  assert.match(bodyOf(a.real, 'alpha'), /Edited on B while A is unplugged/);

  // Gateway stops: B keeps its files and a local edit, only postpones, and uploads after Gateway is back.
  await settle(b);
  net.down();
  writeSkill(b.real, 'beta', 'Edited on B during the outage.\n');
  const beforeB = snapshot(b.real);
  await settle(b);
  assert.deepEqual(snapshot(b.real), beforeB);
  assert.equal(b.lib.status().paused, undefined);
  assert.notEqual(b.status('beta').status, 'synced');
  net.up();
  await settle(b, a);
  assert.equal(b.status('beta').status, 'synced');
  assert.match(bodyOf(a.real, 'beta'), /Edited on B during the outage/);
  assert.deepEqual(snapshot(b.real), beforeB);
});

// ---- 6. kind and node inventory --------------------------------------------------------------------------------------

test('kind "Bot starts, computer runs" via the library channel publishes nothing; node inventory lists it with A and B installed', async t => {
  const { f, a, b } = await baseline(t, true);
  const skillId = a.status('alpha').skillId;
  const before = (await libraryItems(a)).find(item => item.skillId === skillId);
  const count = releases(f, skillId);
  const { targetId, botId, spaceId } = f.nodeTarget;
  const kind = await a.approve({ action: 'preview', operation: 'kind', slug: 'alpha', executors: ['dsh'], bots: [{ targetId, botId, spaceId }] });
  assert.equal(kind.ok, true, JSON.stringify(kind));
  assert.ok(a.calls.some(call => call.kind === 'library' && call.method === 'kind'));
  const after = (await libraryItems(a)).find(item => item.skillId === skillId);
  assert.equal(releases(f, skillId), count, 'no new version');
  assert.equal(after.currentReleaseId, before.currentReleaseId);
  assert.ok(after.targets.some(target => target.targetKind === 'node' && target.targetId === targetId));
  await settle(a, b);
  assert.equal(a.status('alpha').status, 'synced');

  // The Bot Runtime's inventory cache, with real node proofs.
  const inventory = new BotSkillInventoryCache(targetId, async body => {
    const res = await f.endpoint(f.nodeTarget, 'inventory', body);
    if (res.status !== 200) throw Object.assign(new Error(res.text), { status: res.status });
    return JSON.parse(res.text);
  });
  await inventory.refresh();
  const current = inventory.current();
  assert.equal(current.state, 'ok');
  assert.ok(isSkillInventoryResponse({ items: current.items }));
  assert.deepEqual(current.items.map(item => item.slug), ['alpha']);
  const [row] = current.items;
  assert.deepEqual(row.bots, [{ botId, spaceId }]);
  assert.deepEqual([...row.hosts].sort((x, y) => x.hostId.localeCompare(y.hostId)),
    [{ hostId: a.hostId, installed: true }, { hostId: b.hostId, installed: true }].sort((x, y) => x.hostId.localeCompare(y.hostId)));
});

// ---- 7. mixed versions -------------------------------------------------------------------------------------------------

test('a library Bridge on a Gateway without library mode reports it unsupported, uploads nothing and writes nothing', async t => {
  const f = await fixture(t, false);
  const net = await network(f);
  const a = libraryHost(t, f, net, f.targets[0].targetId, { link: true });
  writeSkill(a.real, 'alpha');
  const before = snapshot(a.real);
  await a.sync();
  const preview = await a.tool({ action: 'takeover' });
  assert.equal(preview.ok, true);
  const done = await a.tool({ action: 'confirm', previewToken: preview.previewToken });
  await a.sync();
  const status = await a.tool({ action: 'status' });
  // Safety first: nothing uploaded, nothing written, not taken over.
  assert.equal(done.ok, false);
  assert.equal(status.takenOver, false);
  assert.equal(a.calls.filter(call => call.kind === 'upload').length, 0);
  assert.deepEqual(snapshot(a.real), before);
  assert.equal(existsSync(join(a.privateRoot, 'library', 'state.json')), false);
  assert.deepEqual((await publisher(f).call('list', {})).items, []);
  // Then the report: the old Gateway refuses the library path's challenge like any unknown path.
  assert.deepEqual([done.error, status.gateway], ['gateway-unsupported', 'unsupported']);
});

test('a provider-mode (P1) Bridge plans, downloads and reports as before on a Gateway with library mode', async t => {
  const f = await fixture(t, false, { skillLibrary: true });
  const [first, second] = f.targets;
  const uploaded = await candidate(f.root, (method, body) => f.endpoint(first, method, body),
    { ownerKind: 'personal', ownerId: f.accountId, targets: [first] }, 'review-commit');
  const item = await publisher(f).item(uploaded.skillId);
  assert.ok(item.currentReleaseId, 'auto-published in library mode');
  const host = bridge(t, f, second.targetId);
  await host.h.sync();
  assert.equal((await host.skills.get('review-commit'))?.content, '# Synthetic fixture\n');
  for (const method of ['plan', 'download', 'report']) {
    assert.ok(host.calls.includes(`/api/v1/bridge/resources/skills/${method}`), method);
  }
  const install = await deliveryOf(publisher(f), uploaded.skillId, second.targetId);
  assert.deepEqual([install.state, install.appliedReleaseId], ['applied', item.currentReleaseId]);
  assert.deepEqual(host.warnings, []);
});
