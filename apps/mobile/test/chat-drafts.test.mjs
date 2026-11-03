import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatDraftStore, MAX_CHAT_DRAFTS, MAX_CHAT_DRAFT_TEXT } from '../src/store/chat-drafts.ts';
import { createComposerPersistence } from '../src/store/composer-persistence.ts';
import { createAppStore } from '../src/store/store.ts';
import { createFakeDeps, makeFakeHost } from '../src/store/fake-client.ts';
const scope = { hostId: 'host', bindingId: 'binding', workspaceId: 'workspace', kind: 'new' };
function memory() { const values = new Map(); return { values, async get(key) { return values.get(key) ?? null; }, async set(key, value) { values.set(key, value); }, async remove(key) { values.delete(key); } }; }
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

test('encrypted-KV draft repository restores text only and isolates every routing coordinate', async () => {
  const kv = memory(); const repo = createChatDraftStore(kv);
  await repo.saveContent({ ...scope, uri: 'file:///private', attachmentId: 'upload' }, 'private draft', true);
  assert.deepEqual(await createChatDraftStore(kv).load(scope), { text: 'private draft', hasAttachments: true, createBlocked: false });
  for (const other of [{ ...scope, hostId: 'other' }, { ...scope, bindingId: 'other' }, { ...scope, workspaceId: 'other' }, { ...scope, kind: 'session', sessionId: 's' }, { ...scope, allowUngrouped: true }]) assert.equal((await repo.load(other)).text, '');
  assert.doesNotMatch(kv.values.get('drafts'), /file:|attachmentId|upload/);
});

test('draft bounds evict the oldest ordinary entry, preserve creation guards and reject oversized text without damaging previous data', async () => {
  const kv = memory(); let now = 0; const repo = createChatDraftStore(kv, () => ++now);
  await repo.saveContent(scope, 'guard'); await repo.setCreateBlocked(scope, true);
  for (let i = 0; i < MAX_CHAT_DRAFTS; i++) await repo.saveContent({ ...scope, workspaceId: `w${i}` }, `text${i}`);
  assert.equal((await repo.load(scope)).createBlocked, true);
  assert.equal((await repo.load({ ...scope, workspaceId: 'w0' })).text, '');
  await assert.rejects(repo.saveContent(scope, 'x'.repeat(MAX_CHAT_DRAFT_TEXT + 1)), /32768/);
  assert.equal((await repo.load(scope)).text, 'guard');
  assert.equal(JSON.parse(kv.values.get('drafts')).entries.length, MAX_CHAT_DRAFTS);
});

test('a full store of protected creations fails the new save instead of silently dropping it or a guard', async () => {
  const kv = memory(); const repo = createChatDraftStore(kv);
  for (let i = 0; i < MAX_CHAT_DRAFTS; i++) await repo.setCreateBlocked({ ...scope, workspaceId: `w${i}` }, true);
  await assert.rejects(repo.saveContent(scope, 'must survive'), /存储已满/);
  assert.equal(JSON.parse(kv.values.get('drafts')).entries.filter(e => e.createBlocked).length, MAX_CHAT_DRAFTS);
});

test('serialized clear preserves newer edits and forgetting rejects all late composer saves for that binding', async () => {
  const kv = memory(); const repo = createChatDraftStore(kv);
  await repo.saveContent(scope, 'sent'); await repo.saveContent(scope, 'new edit'); await repo.clear(scope, 'sent');
  assert.equal((await repo.load(scope)).text, 'new edit');
  const queued = repo.saveContent(scope, 'queued'); const removal = repo.removeBinding(scope.hostId, scope.bindingId);
  await assert.rejects(queued, /配对已移除/); await removal;
  await assert.rejects(repo.saveContent(scope, 'late'), /配对已移除/);
  assert.equal((await createChatDraftStore(kv).load(scope)).text, '');
});

test('damaged or future snapshots fail closed and cannot erase an unknown creation guard', async () => {
  for (const raw of ['broken-json', JSON.stringify({ version: 2, entries: [] }), JSON.stringify({ version: 1, entries: [{ scope, text: '', hasAttachments: false, createBlocked: true }] })]) {
    const kv = memory(); kv.values.set('drafts', raw); const repo = createChatDraftStore(kv);
    await assert.rejects(repo.load(scope)); await assert.rejects(repo.saveContent(scope, 'overwrite'));
    assert.equal(kv.values.get('drafts'), raw);
  }
});

test('composer hydration never overwrites typing and disposal flushes edited content', async () => {
  const gate = deferred(); const saves = []; const restores = [];
  const controller = createComposerPersistence({ scope, store: { load: () => gate.promise, saveContent: async (...args) => saves.push(args) }, restore: v => restores.push(v), error() {}, delayMs: 10000 });
  controller.update('typed before hydration', true);
  gate.resolve({ text: 'old persisted', hasAttachments: false, createBlocked: false }); await controller.ready;
  assert.equal(restores.length, 0); controller.dispose(); await tick();
  assert.equal(saves[0][1], 'typed before hydration'); assert.equal(saves[0][2], true);
});

test('successful send consumes only that composer text and late cleanup cannot resurrect it', async () => {
  const kv = memory(); const repo = createChatDraftStore(kv);
  const controller = createComposerPersistence({ scope, store: repo, seed: { text: '', hasAttachments: false, createBlocked: false }, restore() {}, error() {}, delayMs: 10000 });
  controller.update(' first message ', false); await controller.beforeSend(); await repo.setCreateBlocked(scope, true);
  await controller.sent('first message'); controller.dispose(); await tick();
  assert.equal((await repo.load(scope)).text, ''); assert.equal((await repo.load(scope)).createBlocked, false);
});

test('beforeSend awaits an AppState flush already in progress and observes its storage failure', async () => {
  const gate = deferred(); let settled = false; let errors = 0;
  const controller = createComposerPersistence({ scope, store: { saveContent: () => gate.promise },
    seed: { text: '', hasAttachments: false, createBlocked: false }, restore() {}, error() { errors++; }, delayMs: 10000 });
  controller.update('durable before send', false);
  const background = controller.flush();
  const sending = controller.beforeSend().finally(() => { settled = true; });
  const failedBackground = assert.rejects(background, /disk failed/);
  const failedSend = assert.rejects(sending, /disk failed/);
  await tick(); assert.equal(settled, false);
  gate.reject(new Error('disk failed')); await Promise.all([failedBackground, failedSend]);
  assert.equal(errors, 1);
  controller.dispose(); await tick();
});

test('newer composer edit survives completion of an earlier send', async () => {
  const kv = memory(); const repo = createChatDraftStore(kv);
  const controller = createComposerPersistence({ scope, store: repo, seed: { text: '', hasAttachments: false, createBlocked: false }, restore() {}, error() {}, delayMs: 10000 });
  controller.update('sent', false); await controller.beforeSend(); controller.update('newer', false); await controller.sent('sent'); controller.dispose(); await tick();
  assert.equal((await repo.load(scope)).text, 'newer');
});

async function appFixture(kv, options = {}) {
  const deps = createFakeDeps({ hosts: [makeFakeHost()], ...options }); deps.chatDrafts = createChatDraftStore(kv);
  const store = createAppStore(deps); await store.getState().init(); await tick();
  return { deps, store, state: () => store.getState() };
}

test('unknown host creation remains blocked after store restart, restores text and never automatically resends', async () => {
  const kv = memory(); const first = await appFixture(kv, { failCreate: new Error('timeout after dispatch') });
  await first.state().createSession(); assert.equal(await first.state().sendChatMessage('keep my work', 'queue'), false); first.state().dispose();
  const second = await appFixture(kv);
  try {
    await second.state().createSession(); assert.equal(second.state().localDraft.text, 'keep my work'); assert.equal(second.state().localDraft.status, 'uncertain');
    assert.equal(await second.state().sendChatMessage('keep my work', 'queue'), false);
    assert.equal(second.deps.client.calls.filter(c => c.method === 'createSession' || c.method === 'sendMessage').length, 0);
    assert.equal(await second.state().abandonUncertainDraft(), true); assert.equal(second.state().localDraft.text, 'keep my work');
    assert.equal(await second.state().sendChatMessage('keep my work', 'queue'), true);
  } finally { second.state().dispose(); }
});

test('a stale known creation failure cannot clear the successor creation guard across restart', async () => {
  const kv = memory(); const f = await appFixture(kv); const a = deferred(), b = deferred(); let calls = 0;
  f.deps.client.createSession = () => (++calls === 1 ? a.promise : b.promise);
  try {
    await f.state().createSession();
    const sendingA = f.state().sendChatMessage('A', 'queue');
    for (let i = 0; i < 10 && calls < 1; i++) await tick();
    assert.equal(calls, 1);
    await f.state().closeSession(); await f.state().createSession();
    assert.equal(f.state().localDraft.status, 'uncertain');
    assert.equal(await f.state().abandonUncertainDraft(), true);
    const sendingB = f.state().sendChatMessage('B', 'queue');
    for (let i = 0; i < 10 && calls < 2; i++) await tick();
    assert.equal(calls, 2);
    a.reject(Object.assign(new Error('old known failure'), { code: 'workspace/unavailable' }));
    assert.equal(await sendingA, false);
    b.reject(new Error('unknown after dispatch'));
    assert.equal(await sendingB, false);
    f.state().dispose();
    const restarted = await appFixture(kv);
    try {
      await restarted.state().createSession();
      assert.equal(restarted.state().localDraft.text, 'B');
      assert.equal(restarted.state().localDraft.status, 'uncertain');
      assert.equal(await restarted.state().sendChatMessage('B', 'queue'), false);
      assert.equal(restarted.deps.client.calls.filter(c => c.method === 'createSession').length, 0);
    } finally { restarted.state().dispose(); }
  } finally { f.state().dispose(); }
});

test('failed persistent creation guard prevents network side effects', async () => {
  const fixture = await appFixture(memory());
  try {
    await fixture.state().createSession(); fixture.deps.chatDrafts.setCreateBlocked = async () => { throw new Error('disk unavailable'); };
    assert.equal(await fixture.state().sendChatMessage('do not send', 'queue'), false);
    assert.equal(fixture.deps.client.calls.filter(c => c.method === 'createSession' || c.method === 'sendMessage').length, 0);
  } finally { fixture.state().dispose(); }
});
