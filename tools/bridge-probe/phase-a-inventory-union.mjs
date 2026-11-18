// Diagnostic union only: observations across public services are not a Host snapshot.
// No flush, repair, ACL publication, replay, or mode transition is performed here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';
import { CooperativeInventoryFence, scanPhysicalInventory } from './phase-a-inventory.mjs';

const copy = value => structuredClone(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const errorText = error => `${error?.code ?? error?.name}: ${error?.message}`;
const byId = (a, b) => a.header.id.localeCompare(b.header.id);
const persisted = row => ({ header: copy(row.header), formatStatus: row.formatStatus,
  eventCount: row.eventCount, sizeBytes: row.sizeBytes, location: copy(row.location) });

/**
 * runtime must include the public format catalog (loadInventoryRuntime). dataRoot
 * is the actual JSONL root, not the operation-journal directory. withGate is the
 * caller's existing (kind,id,action) gate: every source and the physical scan run
 * within that one invocation and one local fence lease. Neither callback identity
 * nor caller-declared participants proves that other writers use this boundary.
 *
 * operationIds is deliberately a caller-known subset: journal has no public all-
 * operations enumeration. workspace is marked installed only for an actual
 * runtime WorkspaceRegistry instance, never the controller fixture's substitute.
 * complete/atomic/modeEligible/globalParticipantsVerified are ALWAYS false.
 */
export async function scanInventoryUnion({ runtime, dataRoot, sessions, backend,
  rawBackend = backend, query, journal, operationIds = [], workspace, withGate,
  fence = new CooperativeInventoryFence(), participants = [], onCheckpoint = async () => {},
  physicalOptions = {}, maxRecords = 10000 } = {}) {
  assert.equal(runtime?.version, '0.2.2-rc.1');
  assert.equal(runtime?.catalog?.currentVersion, 4);
  const root = await assertTemporaryDataRoot(dataRoot);
  assert.ok(Number.isSafeInteger(maxRecords) && maxRecords > 0);
  assert.ok(Array.isArray(operationIds) && operationIds.every(id => typeof id === 'string' && id.length));
  assert.ok(Array.isArray(participants));
  const declaredParticipants = copy(participants);
  const diagnostics = [];
  const add = (code, detail, sessionId, source) => diagnostics.push({ code, detail, sessionId, source });
  add('EXTERNAL_WRITERS_UNKNOWN', 'Desktop, CLI, import, raw references, other profiles/processes and namespace writers are not proven participants.');
  add('JOURNAL_OPERATION_ENUMERATION_UNAVAILABLE', 'Only supplied operationIds and globally enumerated pending events are observed; flushed-only historical operations may be absent.');
  add('OTHER_STORAGE_DOMAINS_UNKNOWN', 'No complete storage-root/profile/archive-domain discovery or filesystem snapshot exists.');
  add('EVENT_CONTENT_NOT_COMPARED', 'Live, journal and physical sequence/count coverage is diagnostic only; this union does not prove per-sequence content equality.');
  if (!withGate) add('GATE_NOT_SUPPLIED', 'Only an in-process explicit cooperating-writer fence was used.');
  if (declaredParticipants.length) add('PARTICIPANT_DECLARATIONS_NOT_PROOF', 'Participant names and writer scopes are caller declarations for fixtures, not verified all-Host coverage.');
  const installedWorkspace = Boolean(workspace && runtime.workspace?.WorkspaceRegistry
    && workspace instanceof runtime.workspace.WorkspaceRegistry);
  if (!installedWorkspace) add(workspace ? 'WORKSPACE_NOT_VERIFIED' : 'WORKSPACE_UNAVAILABLE',
    'Archive IDs are not taken from a fixture or unknown workspace service.');

  async function source(name, read, fallback, pass) {
    try {
      const value = await read();
      if (Array.isArray(value) && value.length > maxRecords) throw new Error(`source record budget ${maxRecords} exceeded`);
      return { available: true, value };
    } catch (error) {
      add('SOURCE_UNAVAILABLE', errorText(error), undefined, `${name}:${pass}`);
      return { available: false, value: fallback };
    }
  }
  async function observe(pass) {
    const live = await source('live', () => sessions.list().map(session => ({ header: copy(session.header),
      eventCount: session.snapshotEvents().length, lastSeq: session.snapshotEvents().at(-1)?.seq ?? null })).sort(byId), [], pass);
    const persistence = await source('persistence', async () => (await backend.list()).map(persisted).sort(byId), [], pass);
    const raw = await source('raw', async () => (await rawBackend.list()).map(persisted).sort(byId), [], pass);
    const logicalQuery = await source('query', async () => (await query.listSessions()).map(row => copy(row)).sort(byId), [], pass);
    const journalState = await source('journal.state', () => copy(journal.state()), null, pass);
    const pending = await source('journal.pending', () => copy(journal.pendingEvents()), [], pass);
    const operations = await source('journal.operations', () => [...new Set(operationIds)].sort().map(id => ({ id, operation: copy(journal.operation(id)) })), [], pass);
    const archived = installedWorkspace
      ? await source('workspace.archive', () => [...workspace.archivedSessionIds].sort(), [], pass)
      : { available: false, value: [] };
    return { live, persistence, raw, query: logicalQuery, journalState, pending, operations, archived };
  }
  async function inspect(lease) {
    const before = await observe('before');
    await onCheckpoint('after-sources', { before });
    const physical = await scanPhysicalInventory({ ...physicalOptions, runtime, dataRoot: root, backend: rawBackend, fence, lease });
    await onCheckpoint('after-physical', { physical });
    const after = await observe('after');
    const sourceObservedStable = digest(before) === digest(after);
    if (!sourceObservedStable) add('SOURCES_CHANGED', 'Public source observations differ across the physical scan; neither pass is atomic.');
    await onCheckpoint('after-final-sources', { before, after, physical });
    for (const diagnostic of physical.diagnostics) diagnostics.push({ ...diagnostic, source: 'physical' });
    if (after.journalState.value?.recoveryRequired) add('BOOT_OR_RECOVERY_BLOCKED', 'Journal requires recovery; observations grant no replay or publication permit.');
    const records = new Map();
    const record = (id, sourceName) => {
      if (typeof id !== 'string' || id.length === 0) { add('INVALID_SOURCE_ID', 'A source returned an invalid ID.', undefined, sourceName); return; }
      let row = records.get(id);
      if (!row) {
        if (records.size >= maxRecords) { add('UNION_RECORD_BUDGET_EXCEEDED', `limit ${maxRecords}; remaining source IDs were not joined`, id, sourceName); return; }
        row = { id, sources: {}, physicalArtifacts: [], journal: null };
        records.set(id, row);
      }
      row.sources[sourceName] = true;
      return row;
    };
    for (const key of ['live', 'persistence', 'raw', 'query']) for (const entry of after[key].value) {
      const row = record(entry.header?.id, key);
      if (row) row[key] = entry;
    }
    for (const artifact of physical.artifacts) {
      if (artifact.id === undefined) continue; // Unidentified files remain in the full physical manifest and diagnostics.
      const row = record(artifact.id, 'physical');
      if (row) row.physicalArtifacts.push(artifact);
    }
    for (const pending of after.pending.value) {
      const row = record(pending.sessionId, 'journalPending');
      if (row) (row.pendingEvents ??= []).push(pending);
    }
    for (const entry of after.operations.value) {
      if (!entry.operation) { add('OPERATION_NOT_FOUND', 'Caller-supplied operation ID has no record.', undefined, entry.id); continue; }
      const operation = entry.operation;
      if (operation.status === 'unknown') add('OPERATION_UNKNOWN', 'Original operation remains unknown and must not be replayed.', operation.sessionId ?? undefined, operation.id);
      if (operation.sessionId) {
        const row = record(operation.sessionId, 'journalCandidate');
        if (row) (row.operations ??= []).push(operation);
      } else add('OPERATION_WITHOUT_CANDIDATE', `Observed operation status ${operation.status} has no candidate ID.`, undefined, operation.id);
    }
    for (const id of after.archived.value) record(id, 'archived');
    for (const row of records.values()) {
      const evidence = await source('journal.session', () => ({ binding: copy(journal.binding(row.id)),
        events: copy(journal.events(row.id)) }), null, `join:${row.id}`);
      row.journal = evidence.value;
      if (row.journal?.binding) row.sources.journalBinding = true;
      const materialized = row.physicalArtifacts.some(artifact => artifact.valid);
      const rawPending = row.raw && row.raw.location === undefined;
      row.pendingOnly = Boolean(rawPending && !materialized);
      if (row.pendingOnly) add('PENDING_WITHOUT_PHYSICAL', 'Public raw persistence sees an unmaterialized pending session; physical files alone omit it.', row.id);
      if (row.sources.live && !row.sources.raw && !row.sources.persistence && !row.sources.physical)
        add('LIVE_WITHOUT_PERSISTENCE', 'Live SessionStore entry has no observed persisted or physical counterpart.', row.id);
      if (row.sources.physical && !row.sources.raw) add('PHYSICAL_NOT_LOGICALLY_LISTED', 'Physical artifact identity is absent from public raw list.', row.id);
      if (row.sources.physical && !row.sources.journalBinding) add('UNBOUND_PHYSICAL_ARTIFACT', 'No public journal binding was observed for this physical identity; ownership is not inferred.', row.id);
      if (row.sources.journalPending) add('JOURNAL_PENDING_EVENTS', `${row.pendingEvents.length} durable accepted events remain unmarked as flushed.`, row.id);
      if (row.live) {
        const physicalCount = row.physicalArtifacts.length === 1 && row.physicalArtifacts[0].valid
          ? row.physicalArtifacts[0].eventCount : 0;
        const ahead = Math.max(0, row.live.eventCount - physicalCount);
        const journalSuffix = new Set((row.journal?.events ?? []).filter(event => event.seq >= physicalCount
          && event.seq < row.live.eventCount).map(event => event.seq));
        row.liveAheadOfPhysicalCount = ahead;
        row.unaccountedLiveEventCount = Math.max(0, ahead - journalSuffix.size);
        if (ahead) add('LIVE_AHEAD_OF_PHYSICAL', `${ahead} live events are beyond the single validated physical prefix.`, row.id);
        if (row.unaccountedLiveEventCount) add('LIVE_EVENTS_UNACCOUNTED', `${row.unaccountedLiveEventCount} live events have no observed physical prefix or journal sequence evidence; event contents are not compared by this union.`, row.id);
      }
      if (row.sources.journalBinding && !row.sources.raw && !row.sources.live && !row.sources.physical)
        add('JOURNAL_WITHOUT_HOST_OBSERVATION', 'Binding/candidate evidence has no observed live, raw, or physical counterpart.', row.id);
      if (row.sources.archived && (row.sources.raw || row.sources.query))
        add('ARCHIVED_STILL_REACHABLE', 'Real workspace archive ID remains publicly listed by raw persistence or query; archive is not an access boundary.', row.id);
      if (row.sources.archived && !row.sources.raw && !row.sources.live && !row.sources.physical)
        add('ARCHIVE_ORPHAN', 'Real workspace archive ID has no observed Host session counterpart.', row.id);
      const headers = [row.live?.header, row.raw?.header, row.persistence?.header, row.query?.header,
        row.journal?.binding?.hostHeader, ...row.physicalArtifacts.map(artifact => artifact.header)].filter(Boolean);
      if (headers.some(header => !isDeepStrictEqual(header, headers[0]))) {
        // This is the one observed released-v4 read default; never normalize
        // identity/cwd/createdAt/version or discard unknown header fields.
        const readDefault = header => header.delegationDepth === undefined ? { ...header, delegationDepth: 0 } : header;
        const onlyKnownDefault = headers.every(header => isDeepStrictEqual(readDefault(header), readDefault(headers[0])));
        add(onlyKnownDefault ? 'HEADER_RUNTIME_DEFAULT_DIFFERENCE' : 'HEADER_MISMATCH', onlyKnownDefault
          ? 'Released-v4 persisted read adds delegationDepth=0 while the live header omits it; both original observations are retained.'
          : 'Observed source headers disagree beyond the known released-v4 read default; no source is used to overwrite another.', row.id);
      }
      row.archivedReachability = row.sources.archived ? { rawListed: Boolean(row.sources.raw), queryListed: Boolean(row.sources.query), writeProbed: false } : null;
    }
    // Journal can accept events independently of this gate. Observe it again after
    // per-ID joins to expose some races, while retaining the explicit non-atomic limit.
    const finalJournal = await source('journal.final', () => ({ state: copy(journal.state()), pending: copy(journal.pendingEvents()) }), null, 'final');
    if (finalJournal.available && !isDeepStrictEqual(finalJournal.value,
      { state: after.journalState.value, pending: after.pending.value })) add('JOURNAL_CHANGED_DURING_JOIN', 'State or pending-event set changed during the union join.');
    fence.assertLease(lease);
    await onCheckpoint('before-return', { records, physical });
    return {
      runtimeVersion: runtime.version, root, complete: false, atomic: false, modeEligible: false,
      globalParticipantsVerified: false, externalWriters: 'unknown/unfenced',
      boundary: 'diagnostic union of explicit public fixture sources and physical observations',
      coverage: { gateRequested: Boolean(withGate), localFenceUsed: true, declaredParticipants,
        participantCoverageVerified: false, fullHost: false, allStorageDomains: false,
        allJournalOperations: false, workspace: installedWorkspace ? 'installed-public-registry' : 'unverified/unavailable',
        sources: Object.fromEntries(Object.entries(after).map(([key, value]) => [key, value.available])) },
      records: [...records.values()].sort((a, b) => a.id.localeCompare(b.id)),
      operations: after.operations.value, journalPending: after.pending.value, journalState: after.journalState.value,
      physical, sourceObservedStable, observations: { before, after, finalJournal }, diagnostics,
      limitations: [
        'No physical/logical/journal/live/archive union proves global completeness, atomicity, ownership, or mode eligibility.',
        'The public journal cannot enumerate all historical operations; only supplied IDs, observed session bindings and pending events are joined.',
        'Gate callbacks and participant declarations do not verify that desktop/CLI/import/raw/other-profile processes participate.',
        'Synchronous live event capture and raw filesystem/provider writers may bypass the supplied gate and local fence.',
        'Read-only source calls are sequential observations, not one transaction; a writer after the final observation can be missed.',
        'Archive observation uses only an actual public WorkspaceRegistry; underlying domain files and other roots remain unknown.',
        'Public list APIs allocate their result before record budgets apply; unsupported physical formats and budgets remain explicit diagnostics.',
      ],
    };
  }
  const run = () => fence.withFence(inspect);
  return withGate ? withGate('inventory-union', 'diagnostic', run) : run();
}
