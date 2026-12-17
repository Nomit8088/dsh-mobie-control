import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { observeTaskFiles } from '../lib/task-host-evidence.js';
import { scopeKey } from '../lib/task-input-receipts.js';
import { inputFixture } from './fixtures/task-input.mjs';
import { NO_STOP, runningBotTurn, stops } from './fixtures/task-stop.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
function batch(t) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'h7-'));
  const dir = join(tmp.path, 'input');
  const stores = [];
  t.after(() => {
    for (const store of stores) store.dispose();
    tmp.remove();
  });
  const f = inputFixture(dir);
  const { store, authority, binding, ref, chunk } = f;
  stores.push(store);
  const second = { ...ref, referenceId: 'second', digest: digest('other'), bytes: 5 };
  const resolve = authority.reference;
  authority.reference = id => id === 'second' ? { ...resolve(id), ...second } : resolve(id);
  const input = f.stage();
  const { attachmentRef } = store.chunk(authority, { ...chunk, referenceId: 'second', digest: second.digest,
    bytes: 5, data: Buffer.from('other').toString('base64') });
  input.attachments.push({ ...second, attachmentRef });
  store.prepareCommand(authority, input);
  const original = { ...input, textDigest: digest('prompt'), scope: scopeKey(binding), turnId: '7' };
  const message = { id: 'm', role: 'user', source: { kind: 'user', rpcId: input.requestId },
    content: [{ type: 'text', text: 'prompt' }, ...input.attachments.map(a => ({ type: 'file',
      attachment: { bytes: a.bytes, name: a.name, attachmentId: `sha256:${a.digest}` } }))] };
  const events = [
    ['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [structuredClone(message)] }],
    ['turn/start', { turn: 7 }],
    ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }],
    ['user/message', message], ['turn/end', { turn: 7, reason: { kind: 'completed' } }], ['turn/start', { turn: 8 }],
  ].map(([type, data], seq) => ({ type, data, seq, time: 10 }));
  const session = { id: binding.sessionId, inheritedEventCount: 0, get seq() { return events.length; }, snapshotEvents: () => events };
  const observe = patch => observeTaskFiles(store, authority, session, { ...original, ...patch });
  return { ...f, stores, dir, session, original, message, events, observe, link: () => store.associateCommand(authority, input) };
}

test('H7 pending, ordered files, later owner turn, cold lookup and revoked authority', t => {
  const f = batch(t);
  assert.equal(f.observe(), 'unknown');
  f.link();
  assert.equal(f.observe(), 'turn-match');
  assert.equal(f.observe({ turnId: '8' }), 'associated');
  assert.equal(f.observe({ turnId: undefined }), 'inbox-match');
  assert.equal(f.observe({ attachments: f.original.attachments.toReversed() }), 'unknown');
  for (const key of ['commandId', 'requestId', 'scope']) assert.equal(f.observe({ [key]: 'other' }), 'unknown');
  for (const patch of [{ taskId: 'other' }, { bindingRevision: 2 }]) assert.throws(() => f.observe(patch));
  f.session.id = 'foreign';
  assert.equal(f.observe(), 'unknown');
  f.session.id = f.binding.sessionId;
  f.binding.grantEpoch++;
  assert.equal(f.observe(), 'unknown');
  f.binding.grantEpoch--;
  f.store.dispose();
  const cold = inputFixture(f.dir);
  f.stores.push(cold.store);
  const read = () => observeTaskFiles(cold.store, cold.authority, f.session, f.original);
  assert.equal(read(), 'turn-match');
  cold.store.revokeAll();
  assert.equal(read(), 'unknown');
});

for (const [label, mutate] of Object.entries({
  reordered: f => f.message.content.push(f.message.content.splice(1, 1)[0]),
  missing: f => f.message.content.pop(),
  substituted: f => { f.message.content[1] = { type: 'text', text: '' }; },
  length: f => f.message.content[1].attachment.bytes++,
  conflict: f => { f.message.id = 'other'; },
  retry: f => { f.message.source.kind = 'retry'; },
  inherited: f => { f.session.inheritedEventCount = 1; },
  cancelled: f => { f.events[2].data.outcome = 'canceled'; },
  stale: f => { f.events[0].data.inserted[0].content.pop(); },
  duplicate: f => f.events[0].data.inserted.push(f.message),
  corrupt: f => f.events[1].seq++,
  ambiguous: f => { f.events[5].data.turn = 7; },
})) test(`H7 no turn credit for ${label}`, t => {
  const f = batch(t);
  f.link();
  mutate(f);
  assert.equal(f.observe(), 'associated');
});

test('H8 revoke during snapshot invalidates even a complete host match', t => {
  const f = batch(t);
  f.link();
  f.session.snapshotEvents = () => {
    f.store.revokeAll();
    return f.events;
  };
  assert.equal(f.observe(), 'unknown');
});

for (const [reason, mutate] of Object.entries({
  'wrong digest': f => { f.message.content[1].attachment.attachmentId = `sha256:${digest('other')}`; },
  'missing original claim': f => { f.events[2].type = 'other'; },
  'missing original recording': f => { f.events[3].type = 'other'; },
  'wrong destination': f => { f.binding.workspaceId = 'other'; },
  'invalid discard outcome': f => { f.events[2].data.outcome = 'edited'; },
})) test(`H8 attachment evidence rejects ${reason}`, t => {
  const f = batch(t);
  f.link();
  mutate(f);
  assert.equal(f.observe(), reason === 'wrong destination' ? 'unknown' : 'associated');
});

test('H7 duplicate accepted before receipt resolution cannot certify the new batch', t => {
  const f = batch(t);
  f.link();
  f.events.splice(1);
  f.events[0].data.inserted[0].content.splice(1);
  let resolutions = 0;
  const prompt = request => {
    if (f.events[0].data.inserted.some(m => m.source.rpcId === request.requestId)) return { accepted: true };
    resolutions++;
    throw Error('FILE_NOT_STAGED');
  };
  assert.deepEqual(prompt(f.original), { accepted: true });
  assert.equal(resolutions, 0);
  assert.equal(f.observe(), 'associated');
  assert.equal(f.observe(), 'associated');
});

for (const managed of [false, true]) test(`H7 second process reads frozen original only, managed=${managed}`, async t => {
  const { env, m, dsh, state, tree, ctl } = await runningBotTurn(t, { managed });
  const id = env.requestId(m);
  assert.equal((await env.status(m)).phase, 'running');
  state.grantEpoch++;
  await env.host.reconcileGrants();
  await assert.rejects(env.status(m), { code: 'permission/denied' });
  const rows = env.host.stopDiagnostics();
  assert.equal(rows[0].requestId, id);
  assert.ok(rows[0].possiblyRunning && rows[0].descendantsUnknown && !rows[0].released);
  const module = new URL('../lib/task-stop-diagnostics.js', import.meta.url);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    import { stopDiagnostics } from ${JSON.stringify(module.href)};
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    console.log(JSON.stringify(stopDiagnostics(db)));
    db.close();`, join(tree.root, 'task-host-a.sqlite')], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), rows);
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(dsh.counts.prompt, 1);
  assert.equal(dsh.counts.inboxRemove, 0);
  assert.equal(ctl.releases(), 0);
  console.log('H7', { managed, ...dsh.counts, releaseProbes: ctl.releases(), released: rows[0].released });
});

for (const [reason, observation] of Object.entries({
  'agent missing or stale PID': { ownerRun: 'unknown' },
  'descendants unknown': { ownerRun: 'unknown', directDsh: 'idle' },
  'workspace not reconciled': { worktree: 'unknown' },
  'residual unknown': { residual: 'unknown' },
  'conflicting writer': { externalWriters: 'busy' },
  'probe read failure': null,
})) test(`H7 natural end keeps managed claim for ${reason}`, async t => {
  const { env, m, dsh, agent, state } = await runningBotTurn(t);
  const probe = env.ledger.probe;
  env.ledger.probe = (...args) => {
    if (!observation) throw new Error('synthetic read failure');
    return { ...probe(...args), ...observation };
  };
  agent.finishTurn();
  state.grantEpoch++;
  await env.host.reconcileGrants();
  assert.equal(env.record(m).state, 'held');
  const [row] = env.host.stopDiagnostics();
  assert.equal(row.possiblyRunning, false);
  assert.equal(row.released, false);
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(dsh.counts.prompt, 1);
  assert.equal(dsh.counts.inboxRemove, 0);
});

test('H9 attachment diagnostic rejects a session tail rollback during capture', t => {
  const f = batch(t);
  f.link();
  f.session.snapshotEvents = () => {
    f.events.pop();
    return f.events;
  };
  assert.equal(f.observe(), 'associated');
});
