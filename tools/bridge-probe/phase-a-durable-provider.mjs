// A05 experiment only. Installed public providers + a separate admission journal.
// session/event arrives AFTER Session has changed memory: journal capture is not
// a pre-publication veto. Explicit flush/close is required; no background timer.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

const refuse = reason => { throw new Error(`PHASE_A_DURABLE_${reason}`); };

export function durablePersistenceProvider(raw, journal, {
  checkpoint = () => {}, gate, withMutation, SessionPersistenceNotFoundError,
} = {}) {
  if (gate && withMutation) throw new TypeError('Choose gate or withMutation, not both');
  const runMutation = gate ?? ((_kind, _id, fn) => withMutation ? withMutation(fn) : fn());
  const cleanRefusals = new WeakSet();
  async function mutate(kind, id, action) {
    let entered = false;
    try { return await runMutation(kind, id, () => { entered = true; return action(); }); }
    catch (error) {
      if (!entered && error?.code === 'PHASE_A_WRITER_BUSY') cleanRefusals.add(error);
      throw error;
    }
  }
  const writers = new Map();
  const handles = new Set();
  const bindings = new Map();
  const diagnostics = [];
  const active = new Set();
  let chain = Promise.resolve();
  let stopping = false;
  let retired = false;
  let shutdownPromise;
  const assertAvailable = () => {
    if (retired) refuse('RETIRED');
    if (stopping) refuse('UNLOADING');
  };
  function block(error) {
    diagnostics.push(String(error));
    try { journal.block(String(error)); }
    catch (failure) { diagnostics.push(`journal.block failed: ${String(failure)}`); }
  }
  function schedule(action, { expectedReadMissing = false } = {}) {
    assertAvailable();
    const result = chain.then(action).catch(error => {
      const missing = expectedReadMissing && SessionPersistenceNotFoundError && error instanceof SessionPersistenceNotFoundError;
      if (!cleanRefusals.has(error) && !missing) block(error);
      throw error;
    });
    active.add(result);
    result.then(() => active.delete(result), () => active.delete(result));
    chain = result.catch(() => {});
    return result;
  }
  async function rawClose(handle, id) {
    await mutate('close', id, () => handle.close());
  }
  async function readStored(id) {
    // Deliberately open the read seam even when this provider owns a writer.
    // No private cursor, scanner, or JSONL file manipulation participates.
    const reader = await raw.open(id, 'read');
    const entry = { raw: reader, closed: false };
    handles.add(entry);
    try {
      const slice = await reader.read();
      return { header: reader.header, events: slice.events };
    } finally {
      await rawClose(reader, id);
      entry.closed = true;
      handles.delete(entry);
    }
  }
  async function reconcile(id) {
    const rows = journal.events(id).sort((a, b) => a.seq - b.seq);
    if (!rows.length) return { verified: 0, appended: 0, marked: 0 };
    const operation = journal.binding(id);
    if (!operation?.hostHeader) refuse('HOST_RECEIPT_REQUIRED');
    const stored = await readStored(id); // Missing session rejects. NEVER create.
    if (stored.header.id !== id) refuse('WRONG_STORED_ID');
    if (!isDeepStrictEqual(stored.header, operation.hostHeader)) refuse('HOST_HEADER_CONFLICT');
    const suffix = [];
    for (const row of rows) {
      if (row.sessionId !== id || row.event.seq !== row.seq) refuse('INVALID_JOURNAL_ROW');
      if (row.seq < stored.events.length) {
        if (!isDeepStrictEqual(stored.events[row.seq], row.event)) refuse('CONTENT_CONFLICT');
      } else {
        if (row.seq !== stored.events.length + suffix.length) refuse('MISSING_PREFIX');
        suffix.push(row.event);
      }
    }
    let writer = writers.get(id);
    let temporary;
    let temporaryEntry;
    try {
      if (suffix.length || rows.some(row => !row.flushed)) {
        if (!writer || writer.closed) {
          temporary = await mutate('open-write', id, () => raw.open(id, 'write'));
          temporaryEntry = { raw: temporary, closed: false };
          handles.add(temporaryEntry);
        }
        const target = temporary ?? writer.raw;
        if (suffix.length) {
          await mutate('append', id, () => target.append(suffix));
          await checkpoint('after-rawappend', { sessionId: id, events: suffix });
        }
        // A previous attempt may have appended successfully but failed flush.
        // Reading equal bytes is not a durability barrier; flush before any CAS.
        await mutate('flush', id, () => target.flush());
      }
      // Even already-present rows are verified before the exact hash CAS. A
      // crash after append/before mark is reconciled, not blindly appended again.
      let marked = 0;
      for (const row of rows) {
        if (!row.flushed) {
          await checkpoint('before-mark', { sessionId: id, row });
          journal.markFlushed(id, row.seq, row.hash);
          marked++;
        }
      }
      return { verified: rows.length, appended: suffix.length, marked };
    } finally {
      if (temporary) {
        await rawClose(temporary, id);
        temporaryEntry.closed = true;
        handles.delete(temporaryEntry);
      }
    }
  }
  function wrap(rawHandle) {
    const entry = { raw: rawHandle, closed: false, wrapper: undefined };
    const ensureOpen = () => { if (entry.closed) refuse('HANDLE_CLOSED'); };
    const handle = {
      id: rawHandle.id, header: rawHandle.header, access: rawHandle.access,
      inheritedEventCount: rawHandle.inheritedEventCount,
      read(...args) { return schedule(() => { ensureOpen(); return rawHandle.read(...args); }); },
      append(events, options) {
        const copy = structuredClone([...events]);
        return schedule(async () => {
          ensureOpen();
          if (journal.pendingEvents(handle.id).length) refuse('EXPLICIT_APPEND_WITH_PENDING_LIVE');
          await mutate('append', handle.id, () => rawHandle.append(copy, options));
        });
      },
      flush(options) {
        return schedule(async () => {
          ensureOpen();
          if (handle.access === 'write') await reconcile(handle.id);
          await mutate('flush', handle.id, () => rawHandle.flush(options));
        });
      },
      close() {
        return schedule(async () => {
          if (entry.closed) return;
          if (handle.access === 'write') await reconcile(handle.id);
          await rawClose(rawHandle, handle.id);
          entry.closed = true; handles.delete(entry);
          if (writers.get(handle.id) === entry) writers.delete(handle.id);
          await checkpoint('after-rawclose', { sessionId: handle.id });
          // A subsequent live event can still be accepted through its immutable
          // session binding, even though this raw writer is gone.
        });
      },
      [Symbol.asyncDispose]() { return this.close(); },
    };
    entry.wrapper = handle;
    handles.add(entry);
    if (handle.access === 'write') writers.set(handle.id, entry);
    return handle;
  }
  const backend = {
    identity: Symbol('phase-a-durable-event-provider'),
    create(header, options) {
      return schedule(async () => {
        // Caller owns dispatch/receipt/ACL publication. This facade never
        // manufactures an operation or retries a create after a crash.
        const handle = await mutate('create', header.id, () => raw.create(header, options));
        return wrap(handle);
      });
    },
    open(id, access, options) {
      return schedule(async () => wrap(await (access === 'write'
        ? mutate('open-write', id, () => raw.open(id, access, options))
        : raw.open(id, access, options))), { expectedReadMissing: access === 'read' });
    },
    stat(...args) { return schedule(() => raw.stat(...args)); },
    list(...args) { return schedule(() => raw.list(...args)); },
    flush() { return control.flush(); },
  };
  function install(ctx) {
    ctx.effect(function* () {
      yield () => shutdown();
      yield ctx.on('session/created', session => {
        try {
          const operation = journal.binding(session.id);
          if (!operation) refuse('MISSING_BINDING');
          bindings.set(session.id, { session, operationId: operation.id });
        } catch (error) { block(error); }
      });
      yield ctx.on('session/event', (session, event) => {
        try {
          const binding = bindings.get(session.id);
          const operation = journal.binding(session.id);
          if (!binding || binding.session !== session || binding.operationId !== operation?.id) refuse('STALE_SESSION_BINDING');
          // Synchronous FULL SQLite transaction completes before this observer
          // returns. This remains post-mutation observation of the live Session.
          journal.acceptEvent(operation.id, session.id, event);
          const result = checkpoint('after-journal', { sessionId: session.id, event });
          if (result && typeof result.then === 'function') {
            result.catch(block);
            refuse('AFTER_JOURNAL_CHECKPOINT_MUST_BE_SYNCHRONOUS');
          }
        } catch (error) { block(error); }
      });
      yield ctx.on('session/flush', session => control.flush(session.id));
      yield ctx.on('session/disposed', session => {
        const entry = writers.get(session.id);
        if (entry && !stopping && !retired) entry.wrapper.close().catch(() => {});
      });
    }, 'phase-a durable live capture and handles');
  }
  async function shutdown() {
    if (retired) return;
    if (shutdownPromise) return shutdownPromise;
    stopping = true;
    shutdownPromise = (async () => {
      try {
        await Promise.allSettled([...active]);
        // Durable pending rows survive unload. Close raw public handles without
        // replaying them or clearing journal recoveryRequired/ACL state.
        for (const entry of [...handles]) {
          await rawClose(entry.raw, entry.raw.id);
          entry.closed = true; handles.delete(entry);
          if (writers.get(entry.raw.id) === entry) writers.delete(entry.raw.id);
        }
        retired = true;
      } catch (error) { if (!cleanRefusals.has(error)) block(error); throw error; }
      finally { stopping = false; shutdownPromise = undefined; }
    })();
    return shutdownPromise;
  }
  const control = {
    install, shutdown, diagnostics,
    flush(id) {
      return schedule(async () => {
        const ids = id ? [id] : [...new Set([...journal.pendingEvents().map(row => row.sessionId), ...writers.keys()])];
        const results = [];
        for (const sessionId of ids) {
          results.push(await reconcile(sessionId));
          const entry = writers.get(sessionId);
          if (entry && !entry.closed) await mutate('flush', sessionId, () => entry.raw.flush());
        }
        return results;
      });
    },
    reconcileEvents(id) { return schedule(() => reconcile(id)); },
    get pending() { return journal.pendingEvents().length; },
    get active() { return active.size; },
  };
  return { backend, control };
}

export async function createDurableProviderFixture({
  runtime, dataRoot, journal, checkpoint = () => {}, sessionStore, gate, withMutation,
} = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  const rawContext = new runtime.Context();
  const rawScope = runtime.createScope(rawContext, { id: `durable-raw-${randomUUID()}` });
  const outerContext = new runtime.Context();
  // A standing provider must observe every consumer scope in this independent
  // Context. A tagged createScope here silently excludes AgentLoop's separately
  // tagged per-agent carriers. The Context itself is the disposal boundary; raw
  // JSONL remains in its own independent event Context below.
  const outerOwner = outerContext.plugin({ name: 'phase-a-durable-owner', apply() {} });
  await outerOwner.await();
  const outerScope = { ctx: outerOwner.ctx, dispose: () => outerOwner.dispose() };
  const rawFiber = rawScope.ctx.plugin({ name: runtime.jsonl.name, Config: runtime.jsonl.Config, apply: runtime.jsonl.apply }, { root, compression: 'none', listConcurrency: 3 });
  await rawFiber.await();
  const rawBackend = rawScope.ctx.get('sessionPersistence');
  const { SessionPersistenceNotFoundError } = await import(pathToFileURL(path.join(runtime.root, 'node_modules', '@deepseek-ai', 'dsh-session-persistence', 'lib', 'index.js')).href);
  const { backend, control } = durablePersistenceProvider(rawBackend, journal, { checkpoint, gate, withMutation, SessionPersistenceNotFoundError });
  const facadeFiber = outerScope.ctx.plugin({
    name: 'phase-a-durable-event-persistence',
    apply(ctx) { ctx.provide('sessionPersistence', backend); control.install(ctx); },
  });
  await facadeFiber.await();
  const storeFiber = outerScope.ctx.plugin(sessionStore ?? runtime.SessionStore);
  await storeFiber.await();
  let disposed = false;
  return {
    ctx: outerScope.ctx, rawContext, outerContext, backend, rawBackend, control,
    sessions: outerScope.ctx.get('sessions'), dataRoot: root,
    header(id) { return { version: runtime.session.SESSION_FORMAT_VERSION, id: runtime.session.SessionId(id), createdAt: Date.now(), isSeeded: false }; },
    async dispose() {
      if (disposed) return;
      // Explicit fixture lifecycle, not evidence that direct HMR scope disposal
      // can be vetoed. Consumers must stop publishing before final unload.
      await control.shutdown();
      await storeFiber.dispose(); await facadeFiber.dispose(); await outerScope.dispose();
      await rawFiber.dispose(); await rawScope.dispose();
      disposed = true;
    },
  };
}
