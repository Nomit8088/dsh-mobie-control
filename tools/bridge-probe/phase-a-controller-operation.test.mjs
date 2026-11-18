// Real installed Controller + AgentLoop. No prompt/model/tool/approval execution.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createControllerOperationFixture } from './phase-a-controller-operation.mjs';
import { loadControllerRuntime } from './phase-a-controller-fixture.mjs';
import { runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';

const runtime = await loadControllerRuntime(runtimeRootArgument());
const self = fileURLToPath(import.meta.url);
const at = process.argv.indexOf('--worker');
if (at >= 0) {
  const point = process.argv[at + 1], root = process.argv[at + 2];
  const isFork = point.startsWith('fork:'); let armed = !isFork;
  const target = isFork ? point.slice(5) : point;
  const f = await createControllerOperationFixture({ runtime, dataRoot: root, checkpoint(name) { if (armed && name === target) process.exit(86); } });
  if (isFork) {
    const source = (await f.execute('source', 'create', {})).call.result.sessionId;
    f.sessions.get(source).append('turn/start', { turn: 1 }); f.sessions.get(source).append('turn/end', { turn: 1 });
    await f.sessions.flush(f.sessions.get(source)); armed = true;
    await f.execute('crash-op', 'fork', { sessionId: source });
  } else await f.execute('crash-op', 'create', {});
  throw new Error('checkpoint not reached');
} else {
  async function temporary(t, options = {}) {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-controller-op-'));
    let f;
    t.after(async () => {
      try { await f?.dispose(); }
      finally {
        assert.equal(path.dirname(root), path.resolve(tmpdir()));
        assert.ok(path.basename(root).startsWith('dsh-phase-a-controller-op-'));
        await rm(root, { recursive: true, force: true });
      }
    });
    f = await createControllerOperationFixture({ runtime, dataRoot: root, ...options });
    return { f, root, async reopen(boot = true) { await f.dispose(); f = await createControllerOperationFixture({ runtime, dataRoot: root, boot }); return f; } };
  }
  async function crash(root, point) {
    await mkdir(root, { recursive: true });
    const child = fork(self, ['--runtime-root', runtime.root, '--worker', point, root], { stdio: 'inherit' });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 10000);
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    clearTimeout(timer); assert.equal(timedOut, false); assert.equal(code, 86);
  }
  test('actual unnamed create returns real ID; same operation reconciles, different parameters conflict', async t => {
    const { f } = await temporary(t);
    const first = await f.execute('c1', 'create', {});
    assert.equal(first.call.status, 'completed');
    const id = first.call.result.sessionId;
    assert.equal(f.mounted.agents.get(id).id, id);
    assert.equal(f.journal.access(id).owner, 'alice');
    assert.equal(f.journal.operation('c1').status, 'admission_committed');
    assert.equal((await f.execute('c1', 'create', {})).reused, true);
    await assert.rejects(f.execute('c1', 'create', { sessionId: 'different' }), /CONFLICT/);
    assert.equal(f.sessions.list().length, 1);
    assert.deepEqual(f.mounted.boundaries.forbiddenCalls ?? [], []);
  });
  test('live blank reuse references existing private ACL; another owner cannot claim it', async t => {
    const { f } = await temporary(t);
    const first = await f.execute('c1', 'create', { sessionId: 'named-blank' });
    const id = first.call.result.sessionId, binding = f.journal.binding(id);
    const reuse = await f.execute('c2', 'create', { sessionId: id });
    assert.equal(reuse.call.result.sessionId, id);
    assert.equal(f.journal.binding(id).id, binding.id);
    assert.equal(f.journal.operation('c2').sessionId, null);
    await assert.rejects(f.execute('c3', 'create', { sessionId: id }, { owner: 'mallory', loginId: 'LM' }), /EXISTING_ACL_DENIED/);
    assert.equal(f.journal.access(id).owner, 'alice');
  });
  test('L1 revoke denies original result query but L2 still reuses the same account-owned blank session', async t => {
    const { f } = await temporary(t);
    const first = await f.execute('L1-create', 'create', {});
    const id = first.call.result.sessionId;
    f.journal.revoke('L1');
    await assert.rejects(f.execute('L1-create', 'create', {}, { expectedRevision: 7 }), /LOGIN_REVOKED/);
    const reused = await f.execute('L2-reuse', 'create', { sessionId: id }, { loginId: 'L2' });
    assert.equal(reused.call.result.sessionId, id);
    assert.equal(f.journal.binding(id).id, 'L1-create');
    assert.equal(f.journal.accountAccess(id, { owner: 'alice', loginId: 'L2' }).owner, 'alice');
  });
  test('cold blank reuse resumes real AgentLoop without reassigning original ACL', async t => {
    const holder = await temporary(t);
    const first = await holder.f.execute('cold-original', 'create', { sessionId: 'cold-blank' });
    const id = first.call.result.sessionId;
    // Controlled clean unload/reload only. Crash boot always blocks separately.
    const f = await holder.reopen(false);
    const resumed = await f.execute('cold-reuse', 'create', { sessionId: id });
    assert.equal(resumed.call.result.sessionId, id);
    assert.equal(f.journal.binding(id).id, 'cold-original');
    assert.equal(f.journal.operation('cold-reuse').sessionId, null);
    assert.ok(f.mounted.agents.get(id));
  });
  test('requested started ID yields a new actual ID; requested ID is never treated as idempotence', async t => {
    const { f } = await temporary(t);
    const old = (await f.execute('original', 'create', { sessionId: 'started' })).call.result.sessionId;
    f.sessions.get(old).append('turn/start', { turn: 1 });
    f.sessions.get(old).append('turn/end', { turn: 1 });
    await f.sessions.flush(f.sessions.get(old));
    const next = (await f.execute('new', 'create', { sessionId: old })).call.result.sessionId;
    assert.notEqual(next, old); assert.equal(f.journal.operation('new').sessionId, next);
    assert.equal(f.journal.binding(old).id, 'original');
  });
  test('setup failure omits final ID; candidate evidence survives and failed call never replays', async t => {
    const { f } = await temporary(t, { onSetup() { throw new Error('fixture setup failed after session publication'); } });
    await assert.rejects(f.execute('setup-failed', 'create', {}), error => {
      assert.equal(error.code, 'gateway/internal'); assert.deepEqual(error.details, {}); return true;
    });
    const candidate = f.journal.operation('setup-failed').sessionId;
    assert.ok(candidate); assert.ok(await f.rawBackend.stat(candidate));
    assert.equal((await f.execute('setup-failed', 'create', {})).reused, true);
    // The original admission does not certify controller success.
    assert.equal(f.result('setup-failed').status, 'failed');
    assert.equal(f.journal.operation('setup-failed').status, 'admission_committed');
  });
  test('real fork creates fresh private ACL and flushes inherited events before publication', async t => {
    const { f } = await temporary(t);
    const source = (await f.execute('source', 'create', {})).call.result.sessionId;
    // Synthetic completed turn events only: no prompt/model execution.
    f.sessions.get(source).append('turn/start', { turn: 1 });
    f.sessions.get(source).append('turn/end', { turn: 1 });
    await f.sessions.flush(f.sessions.get(source));
    const forked = await f.execute('fork', 'fork', { sessionId: source });
    const child = forked.call.result.sessionId;
    assert.notEqual(child, source);
    assert.equal(f.journal.binding(child).id, 'fork');
    assert.equal(f.journal.access(child).owner, 'alice');
    const reader = await f.rawBackend.open(child, 'read');
    try { assert.ok((await reader.read()).events.length > 0); assert.equal(reader.header.isSeeded, true); }
    finally { await reader.close(); }
  });
  test('one immutable request snapshot binds ACL check, operation digest and actual fork despite caller mutation', async t => {
    const { f } = await temporary(t);
    const alice = (await f.execute('alice', 'create', {})).call.result.sessionId;
    const mallory = (await f.execute('mallory', 'create', {}, { owner: 'mallory', loginId: 'LM' })).call.result.sessionId;
    for (const [id, marker] of [[alice, 'alice-only'], [mallory, 'mallory-only']]) {
      runtime.session.appendPluginRecord(f.sessions.get(id), 'plugin:phasea/probe', { marker });
      f.sessions.get(id).append('turn/start', { turn: 1 }); f.sessions.get(id).append('turn/end', { turn: 1 });
      await f.sessions.flush(f.sessions.get(id));
    }
    const request = { sessionId: alice };
    const pending = f.execute('snapshot-fork', 'fork', request);
    request.sessionId = mallory;
    const child = (await pending).call.result.sessionId;
    assert.equal(f.journal.operation('snapshot-fork').input.request.sessionId, alice);
    const events = f.sessions.get(child).snapshotEvents();
    assert.ok(events.some(event => event.data?.marker === 'alice-only'));
    assert.equal(events.some(event => event.data?.marker === 'mallory-only'), false);
    let reads = 0;
    const accessor = Object.defineProperty({}, 'sessionId', { enumerable: true, get() { reads++; return alice; } });
    await assert.rejects(f.execute('accessor', 'fork', accessor), /REQUEST_INVALID/);
    assert.equal(reads, 0);
  });
  test('actual workspace attach failure carries ID; original operation never dispatches again', async t => {
    const { f } = await temporary(t);
    f.mounted.workspace.attachSession = async () => { throw new Error('fixture attach failure'); };
    let thrown;
    try { await f.execute('failed', 'create', { workspaceId: 'phase-a-workspace' }); }
    catch (error) { thrown = error; }
    assert.ok(thrown); assert.equal(thrown.code, 'session/workspace-attach-failed');
    assert.equal(thrown.details.sessionId, f.journal.operation('failed').sessionId);
    assert.equal(f.result('failed').status, 'failed');
    const retry = await f.execute('failed', 'create', { workspaceId: 'phase-a-workspace' });
    assert.equal(retry.reused, true); assert.equal(f.sessions.list().length, 1);
  });
  test('revocation between receipt and enter prevents session/agent publication; L2 remains usable', async t => {
    let journal, once = true;
    const { f } = await temporary(t, { checkpoint(name) { if (name === 'after-receipt' && once) { once = false; journal.revoke('L1'); } } });
    journal = f.journal;
    await assert.rejects(f.execute('revoked', 'create', {}), /REVOKED|REVISION/);
    assert.equal(f.sessions.list().length, 0); assert.equal(f.mounted.agents.list().length, 0);
    const l2 = await f.execute('other-login', 'create', {}, { loginId: 'L2' });
    assert.equal(l2.call.status, 'completed'); assert.equal(f.journal.access(l2.call.result.sessionId).owner, 'alice');
  });
  test('caller timeout reconciles eventual actual return using original ID without a second call', async t => {
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    const { f } = await temporary(t, { onSetup: () => barrier });
    const pending = f.execute('late', 'create', {});
    try {
      const timed = await Promise.race([pending.then(() => false), new Promise(resolve => setTimeout(() => resolve(true), 20))]);
      assert.equal(timed, true); assert.equal(f.result('late').status, 'dispatched');
      release(); const done = await pending;
      assert.equal(done.call.status, 'completed');
      assert.equal((await f.execute('late', 'create', {})).call.result.sessionId, done.call.result.sessionId);
      assert.equal(f.sessions.list().length, 1);
    } finally { release(); await pending.catch(() => {}); }
  });
  for (const point of ['before-host-call', 'after-dispatch', 'after-receipt', 'before-publication', 'after-host-return', 'after-result-commit', 'fork:after-receipt', 'fork:after-host-return', 'fork:after-result-commit']) {
    test(`real controller process exits at ${point}; boot reconciles original result and never replays`, { timeout: 20000 }, async t => {
      const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-controller-op-'));
      let f;
      t.after(async () => { try { await f?.dispose(); } finally { assert.equal(path.dirname(root), path.resolve(tmpdir())); assert.ok(path.basename(root).startsWith('dsh-phase-a-controller-op-')); await rm(root, { recursive: true, force: true }); } });
      await crash(root, point);
      f = await createControllerOperationFixture({ runtime, dataRoot: root, boot: true });
      const operation = f.journal.operation('crash-op');
      const reuse = await f.execute('crash-op', operation.input.method, operation.input.request);
      assert.equal(reuse.reused, true);
      assert.equal(reuse.call.status, point.endsWith('after-result-commit') ? 'completed' : 'unknown');
      assert.equal(f.sessions.list().length, 0);
      await assert.rejects(f.execute('new-op', 'create', {}), /RECOVERY/);
    });
  }
}
