import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import { git, knowledgeGitFixture } from './knowledge-git-fixture.mjs';
import { IDS, serviceFixture } from './knowledge-service-fixture.mjs';

const threadId = 'thread_knowledge';
const changed = { code: 'permission/denied' };
const owner = (f, spaceId = IDS.personal, topic = threadId, extra = {}) => {
  const current = f.session(spaceId, topic);
  return (method, args = {}, hosts) => f.service.handle(`bot/knowledge/${method}`, () => {
    const live = current();
    return live && { ...live, hub: true, ...extra };
  }, { threadId: topic, spaceId, ...args }, hosts);
};

function grant(f, spaceId, item) {
  const space = f.grants.spaces[spaceId];
  space.revision++;
  space.resources.push({ resourceType: 'knowledge-library', resourceId: item.libraryId, provider: item.provider, revision: 1,
    actions: item.provider === 'notion' ? ['read', 'manage', 'write'] : ['read', 'manage', 'sync', 'write'] });
}

async function linked(t) {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  const call = owner(f);
  const { item } = await call('register', { provider: 'notion', label: '个人笔记' });
  const { libraryId } = item;
  await assert.rejects(call('browse', { libraryId }), changed);
  grant(f, IDS.personal, item);
  await f.apply();
  const start = await f.start(await f.authorize(libraryId));
  const code = f.notion.issueCode('mock-auth');
  assert.equal((await f.callback(`state=${start.state}&code=${code}`, start.cookie)).status, 200);
  const view = await call('connection', { libraryId, action: 'view' });
  await call('roots/select', { libraryId, rootIds: ['root-a'], expectedRevision: view.library.revision });
  const draft = { libraryId, title: '回顾', ref: 'root-a', text: '只记录这段文字\n不包含聊天历史' };
  const settings = { libraryId, expectedRevision: 1, mode: 'bot', suggest: true, autoSync: false };
  return { f, call, libraryId, draft, settings };
}

test('one registered Notion library shares only selected roots, and loses its token at last revocation', async t => {
  const { f, call, libraryId } = await linked(t);
  const other = owner(f, IDS.dev);
  await assert.rejects(other('browse', { libraryId }), changed);
  grant(f, IDS.dev, { libraryId, provider: 'notion' });
  await f.apply();
  assert.deepEqual((await other('browse', { libraryId })).items.map(i => i.ref), ['root-a', 'note-a']);
  await assert.rejects(other('query', { libraryId, ref: 'note-b' }), changed);
  assert.equal(f.notion.calls.exchange, 1);
  await call('default', { defaultSpaceId: IDS.personal });
  assert.equal((await other('catalog')).defaultSpaceId, IDS.personal);
  f.grants.spaces[IDS.personal].enabled = false;
  await f.apply();
  assert.equal((await other('catalog')).defaultSpaceId, undefined);
  await assert.rejects(call('query', { libraryId, ref: 'note-a' }), changed);
  assert.equal((await other('query', { libraryId, ref: 'note-a' })).items[0].content, 'ZQXNOTIONA body');
  f.grants.spaces[IDS.dev].enabled = false;
  await f.apply();
  assert.equal(f.db.prepare('SELECT sealed FROM knowledge_connections WHERE library_id=?').get(libraryId).sealed, null);
});

test('an OAuth start in a second space supersedes an earlier callback for the same registered library', async t => {
  const { f, call, libraryId } = await linked(t);
  grant(f, IDS.dev, { libraryId, provider: 'notion' });
  await f.apply();
  const first = await f.start(await f.authorize(libraryId));
  const other = owner(f, IDS.dev);
  const second = await other('connection', { libraryId, action: 'connect' });
  const next = await f.start(new URL(second.authUrl).searchParams.get('state'));
  const code = f.notion.issueCode('mock-auth');
  assert.equal((await f.callback(`state=${first.state}&code=${code}`, first.cookie)).status, 400);
  assert.equal(f.notion.calls.exchange, 1);
  assert.equal((await f.callback(`state=${next.state}&code=${code}`, next.cookie)).status, 200);
  assert.equal((await other('connection', { libraryId, action: 'view' })).library.state, 'awaiting_roots');
  assert.equal((await call('list')).items.find(item => item.libraryId === libraryId).state, 'awaiting_roots');
});

test('read-only vetoes templates and chat, new preferences and roots revoke drafts, receipt persists with no draft text', async t => {
  const { f, call, libraryId, settings, draft } = await linked(t);
  const confirm = p => call('confirm', { libraryId, previewId: p.previewId, decision: 'approve' });
  await assert.rejects(call('template/preview', { libraryId, parentId: draft.ref, template: 'inbox' }), changed);
  await assert.rejects(call('preview', draft), changed);
  await call('settings', settings);
  await assert.rejects(call('settings', settings), changed);
  await assert.rejects(call('preview', { ...draft, ref: 'note-a' }), changed);
  const one = await call('preview', draft);
  await call('settings', { ...settings, expectedRevision: 2, mode: 'read', suggest: false });
  await assert.rejects(confirm(one), changed);
  await call('settings', { ...settings, expectedRevision: 3 });
  const two = await call('preview', draft);
  await call('roots/select', { libraryId, rootIds: ['root-a'], expectedRevision: 1 });
  await assert.rejects(confirm(two), changed);
  const stale = await call('preview', draft);
  f.notion.state.revision++;
  assert.equal((await confirm(stale)).state, 'conflict');
  const expired = await call('preview', draft);
  f.clock.now += 301_000;
  await assert.rejects(confirm(expired), changed);
  const p = await call('preview', draft);
  await assert.rejects(owner(f, IDS.personal, 'thread_other')('confirm', { libraryId, previewId: p.previewId, decision: 'approve' }), changed);
  const [ok, replay] = await Promise.all([confirm(p), confirm(p)]);
  assert.equal(ok.state, 'written');
  assert.equal(replay.state, 'pending');
  assert.equal(f.notion.calls.create.length, 1);
  assert.deepEqual(f.notion.calls.create[0], { parentId: draft.ref, title: draft.title, text: draft.text });
  assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM knowledge_receipts').all()).includes(draft.title));
  await f.restart();
  await f.apply();
  assert.deepEqual(await call('receipt', { libraryId, previewId: p.previewId }), ok);
  assert.deepEqual(await confirm(p), ok);
  assert.equal(f.notion.calls.create.length, 1);
});

test('cancel, ambiguous post and restart never replay the create', async t => {
  const { f, call, libraryId, draft, settings } = await linked(t);
  await call('settings', settings);
  const confirm = (previewId, decision = 'approve') => call('confirm', { libraryId, previewId, decision });
  const cancelled = await call('preview', draft);
  assert.equal((await confirm(cancelled.previewId, 'cancel')).state, 'cancelled');
  assert.equal((await confirm(cancelled.previewId)).state, 'cancelled');
  const lost = await call('preview', draft);
  const create = f.notion.api.create;
  f.notion.api.create = async (...args) => { await create(...args); throw new Error('lost response'); };
  assert.equal((await confirm(lost.previewId)).state, 'unknown');
  f.db.prepare("UPDATE knowledge_receipts SET state='pending' WHERE preview_id=?").run(lost.previewId);
  await f.restart();
  await f.apply();
  assert.equal((await confirm(lost.previewId)).state, 'unknown');
  assert.equal(f.notion.calls.create.length, 1);
  await f.service.purge(IDS.botId, IDS.accountId);
  assert.equal(f.db.prepare('SELECT count(*) n FROM knowledge_receipts').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM knowledge_catalog').get().n, 0);
});

test('an owner Git grant separates read and write, refuses changed hosts, reindexes a confirmed append and blocks replay',
  { skip: process.platform === 'win32' && 'isolated Bot Git workers require POSIX' }, async t => {
    const repo = await knowledgeGitFixture(t, 'base');
    let pushes = 0;
    const run = promisify(execFile);
    const gitRunner = async command => {
      if (!['push', 'commit'].includes(command.args[0])) return repo.gitRunner(command);
      if (command.args[0] === 'push') pushes++;
      const { stdout } = await run(command.bin, command.args.map(s => s === repo.remote.url ? repo.bare : s),
        { cwd: command.cwd, signal: command.signal, encoding: 'buffer', env: { ...command.env, GIT_ALLOW_PROTOCOL: 'file' } });
      return { code: 0, stdout };
    };
    const f = await serviceFixture(t, { obsidian: false, extra: { gitRunner } });
    await f.apply();
    const hostId = `h_${'1'.repeat(32)}`;
    const call = owner(f, IDS.dev, threadId, { hostIds: [hostId] });
    const { item } = await call('register', { provider: 'obsidian', label: '笔记', remoteUrl: repo.remote.url, branch: 'main', notesSubdir: 'notes' });
    const { libraryId } = item;
    grant(f, IDS.dev, item);
    await f.apply();
    const view = (await call('list')).items[0];
    assert.equal(view.reason, 'unverified');
    const manifest = f.db.prepare('SELECT remote_url FROM knowledge_replicas WHERE library_id = ?').get(libraryId);
    assert.ok(manifest.remote_url.startsWith('sealed:'));
    assert.ok(!manifest.remote_url.includes(repo.remote.url));
    assert.ok(view.actions.includes('sync'));
    assert.equal((await call('sync', { libraryId })).status, 'updated');
    const ref = 'notes/same.md';
    const draft = { libraryId, ref, title: 'same', text: '\n追加' };
    const settings = { libraryId, mode: 'dsh', autoSync: false, suggest: true, expectedRevision: 1 };
    assert.equal((await call('browse', { libraryId })).items[0].ref, ref);
    await assert.rejects(call('preview', draft), changed);
    await call('settings', settings);
    let revision = '1:2';
    const baseVersion = await git(repo.bare, 'rev-parse', 'HEAD');
    const hosts = {
      list: () => [{ hostId, revision, label: 'Windows' }, { hostId: `h_${'2'.repeat(32)}`, label: 'unbound', revision }],
      async call(id, args, signal, check) {
        check();
        assert.equal(id, hostId);
        assert.equal(args.libraryId, libraryId);
        if (args.action === 'status') return { state: 'clean', commit: 'a'.repeat(40), remoteCommit: baseVersion };
        assert.equal(args.baseVersion, baseVersion);
        if (args.action === 'pull') return { state: 'pulled', commit: baseVersion };
        assert.equal(args.action, 'prepare');
        return { state: 'ready', commit: baseVersion };
      },
    };
    const status = await call('status', { libraryId }, hosts);
    assert.deepEqual(status.hosts.map(h => h.state), ['behind']);
    assert.equal((await call('pull', { libraryId, hostId, baseVersion }, hosts)).state, 'pulled');
    await assert.rejects(call('preview', draft, hosts), changed);
    const prepared = await call('preview', { ...draft, hostId }, hosts);
    revision = '1:3';
    await assert.rejects(call('confirm', { libraryId, previewId: prepared.previewId, decision: 'approve' }, hosts), changed);
    assert.equal(pushes, 0);
    await call('settings', { ...settings, mode: 'bot', expectedRevision: 2 });
    const { previewId } = await call('preview', draft);
    const request = { libraryId, previewId, decision: 'approve' };
    const receipt = await call('confirm', request);
    assert.equal(receipt.state, 'indexed');
    assert.equal(receipt.commit, await git(repo.bare, 'rev-parse', 'HEAD'));
    assert.equal((await call('query', { libraryId, ref })).items[0].content, 'base\n追加');
    assert.deepEqual(await call('confirm', request), receipt);
    assert.equal(pushes, 1);
    await git(repo.workspace, 'pull', '--ff-only', repo.bare, 'main');
    const advanced = await repo.advance('another PC');
    const latest = await call('status', { libraryId });
    assert.equal(latest.remoteCommit, advanced);
    assert.equal(latest.botCommit, receipt.commit, 'inspecting the remote must not fetch into the reader');
    const disagreement = await call('status', { libraryId }, hosts);
    assert.equal(disagreement.remoteCommit, undefined);
    assert.equal(disagreement.hosts[0].state, 'unknown');
    await f.restart();
    await f.apply([]);
    assert.equal(f.db.prepare('SELECT count(*) n FROM knowledge_replicas WHERE library_id=?').get(libraryId).n, 0);
    await f.apply();
    await call('connection', { libraryId, action: 'disconnect' });
    await assert.rejects(call('query', { libraryId, ref }));
    assert.equal((await call('catalog')).items.length, 0);
  });

test('owner-created intranet libraries require both live account and original session permission', async t => {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  const input = { provider: 'obsidian', label: '内网', remoteUrl: 'https://git.example.com/private.git', branch: 'main', intranet: true };
  const allowed = owner(f, IDS.dev, threadId, { intranet: true });
  const stale = owner(f, IDS.dev);
  await assert.rejects(stale('register', input), changed);
  const { item } = await allowed('register', input);
  grant(f, IDS.dev, item);
  await f.apply([{ ...f.derive(), intranet: true }]);
  assert.ok((await allowed('list')).items.some(i => i.libraryId === item.libraryId));
  assert.ok(!(await stale('list')).items.some(i => i.libraryId === item.libraryId));
  await assert.rejects(stale('settings', { libraryId: item.libraryId, expectedRevision: 1, autoSync: true, suggest: true, mode: 'bot' }), changed);
  assert.deepEqual(f.service.tools(f.route(IDS.dev), { unattended: false }), {});
  await f.apply();
  assert.equal(f.service.connection(IDS.accountId, IDS.botId, IDS.dev, item.libraryId), undefined);
});
