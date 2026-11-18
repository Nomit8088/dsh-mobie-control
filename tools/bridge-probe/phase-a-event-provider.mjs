// A05 experiment only: event routing and process-local draining, NOT an ACL or
// durable ledger. A plugin retaining a raw Context or another process can bypass
// this boundary. Live backlog is memory-only: dirty means mode commit must stop.
// Live durability requires explicit flush/close; this experiment does not emulate
// the installed provider's background 200ms batching deadline.
import { randomUUID } from 'node:crypto';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

const refuse = reason => { throw new Error(`PHASE_A_EVENT_${reason}`); };

export class EventProbeAuthority {
  phase = 'open';
  generation = 1;
  active = 0;
  dirty = 0;
  faults = 0;
  handles = 0;
  revision = 0;
  token;
  begin(generation) {
    if (generation !== this.generation) refuse('STALE_GENERATION');
    if (this.phase !== 'open') refuse('FENCED');
    this.active++;
    let finished = false;
    return () => { if (!finished) { finished = true; this.active--; } };
  }
  fence(token = randomUUID()) {
    if (this.token && this.token !== token) refuse('FENCE_CONFLICT');
    this.phase = 'fenced'; this.token = token;
    return { token, active: this.active, dirty: this.dirty, faults: this.faults };
  }
  commitMode(token) {
    if (this.phase !== 'fenced' || token !== this.token) refuse('FENCE_LOST');
    if (this.active) refuse('NOT_DRAINED');
    if (this.dirty || this.faults) refuse('DIRTY_BACKLOG');
    if (this.handles) refuse('OPEN_HANDLES');
    this.revision++; this.generation++; this.phase = 'open'; this.token = undefined;
  }
  // Explicit same-generation cancellation, not a mode commit or recovery proof.
  cancelFence(token) {
    if (token !== this.token || this.phase !== 'fenced') refuse('FENCE_LOST');
    if (this.active) refuse('NOT_DRAINED');
    this.phase = 'open'; this.token = undefined;
  }
}

/** Public SessionPersistence facade. No private JSONL methods or event forwarding
 * into its Context: raw append/flush/close receive only explicitly admitted work.
 * checkpoint runs AFTER admission and BEFORE the raw call, for deterministic IO
 * races/faults in the experiment. It is independent of installed implementation.
 */
export function eventPersistenceProvider(raw, authority, { checkpoint = async () => {} } = {}) {
  const generation = authority.generation;
  const writers = new Map();
  const handles = new Set();
  const unloadClosers = new Map();
  const diagnostics = [];
  let retired = false;
  let unloading = false;
  const assertCurrent = () => {
    if (retired || generation !== authority.generation) refuse('STALE_GENERATION');
  };
  const admit = (internal = false) => {
    assertCurrent();
    if (unloading && !internal) refuse('UNLOADING');
    return authority.begin(generation);
  };
  async function early(kind, id, action) {
    const finish = admit();
    try { await checkpoint(kind, id); return await action(); }
    finally { finish(); }
  }
  function wrap(rawHandle) {
    let chain = Promise.resolve();
    let closed = false;
    let closing;
    const pending = [];
    let boundSession;
    const assertOpen = () => {
      assertCurrent();
      if (closed || closing) refuse('HANDLE_CLOSED');
    };
    function io(kind, options, close = false, internal = false) {
      assertOpen();
      // Capture the accepted prefix synchronously. Events published after a
      // fence are never swept into an already-admitted flush or close.
      const limit = pending.at(-1)?.seq ?? -1;
      const finish = admit(internal);
      const result = chain.then(async () => {
        await checkpoint(kind, rawHandle.id);
        const batch = pending.filter(event => event.seq <= limit);
        if (batch.length) {
          await rawHandle.append(batch, options);
          pending.splice(0, batch.length);
          authority.dirty -= batch.length;
          await checkpoint(`${kind}-after-append`, rawHandle.id);
        }
        if (rawHandle.access === 'write') await rawHandle.flush(options);
        else if (!close) await rawHandle.flush(options);
        if (close) {
          // A new live event after admission must stay visible as dirty; closing
          // the raw writer now would detach it from its retained queue.
          if (pending.length) refuse('CLOSE_DIRTY_BACKLOG');
          await rawHandle.close();
          await checkpoint('close-after-raw', rawHandle.id);
          // The installed public close can await lock release. If a consumer
          // publishes inside that final gap, preserve its payload and block the
          // generation: this experiment cannot safely replay into a closed raw
          // writer. There is deliberately no discard/force-clean API.
          if (pending.length) {
            diagnostics.push('PHASE_A_EVENT_CLOSED_RAW_WITH_DIRTY_BACKLOG');
            authority.faults++;
            refuse('CLOSED_RAW_WITH_DIRTY_BACKLOG');
          }
          closed = true; handles.delete(handle); unloadClosers.delete(handle); authority.handles--;
          if (writers.get(rawHandle.id) === handle) writers.delete(rawHandle.id);
        }
      }).finally(finish);
      chain = result.catch(() => {});
      return result;
    }
    function closeHandle(internal = false) {
      assertCurrent();
      if (closed) return Promise.resolve();
      if (closing) return closing;
      const result = io('close', undefined, true, internal);
      closing = result;
      result.catch(() => { closing = undefined; });
      return result;
    }
    const handle = {
      id: rawHandle.id, header: rawHandle.header, access: rawHandle.access,
      inheritedEventCount: rawHandle.inheritedEventCount,
      read(...args) { return early('read', rawHandle.id, () => rawHandle.read(...args)); },
      append(events, options) {
        assertOpen();
        // Seed/repair batches use the same ordered gate as live events. Mixing
        // explicit append with a live backlog is rejected rather than reordered.
        if (pending.length) return Promise.reject(new Error('PHASE_A_EVENT_APPEND_WITH_LIVE_BACKLOG'));
        const copy = structuredClone([...events]);
        const finish = admit();
        const result = chain.then(async () => {
          await checkpoint('append', rawHandle.id);
          await rawHandle.append(copy, options);
        }).finally(finish);
        chain = result.catch(() => {});
        return result;
      },
      flush(options) { return io('flush', options); },
      close() { return closeHandle(); },
      [Symbol.asyncDispose]() { return this.close(); },
      bind(session) {
        assertCurrent();
        if (boundSession && boundSession !== session) refuse('SESSION_COLLISION');
        boundSession = session;
      },
      enqueue(session, event) {
        assertCurrent();
        if (closed) refuse('LIVE_AFTER_CLOSE');
        if (boundSession !== session) refuse('SESSION_MISMATCH');
        pending.push(structuredClone(event)); authority.dirty++;
      },
      get pending() { return pending.length; },
    };
    handles.add(handle); authority.handles++;
    unloadClosers.set(handle, () => closeHandle(true));
    if (handle.access === 'write') writers.set(handle.id, handle);
    return handle;
  }
  const facade = {
    identity: Symbol('phase-a-event-isolated'),
    async create(header, options) {
      return early('create', header.id, async () => {
        if (writers.has(header.id)) refuse('WRITER_RETAINED');
        return wrap(await raw.create(header, options));
      });
    },
    async open(id, access, options) {
      assertCurrent();
      // Both access modes count pending acquisition; neither can resolve into
      // a retired provider while unload or generation commit is in progress.
      return early(access === 'read' ? 'open-read' : 'open-write', id, async () => {
        if (access === 'write' && writers.has(id)) refuse('WRITER_RETAINED');
        return wrap(await raw.open(id, access, options));
      });
    },
    stat(...args) { assertCurrent(); return raw.stat(...args); },
    list(...args) { assertCurrent(); return raw.list(...args); },
    async flush() {
      const finish = admit();
      try { await Promise.all([...writers.values()].map(handle => handle.flush())); }
      finally { finish(); }
    },
  };
  const report = error => { diagnostics.push(String(error)); authority.faults++; };
  function install(ctx) {
    ctx.effect(function* () {
      yield () => shutdown();
      yield ctx.on('session/created', session => {
        try { writers.get(session.id)?.bind(session); } catch (error) { report(error); }
      });
      yield ctx.on('session/event', (session, event) => {
        try {
          const writer = writers.get(session.id);
          if (!writer) refuse('LIVE_WITHOUT_WRITER');
          writer.enqueue(session, event);
        } catch (error) { report(error); }
      });
      yield ctx.on('session/flush', session => writers.get(session.id)?.flush());
      yield ctx.on('session/disposed', session => {
        const writer = writers.get(session.id);
        if (writer) Promise.resolve().then(() => writer.close()).catch(error => diagnostics.push(String(error)));
      });
    }, 'phase-a event queue and handles');
  }
  let shuttingDown;
  async function shutdown() {
    if (retired) return;
    if (shuttingDown) return shuttingDown;
    // commitMode permits generation advance only with zero admitted IO and zero
    // open handles. An empty old provider must still be publicly unloadable.
    if (generation !== authority.generation && handles.size === 0) { retired = true; return; }
    assertCurrent();
    // No implicit discard on unload. Caller must cancel a fence/drain or report
    // this generation blocked. A process crash still loses this memory queue.
    if (authority.active || authority.dirty || authority.faults) refuse('UNLOAD_NOT_DRAINED');
    unloading = true;
    shuttingDown = (async () => {
      try {
        await Promise.all([...unloadClosers.values()].map(close => close()));
        retired = true;
      } finally { unloading = false; shuttingDown = undefined; }
    })();
    return shuttingDown;
  }
  return { facade, install, shutdown, diagnostics, get pending() { return [...writers.values()].reduce((n, handle) => n + handle.pending, 0); } };
}

export async function createEventProviderFixture({ runtime, dataRoot, authority = new EventProbeAuthority(), checkpoint } = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  const rawContext = new runtime.Context();
  const rawScope = runtime.createScope(rawContext, { id: `event-raw-${randomUUID()}` });
  const outerContext = new runtime.Context();
  const outerScope = runtime.createScope(outerContext, { id: `event-outer-${randomUUID()}` });
  const rawFiber = rawScope.ctx.plugin({ name: runtime.jsonl.name, Config: runtime.jsonl.Config, apply: runtime.jsonl.apply }, { root, compression: 'none', listConcurrency: 3 });
  await rawFiber.await();
  const control = eventPersistenceProvider(rawScope.ctx.get('sessionPersistence'), authority, { checkpoint });
  const facadeFiber = outerScope.ctx.plugin({
    name: 'phase-a-event-isolated-persistence',
    apply(ctx) { ctx.provide('sessionPersistence', control.facade); control.install(ctx); },
  });
  await facadeFiber.await();
  const storeFiber = outerScope.ctx.plugin(runtime.SessionStore);
  await storeFiber.await();
  let disposed = false;
  return {
    ctx: outerScope.ctx, rawContext, outerContext, authority, control,
    backend: control.facade, sessions: outerScope.ctx.get('sessions'), dataRoot: root,
    header(id) { return { version: runtime.session.SESSION_FORMAT_VERSION, id: runtime.session.SessionId(id), createdAt: Date.now(), isSeeded: false }; },
    async dispose() {
      if (disposed) return;
      await control.shutdown();
      await storeFiber.dispose(); await facadeFiber.dispose(); await outerScope.dispose();
      await rawFiber.dispose(); await rawScope.dispose();
      disposed = true;
    },
  };
}
