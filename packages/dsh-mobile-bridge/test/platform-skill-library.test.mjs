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
  CAP_RESOURCES_V1, CAP_SKILL_LIBRARY_V1, PLATFORM_KEYSET_FRESHNESS_MS, SKILL_LIBRARY_HEADER, skillSigningBytes,
} from '@dsh-mobile/protocol';
import { packSkillFiles, readSkillDirectory, skillManifestText, unpackSkillBundle, verifySkillBundle } from '@dsh-mobile/protocol/skill-bundle';

/** The library Gateway and hosts accept local paths in file contents. */
const LIBRARY = { localPaths: true };
import { testRoot, trustLeaf } from './trust-fixture.mjs';
import { HostSkillLibrary, SkillSyncTool, resolveSkillLibraryConfig, SKILL_SYNC_TOOL } from '../src/platform-skill-library.ts';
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
        candidates: skill.candidates.map(({ candidateId, state }) => ({ candidateId, state, version: '1.0.0' })) })) };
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
    ['status', 'scan', 'diff', 'sync', 'takeover', 'preview', 'confirm', 'restore-local']);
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
  const front = text.split('\n---')[0];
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
