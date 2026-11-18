// Stage A isolated experiment. No product route or running profile is changed.
import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { openAdmissionJournal } from './phase-a-admission-journal.mjs';
import { createDurableProviderFixture } from './phase-a-durable-provider.mjs';
import { openWriterGate } from './phase-a-writer-gate.mjs';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';
import { mountControllerRuntime } from './phase-a-controller-fixture.mjs';

function refuse(code) { throw Object.assign(new Error(code), { code }); }

function requestSnapshot(method, request) {
  if (!request || ![Object.prototype, null].includes(Object.getPrototypeOf(request))) refuse('PHASE_A_CONTROLLER_REQUEST_INVALID');
  const allowed = method === 'create' ? ['workspaceId', 'cwd', 'sessionId', 'agentPreset'] : ['sessionId', 'atSeq', 'allowMigration'];
  const copy = {};
  for (const key of Reflect.ownKeys(request)) {
    const descriptor = Object.getOwnPropertyDescriptor(request, key);
    if (!allowed.includes(key) || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) refuse('PHASE_A_CONTROLLER_REQUEST_INVALID');
    const value = descriptor.value;
    if (key === 'atSeq' ? !Number.isSafeInteger(value) || value < 0 : key === 'allowMigration' ? typeof value !== 'boolean' : typeof value !== 'string' || !value.length || value.length > 4096) refuse('PHASE_A_CONTROLLER_REQUEST_INVALID');
    Object.defineProperty(copy, key, { value, enumerable: true });
  }
  if (method === 'fork' && !Object.hasOwn(copy, 'sessionId')) refuse('PHASE_A_CONTROLLER_REQUEST_INVALID');
  return Object.freeze(copy);
}

export async function createControllerOperationFixture({ runtime, dataRoot, boot = false, checkpoint = () => {}, onSetup, workspaceRegistry, compose } = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  await mkdir(root, { recursive: true });
  const journal = await openAdmissionJournal(path.join(root, 'admission.sqlite'), { boot });
  let writerGate, results, base, mounted;
  const operationContext = new AsyncLocalStorage();
  const gateContext = new AsyncLocalStorage();
  const rawWriters = new Map();
  const result = id => {
    const row = results.prepare('SELECT * FROM calls WHERE id=?').get(id);
    return row ? { operationId: row.id, status: row.status, method: row.method,
      result: row.result === null ? null : JSON.parse(row.result),
      error: row.error === null ? null : JSON.parse(row.error) } : null;
  };
  const update = (id, status, value = null, error = null) => {
    results.prepare('UPDATE calls SET status=?,result=?,error=? WHERE id=?')
      .run(status, value === null ? null : JSON.stringify(value), error === null ? null : JSON.stringify(error), id);
  };
  async function withGate(kind, id, action) {
    if (gateContext.getStore()?.held) return action();
    const lease = writerGate.tryAcquire(`${kind}:${id}`);
    if (!lease.acquired) refuse('PHASE_A_WRITER_BUSY');
    const scope = { held: true };
    try { return await gateContext.run(scope, action); }
    finally { scope.held = false; lease.release(); }
  }
  function authorizeExisting(sessionId) {
    const current = operationContext.getStore();
    const access = current ? journal.accountAccess(sessionId, current) : null;
    if (!current || !access || journal.state().recoveryRequired)
      refuse('PHASE_A_CONTROLLER_EXISTING_ACL_DENIED');
    // Existing admission belongs to its original operation. Never rebind it.
    return journal.binding(sessionId);
  }
  function publication(sessionId) {
    const current = operationContext.getStore();
    if (!current || journal.state().recoveryRequired) refuse('PHASE_A_CONTROLLER_NO_PUBLICATION_PERMIT');
    const binding = journal.binding(sessionId);
    if (binding?.id === current.id) {
      if (binding.status === 'host_recorded') journal.commitPublication(current.id);
      const latest = journal.binding(sessionId);
      if (latest?.status !== 'admission_committed') refuse('PHASE_A_CONTROLLER_ADMISSION_REQUIRED');
    }
    authorizeExisting(sessionId);
    if (journal.state().revision !== current.expectedRevision) refuse('PHASE_A_CONTROLLER_REVISION_CHANGED');
    checkpoint('before-publication', { operationId: current.id, sessionId });
  }
  class CoordinatedSessions extends runtime.SessionStore {
    enter(session) { publication(session.id); return super.enter(session); }
    announce(session, action) { publication(session.id); return super.announce(session, action); }
  }
  async function persistenceGate(kind, id, action) {
    return withGate(kind, id, async () => {
      if (kind === 'create') {
        const current = operationContext.getStore();
        if (!current) refuse('PHASE_A_CONTROLLER_UNCORRELATED_CREATE');
        journal.dispatch(current.id, id);
        checkpoint('after-dispatch', { operationId: current.id, sessionId: id });
        const handle = await action();
        rawWriters.set(id, handle);
        // Seeded headers cannot be read as complete records before the inherited
        // prefix/end-seed marker exists. Real AgentLoop appends it next.
        if (handle.header.isSeeded) return handle;
        try {
          await handle.flush();
          // Public restored header includes runtime defaults; record that exact view.
          const reader = await base.rawBackend.open(id, 'read');
          try { journal.recordHost(current.id, reader.header); }
          finally { await reader.close(); }
          checkpoint('after-receipt', { operationId: current.id, sessionId: id });
          return handle;
        } catch (error) {
          await handle.close(); rawWriters.delete(id); throw error;
        }
      }
      if (kind === 'open-write') {
        if (operationContext.getStore()?.evidenceOnly) {
          if (!journal.binding(id)?.hostHeader) refuse('PHASE_A_CONTROLLER_HOST_RECEIPT_REQUIRED');
        } else authorizeExisting(id);
        const handle = await action(); rawWriters.set(id, handle); return handle;
      }
      const value = await action();
      // Real AgentLoop's fork seed append is awaited, but not explicitly flushed.
      // The public facade must make that accepted prefix durable before enter.
      if (kind === 'append' && rawWriters.has(id)) {
        await rawWriters.get(id).flush();
        const binding = journal.binding(id);
        if (binding?.status === 'dispatched') {
          const reader = await base.rawBackend.open(id, 'read');
          try { journal.recordHost(binding.id, reader.header); }
          finally { await reader.close(); }
          checkpoint('after-receipt', { operationId: binding.id, sessionId: id });
        }
      }
      if (kind === 'close') rawWriters.delete(id);
      return value;
    });
  }
  async function dispose() {
    const errors = [];
    for (const close of [() => mounted?.dispose(), () => base?.control.shutdown(), () => base?.dispose(),
      () => results?.close(), () => writerGate?.close(), () => journal.close()]) {
      try { await close(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'controller operation fixture cleanup');
  }
  try {
    writerGate = await openWriterGate(path.join(root, 'writers.sqlite'), { initialize: true });
    results = new DatabaseSync(path.join(root, 'host-results.sqlite'));
    results.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0; CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY,method TEXT NOT NULL,status TEXT NOT NULL,result TEXT,error TEXT)');
    if (boot) results.exec("UPDATE calls SET status='unknown' WHERE status IN ('intent','dispatched')");
    const composition = { runtime, dataRoot: path.join(root, 'jsonl'), workspacePath: path.join(root, 'workspace'), journal,
      sessionStore: CoordinatedSessions, gate: persistenceGate, checkpoint, workspaceRegistry,
      onSetup, agentAdmission: agent => publication(agent.id) };
    if (compose) {
      // The explicit loader experiment provides the SAME journal and permits to
      // formally loaded providers. It must not alias an already mounted host.
      ({ base, mounted } = await compose(composition));
      if (!base?.rawBackend || !base?.control || !base?.sessions || !mounted?.controller) refuse('PHASE_A_CONTROLLER_COMPOSITION_INVALID');
    } else {
      base = await createDurableProviderFixture(composition);
      mounted = await mountControllerRuntime(base, composition);
    }
    async function execute(id, method, request, { owner = 'alice', loginId = 'L1', expectedRevision = journal.state().revision } = {}) {
      if (!['create', 'fork'].includes(method)) refuse('PHASE_A_CONTROLLER_METHOD_INVALID');
      request = requestSnapshot(method, request);
      // Original-ID lookup still requires a currently valid login. Caller identity
      // is a trusted fixture input; a production Principal verifier is not wired.
      journal.assertLogin(loginId);
      const begin = journal.beginOperation(id, { owner, loginId, expectedRevision, input: { method, request } });
      const previous = result(id);
      if (begin.reused) return { reused: true, call: previous, admission: begin.operation };
      results.prepare("INSERT INTO calls(id,method,status) VALUES(?,?,'intent')").run(id, method);
      checkpoint('after-intent', { operationId: id });
      const context = { id, owner, loginId, expectedRevision };
      try {
        return await operationContext.run(context, () => withGate(method, id, async () => {
          // A named existing object may be reused without any create/enter call.
          // Check its ACL before the real controller observes or resumes it.
          const reference = method === 'fork' ? request.sessionId : request.sessionId;
          if (reference) {
            const existing = await base.rawBackend.stat(reference);
            if (existing || base.sessions.get(reference)) authorizeExisting(reference);
          }
          update(id, 'dispatched');
          checkpoint('before-host-call', { operationId: id });
          const value = await mounted.controller[method](request);
          checkpoint('after-host-return', { operationId: id, result: value });
          authorizeExisting(value.sessionId);
          if (journal.state().revision !== expectedRevision) refuse('PHASE_A_CONTROLLER_REVISION_CHANGED');
          update(id, 'completed', value);
          checkpoint('after-result-commit', { operationId: id, result: value });
          return { reused: false, call: result(id), admission: journal.operation(id) };
        }));
      } catch (error) {
        const failure = { name: error.name, code: error.code ?? 'unknown', message: error.message,
          details: error.details ?? null };
        // A durable final result survives a later notification/checkpoint error.
        // Generic failures can hide a completed host side effect: retain unknown.
        if (result(id)?.status !== 'completed') update(id, error.isDSHRemoteError ? 'failed' : 'unknown', null, failure);
        journal.markUnknown(id, error.message);
        throw error;
      }
    }
    return { ...base, mounted, journal, writerGate, execute, result, withGate,
      reconcileEvents: id => operationContext.run({ id: journal.binding(id)?.id,
        owner: journal.binding(id)?.owner, evidenceOnly: true, expectedRevision: journal.state().revision }, () => base.control.reconcileEvents(id)),
      dispose, dataRoot: root };
  } catch (error) { try { await dispose(); } catch {} throw error; }
}
