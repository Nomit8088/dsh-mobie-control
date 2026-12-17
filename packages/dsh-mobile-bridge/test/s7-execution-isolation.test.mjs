import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkTaskExecution } from '../lib/task-execution-isolation.js';
import { assessTaskIsolation, evaluateTaskIsolationBoundaryProof } from './fixtures/x7-evidence.mjs';
import { probeDarwinSeatbelt, seatbeltWorkspaceWriteProfile } from './fixtures/x7-seatbelt.mjs';
import { isolationFixture } from './fixtures/s6-execution-isolation.mjs';

const denied = reason => ({ state: 'unavailable', reason, enforceableActions: [] });

test('X7 capability taxonomy keeps platform, environment, implementation and re-verification apart', () => {
  const base = { mechanism: 'present', environment: 'permitted', adapter: 'none' };
  const cases = [
    [{ ...base, mechanism: 'absent' }, 'unsupported'],
    [{ ...base, mechanism: 'unknown' }, 'unknown'],
    [{ ...base, environment: 'restricted' }, 'environment-restricted'],
    [{ ...base, environment: 'unknown' }, 'unknown'],
    [{ ...base, adapter: 'attempted', established: true }, 'unknown'],
    [{ ...base }, 'not-implemented'],
    [{ ...base, adapter: 'attempted', established: false }, 'establishment-failed'],
    [{ ...base, adapter: 'attempted', established: true, revalidated: false }, 'establishment-failed'],
    [{ ...base, adapter: 'attempted', established: true, revalidated: true }, 'verified'],
  ];
  for (const [evidence, expected] of cases) {
    const verdict = assessTaskIsolation(evidence);
    assert.equal(verdict.state, expected, JSON.stringify(evidence));
    assert.deepEqual(verdict.enforceableActions, [], 'no branch may publish an executable action');
  }
  // The measured EPERM is an environment limit, never a statement that the platform lacks a mechanism.
  assert.equal(assessTaskIsolation({ mechanism: 'present', environment: 'restricted', adapter: 'none' }).state,
    'environment-restricted');
});

test('X7 boundary proof needs every read, write, descendant and exit observation', () => {
  const full = { workspaceRead: 'allowed', workspaceWrite: 'allowed', outsideRead: 'denied', outsideWrite: 'denied',
    descendants: 'confined', exit: 'proved' };
  assert.deepEqual(evaluateTaskIsolationBoundaryProof(full),
    { state: 'verified', missing: [], enforceableActions: [] });
  for (const key of Object.keys(full)) {
    const wrong = { ...full, [key]: key === 'workspaceRead' || key === 'workspaceWrite' ? 'denied'
      : key === 'outsideRead' || key === 'outsideWrite' ? 'allowed'
        : key === 'descendants' ? 'escaped' : 'unknown' };
    const result = evaluateTaskIsolationBoundaryProof(wrong);
    assert.equal(result.state, 'incomplete', key);
    assert.deepEqual(result.missing, [key]);
    assert.deepEqual(result.enforceableActions, []);
  }
  for (const value of ['unknown', 'denied']) {
    assert.equal(evaluateTaskIsolationBoundaryProof({ ...full, workspaceRead: value }).state, 'incomplete');
  }
  assert.deepEqual(evaluateTaskIsolationBoundaryProof({ ...full, exit: 'unknown' }).missing, ['exit']);
});

test('X7 macOS Seatbelt probe is a fixed harmless measurement and never an isolation grant', t => {
  if (process.platform !== 'darwin') return t.skip('darwin only');
  const root = mkdtempSync(join(tmpdir(), 'x7-seatbelt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = probeDarwinSeatbelt({ root });
  assert.equal(result.checks.baselineWrite, true, 'the ordinary baseline control write must work');
  assert.equal(result.checks.outsideBaselineWrite, true);
  assert.deepEqual(result.enforceableActions, []);
  if (!result.available) {
    assert.equal(result.state, 'absent');
    return;
  }
  assert.ok(['applied', 'environment-restricted', 'error'].includes(result.state));
  if (result.state === 'applied') {
    assert.equal(result.checks.insideWrite, true);
    assert.equal(result.checks.outsideWrite, false);
  } else if (result.state === 'environment-restricted') {
    assert.match(result.stderr, /sandbox_apply|Operation not permitted/i);
    assert.equal(result.checks.insideWrite, false, 'a refused apply created no file: never call this denial proof');
  }
  // No field of the diagnostic is consumed by checkTaskExecution.
  const profile = seatbeltWorkspaceWriteProfile(join(root, 'x7-seatbelt-work'));
  assert.ok(profile.includes('(deny file-write*)') && profile.includes('(subpath '));
});

test('X7 read, write, tool and attachment requests can never become an enforceable action', async t => {
  const f = isolationFixture(t);
  const requests = [
    ['read', { action: 'read' }],
    ['write', { action: 'write' }],
    ['write code', { action: 'writeCode' }],
    ['test', { action: 'test' }],
    ['publish', { action: 'publishMR' }],
    ['tool', { tools: ['read'] }],
    ['attachment', { fileReferenceIds: ['synthetic-ref'] }],
  ];
  for (const [label, patch] of requests) {
    assert.deepEqual(await checkTaskExecution({ ...f.request, ...patch }, f.adapter), denied('policy'), label);
  }
  // Declaring more environment actions must not turn a read (or any non-inspect action) into a grant.
  assert.deepEqual(await checkTaskExecution({
    ...f.request, action: 'read', environment: { ...f.request.environment, actions: ['inspect', 'read', 'write'] },
  }, f.adapter), denied('policy'));
  assert.equal(f.context.establishments, 0);
  assert.deepEqual(f.dsh.counts, { created: 0, prompts: 0, actions: 0 });
});

test('X7 directory replacement during establishment is rechecked before success', async t => {
  const f = isolationFixture(t);
  const parked = join(f.tree.root, 'x7-parked');
  const adapter = {
    ...f.adapter,
    establish: () => {
      f.context.establishments++;
      renameSync(f.tree.wt1, parked);
      mkdirSync(f.tree.wt1);
      return f.boundary;
    },
  };
  assert.deepEqual(await checkTaskExecution(f.request, adapter), denied('claim'));
  assert.equal(f.context.establishments, 1);
});

test('X7 revocation and expired grant before the check still block at authority', async t => {
  const f = isolationFixture(t);
  const authorization = f.context.authorization;
  f.context.authorization = undefined;
  assert.deepEqual(await checkTaskExecution(f.request, f.adapter), denied('authority'));
  f.context.authorization = { target: { ...structuredClone(authorization.target), grantEpoch: authorization.target.grantEpoch + 1 },
    executorIdentity: authorization.executorIdentity };
  assert.deepEqual(await checkTaskExecution(f.request, f.adapter), denied('authority'));
  f.context.authorization = authorization;
  f.request.target.grantEpoch = authorization.target.grantEpoch + 1;
  assert.deepEqual(await checkTaskExecution(f.request, f.adapter), denied('authority'));
  assert.equal(f.context.establishments, 0);
});
