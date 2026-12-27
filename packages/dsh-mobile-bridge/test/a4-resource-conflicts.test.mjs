// A4: side-effect-free conflict view of the host resource ledger for discovery and before bind.
// Temp directories and synthetic probes only. No real DSH, account or service.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { TaskResourceClaims } from '../lib/task-resource-claims.js';
import { assembleSyntheticTaskResourceClaims } from '../lib/task-resource-adapter.js';
import { idle } from './task-resource-claims.fixture.mjs';
import { createDsh, makeFence, makeTree } from './task-resource-adapter.fixture.mjs';
import { afterTaskHandles } from './fixtures/task-environment.mjs';

const directoryLink = (source, target) => symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'a4-claims-')));
  const db = join(root, 'claims.sqlite');
  const stores = [];
  const probeCalls = [];
  const counted = (claim, phase) => { probeCalls.push(phase); return idle(claim, phase); };
  const open = (probe = counted) => {
    const store = new TaskResourceClaims(db, 'host', probe);
    stores.push(store);
    return store;
  };
  afterTaskHandles(t, () => {
    for (const store of stores) { try { store.close(); } catch { /* closed by the test */ } }
    assert.equal(dirname(root), realpathSync(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  });
  const a = join(root, 'tree'), b = join(root, 'tree-two'), env = join(root, '.env');
  mkdirSync(a);
  mkdirSync(b);
  writeFileSync(env, 'synthetic');
  return { root, a, b, env, db, open, probeCalls };
}

const dir = path => ({ kind: 'directory', path });
const request = (run, ...resources) => ({ owner: `owner-${run}`, taskId: `task-${run}`, ownerRunId: run, resources });
const fileHash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
function acquire(store, value) {
  const result = store.acquire(value);
  assert.equal(result.state, 'acquired', JSON.stringify(result));
  return result.claim;
}

test('A4 conflicts() reports symlinks, parent symlinks, nested and case aliases of a held directory', t => {
  const { root, a, b, open } = setup(t);
  const holder = open(), viewer = open();
  const link = join(root, 'tree-link'), parentLink = join(root, 'root-link'), sub = join(a, 'sub');
  directoryLink(a, link);
  directoryLink(root, parentLink);
  mkdirSync(sub);
  acquire(holder, request('one', dir(a)));
  // A case alias exists only on a case-insensitive file system; elsewhere it is another, missing path.
  const caseAlias = existsSync(join(root, 'TREE')) ? [join(root, 'TREE')] : [];
  t.diagnostic(`case alias checked: ${caseAlias.length === 1}`);
  // A macOS firmlink reaches the same object under another canonical path; only the file identity matches it.
  const firm = join('/System/Volumes/Data', a);
  const firmAlias = process.platform === 'darwin' && existsSync(firm) && realpathSync.native(firm) !== a ? [firm, join(firm, 'sub')] : [];
  t.diagnostic(`firmlink alias checked: ${firmAlias.length > 0}`);
  for (const path of [a, link, join(parentLink, 'tree'), sub, root, ...caseAlias, ...firmAlias]) {
    assert.deepEqual(viewer.conflicts([dir(path)]), { state: 'conflict', kind: 'directory' }, path);
  }
  assert.deepEqual(viewer.conflicts([dir(b)]), { state: 'clear' });
});

test('A4 conflicts() reports shared resources across different directories, by role and identity', t => {
  const { root, a, b, env, open } = setup(t);
  const holder = open(), viewer = open();
  const link = join(root, 'env-link');
  const envLink = process.platform === 'win32' ? join(link, '.env') : link;
  if (process.platform === 'win32') directoryLink(root, link);
  else symlinkSync(env, link);
  acquire(holder, request('one', dir(a), { kind: 'service', id: 'Shared-DB' }, { kind: 'port', port: 23456 },
    { kind: 'environment', path: env }));
  assert.deepEqual(viewer.conflicts([dir(b), { kind: 'service', id: 'shared-db' }]), { state: 'conflict', kind: 'service' });
  assert.deepEqual(viewer.conflicts([dir(b), { kind: 'port', port: 23456 }]), { state: 'conflict', kind: 'port' });
  assert.deepEqual(viewer.conflicts([dir(b), { kind: 'databaseFile', path: envLink }]), { state: 'conflict', kind: 'databaseFile' });
  // Same id under another kind, and another port, do not overlap (same rule as acquire).
  assert.deepEqual(viewer.conflicts([dir(b), { kind: 'database', id: 'shared-db' }, { kind: 'port', port: 23457 }]), { state: 'clear' });
});

test('A4 conflicts() writes nothing, calls no probe and answers while another process holds the write lock', t => {
  const { a, b, db, open, probeCalls } = setup(t);
  const holder = open(), viewer = open();
  const claim = acquire(holder, request('one', dir(a)));
  const before = { probes: probeCalls.length, bytes: fileHash(db), active: viewer.active() };
  for (let i = 0; i < 5; i++) {
    assert.equal(viewer.conflicts([dir(a)]).state, 'conflict');
    assert.equal(viewer.conflicts([dir(b)]).state, 'clear');
  }
  assert.deepEqual({ probes: probeCalls.length, bytes: fileHash(db), active: viewer.active() }, before);
  // A writer in the middle of BEGIN IMMEDIATE does not block or change the read-only view.
  const writer = new DatabaseSync(db);
  t.after(() => writer.close());
  writer.exec('BEGIN IMMEDIATE');
  assert.equal(viewer.conflicts([dir(a)]).state, 'conflict');
  assert.deepEqual(viewer.acquire(request('two', dir(b))), { state: 'paused', reason: 'storage' }, 'acquire needs the write lock');
  writer.exec('ROLLBACK');
  assert.equal(holder.release(claim).state, 'released');
  assert.deepEqual(viewer.conflicts([dir(a)]), { state: 'clear' });
});

test('A4 conflicts() never reports clear for an unknown inventory or an unreadable ledger', t => {
  const { root, a, b, db, open } = setup(t);
  const holder = open(), viewer = open();
  acquire(holder, request('one', dir(a)));
  for (const resources of [[], [dir('relative/path')], [dir(join(root, 'missing'))], [{ kind: 'port', port: 0 }],
    [{ kind: 'service', id: 'bad id' }], [{ kind: 'nope' }], undefined]) {
    assert.deepEqual(viewer.conflicts(resources), { state: 'unknown', reason: 'inventory' }, JSON.stringify(resources));
  }
  // A held directory replaced on disk no longer matches its recorded identity.
  const moved = join(root, 'tree-moved');
  renameSync(a, moved);
  mkdirSync(a);
  assert.deepEqual(viewer.conflicts([dir(b)]), { state: 'unknown', reason: 'storage' });
  rmSync(a, { recursive: true });
  renameSync(moved, a);
  assert.equal(viewer.conflicts([dir(a)]).state, 'conflict');
  // Tampered row.
  const raw = new DatabaseSync(db);
  raw.exec(`UPDATE task_resource_claims SET digest='0'`);
  raw.close();
  assert.deepEqual(viewer.conflicts([dir(b)]), { state: 'unknown', reason: 'storage' });
  viewer.close();
  assert.deepEqual(viewer.conflicts([dir(b)]), { state: 'unknown', reason: 'storage' }, 'closed ledger');
});

test('A4 conflicts() agrees with acquire for every candidate, but only acquire excludes a later claim', t => {
  const { root, a, b, env, open } = setup(t);
  const holder = open(), other = open();
  const link = join(root, 'tree-link');
  directoryLink(a, link);
  const held = acquire(holder, request('one', dir(a), { kind: 'database', id: 'db1' }));
  const candidates = [
    [dir(link)], [dir(join(a, '.'))], [dir(b)], [dir(b), { kind: 'database', id: 'DB1' }],
    [dir(b), { kind: 'environment', path: env }], [dir(root)],
  ];
  for (const [i, resources] of candidates.entries()) {
    const view = other.conflicts(resources);
    const result = other.acquire(request(`c${i}`, ...resources));
    if (view.state === 'conflict') assert.deepEqual(result, { state: 'waiting', reason: 'claim', kind: view.kind }, `candidate ${i}`);
    else {
      assert.deepEqual(view, { state: 'clear' }, `candidate ${i}`);
      assert.equal(result.state, 'acquired', `candidate ${i}`);
      assert.equal(other.release(result.claim).state, 'released');
    }
  }
  // A clear answer is stale once another writer acquires: the later acquire, not the view, refuses.
  assert.deepEqual(other.conflicts([dir(b)]), { state: 'clear' });
  const raced = acquire(holder, request('race', dir(b)));
  assert.deepEqual(other.acquire(request('late', dir(b))), { state: 'waiting', reason: 'claim', kind: 'directory' });
  assert.deepEqual(holder.active().map(c => c.claimId).sort(), [held.claimId, raced.claimId].sort());
});

test('A4 conflicts() sees a claim taken by another process on the same host ledger', async t => {
  const { a, b, db, open } = setup(t);
  const viewer = open();
  const child = fork(new URL('./task-resource-claims.fixture.mjs', import.meta.url), [db], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  t.after(() => child.kill());
  assert.equal((await once(child, 'message'))[0], 'ready');
  child.send(request('remote', dir(a)));
  assert.equal((await once(child, 'message'))[0].state, 'acquired');
  assert.deepEqual(viewer.conflicts([dir(a)]), { state: 'conflict', kind: 'directory' });
  assert.deepEqual(viewer.conflicts([dir(b)]), { state: 'clear' });
  child.kill();
  await once(child, 'exit');
  // A dead holder releases nothing.
  assert.deepEqual(viewer.conflicts([dir(a)]), { state: 'conflict', kind: 'directory' });
});

test('A4 assembled conflicts(target) maps workspaces without sessions and never calls the fence', t => {
  const tree = makeTree(t, { withGit: false });
  const alias = join(tree.root, 'repo-alias');
  directoryLink(tree.wt1, alias);
  const map = { version: 1, workspaces: {
    ws_1: { revision: 1, directory: tree.wt1, shared: [] },
    ws_alias: { revision: 1, directory: alias, shared: [] },
    ws_2: { revision: 1, directory: tree.wt2, shared: [{ kind: 'service', id: 'svc' }] },
    ws_other: { revision: 1, directory: tree.other, shared: [{ kind: 'service', id: 'SVC' }] },
    ws_moved: { revision: 1, directory: tree.other, shared: [] },
  } };
  const dsh = createDsh({ ws_1: tree.wt1, ws_alias: alias, ws_2: tree.wt2, ws_other: tree.other, ws_moved: tree.wt2, ws_unmapped: tree.root });
  const fence = makeFence();
  let currentMap = map;
  const adapter = assembleSyntheticTaskResourceClaims({
    assembly: 'synthetic-test', ledgerPath: tree.ledgerPath, machineId: 'mac-synthetic', map: () => currentMap, fence: fence.fence,
    host: dsh.host, agents: () => dsh.agentRegistry,
    workspaceRegistry: () => dsh.workspaceRegistry, observers: [{ worktree: () => 'clean', run: () => 'notStarted' }],
  });
  t.after(() => adapter.close());
  const view = ws => adapter.resourceClaims.conflicts({ hostId: 'h', workspaceId: ws });
  for (const ws of ['ws_1', 'ws_alias', 'ws_2', 'ws_other']) assert.deepEqual(view(ws), { state: 'clear' }, ws);
  // The map and the DSH workspace path disagree, or the workspace is unmapped: unknown, not clear.
  assert.deepEqual(view('ws_moved'), { state: 'unknown', reason: 'inventory' });
  assert.deepEqual(view('ws_unmapped'), { state: 'unknown', reason: 'inventory' });
  dsh.addSession('ws_1', 's1');
  dsh.addSession('ws_2', 's2');
  const one = adapter.resourceClaims.resourcesFor({}, { hostId: 'h', workspaceId: 'ws_1', sessionId: 's1' });
  assert.equal(adapter.ledger.acquire({ owner: 'o', taskId: 't', ownerRunId: 'r1', resources: one }).state, 'acquired');
  const calls = fence.calls;
  assert.deepEqual(view('ws_alias'), { state: 'conflict', kind: 'directory' });
  assert.deepEqual(view('ws_1'), { state: 'conflict', kind: 'directory' });
  assert.deepEqual(view('ws_2'), { state: 'clear' });
  const two = adapter.resourceClaims.resourcesFor({}, { hostId: 'h', workspaceId: 'ws_2', sessionId: 's2' });
  assert.equal(adapter.ledger.acquire({ owner: 'o', taskId: 't2', ownerRunId: 'r2', resources: two }).state, 'acquired');
  const afterAcquire = fence.calls;
  assert.deepEqual(view('ws_other'), { state: 'conflict', kind: 'service' }, 'shared service across directories');
  assert.equal(fence.calls, afterAcquire, 'no fence call from conflicts()');
  assert.ok(afterAcquire > calls, 'acquire does call the fence');
  // A broken map is unknown for every workspace.
  currentMap = { version: 2 };
  assert.deepEqual(view('ws_2'), { state: 'unknown', reason: 'inventory' });
});
