// A05 integration experiment only. Initial revision 7 is a fixture assumption;
// no complete host inventory or initial production mode activation is implied.
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';
import { openAdmissionJournal } from './phase-a-admission-journal.mjs';
import { createDurableProviderFixture } from './phase-a-durable-provider.mjs';
import { openWriterGate } from './phase-a-writer-gate.mjs';
import { CooperativeInventoryFence, scanPhysicalInventory } from './phase-a-inventory.mjs';

const refuse = reason => { throw new Error(`PHASE_A_INTEGRATED_${reason}`); };
export async function createIntegratedFixture({ runtime, dataRoot, boot = false, checkpoint = () => {} } = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  await mkdir(root, { recursive: true });
  const journal = await openAdmissionJournal(path.join(root, 'admission.sqlite'), { boot });
  let writerGate;
  let provider;
  const gateScope = new AsyncLocalStorage();
  const handles = new Set();
  const detachers = new Set();
  let disposed = false;
  async function withGate(kind, id, action) {
    if (disposed) refuse('CLOSED');
    const inherited = gateScope.getStore();
    if (inherited?.held) return action();
    const lease = writerGate.tryAcquire(`${kind}:${id}`);
    if (!lease.acquired) throw Object.assign(new Error('PHASE_A_INTEGRATED_WRITER_BUSY'), { code: 'PHASE_A_WRITER_BUSY' });
    const context = { held: true };
    try { return await gateScope.run(context, action); }
    finally { context.held = false; lease.release(); }
  }
  const assertPublication = sessionId => {
    const op = journal.binding(sessionId);
    const access = journal.access(sessionId);
    const state = journal.state();
    if (state.recoveryRequired || op?.status !== 'admission_committed' || !access || access.owner !== op.owner || state.revision !== op.expectedRevision) refuse('PUBLICATION_BLOCKED');
  };
  try {
    writerGate = await openWriterGate(path.join(root, 'writer.sqlite'), { initialize: true });
    class PublicationGuard extends runtime.SessionStore {
      enter(session) { assertPublication(session.id); return super.enter(session); }
      announce(session) { assertPublication(session.id); return super.announce(session); }
    }
    provider = await createDurableProviderFixture({
      runtime, dataRoot: path.join(root, 'jsonl'), journal, checkpoint,
      sessionStore: PublicationGuard, gate: withGate,
    });
    return {
      ...provider, journal, writerGate, dataRoot: root, withGate,
      async createCandidate(id, sessionId, { owner = 'alice', loginId = 'L1', expectedRevision = journal.state().revision, input = { kind: 'create', sessionId }, failCommit = false } = {}) {
        const admitted = journal.beginOperation(id, { owner, loginId, expectedRevision, input });
        if (admitted.reused) return { reused: true, operation: admitted.operation };
        await checkpoint('after-intent', id);
        return withGate('candidate', sessionId, async () => {
          let handle;
          let detach;
          try {
            // prepare alone publishes nothing. A real live collision cannot be
            // turned into permission to overwrite another session's ACL.
            const session = provider.sessions.prepare(sessionId);
            journal.dispatch(id, session.id);
            await checkpoint('after-dispatch', id);
            handle = await provider.backend.create(session.header);
            handles.add(handle);
            await checkpoint('after-create', id);
            await handle.flush();
            // JSONL's public restore normalizes omitted defaults (for example
            // delegationDepth=0). Receipt the persisted public read header,
            // rather than guessing equivalence from create's in-memory header.
            const reader = await provider.rawBackend.open(session.id, 'read');
            try { journal.recordHost(id, reader.header); }
            finally { await reader.close(); }
            await checkpoint('after-receipt', id);
            journal.commitPublication(id, { fail: failCommit });
            await checkpoint('after-admission-commit', id);
            detach = provider.sessions.enter(session);
            provider.sessions.announce(session);
            detachers.add(detach);
            return { reused: false, session, handle, operation: journal.operation(id) };
          } catch (error) {
            detach?.();
            journal.markUnknown(id, String(error));
            try { await handle?.close(); } finally { if (handle) handles.delete(handle); }
            throw error;
          }
        });
      },
      flush(sessionId) { return withGate('live-flush', sessionId, () => provider.control.flush(sessionId)); },
      reconcileEvents(sessionId) { return withGate('event-reconcile', sessionId, () => provider.control.reconcileEvents(sessionId)); },
      async inspectModeEligibility() {
        return withGate('inventory', '*', async () => {
          const fence = new CooperativeInventoryFence();
          const physical = await fence.withFence(lease => scanPhysicalInventory({
            runtime, dataRoot: path.join(root, 'jsonl'), backend: provider.rawBackend, fence, lease,
          }));
          return {
            ...physical,
            liveSessionIds: provider.sessions.list().map(session => session.id),
            pendingEventCount: journal.pendingEvents().length,
            recoveryRequired: journal.state().recoveryRequired,
            // The process gate does not register all desktop/CLI/import writers,
            // nor provide archive/memory atomic enumeration. Never upgrade it.
            modeEligible: false,
          };
        });
      },
      async disposeAll() {
        if (disposed) return;
        const errors = [];
        // Teardown preserves accepted pending rows. It must not manufacture a
        // successful reconciliation after a test deliberately injected failure.
        try { await provider.control.shutdown(); } catch (error) { errors.push(error); }
        for (const detach of detachers) try { detach(); } catch (error) { errors.push(error); }
        try { await provider.dispose(); } catch (error) { errors.push(error); }
        try { writerGate.close(); } catch (error) { errors.push(error); }
        try { journal.close(); } catch (error) { errors.push(error); }
        disposed = true;
        if (errors.length) throw new AggregateError(errors, 'Integrated fixture cleanup failed');
      },
    };
  } catch (error) {
    try { await provider?.dispose(); } finally { try { writerGate?.close(); } finally { journal.close(); } }
    throw error;
  }
}
