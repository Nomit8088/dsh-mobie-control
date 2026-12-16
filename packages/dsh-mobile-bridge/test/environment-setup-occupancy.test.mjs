// P8 setup occupancy adapter ↔ P5 TaskResourceClaims: one shared host ledger, all resource kinds.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TaskResourceClaims } from '../src/task-resource-claims.ts';
import { createTaskResourceClaimsOccupancy } from '../src/environment-setup-occupancy.ts';
import { setupOccupancyResources } from '../src/environment-setup-preview.ts';
import { setupFixture } from './fixtures/environment-setup-fixture.mjs';
import { idle } from './task-resource-claims.fixture.mjs';

async function ledgerFor(t, probe = idle) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'p8-occupancy-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = new TaskResourceClaims(join(dir, 'claims.sqlite'), 'host-p8', probe);
  t.after(() => ledger.close());
  return { dir, ledger };
}

test('setup occupancy adapter uses the same TaskResourceClaims ledger as a managed development task, in both orders', async t => {
  const f = await setupFixture(t);
  const { ledger } = await ledgerFor(t);
  const occupancy = createTaskResourceClaimsOccupancy({ ledger, owner: 'acct_' + 'd'.repeat(32) });
  const keys = setupOccupancyResources(f.recipe, f.ctx.mapping.roots.ext.identity, f.volume);
  assert.ok(keys.some(r => r.task?.kind === 'directory' && r.task.path === f.volume), 'root directory identity is attached');
  const dev = { owner: 'owner-dev', taskId: 'task-dev', ownerRunId: 'dev-run-1', resources: [{ kind: 'directory', path: f.volume }] };

  const first = ledger.acquire(dev);
  assert.equal(first.state, 'acquired');
  assert.equal((await occupancy.acquire({ runId: 'es_' + 'a'.repeat(32), resources: keys, owner: 'acct_owner' })).state, 'busy');
  assert.equal(await occupancy.peek(keys), 'busy');
  assert.equal(ledger.release(first.claim).state, 'released');

  const setup = await occupancy.acquire({ runId: 'es_' + 'a'.repeat(32), resources: keys, owner: 'acct_owner' });
  assert.equal(setup.state, 'acquired');
  assert.equal(ledger.acquire(dev).state, 'waiting');
  await setup.release();
  assert.equal(ledger.active().length, 0);
  assert.equal(ledger.acquire(dev).state, 'acquired');
});

test('project directory, worktree, database, database file, service, dependency, port and shared environment all conflict through the one predicate', async t => {
  const f = await setupFixture(t);
  const { dir, ledger } = await ledgerFor(t);
  const occupancy = createTaskResourceClaimsOccupancy({ ledger, owner: 'acct_owner' });
  const anchor = await realpath(await mkdtemp(join(tmpdir(), 'p8-anchor-')));
  t.after(() => rm(anchor, { recursive: true, force: true }));
  const sub = join(f.volume, 'shared-sub'); await mkdir(sub);
  const envFile = join(anchor, 'python'); await writeFile(envFile, 'synthetic interpreter');
  const dbFile = join(anchor, 'test.sqlite'); await writeFile(dbFile, 'synthetic db');
  const kinds = [
    ['project directory', { kind: 'directory', path: f.volume }],
    ['worktree', { kind: 'directory', path: sub }],
    ['database file', { kind: 'databaseFile', path: dbFile }],
    ['database', { kind: 'database', id: 'test-db' }],
    ['service', { kind: 'service', id: 'redis-main' }],
    ['dependency', { kind: 'dependency', id: 'private-pypi' }],
    ['port', { kind: 'port', port: 23456 }],
    ['shared environment', { kind: 'environment', path: envFile }],
  ];
  for (const [index, [name, target]] of kinds.entries()) {
    const keys = setupOccupancyResources(f.recipe, f.ctx.mapping.roots.ext.identity, f.volume);
    const request = { owner: 'dev-owner', taskId: `task-kind-${index}`, ownerRunId: `dev-kind-${index}`, resources: [{ kind: 'directory', path: anchor }, target] };
    const first = ledger.acquire(request);
    assert.equal(first.state, 'acquired', `${name}: dev claim ${JSON.stringify(first)}`);
    const blocked = await occupancy.acquire({ runId: 'es_' + 'b'.repeat(32), resources: keys, owner: 'acct_owner', shared: [target] });
    assert.equal(blocked.state, 'busy', `${name}: setup sees the development task`);
    ledger.release(first.claim);
    const setup = await occupancy.acquire({ runId: 'es_' + 'b'.repeat(32), resources: keys, owner: 'acct_owner', shared: [target] });
    assert.equal(setup.state, 'acquired', `${name}: setup acquires`);
    assert.equal(ledger.acquire(request).state, 'waiting', `${name}: development task waits for setup`);
    await setup.release();
  }
});

test('a probe verdict that is not a claim conflict maps to busy or unknown, and missing evidence stays unknown', async t => {
  const f = await setupFixture(t);
  const keys = setupOccupancyResources(f.recipe, f.ctx.mapping.roots.ext.identity, f.volume);
  const probe = verdict => () => ({
    inventory: 'complete', directDsh: verdict, externalWriters: 'idle', worktree: 'clean', residual: 'idle',
    ownerRun: 'notStarted', resources: keys.map(() => 'idle'),
  });
  const busyLedger = new TaskResourceClaims(join(f.home, 'busy.sqlite'), 'host-p8', probe('busy'));
  const unknownLedger = new TaskResourceClaims(join(f.home, 'unknown.sqlite'), 'host-p8', probe('unknown'));
  t.after(() => { busyLedger.close(); unknownLedger.close(); });
  assert.equal((await createTaskResourceClaimsOccupancy({ ledger: busyLedger, owner: 'acct_owner' }).acquire({ runId: 'es_' + 'c'.repeat(32), resources: keys })).state, 'busy');
  assert.equal((await createTaskResourceClaimsOccupancy({ ledger: unknownLedger, owner: 'acct_owner' }).acquire({ runId: 'es_' + 'c'.repeat(32), resources: keys })).state, 'unknown');
  // No directory TaskResource (root path was not supplied) cannot be normalized → the adapter refuses as unknown.
  const noTasks = setupOccupancyResources(f.recipe, f.ctx.mapping.roots.ext.identity);
  assert.equal((await createTaskResourceClaimsOccupancy({ ledger: busyLedger, owner: 'acct_owner' }).acquire({ runId: 'es_' + 'c'.repeat(32), resources: noTasks })).state, 'unknown');
  assert.equal(await createTaskResourceClaimsOccupancy({ ledger: busyLedger }).peek(noTasks), 'unknown');
  // A ledger that throws is unknown, never free.
  const throwing = { active: () => { throw new Error('storage'); }, acquire: () => { throw new Error('storage'); }, release: () => { throw new Error('storage'); } };
  assert.equal(await createTaskResourceClaimsOccupancy({ ledger: throwing }).peek(keys), 'unknown');
  assert.equal((await createTaskResourceClaimsOccupancy({ ledger: throwing, owner: 'acct_owner' }).acquire({ runId: 'es_' + 'c'.repeat(32), resources: keys })).state, 'unknown');
});

test('an interrupted setup attempt adopts its own ledger claim instead of blocking forever, and never adopts a foreign claim', async t => {
  const f = await setupFixture(t);
  const { ledger } = await ledgerFor(t);
  const occupancy = createTaskResourceClaimsOccupancy({ ledger, owner: 'acct_owner' });
  const keys = setupOccupancyResources(f.recipe, f.ctx.mapping.roots.ext.identity, f.volume);
  const claim = { runId: 'es_' + 'd'.repeat(32), resources: keys, owner: 'acct_owner' };
  const first = await occupancy.acquire(claim);
  assert.equal(first.state, 'acquired');
  assert.equal(ledger.active().length, 1);
  const previousMapping = [{ key: 'old', mode: 'write', task: { kind: 'directory', path: f.bin } }];
  assert.equal(await occupancy.peek(previousMapping, { runId: 'other' }), 'free');
  assert.equal(await occupancy.peek(previousMapping, { runId: claim.runId }), 'busy');
  assert.equal(await occupancy.peek(keys, { runId: claim.runId }), 'busy');
  assert.equal(ledger.active().length, 1, 'read-only verification never adopts or releases a claim');
  // Simulate a crash: the previous handle is never released. A retry of the same run (same ownerRunId) adopts it.
  const retry = await occupancy.acquire(claim);
  assert.equal(retry.state, 'acquired');
  assert.equal(ledger.active().length, 1, 'still one row, not a second claim');
  await retry.release();
  assert.equal(ledger.active().length, 0);
  // A claim with this runId but a different owner or a different resource set is not adopted.
  const other = ledger.acquire({ owner: 'someone-else', taskId: claim.runId, ownerRunId: claim.runId, resources: [{ kind: 'directory', path: f.volume }] });
  assert.equal(other.state, 'acquired');
  assert.equal((await occupancy.acquire(claim)).state, 'unknown');
  ledger.release(other.claim);
});

test('peek uses the same shared resources as acquire, and mount aliases resolve to a conflict', async t => {
  const f = await setupFixture(t);
  const { ledger } = await ledgerFor(t);
  const keys = setupOccupancyResources(f.recipe, f.ctx.mapping.roots.ext.identity, f.volume);
  const shared = [{ kind: 'port', port: 23456 }];
  const occupancy = createTaskResourceClaimsOccupancy({ ledger, owner: 'acct_owner', sharedResources: c => c.resources === keys ? shared : [] });
  const dev = ledger.acquire({ owner: 'dev', taskId: 't', ownerRunId: 'r', resources: [{ kind: 'directory', path: f.volume }, { kind: 'port', port: 23456 }] });
  assert.equal(dev.state, 'acquired');
  assert.equal(await occupancy.peek(keys, { runId: 'es_' + 'e'.repeat(32) }), 'busy', 'peek sees the shared port claim');
  assert.equal((await occupancy.acquire({ runId: 'es_' + 'e'.repeat(32), resources: keys, owner: 'acct_owner' })).state, 'busy');
  ledger.release(dev.claim);

  const { symlink } = await import('node:fs/promises');
  const alias = join(f.home, 'volume-alias'); await symlink(f.volume, alias, 'junction');
  const dev2 = ledger.acquire({ owner: 'dev2', taskId: 't2', ownerRunId: 'r2', resources: [{ kind: 'directory', path: alias }] });
  assert.equal(dev2.state, 'acquired');
  assert.equal(await occupancy.peek(keys), 'busy', 'mount alias path resolves to the same directory');
  ledger.release(dev2.claim);
});
