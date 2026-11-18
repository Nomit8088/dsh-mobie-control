// Real installed services in OS-temp roots. No prompt, model, tool or approval.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scanInventoryUnion } from './phase-a-inventory-union.mjs';
import { loadInventoryRuntime, CooperativeInventoryFence } from './phase-a-inventory.mjs';
import { loadControllerRuntime } from './phase-a-controller-fixture.mjs';
import { createControllerOperationFixture } from './phase-a-controller-operation.mjs';
import { createJsonlFixture, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';
import { openAdmissionJournal } from './phase-a-admission-journal.mjs';
import { openWriterGate } from './phase-a-writer-gate.mjs';
import { createDurableProviderFixture, durablePersistenceProvider } from './phase-a-durable-provider.mjs';

const [inventoryRuntime, controllerRuntime] = await Promise.all([
  loadInventoryRuntime(runtimeRootArgument()), loadControllerRuntime(runtimeRootArgument()),
]);
const runtime = { ...controllerRuntime, ...inventoryRuntime };
const codes = result => result.diagnostics.map(row => row.code);
const find = (result, id) => result.records.find(row => row.id === id);
function restricted(result) {
  for (const name of ['complete', 'atomic', 'modeEligible', 'globalParticipantsVerified']) assert.equal(result[name], false, name);
  assert.equal(result.coverage.fullHost, false);
  assert.equal(result.coverage.allJournalOperations, false);
  assert.equal(result.coverage.participantCoverageVerified, false);
  assert.ok(codes(result).includes('EXTERNAL_WRITERS_UNKNOWN'));
  assert.ok(codes(result).includes('JOURNAL_OPERATION_ENUMERATION_UNAVAILABLE'));
}
async function setup(t, { controller = true, workspace = false, durableProvider = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-inventory-union-'));
  const jsonlRoot = path.join(root, 'jsonl');
  let f, journal, gate, query, queryFiber;
  t.after(async () => {
    try { await queryFiber?.dispose(); await f?.dispose(); }
    finally {
      if (!controller) { journal?.close(); gate?.close(); }
      assert.equal(path.dirname(root), path.resolve(tmpdir()));
      assert.ok(path.basename(root).startsWith('dsh-phase-a-inventory-union-'));
      await rm(root, { recursive: true, force: true });
    }
  });
  if (controller) {
    f = await createControllerOperationFixture({ runtime, dataRoot: root });
  } else {
    journal = await openAdmissionJournal(path.join(root, 'admission.sqlite'));
    gate = await openWriterGate(path.join(root, 'writers.sqlite'), { initialize: true });
    if (durableProvider) {
      f = await createDurableProviderFixture({ runtime, dataRoot: jsonlRoot, journal });
      queryFiber = f.ctx.plugin(runtime.SessionQueryEngine);
      await queryFiber.await(); query = f.ctx.get('sessionQuery');
    } else f = await createJsonlFixture({ runtime, dataRoot: jsonlRoot, withWorkspace: workspace });
  }
  const withGate = async (kind, id, action) => {
    if (controller) return f.withGate(kind, id, action);
    const lease = gate.tryAcquire(`${kind}:${id}`);
    if (!lease.acquired) throw new Error('fixture writer busy');
    try { return await action(); } finally { lease.release(); }
  };
  return {
    root, jsonlRoot, get f() { return f; }, get journal() { return controller ? f.journal : journal; }, withGate,
    async scan(options = {}) {
      return scanInventoryUnion({ runtime, dataRoot: jsonlRoot, sessions: f.sessions,
        backend: f.backend, rawBackend: f.rawBackend, query: f.mounted?.query ?? f.query ?? query,
        journal: controller ? f.journal : journal, workspace: f.workspace, withGate, ...options });
    },
    async reboot() {
      assert.equal(controller, false);
      journal.close();
      journal = await openAdmissionJournal(path.join(root, 'admission.sqlite'), { boot: true });
    },
  };
}
async function durable(f, id) {
  const handle = await f.rawBackend.create(f.header(id));
  await handle.flush(); await handle.close();
  return f.rawBackend.stat(id);
}
function begin(journal, id, candidate) {
  journal.beginOperation(id, { owner: 'alice', loginId: 'L1', expectedRevision: journal.state().revision, input: { fixture: id } });
  if (candidate) journal.dispatch(id, candidate);
}

test('same real controller journal/live/query/raw/physical chain reports pending event lag without claiming a snapshot', async t => {
  const holder = await setup(t);
  const { f } = holder;
  const created = await f.execute('create-one', 'create', { sessionId: 'union-live' });
  const id = created.call.result.sessionId;
  const session = f.sessions.get(id);
  session.append('turn/start', { turn: 1 }); session.append('turn/end', { turn: 1 });
  const beforeBytes = await readFile((await f.rawBackend.stat(id)).location.path);
  const result = await holder.scan({ operationIds: ['create-one'],
    participants: [{ name: 'controller-operation-fixture', writers: ['create', 'fork', 'flush'] }] });
  restricted(result);
  assert.equal(find(result, id).journal.binding.id, 'create-one');
  assert.equal(find(result, id).journal.events.length, 2);
  assert.equal(find(result, id).physicalArtifacts[0].eventCount, 0);
  assert.equal(find(result, id).live.eventCount, 2);
  assert.equal(result.journalPending.length, 2);
  assert.ok(codes(result).includes('JOURNAL_PENDING_EVENTS'));
  assert.equal(find(result, id).sources.live, true);
  assert.equal(find(result, id).sources.query, true);
  assert.equal(find(result, id).sources.physical, true);
  assert.deepEqual(await readFile((await f.rawBackend.stat(id)).location.path), beforeBytes);
  await f.sessions.flush(session);
  const flushed = await holder.scan({ operationIds: ['create-one'] });
  assert.equal(flushed.journalPending.length, 0);
  assert.equal(find(flushed, id).physicalArtifacts[0].eventCount, 2);
  assert.equal(find(flushed, id).journal.binding.id, 'create-one');
  restricted(flushed);
  assert.deepEqual(f.mounted.forbiddenCalls, []);
  t.diagnostic(JSON.stringify({ version: runtime.version, catalogArtifact: runtime.catalogArtifact,
    artifacts: controllerRuntime.artifacts, boundary: result.boundary }));
});

test('direct public durable provider joins accepted pending events and a live physical prefix', async t => {
  const holder = await setup(t, { controller: false, durableProvider: true });
  const { f, journal } = holder;
  begin(journal, 'direct-create', 'direct-live');
  const session = f.sessions.prepare('direct-live');
  const handle = await f.backend.create(session.header);
  await handle.flush();
  const reader = await f.rawBackend.open(session.id, 'read');
  journal.recordHost('direct-create', reader.header); await reader.close();
  journal.commitPublication('direct-create');
  const detach = f.sessions.enter(session); f.sessions.announce(session);
  try {
    session.append('turn/start', { turn: 1 }); session.append('turn/end', { turn: 1 });
    const result = await holder.scan({ operationIds: ['direct-create'] });
    restricted(result);
    assert.equal(result.journalPending.length, 2);
    assert.equal(find(result, 'direct-live').liveAheadOfPhysicalCount, 2);
    assert.equal(find(result, 'direct-live').unaccountedLiveEventCount, 0);
    assert.ok(codes(result).includes('LIVE_AHEAD_OF_PHYSICAL'));
    assert.equal(codes(result).includes('LIVE_EVENTS_UNACCOUNTED'), false);
    assert.ok(codes(result).includes('HEADER_RUNTIME_DEFAULT_DIFFERENCE'));
    await f.sessions.flush(session);
    assert.equal((await holder.scan()).journalPending.length, 0);
  } finally { detach(); await handle.close(); }
});

test('explicit tagged unlinked durable observer misses real live events and union diagnoses the gap', async t => {
  const holder = await setup(t, { controller: false });
  const { f, journal } = holder;
  const tagged = runtime.createScope(f.ctx, { id: 'explicit-unlinked-observer' });
  const { control } = durablePersistenceProvider(f.rawBackend, journal);
  control.install(tagged.ctx);
  const session = f.sessions.create('outside-tagged-observer');
  try {
    session.append('turn/start', { turn: 1 }); session.append('turn/end', { turn: 1 });
    assert.deepEqual(journal.events(session.id), []);
    assert.deepEqual(control.diagnostics, []);
    const result = await holder.scan();
    restricted(result);
    assert.equal(find(result, session.id).unaccountedLiveEventCount, 2);
    assert.ok(codes(result).includes('LIVE_EVENTS_UNACCOUNTED'));
    assert.ok(codes(result).includes('LIVE_WITHOUT_PERSISTENCE'));
  } finally { await control.shutdown(); await tagged.dispose(); }
});

test('real pending raw handle is logically visible but absent from physical scan; scan does not materialize it', async t => {
  const holder = await setup(t);
  const handle = await holder.f.rawBackend.create(holder.f.header('raw-pending'));
  try {
    const result = await holder.scan();
    restricted(result);
    assert.equal(find(result, 'raw-pending').pendingOnly, true);
    assert.equal(find(result, 'raw-pending').sources.query, true);
    assert.deepEqual(find(result, 'raw-pending').physicalArtifacts, []);
    assert.ok(codes(result).includes('PENDING_WITHOUT_PHYSICAL'));
    assert.equal((await holder.f.rawBackend.stat('raw-pending')).location, undefined);
  } finally { await handle.close(); }
});

test('public real SessionStore can contain live-only session outside persistence lifecycle', async t => {
  const holder = await setup(t, { controller: false });
  holder.f.sessions.create('live-only');
  const result = await holder.scan();
  restricted(result);
  assert.ok(codes(result).includes('LIVE_WITHOUT_PERSISTENCE'));
  assert.equal(find(result, 'live-only').query.persisted, false);
  assert.equal(find(result, 'live-only').query.live, true);
  assert.equal(await holder.f.rawBackend.stat('live-only'), undefined);
});

test('valid no-cwd physical orphan is retained without inventing journal ownership', async t => {
  const holder = await setup(t, { controller: false });
  await durable(holder.f, 'unbound');
  const result = await holder.scan();
  restricted(result);
  assert.ok(codes(result).includes('UNBOUND_PHYSICAL_ARTIFACT'));
  assert.equal(find(result, 'unbound').journal.binding, null);
  assert.equal(find(result, 'unbound').physicalArtifacts[0].header.cwd, undefined);
  assert.ok(find(result, 'unbound').physicalArtifacts[0].path.startsWith('_no-cwd/'));
});

test('bad header, future format and bad required body remain explicit physical diagnostics even when list omits files', async t => {
  const holder = await setup(t, { controller: false });
  const { f, jsonlRoot } = holder;
  const bad = await durable(f, 'bad-header');
  const future = await durable(f, 'future-format');
  const body = await durable(f, 'bad-body');
  await writeFile(bad.location.path, '{broken-json\n');
  const header = JSON.parse((await readFile(future.location.path, 'utf8')).trim());
  header.version = 999;
  await writeFile(future.location.path, `${JSON.stringify(header)}\n`);
  await writeFile(body.location.path, `${await readFile(body.location.path, 'utf8')}{"type":"unknown-required","seq":0,"time":1,"data":{}}\n`);
  const result = await holder.scan();
  restricted(result);
  for (const code of ['BAD_HEADER', 'UNSUPPORTED_FORMAT', 'BAD_BODY', 'PHYSICAL_NOT_LOGICALLY_LISTED']) assert.ok(codes(result).includes(code), code);
  assert.equal(result.observations.after.raw.value.some(row => row.header.id === 'future-format'), false);
  assert.equal(find(result, 'future-format').physicalArtifacts[0].valid, false);
  assert.ok(result.physical.scans[1].entries.some(row => row.path.includes('bad-header/session.v4.jsonl')));
  assert.equal(result.physical.root, jsonlRoot);
});

test('same journal exposes journal-only candidate and boot unknown, and cannot enumerate an unsupplied intent', async t => {
  const holder = await setup(t, { controller: false });
  begin(holder.journal, 'hidden-intent');
  begin(holder.journal, 'journal-candidate', 'missing-host');
  const partial = await holder.scan();
  restricted(partial);
  assert.deepEqual(partial.operations, []);
  assert.equal(find(partial, 'missing-host'), undefined);
  await holder.reboot();
  const result = await holder.scan({ operationIds: ['hidden-intent', 'journal-candidate', 'absent-id'] });
  restricted(result);
  for (const code of ['BOOT_OR_RECOVERY_BLOCKED', 'OPERATION_UNKNOWN', 'OPERATION_WITHOUT_CANDIDATE', 'OPERATION_NOT_FOUND', 'JOURNAL_WITHOUT_HOST_OBSERVATION']) assert.ok(codes(result).includes(code), code);
  assert.equal(find(result, 'missing-host').journal.binding.status, 'unknown');
  assert.equal(await holder.f.rawBackend.stat('missing-host'), undefined);
});

test('real WorkspaceRegistry archive survives reload and stays query/raw reachable; archive orphan retained', async t => {
  const holder = await setup(t, { controller: false, workspace: true });
  const archived = await durable(holder.f, 'real-archived');
  await holder.f.workspace.archiveSession('real-archived');
  const first = await holder.scan();
  restricted(first);
  assert.equal(first.coverage.workspace, 'installed-public-registry');
  assert.ok(codes(first).includes('ARCHIVED_STILL_REACHABLE'));
  assert.deepEqual((await holder.f.query.readSession('real-archived')).events, []);
  const reader = await holder.f.rawBackend.open('real-archived', 'read');
  await reader.close();
  // Reopen a second real isolated provider/domain to verify persisted archive state.
  const second = await createJsonlFixture({ runtime, dataRoot: holder.jsonlRoot, withWorkspace: true });
  try {
    assert.ok([...second.workspace.archivedSessionIds].includes('real-archived'));
    const reloaded = await holder.scan({ sessions: second.sessions, backend: second.backend,
      rawBackend: second.rawBackend, query: second.query, workspace: second.workspace });
    assert.ok(codes(reloaded).includes('ARCHIVED_STILL_REACHABLE'));
  } finally { await second.dispose(); }
  const physicalPath = path.resolve(archived.location.path);
  assert.ok(physicalPath.startsWith(`${path.resolve(holder.jsonlRoot)}${path.sep}`));
  await rm(physicalPath);
  const orphan = await holder.scan();
  assert.ok(codes(orphan).includes('ARCHIVE_ORPHAN'));
  assert.equal(find(orphan, 'real-archived').sources.archived, true);
  assert.ok(codes(orphan).includes('UNKNOWN_FILE')); // Workspace domain files are not silently treated as JSONL.
});

test('controller substitute workspace is never reported as actual archive coverage', async t => {
  const holder = await setup(t);
  const fake = { archivedSessionIds: ['invented-archive'] };
  const result = await holder.scan({ workspace: fake });
  restricted(result);
  assert.equal(result.coverage.workspace, 'unverified/unavailable');
  assert.ok(codes(result).includes('WORKSPACE_NOT_VERIFIED'));
  assert.equal(find(result, 'invented-archive'), undefined);
});

test('same gate file is held for all observations; another participant is busy and gate/fence release on throw', async t => {
  const holder = await setup(t);
  const competitor = await openWriterGate(holder.f.writerGate.file);
  const fence = new CooperativeInventoryFence();
  try {
    await assert.rejects(holder.scan({ fence, onCheckpoint(name) {
      if (name === 'after-sources') {
        assert.deepEqual(competitor.tryAcquire('competing-writer'), { acquired: false, reason: 'busy' });
        assert.equal(fence.state().phase, 'fenced');
        throw new Error('checkpoint failure');
      }
    } }), /checkpoint failure/);
    assert.equal(fence.state().phase, 'open');
    const released = competitor.tryAcquire('released'); assert.equal(released.acquired, true); released.release();
  } finally { competitor.close(); }
});

test('raw provider bypass under held gate/fence changes source observations and is diagnosed', async t => {
  const holder = await setup(t);
  const result = await holder.scan({ async onCheckpoint(name) {
    if (name === 'after-sources') await durable(holder.f, 'raw-bypass');
  } });
  restricted(result);
  assert.ok(codes(result).includes('SOURCES_CHANGED'));
  assert.ok(find(result, 'raw-bypass').sources.physical);
  assert.equal(holder.journal.binding('raw-bypass'), null);
});

test('raw write after final observation is missed despite stable sources and physical scans; flags stay false', async t => {
  const holder = await setup(t);
  const result = await holder.scan({ async onCheckpoint(name) {
    if (name === 'before-return') await durable(holder.f, 'after-observation');
  } });
  restricted(result);
  assert.equal(result.sourceObservedStable, true);
  assert.equal(result.physical.observedStable, true);
  assert.equal(find(result, 'after-observation'), undefined);
  assert.ok(await holder.f.rawBackend.stat('after-observation'));
});

test('source refusal, missing gate and record budgets remain explicit; no success substitution', async t => {
  const holder = await setup(t, { controller: false });
  await durable(holder.f, 'one'); await durable(holder.f, 'two');
  const result = await holder.scan({ query: { async listSessions() { throw new Error('explicit query fault injection'); } },
    withGate: undefined, maxRecords: 1 });
  restricted(result);
  assert.equal(result.coverage.sources.query, false);
  assert.equal(result.coverage.sources.raw, false);
  assert.ok(codes(result).includes('SOURCE_UNAVAILABLE'));
  assert.ok(result.diagnostics.some(row => row.detail.includes('explicit query fault injection')));
  assert.ok(result.diagnostics.some(row => row.detail.includes('source record budget')));
  assert.ok(codes(result).includes('GATE_NOT_SUPPLIED'));
  assert.ok(codes(result).includes('UNION_RECORD_BUDGET_EXCEEDED'));
});
