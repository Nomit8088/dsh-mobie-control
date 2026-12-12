import test from 'node:test';
import assert from 'node:assert/strict';
import * as p from '../lib/index.js';
const host = { hostId: 'h_' + 'a'.repeat(32), platform: 'darwin', arch: 'arm64', roots: [{ ref: 'ext' }], worktreeRootRef: 'ext', maxParallel: 2, maxWriters: 1 };
const save = value => p.parseEnvironmentRequest('save', { operationId: 'op_' + 'b'.repeat(32), expectedRevision: 0, kind: 'host', value });
test('environment save rejects unsafe roots, extra commands and invalid writer caps', () => {
  assert.ok(save(host));
  for (const change of [{ maxWriters: 3 }, { maxParallel: 0 }, { maxWriters: 1.5 }, { command: 'sh' }, { roots: [{ ref: 'ext', path: '../bad' }] }, { roots: [{ ref: 'ext' }, { ref: 'ext' }] }]) assert.equal(save({ ...host, ...change }), null);
});
test('independent actions never promote absent evidence or leak paths to Bots', () => {
  const requirements = { inspect: [], test: ['privateDependencies'], deliver: ['gitlabAuth'] };
  const checks = p.ENVIRONMENT_CHECKS.map(name => ({ name, state: ['privateDependencies', 'gitlabAuth'].includes(name) ? 'blocked' : 'ready' }));
  const readiness = p.environmentReadiness(requirements, checks);
  assert.deepEqual(readiness, { inspect: 'ready', test: 'blocked', deliver: 'blocked', overall: 'partial' });
  assert.equal(p.environmentReadiness(requirements, []).inspect, 'unknown');
  const item = { projectId: 'demo', versionFamily: '4.5.x', readiness, missing: ['gitlabAuth'] };
  assert.ok(p.isEnvironmentSummaryList({ items: [item] }));
  assert.equal(p.isEnvironmentSummaryList({ items: [{ ...item, path: '/private' }] }), false);
});
test('delivery-only gaps never block inspection or testing, and a dry run cannot count as suite evidence', () => {
  const req = { inspect: [], test: ['uv'], deliver: [] };
  const checks = p.ENVIRONMENT_CHECKS.filter(name => name !== 'suiteEvidence').map(name => ({ name, state: 'ready' }));
  assert.deepEqual(p.environmentReadiness(req, checks), { inspect: 'ready', test: 'ready', deliver: 'unknown', overall: 'partial' });
  checks.find(c => c.name === 'glab').state = 'blocked';
  assert.deepEqual(p.environmentReadiness(req, checks), { inspect: 'ready', test: 'ready', deliver: 'blocked', overall: 'partial' });
});
