import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import * as p from '../src/index.ts';
import { assertSkillText, packSkillFiles, readSkillDirectory, skillManifestText, skillTextHasLocalPath, unpackSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';

const id = kind => `${kind}_${'a'.repeat(32)}`;
const accountId = `acc_${'A'.repeat(22)}`;
const hostId = id('h');
const node = { targetKind: 'node', targetId: id('bn'), accountId, botId: 'demo', spaceId: id('space') };
const skillId = id('skill'), releaseId = id('release'), candidateId = id('candidate');
const confirmationId = id('confirmation'), operationId = id('operation');
const digest = '1'.repeat(64);
const write = { operationId, expectedRevision: 3 };
const kindChange = { skillId, executors: ['dsh'], bots: [node] };

test('library channel is a separate host path with an exact method set; existing channels keep theirs', () => {
  assert.equal(p.CAP_SKILL_LIBRARY_V1, 'resources/library/v1');
  assert.equal(p.SKILL_LIBRARY_HEADER, 'x-cetus-skill-library');
  assert.deepEqual([...p.SKILL_CHANNEL_METHODS.library].sort(),
    ['diff', 'health', 'kind', 'list', 'preview', 'remove', 'restore', 'review', 'rollback', 'status'].sort());
  assert.deepEqual([...p.SKILL_CHANNEL_METHODS.host], ['begin', 'upload', 'candidate', 'plan', 'download', 'report', 'status']);
  assert.deepEqual([...p.SKILL_CHANNEL_METHODS.node], ['plan', 'download', 'report', 'status', 'inventory']);
  for (const channel of ['app', 'admin']) assert.ok(p.SKILL_CHANNEL_METHODS[channel].includes('kind'));
  for (const channel of ['host', 'node']) assert.equal(p.SKILL_CHANNEL_METHODS[channel].includes('kind'), false);
  for (const channel of ['host', 'app', 'admin', 'library']) assert.equal(p.SKILL_CHANNEL_METHODS[channel].includes('inventory'), false);
  for (const banned of ['fork', 'track', 'configure', 'begin', 'upload', 'candidate', 'plan', 'download', 'report']) {
    assert.equal(p.SKILL_CHANNEL_METHODS.library.includes(banned), false, banned);
  }
  assert.equal(p.skillMethodForPath('library', '/api/v1/bridge/resources/skills/library/kind'), 'kind');
  assert.equal(p.skillMethodForPath('library', '/api/v1/bridge/resources/skills/library/status'), 'status');
  for (const bad of ['/api/v1/bridge/resources/skills/kind', '/api/v1/bridge/resources/skills/library/fork',
    '/api/v1/bridge/resources/skills/library/kind/', '/api/v1/app/resources/skills/library/kind']) {
    assert.equal(p.skillMethodForPath('library', bad), null, bad);
  }
  // Existing host paths never resolve to library methods.
  assert.equal(p.skillMethodForPath('host', '/api/v1/bridge/resources/skills/library/list'), null);
  assert.equal(p.skillMethodForPath('host', '/api/v1/bridge/resources/skills/list'), null);
  assert.equal(p.skillMethodForPath('node', '/api/v1/bot-nodes/resources/skills/inventory'), 'inventory');
});

test('library requests reuse the management shapes; kind is preview-first and exact', () => {
  const ok = {
    list: { limit: 50 }, diff: { skillId, fromId: releaseId, toId: candidateId },
    preview: { ...write, action: 'kind', change: kindChange },
    review: { ...write, candidateId, action: 'publish', changeDigest: digest, confirmationId },
    rollback: { ...write, skillId, releaseId, confirmationId },
    remove: { ...write, skillId, mode: 'retire', confirmationId },
    restore: { ...write, skillId, mode: 'retire', confirmationId },
    kind: { ...write, ...kindChange, changeDigest: digest, confirmationId },
    status: { method: 'kind', operationId },
  };
  for (const [method, args] of Object.entries(ok)) {
    assert.equal(p.isSkillRequest('library', method, args), true, method);
    assert.equal(p.isSkillRequest('library', method, { ...args, extra: 1 }), false, method);
  }
  assert.equal(p.isSkillRequest('app', 'kind', ok.kind), true);
  assert.equal(p.isSkillRequest('admin', 'preview', ok.preview), true);
  assert.equal(p.isSkillRequest('library', 'status', { method: 'fork', operationId }), false);
  assert.equal(p.isSkillRequest('library', 'status', { method: 'begin', operationId }), false);
  // The library channel never removes one target only: it manages the whole personal library.
  assert.equal(p.isSkillRequest('library', 'remove', { ...write, skillId, mode: 'local', targetId: hostId, confirmationId }), false);
  const { confirmationId: _c, ...unconfirmed } = ok.kind;
  assert.equal(p.isSkillRequest('library', 'kind', unconfirmed), false);
  for (const change of [
    { ...kindChange, executors: [] }, { ...kindChange, executors: ['dsh', 'dsh'] }, { ...kindChange, executors: ['web'] },
    { ...kindChange, bots: [{ targetKind: 'host', targetId: hostId, accountId }] }, { ...kindChange, bots: [node, node] },
    { skillId, executors: ['dsh'] }, { ...kindChange, grants: [] },
  ]) {
    assert.equal(p.isSkillRequest('library', 'preview', { ...write, action: 'kind', change }), false, JSON.stringify(change));
  }
  assert.equal(p.isSkillRequest('library', 'preview', { ...write, action: 'configure',
    change: { skillId, grants: [], targets: [], publishMode: 'auto' } }), false);
  assert.equal(p.isSkillRequest('library', 'preview', { ...write, action: 'track',
    change: { skillId, upstreamReleaseId: releaseId, decision: 'ignore' } }), false);
});

test('kind results are method-bound and the release is optional', () => {
  assert.equal(p.isSkillWriteResult('kind', { revision: 4 }), true);
  assert.equal(p.isSkillWriteResult('kind', { revision: 4, releaseId }), true);
  assert.equal(p.isSkillWriteResult('kind', { revision: 4, releaseId, state: 'published' }), false);
  const receipt = { method: 'kind', operationId, parameterDigest: digest, result: { revision: 4, releaseId } };
  assert.equal(p.isSkillStatus({ state: 'succeeded', receipt }, { method: 'kind', operationId }), true);
  assert.equal(p.isSkillStatus({ state: 'succeeded', receipt }, { method: 'rollback', operationId }), false);
});

test('list may mark library mode in the body for clients without response headers', () => {
  assert.equal(p.isSkillListResponse({ items: [] }), true);
  assert.equal(p.isSkillListResponse({ items: [], library: true }), true);
  for (const library of [false, 'true', 1, null]) assert.equal(p.isSkillListResponse({ items: [], library }), false);
  const report = {
    enabled: true, configState: 'valid', platformControlEnabled: true, takenOver: true,
    gateway: 'supported', revoked: false, toolRegistered: true, approvalHookRegistered: true,
    nextAction: 'ready-use-dsh-command', skillsCount: { managed: 2, conflict: 1, unmanaged: 0, excluded: 1 },
    reportedAt: 1700000000000,
  };
  assert.equal(p.isSkillRequest('library', 'health', report), true);
  assert.equal(p.isSkillRequest('host', 'health', report), false);
  assert.equal(p.isSkillRequest('app', 'health', report), false);
  assert.equal(p.isSkillRequest('admin', 'health', report), false);
  assert.equal(p.isSkillRequest('library', 'status', { method: 'health', operationId }), false);
  assert.equal(p.isSkillRequest('library', 'health', { ...report, path: '/Users/secret' }), false);
  assert.equal(p.isSkillRequest('library', 'health', { ...report, paused: 'bad/code' }), false);
  assert.equal(p.isSkillRequest('library', 'health', { ...report, configIssue: 'not-a-known-issue' }), false);
  assert.equal(p.isSkillLibraryHealthReport({ ...report, enabled: false, configState: 'invalid', configIssue: 'user-root-not-absolute', toolRegistered: false, approvalHookRegistered: false, paused: 'mass-missing' }), true);
  const hostHealth = { hostId, ...report };
  assert.equal(p.isSkillListResponse({ items: [], library: true, hostsHealth: [hostHealth] }), true);
  assert.equal(p.isSkillListResponse({ items: [], library: true, hostsHealth: [hostHealth, hostHealth] }), false);
  assert.equal(p.isSkillListResponse({ items: [], library: true, hostsHealth: [{ ...hostHealth, hostId: 'bad' }] }), false);
  assert.equal(p.isSkillListResponse({ items: [], library: true, hostsHealth: [{ ...hostHealth, userRoot: '/Users/me' }] }), false);
  assert.equal(p.skillMethodForPath('library', '/api/v1/bridge/resources/skills/library/health'), 'health');
});

test('inventory is a node-only read with exact, bounded items', () => {
  assert.equal(p.isSkillRequest('node', 'inventory', { targetId: node.targetId }), true);
  assert.equal(p.isSkillRequest('node', 'inventory', { targetId: hostId }), false);
  assert.equal(p.isSkillRequest('node', 'status', { method: 'inventory', operationId }), false);
  const item = { skillId, accountId, slug: 'cw-bugfix', name: 'CW Bugfix', description: 'example', version: 'p.1',
    requiredConnectors: ['dsh', 'cteam'], bots: [{ botId: 'demo', spaceId: id('space') }],
    hosts: [{ hostId, installed: true }, { hostId: `h_${'b'.repeat(32)}`, installed: false }] };
  assert.equal(p.isSkillInventoryResponse({ items: [item] }), true);
  assert.equal(p.isSkillInventoryResponse({ items: [] }), true);
  for (const bad of [
    { ...item, hosts: [{ hostId, installed: 'yes' }] }, { ...item, bots: [{ botId: 'demo' }] },
    { ...item, path: '/Users/x' }, { ...item, hosts: [{ hostId, installed: true }, { hostId, installed: false }] },
  ]) assert.equal(p.isSkillInventoryResponse({ items: [bad] }), false);
  assert.equal(p.isSkillInventoryResponse({ items: [item, item] }), false);
  assert.equal(p.isSkillInventoryResponse({ items: Array.from({ length: 201 }, (_, i) =>
    ({ ...item, skillId: `skill_${String(i).padStart(32, '0')}` })) }), false);
});

test('Bot dispatch rows are view-only and carry what is missing; old rows are unchanged', () => {
  assert.equal(p.BOT_CAP_MANAGED_SKILLS_DISPATCH, 'bot/v1/managed-skills-dispatch');
  const row = { skillId, spaceId: id('space'), slug: 'cw-bugfix', name: 'CW Bugfix', description: 'example', version: 'p.1',
    requiresSkills: [], requiredConnectors: ['dsh', 'cteam'], resources: [], enabled: false, revision: 0, available: false };
  const old = { ...row, enabled: true, available: true };
  assert.ok(p.parseBotManagedSkillListResponse({ skills: [old] }));
  const dispatch = { ...row, mode: 'dispatch', missing: ['connector', 'not-installed'], missingConnectors: ['cteam'],
    hosts: [{ hostId, name: 'Mac mini', installed: false }] };
  assert.ok(p.parseBotManagedSkillListResponse({ skills: [dispatch] }));
  assert.ok(p.parseBotManagedSkillListResponse({ skills: [{ ...dispatch, missing: [], missingConnectors: [], available: true,
    hosts: [{ hostId, name: 'Mac mini', installed: true }] }] }));
  assert.ok(p.parseBotManagedSkillListResponse({ skills: [{ ...dispatch, missing: ['unknown'], missingConnectors: [], hosts: [] }] }));
  for (const bad of [
    { ...dispatch, enabled: true }, { ...dispatch, available: true }, { ...dispatch, unavailableReason: 'connector' },
    { ...dispatch, missing: ['connector', 'connector'] }, { ...dispatch, missing: ['other'] }, { ...dispatch, mode: 'run' },
    { ...dispatch, hosts: [{ hostId, installed: false }] }, { ...dispatch, missingConnectors: undefined },
    { ...old, missing: [] }, { ...dispatch, missing: ['dsh-host'], missingConnectors: [], hosts: [{ hostId, name: 'x', installed: null }] },
  ]) assert.equal(p.parseBotManagedSkillListResponse({ skills: [JSON.parse(JSON.stringify(bad))] }), null, JSON.stringify(bad));
  // A switch request for a dispatch row is shaped like any other; the node refuses it.
  assert.ok(p.parseBotManagedSkillSetArgs({ skillId, spaceId: id('space'), enabled: true, expectedRevision: 0 }));
});

async function folder(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'skill-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), data);
  }
  return root;
}
const fields = { schema: 1, slug: 'review-commit', name: 'Review', description: 'Synthetic', version: 'p.1',
  executors: ['dsh'], requiredConnectors: [], requiresSkills: [], resources: [], platforms: ['darwin', 'windows'], modelInvocable: true };

test('a DSH-native folder packs with a generated manifest that the verifier reads back exactly', async t => {
  const root = await folder(t, { 'SKILL.md': '---\nname: review-commit\n---\n# Review\n', 'templates/a.md': 'A', '.DS_Store': 'x' });
  const files = await readSkillDirectory(root, { ignore: name => name === '.DS_Store' });
  assert.deepEqual(files.map(f => f.path), ['SKILL.md', 'templates/a.md']);
  const text = skillManifestText(fields);
  assert.equal(typeof text, 'string');
  const bundle = packSkillFiles([...files, { path: 'manifest.yaml', data: Buffer.from(text) }]);
  const { manifest } = verifySkillBundle(bundle);
  const { files: listed, ...meta } = manifest;
  assert.deepEqual(meta, fields);
  assert.deepEqual(listed.map(f => f.path), ['SKILL.md', 'manifest.yaml', 'templates/a.md']);
  assert.deepEqual(packSkillFiles([...files].reverse().concat({ path: 'manifest.yaml', data: Buffer.from(text) })), bundle);
  assert.throws(() => skillManifestText({ ...fields, extra: 1 }), e => p.skillBundleReason?.(e) === 'manifest' || /Invalid/.test(e.message));
});

test('package format allows agents/, assets/ and a top-level README.md; other directories stay rejected', async t => {
  const reason = async promise => { try { await promise; return 'ok'; } catch (error) { return error.reason; } };
  const root = await folder(t, { 'SKILL.md': '# A\n', 'README.md': 'Readme\n', 'agents/openai.yaml': 'x: 1\n', 'assets/a.svg': '<svg/>\n' });
  const files = await readSkillDirectory(root);
  assert.deepEqual(files.map(f => f.path), ['README.md', 'SKILL.md', 'agents/openai.yaml', 'assets/a.svg']);
  const bundle = packSkillFiles([...files, { path: 'manifest.yaml', data: Buffer.from(skillManifestText(fields)) }]);
  assert.deepEqual(verifySkillBundle(bundle).manifest.files.map(f => f.path),
    ['README.md', 'SKILL.md', 'agents/openai.yaml', 'assets/a.svg', 'manifest.yaml']);
  assert.ok(p.isSkillManifest({ ...fields, files: ['README.md', 'SKILL.md', 'agents/a.md', 'assets/b.svg', 'manifest.yaml']
    .map(path => ({ path, bytes: 1, digest: '1'.repeat(64) })) }));
  for (const bad of ['NOTES.md', 'agents', 'state/x.yml', 'docs/README.md']) {
    assert.equal(p.isSkillManifest({ ...fields, files: ['SKILL.md', 'manifest.yaml', bad].sort()
      .map(path => ({ path, bytes: 1, digest: '1'.repeat(64) })) }), false, bad);
  }
  assert.equal(await reason(readSkillDirectory(await folder(t, { 'SKILL.md': '# A\n', 'state/x.yml': 'x' }))), 'path');
  assert.equal(await reason(readSkillDirectory(await folder(t, { 'SKILL.md': '# A\n', 'docs/README.md': 'x' }))), 'path');
});

test('skill descriptions may reach 1024 characters; Bot frames keep their 320 limit', () => {
  assert.equal(p.SKILL_MAX_DESCRIPTION, 1024);
  const long = 'd'.repeat(1024), files = ['SKILL.md', 'manifest.yaml'].map(path => ({ path, bytes: 1, digest: '1'.repeat(64) }));
  assert.ok(p.isSkillManifest({ ...fields, description: long, files }));
  assert.equal(p.isSkillManifest({ ...fields, description: long + 'd', files }), false);
  assert.equal(p.isSkillManifest({ ...fields, description: 'a\u0000b', files }), false);
  assert.ok(skillManifestText({ ...fields, description: long }));
  const summary = { slug: 'demo', name: 'Demo', description: long, ownerKind: 'personal', ownerId: accountId, skillId, revision: 1, publishMode: 'auto' };
  assert.equal(p.isSkillListResponse({ items: [summary] }), true);
  assert.equal(p.isSkillInventoryResponse({ items: [{ skillId, accountId, slug: 'demo', name: 'Demo', description: long, version: 'p.1',
    requiredConnectors: [], bots: [], hosts: [] }] }), true);
  assert.equal(p.isSkillNew({ slug: 'demo', name: 'Demo', description: long, ownerKind: 'personal', ownerId: accountId, targets: [] }), true);
  // Bot frames are unchanged: a node truncates before projecting.
  const row = { skillId, spaceId: id('space'), slug: 'demo', name: 'Demo', description: 'd'.repeat(321), version: 'p.1',
    requiresSkills: [], requiredConnectors: [], resources: [], enabled: false, revision: 0, available: false };
  assert.equal(p.parseBotManagedSkillListResponse({ skills: [row] }), null);
  assert.equal(p.botSkillDescriptionPreview('d'.repeat(1024)).length, 320);
  assert.equal(p.botSkillDescriptionPreview('short'), 'short');
  assert.equal([...p.botSkillDescriptionPreview('字'.repeat(400))].length, 320);
});

test('local paths in file contents are allowed only when the caller opts in; credentials never are', async t => {
  const reason = async promise => { try { await promise; return 'ok'; } catch (error) { return error.reason; } };
  const local = await folder(t, { 'SKILL.md': 'Run from /Users/me/project\n', 'references/a.md': 'C:\\work\\x\n' });
  assert.equal(await reason(readSkillDirectory(local)), 'sensitive');
  const files = await readSkillDirectory(local, { localPaths: true });
  assert.equal(skillTextHasLocalPath('see /Volumes/EXT/x'), true);
  assert.equal(skillTextHasLocalPath('plain text'), false);
  const manifest = { path: 'manifest.yaml', data: Buffer.from(skillManifestText(fields)) };
  assert.throws(() => packSkillFiles([...files, manifest]), e => e.reason === 'sensitive');
  const bundle = packSkillFiles([...files, manifest], { localPaths: true });
  assert.throws(() => verifySkillBundle(bundle), e => e.reason === 'sensitive');
  assert.ok(verifySkillBundle(bundle, { localPaths: true }).manifest);
  assert.throws(() => unpackSkillBundle(bundle), e => e.reason === 'sensitive');
  assert.equal(unpackSkillBundle(bundle, { localPaths: true }).files.length, 3);
  // Credentials, metadata and path names keep the strict rules.
  assert.equal(await reason(readSkillDirectory(await folder(t, { 'SKILL.md': 'token: abcdef\n' }), { localPaths: true })), 'sensitive');
  assert.throws(() => skillManifestText({ ...fields, description: 'at /Users/me' }));
  // Cache directories and editor files can be skipped by name before any rule applies.
  const cached = await folder(t, { 'SKILL.md': '# A\n', 'scripts/a.py': 'print(1)\n', 'scripts/__pycache__/a.cpython-315.pyc': 'x', '.gitignore': 'x' });
  assert.ok(['sensitive', 'path'].includes(await reason(readSkillDirectory(cached))));
  const kept = await readSkillDirectory(cached, { ignore: name => name === '.gitignore' || name.endsWith('.pyc'),
    ignoreDirectory: name => name === '__pycache__' });
  // The file predicate never skips a directory.
  assert.equal(await reason(readSkillDirectory(cached, { ignore: name => name === '.gitignore' || name.endsWith('.pyc') || name === '__pycache__' })), 'sensitive');
  assert.deepEqual(kept.map(f => f.path), ['SKILL.md', 'scripts/a.py']);
});

test('credential references pass only with the library rule; literal values, key material and inline passwords never do', async t => {
  const relaxed = { credentialReferences: true };
  const references = ['token = get_token()', 'secret=os.environ["JUMP_SECRET"]', "token: '<token>'", 'token: "${DEVOPS_TOKEN}"',
    'password=PASSWORD', 'token: ""', 'authorization: headers.get("x")', 'Authorization: Bearer ${token}', 'api_key = self.api_key',
    'token=token,', '"token": process.env.CTEAM_TOKEN', 'secret: {{ vault_secret }}', 'token=None', 'token: xxx',
    'token: "your-token"', 'secret: "fake-secret-1"', 'headers = {"Authorization": "Bearer <token>"}',
    'X-DEVOPS-ACCESS-TOKEN: {DEVOPS_ACCESS_TOKEN}', '.map(token => {', 'if (token == expected)', 'authorization = (', '"Authorization": authorization,', 'secret = jump_secret'];
  for (const text of references) {
    assert.throws(() => assertSkillText(text), e => e.reason === 'sensitive', text);
    assert.doesNotThrow(() => assertSkillText(text, relaxed), text);
  }
  const literals = ['token: "abcdef123456"', 'token: abc123def456', 'password = "hunter2"', "secret='s3cr3t-value'",
    'Authorization: Bearer abcdefghijkl0123', 'https://user:pass@example.com/x', 'ghp_abcdefghijklmnopqrstu', 'sk-abcdefghijklmnop',
    '-----BEGIN OPENSSH PRIVATE KEY-----', 'token=a1', 'token: token-9f8e7d6c5b', 'token: abcdefabcdef', 'Bearer abcdefghijklmnop', 'token = {"a": "b1c2d3e4"}', 'token: {abc123def}', 'token: mysecrettoken', 'token: tokenvalueabc'];
  for (const text of literals) assert.throws(() => assertSkillText(text, relaxed), e => e.reason === 'sensitive', text);
  // Example configuration files may carry a restricted name only with the library rule.
  const reason = async (files, rules) => { try { await readSkillDirectory(await folder(t, files), rules); return 'ok'; } catch (e) { return e.reason; } };
  const example = { 'SKILL.md': '# A\n', 'references/cw-env.example.mac.json': '{}\n' };
  assert.equal(await reason(example), 'sensitive');
  assert.equal(await reason(example, relaxed), 'ok');
  assert.equal(await reason({ 'SKILL.md': '# A\n', 'references/cw-env.json': '{}\n' }, relaxed), 'sensitive');
  assert.equal(await reason({ 'SKILL.md': '# A\n', 'references/id_rsa.sample': 'x\n' }, relaxed), 'ok');
  assert.equal(await reason({ 'SKILL.md': '# A\n', 'references/key.pem': 'x\n' }, relaxed), 'sensitive');
  const files = await readSkillDirectory(await folder(t, { ...example, 'SKILL.md': 'token = get_token()\n' }), relaxed);
  const bundle = packSkillFiles([...files, { path: 'manifest.yaml', data: Buffer.from(skillManifestText(fields)) }], relaxed);
  assert.throws(() => verifySkillBundle(bundle), e => e.reason === 'sensitive');
  assert.ok(verifySkillBundle(bundle, relaxed));
});

test('directory reads keep the package rules: links, paths, sensitive text and a missing manifest are rejected', async t => {
  const reason = async promise => { try { await promise; return 'ok'; } catch (error) { return error.reason; } };
  const linked = await folder(t, { 'SKILL.md': '# A\n' });
  const outside = await folder(t, { 'x.md': 'x' });
  const reference = join(linked, 'references');
  // Windows directory junctions exercise the same traversal guard without requiring Developer Mode.
  if (process.platform === 'win32') await symlink(outside, reference, 'junction');
  else await symlink(join(outside, 'x.md'), reference);
  assert.equal(await reason(readSkillDirectory(linked)), 'link');
  assert.equal(await reason(readSkillDirectory(await folder(t, { 'SKILL.md': '# A\n', 'docs/x.md': 'x' }))), 'path');
  assert.equal(await reason(readSkillDirectory(await folder(t, { 'SKILL.md': 'see /Users/me/notes\n' }))), 'sensitive');
  const files = await readSkillDirectory(await folder(t, { 'SKILL.md': '# A\n' }));
  assert.throws(() => packSkillFiles(files), e => e.reason === 'manifest' || e.reason === 'invalid');
  assert.throws(() => packSkillFiles([...files, { path: 'manifest.yaml', data: Buffer.from(skillManifestText(fields)) },
    { path: 'SKILL.md', data: Buffer.from('dup') }]));
});
