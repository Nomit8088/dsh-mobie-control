// Personal skill library mode (P1-H). Only mkdtemp directories, an in-process signed Gateway stand-in and a simulated
// DSH tool pipeline are used. No DSH profile, personal skill root, service or credential is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  CAP_RESOURCES_V1, CAP_SKILL_LIBRARY_V1, PLATFORM_KEYSET_FRESHNESS_MS, SKILL_LIBRARY_HEADER,
  isSkillLibraryHealthReport, skillSigningBytes,
} from '@dsh-mobile/protocol';
import { packSkillFiles, readSkillDirectory, skillManifestText, unpackSkillBundle, verifySkillBundle } from '@dsh-mobile/protocol/skill-bundle';

/** The library Gateway and hosts accept local paths in file contents. */
const LIBRARY = { localPaths: true };
import { testRoot, trustLeaf } from './trust-fixture.mjs';
import {
  HostSkillLibrary, SkillSyncTool, disabledSkillLibraryStatus, resolveSkillLibraryConfig,
  resolveSkillLibraryConfigDetailed, startHostLibrary, SKILL_SYNC_TOOL,
} from '../src/platform-skill-library.ts';
import { registerSkillLibraryPanel } from '../src/skill-library-panel.ts';
import { PlatformPlane } from '../src/platform-plane.ts';

const hostId = `h_${'1'.repeat(32)}`;
const accountId = `acc_${'A'.repeat(22)}`;
const target = { targetKind: 'host', targetId: hostId, accountId };
const issuer = 'fixture-platform';
const hex = () => randomBytes(16).toString('hex');
const sha = data => createHash('sha256').update(data).digest('hex');
const noWatch = () => ({ on() {}, close() {} });

function tmp(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cetus-library-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeSkill(root, slug, { name = slug, description = 'Synthetic library skill', body = 'Synthetic instructions.\n', files = {}, disable } = {}) {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  const front = [`name: ${name}`, `description: ${description}`, ...(disable === undefined ? [] : [`disable-model-invocation: ${disable}`])];
  writeFileSync(join(dir, 'SKILL.md'), `---\n${front.join('\n')}\n---\n\n${body}`);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** Every file below `dir` with its content, for byte-exact before/after comparisons. */
function snapshot(dir) {
  const out = {};
  const walk = rel => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else out[path] = entry.isSymbolicLink() ? 'link' : readFileSync(join(dir, path), 'utf8');
    }
  };
  if (existsSync(dir)) walk('');
  return out;
}

const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const verifyRaw = (raw, bytes, signature) => verify(null, bytes,
  createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(raw)]), type: 'spki', format: 'der' }), signature);
function signer() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(SPKI.length).toString('base64url');
  return { privateKey, leaf: trustLeaf(publicKey) };
}

/**
 * Gateway stand-in with the library behavior: hosts upload with their identity, matching candidates publish at once,
 * releases are signed and delivered to this host. Same content as the current release returns that release.
 */
function gateway() {
  const key = signer();
  const now = Date.now();
  const keyset = { schemaVersion: 2, issuer, version: 1, issuedAt: now - 1000, expiresAt: now - 1000 + PLATFORM_KEYSET_FRESHNESS_MS,
    root: testRoot.root, keys: [key.leaf], revokedKeys: [] };
  const g = { mode: 'online', library: true, requests: [], skills: new Map(), deliveries: [], uploads: new Map(), reports: [],
    revision: 0, previews: new Map() };
  const signed = (purpose, payload, privateKey = key.privateKey, kid = key.leaf.kid) => {
    const unsigned = { schemaVersion: 1, issuer, purpose, kid, payload };
    return { ...unsigned, signature: sign(null, skillSigningBytes(unsigned), privateKey).toString('base64url') };
  };
  const evidence = release => signed('skill-release', { skillId: release.skillId, releaseId: release.releaseId, version: release.version,
    createdAt: release.createdAt, manifestDigest: release.manifestDigest, bundleDigest: release.bundleDigest, treeDigest: release.treeDigest, bytes: release.bytes });
  const envelope = (delivery, forged) => {
    const time = Date.now();
    const payload = { ...delivery, issuedAt: time - 1000, expiresAt: time + 59_000 };
    if (!forged) return signed('host-skill-delivery', payload);
    const other = signer();
    return signed('host-skill-delivery', payload, other.privateKey, key.leaf.kid);
  };
  g.trust = () => ({ issuer, keyset, time: { trusted: true, now: Date.now(), lastTrustedNow: 0 }, verify: verifyRaw });
  g.release = (skillId, files, manifest) => {
    const bytes = packSkillFiles([...files, { path: 'manifest.yaml', data: Buffer.from(skillManifestText(manifest)) }], LIBRARY);
    const facts = verifySkillBundle(bytes, LIBRARY);
    const release = { skillId, releaseId: `release_${hex()}`, version: manifest.version, createdAt: Date.now(), bytes: bytes.length, data: bytes,
      manifest: facts.manifest, manifestDigest: facts.manifestDigest, bundleDigest: facts.bundleDigest, treeDigest: facts.treeDigest };
    const skill = g.skills.get(skillId);
    skill.releases.push(release);
    skill.current = release;
    skill.revision++;
    return release;
  };
  g.deliver = (skillId, { action = 'install', release = g.skills.get(skillId).current, forged = false } = {}) => {
    const delivery = { deliveryId: `delivery_${hex()}`, skillId, target, grantEpoch: 1, policyRevision: 1, desiredRevision: ++g.revision, action,
      ...(action === 'remove' ? {} : { releaseId: release.releaseId, manifestDigest: release.manifestDigest, bundleDigest: release.bundleDigest,
        treeDigest: release.treeDigest, bytes: release.bytes }) };
    g.deliveries.push({ delivery, release: action === 'remove' ? undefined : release, forged });
    return delivery;
  };
  /** A version made on another computer and published to all of the owner's hosts. */
  g.remote = (skillId, body, { keep = false } = {}) => {
    const skill = g.skills.get(skillId);
    const files = [{ path: 'SKILL.md', data: Buffer.from(`---\nname: ${skill.slug}\ndescription: Synthetic library skill\n---\n\n${body}`) }];
    if (keep) files.push(...unpackSkillBundle(skill.current.data, LIBRARY).files.filter(f => f.path !== 'SKILL.md' && f.path !== 'manifest.yaml'));
    const release = g.release(skillId, files, { ...stripFiles(skill.current.manifest), version: `remote.${g.revision + 1}` });
    g.deliver(skillId);
    return release;
  };
  g.addSkill = (slug, body = 'Gateway instructions.\n') => {
    const skillId = `skill_${hex()}`;
    g.skills.set(skillId, { skillId, slug, name: slug, description: 'Synthetic library skill', revision: 0, releases: [], candidates: [] });
    const files = [{ path: 'SKILL.md', data: Buffer.from(`---\nname: ${slug}\ndescription: Synthetic library skill\n---\n\n${body}`) }];
    g.release(skillId, files, { schema: 1, slug, name: slug, description: 'Synthetic library skill', version: '1.0.0', executors: ['dsh'],
      requiredConnectors: [], requiresSkills: [], resources: [], platforms: ['darwin', 'windows', 'linux'], modelInvocable: true });
    return skillId;
  };
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  const offline = () => { if (g.mode === 'offline') throw new Error('synthetic network failure'); };
  g.request = async (method, data) => {
    offline();
    g.requests.push({ method, data });
    if (method === 'plan') {
      if (g.mode === 'denied') fail('permission/denied');
      if (data.inspectDeliveryId) {
        const found = g.deliveries.find(entry => entry.delivery.deliveryId === data.inspectDeliveryId);
        if (!found) fail('permission/denied');
        return { signedChanges: [envelope(found.delivery, found.forged)], releases: found.release ? [evidence(found.release)] : [],
          nextRevision: data.sinceRevision, resetRequired: false, inspection: { ownerKind: 'personal', state: 'pending' } };
      }
      const changes = g.deliveries.filter(entry => entry.delivery.desiredRevision > data.sinceRevision);
      return { signedChanges: changes.map(entry => envelope(entry.delivery, entry.forged)),
        releases: changes.filter(entry => entry.release).map(entry => evidence(entry.release)),
        nextRevision: Math.max(data.sinceRevision, ...changes.map(entry => entry.delivery.desiredRevision)), resetRequired: false, hasMore: false };
    }
    if (method === 'download') {
      const release = g.deliveries.find(entry => entry.delivery.deliveryId === data.deliveryId)?.release;
      const part = release.data.subarray(data.offset, data.offset + data.length);
      return { bytes: part.toString('base64url'), eof: data.offset + data.length >= release.data.length };
    }
    if (method === 'report') { g.reports.push(data); return { revision: g.revision }; }
    if (method === 'status') return { state: 'unknown' };
    return g.upload(method, data);
  };
  g.upload = async (method, data) => {
    offline();
    if (method !== 'begin' && method !== 'upload' && method !== 'candidate') return g.request(method, data);
    if (g.requests.at(-1)?.data !== data) g.requests.push({ method, data });
    if (g.mode === 'denied') fail('permission/denied');
    if (method === 'begin') {
      const uploadId = `upload_${hex()}`;
      g.uploads.set(uploadId, { begin: data, parts: [] });
      return { uploadId, revision: data.skillId ? g.skills.get(data.skillId).revision : 1, maxChunkBytes: 32768, expiresAt: Date.now() + 600_000 };
    }
    if (method === 'upload') {
      const upload = g.uploads.get(data.uploadId);
      upload.parts.push(Buffer.from(data.chunk, 'base64url'));
      return { nextOffset: data.offset + Buffer.from(data.chunk, 'base64url').length, revision: 1 };
    }
    const upload = g.uploads.get(data.uploadId);
    const bytes = Buffer.concat(upload.parts);
    const facts = verifySkillBundle(bytes, LIBRARY);
    let skillId = upload.begin.skillId;
    if (!skillId) {
      const { newSkill } = upload.begin;
      assert.equal(newSkill.ownerKind, 'personal');
      assert.deepEqual(newSkill.targets, [target]);
      skillId = `skill_${hex()}`;
      g.skills.set(skillId, { skillId, slug: newSkill.slug, name: newSkill.name, description: newSkill.description, revision: 0, releases: [], candidates: [] });
    }
    const skill = g.skills.get(skillId);
    const candidateId = `candidate_${hex()}`;
    const files = facts.manifest.files.filter(file => file.path !== 'manifest.yaml');
    if (skill.current && JSON.stringify(skill.current.manifest.files.filter(file => file.path !== 'manifest.yaml')) === JSON.stringify(files)) {
      return { revision: skill.revision, skillId, candidateId, state: 'published', releaseId: skill.current.releaseId };
    }
    if (skill.current && data.baseReleaseId !== skill.current.releaseId) {
      skill.candidates.push({ candidateId, state: 'conflict', bytes, baseReleaseId: data.baseReleaseId });
      return { revision: skill.revision, skillId, candidateId, state: 'conflict' };
    }
    const contents = JSON.parse(bytes.toString('utf8')).contents;
    const release = g.release(skillId, facts.manifest.files.map((file, i) => ({ path: file.path, data: Buffer.from(contents[i], 'base64url') }))
      .filter(file => file.path !== 'manifest.yaml'), stripFiles(facts.manifest));
    g.deliver(skillId);
    return { revision: skill.revision, skillId, candidateId, state: 'published', releaseId: release.releaseId };
  };
  g.libraryRequest = async (method, data) => {
    offline();
    if (!g.library) throw Object.assign(new Error('skill library unsupported'), { unsupported: true });
    g.requests.push({ method: `library/${method}`, data });
    if (method === 'list') {
      return { items: [...g.skills.values()].map(skill => ({ slug: skill.slug, name: skill.name, description: skill.description,
        ownerKind: 'personal', ownerId: accountId, skillId: skill.skillId, revision: skill.revision, publishMode: 'auto',
        ...(skill.current ? { currentReleaseId: skill.current.releaseId, currentVersion: skill.current.version } : {}),
        ...(skill.retired ? { retiredRevision: skill.retired } : {}),
        candidates: skill.candidates.filter(c => c.state === 'pending' || c.state === 'conflict').map(({ candidateId, state }) => ({ candidateId, state, version: '1.0.0' })) })) };
    }
    if (method === 'preview') {
      const confirmationId = `confirmation_${hex()}`;
      g.previews.set(confirmationId, data);
      return { revision: data.expectedRevision, changeDigest: '7'.repeat(64), confirmationId, expiresAt: Date.now() + 300_000,
        diff: { files: [{ path: 'SKILL.md', change: 'removed' }], scopeChanges: [] } };
    }
    if (!g.previews.has(data.confirmationId)) fail('permission/denied');
    g.previews.delete(data.confirmationId);
    const skill = g.skills.get(data.skillId ?? [...g.skills.values()].find(s => s.candidates.some(c => c.candidateId === data.candidateId))?.skillId);
    skill.revision++;
    if (method === 'remove') {
      skill.retired = skill.revision;
      g.deliver(skill.skillId, { action: 'remove' });
      return { revision: skill.revision, state: 'retired' };
    }
    if (method === 'review' && data.action === 'reject') {
      skill.candidates.find(c => c.candidateId === data.candidateId).state = 'rejected';
      return { revision: skill.revision, state: 'rejected' };
    }
    if (method === 'review') {
      const candidate = skill.candidates.find(c => c.candidateId === data.candidateId);
      const facts = verifySkillBundle(candidate.bytes, LIBRARY);
      const contents = JSON.parse(candidate.bytes.toString('utf8')).contents;
      const release = g.release(skill.skillId, facts.manifest.files.map((file, i) => ({ path: file.path, data: Buffer.from(contents[i], 'base64url') }))
        .filter(file => file.path !== 'manifest.yaml'), stripFiles(facts.manifest));
      g.deliver(skill.skillId);
      return { revision: skill.revision, state: 'published', releaseId: release.releaseId };
    }
    return { revision: skill.revision, ...(method === 'restore' ? { state: 'restored' } : {}) };
  };
  g.channel = {
    kind: 'host', targetId: hostId,
    capabilities: () => [CAP_RESOURCES_V1],
    authority: value => value.targetKind === 'host' && value.targetId === hostId && value.accountId === accountId
      ? { grantEpoch: 1, policyRevision: 1 } : undefined,
    trust: () => g.trust(),
    request: (method, data) => g.request(method, data),
    upload: (method, data) => g.upload(method, data),
    library: (method, data) => g.libraryRequest(method, data),
    accountId: () => accountId,
  };
  g.writes = () => g.requests.filter(r => ['begin', 'upload', 'candidate', 'library/remove', 'library/restore', 'library/review',
    'library/rollback', 'library/kind'].includes(r.method));
  return g;
}
function stripFiles(manifest) {
  const { files, ...rest } = manifest;
  return rest;
}

/** Library on fresh temporary roots. `link` puts the user root behind a symlink or junction. */
function setup(t, { link = false, threshold, gw = gateway() } = {}) {
  const base = tmp(t);
  const real = join(base, 'skills-real');
  mkdirSync(real);
  const userRoot = link ? join(base, 'skills-link') : real;
  if (link) symlinkSync(real, userRoot, process.platform === 'win32' ? 'junction' : 'dir');
  const privateRoot = join(base, 'private');
  mkdirSync(privateRoot);
  const logs = [];
  const make = () => {
    const lib = new HostSkillLibrary({ privateRoot, userRoot, channel: gw.channel, quietMs: 0, watch: noWatch,
      log: (level, message) => logs.push(`${level}: ${message}`), ...(threshold ? { missingThreshold: threshold } : {}) });
    t.after(() => lib.stop());
    return lib;
  };
  return { base, real, userRoot, privateRoot, gw, logs, make, lib: make() };
}

/** Simulated DSH tool pipeline: one `tools/pre-execute` listener, then the approval service, then dispatch. */
function dsh() {
  const definitions = new Map();
  const listeners = [];
  const asked = [];
  let n = 0;
  const host = {
    asked, definitions,
    tools: { register(definition) { definitions.set(definition.name, definition); return () => definitions.delete(definition.name); } },
    on(event, handler) { if (event === 'tools/pre-execute') listeners.push(handler); return () => listeners.splice(listeners.indexOf(handler), 1); },
    async call(args, approval = 'allowed-once') {
      const callId = `call_${++n}`;
      const exec = { callId, name: SKILL_SYNC_TOOL, arguments: args, signal: new AbortController().signal };
      let gate = { kind: 'allow' };
      for (const listener of listeners) gate = await listener(exec, async () => gate);
      if (gate.kind === 'deny') return { denied: gate.reason };
      if (gate.kind === 'ask') {
        asked.push(gate);
        if (approval !== 'allowed-once') return { denied: approval };
      }
      return { value: await definitions.get(SKILL_SYNC_TOOL).execute(args, { callId, signal: exec.signal }) };
    },
    /** A dispatch that never passed this plugin's gate, e.g. another listener answered `allow` first. */
    async direct(args) {
      return definitions.get(SKILL_SYNC_TOOL).execute(args, { callId: `call_${++n}`, signal: new AbortController().signal });
    },
  };
  return host;
}

async function takeover(s, host = dsh()) {
  const tool = new SkillSyncTool({ library: s.lib, tools: host.tools, on: host.on });
  const preview = (await host.call({ action: 'takeover' })).value;
  assert.equal(preview.ok, true);
  const confirmed = await host.call({ action: 'confirm', previewToken: preview.previewToken });
  assert.equal(confirmed.value.ok, true, JSON.stringify(confirmed));
  await s.lib.sync();
  return { tool, host };
}
const statusOf = (lib, slug) => lib.status().skills.find(item => item.slug === slug);

// ---- configuration ----------------------------------------------------------------------------------------------

test('library mode is off by default and an off switch never resolves or reads the user root', t => {
  const logs = [];
  const log = (level, message) => logs.push(message);
  const root = tmp(t);
  assert.equal(resolveSkillLibraryConfig({ platformSkillRoot: root }, log), undefined);
  assert.equal(resolveSkillLibraryConfig({ platformSkillRoot: root, platformSkillLibrary: { enabled: false, userRoot: '/definitely/not/read' } }, log), undefined);
  assert.deepEqual(logs, []);
  // Enabled needs an explicit absolute user root and the private state root. Nothing is guessed from a DSH home.
  assert.equal(resolveSkillLibraryConfig({ platformSkillRoot: root, platformSkillLibrary: { enabled: true } }, log), undefined);
  assert.equal(resolveSkillLibraryConfig({ platformSkillRoot: root, platformSkillLibrary: { enabled: true, userRoot: 'relative/skills' } }, log), undefined);
  assert.equal(resolveSkillLibraryConfig({ platformSkillLibrary: { enabled: true, userRoot: join(root, 'skills') } }, log), undefined);
  assert.equal(logs.length, 3);
  assert.ok(logs.every(line => !line.includes(root)));
  const resolved = resolveSkillLibraryConfig({ platformSkillRoot: root, platformSkillEditEnabled: true,
    platformSkillLibrary: { enabled: true, userRoot: join(root, 'skills') } }, log);
  assert.deepEqual(resolved, { privateRoot: root, userRoot: join(root, 'skills'), missingThreshold: { count: 3, ratio: 0.2 } });
  // The edit copies are ignored in library mode, with a log line.
  assert.equal(logs.length, 4);
});

test('overlapping private and user roots pause before any scan', async t => {
  const base = tmp(t);
  writeSkill(base, 'alpha');
  const gw = gateway();
  const lib = new HostSkillLibrary({ privateRoot: join(base, 'alpha'), userRoot: base, channel: gw.channel, quietMs: 0, watch: noWatch, log: () => {} });
  t.after(() => lib.stop());
  await lib.sync();
  assert.equal(lib.status().paused, 'root-overlap');
  assert.deepEqual(lib.status().skills, []);
  assert.equal(gw.requests.length, 0);
});

// ---- roots and scanning -----------------------------------------------------------------------------------------

test('a linked user root is resolved once; an unmounted or replaced root pauses without a substitute', async t => {
  const s = setup(t, { link: true });
  writeSkill(s.real, 'alpha');
  await s.lib.sync();
  assert.equal(s.lib.status().paused, undefined);
  assert.equal(statusOf(s.lib, 'alpha').status, 'candidate');
  // Unplugged volume: pause, never recreate the directory behind the link.
  renameSync(s.real, `${s.real}-away`);
  await s.lib.sync();
  assert.equal(s.lib.status().paused, 'root-unavailable');
  assert.equal(existsSync(s.real), false);
  renameSync(`${s.real}-away`, s.real);
  await s.lib.sync();
  assert.equal(s.lib.status().paused, undefined);
  // Same path, different directory: the identity changed.
  rmSync(s.userRoot);
  const other = join(s.base, 'other-real');
  mkdirSync(other);
  writeSkill(other, 'alpha');
  symlinkSync(other, s.userRoot, process.platform === 'win32' ? 'junction' : 'dir');
  await s.lib.sync();
  assert.equal(s.lib.status().paused, 'root-changed');
  assert.equal(s.gw.requests.length, 0);
  assert.ok(!JSON.stringify(s.lib.status()).includes(s.base));
});

test('scan classifies one-level skill folders without paths or contents', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha', { files: { 'references/notes.md': 'Plain reference.\n' }, disable: true });
  writeSkill(s.real, 'leaky', { body: 'Use token: abcdef123 for the call.\n' });
  writeSkill(s.real, 'localpath', { body: 'Open /Users/someone/private/notes before use.\n' });
  writeSkill(s.real, 'longdesc', { description: 'd'.repeat(1024) });
  writeSkill(s.real, 'refcode', { files: { 'scripts/run.py': 'token = get_token()\nsecret = os.environ["X"]\n',
    'references/cw-env.example.mac.json': '{}\n' } });
  writeSkill(s.real, 'toolong', { description: 'd'.repeat(1025) });
  writeSkill(s.real, 'strayfile', { files: { 'notes.txt': 'Not in an allowed folder.\n' } });
  writeSkill(s.real, 'huge', { files: { 'references/big.md': 'x'.repeat(1024 * 1024 + 1) } });
  writeSkill(s.real, 'renamed', { name: 'other-name' });
  writeSkill(s.real, 'packaged', { files: { 'manifest.yaml': '{"schema":1}\n' } });
  writeSkill(s.real, 'binary', { files: { 'references/blob.md': Buffer.from([0xff, 0xfe, 0x00]) } });
  const linked = writeSkill(s.base, 'outside');
  symlinkSync(linked, join(s.real, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  writeSkill(s.real, '.hidden');
  writeSkill(s.real, '.system');
  writeFileSync(join(s.real, 'loose.md'), '---\nname: loose\ndescription: x\n---\nLoose file.\n');
  mkdirSync(join(s.real, 'no-skill-file'));
  writeFileSync(join(s.real, '.DS_Store'), 'metadata');
  writeFileSync(join(s.real, 'alpha', '.DS_Store'), 'metadata');
  const before = snapshot(s.real);
  await s.lib.sync();
  const view = Object.fromEntries(s.lib.status().skills.map(item => [item.slug, item.status === 'candidate' ? 'ok' : item.reason]));
  assert.deepEqual(view, { alpha: 'ok', binary: 'unreadable', huge: 'too-large', leaky: 'sensitive', linked: 'link', localpath: 'ok',
    longdesc: 'ok', packaged: 'manifest', refcode: 'ok', renamed: 'manifest', strayfile: 'path', toolong: 'manifest' });
  // Local paths are a notice in a personal library, never a rejection. Credentials stay rejected.
  assert.equal(statusOf(s.lib, 'localpath').notice, 'local-path');
  assert.equal(statusOf(s.lib, 'alpha').notice, undefined);
  assert.equal(statusOf(s.lib, 'alpha').modelInvocable, false);
  const text = JSON.stringify(s.lib.status());
  assert.ok(!text.includes(s.base) && !text.includes('Synthetic instructions') && !text.includes('notes'));
  // Read only: the user root and the private root are unchanged, and Gateway was not asked anything.
  assert.deepEqual(snapshot(s.real), before);
  assert.deepEqual(readdirSync(s.privateRoot), []);
  assert.equal(s.gw.requests.length, 0);
});

// ---- takeover -----------------------------------------------------------------------------------------------------

test('agents/, assets/, README.md and local paths are managed; caches and editor files stay local and survive landing', async t => {
  const s = setup(t);
  writeSkill(s.real, 'tooling', { body: 'Run C:\\work\\tool or /Volumes/EXT/tool.\n', files: {
    'README.md': 'Readme.\n', 'agents/openai.yaml': 'display: Tooling\n', 'assets/icon.svg': '<svg/>\n', 'scripts/run.py': 'print(1)\n',
    'scripts/__pycache__/run.cpython-315.pyc': 'cache', '.gitignore': '__pycache__/\n', '.pytest_cache/README.md': 'cache' } });
  await s.lib.sync();
  assert.equal(statusOf(s.lib, 'tooling').status, 'candidate');
  assert.equal(statusOf(s.lib, 'tooling').notice, 'local-path');
  await takeover(s);
  await s.lib.sync();
  const skillId = statusOf(s.lib, 'tooling').skillId;
  const sent = verifySkillBundle(Buffer.concat(s.gw.uploads.values().next().value.parts), { localPaths: true });
  assert.deepEqual(sent.manifest.files.map(f => f.path),
    ['README.md', 'SKILL.md', 'agents/openai.yaml', 'assets/icon.svg', 'manifest.yaml', 'scripts/run.py']);
  // A new version from another computer replaces the folder; local-only files are carried over unchanged.
  s.gw.remote(skillId, 'Version two at /Users/someone/tool.\n', { keep: true });
  await s.lib.sync();
  assert.match(readFileSync(join(s.real, 'tooling', 'SKILL.md'), 'utf8'), /Version two/);
  assert.equal(readFileSync(join(s.real, 'tooling', '.gitignore'), 'utf8'), '__pycache__/\n');
  assert.equal(readFileSync(join(s.real, 'tooling', 'scripts', '__pycache__', 'run.cpython-315.pyc'), 'utf8'), 'cache');
  assert.equal(readFileSync(join(s.real, 'tooling', '.pytest_cache', 'README.md'), 'utf8'), 'cache');
  assert.equal(statusOf(s.lib, 'tooling').status, 'synced');
});

test('takeover requires an approved confirm, verifies a full backup, then imports only eligible skills', async t => {
  const s = setup(t, { link: true });
  writeSkill(s.real, 'alpha', { files: { 'templates/form.md': 'Form.\n' } });
  writeSkill(s.real, 'leaky', { body: 'token: abcdefabcdef\n' });
  writeFileSync(join(s.real, 'loose.md'), 'Loose.\n');
  const before = snapshot(s.real);
  for (let i = 0; i < 2; i++) await s.lib.sync();
  assert.equal(s.gw.requests.length, 0);
  assert.equal(existsSync(join(s.privateRoot, 'library')), false);
  const host = dsh();
  new SkillSyncTool({ library: s.lib, tools: host.tools, on: host.on });
  const preview = (await host.call({ action: 'takeover' })).value;
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.summary.importable, ['alpha']);
  assert.deepEqual(preview.summary.skipped, [{ slug: 'leaky', reason: 'sensitive' }]);
  // Without an approval answer nothing is copied or uploaded.
  assert.deepEqual(await host.call({ action: 'confirm', previewToken: preview.previewToken }, 'unavailable'), { denied: 'unavailable' });
  assert.equal(existsSync(join(s.privateRoot, 'library')), false);
  assert.equal(s.gw.writes().length, 0);
  const done = await host.call({ action: 'confirm', previewToken: preview.previewToken });
  assert.equal(done.value.ok, true);
  assert.match(host.asked.at(-1).displayReason.en, /alpha/);
  assert.ok(host.asked.at(-1).displayReason.zh);
  // Backup: whole real tree, file list with SHA-256, the link target recorded.
  const backups = join(s.privateRoot, 'library', 'backups');
  const [stamp] = readdirSync(backups);
  assert.match(stamp, /^\d{8}T\d{6}Z/);
  const listing = JSON.parse(readFileSync(join(backups, stamp, 'manifest.json'), 'utf8'));
  assert.equal(listing.link, s.real);
  assert.deepEqual(listing.files.map(file => file.path).sort(), Object.keys(before).sort());
  for (const file of listing.files) {
    assert.equal(sha(readFileSync(join(backups, stamp, 'tree', file.path))), file.sha256);
    assert.equal(file.sha256, sha(readFileSync(join(s.real, file.path))));
  }
  await s.lib.sync();
  const begins = s.gw.requests.filter(r => r.method === 'begin');
  assert.deepEqual(begins.map(r => r.data.newSkill.slug), ['alpha']);
  const candidate = s.gw.requests.find(r => r.method === 'candidate').data;
  assert.equal(candidate.baseReleaseId, undefined);
  assert.match(candidate.manifest.version, /^p\.\d{14}\.[0-9a-f]{8}$/);
  assert.deepEqual(candidate.manifest.executors, ['dsh']);
  assert.deepEqual(candidate.manifest.platforms, ['darwin', 'windows', 'linux']);
  // The published release came back. Equal content: recorded as installed, nothing rewritten, no manifest.yaml.
  await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  assert.deepEqual(snapshot(s.real), before);
  assert.ok(s.gw.reports.some(report => report.state === 'applied'));
  assert.equal(statusOf(s.lib, 'leaky').status, 'unmanaged');
});

test('a same-name Gateway skill becomes the installed base when equal and a conflict when different', async t => {
  const s = setup(t);
  const equal = s.gw.addSkill('same', 'Shared body.\n');
  const differs = s.gw.addSkill('differs', 'Gateway body.\n');
  writeSkill(s.real, 'same', { body: 'Shared body.\n' });
  writeSkill(s.real, 'differs', { body: 'Local body.\n' });
  await s.lib.sync();
  await takeover(s);
  assert.equal(s.gw.requests.filter(r => r.method === 'begin').length, 0);
  assert.equal(statusOf(s.lib, 'same').status, 'adopt-pending');
  s.gw.deliver(equal);
  s.gw.deliver(differs);
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'same').status, 'synced');
  assert.equal(statusOf(s.lib, 'differs').status, 'conflict');
  assert.match(readFileSync(join(s.real, 'differs', 'SKILL.md'), 'utf8'), /Local body/);
  const begin = s.gw.requests.find(r => r.method === 'begin');
  assert.equal(begin.data.skillId, differs);
  assert.equal(s.gw.requests.find(r => r.method === 'candidate').data.baseReleaseId, undefined);
});

// ---- landing, local edits and imports ---------------------------------------------------------------------------

test('new releases replace clean folders atomically and never overwrite local edits', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha', { body: 'Version one.\n' });
  await s.lib.sync();
  const { host } = await takeover(s);
  await s.lib.sync();
  const skillId = statusOf(s.lib, 'alpha').skillId;
  const first = s.gw.skills.get(skillId).current;
  s.gw.remote(skillId, 'Version two.\n');
  await s.lib.sync();
  assert.match(readFileSync(join(s.real, 'alpha', 'SKILL.md'), 'utf8'), /Version two/);
  assert.equal(existsSync(join(s.real, 'alpha', 'manifest.yaml')), false);
  assert.deepEqual(readdirSync(join(s.real, '.cetus-staging')), []);
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  const second = s.gw.skills.get(skillId).current;
  assert.notEqual(first.releaseId, second.releaseId);
  // Local edit, then another computer publishes: keep local, mark conflict, upload local on the last installed base.
  writeFileSync(join(s.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nLocal edit.\n');
  s.gw.remote(skillId, 'Version three.\n');
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.match(readFileSync(join(s.real, 'alpha', 'SKILL.md'), 'utf8'), /Local edit/);
  assert.equal(statusOf(s.lib, 'alpha').status, 'conflict');
  const candidate = s.gw.requests.filter(r => r.method === 'candidate').at(-1).data;
  assert.equal(candidate.baseReleaseId, second.releaseId);
  // Read-only locations of both sides for a merge, inside the private root.
  const diff = (await host.call({ action: 'diff', slug: 'alpha' })).value;
  assert.equal(diff.ok, true);
  assert.equal(diff.mode, 'three-way');
  assert.deepEqual(diff.local.files, [{ path: 'SKILL.md', change: 'modified' }]);
  assert.deepEqual(diff.gateway.files, [{ path: 'SKILL.md', change: 'modified' }]);
  for (const dir of [diff.locations.local, diff.locations.gateway]) assert.ok(relative(s.privateRoot, dir) && !relative(s.privateRoot, dir).startsWith('..'));
  assert.match(readFileSync(join(diff.locations.gateway, 'SKILL.md'), 'utf8'), /Version three/);
  assert.match(readFileSync(join(diff.locations.local, 'SKILL.md'), 'utf8'), /Local edit/);
  // Choose Gateway: backed up first, then landed.
  const preview = (await host.call({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' })).value;
  assert.equal((await host.call({ action: 'confirm', previewToken: preview.previewToken })).value.ok, true);
  // This computer's conflict candidate is rejected at Gateway, so no stale conflict stays listed. It remains readable there.
  const rejected = s.gw.requests.filter(r => r.method === 'library/review').at(-1)?.data;
  assert.equal(rejected?.action, 'reject');
  assert.equal(rejected?.candidateId, s.gw.skills.get(skillId).candidates.at(-1).candidateId);
  assert.equal(s.gw.skills.get(skillId).candidates.at(-1).state, 'rejected');
  await s.lib.sync();
  assert.match(readFileSync(join(s.real, 'alpha', 'SKILL.md'), 'utf8'), /Version three/);
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  const backups = readdirSync(join(s.privateRoot, 'library', 'backups'));
  assert.ok(backups.some(stamp => existsSync(join(s.privateRoot, 'library', 'backups', stamp, 'alpha', 'SKILL.md'))
    && /Local edit/.test(readFileSync(join(s.privateRoot, 'library', 'backups', stamp, 'alpha', 'SKILL.md'), 'utf8'))));
});

test('local edits upload with a generated version on the installed base; new folders import as new skills', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  await s.lib.sync();
  await takeover(s);
  await s.lib.sync();
  const skillId = statusOf(s.lib, 'alpha').skillId;
  const base = s.gw.skills.get(skillId).current;
  writeFileSync(join(s.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Changed description\ndisable-model-invocation: true\n---\n\nEdited.\n');
  writeFileSync(join(s.real, 'alpha', '.DS_Store'), 'metadata');
  await s.lib.sync();
  assert.equal(s.gw.requests.filter(r => r.method === 'candidate').length, 1, 'one equal scan is not enough');
  await s.lib.sync();
  const candidates = s.gw.requests.filter(r => r.method === 'candidate');
  assert.equal(candidates.length, 2);
  const { manifest, baseReleaseId } = candidates[1].data;
  assert.equal(baseReleaseId, base.releaseId);
  assert.equal(manifest.description, 'Changed description');
  assert.equal(manifest.modelInvocable, false);
  const files = (await readSkillDirectory(join(s.real, 'alpha'), { ignore: name => name === '.DS_Store' }))
    .map(({ path, data }) => ({ path, bytes: data.length, digest: sha(data) }));
  const tree = sha(JSON.stringify(files.map(({ bytes, digest, path }) => ({ bytes, digest, path }))));
  assert.match(manifest.version, new RegExp(`^p\\.\\d{14}\\.${tree.slice(0, 8)}$`));
  assert.ok(manifest.version.length <= 32);
  await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  // Same tree again is never re-uploaded.
  for (let i = 0; i < 2; i++) await s.lib.sync();
  assert.equal(s.gw.requests.filter(r => r.method === 'candidate').length, 2);
  // A new eligible folder is imported after two equal scans.
  writeSkill(s.real, 'beta');
  writeSkill(s.real, 'gamma', { body: 'Bearer abcdefghijklmnop\n' });
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.deepEqual(s.gw.requests.filter(r => r.method === 'begin' && r.data.newSkill).map(r => r.data.newSkill.slug), ['alpha', 'beta']);
  assert.equal(statusOf(s.lib, 'beta').status, 'synced');
  assert.equal(statusOf(s.lib, 'gamma').status, 'unmanaged');
});

// ---- deletions and pauses ---------------------------------------------------------------------------------------

test('a single deleted folder waits for confirmation, is not rebuilt and is not reported', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  writeSkill(s.real, 'beta');
  await s.lib.sync();
  const { host } = await takeover(s);
  await s.lib.sync();
  const writes = s.gw.writes().length;
  const reports = s.gw.reports.length;
  rmSync(join(s.real, 'alpha'), { recursive: true });
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'delete-pending');
  assert.equal(existsSync(join(s.real, 'alpha')), false);
  assert.equal(s.gw.writes().length, writes);
  assert.equal(s.gw.reports.length, reports);
  // Restore the local folder from the installed version: no approval, no request.
  assert.equal((await host.call({ action: 'restore-local', slug: 'alpha' })).value.ok, true);
  assert.ok(existsSync(join(s.real, 'alpha', 'SKILL.md')));
  await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  // Delete again and confirm: this is a retirement at Gateway, after preview and approval.
  rmSync(join(s.real, 'alpha'), { recursive: true });
  for (let i = 0; i < 2; i++) await s.lib.sync();
  const preview = (await host.call({ action: 'preview', operation: 'confirm-delete', slug: 'alpha' })).value;
  assert.equal(preview.ok, true);
  assert.equal((await host.call({ action: 'confirm', previewToken: preview.previewToken })).value.ok, true);
  assert.equal(s.gw.requests.filter(r => r.method === 'library/remove').length, 1);
  assert.deepEqual(s.gw.requests.find(r => r.method === 'library/remove').data.mode, 'retire');
  await s.lib.sync();
  assert.equal(existsSync(join(s.real, 'alpha')), false);
});

test('many folders missing in one scan pause everything without marking deletions', async t => {
  const s = setup(t, { threshold: { count: 3, ratio: 0.2 } });
  for (const slug of ['a1', 'a2', 'a3', 'a4', 'a5']) writeSkill(s.real, slug);
  await s.lib.sync();
  await takeover(s);
  await s.lib.sync();
  const writes = s.gw.writes().length;
  for (const slug of ['a1', 'a2', 'a3']) rmSync(join(s.real, slug), { recursive: true });
  for (let i = 0; i < 2; i++) await s.lib.sync();
  assert.equal(s.lib.status().paused, 'mass-missing');
  assert.ok(s.lib.status().skills.every(item => item.status !== 'delete-pending'));
  assert.equal(s.gw.writes().length, writes);
  for (const slug of ['a1', 'a2', 'a3']) assert.equal(existsSync(join(s.real, slug)), false);
});

test('an unreachable Gateway only postpones; files stay as they are', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  await s.lib.sync();
  await takeover(s);
  await s.lib.sync();
  s.gw.mode = 'offline';
  writeFileSync(join(s.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nOffline edit.\n');
  const before = snapshot(s.real);
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.deepEqual(snapshot(s.real), before);
  assert.notEqual(statusOf(s.lib, 'alpha').status, 'synced');
  assert.equal(s.lib.status().paused, undefined);
  s.gw.mode = 'online';
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  assert.deepEqual(snapshot(s.real), before);
});

test('a 403 plan stops synchronization and keeps installed folders', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  await s.lib.sync();
  await takeover(s);
  await s.lib.sync();
  s.gw.mode = 'denied';
  writeFileSync(join(s.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nAfter revocation.\n');
  const before = snapshot(s.real);
  const writes = s.gw.writes().length;
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(s.lib.status().revoked, true);
  assert.deepEqual(snapshot(s.real), before);
  assert.equal(s.gw.writes().length, writes);
});

test('only a verified removal deletes a folder; local edits are backed up first', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  writeSkill(s.real, 'beta');
  await s.lib.sync();
  await takeover(s);
  await s.lib.sync();
  const alpha = statusOf(s.lib, 'alpha').skillId;
  const beta = statusOf(s.lib, 'beta').skillId;
  s.gw.deliver(alpha, { action: 'remove', forged: true });
  await s.lib.sync();
  assert.ok(existsSync(join(s.real, 'alpha', 'SKILL.md')));
  s.gw.deliveries = s.gw.deliveries.filter(entry => !entry.forged);
  s.gw.deliver(alpha, { action: 'remove' });
  await s.lib.sync();
  assert.equal(existsSync(join(s.real, 'alpha')), false);
  writeFileSync(join(s.real, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Synthetic library skill\n---\n\nUnsynced edit.\n');
  s.gw.deliver(beta, { action: 'remove' });
  await s.lib.sync();
  assert.equal(existsSync(join(s.real, 'beta')), false);
  const backups = join(s.privateRoot, 'library', 'backups');
  assert.ok(readdirSync(backups).some(stamp => existsSync(join(backups, stamp, 'beta', 'SKILL.md'))
    && /Unsynced edit/.test(readFileSync(join(backups, stamp, 'beta', 'SKILL.md'), 'utf8'))));
  assert.ok(s.gw.reports.filter(report => report.state === 'removed').length >= 2);
});

// ---- the sync tool ------------------------------------------------------------------------------------------------

test('confirm needs this plugin\'s approval gate and a fresh, single-use local preview token', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  await s.lib.sync();
  const { host } = await takeover(s);
  await s.lib.sync();
  const status = (await host.call({ action: 'status' })).value;
  assert.equal(status.ok, true);
  assert.equal(host.asked.length, 1, 'status needs no approval');
  const preview = (await host.call({ action: 'preview', operation: 'retire', slug: 'alpha' })).value;
  assert.equal(preview.ok, true);
  assert.match(preview.previewToken, /^[A-Za-z0-9_-]{20,}$/);
  const text = JSON.stringify(preview);
  assert.ok(!text.includes('confirmation_') && !text.includes(s.base));
  // No approval answerer, or a `never` policy that rejects: nothing is sent.
  for (const outcome of ['unavailable', 'rejected']) {
    assert.deepEqual(await host.call({ action: 'confirm', previewToken: preview.previewToken }, outcome), { denied: outcome });
  }
  assert.equal(s.gw.requests.filter(r => r.method === 'library/remove').length, 0);
  assert.match(host.asked.at(-1).reason, /alpha/);
  // A dispatch that skipped this plugin's ask is refused.
  assert.equal((await host.direct({ action: 'confirm', previewToken: preview.previewToken })).ok, false);
  assert.equal(s.gw.requests.filter(r => r.method === 'library/remove').length, 0);
  const done = await host.call({ action: 'confirm', previewToken: preview.previewToken });
  assert.equal(done.value.ok, true);
  assert.equal(s.gw.requests.filter(r => r.method === 'library/remove').length, 1);
  // Consumed: a second confirm is denied before approval, and so is a token Bridge never issued.
  assert.ok((await host.call({ action: 'confirm', previewToken: preview.previewToken })).denied);
  assert.ok((await host.call({ action: 'confirm', previewToken: 'A'.repeat(43) })).denied);
  assert.equal(s.gw.requests.filter(r => r.method === 'library/remove').length, 1);
});

test('sync tool reports an unsupported Gateway and still keeps pulls and uploads', async t => {
  const gw = gateway();
  gw.library = false;
  const s = setup(t, { gw });
  writeSkill(s.real, 'alpha');
  await s.lib.sync();
  const host = dsh();
  new SkillSyncTool({ library: s.lib, tools: host.tools, on: host.on });
  const preview = (await host.call({ action: 'takeover' })).value;
  const done = (await host.call({ action: 'confirm', previewToken: preview.previewToken })).value;
  assert.equal(done.ok, false);
  assert.equal(done.error, 'gateway-unsupported');
  assert.equal(s.lib.status().gateway, 'unsupported');
  assert.equal(existsSync(join(s.privateRoot, 'library', 'state.json')), false);
});

test('the sync tool is registered only through the library and has the documented actions', () => {
  const host = dsh();
  const lib = { status: () => ({}) };
  new SkillSyncTool({ library: lib, tools: host.tools, on: host.on });
  const definition = host.definitions.get(SKILL_SYNC_TOOL);
  assert.equal(SKILL_SYNC_TOOL, 'cetus_skill_sync');
  assert.deepEqual(definition.parameters.properties.action.enum,
    ['status', 'scan', 'diff', 'sync', 'retry', 'takeover', 'preview', 'confirm', 'restore-local', 'exclude', 'include', 'upload-conflict']);
  assert.deepEqual(definition.parameters.properties.operation.enum,
    ['retire', 'restore', 'rollback', 'kind', 'resolve', 'confirm-delete', 'import']);
});

// ---- platform channel -------------------------------------------------------------------------------------------

function planeFixture(t) {
  const keys = generateKeyPairSync('ed25519');
  const policy = { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId, policyRevision: 8, botHostGrants: [{ botId: 'b' }],
    members: [{ accountId, status: 'enabled', membershipEpoch: 3 }] };
  const state = { policy, echo: CAP_SKILL_LIBRARY_V1, status: 200, seen: [], challenge: undefined };
  const transport = { origin: 'https://skills.fixture.example.com', async send(req) {
    if (req.path === '/api/v1/auth/challenges' && state.challenge) {
      const { status, resources } = state.challenge;
      return { status, text: '{"error":"request/invalid"}', headers: resources ? { 'x-cetus-resources': CAP_RESOURCES_V1 } : {},
        json: () => ({ error: 'request/invalid' }) };
    }
    if (req.path === '/api/v1/auth/challenges') {
      const { path, bodyDigest } = JSON.parse(req.body);
      const issuedAt = Date.now();
      return { status: 201, headers: { 'x-cetus-resources': CAP_RESOURCES_V1 }, json: () => ({ schemaVersion: 1,
        challengeId: `ch_${Buffer.alloc(16, state.seen.length + 1).toString('base64url')}`, nonce: Buffer.alloc(32).toString('base64url'),
        purpose: 'host-control', issuer: hostId, audience: { kind: 'platform', platformId: 'fixture' }, subject: null, loginSessionId: null,
        leaseId: null, bindingId: null, connectionNonce: null, origin: 'https://skills.fixture.example.com', method: 'POST', path, bodyDigest,
        issuedAt, expiresAt: issuedAt + 30_000 }) };
    }
    state.seen.push({ path: req.path, header: req.headers[SKILL_LIBRARY_HEADER] });
    const headers = { 'x-cetus-resources': CAP_RESOURCES_V1, ...(state.echo ? { [SKILL_LIBRARY_HEADER]: state.echo } : {}) };
    return { status: state.status, headers, json: () => state.status === 200 ? { items: [] } : { error: 'request/invalid' } };
  } };
  const plane = new PlatformPlane({ hostId, hostName: 'fixture', platformId: 'fixture', origin: transport.origin, transport,
    hostIdentity: { publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
      privateKey: keys.privateKey.export({ format: 'der', type: 'pkcs8' }) }, dataDir: '.', dshVersion: 'test', bridgeVersion: 'test' });
  plane.time = () => ({ trusted: true, now: Date.now(), lastTrustedNow: 0 });
  plane.claim = { ownerId: accountId };
  plane.currentBusinessPolicy = () => state.policy && { policy: state.policy, checkedAt: Date.now() };
  t.after(() => plane.stop());
  return { plane, state };
}

test('library channel stays open with Bot host grants, sends its header and needs it echoed', async t => {
  const { plane, state } = planeFixture(t);
  // Provider mode keeps its original rule: Bot host grants close the channel.
  assert.deepEqual(plane.skillChannel().capabilities(), []);
  const channel = plane.skillChannel({ library: true });
  assert.deepEqual(channel.capabilities(), [CAP_RESOURCES_V1]);
  assert.deepEqual(channel.authority({ targetKind: 'host', targetId: hostId, accountId }), { grantEpoch: 3, policyRevision: 8 });
  assert.equal(channel.accountId(), accountId);
  assert.deepEqual(await channel.library('list', {}), { items: [] });
  assert.deepEqual(state.seen.at(-1), { path: '/api/v1/bridge/resources/skills/library/list', header: CAP_SKILL_LIBRARY_V1 });
  await assert.rejects(channel.library('fork', {}));
  await assert.rejects(channel.library('remove', { operationId: `operation_${'1'.repeat(32)}`, expectedRevision: 1,
    skillId: `skill_${'1'.repeat(32)}`, mode: 'local', targetId: hostId, confirmationId: `confirmation_${'1'.repeat(32)}` }));
  // Older Gateway: no echo. Unsupported, not an error code and not offline.
  state.echo = undefined;
  state.status = 404;
  await assert.rejects(channel.library('list', {}), error => error.unsupported === true && error.code === undefined);
  state.status = 503;
  await assert.rejects(channel.library('list', {}), error => !error.unsupported && error.code === undefined);
  state.echo = CAP_SKILL_LIBRARY_V1;
  state.status = 400;
  await assert.rejects(channel.library('list', {}), error => error.code === 'request/invalid');
  // A Gateway with library mode off treats the library path as unknown already at the challenge.
  state.challenge = { status: 400 };
  await assert.rejects(channel.library('list', {}), error => error.unsupported === true && error.code === undefined);
  state.challenge = { status: 404 };
  await assert.rejects(channel.library('list', {}), error => error.unsupported === true);
  // Overload and server errors at the challenge stay transient; a negotiated refusal is not "unsupported".
  for (const status of [429, 502]) {
    state.challenge = { status };
    await assert.rejects(channel.library('list', {}), error => !error.unsupported && error.code === undefined);
  }
  state.challenge = { status: 403, resources: true };
  await assert.rejects(channel.library('list', {}), error => !error.unsupported);
  state.challenge = undefined;
  // Pulls in library mode carry the header too; their acceptance does not depend on its echo.
  state.status = 200;
  state.echo = undefined;
  await channel.request('plan', { targetId: hostId, sinceRevision: 0 });
  assert.equal(state.seen.at(-1).header, CAP_SKILL_LIBRARY_V1);
  // Without the owner nothing is sent.
  state.policy = undefined;
  assert.deepEqual(channel.capabilities(), []);
  await assert.rejects(channel.library('list', {}));
});

// ---- the shipped sync skill ---------------------------------------------------------------------------------------

test('cetus-skill-sync skill packs as a user-only personal skill', async () => {
  const dir = join(import.meta.dirname, '..', 'skills', 'cetus-skill-sync');
  const files = await readSkillDirectory(dir);
  assert.deepEqual(files.map(file => file.path), ['SKILL.md']);
  const text = files[0].data.toString('utf8');
  const front = text.replaceAll('\r\n', '\n').split('\n---')[0];
  assert.match(front, /^---\nname: cetus-skill-sync\n/);
  assert.match(front, /\ndisable-model-invocation: true(\n|$)/);
  assert.match(text, /cetus_skill_sync/);
  assert.match(text, /preview/);
  assert.match(text, /confirm/);
  const bytes = packSkillFiles([...files, { path: 'manifest.yaml', data: Buffer.from(skillManifestText({ schema: 1, slug: 'cetus-skill-sync',
    name: 'cetus-skill-sync', description: 'Personal skill library sync', version: '1.0.0', executors: ['dsh'], requiredConnectors: [],
    requiresSkills: [], resources: [], platforms: ['darwin', 'windows', 'linux'], modelInvocable: false })) }]);
  assert.equal(verifySkillBundle(bytes).manifest.slug, 'cetus-skill-sync');
});

// ---- CET-058 diagnostics, health reporting, and Web panel -------------------------------------------------------

test('resolveSkillLibraryConfigDetailed and disabledSkillLibraryStatus classify every config state without leaking paths', t => {
  const logs = [];
  const log = (_level, message) => logs.push(message);
  const root = tmp(t);
  const userRoot = join(root, 'skills');
  const privateRoot = join(root, 'private');

  assert.deepEqual(
    resolveSkillLibraryConfigDetailed({ platformSkillRoot: privateRoot, platformSkillLibrary: { enabled: false, userRoot } }, log),
    { configState: 'disabled', platformControlEnabled: true },
  );
  assert.equal(logs.length, 0);

  const missingPrivate = resolveSkillLibraryConfigDetailed({ platformSkillLibrary: { enabled: true, userRoot } }, log);
  assert.equal(missingPrivate.configState, 'invalid');
  assert.equal(missingPrivate.configIssue, 'private-root-missing');

  const relUser = resolveSkillLibraryConfigDetailed({ platformSkillRoot: privateRoot, platformSkillLibrary: { enabled: true, userRoot: 'rel/skills' } }, log);
  assert.equal(relUser.configState, 'invalid');
  assert.equal(relUser.configIssue, 'user-root-not-absolute');

  const overlap = resolveSkillLibraryConfigDetailed({ platformSkillRoot: root, platformSkillLibrary: { enabled: true, userRoot } }, log);
  assert.equal(overlap.configState, 'invalid');
  assert.equal(overlap.configIssue, 'root-overlap');

  const controlOff = resolveSkillLibraryConfigDetailed({
    platformSkillRoot: privateRoot, platformControlEnabled: false, platformSkillLibrary: { enabled: true, userRoot },
  }, log);
  assert.equal(controlOff.configState, 'invalid');
  assert.equal(controlOff.configIssue, 'control-disabled');
  assert.equal(controlOff.platformControlEnabled, false);

  const noPlane = resolveSkillLibraryConfigDetailed({
    platformSkillRoot: privateRoot, platformPlaneAvailable: false, platformSkillLibrary: { enabled: true, userRoot },
  }, log);
  assert.equal(noPlane.configState, 'invalid');
  assert.equal(noPlane.configIssue, 'platform-plane-missing');

  const valid = resolveSkillLibraryConfigDetailed({
    platformSkillRoot: privateRoot, platformPlaneAvailable: true, platformControlEnabled: true,
    platformSkillLibrary: { enabled: true, userRoot },
  }, log);
  assert.equal(valid.configState, 'valid');
  assert.deepEqual(valid.config, { privateRoot, userRoot, missingThreshold: { count: 3, ratio: 0.2 } });

  const disabled = disabledSkillLibraryStatus({ configState: 'invalid', configIssue: 'platform-plane-missing', platformControlEnabled: true, now: 1234 });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.configState, 'invalid');
  assert.equal(disabled.configIssue, 'platform-plane-missing');
  assert.equal(disabled.nextAction, 'configure-platform');
  assert.deepEqual(disabled.skillsCount, { managed: 0, conflict: 0, unmanaged: 0, excluded: 0 });
  assert.deepEqual(disabled.excluded, []);
  assert.deepEqual(disabled.skills, []);
  assert.ok(logs.every(line => !line.includes(root)));
});

test('startHostLibrary tracks tool/hook diagnostics, validates healthReport, and ignores unsupported/offline health calls', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  const sent = [];
  let failMode = 'unsupported';
  const channel = {
    ...s.gw.channel,
    async health(report) {
      sent.push(report);
      if (failMode === 'unsupported') throw Object.assign(new Error('unsupported'), { unsupported: true });
      if (failMode === 'offline') throw new Error('network down');
      return { ok: true, reportedAt: report.reportedAt };
    },
  };
  const plane = { skillChannel: () => channel };

  const stopNoTools = startHostLibrary(plane, { privateRoot: s.privateRoot, userRoot: s.userRoot, missingThreshold: { count: 3, ratio: 0.2 } },
    { log() {}, scanMs: 60_000 });
  t.after(() => stopNoTools());
  await stopNoTools.sync();
  const st1 = stopNoTools.library();
  assert.equal(st1.toolRegistered, false);
  assert.equal(st1.toolIssue, 'tools-service-unavailable');
  assert.equal(st1.approvalHookRegistered, false);
  assert.equal(st1.nextAction, 'check-host-tools');
  const r1 = stopNoTools.healthReport();
  assert.equal(isSkillLibraryHealthReport(r1), true);
  assert.equal('skills' in r1, false);
  assert.ok(!JSON.stringify(r1).includes(s.base));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(sent.length >= 1);
  assert.equal(isSkillLibraryHealthReport(sent[0]), true);
  await stopNoTools();

  const stopBadTool = startHostLibrary(plane, { privateRoot: s.privateRoot, userRoot: s.userRoot, missingThreshold: { count: 3, ratio: 0.2 } },
    { tools: { register() { throw new Error('boom'); } }, log() {}, scanMs: 60_000 });
  t.after(() => stopBadTool());
  assert.equal(stopBadTool.library().toolRegistered, false);
  assert.equal(stopBadTool.library().toolIssue, 'tool-register-failed');
  await stopBadTool();

  failMode = 'offline';
  const host = dsh();
  const stopNoHook = startHostLibrary(plane, { privateRoot: s.privateRoot, userRoot: s.userRoot, missingThreshold: { count: 3, ratio: 0.2 } },
    { tools: host.tools, log() {}, scanMs: 60_000 });
  t.after(() => stopNoHook());
  assert.equal(stopNoHook.library().toolRegistered, true);
  assert.equal(stopNoHook.library().toolIssue, undefined);
  assert.equal(stopNoHook.library().approvalHookRegistered, false);
  assert.equal(stopNoHook.library().nextAction, 'enable-approval-hook');
  await stopNoHook.sync();
  assert.equal(stopNoHook.library().paused, undefined);
  await stopNoHook();

  failMode = 'ok';
  const host2 = dsh();
  const stopOk = startHostLibrary(plane, { privateRoot: s.privateRoot, userRoot: s.userRoot, missingThreshold: { count: 3, ratio: 0.2 } },
    { tools: host2.tools, on: host2.on, log() {}, scanMs: 60_000 });
  t.after(() => stopOk());
  await stopOk.sync();
  assert.equal(stopOk.library().toolRegistered, true);
  assert.equal(stopOk.library().approvalHookRegistered, true);
  assert.equal(stopOk.library().nextAction, 'takeover-required');
  assert.equal(isSkillLibraryHealthReport(stopOk.healthReport()), true);
  await stopOk();
});

test('library channel health method posts signed validated report to /library/health', async t => {
  const { plane, state } = planeFixture(t);
  assert.equal(typeof plane.skillChannel().health, 'undefined');
  const channel = plane.skillChannel({ library: true });
  const report = {
    enabled: true, configState: 'valid', platformControlEnabled: true, takenOver: true, gateway: 'supported',
    revoked: false, toolRegistered: true, approvalHookRegistered: true, nextAction: 'none',
    skillsCount: { managed: 1, conflict: 0, unmanaged: 0, excluded: 0 }, reportedAt: Date.now(),
  };
  assert.equal(isSkillLibraryHealthReport(report), true);
  await channel.health(report);
  assert.deepEqual(state.seen.at(-1), { path: '/api/v1/bridge/resources/skills/library/health', header: CAP_SKILL_LIBRARY_V1 });
  // Extra fields (e.g. a path) are rejected locally before sending.
  await assert.rejects(channel.health({ ...report, userRoot: '/secret/path' }));
  state.echo = undefined;
  state.status = 404;
  await assert.rejects(channel.health(report), error => error.unsupported === true);
});

test('registerSkillLibraryPanel enforces headers, returns redacted status with no-store, and closes cleanly', async () => {
  let route, closed = false;
  const dispose = registerSkillLibraryPanel(
    { register(r) { route = r; return async () => { closed = true; }; } },
    () => ({
      ...disabledSkillLibraryStatus({ configState: 'invalid', configIssue: 'root-overlap', now: 100 }),
      userRoot: '/Users/should-not-leak',
      token: 'secret-token',
    }),
  );
  const call = (headers = { 'content-type': 'application/json', 'x-cetus-panel': '1' }) =>
    route.fetch(new Request('http://localhost' + route.path, { method: 'POST', headers, body: '{}' }));
  assert.equal((await call({ 'content-type': 'application/json' })).status, 403);
  assert.equal((await call({ 'content-type': 'text/plain', 'x-cetus-panel': '1' })).status, 403);
  const res = await call();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const payload = await res.json();
  const text = JSON.stringify(payload);
  assert.equal(payload.managedSkillLibrary.configIssue, 'root-overlap');
  assert.equal(payload.managedSkillLibrary.nextAction, 'separate-roots');
  assert.ok(!text.includes('/Users/should-not-leak') && !text.includes('secret-token'));
  await dispose();
  assert.equal(closed, true);
  assert.equal((await call()).status, 403);
});

// ---- CET-059 sync outcome, retry, subset takeover, import, and conflict fixes -----------------------------------

test('sync reports quietRemainingMs and partial outcome; retry clears refused state and re-uploads same tree', async t => {
  const base = tmp(t);
  const real = join(base, 'skills-real');
  const privateRoot = join(base, 'private');
  mkdirSync(real);
  mkdirSync(privateRoot);
  const gw = gateway();
  let clock = 10_000;
  const lib = new HostSkillLibrary({
    privateRoot, userRoot: real, channel: gw.channel, quietMs: 2_000, now: () => clock, watch: noWatch, log() {},
  });
  t.after(() => lib.stop());
  writeSkill(real, 'alpha');
  const host = dsh();
  new SkillSyncTool({ library: lib, tools: host.tools, on: host.on });
  const prev = (await host.call({ action: 'takeover' })).value;
  await host.call({ action: 'confirm', previewToken: prev.previewToken });
  clock += 3_000;
  await lib.sync();
  assert.equal(statusOf(lib, 'alpha').status, 'synced');

  // Edit triggers quietMs window -> partial with quietRemainingMs.
  writeFileSync(join(real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nEdited.\n');
  const sync1 = (await host.call({ action: 'sync' })).value;
  assert.equal(sync1.outcome, 'partial');
  const alpha1 = sync1.items.find(item => item.slug === 'alpha');
  assert.equal(alpha1.status, 'dirty');
  assert.equal(alpha1.quietRemainingMs, 2_000);

  clock += 500;
  const sync2 = (await host.call({ action: 'sync' })).value;
  assert.equal(sync2.items.find(item => item.slug === 'alpha').quietRemainingMs, 1_500);

  // Gateway rejects upload with permission/denied (plan stays allowed) -> status becomes denied (refused).
  clock += 2_000;
  const origUpload = gw.upload;
  let denyUpload = true;
  gw.channel.upload = async (method, data) => {
    if (denyUpload && method === 'begin') throw Object.assign(new Error('permission/denied'), { code: 'permission/denied' });
    return origUpload(method, data);
  };
  await lib.sync();
  assert.equal(statusOf(lib, 'alpha').status, 'denied');
  // Restore Gateway and retry WITHOUT editing the file.
  denyUpload = false;
  const retried = (await host.call({ action: 'retry', slug: 'alpha' })).value;
  assert.equal(retried.ok, true);
  assert.deepEqual(retried.retried, ['alpha']);
  assert.equal(statusOf(lib, 'alpha').status, 'published');
  await lib.sync();
  assert.equal(statusOf(lib, 'alpha').status, 'synced');
  assert.equal(lib.status().lastSync.outcome, 'synced');
});

test('subset takeover persists excluded slugs, checks treeDigest staleness, and exclude/include keep files local-only', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  writeSkill(s.real, 'beta');
  writeSkill(s.real, 'gamma');
  const host = dsh();
  new SkillSyncTool({ library: s.lib, tools: host.tools, on: host.on });

  // Stale preview detection when selected tree changes before confirm.
  const stalePrev = (await host.call({ action: 'takeover', include: ['alpha'] })).value;
  assert.equal(stalePrev.ok, true);
  assert.deepEqual(stalePrev.summary.importable, ['alpha']);
  assert.deepEqual(stalePrev.summary.excluded, ['beta', 'gamma']);
  writeFileSync(join(s.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nChanged!\n');
  const staleRes = (await host.call({ action: 'confirm', previewToken: stalePrev.previewToken })).value;
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.error, 'preview-stale');
  assert.equal(existsSync(join(s.privateRoot, 'library', 'state.json')), false);

  // Confirm subset takeover excluding beta & gamma.
  const prev = (await host.call({ action: 'takeover', exclude: ['beta', 'gamma'] })).value;
  assert.equal(prev.ok, true);
  const done = (await host.call({ action: 'confirm', previewToken: prev.previewToken })).value;
  assert.equal(done.ok, true);
  assert.deepEqual(done.excluded, ['beta', 'gamma']);
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  assert.equal(statusOf(s.lib, 'beta').status, 'excluded');
  assert.equal(statusOf(s.lib, 'gamma').status, 'excluded');
  assert.deepEqual(s.gw.requests.filter(r => r.method === 'begin').map(r => r.data.newSkill.slug), ['alpha']);

  // Post-takeover exclude on alpha keeps local and Gateway files untouched.
  const exAlpha = (await host.call({ action: 'exclude', slug: 'alpha' })).value;
  assert.equal(exAlpha.ok, true);
  assert.equal(existsSync(join(s.real, 'alpha', 'SKILL.md')), true);
  assert.equal(s.gw.requests.filter(r => r.method === 'library/remove').length, 0);
  writeFileSync(join(s.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nLocal-only.\n');
  const candidatesBefore = s.gw.requests.filter(r => r.method === 'candidate').length;
  for (let i = 0; i < 2; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'excluded');
  assert.equal(s.gw.requests.filter(r => r.method === 'candidate').length, candidatesBefore);

  // Re-include beta -> imported on next syncs.
  const incBeta = (await host.call({ action: 'include', slug: 'beta' })).value;
  assert.equal(incBeta.ok, true);
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'beta').status, 'synced');
  assert.equal(s.lib.status().skillsCount.excluded, 2);
});

test('explicit external import works before and after takeover, guards preview-stale, backs up, and marks base conflicts', async t => {
  const s = setup(t);
  const external = join(s.base, 'external');
  mkdirSync(external);
  const srcDelta = writeSkill(external, 'delta', { body: 'Read /Users/someone/notes.\n' });
  const host = dsh();
  new SkillSyncTool({ library: s.lib, tools: host.tools, on: host.on });

  // Before takeover: preview & confirm import works without creating library/ (no state-missing pause!).
  const p1 = (await host.call({ action: 'preview', operation: 'import', sourcePath: srcDelta })).value;
  assert.equal(p1.ok, true);
  assert.equal(p1.summary.slug, 'delta');
  assert.equal(p1.summary.existsInUserRoot, false);
  assert.equal(p1.summary.notice, 'local-path');
  assert.ok(!JSON.stringify(p1).includes(external));
  assert.deepEqual(await host.call({ action: 'confirm', previewToken: p1.previewToken }, 'rejected'), { denied: 'rejected' });
  assert.equal(existsSync(join(s.real, 'delta')), false);
  const c1 = (await host.call({ action: 'confirm', previewToken: p1.previewToken })).value;
  assert.equal(c1.ok, true);
  assert.equal(c1.result, 'imported');
  assert.equal(existsSync(join(s.real, 'delta', 'SKILL.md')), true);
  assert.equal(existsSync(join(s.privateRoot, 'library')), false);
  await s.lib.sync();
  assert.equal(s.lib.status().paused, undefined);

  // Preview becomes stale if source changes before confirm.
  const pStale = (await host.call({ action: 'preview', operation: 'import', sourcePath: srcDelta })).value;
  assert.equal(pStale.summary.existsInUserRoot, true);
  writeFileSync(join(srcDelta, 'SKILL.md'), '---\nname: delta\ndescription: Synthetic library skill\n---\n\nMutated source.\n');
  const cStale = (await host.call({ action: 'confirm', previewToken: pStale.previewToken })).value;
  assert.equal(cStale.ok, false);
  assert.equal(cStale.error, 'preview-stale');

  // Takeover delta, then import a different version -> backs up old copy & marks conflict instead of silent overwrite.
  await takeover(s, host);
  await s.lib.sync();
  assert.equal(statusOf(s.lib, 'delta').status, 'synced');
  const p2 = (await host.call({ action: 'preview', operation: 'import', sourcePath: srcDelta })).value;
  assert.equal(p2.ok, true);
  assert.equal(p2.summary.existsInUserRoot, true);
  const c2 = (await host.call({ action: 'confirm', previewToken: p2.previewToken })).value;
  assert.equal(c2.ok, true);
  assert.equal(c2.result, 'imported-conflict');
  assert.equal(c2.backedUp, true);
  assert.equal(statusOf(s.lib, 'delta').status, 'conflict');
  assert.match(readFileSync(join(s.real, 'delta', 'SKILL.md'), 'utf8'), /Mutated source/);
  const backups = readdirSync(join(s.privateRoot, 'library', 'backups'));
  assert.ok(backups.some(stamp => existsSync(join(s.privateRoot, 'library', 'backups', stamp, 'delta', 'SKILL.md'))
    && /Read \/Users\/someone\/notes/.test(readFileSync(join(s.privateRoot, 'library', 'backups', stamp, 'delta', 'SKILL.md'), 'utf8'))));
});

test('pairwise diff, upload-conflict, preview-stale resolve locks, and immediate gateway landing', async t => {
  const s = setup(t);
  const skillId = s.gw.addSkill('shared', 'Gateway version.\n');
  writeSkill(s.real, 'shared', { body: 'Local version.\n', files: { 'references/local-only.md': 'Local.\n' } });
  const skill = s.gw.skills.get(skillId);
  s.gw.release(skillId, [
    { path: 'SKILL.md', data: Buffer.from('---\nname: shared\ndescription: Synthetic library skill\n---\n\nGateway version.\n') },
    { path: 'references/gw-only.md', data: Buffer.from('Gateway.\n') },
  ], { ...stripFiles(skill.current.manifest), version: '2.0.0' });
  const host = dsh();
  await takeover(s, host);
  s.gw.deliver(skillId);
  await s.lib.sync();
  assert.equal(statusOf(s.lib, 'shared').status, 'conflict');

  // Pairwise diff (no base yet) reports local-only / gateway-only / modified instead of added.
  const diff = (await host.call({ action: 'diff', slug: 'shared' })).value;
  assert.equal(diff.ok, true);
  assert.equal(diff.mode, 'pairwise');
  assert.deepEqual(diff.files.map(({ path, change }) => ({ path, change })), [
    { path: 'SKILL.md', change: 'modified' },
    { path: 'references/gw-only.md', change: 'gateway-only' },
    { path: 'references/local-only.md', change: 'local-only' },
  ]);
  assert.ok(diff.files.every(file => file.change !== 'added'));
  assert.ok(diff.local && diff.gateway && diff.locations);

  // resolve(merged) locks localTreeDigest -> preview-stale if file changed after preview.
  const mergePrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'shared', choice: 'merged' })).value;
  assert.equal(mergePrev.ok, true);
  writeFileSync(join(s.real, 'shared', 'references/local-only.md'), 'Changed after preview.\n');
  const mergeStale = (await host.call({ action: 'confirm', previewToken: mergePrev.previewToken })).value;
  assert.equal(mergeStale.ok, false);
  assert.equal(mergeStale.error, 'preview-stale');

  // resolve(gateway) locks localTreeDigest -> preview-stale if changed, otherwise lands immediately from disk.
  const gwStalePrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'shared', choice: 'gateway' })).value;
  writeFileSync(join(s.real, 'shared', 'references/local-only.md'), 'Changed again.\n');
  assert.equal((await host.call({ action: 'confirm', previewToken: gwStalePrev.previewToken })).value.error, 'preview-stale');

  // Fresh resolve(gateway) lands immediately with candidate: 'none' (no local conflict candidate uploaded yet).
  const gwPrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'shared', choice: 'gateway' })).value;
  const gwDone = (await host.call({ action: 'confirm', previewToken: gwPrev.previewToken })).value;
  assert.equal(gwDone.ok, true);
  assert.equal(gwDone.result, 'landed');
  assert.equal(gwDone.landed, true);
  assert.equal(gwDone.candidate, 'none');
  assert.match(readFileSync(join(s.real, 'shared', 'SKILL.md'), 'utf8'), /Gateway version/);
  assert.equal(statusOf(s.lib, 'shared').status, 'synced');

  // Verify immediate landing ALSO rejects a stale uploaded conflict candidate when one exists.
  writeFileSync(join(s.real, 'shared', 'SKILL.md'), '---\nname: shared\ndescription: Synthetic library skill\n---\n\nLocal conflict.\n');
  s.gw.remote(skillId, 'Gateway V3.\n');
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'shared').status, 'conflict');
  const gwPrev2 = (await host.call({ action: 'preview', operation: 'resolve', slug: 'shared', choice: 'gateway' })).value;
  const gwDone2 = (await host.call({ action: 'confirm', previewToken: gwPrev2.previewToken })).value;
  assert.equal(gwDone2.ok, true);
  assert.equal(gwDone2.result, 'landed');
  assert.equal(gwDone2.landed, true);
  assert.equal(gwDone2.candidate, 'rejected');
  assert.match(readFileSync(join(s.real, 'shared', 'SKILL.md'), 'utf8'), /Gateway V3/);

  // When the conflict release is unavailable on disk, resolve(gateway) schedules sync instead of landing immediately.
  writeFileSync(join(s.real, 'shared', 'SKILL.md'), '---\nname: shared\ndescription: Synthetic library skill\n---\n\nLocal conflict 2.\n');
  s.gw.remote(skillId, 'Gateway V4.\n');
  for (let i = 0; i < 3; i++) await s.lib.sync();
  rmSync(join(s.privateRoot, 'releases'), { recursive: true, force: true });
  const gwPrev3 = (await host.call({ action: 'preview', operation: 'resolve', slug: 'shared', choice: 'gateway' })).value;
  assert.equal(gwPrev3.ok, true, JSON.stringify(gwPrev3));
  const gwDone3 = (await host.call({ action: 'confirm', previewToken: gwPrev3.previewToken })).value;
  assert.equal(gwDone3.ok, true);
  assert.equal(gwDone3.result, 'scheduled');
  assert.equal(gwDone3.landed, false);
  await s.lib.sync();

  // Conflict with NO uploaded candidate yet -> resolve(local) guides to upload-conflict, then publishes.
  const s2 = setup(t);
  writeSkill(s2.real, 'beta', { body: 'V1.\n' });
  const host2 = dsh();
  await takeover(s2, host2);
  await s2.lib.sync();
  const betaId = statusOf(s2.lib, 'beta').skillId;
  writeFileSync(join(s2.real, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Synthetic library skill\n---\n\nLocal edit.\n');
  s2.gw.remote(betaId, 'Remote V2.\n');
  s2.gw.mode = 'offline';
  await s2.lib.sync();
  s2.gw.mode = 'online';
  // Trigger conflict record via land while keeping local edit un-uploaded by setting a new local tree.
  s2.gw.deliver(betaId);
  await s2.lib.sync();
  writeFileSync(join(s2.real, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Synthetic library skill\n---\n\nFresh un-uploaded local edit.\n');
  // Clear uploaded candidate on a fresh conflict: simulate resolve(local) with no candidate via imported-conflict.
  const extBeta = join(s2.base, 'ext-beta');
  mkdirSync(extBeta);
  const srcBeta = writeSkill(extBeta, 'beta', { body: 'Imported conflict body.\n' });
  const impPrev = (await host2.call({ action: 'preview', operation: 'import', sourcePath: srcBeta })).value;
  assert.equal((await host2.call({ action: 'confirm', previewToken: impPrev.previewToken })).value.result, 'imported-conflict');
  const noCand = (await host2.call({ action: 'preview', operation: 'resolve', slug: 'beta', choice: 'local' })).value;
  assert.equal(noCand.ok, false);
  assert.equal(noCand.error, 'no-conflict-candidate');
  assert.equal(noCand.canUpload, true);
  assert.equal(noCand.nextAction, 'upload-conflict-candidate');
  const uploaded = (await host2.call({ action: 'upload-conflict', slug: 'beta' })).value;
  assert.equal(uploaded.ok, true);
  assert.equal(uploaded.result, 'uploaded');
  assert.equal(uploaded.nextAction, 'preview-resolve-local');
  const localPrev = (await host2.call({ action: 'preview', operation: 'resolve', slug: 'beta', choice: 'local' })).value;
  assert.equal(localPrev.ok, true);
  const localDone = (await host2.call({ action: 'confirm', previewToken: localPrev.previewToken })).value;
  assert.equal(localDone.ok, true);
  assert.equal(localDone.result, 'published');
});

// ---- Adversarial review regressions (C1-C4, M6-M8, M10, low polish) ---------------------------------------------

test('[C1] import/replace/retire back up files & symlinks, reject symlink target and parent dirs, and roll back on backup error', async t => {
  const s = setup(t);
  const host = dsh();
  new SkillSyncTool({ library: s.lib, tools: host.tools, on: host.on });
  const ext = join(s.base, 'ext');
  mkdirSync(ext);
  const srcFile = writeSkill(ext, 'as-file', { body: 'Imported over regular file.\n' });
  const srcLink = writeSkill(ext, 'as-link', { body: 'Imported over symlink.\n' });
  const srcNested = writeSkill(ext, 'nested-link', { body: 'Imported over dir with nested link.\n' });

  // Reject importing a parent directory containing userRoot or privateRoot.
  const parentSkill = join(s.base, 'parent-wrap');
  mkdirSync(parentSkill);
  const parentOverlapUser = await host.call({ action: 'preview', operation: 'import', sourcePath: s.base });
  assert.equal(parentOverlapUser.value.ok, false);
  assert.equal(parentOverlapUser.value.error, 'source-overlaps-user-root');

  // Reject symlink target in userRoot.
  const outside = writeSkill(ext, 'outside-target', { body: 'Keep me.\n' });
  symlinkSync(outside, join(s.real, 'as-link'), process.platform === 'win32' ? 'junction' : 'dir');
  const linkPreview = (await host.call({ action: 'preview', operation: 'import', sourcePath: srcLink })).value;
  assert.equal(linkPreview.ok, false);
  assert.equal(linkPreview.error, 'target-is-link');
  assert.equal(readFileSync(join(outside, 'SKILL.md'), 'utf8').includes('Keep me.'), true);

  // Import over a regular file: backs up the file bytes with SHA-256 verification and replaces atomically.
  writeFileSync(join(s.real, 'as-file'), 'original-regular-file-bytes\n');
  const filePreview = (await host.call({ action: 'preview', operation: 'import', sourcePath: srcFile })).value;
  assert.equal(filePreview.ok, true);
  assert.equal(filePreview.summary.existsInUserRoot, true);
  assert.ok(typeof filePreview.summary.targetTreeDigest === 'string' && filePreview.summary.targetTreeDigest.length > 0);
  // Mutating the regular file between preview and confirm must trigger preview-stale (non-null fingerprint).
  writeFileSync(join(s.real, 'as-file'), 'mutated-regular-file-bytes\n');
  assert.equal((await host.call({ action: 'confirm', previewToken: filePreview.previewToken })).value.error, 'preview-stale');
  const filePreview2 = (await host.call({ action: 'preview', operation: 'import', sourcePath: srcFile })).value;
  const fileDone = (await host.call({ action: 'confirm', previewToken: filePreview2.previewToken })).value;
  assert.equal(fileDone.ok, true);
  assert.equal(fileDone.backedUp, true);
  assert.match(readFileSync(join(s.real, 'as-file', 'SKILL.md'), 'utf8'), /Imported over regular file/);
  const impBackups = readdirSync(join(s.privateRoot, 'import-backups'));
  assert.ok(impBackups.some(stamp => existsSync(join(s.privateRoot, 'import-backups', stamp, 'as-file'))
    && readFileSync(join(s.privateRoot, 'import-backups', stamp, 'as-file'), 'utf8') === 'mutated-regular-file-bytes\n'));

  // Directory with a nested symlink: backup writes links.json instead of dropping the symlink.
  writeSkill(s.real, 'nested-link', { body: 'Original dir.\n' });
  symlinkSync(join(outside, 'SKILL.md'), join(s.real, 'nested-link', 'linked.md'));
  const nestedPrev = (await host.call({ action: 'preview', operation: 'import', sourcePath: srcNested })).value;
  assert.equal(nestedPrev.ok, true);
  const nestedDone = (await host.call({ action: 'confirm', previewToken: nestedPrev.previewToken })).value;
  assert.equal(nestedDone.ok, true);
  const impBackups2 = readdirSync(join(s.privateRoot, 'import-backups'));
  const linksEntry = impBackups2.find(stamp => existsSync(join(s.privateRoot, 'import-backups', stamp, 'links.json')));
  assert.ok(linksEntry, 'expected links.json for nested symlink backup');
  const recordedLinks = JSON.parse(readFileSync(join(s.privateRoot, 'import-backups', linksEntry, 'links.json'), 'utf8'));
  assert.equal(recordedLinks.some(item => item.path === 'nested-link/linked.md'), true);

  // Forced backup failure inside replace() and retire() rolls back original entry intact.
  const s2 = setup(t);
  writeSkill(s2.real, 'alpha', { body: 'Do not lose me.\n' });
  await s2.lib.sync();
  const { host: host2 } = await takeover(s2);
  await s2.lib.sync();
  // Symlink backup directly records links.json without calling readdir.
  const linkSource = join(s2.base, 'raw-link');
  symlinkSync(join(s2.real, 'alpha'), linkSource, process.platform === 'win32' ? 'junction' : 'dir');
  await s2.lib.backupFolder(linkSource, 'raw-link', false);
  const bks = readdirSync(join(s2.privateRoot, 'library', 'backups'));
  const rawLinkBackup = bks.find(stamp => existsSync(join(s2.privateRoot, 'library', 'backups', stamp, 'links.json')));
  assert.ok(rawLinkBackup);
  assert.deepEqual(JSON.parse(readFileSync(join(s2.privateRoot, 'library', 'backups', rawLinkBackup, 'links.json'), 'utf8')),
    [{ path: 'raw-link', target: join(s2.real, 'alpha') }]);

  // Force backupFolder failure during replace(): original alpha must remain intact!
  const origBackup = s2.lib.backupFolder.bind(s2.lib);
  s2.lib.backupFolder = async () => { throw new Error('forced-backup-failure'); };
  await assert.rejects(
    s2.lib.replace('alpha', [{ path: 'SKILL.md', data: Buffer.from('replacement') }], undefined, true),
    /forced-backup-failure/,
  );
  assert.match(readFileSync(join(s2.real, 'alpha', 'SKILL.md'), 'utf8'), /Do not lose me/);

  // Force backupFolder failure during retire(): original modified alpha must remain intact!
  writeFileSync(join(s2.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nModified before retire.\n');
  const alphaId = statusOf(s2.lib, 'alpha').skillId;
  await assert.rejects(
    s2.lib.retire({
      delivery: { skillId: alphaId, deliveryId: `delivery_${hex()}` },
      manifest: { slug: 'alpha' },
    }),
    /forced-backup-failure/,
  );
  assert.match(readFileSync(join(s2.real, 'alpha', 'SKILL.md'), 'utf8'), /Modified before retire/);
  s2.lib.backupFolder = origBackup;
  // Also confirm pending-takeover outcome was reported before takeover (on s).
  await s.lib.sync();
  assert.equal(s.lib.status().lastSync.outcome, 'pending-takeover');
});

test('[C2] imported-conflict stays conflict across sync() and never auto-uploads or publishes', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha', { body: 'Original synced body.\n' });
  await s.lib.sync();
  const { host } = await takeover(s);
  await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');

  const ext = join(s.base, 'ext');
  mkdirSync(ext);
  const src = writeSkill(ext, 'alpha', { body: 'Imported divergent body.\n' });
  const prev = (await host.call({ action: 'preview', operation: 'import', sourcePath: src })).value;
  assert.equal(prev.ok, true);
  const done = (await host.call({ action: 'confirm', previewToken: prev.previewToken })).value;
  assert.equal(done.ok, true);
  assert.equal(done.result, 'imported-conflict');

  const writesBefore = s.gw.writes().length;
  for (let i = 0; i < 4; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'conflict');
  assert.equal(statusOf(s.lib, 'alpha').reason, 'imported-different-version');
  assert.equal(s.gw.writes().length, writesBefore, 'imported-conflict must never auto-upload or publish');
  assert.match(readFileSync(join(s.real, 'alpha', 'SKILL.md'), 'utf8'), /Imported divergent body/);

  // Restart from persisted state.json -> holdTree remains enforced!
  const reloaded = s.make();
  await reloaded.sync();
  assert.equal(statusOf(reloaded, 'alpha').status, 'conflict');
  assert.equal(statusOf(reloaded, 'alpha').reason, 'imported-different-version');
  assert.equal(s.gw.writes().length, writesBefore);

  // Even a pre-holdTree state record (no holdTree field) with conflict + imported-different-version stays held.
  const statePath = join(s.privateRoot, 'library', 'state.json');
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  delete saved.skills.alpha.holdTree;
  writeFileSync(statePath, JSON.stringify(saved));
  const legacyReloaded = s.make();
  for (let i = 0; i < 4; i++) await legacyReloaded.sync();
  assert.equal(statusOf(legacyReloaded, 'alpha').status, 'conflict');
  assert.equal(statusOf(legacyReloaded, 'alpha').reason, 'imported-different-version');
  assert.equal(s.gw.writes().length, writesBefore);
});

test('[C3] upload-conflict omits baseReleaseId, never auto-publishes, rejects offline/excluded, and resumes rec.upload', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha', { body: 'Base synced body.\n' });
  await s.lib.sync();
  const { host } = await takeover(s);
  await s.lib.sync();
  const ext = join(s.base, 'ext');
  mkdirSync(ext);
  const src = writeSkill(ext, 'alpha', { body: 'Imported conflict body.\n' });
  const impPrev = (await host.call({ action: 'preview', operation: 'import', sourcePath: src })).value;
  assert.equal((await host.call({ action: 'confirm', previewToken: impPrev.previewToken })).value.result, 'imported-conflict');

  // Offline check: upload-conflict fails cleanly without uploading.
  s.gw.mode = 'offline';
  await s.lib.sync();
  const offlineRes = (await host.call({ action: 'upload-conflict', slug: 'alpha' })).value;
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.error, 'gateway-offline');
  s.gw.mode = 'online';
  await s.lib.sync();

  // Excluded check: upload-conflict fails cleanly.
  assert.equal((await host.call({ action: 'exclude', slug: 'alpha' })).value.ok, true);
  assert.equal((await host.call({ action: 'upload-conflict', slug: 'alpha' })).value.error, 'skill-excluded');
  assert.equal((await host.call({ action: 'include', slug: 'alpha' })).value.ok, true);

  // First attempt fails transiently at candidate step -> leaves rec.upload persisted; status stays conflict!
  const origUpload = s.gw.upload;
  let dropCandidate = true;
  const seenBeginOps = [];
  const seenCandidates = [];
  s.gw.channel.upload = async (method, data) => {
    if (method === 'begin') seenBeginOps.push(data.operationId);
    if (method === 'candidate') {
      seenCandidates.push(data);
      if (dropCandidate) { dropCandidate = false; throw new Error('synthetic drop'); }
    }
    return origUpload(method, data);
  };
  const first = (await host.call({ action: 'upload-conflict', slug: 'alpha' })).value;
  assert.equal(first.ok, false);
  assert.equal(statusOf(s.lib, 'alpha').status, 'conflict');

  // Resuming upload-conflict reuses existing rec.upload (same begin operationId / uploadId) and omits baseReleaseId!
  const second = (await host.call({ action: 'upload-conflict', slug: 'alpha' })).value;
  assert.equal(second.ok, true);
  assert.equal(second.result, 'uploaded');
  assert.equal(second.state, 'conflict');
  assert.equal(seenBeginOps.length, 1, 'should resume existing rec.upload without starting a new begin');
  assert.equal(Object.hasOwn(seenCandidates.at(-1), 'baseReleaseId'), false, 'upload-conflict must omit baseReleaseId');
  assert.equal(statusOf(s.lib, 'alpha').status, 'conflict');
});

test('[C4] resolve(gateway) with no rec.conflict lands rec.base immediately', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha', { body: 'Base V1 body.\n' });
  await s.lib.sync();
  const { host } = await takeover(s);
  await s.lib.sync();

  const ext = join(s.base, 'ext');
  mkdirSync(ext);
  const src = writeSkill(ext, 'alpha', { body: 'Imported divergent body.\n' });
  const impPrev = (await host.call({ action: 'preview', operation: 'import', sourcePath: src })).value;
  assert.equal((await host.call({ action: 'confirm', previewToken: impPrev.previewToken })).value.result, 'imported-conflict');
  assert.equal(statusOf(s.lib, 'alpha').status, 'conflict');

  const gwPrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' })).value;
  assert.equal(gwPrev.ok, true);
  const gwDone = (await host.call({ action: 'confirm', previewToken: gwPrev.previewToken })).value;
  assert.equal(gwDone.ok, true);
  assert.equal(gwDone.result, 'landed');
  assert.equal(gwDone.landed, true);
  assert.equal(gwDone.candidate, 'none');
  assert.match(readFileSync(join(s.real, 'alpha', 'SKILL.md'), 'utf8'), /Base V1 body/);
  assert.equal(statusOf(s.lib, 'alpha').status, 'synced');
  assert.equal(statusOf(s.lib, 'alpha').reason, undefined);
});

test('[M7] resolve(gateway) checks revocation, conflict lock, local replace order, and refreshes pre-CET-059 rec.base', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha', { body: 'V1.\n' });
  await s.lib.sync();
  const { host } = await takeover(s);
  await s.lib.sync();
  const skillId = statusOf(s.lib, 'alpha').skillId;

  // Create a conflict with an uploaded stale candidate.
  writeFileSync(join(s.real, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Synthetic library skill\n---\n\nLocal edit.\n');
  s.gw.remote(skillId, 'Remote V2.\n');
  for (let i = 0; i < 3; i++) await s.lib.sync();
  assert.equal(statusOf(s.lib, 'alpha').status, 'conflict');

  // Preview, then deliver Remote V3 -> confirm must reject with preview-stale!
  const stalePrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' })).value;
  assert.equal(stalePrev.ok, true);
  s.gw.remote(skillId, 'Remote V3.\n');
  await s.lib.sync();
  const staleDone = (await host.call({ action: 'confirm', previewToken: stalePrev.previewToken })).value;
  assert.equal(staleDone.ok, false);
  assert.equal(staleDone.error, 'preview-stale');

  // Local replace failure must NOT reject the remote conflict candidate on Gateway!
  const failPrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' })).value;
  assert.equal(failPrev.ok, true);
  const rejectsBefore = s.gw.requests.filter(r => r.method === 'library/review' && r.data.action === 'reject').length;
  const origReplace = s.lib.replace.bind(s.lib);
  s.lib.replace = async () => false;
  const failDone = (await host.call({ action: 'confirm', previewToken: failPrev.previewToken })).value;
  assert.equal(failDone.ok, false);
  assert.equal(failDone.error, 'replace-failed');
  assert.equal(s.gw.requests.filter(r => r.method === 'library/review' && r.data.action === 'reject').length, rejectsBefore);
  s.lib.replace = origReplace;

  // Revoked host rejects resolve(gateway) preview and confirm with host-unauthorized.
  const revPrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' })).value;
  assert.equal(revPrev.ok, true);
  s.gw.mode = 'denied';
  await s.lib.sync();
  assert.equal(s.lib.status().revoked, true);
  assert.equal((await host.call({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' })).value.error, 'host-unauthorized');
  assert.equal((await host.call({ action: 'confirm', previewToken: revPrev.previewToken })).value.error, 'host-unauthorized');
  s.gw.mode = 'online';
  await s.lib.sync();
  assert.equal(s.lib.status().revoked, false);

  // Land Remote V3 cleanly, then downgrade state.json base to pre-CET-059 shape (desiredRevision: 0) and call land().
  const okPrev = (await host.call({ action: 'preview', operation: 'resolve', slug: 'alpha', choice: 'gateway' })).value;
  assert.equal((await host.call({ action: 'confirm', previewToken: okPrev.previewToken })).value.landed, true);
  const rec = s.lib.state.skills.alpha;
  const currentDelivery = s.gw.deliveries.filter(d => d.delivery.skillId === skillId).at(-1);
  const savedRev = currentDelivery.delivery.desiredRevision;
  const savedVer = currentDelivery.release.manifest.version;
  rec.base = { ...rec.base, desiredRevision: 0, version: '0.0.0', fields: { ...rec.base.fields, executors: [] } };
  const releaseDir = join(s.privateRoot, 'releases', currentDelivery.delivery.deliveryId);
  const landedOk = await s.lib.land({ delivery: currentDelivery.delivery, manifest: currentDelivery.release.manifest, directory: releaseDir });
  assert.equal(landedOk, true);
  assert.equal(rec.base.desiredRevision, savedRev);
  assert.equal(rec.base.version, savedVer);
  assert.deepEqual(rec.base.fields.executors, ['dsh']);
});

test('[M8] startHostLibrary retries failed initial reportHealth() on the next call instead of throttling for 60s', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  let calls = 0;
  const channel = {
    ...s.gw.channel,
    async health(report) {
      calls += 1;
      if (calls === 1) throw new Error('owner not ready yet');
      return { ok: true, reportedAt: report.reportedAt };
    },
  };
  const plane = { skillChannel: () => channel };
  const stop = startHostLibrary(plane, { privateRoot: s.privateRoot, userRoot: s.userRoot, missingThreshold: { count: 3, ratio: 0.2 } },
    { log() {}, scanMs: 60_000, healthIntervalMs: 60_000 });
  t.after(() => stop());
  await stop.sync();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 1);
  // Next call retries immediately because the first call failed.
  await stop.sync();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 2);
  // Third call with identical healthy state IS throttled because the second succeeded.
  await stop.sync();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 2);
  await stop();
});

test('[M10] registerSkillLibraryPanel drops invalid slugs failing isBotSkillSlug', async () => {
  let route;
  const dispose = registerSkillLibraryPanel(
    { register(r) { route = r; return async () => {}; } },
    () => ({
      ...disabledSkillLibraryStatus({ configState: 'valid', now: 100 }),
      excluded: ['good-skill', '../escape', 'BadCaps', 'has space'],
      skills: [
        { slug: 'good-skill', status: 'synced' },
        { slug: '../escape', status: 'unmanaged', reason: 'path' },
        { slug: 'UPPER', status: 'unmanaged' },
      ],
      lastSync: {
        at: 100,
        outcome: 'partial',
        items: [
          { slug: 'good-skill', status: 'synced' },
          { slug: '../bad', status: 'unmanaged' },
        ],
      },
    }),
  );
  const res = await route.fetch(new Request('http://localhost' + route.path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cetus-panel': '1' },
    body: '{}',
  }));
  const payload = await res.json();
  assert.deepEqual(payload.managedSkillLibrary.excluded, ['good-skill']);
  assert.deepEqual(payload.managedSkillLibrary.skills.map(item => item.slug), ['good-skill']);
  assert.deepEqual(payload.managedSkillLibrary.lastSync.items.map(item => item.slug), ['good-skill']);
  await dispose();
});

test('[M6] client/index.js SkillLibraryHealthPanel parses cleanly and uses controller.signal.aborted', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'client', 'index.js'), 'utf8');
  assert.doesNotThrow(() => new Function(source));
  const start = source.indexOf('function SkillLibraryHealthPanel()');
  const end = source.indexOf('function PersonalQueue()');
  assert.ok(start > 0 && end > start);
  const panelSource = source.slice(start, end);
  assert.match(panelSource, /React\.useRef\(null\)/);
  assert.match(panelSource, /controller\.signal\.aborted/);
  assert.doesNotMatch(panelSource, /(?<!controller\.)\bsignal\.aborted\b/);
  assert.match(panelSource, /labelCode\("sl:p:", data\.paused\)/);
  assert.match(panelSource, /labelCode\("sl:o:", data\.lastSync\.outcome\)/);
});

test('low-polish guards: takeover overlap, exclude/include validation, retry offline/revoked, and pairwise unreadable diff', async t => {
  const s = setup(t);
  writeSkill(s.real, 'alpha');
  writeSkill(s.real, 'beta');
  const host = dsh();
  new SkillSyncTool({ library: s.lib, tools: host.tools, on: host.on });

  // takeoverPreview rejects overlap between include and exclude.
  const overlap = (await host.call({ action: 'takeover', include: ['alpha'], exclude: ['alpha'] })).value;
  assert.equal(overlap.ok, false);
  assert.equal(overlap.error, 'slug-overlap');

  await takeover(s, host);
  await s.lib.sync();

  // exclude/include reject invalid and unknown slugs.
  assert.equal((await host.call({ action: 'exclude', slug: '../bad' })).value.error, 'slug-invalid');
  assert.equal((await host.call({ action: 'exclude', slug: 'does-not-exist' })).value.error, 'unknown-skill');
  assert.equal((await host.call({ action: 'include', slug: 'does-not-exist' })).value.error, 'unknown-skill');

  // Pending preview is invalidated when slug is excluded, and confirm/retry/restore-local return skill-excluded.
  const retPrev = (await host.call({ action: 'preview', operation: 'retire', slug: 'alpha' })).value;
  assert.equal(retPrev.ok, true);
  assert.equal((await host.call({ action: 'exclude', slug: 'alpha' })).value.ok, true);
  assert.equal((await host.call({ action: 'confirm', previewToken: retPrev.previewToken })).denied !== undefined, true);
  assert.equal((await host.call({ action: 'retry', slug: 'alpha' })).value.error, 'skill-excluded');
  assert.equal((await host.call({ action: 'restore-local', slug: 'alpha' })).value.error, 'skill-excluded');
  assert.equal((await host.call({ action: 'include', slug: 'alpha' })).value.ok, true);

  // retry returns error without clearing refused when offline or revoked.
  s.lib.state.skills.beta.refused = { tree: 'abc', status: 'denied', reason: 'permission' };
  s.lib.state.skills.beta.status = 'denied';
  s.gw.mode = 'offline';
  await s.lib.sync();
  assert.equal((await host.call({ action: 'retry', slug: 'beta' })).value.error, 'gateway-offline');
  assert.ok(s.lib.state.skills.beta.refused, 'refused must stay intact when retry fails offline');
  s.gw.mode = 'denied';
  await s.lib.sync();
  assert.equal((await host.call({ action: 'retry', slug: 'beta' })).value.error, 'revoked');
  assert.ok(s.lib.state.skills.beta.refused, 'refused must stay intact when retry fails revoked');
  s.gw.mode = 'online';
  await s.lib.sync();

  // Pairwise diff reports localUnreadable and omits locations.local when local folder cannot be read.
  const s2 = setup(t);
  const sharedId = s2.gw.addSkill('shared', 'Gateway body.\n');
  writeSkill(s2.real, 'shared', { body: 'Local body.\n' });
  const h2 = dsh();
  await takeover(s2, h2);
  s2.gw.deliver(sharedId);
  await s2.lib.sync();
  assert.equal(statusOf(s2.lib, 'shared').status, 'conflict');
  rmSync(join(s2.real, 'shared'), { recursive: true });
  writeFileSync(join(s2.real, 'shared'), 'not-a-directory');
  const diffRes = (await h2.call({ action: 'diff', slug: 'shared' })).value;
  assert.equal(diffRes.ok, true);
  assert.equal(diffRes.mode, 'pairwise');
  assert.equal(diffRes.localUnreadable, true);
  assert.equal(diffRes.locations.local, undefined);
  assert.ok(diffRes.locations.gateway);
});
