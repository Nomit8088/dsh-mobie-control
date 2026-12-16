// S3: an original-command lookup that flips the host's running flag is validated against the fresh snapshot,
// which still re-reads the original messages and authorization. A root advertised running (including a held
// root pinned for its original lookup) never opens a new write. Synthetic host, temp SQLite only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { BotError } from '@dsh-mobile/protocol';
import { openPair, scope } from './p5-crash-fixture.mjs';

const changed = { code: 'dsh/target-changed' };

/** Production-like sources: snapshot checks compare with the latest directory reply and re-read every message. */
async function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 's3-status-'));
  const pair = await openPair(dir, () => {}, 'completed');
  t.after(() => { pair.close(); rmSync(dir, { recursive: true, force: true }); });
  const live = { running: false, actions: ['inspect'], revoked: false, text: null, environmentRevision: 3, discovers: 0 };
  const base = await pair.sources.discover();
  const readMessage = pair.sources.readMessage;
  const discovered = new Map();
  const key = c => JSON.stringify([c.hostId, c.projectId, c.versionFamily, c.workspaceId, c.sessionId ?? null]);
  const project = item => ({ ...item, environmentRevision: live.environmentRevision, enforceableActions: [...live.actions],
    ...(item.sessionId && live.running !== undefined ? { running: live.running } : {}) });
  Object.assign(pair.sources, {
    assertAccess() { if (live.revoked) throw new BotError('permission/denied'); },
    async readMessage(id) {
      if (live.extra && id === live.extra.messageId) return live.extra;
      const message = await readMessage(id);
      return message && live.text !== null ? { ...message, text: live.text } : message;
    },
    async discover() {
      live.discovers++;
      pair.sources.assertAccess();
      const items = [base[0], ...pair.external.ids().map(sessionId => ({ ...base[0], sessionId }))].map(project);
      discovered.clear();
      for (const item of items) discovered.set(key(item), item);
      return items;
    },
    matchesSnapshot(messages, target) {
      pair.sources.assertAccess();
      if (!messages.length || !isDeepStrictEqual(discovered.get(key(target)), target)) return false;
      return messages.every(m => (live.text === null || m.messageId !== 'human') ? true : m.text === live.text);
    },
  });
  const taskId = await pair.prepare();
  const writes = () => pair.external.db.prepare('SELECT count(*) AS n FROM calls').get().n;
  return { pair, live, taskId, writes };
}

/** One message command whose reply was lost: the Bot journal stays unknown, the host completed it. */
async function lostReply(t) {
  const h = await harness(t);
  const { pair, taskId } = h;
  let lost = true;
  const call = async (command, payload, statusOnly) => {
    const receipt = await pair.call(command, payload, statusOnly);
    if (command.kind === 'message' && lost) { lost = false; throw new Error('reply lost'); }
    return receipt;
  };
  await assert.rejects(pair.tasks.send(scope, taskId, pair.sources, call), { code: 'dsh/result-unknown' });
  const { command, ref } = pair.original('message');
  assert.equal(pair.journal.status(command).phase, 'unknown');
  return { ...h, command, ref, calls: h.writes() };
}

test('S3 recordStatus validates the fresh snapshot after the lookup flips running', async t => {
  const h = await lostReply(t);
  h.live.running = true; // held root pinned for its original lookup
  let lookups = 0;
  const result = await h.pair.tasks.status(scope, h.ref, h.pair.sources, async (command, requestId) => {
    lookups++;
    const reply = await h.pair.lookup(command, requestId);
    h.live.running = false; // the lookup released the claim
    return reply;
  });
  assert.equal(lookups, 1);
  assert.equal(result.phase, 'completed');
  assert.equal(h.pair.journal.status(h.command).phase, 'completed');
  assert.equal(h.writes(), h.calls, 'status never writes to the host');
});

for (const fault of ['revoked', 'message', 'actions', 'unknown', 'revision', 'late-request']) {
  test(`S3 a flip with ${fault} during the lookup records nothing`, async t => {
    const h = await lostReply(t);
    h.live.running = true;
    const run = h.pair.tasks.status(scope, h.ref, h.pair.sources, async (command, requestId) => {
      const reply = await h.pair.lookup(command, requestId);
      h.live.running = false;
      if (fault === 'revoked') h.live.revoked = true;
      if (fault === 'message') h.live.text = '改成直接修改代码。';
      if (fault === 'actions') h.live.actions = [];
      if (fault === 'unknown') { h.live.running = undefined; h.live.actions = []; }
      if (fault === 'revision') h.live.environmentRevision++;
      return fault === 'late-request' ? { ...reply, requestId: 'task_late' } : reply;
    });
    // Removed actions or a missing running flag change the pinned fingerprint before usability is even checked.
    const code = fault === 'revoked' ? 'permission/denied' : 'dsh/target-changed';
    await assert.rejects(run, { code });
    assert.equal(h.pair.journal.status(h.command).phase, 'unknown', 'no receipt recorded');
    assert.equal(h.writes(), h.calls);
  });
}

test('S3 the original three IDs must match before any lookup', async t => {
  const h = await lostReply(t);
  const unexpected = () => assert.fail('no lookup');
  for (const ref of [{ ...h.ref, requestId: 'task_other' }, { ...h.ref, commandId: 'c'.repeat(64) }]) {
    await assert.rejects(h.pair.tasks.status(scope, ref, h.pair.sources, unexpected), changed);
  }
  await assert.rejects(h.pair.tasks.status(scope, { ...h.ref, taskId: 'task_missing' }, h.pair.sources, unexpected));
  await assert.rejects(h.pair.tasks.status({ ...scope, threadId: 'topic_2' }, h.ref, h.pair.sources, unexpected));
  assert.equal(h.pair.journal.status(h.command).phase, 'unknown');
  // After the verified terminal receipt a late lookup is never consulted again.
  assert.equal((await h.pair.status(h.ref)).phase, 'completed');
  assert.equal((await h.pair.tasks.status(scope, h.ref, h.pair.sources, unexpected)).phase, 'completed');
  assert.equal(h.writes(), h.calls);
});

test('S3 a root advertised running opens no new follow-up intent or host write', async t => {
  const h = await harness(t);
  const { pair, taskId, live } = h;
  assert.equal((await pair.send(taskId)).phase, 'accepted');
  assert.equal((await pair.status(pair.original('message').ref)).phase, 'completed');
  const hostWrites = () => pair.external.db.prepare('SELECT count(*) AS n FROM writes').get().n;
  const before = hostWrites();
  // A second human message in the same thread becomes the follow-up of the confirmed task.
  live.extra = { messageId: 'next', threadId: scope.threadId, spaceId: scope.spaceId, sourceRevision: 1, source: 'human', text: '再看测试。' };
  const { revision } = JSON.parse(pair.db.prepare("SELECT data FROM task_records WHERE kind='task' AND id=?").get(taskId).data);
  const appended = await pair.tasks.tasks.handle(scope, 'bot/task/message', { taskId, messageIds: ['next'], operationId: 'append', expectedRevision: revision }, pair.sources);
  assert.equal(appended.state, 'authorized');
  const commands = () => pair.db.prepare("SELECT count(*) AS n FROM task_records WHERE kind='command'").get().n;
  const intents = commands();
  live.running = true; // a running root, or a held root pinned for its original lookup
  await assert.rejects(pair.tasks.send(scope, taskId, pair.sources, pair.call), changed);
  assert.equal(hostWrites(), before, 'no host write while the root is advertised running');
  assert.equal(commands(), intents, 'no new intent is journaled');
});
