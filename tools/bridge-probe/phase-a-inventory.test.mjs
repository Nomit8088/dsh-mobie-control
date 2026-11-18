// Real installed data/codec tests; fault injection is explicitly labeled.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { zstdCompressSync } from 'node:zlib';
import test from 'node:test';
import { createJsonlFixture, runtimeRootArgument, assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';
import { CooperativeInventoryFence, loadInventoryRuntime, scanPhysicalInventory } from './phase-a-inventory.mjs';

const runtime = await loadInventoryRuntime(runtimeRootArgument());
const codes = report => new Set(report.diagnostics.map(diagnostic => diagnostic.code));
const ids = report => report.artifacts.map(artifact => artifact.id).sort();
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
async function setup(t, options = {}) {
  const dataRoot = await fs.mkdtemp(path.join(tmpdir(), 'dsh-phase-a-inventory-'));
  const fixture = await createJsonlFixture({ runtime, dataRoot, ...options });
  t.after(async () => {
    await fixture.dispose();
    assert.equal(await assertTemporaryDataRoot(dataRoot), dataRoot);
    await fs.rm(dataRoot, { recursive: true, force: true });
  });
  const fence = new CooperativeInventoryFence();
  return { fixture, fence, scan: extra => scanPhysicalInventory({
    runtime, dataRoot, backend: fixture.rawBackend, fence, ...extra,
  }) };
}
async function durable(fixture, id, overrides) {
  const handle = await fixture.rawBackend.create(fixture.header(id, overrides));
  await handle.flush();
  await handle.close();
  const stat = await fixture.rawBackend.stat(id);
  assert.ok(path.relative(fixture.dataRoot, stat.location.path) && !path.relative(fixture.dataRoot, stat.location.path).startsWith('..'));
  return stat.location.path;
}
function assertGlobalLimits(report) {
  assert.equal(report.complete, false);
  assert.equal(report.atomic, false);
  assert.equal(report.externalWriters, 'unfenced');
}

test('native strict physical scan validates all actual uncompressed v4 files including no-cwd and real cwd', { timeout: 5000 }, async t => {
  const { fixture, scan } = await setup(t);
  const noCwd = await durable(fixture, 'no-cwd');
  const cwd = path.join(fixture.dataRoot, 'worktree');
  // cwd need not be created to encode a valid absolute header; creating arbitrary
  // workspace content under the JSONL root would correctly block this scanner.
  const withCwd = await durable(fixture, 'with-cwd', { cwd });
  const before = await Promise.all([noCwd, withCwd].map(file => fs.readFile(file)));
  const report = await scan();
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.cooperativeComplete, true);
  assert.equal(report.observedStable, true);
  assert.deepEqual(ids(report), ['no-cwd', 'with-cwd']);
  assert.deepEqual(report.artifacts.map(artifact => artifact.eventCount), [0, 0]);
  assertGlobalLimits(report);
  assert.deepEqual(await Promise.all([noCwd, withCwd].map(file => fs.readFile(file))), before);
  t.diagnostic(JSON.stringify({ node: process.version, runtime: runtime.version, catalog: runtime.catalogArtifact,
    complete: report.complete, cooperativeComplete: report.cooperativeComplete, atomic: report.atomic }));
});

test('pending create can be physically absent: cooperative completeness does not enumerate memory or the host', async t => {
  const { fixture, scan } = await setup(t);
  const pending = await fixture.rawBackend.create(fixture.header('only-pending'));
  try {
    assert.equal((await fixture.rawBackend.list()).length, 1);
    const report = await scan();
    assert.deepEqual(report.artifacts, []);
    assert.deepEqual(report.diagnostics, []);
    assert.equal(report.cooperativeComplete, true);
    assertGlobalLimits(report);
    assert.ok(report.limitations.some(limit => limit.includes('Pending create handles')));
    assert.equal((await fixture.rawBackend.stat('only-pending')).location, undefined);
    t.diagnostic('Empty physical manifest excludes the real pending handle; cooperativeComplete is not host/pending completeness.');
  } finally { await pending.close(); }
});

test('unfenced scanning reports observations but cannot set cooperative completeness', async t => {
  const { scan } = await setup(t);
  const report = await scan({ fence: undefined });
  assert.ok(codes(report).has('FENCE_REQUIRED'));
  assert.equal(report.cooperativeComplete, false);
  assertGlobalLimits(report);
});

test('bad header and future generation omitted by logical list are explicit physical diagnostics', async t => {
  const { fixture, scan } = await setup(t);
  const bad = await durable(fixture, 'bad-header');
  const future = await durable(fixture, 'future');
  const physical = JSON.parse((await fs.readFile(future, 'utf8')).trim());
  physical.version = 999;
  await fs.writeFile(bad, '{broken-json\n');
  await fs.writeFile(future, `${JSON.stringify(physical)}\n`);
  const unknown = path.join(path.dirname(future), 'session.v999.jsonl');
  await fs.rename(future, unknown);
  assert.deepEqual(await fixture.rawBackend.list(), []);
  const report = await scan();
  assert.ok(codes(report).has('BAD_HEADER'));
  assert.ok(codes(report).has('UNSUPPORTED_GENERATION'));
  assert.ok(codes(report).has('UNSUPPORTED_FORMAT'));
  assert.equal(report.scans[1].entries.filter(entry => entry.type === 'file').length, 2);
  assert.equal(report.cooperativeComplete, false);
  assertGlobalLimits(report);
});

test('valid physical header with invalid required event is blocked by the public current-format catalog', async t => {
  const { fixture, scan } = await setup(t);
  const file = await durable(fixture, 'bad-body');
  await fs.appendFile(file, `${JSON.stringify({ type: 'unknown/required', seq: 0, time: 1, data: {} })}\n`);
  assert.equal((await fixture.rawBackend.list()).length, 1);
  const report = await scan();
  assert.ok(codes(report).has('BAD_BODY'));
  assert.equal(report.artifacts[0].valid, false);
  assert.equal(report.cooperativeComplete, false);
});

test('real write batches round-trip through the strict physical decoder', async t => {
  const { fixture, scan } = await setup(t);
  await durable(fixture, 'body-ok');
  const writer = await fixture.rawBackend.open('body-ok', 'write');
  await writer.append([
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  await writer.flush();
  await writer.close();
  const report = await scan();
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.artifacts[0].eventCount, 2);
  assert.equal(report.cooperativeComplete, true);
});

test('torn records, malformed header shape, and invalid UTF8 are explicit strict failures', async t => {
  const { fixture, scan } = await setup(t);
  const torn = await durable(fixture, 'torn');
  await fs.appendFile(torn, '{unterminated');
  const shape = await durable(fixture, 'shape');
  await fs.writeFile(shape, '{}\n');
  const utf8 = await durable(fixture, 'utf8');
  await fs.writeFile(utf8, Buffer.from([0xff, 10]));
  const report = await scan();
  assert.ok(codes(report).has('TORN_OR_UNTERMINATED_RECORD'));
  assert.ok(codes(report).has('BAD_HEADER'));
  assert.ok(codes(report).has('INVALID_UTF8'));
  assert.equal(report.cooperativeComplete, false);
});

test('two physical files with one ID cannot be hidden by per-ID backend selection', async t => {
  const { fixture, scan } = await setup(t);
  const first = await durable(fixture, 'duplicate');
  const directory = path.join(fixture.dataRoot, '--another-project--', 'duplicate');
  await fs.mkdir(directory, { recursive: true });
  await fs.copyFile(first, path.join(directory, 'session.v4.jsonl'));
  const report = await scan();
  assert.ok(codes(report).has('DUPLICATE_ID'));
  assert.equal(report.artifacts.filter(artifact => artifact.id === 'duplicate').length, 2);
  assert.equal(report.cooperativeComplete, false);
});

test('compressed, historical, temp, unknown auxiliary, and misplaced files all block rather than disappear', async t => {
  const { fixture, scan } = await setup(t);
  const original = await durable(fixture, 'mixed');
  const contents = await fs.readFile(original);
  await fs.writeFile(`${original}.zst`, zstdCompressSync(contents));
  await fs.writeFile(path.join(path.dirname(original), 'session.v3.jsonl'), contents);
  await fs.writeFile(`${original}.tmp`, contents);
  await fs.writeFile(path.join(fixture.dataRoot, 'import.json'), '{}');
  await fs.writeFile(path.join(fixture.dataRoot, 'session.v4.jsonl'), contents);
  const report = await scan();
  for (const code of ['UNSUPPORTED_COMPRESSION', 'UNSUPPORTED_GENERATION', 'FILENAME_HEADER_MISMATCH', 'UNKNOWN_FILE', 'UNSUPPORTED_LAYOUT']) {
    assert.ok(codes(report).has(code), code);
  }
  assert.equal(report.scans[1].entries.filter(entry => entry.type === 'file').length, 6);
  assert.equal(report.cooperativeComplete, false);
});

test('real workspace domain files remain explicit unsupported auxiliaries', async t => {
  const { fixture, scan } = await setup(t, { withWorkspace: true });
  await durable(fixture, 'archive');
  await fixture.workspace.archiveSession('archive');
  const report = await scan();
  assert.ok(codes(report).has('UNKNOWN_FILE'));
  assert.ok(report.scans[1].entries.some(entry => entry.path.startsWith('.fixture-workspace/') && entry.type === 'file'));
  assert.deepEqual(ids(report), ['archive']);
  assert.equal(report.cooperativeComplete, false);
  t.diagnostic('Raw workspace-domain/archive reconciliation is not supported; every auxiliary file blocks.');
});

test('actual junction is not traversed and actual hardlink aliases are diagnosed', async t => {
  const { fixture, scan } = await setup(t);
  const file = await durable(fixture, 'links');
  const outside = await fs.mkdtemp(path.join(tmpdir(), 'dsh-phase-a-inventory-link-target-'));
  t.after(async () => {
    assert.equal(await assertTemporaryDataRoot(outside), outside);
    await fs.rm(outside, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(outside, 'must-not-be-read.txt'), 'outside-sentinel');
  await fs.symlink(outside, path.join(fixture.dataRoot, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.link(file, path.join(path.dirname(file), 'hardlink-alias'));
  const report = await scan();
  assert.ok(codes(report).has('LINK_NOT_FOLLOWED'));
  assert.ok(codes(report).has('HARDLINK_OR_MULTI_LINK'));
  assert.equal(report.scans[1].entries.some(entry => entry.path.includes('must-not-be-read')), false);
  assert.equal(report.cooperativeComplete, false);
});

test('read EACCES fault injection stays diagnostic and cannot masquerade as a complete native scan', async t => {
  const { fixture, scan } = await setup(t);
  const file = await durable(fixture, 'denied');
  const io = { ...fs, async open(candidate, ...args) {
    if (candidate === file) throw Object.assign(new Error('injected read access denial'), { code: 'EACCES' });
    return fs.open(candidate, ...args);
  } };
  const report = await scan({ io });
  assert.ok(codes(report).has('UNREADABLE_FILE'));
  assert.ok(codes(report).has('INJECTED_IO'));
  assert.ok(report.diagnostics.some(diagnostic => diagnostic.detail.includes('EACCES')));
  assert.equal(report.cooperativeComplete, false);
  t.diagnostic('EACCES is explicit IO fault injection, not a Windows ACL-denial experiment.');
});

test('entry, file-byte, total-byte and depth budgets fail closed', async t => {
  const { fixture, scan } = await setup(t);
  await durable(fixture, 'budget');
  for (const [limits, code] of [
    [{ maxEntries: 2 }, 'ENTRY_BUDGET_EXCEEDED'],
    [{ maxFileBytes: 1 }, 'FILE_BUDGET_EXCEEDED'],
    [{ maxTotalBytes: 1 }, 'READ_BUDGET_EXCEEDED'],
    [{ maxDepth: 1 }, 'DEPTH_BUDGET_EXCEEDED'],
  ]) {
    const report = await scan({ limits });
    assert.ok(codes(report).has(code), code);
    assert.equal(report.cooperativeComplete, false);
  }
});

test('cooperating fence drains an actual admitted write and refuses new writers while scanning', { timeout: 5000 }, async t => {
  const { fixture, fence, scan } = await setup(t);
  const release = deferred();
  const writing = fence.runWriter(async () => {
    await release.promise;
    await durable(fixture, 'admitted');
  });
  const scanning = scan({ onCheckpoint: async (stage, { pass }) => {
    if (stage === 'after-scan' && pass === 1) {
      assert.deepEqual(fence.state(), { phase: 'fenced', active: 0 });
      await assert.rejects(fence.runWriter(() => durable(fixture, 'denied')), /INVENTORY_WRITER_FENCED/);
    }
  } });
  try {
    assert.deepEqual(fence.state(), { phase: 'draining', active: 1 });
    await assert.rejects(fence.runWriter(() => durable(fixture, 'late')), /INVENTORY_WRITER_FENCED/);
  } finally { release.resolve(); }
  await writing;
  const report = await scanning;
  assert.deepEqual(ids(report), ['admitted']);
  assert.equal(report.cooperativeComplete, true);
  assertGlobalLimits(report);
  assert.deepEqual(fence.state(), { phase: 'open', active: 0 });
});

test('raw JSONL write bypassing local fence between scans is detected as changed', async t => {
  const { fixture, scan } = await setup(t);
  await durable(fixture, 'before');
  const report = await scan({ onCheckpoint: async (stage, { pass }) => {
    if (stage === 'after-scan' && pass === 1) await durable(fixture, 'raw-bypass');
  } });
  assert.ok(codes(report).has('CHANGED_BETWEEN_SCANS'));
  assert.equal(report.observedStable, false);
  assert.equal(report.cooperativeComplete, false);
  assertGlobalLimits(report);
});

test('equal scans do not establish global completeness: raw writer can bypass after final observation', async t => {
  const { fixture, scan } = await setup(t);
  await durable(fixture, 'observed');
  const report = await scan({ onCheckpoint: async (stage, { pass }) => {
    if (stage === 'after-scan' && pass === 2) await durable(fixture, 'after-observation');
  } });
  assert.equal(report.observedStable, true);
  assert.deepEqual(ids(report), ['observed']);
  assert.deepEqual((await fixture.rawBackend.list()).map(row => row.header.id).sort(), ['after-observation', 'observed']);
  assertGlobalLimits(report);
  t.diagnostic(`Local cooperative observation only: cooperativeComplete=${report.cooperativeComplete}; complete=false despite matching scans and a later bypass.`);
});

test('native disappearance during file read is explicit and fence is released on callback failure', async t => {
  const { fixture, fence, scan } = await setup(t);
  const file = await durable(fixture, 'disappears');
  let removed = false;
  const report = await scan({ onCheckpoint: async stage => {
    if (stage === 'before-file-read' && !removed) { removed = true; await fs.unlink(file); }
  } });
  assert.ok(codes(report).has('UNREADABLE_FILE'));
  assert.ok(codes(report).has('CHANGED_BETWEEN_SCANS'));
  assert.equal(report.cooperativeComplete, false);
  await assert.rejects(scan({ onCheckpoint() { throw new Error('INJECTED_CHECKPOINT_FAILURE'); } }), /INJECTED_CHECKPOINT_FAILURE/);
  assert.deepEqual(fence.state(), { phase: 'open', active: 0 });
});
