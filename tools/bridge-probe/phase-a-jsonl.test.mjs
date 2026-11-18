// Evidence probes: passing assertions document observed gaps, not A05 acceptance.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertTemporaryDataRoot, createJsonlFixture, loadJsonlRuntime, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';

// Deliberately fail rather than skip when the real installed provider cannot load.
const runtime = await loadJsonlRuntime(runtimeRootArgument());

async function setup(t, options = {}) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-jsonl-'));
  const fixtures = [];
  t.after(async () => {
    for (const fixture of [...fixtures].reverse()) await fixture.dispose();
    const checked = await assertTemporaryDataRoot(dataRoot);
    assert.equal(checked, dataRoot);
    await rm(checked, { recursive: true, force: true });
  });
  const open = async (extra = {}) => {
    const fixture = await createJsonlFixture({ runtime, dataRoot, ...options, ...extra });
    fixtures.push(fixture);
    return fixture;
  };
  return { dataRoot, open, fixture: await open() };
}

async function durable(fixture, id, overrides) {
  const handle = await fixture.backend.create(fixture.header(id, overrides));
  await handle.flush();
  await handle.close();
  const snapshot = await fixture.backend.stat(id);
  assert.ok(snapshot?.location?.path);
  const relative = path.relative(fixture.dataRoot, snapshot.location.path);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  return snapshot;
}

const ids = rows => rows.map(row => row.header.id).sort();

test('installed runtime and public Config/apply composition have reproducible artifacts', async t => {
  const { fixture } = await setup(t);
  assert.equal(runtime.version, '0.2.2-rc.1');
  assert.equal(typeof fixture.ctx.logger.warn, 'function');
  assert.equal(typeof fixture.backend.create, 'function');
  assert.deepEqual(await fixture.backend.list(), []);
  assert.deepEqual(await fixture.query.listSessions(), []);
  assert.deepEqual(fixture.sessions.list(), []);
  assert.equal(fixture.ctx.get('agent'), undefined);
  t.diagnostic(JSON.stringify({ runtimeVersion: runtime.version, artifacts: runtime.artifacts }));
});

test('create is pending until explicit flush; an independent provider sees only durable state', async t => {
  const { fixture, open } = await setup(t);
  const handle = await fixture.backend.create(fixture.header('pending'));
  assert.equal((await fixture.backend.stat('pending')).location, undefined);
  assert.deepEqual(ids(await fixture.backend.list()), ['pending']);
  assert.deepEqual(ids(await fixture.query.listSessions()), ['pending']);
  const independent = await open();
  assert.deepEqual(await independent.backend.list(), []);
  await handle.flush();
  assert.deepEqual(ids(await independent.backend.list()), ['pending']);
  await handle.close();
  assert.deepEqual((await independent.query.readSession('pending')).events, []);
  t.diagnostic('create resolve is not a disk receipt; this test uses an explicit handle.flush barrier.');
});

test('create without append/flush disappears on close rather than becoming durable', async t => {
  const { fixture, open } = await setup(t);
  const handle = await fixture.backend.create(fixture.header('never-durable'));
  await handle.close();
  assert.deepEqual(await fixture.backend.list(), []);
  assert.deepEqual(await (await open()).backend.list(), []);
});

test('real create/open(write)/append/flush survive provider reload and enforce single writer', async t => {
  const { fixture, open, dataRoot } = await setup(t);
  const cwd = path.join(dataRoot, 'worktree');
  await mkdir(cwd);
  await durable(fixture, 'write-roundtrip', { cwd });
  const handle = await fixture.backend.open('write-roundtrip', 'write');
  await assert.rejects(fixture.backend.open('write-roundtrip', 'write'), { name: 'SessionAlreadyOwnedError' });
  await handle.append([
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  await handle.flush();
  await handle.close();
  await fixture.dispose();
  const reloaded = await open();
  const reader = await reloaded.backend.open('write-roundtrip', 'read');
  assert.equal((await reader.read()).events.length, 2);
  await assert.rejects(reader.flush(), { name: 'SessionReadOnlyError' });
  await reader.close();
  assert.equal((await reloaded.query.readSession('write-roundtrip')).events.length, 2);
  assert.deepEqual(ids(await reloaded.backend.list()), ['write-roundtrip']);
  assert.deepEqual(ids(await reloaded.query.listSessions()), ['write-roundtrip']);
});

test('a valid no-cwd persisted header is reachable in list/query and _no-cwd storage', async t => {
  const { fixture, open } = await setup(t);
  const snapshot = await durable(fixture, 'no-cwd');
  assert.equal(snapshot.header.cwd, undefined);
  assert.equal(path.basename(path.dirname(path.dirname(snapshot.location.path))), '_no-cwd');
  await fixture.dispose();
  const reloaded = await open();
  assert.deepEqual(ids(await reloaded.query.listSessions()), ['no-cwd']);
  assert.equal((await reloaded.query.readSession('no-cwd')).session.cwd, undefined);
});

test('malformed JSON header remains physically present while backend and query inventories omit it', async t => {
  const { fixture, open } = await setup(t);
  const snapshot = await durable(fixture, 'bad-header');
  await fixture.dispose();
  await writeFile(snapshot.location.path, '{broken-json\n', 'utf8');
  const reloaded = await open();
  assert.equal(await readFile(snapshot.location.path, 'utf8'), '{broken-json\n');
  assert.deepEqual(await reloaded.backend.list(), []);
  assert.deepEqual(await reloaded.query.listSessions(), []);
  await assert.rejects(reloaded.backend.open('bad-header', 'read'), { name: 'SessionPersistenceCorruptionError' });
  t.diagnostic('GAP: list/query success with [] does not prove a complete inventory of physical artifacts.');
});

test('unknown future format is omitted by list/query but explicit open refuses and identifies the raw log', async t => {
  const { fixture, open } = await setup(t);
  const snapshot = await durable(fixture, 'future-format');
  await fixture.dispose();
  const header = JSON.parse((await readFile(snapshot.location.path, 'utf8')).trim());
  header.version = 999;
  const unknownPath = path.join(path.dirname(snapshot.location.path), 'session.v999.jsonl');
  await writeFile(snapshot.location.path, `${JSON.stringify(header)}\n`, 'utf8');
  await rename(snapshot.location.path, unknownPath);
  const reloaded = await open();
  assert.ok((await readFile(unknownPath, 'utf8')).includes('999'));
  assert.deepEqual(await reloaded.backend.list(), []);
  assert.deepEqual(await reloaded.query.listSessions(), []);
  await assert.rejects(reloaded.backend.open('future-format', 'read'), error => {
    assert.equal(error.name, 'SessionFormatUnsupportedError');
    assert.ok(error.message.includes('999'));
    assert.ok(error.message.includes(unknownPath));
    return true;
  });
  t.diagnostic('GAP: unknown-format artifacts are not an inventory diagnostic in list/query.');
});

test('header-only inventory can include a corrupt required body that query cannot read', async t => {
  const { fixture, open } = await setup(t);
  const snapshot = await durable(fixture, 'bad-body');
  await fixture.dispose();
  const header = await readFile(snapshot.location.path, 'utf8');
  await writeFile(snapshot.location.path, `${header}${JSON.stringify({ type: 'unknown/required', seq: 0, time: 1, data: {} })}\n`, 'utf8');
  const reloaded = await open();
  assert.deepEqual(ids(await reloaded.backend.list()), ['bad-body']);
  assert.deepEqual(ids(await reloaded.query.listSessions()), ['bad-body']);
  await assert.rejects(reloaded.query.readSession('bad-body'));
  t.diagnostic('GAP: listed header presence does not validate a resumable body.');
});

test('official isolate/provide composes raw JSONL with a public facade and custom SessionStore', async t => {
  let listings = 0;
  class ProbeStore extends runtime.SessionStore {}
  const { fixture } = await setup(t, {
    sessionStore: ProbeStore,
    persistenceFacade(raw) {
      return {
        identity: raw.identity,
        create: (...args) => raw.create(...args), open: (...args) => raw.open(...args),
        stat: (...args) => raw.stat(...args), flush: () => raw.flush(),
        list: (...args) => { listings++; return raw.list(...args); },
      };
    },
  });
  assert.ok(fixture.sessions instanceof ProbeStore);
  assert.equal(listings, 0);
  await durable(fixture, 'facade');
  assert.deepEqual(ids(await fixture.query.listSessions()), ['facade']);
  assert.equal(listings, 1);
  assert.deepEqual(ids(await fixture.rawBackend.list()), ['facade']);
  assert.equal(listings, 1);
});

test('real workspace archive persists while archived no-cwd session remains reachable through raw backend and query', async t => {
  const { fixture, open } = await setup(t, { withWorkspace: true });
  await durable(fixture, 'archived');
  await fixture.workspace.archiveSession('archived');
  assert.deepEqual([...fixture.workspace.archivedSessionIds], ['archived']);
  assert.deepEqual(ids(await fixture.backend.list()), ['archived']);
  assert.deepEqual(ids(await fixture.query.listSessions()), ['archived']);
  await fixture.dispose();
  const reloaded = await open();
  assert.deepEqual([...reloaded.workspace.archivedSessionIds], ['archived']);
  assert.deepEqual((await reloaded.query.readSession('archived')).events, []);
  const writer = await reloaded.backend.open('archived', 'write');
  await writer.flush();
  await writer.close();
  t.diagnostic('Archive is workspace state, not a raw JSONL/query authorization boundary; no Agent or pre-step gate was loaded.');
});
