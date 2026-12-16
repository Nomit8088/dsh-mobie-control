import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { TaskResourceClaims } from '../../dsh-mobile-bridge/lib/task-resource-claims.js';
import { openQueue, scope } from './p5-queue-fixture.mjs';

// Test-only issuer and inbox. No networking, production signing keys, timers or task RPC.
function simulation(t, limit = 1) {
  const root = mkdtempSync(join(tmpdir(), 'p5-sim-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const host = new TaskResourceClaims(join(root, 'claims.sqlite'), 'host', (claim, phase) => ({
    inventory: phase === 'acquire' && host.active().length >= policy.limit ? 'unknown' : 'complete', directDsh: 'idle', externalWriters: 'idle', worktree: 'clean', residual: 'idle',
    ownerRun: phase === 'release' ? 'stopped' : 'notStarted', resources: claim.resources.map(() => 'idle'),
  }));
  t.after(() => host.close());
  const key = randomBytes(32);
  const sign = body => createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');
  const calls = { policy: 0, lease: 0, inbox: [], stops: [] };
  const policy = { revision: 1, limit, allowed: true };
  const tickets = new Set();
  async function prepare(name) {
    const directory = join(root, name);
    mkdirSync(directory);
    const node = openQueue(join(directory, 'node.sqlite'));
    t.after(() => node.db.close());
    const stage = await node.prepare();
    const item = await node.run(stage);
    node.clock.online = true;
    return { directory, node, item };
  }
  function authorize({ item }) {
    tickets.add(item.sourceKey);
  }
  async function execute({ node, item, directory }, fault, hold) {
    const { taskId, itemId, queueRevision, sourceKey } = item;
    if (!tickets.delete(sourceKey)) return 'no-consent';
    calls.policy++;
    const current = { ...policy };
    if (!current.allowed) return 'denied';
    const review = await node.run({ action: 'review', taskId, itemId });
    if (review.reason !== 'confirm' || review.sourceKey !== sourceKey) return 'changed';
    const body = { sourceKey, revision: current.revision, expiresAt: node.clock.now + 10, nonce: ++calls.lease };
    const signature = sign(body);
    if (fault === 'signature') body.revision++;
    if (fault === 'expired') node.clock.now += 10;
    if (fault === 'revoked') policy.allowed = false;
    if (fault === 'stale') policy.revision++;
    const admitted = () => sign(body) === signature && body.expiresAt > node.clock.now && policy.allowed && body.revision === policy.revision;
    if (!admitted()) return 'denied';
    const result = host.acquire({ taskId, owner: scope.accountId, ownerRunId: sourceKey, resources: [{ kind: 'directory', path: directory }] });
    if (result.state !== 'acquired') return result.reason === 'inventory' && host.active().length >= current.limit ? 'limit' : result.reason;
    let uncertain = false;
    try {
      const claim = await node.run({ action: 'claim', taskId, itemId, expectedRevision: queueRevision });
      if (!admitted() || claim.state !== 'claimed' || claim.expiresAt <= node.clock.now) return 'denied';
      calls.inbox.push(sourceKey);
      if (fault === 'lost') { uncertain = true; return 'unknown'; }
      if (hold) await hold;
      return 'received';
    } finally {
      if (!uncertain) assert.equal(host.release(result.claim).state, 'released');
    }
  }
  function stop(expected, live) {
    if (!policy.allowed || !live.running || expected.sessionId !== live.sessionId || expected.turnId !== live.turnId) return false;
    calls.stops.push(expected.turnId);
    return true;
  }
  return { calls, prepare, authorize, execute, stop, host, policy };
}

for (const fault of ['signature', 'expired', 'stale', 'revoked', 'lost']) test(`P5-E one attempt: ${fault}`, async t => {
  const sim = simulation(t), job = await sim.prepare('job');
  assert.equal(await sim.execute(job), 'no-consent');
  sim.authorize(job);
  assert.equal(await sim.execute(job, fault), fault === 'lost' ? 'unknown' : 'denied');
  assert.equal(await sim.execute(job), 'no-consent');
  assert.equal(sim.calls.policy, 1);
  assert.equal(sim.calls.lease, 1);
  assert.equal(sim.calls.inbox.length, fault === 'lost' ? 1 : 0);
  assert.equal(sim.host.active().length, sim.calls.inbox.length);
});

test('P5-E edit invalidates consent and concurrent consumers share only one successful claim', async t => {
  const sim = simulation(t), job = await sim.prepare('job');
  sim.authorize(job);
  const { taskId, itemId } = job.item;
  const edited = await job.node.run({ action: 'edit', taskId, itemId, expectedRevision: 1, messageId: 'edit', operationId: 'edit' });
  assert.equal(await sim.execute(job), 'changed');
  job.item = edited;
  sim.authorize(job);
  assert.deepEqual(await Promise.all([sim.execute(job), sim.execute(job)]), ['received', 'no-consent']);
  assert.deepEqual(sim.calls.inbox, [edited.sourceKey]);
});

test('P5-E two independent worktrees, third waits, refreshed policy and lease, exact turn stop', async t => {
  const sim = simulation(t, 2);
  const jobs = await Promise.all(['a', 'b', 'c'].map(sim.prepare));
  jobs.forEach(sim.authorize);
  const gate = Promise.withResolvers();
  const runs = jobs.slice(0, 2).map(job => sim.execute(job, null, gate.promise));
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(sim.host.active().length, 2);
    assert.equal(await sim.execute(jobs[2]), 'limit');
  } finally { gate.resolve(); }
  assert.deepEqual(await Promise.all(runs), ['received', 'received']);
  sim.policy.revision++;
  sim.authorize(jobs[2]);
  assert.equal(await sim.execute(jobs[2]), 'received');
  assert.equal(sim.calls.policy, 4);
  assert.equal(sim.calls.lease, 4);
  assert.equal(sim.host.active().length, 0);
  const original = { sessionId: 'session', turnId: '7' };
  assert.equal(sim.stop(original, { ...original, running: true, turnId: '8' }), false);
  assert.equal(sim.stop(original, { ...original, running: true }), true);
  assert.deepEqual(sim.calls.stops, ['7']);
});
