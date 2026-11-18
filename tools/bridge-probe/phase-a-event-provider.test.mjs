// Actual installed Cordis + JSONL. Event isolation is process-local evidence,
// not a production ledger, cross-process fence, or crash-safe backlog.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertTemporaryDataRoot, createJsonlFixture, loadJsonlRuntime, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';
import { createEventProviderFixture, EventProbeAuthority } from './phase-a-event-provider.mjs';

const runtime = await loadJsonlRuntime(runtimeRootArgument());

async function setup(t, options = {}) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-events-'));
  const fixtures = [];
  const authority = options.authority ?? new EventProbeAuthority();
  const open = async () => {
    const fixture = await createEventProviderFixture({ runtime, dataRoot, ...options, authority });
    fixtures.push(fixture);
    return fixture;
  };
  const observer = await createJsonlFixture({ runtime, dataRoot, withQuery: false });
  t.after(async () => {
    // Recovery is explicit. No discard/force-close path exists in the provider.
    // Each test resets its checkpoint before reaching this cleanup.
    if (authority.phase === 'fenced') authority.cancelFence(authority.token);
    for (const fixture of [...fixtures].reverse()) {
      try { await fixture.backend.flush(); } catch (error) {
        if (!String(error).includes('STALE_GENERATION')) throw error;
      }
      await fixture.dispose();
    }
    await observer.dispose();
    const checked = await assertTemporaryDataRoot(dataRoot);
    assert.equal(checked, dataRoot);
    await rm(checked, { recursive: true, force: true });
  });
  return { fixture: await open(), open, observer, dataRoot, authority };
}

async function live(f, id) {
  const session = f.sessions.prepare(id);
  const handle = await f.backend.create(session.header);
  await handle.flush();
  const detach = f.sessions.enter(session);
  f.sessions.announce(session);
  return { session, handle, detach };
}
const publish = (session, marker) => runtime.session.appendPluginRecord(session, 'plugin:phasea/probe', { marker });
async function events(observer, id) {
  const reader = await observer.backend.open(id, 'read');
  try { return (await reader.read()).events; }
  finally { await reader.close(); }
}
function latch() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  return { entered, release, async wait() { entered.resolve(); await release.promise; } };
}

if (process.argv.includes('--closed-raw-child')) {
  // A deliberately blocked generation cannot be force-disposed. Supervise this
  // negative boundary in a child, then let the parent remove its temp root only
  // after the process has exited. This is not a simulated successful recovery.
  const at = process.argv.indexOf('--data-root');
  const dataRoot = await assertTemporaryDataRoot(process.argv[at + 1]);
  let pause;
  const f = await createEventProviderFixture({ runtime, dataRoot, checkpoint: async kind => {
    if (kind === 'close-after-raw' && pause) await pause.wait();
  } });
  const { session, handle } = await live(f, 'closed-raw');
  pause = latch();
  const closing = handle.close();
  await pause.entered.promise;
  publish(session, 'late-after-raw-close');
  const parked = pause; pause = undefined; parked.release.resolve();
  await assert.rejects(closing, /CLOSED_RAW_WITH_DIRTY_BACKLOG/);
  assert.equal(f.control.pending, 1); assert.equal(f.authority.dirty, 1);
  assert.equal(f.authority.faults, 1); assert.equal(f.authority.handles, 1);
  const fence = f.authority.fence('blocked-closed-raw');
  assert.throws(() => f.authority.commitMode(fence.token), /DIRTY_BACKLOG/);
  await assert.rejects(f.dispose(), /UNLOAD_NOT_DRAINED/);
  f.authority.cancelFence(fence.token);
  await assert.rejects(f.backend.open(session.id, 'write'), /WRITER_RETAINED/);
  const observer = await createJsonlFixture({ runtime, dataRoot, withQuery: false });
  assert.deepEqual(await events(observer, session.id), []);
  await observer.dispose();
  console.log('CLOSED_RAW_BOUNDARY: dirty=1 faults=1 retained=1 diskEvents=0 unload=blocked');
  process.exit(0);
}

// Verify the normal path before fence assertions: a provider that rejects all
// live events cannot satisfy this experiment.
test('formal providers in independent event Contexts preserve live append/flush/close and reload', { timeout: 10000 }, async t => {
  const { fixture: f, observer, open } = await setup(t);
  assert.notEqual(f.rawContext, f.outerContext);
  assert.equal(f.ctx.get('sessionPersistence'), f.backend);
  let rawEvents = 0;
  const off = f.rawContext.on('session/event', () => { rawEvents++; });
  const { session, handle, detach } = await live(f, 'normal-live');
  publish(session, 'one'); publish(session, 'two');
  assert.equal(f.control.pending, 2);
  assert.equal(await f.sessions.flush(session), true);
  assert.equal(f.authority.dirty, 0);
  assert.equal(rawEvents, 0, 'raw install retains its subscriptions but receives no outer events');
  assert.deepEqual((await events(observer, session.id)).map(event => event.data.marker), ['one', 'two']);
  publish(session, 'close-prefix');
  await handle.close();
  detach();
  await f.dispose();
  const reloaded = await open();
  assert.deepEqual((await events(observer, session.id)).map(event => event.data.marker), ['one', 'two', 'close-prefix']);
  assert.equal(reloaded.authority.active, 0);
  assert.deepEqual(f.control.diagnostics, []);
  off();
  t.diagnostic(JSON.stringify({ runtimeVersion: runtime.version, artifacts: runtime.artifacts }));
});

test('fenced live events remain dirty without raw timer/flush/close bypass; commit and unload refuse', { timeout: 10000 }, async t => {
  const { fixture: f, observer, authority } = await setup(t);
  const { session, handle, detach } = await live(f, 'fenced-live');
  const location = (await f.backend.stat(session.id)).location.path;
  const before = await readFile(location);
  const fence = authority.fence('retain-live');
  publish(session, 'retained');
  await delay(250); // Beyond installed JSONL's 200ms live batching deadline.
  assert.deepEqual(await readFile(location), before);
  assert.equal(f.control.pending, 1); assert.equal(authority.dirty, 1);
  await assert.rejects(f.sessions.flush(session), /PHASE_A_EVENT_FENCED/);
  assert.throws(() => handle.flush(), /PHASE_A_EVENT_FENCED/);
  assert.throws(() => handle.close(), /PHASE_A_EVENT_FENCED/);
  await assert.rejects(f.backend.create(f.header('forbidden-create')), /PHASE_A_EVENT_FENCED/);
  await assert.rejects(f.backend.open(session.id, 'write'), /PHASE_A_EVENT_FENCED/);
  assert.throws(() => authority.commitMode(fence.token), /DIRTY_BACKLOG/);
  await assert.rejects(f.dispose(), /UNLOAD_NOT_DRAINED/);
  assert.deepEqual(await readFile(location), before);
  assert.deepEqual(await events(observer, session.id), []);
  authority.cancelFence(fence.token);
  await f.sessions.flush(session);
  await handle.close(); detach();
  assert.equal(authority.dirty, 0);
  assert.equal((await events(observer, session.id))[0].data.marker, 'retained');
});

test('admitted pending flush drains only its prefix; later fenced event stays dirty', { timeout: 10000 }, async t => {
  let pause;
  const { fixture: f, observer, authority } = await setup(t, {
    checkpoint: async kind => { if (kind === 'flush' && pause) await pause.wait(); },
  });
  const { session, handle, detach } = await live(f, 'pending-flush');
  publish(session, 'admitted');
  pause = latch();
  const flushing = f.sessions.flush(session);
  await pause.entered.promise;
  assert.equal(authority.active, 1);
  const fence = authority.fence('pending-flush-fence');
  assert.throws(() => authority.commitMode(fence.token), /NOT_DRAINED/);
  publish(session, 'after-fence');
  const parked = pause; pause = undefined; parked.release.resolve();
  await flushing;
  assert.equal(authority.active, 0); assert.equal(authority.dirty, 1);
  assert.deepEqual((await events(observer, session.id)).map(event => event.data.marker), ['admitted']);
  assert.throws(() => authority.commitMode(fence.token), /DIRTY_BACKLOG/);
  authority.cancelFence(fence.token);
  await f.sessions.flush(session); await handle.close(); detach();
  assert.deepEqual((await events(observer, session.id)).map(event => event.data.marker), ['admitted', 'after-fence']);
});

test('pending close never discards events arriving after admission and can be retried', { timeout: 10000 }, async t => {
  let pause;
  const { fixture: f, observer, authority } = await setup(t, {
    checkpoint: async kind => { if (kind === 'close' && pause) await pause.wait(); },
  });
  const { session, handle, detach } = await live(f, 'pending-close');
  publish(session, 'close-admitted');
  pause = latch();
  const closing = handle.close();
  await pause.entered.promise;
  const fence = authority.fence('close-fence');
  assert.throws(() => authority.commitMode(fence.token), /NOT_DRAINED/);
  publish(session, 'close-late');
  const parked = pause; pause = undefined; parked.release.resolve();
  await assert.rejects(closing, /CLOSE_DIRTY_BACKLOG/);
  assert.equal(authority.active, 0); assert.equal(authority.handles, 1);
  assert.equal(authority.dirty, 1);
  assert.deepEqual((await events(observer, session.id)).map(event => event.data.marker), ['close-admitted']);
  assert.throws(() => authority.commitMode(fence.token), /DIRTY_BACKLOG/);
  authority.cancelFence(fence.token);
  await handle.close(); detach();
  assert.deepEqual((await events(observer, session.id)).map(event => event.data.marker), ['close-admitted', 'close-late']);
  assert.equal(authority.handles, 0);
});

test('flush/close faults retain the live queue and dirty unload cannot silently clean it', { timeout: 10000 }, async t => {
  let fail;
  const { fixture: f, observer, authority } = await setup(t, {
    checkpoint: async kind => { if (kind === fail) throw new Error(`injected-${kind}`); },
  });
  const { session, handle, detach } = await live(f, 'retry-fault');
  publish(session, 'survives-error');
  fail = 'flush';
  await assert.rejects(f.sessions.flush(session), /injected-flush/);
  assert.equal(authority.active, 0); assert.equal(authority.dirty, 1);
  fail = 'close';
  await assert.rejects(handle.close(), /injected-close/);
  await assert.rejects(f.dispose(), /UNLOAD_NOT_DRAINED/);
  assert.equal(f.control.pending, 1); assert.equal(authority.handles, 1);
  assert.deepEqual(await events(observer, session.id), []);
  const fence = authority.fence('failed-write');
  assert.throws(() => authority.commitMode(fence.token), /DIRTY_BACKLOG/);
  authority.cancelFence(fence.token); fail = undefined;
  await handle.flush(); await handle.close(); detach();
  assert.equal((await events(observer, session.id))[0].data.marker, 'survives-error');
});

test('append durability followed by actual aborted raw flush stays blocked by the open handle', { timeout: 10000 }, async t => {
  let abortAfterAppend = false;
  const controller = new AbortController();
  const { fixture: f, observer, authority } = await setup(t, {
    checkpoint: async kind => { if (kind === 'flush-after-append' && abortAfterAppend) controller.abort(); },
  });
  const { session, handle, detach } = await live(f, 'append-then-flush-error');
  publish(session, 'already-durable');
  abortAfterAppend = true;
  await assert.rejects(handle.flush({ signal: controller.signal }), { name: 'AbortError' });
  assert.equal(authority.active, 0); assert.equal(authority.dirty, 0);
  assert.equal(authority.handles, 1);
  assert.equal((await events(observer, session.id))[0].data.marker, 'already-durable');
  const fence = authority.fence('post-append-failure');
  assert.throws(() => authority.commitMode(fence.token), /OPEN_HANDLES/);
  authority.cancelFence(fence.token); abortAfterAppend = false;
  await handle.close(); detach();
  assert.equal(authority.handles, 0);
});

test('shutdown closes admitted handles while rejecting new acquisitions, then remount stays clean', { timeout: 10000 }, async t => {
  let pause;
  const { fixture: f, open, authority } = await setup(t, {
    checkpoint: async kind => { if (kind === 'close' && pause) await pause.wait(); },
  });
  const handle = await f.backend.create(f.header('shutdown-race'));
  await handle.flush();
  pause = latch();
  const stopping = f.dispose();
  await pause.entered.promise;
  assert.equal(authority.active, 1);
  await assert.rejects(f.backend.create(f.header('too-late')), /UNLOADING/);
  await assert.rejects(f.backend.open(handle.id, 'read'), /UNLOADING/);
  await assert.rejects(f.backend.flush(), /UNLOADING/);
  const parked = pause; pause = undefined; parked.release.resolve();
  await stopping;
  assert.equal(authority.active, 0); assert.equal(authority.handles, 0);
  const next = await open();
  assert.equal((await next.backend.stat(handle.id)).header.id, handle.id);
});

for (const kind of ['create', 'open-write', 'open-read']) {
  test(`pending ${kind} holds admission until a real handle settles; unload and commit cannot race`, { timeout: 10000 }, async t => {
    let pause;
    const { fixture: f, authority } = await setup(t, {
      checkpoint: async current => { if (current === kind && pause) await pause.wait(); },
    });
    if (kind !== 'create') {
      const seed = await f.backend.create(f.header('pending-acquire'));
      await seed.flush(); await seed.close();
    }
    pause = latch();
    const acquiring = kind === 'create' ? f.backend.create(f.header('pending-acquire')) : f.backend.open('pending-acquire', kind === 'open-read' ? 'read' : 'write');
    await pause.entered.promise;
    const fence = authority.fence(`pending-${kind}`);
    assert.equal(authority.active, 1);
    assert.throws(() => authority.commitMode(fence.token), /NOT_DRAINED/);
    await assert.rejects(f.dispose(), /UNLOAD_NOT_DRAINED/);
    const parked = pause; pause = undefined; parked.release.resolve();
    const handle = await acquiring;
    assert.equal(authority.active, 0); assert.equal(authority.handles, 1);
    assert.throws(() => authority.commitMode(fence.token), /OPEN_HANDLES/);
    authority.cancelFence(fence.token);
    await handle.close();
    assert.equal(authority.handles, 0);
  });
}

test('event after raw close is retained and blocks the generation; no false successful disposal', { timeout: 10000 }, async t => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-closed-raw-'));
  try {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--closed-raw-child', '--data-root', dataRoot, '--runtime-root', runtime.root], {
      encoding: 'utf8', timeout: 7000, windowsHide: true,
    });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
    assert.match(child.stdout, /CLOSED_RAW_BOUNDARY: dirty=1 faults=1 retained=1 diskEvents=0 unload=blocked/);
    t.diagnostic('Known limitation: live publication after the raw writer closes requires manual recovery; this experiment preserves dirty state and refuses mode commit/unload. Child exit loses the memory-only queue.');
  } finally {
    const checked = await assertTemporaryDataRoot(dataRoot);
    assert.equal(checked, dataRoot);
    await rm(checked, { recursive: true, force: true });
  }
});

test('actual raw append failure leaves chain usable; clean unload/remount invalidates retained public references', { timeout: 10000 }, async t => {
  const { fixture: f, observer, open, authority } = await setup(t);
  const { session, handle, detach } = await live(f, 'generation');
  await assert.rejects(handle.append([{ seq: 8, time: 1, type: 'turn/start', data: { turn: 1 } }]), /contiguous|sequence|seq|expected/i);
  assert.equal(authority.active, 0);
  publish(session, 'valid-after-error');
  await handle.flush(); await handle.close(); detach();
  const reader = await f.backend.open(session.id, 'read');
  assert.equal((await reader.read()).events.length, 1);
  await assert.rejects(reader.flush(), { name: 'SessionReadOnlyError' });
  await reader.close();
  const fence = authority.fence('clean-generation');
  authority.commitMode(fence.token);
  // Generation advances before unloading the old provider: cleanup itself must
  // remain available even though its ordinary API references are now stale.
  await f.dispose();
  const next = await open();
  assert.equal(authority.generation, 2);
  await assert.rejects(f.backend.create(f.header('old-provider')), /STALE_GENERATION/);
  assert.throws(() => handle.flush(), /STALE_GENERATION/);
  await assert.rejects(reader.read(), /STALE_GENERATION/);
  const nextWriter = await next.backend.open(session.id, 'write');
  await nextWriter.close();
  assert.equal((await events(observer, session.id))[0].data.marker, 'valid-after-error');
});
