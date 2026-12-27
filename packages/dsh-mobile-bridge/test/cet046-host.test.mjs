import assert from 'node:assert/strict';
import { linkSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BridgeError, parseKnowledgeHostReply, parseKnowledgeHostRequest } from '@dsh-mobile/protocol';
import { Config } from '../src/config.ts';
import { KnowledgeGit } from '../src/knowledge-git.ts';
import { repository } from './cet046-fixture.mjs';

test('knowledge host has exact schemas, explicit pins and a dedicated negotiated channel', async t => {
  const { call, target, note, repo, bridge } = repository(t);
  const status = { ...target, action: 'status' };
  const prepare = { ...note, action: 'prepare' };
  assert.deepEqual(Config({}).knowledgeRepositories, []);
  assert.equal(Config({ knowledgeRepositories: [repo] }).knowledgeRepositories[0].allowWrite, true);
  assert.throws(() => bridge([{ ...repo, root: '../anything' }]));
  assert.throws(() => bridge([{ ...repo, remoteUrl: 'https://secret@example.org/repo' }]));
  for (const bad of [{ ...status, path: '/tmp' }, { ...status, command: 'status' }, { ...prepare, branch: '--all' },
    { ...prepare, text: 'NUL\0' }, { ...prepare, baseVersion: 'HEAD' }, { ...prepare, action: 'exec' }]) {
    assert.equal(parseKnowledgeHostRequest(bad), null);
  }
  for (const ref of ['x.md', '../Notes/x.md', 'Notes/.git/x.md', 'Notes/ＳＫＩＬＬＳ/x.md', 'Notes/COM1.md',
    'Notes/.hidden.md', 'Notes/.. /x.md', 'Notes/x.exe', 'Notes/\\x.md', 'Notes/x:stream.md']) {
    assert.equal(parseKnowledgeHostRequest({ ...prepare, ref }), null, ref);
  }
  assert.equal(parseKnowledgeHostReply({ state: 'pushed' }), null);
  assert.equal(parseKnowledgeHostReply({ state: 'unknown', commit: note.baseVersion }), null);
  assert.equal(parseKnowledgeHostReply({ state: 'dirty', commit: note.baseVersion, path: repo.root }), null);
  for (const patch of [{ accountId: 'another' }, { nodeId: 'other' }, { hostId: 'other' }, { grantEpoch: 9 },
    { knowledgeScope: '0'.repeat(64) }, { configLease: { payload: { botId: 'bot', route: 'ordinary', allowedMethods: ['dispatch/inspect'] } } }]) {
    await assert.rejects(call(prepare, patch), { code: 'permission/denied' });
  }
  for (const patch of [{ libraryId: 'other' }, { botId: 'other' }, { spaceId: 'other' }, { notesSubdir: 'elsewhere' },
    { remoteHash: '0'.repeat(64) }, { branch: 'other' }]) await assert.rejects(call({ ...status, ...patch }), { code: 'permission/denied' });
  await assert.rejects(call(status, { knowledgeScope: undefined }), { code: 'capability/unavailable' });
  await assert.rejects(call(status, {}, bridge([])), { code: 'permission/denied' });
  await assert.rejects(call(prepare, {}, bridge([{ ...repo, allowWrite: false }])), { code: 'permission/denied' });
});

test('a clean exact baseline publishes only the approved bytes and receipts survive restart', async t => {
  const { call, target, note, git, root, bare, dataDir, baseVersion, bridge } = repository(t);
  const confirm = { ...note, action: 'confirm' };
  assert.deepEqual(await call({ ...target, action: 'status' }), { state: 'clean', commit: baseVersion, remoteCommit: baseVersion });
  assert.deepEqual(await call(confirm), { state: 'conflict' });
  assert.deepEqual(await call({ ...note, action: 'prepare' }), { state: 'ready', commit: baseVersion });
  assert.equal(git(root, 'rev-parse', 'HEAD').trim(), baseVersion);
  assert.deepEqual(await call({ ...confirm, text: 'altered' }), { state: 'conflict' });
  const receipt = await call(confirm);
  assert.equal(receipt.state, 'pushed');
  assert.equal(git(bare, 'rev-parse', 'main').trim(), receipt.commit);
  assert.equal(git(bare, 'show', '-s', '--format=%P', 'main').trim(), baseVersion);
  assert.equal(git(bare, 'show', `main:${note.ref}`), 'first\n' + note.text);
  assert.equal(git(root, 'rev-parse', 'HEAD').trim(), receipt.commit);
  assert.equal(readFileSync(join(root, note.ref), 'utf8'), 'first\n' + note.text);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.deepEqual(await call({ ...note, action: 'receipt' }, {}, bridge()), receipt);
  assert.deepEqual(await call(confirm, {}, bridge()), receipt);
  const create = { ...note, operationId: 'preview2', ref: 'Notes/new/独立.md', baseVersion: receipt.commit };
  assert.equal((await call({ ...create, action: 'prepare' })).state, 'ready');
  assert.equal((await call({ ...create, action: 'confirm' })).state, 'pushed');
  assert.equal(git(bare, 'show', `main:${create.ref}`), create.text);
  assert.deepEqual(await call({ ...note, action: 'receipt' }, {}, bridge()), receipt);
  assert.equal(readdirSync(dataDir).some(s => s.startsWith('knowledge-index-')), false);
});

test('dirty, linked, altered, or reconfigured worktrees cannot be used to publish unrelated history', async t => {
  const { call, target, note, git, root, bare, baseVersion, dataDir } = repository(t);
  const prepare = { ...note, action: 'prepare' };
  assert.equal((await call({ ...prepare, ref: 'Notes/日记 1.MD' })).state, 'conflict');
  assert.equal((await call(prepare)).state, 'ready');
  linkSync(join(root, note.ref), join(dataDir, 'outside.md'));
  assert.equal((await call({ ...note, action: 'confirm' })).state, 'conflict');
  writeFileSync(join(root, 'work.txt'), 'user draft');
  git(root, 'add', 'work.txt');
  assert.equal((await call({ ...target, action: 'status' })).state, 'dirty');
  assert.equal((await call({ ...note, action: 'confirm' })).state, 'conflict');
  git(root, 'commit', '-qm', 'local changes');
  assert.deepEqual(await call({ ...target, action: 'status' }), { state: 'conflict' });
  assert.equal((await call({ ...prepare, baseVersion: git(root, 'rev-parse', 'HEAD').trim(), operationId: 'other' })).state, 'conflict');
  git(root, 'config', 'remote.origin.pushurl', 'https://wrong.example.com/other');
  assert.deepEqual(await call({ ...target, action: 'status' }), { state: 'conflict' });
  assert.equal(git(bare, 'rev-parse', 'main').trim(), baseVersion);
  assert.equal(readFileSync(join(root, 'work.txt'), 'utf8'), 'user draft');
});

for (const race of ['delete', 'rewind']) test(`remote ${race} between verification and push cannot be overwritten`, async t => {
  const { call, note, git, bare, baseVersion } = repository(t);
  const original = KnowledgeGit.prototype.publish;
  const previous = git(bare, 'rev-parse', 'main^').trim();
  t.mock.method(KnowledgeGit.prototype, 'publish', async function (...args) {
    git(bare, 'update-ref', ...(race === 'delete' ? ['-d', 'refs/heads/main'] : ['refs/heads/main', previous]), baseVersion);
    return original.apply(this, args);
  });
  assert.equal((await call({ ...note, action: 'prepare' })).state, 'ready');
  assert.equal((await call({ ...note, action: 'confirm' })).state, 'conflict');
  assert.deepEqual(await call({ ...note, action: 'receipt' }), { state: 'conflict' });
  assert.equal(git(bare, 'for-each-ref', '--format=%(objectname)', 'refs/heads/main').trim(), race === 'delete' ? '' : previous);
});

test('lost push reply is reconciled once from the saved candidate and remote, without automatic retries', async t => {
  const { call, note, git, bare, bridge } = repository(t);
  assert.equal((await call({ ...note, action: 'prepare' })).state, 'ready');
  const original = KnowledgeGit.prototype.publish;
  const push = t.mock.method(KnowledgeGit.prototype, 'publish', async function (...args) {
    await original.apply(this, args);
    throw new Error('disconnect');
  });
  assert.deepEqual(await call({ ...note, action: 'confirm' }), { state: 'unknown' });
  assert.deepEqual(await call({ ...note, action: 'receipt' }, {}, bridge()), { state: 'pushed', commit: git(bare, 'rev-parse', 'main').trim() });
  assert.equal(push.mock.callCount(), 1);
});

test('an accepted push followed by branch deletion cannot be reported as a known refusal or success', async t => {
  const { call, note, git, bare } = repository(t);
  assert.equal((await call({ ...note, action: 'prepare' })).state, 'ready');
  const original = KnowledgeGit.prototype.publish;
  const push = t.mock.method(KnowledgeGit.prototype, 'publish', async function (base, commit) {
    await original.call(this, base, commit);
    git(bare, 'update-ref', '-d', 'refs/heads/main', commit);
  });
  assert.deepEqual(await call({ ...note, action: 'confirm' }), { state: 'unknown' });
  assert.deepEqual(await call({ ...note, action: 'receipt' }), { state: 'unknown' });
  assert.equal(push.mock.callCount(), 1);
});

test('pull requires an approved head, a clean checkout, fast-forward ancestry and in-scope notes', async t => {
  const { git, dataDir, root, bare, target, call, note, baseVersion } = repository(t);
  const upstream = join(dataDir, 'another');
  git(dataDir, 'clone', '-q', bare, upstream);
  const push = path => {
    writeFileSync(join(upstream, path), 'remote');
    git(upstream, 'add', '--', path);
    git(upstream, 'commit', '-qm', 'change');
    git(upstream, 'push', '-q', 'origin', 'main');
    return git(bare, 'rev-parse', 'main').trim();
  };
  const commit = push(note.ref);
  const pull = { ...target, action: 'pull', baseVersion: commit };
  assert.equal((await call({ ...pull, baseVersion })).state, 'conflict');
  assert.deepEqual(await call(pull), { state: 'pulled', commit });
  assert.equal(readFileSync(join(root, note.ref), 'utf8'), 'remote');
  const outside = push('README.md');
  assert.deepEqual(await call({ ...pull, baseVersion: outside }), { state: 'conflict' });
  assert.equal(git(root, 'rev-parse', 'HEAD').trim(), commit);
  writeFileSync(join(root, note.ref), 'draft');
  assert.equal((await call({ ...pull, baseVersion: outside })).state, 'conflict');
  assert.equal(readFileSync(join(root, note.ref), 'utf8'), 'draft');
});

test('revocation before push and expired preparations leave the remote unchanged', async t => {
  const { call, note, git, bare, baseVersion } = repository(t);
  const now = Date.now();
  await call({ ...note, action: 'prepare' }, { trustedNow: () => now });
  assert.equal((await call({ ...note, action: 'confirm' }, { trustedNow: () => now + 601_000 })).state, 'conflict');
  const original = KnowledgeGit.prototype.publish;
  let revoked = false;
  t.mock.method(KnowledgeGit.prototype, 'publish', function (...args) { revoked = true; return original.apply(this, args); });
  await assert.rejects(call({ ...note, action: 'confirm' }, { authorize() {
    if (revoked) throw new BridgeError('permission/denied');
  } }), { code: 'permission/denied' });
  assert.equal(git(bare, 'rev-parse', 'main').trim(), baseVersion);
});
