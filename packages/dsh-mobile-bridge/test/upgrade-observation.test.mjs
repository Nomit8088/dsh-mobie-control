import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseUpgradeObservation } from '@dsh-mobile/protocol';
import { BotDshTransport } from '../src/bot-dsh-transport.ts';
import { lockSetupRun } from '../src/environment-setup-journal.ts';
import { BRIDGE_VERSION } from '../src/types.ts';
import { bridgeObservation, bridgePackageReference } from '../src/upgrade-observation.ts';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-observation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const idle = { health: 'healthy', capabilities: ['host/info'], ownerReady: true, pending: [],
  mobile: false, bot: false, task: false, setupPreview: false, agents: () => [], claims: () => false };

test('reference is derived from installed bytes and unknown when the package cannot be identified', t => {
  const dir = fixture(t);
  assert.equal(bridgePackageReference(dir), null);
  const pkg = { name: '@dsh-mobile/bridge', version: BRIDGE_VERSION, main: './lib/index.js' };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(dir, 'cordis.patch.yml'), 'patch');
  for (const name of ['lib', 'client']) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'index.js'), 'loaded');
  }
  const digest = bridgePackageReference(dir);
  assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  writeFileSync(join(dir, 'target.json'), 'not loaded');
  assert.equal(bridgePackageReference(dir), digest);
  writeFileSync(join(dir, 'lib/index.js'), 'changed');
  assert.notEqual(bridgePackageReference(dir), digest);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, version: 'wrong' }));
  assert.equal(bridgePackageReference(dir), null);
  assert.equal(bridgeObservation(idle).actualReference, null, 'source runs must not report a neighbouring lib build');
});

test('busy observations aggregate distinct live categories without disclosing session content', async t => {
  const transport = new BotDshTransport({});
  t.after(() => transport.stop());
  assert.equal(transport.busy, false);
  transport.acquireRequest();
  const release = await lockSetupRun(fixture(t), 'es_' + '1'.repeat(32));
  try {
    const report = bridgeObservation({ ...idle, mobile: true, bot: transport.busy, task: true,
      pending: ['approval', 'question', 'approval'].map(kind => ({ kind, sessionId: 'private' })),
      agents: () => [{ status: 'running', id: 'private' }], claims: () => true });
    assert.deepEqual(parseUpgradeObservation(report, 'bridge'), report);
    assert.equal(report.busy, true);
    assert.deepEqual(report.busyReasons, ['mobile-v3', 'bot-v1', 'bot-v2', 'approval', 'question', 'environment-lock', 'resource-claim', 'agent']);
    assert.deepEqual(report.upgradeCapabilities, []);
    assert.ok(!JSON.stringify(report).includes('private'));
  } finally { await release(); transport.releaseRequest(); }
  assert.equal(transport.busy, false);
  assert.equal(bridgeObservation(idle).busy, false);
});

test('incomplete evidence stays unknown unless a positive busy signal exists', () => {
  for (const input of [{ ownerReady: false }, { agents: () => undefined }, { agents: () => [{ status: 'idle' }] },
    { claims: () => { throw new Error('unavailable'); } }, { setupPreview: true }]) {
    assert.equal(bridgeObservation({ ...idle, ...input }).busy, null);
    assert.equal(bridgeObservation({ ...idle, ...input, task: true }).busy, true);
  }
  assert.equal(bridgeObservation({ ...idle, ownerReady: false }).health, 'degraded');
  const inbox = { nextTurn: [], nextStep: [] };
  const agents = () => [{ status: 'idle', inbox }];
  assert.equal(bridgeObservation({ ...idle, agents }).busy, false);
  inbox.nextTurn.push({});
  assert.equal(bridgeObservation({ ...idle, agents }).busy, true);
});
