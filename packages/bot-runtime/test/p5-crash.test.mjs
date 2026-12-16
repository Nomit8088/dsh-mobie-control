import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { openNode, openPair, scope } from './p5-crash-fixture.mjs';

const childPath = fileURLToPath(new URL('./p5-crash-child.mjs', import.meta.url));
const changed = { code: 'dsh/target-changed' };
function crash(t, kind, point, history = 'completed') {
  const dir = mkdtempSync(join(tmpdir(), 'p5-crash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [childPath, dir, kind, point, history], { timeout: 15000, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.signal, 'SIGKILL', result.stderr);
  return dir;
}

function counts(external) {
  const calls = external.db.prepare('SELECT kind,session,request FROM calls ORDER BY rowid').all();
  const ids = external.ids();
  const inbox = ids.flatMap(id => external.events(id)).filter(e => e.type === 'agent/inbox/spliced').flatMap(e => e.data.inserted);
  const writes = external.db.prepare('SELECT kind FROM writes ORDER BY rowid').all().map(row => row.kind);
  return { writes, create: calls.filter(c => c.kind === 'bind').length, sessions: ids.length,
    prompt: calls.filter(c => c.kind === 'message').length, inbox: inbox.length };
}

for (const kind of ['bind', 'message']) {
  for (const point of ['node-intent', 'host-intent', 'called', 'received', 'before-receipt', 'host-receipt', 'node-update']) {
    test(`P5-B SIGKILL ${kind}/${point} then reopen both journals and reconcile exact command twice`, async t => {
      const dir = crash(t, kind, point);
      const pair = await openPair(dir);
      try {
        const { command, ref } = pair.original(kind);
        const { requestId } = ref;
        const { external, journal, host, db } = pair;
        const sending = kind === 'message';
        const received = ['received', 'before-receipt', 'host-receipt', 'node-update'].includes(point);
        const called = received || point === 'called';
        const writes = sending ? ['bind'] : [];
        if (point !== 'node-intent') {
          writes.push(kind);
          assert.equal(external.db.prepare('SELECT request FROM writes WHERE kind=?').get(kind).request, requestId);
        }
        const expected = { writes, create: Number(sending || called), sessions: Number(sending || received),
          prompt: Number(sending && called), inbox: Number(sending && received) };
        assert.deepEqual(counts(external), expected);
        const [sessionId] = external.ids();
        if (sending && called) {
          const call = external.db.prepare("SELECT session,request FROM calls WHERE kind='message'").get();
          assert.deepEqual({ ...call }, { session: sessionId, request: requestId });
          if (received) assert.equal(external.events(sessionId)[0].data.inserted[0].source.rpcId, requestId);
        }
        const unknown = { requestId, phase: 'unknown' };
        assert.deepEqual(journal.status(command), unknown);
        const saved = ['host-receipt', 'node-update'].includes(point) ? { requestId, phase: sending ? 'accepted' : 'bound', sessionId } : unknown;
        assert.deepEqual(host.journal.status(command), point === 'node-intent' ? undefined : saved);
        const terminal = !received ? unknown : sending ? { requestId, phase: 'completed', sessionId, turnId: '7', sourceSeq: 6 }
          : { requestId, phase: 'bound', sessionId };
        const guard = name => db.prepare('SELECT id FROM task_records WHERE kind=?').all(name).length;
        assert.equal(guard('firstCall'), 1);
        for (let i = 0; i < 2; i++) {
          const result = await pair.status(ref, (actual, id) => {
            assert.deepEqual(actual, command);
            assert.equal(id, requestId);
            return pair.lookup(actual, id);
          });
          assert.deepEqual(result, terminal);
          assert.deepEqual(journal.status(command), terminal);
          assert.deepEqual(host.journal.status(command), point === 'node-intent' ? undefined : terminal);
        }
        assert.equal(guard('firstCall'), 0);
        assert.equal(guard('statusCheck'), Number(!received));
        const task = db.prepare("SELECT data FROM task_records WHERE kind='task' AND id=?").get(ref.taskId);
        assert.equal(JSON.parse(task.data).target.sessionId, sending ? sessionId : undefined);
        assert.equal(db.prepare('SELECT count(*) AS n FROM task_bindings').get().n, Number(sending));
        assert.equal(db.prepare('SELECT count(*) AS n FROM task_commands').get().n, sending ? 2 : 1);
        assert.deepEqual(counts(external), expected);
        if (sending && point === 'host-receipt') t.diagnostic(JSON.stringify({ ...ref, revision: command.revision,
          payloadDigest: command.payloadDigest, before: { node: unknown, host: saved }, after: { node: journal.status(command), host: host.journal.status(command) }, ...counts(external) }));
      } finally { pair.close(); }
    });
  }
}

const onceEach = { writes: ['bind', 'message'], create: 1, sessions: 1, prompt: 1, inbox: 1 };
for (const [history, phase, sourceSeq] of [['queued', 'cancelled', 1], ['running', 'failed', 6]]) {
  test(`P5-B cold recovery closes ${history} exactly once and preserves original ${phase}`, async t => {
    const dir = crash(t, 'message', 'received', history);
    for (let i = 0; i < 2; i++) {
      const pair = await openPair(dir);
      try {
        const { ref, command } = pair.original('message');
        const [sessionId] = pair.external.ids();
        const receipt = { requestId: ref.requestId, sessionId, phase, sourceSeq, ...(history === 'running' && { turnId: '7' }) };
        assert.deepEqual(await pair.status(ref), receipt);
        assert.deepEqual(pair.host.journal.status(command), receipt);
        assert.equal(pair.external.events(sessionId).length, sourceSeq + 1);
        assert.deepEqual(counts(pair.external), onceEach);
      } finally { pair.close(); }
    }
  });
}

test('P5-B live status owner excludes another process, SIGKILL leaves only original recovery', async t => {
  const dir = crash(t, 'message', 'host-receipt');
  const child = fork(childPath, [dir, 'message', 'status']);
  const exited = once(child, 'exit');
  try {
    const [ref] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(15000) }),
      exited.then(() => { throw new Error('status process exited before lookup'); })]);
    const external = new DatabaseSync(join(dir, 'external.sqlite'), { readOnly: true });
    const node = openNode(dir, () => external.prepare('SELECT id FROM sessions').all().map(row => row.id));
    try {
      let lookups = 0;
      await assert.rejects(node.tasks.status(scope, ref, node.sources, () => { lookups++; }), changed);
      assert.equal(lookups, 0);
    } finally { node.db.close(); external.close(); }
  } finally {
    child.kill('SIGKILL');
    assert.equal((await exited)[1], 'SIGKILL');
  }
  const pair = await openPair(dir);
  try {
    const { command, ref } = pair.original('message');
    assert.equal(pair.journal.status(command).phase, 'unknown');
    assert.equal(pair.host.journal.status(command).phase, 'completed');
    assert.equal((await pair.status(ref)).phase, 'completed');
    assert.deepEqual(counts(pair.external), onceEach);
  } finally { pair.close(); }
});

test('P5-B SQLite conflict after host lookup keeps durable status guard until exact retry', async t => {
  const dir = crash(t, 'message', 'received');
  const pair = await openPair(dir);
  const blocker = new DatabaseSync(join(dir, 'node.sqlite'));
  try {
    const { command, ref } = pair.original('message');
    pair.db.exec('PRAGMA busy_timeout=0');
    await assert.rejects(pair.status(ref, async (...args) => {
      const terminal = await pair.lookup(...args);
      blocker.exec('BEGIN IMMEDIATE');
      return terminal;
    }), /database is locked/);
    blocker.exec('ROLLBACK');
    assert.equal(pair.journal.status(command).phase, 'unknown');
    assert.equal(pair.host.journal.status(command).phase, 'completed');
    assert.equal(pair.db.prepare("SELECT id FROM task_records WHERE kind='statusCheck'").get().id, ref.taskId);
    assert.equal((await pair.status(ref)).phase, 'completed');
    assert.deepEqual(counts(pair.external), onceEach);
  } finally { blocker.close(); pair.close(); }
});

test('P5-B exact scope, request, revision, payload and capability remain mandatory after SIGKILL', async t => {
  const dir = crash(t, 'message', 'received');
  const pair = await openPair(dir);
  try {
    const { command, ref } = pair.original('message');
    let lookups = 0;
    const unexpected = () => { lookups++; };
    for (const field of ['accountId', 'spaceId', 'deviceId']) {
      await assert.rejects(pair.tasks.status({ ...scope, [field]: 'other' }, ref, pair.sources, unexpected), { code: 'permission/denied' });
    }
    for (const field of ['requestId', 'commandId']) await assert.rejects(pair.status({ ...ref, [field]: 'other' }, unexpected), changed);
    for (const patch of [{ revision: command.revision + 1 }, { payloadDigest: '0'.repeat(64) }, { hostId: 'other' }]) {
      await assert.rejects(pair.host.run({ ...command, ...patch }, undefined, true, () => {}, scope), { code: 'permission/denied' });
    }
    const revoked = () => { throw Object.assign(new Error('revoked'), { code: 'permission/denied' }); };
    await assert.rejects(pair.tasks.status(scope, ref, { ...pair.sources, assertAccess: revoked }, unexpected), { code: 'permission/denied' });
    await assert.rejects(pair.host.run(command, undefined, true, revoked, scope), { code: 'permission/denied' });
    assert.equal(lookups, 0);
    assert.equal(pair.journal.status(command).phase, 'unknown');
    assert.equal(pair.host.journal.status(command).phase, 'unknown');
    assert.deepEqual(counts(pair.external), onceEach);
  } finally { pair.close(); }
});

test('P5-B repeated and stale evidence cannot roll back a turn or replace the original request', async t => {
  const dir = crash(t, 'message', 'received');
  const pair = await openPair(dir);
  try {
    const { ref, command } = pair.original('message');
    const [sessionId] = pair.external.ids();
    const running = { requestId: ref.requestId, phase: 'running', sessionId, turnId: '7', sourceSeq: 4 };
    const reply = patch => pair.status(ref, async () => ({ ...running, ...patch }));
    assert.deepEqual(await reply({}), running);
    assert.deepEqual(await reply({}), running);
    assert.equal((await reply({ phase: 'completed', sourceSeq: 3 })).phase, 'unknown');
    await assert.rejects(reply({ requestId: 'other' }), changed);
    await assert.rejects(reply({ sessionId: 'other' }), changed);
    await assert.rejects(reply({ turnId: '8', sourceSeq: 6, phase: 'completed' }), /invalid receipt/);
    assert.deepEqual(pair.journal.status(command), running);
    const terminal = await pair.status(ref);
    assert.deepEqual(terminal, { ...running, phase: 'completed', sourceSeq: 6 });
    assert.deepEqual(await pair.send(ref.taskId), terminal);
    assert.deepEqual(counts(pair.external), onceEach);
  } finally { pair.close(); }
});

test('P5-B same title and identical text under another request remain unverified', async t => {
  const dir = crash(t, 'message', 'received');
  const external = new DatabaseSync(join(dir, 'external.sqlite'));
  try {
    external.exec(`UPDATE events SET data=json_set(data,'$.data.inserted[0].source.rpcId','other') WHERE rowid=1;
      UPDATE events SET data=json_set(data,'$.data.source.rpcId','other') WHERE rowid=5`);
  } finally { external.close(); }
  const pair = await openPair(dir);
  try {
    const { ref, command } = pair.original('message');
    assert.equal((await pair.status(ref)).phase, 'unknown');
    assert.equal((await pair.send(ref.taskId)).phase, 'unknown');
    assert.equal(pair.host.journal.status(command).phase, 'unknown');
    assert.deepEqual(counts(pair.external), onceEach);
  } finally { pair.close(); }
});

test('P5-B second connection checks terminal before late first acceptance, neither can submit twice', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'p5-crash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pair = await openPair(dir);
  const peer = openNode(dir, pair.external.ids);
  try {
    const taskId = await pair.prepare();
    const calls = [];
    const first = pair.tasks.send(scope, taskId, pair.sources, async (command, payload, statusOnly) => {
      calls.push([command.kind, statusOnly]);
      const receipt = await pair.call(command, payload, statusOnly);
      if (command.kind === 'message') {
        const { ref } = peer.original('message');
        const verified = await peer.tasks.status(scope, ref, peer.sources, pair.lookup);
        assert.equal(verified.phase, 'completed');
        assert.equal(receipt.phase, 'accepted');
        assert.equal(peer.db.prepare("SELECT id FROM task_records WHERE kind='firstCall'").get().id, taskId);
      }
      return receipt;
    });
    // The late acceptance lacks the already-proven turn ID. It cannot replace that proof.
    await assert.rejects(first, /invalid receipt/);
    assert.deepEqual(calls, [['bind', false], ['message', false]]);
    const { ref, command } = pair.original('message');
    const result = pair.journal.status(command);
    assert.deepEqual(result, { requestId: ref.requestId, phase: 'completed', sessionId: pair.external.ids()[0], turnId: '7', sourceSeq: 6 });
    assert.deepEqual(await pair.status(ref), result);
    assert.equal(pair.db.prepare("SELECT id FROM task_records WHERE kind='firstCall'").get(), undefined);
    assert.deepEqual(await pair.send(taskId), result);
    assert.deepEqual(counts(pair.external), onceEach);
  } finally { peer.db.close(); pair.close(); }
});

test('P5-B Worker cannot initiate send or take over stale intent through status', async t => {
  const dir = crash(t, 'message', 'received');
  const worker = new Worker(childPath, { workerData: dir });
  assert.deepEqual(await once(worker, 'exit'), [0]);
  const pair = await openPair(dir);
  try {
    const { ref } = pair.original('message');
    assert.equal(pair.db.prepare("SELECT id FROM task_records WHERE kind='firstCall'").get().id, ref.taskId);
    assert.equal((await pair.status(ref)).phase, 'completed');
    assert.deepEqual(counts(pair.external), onceEach);
  } finally { pair.close(); }
});

for (const [fault, statement] of [
  ['duplicate event sequence', 'INSERT INTO events SELECT * FROM events WHERE rowid=7'],
  ['different text under original request', "UPDATE events SET data=json_set(data,'$.data.content[0].text','other') WHERE rowid=5"],
]) {
  test(`P5-B ${fault} quarantines contradictory host history without resubmitting`, async t => {
    const dir = crash(t, 'message', 'received');
    const external = new DatabaseSync(join(dir, 'external.sqlite'));
    try { external.exec(statement); } finally { external.close(); }
    const pair = await openPair(dir);
    try {
      const { command, ref } = pair.original('message');
      assert.deepEqual(pair.recovery, [{ commandId: ref.commandId, sessionId: pair.external.ids()[0], closed: false, reason: 'mismatch' }]);
      await assert.rejects(pair.status(ref), { code: 'dsh/result-unknown' });
      await assert.rejects(pair.send(ref.taskId), { code: 'dsh/result-unknown' });
      assert.equal(pair.host.journal.status(command).phase, 'unknown');
      assert.equal(pair.journal.status(command).phase, 'unknown');
      assert.deepEqual(counts(pair.external), onceEach);
    } finally { pair.close(); }
  });
}
