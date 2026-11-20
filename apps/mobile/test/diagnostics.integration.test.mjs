import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppDiagnostics } from '../src/native/diagnostics-integration.ts';

const secret = 'sensitive-platform-token-13800138000';

function harness(overrides = {}) {
  let controlEvent;
  let unsubscribed = 0;
  const control = {
    async snapshot() {
      return {
        sources: [{ sourceId: secret }],
        tasks: [{ state: 'ready', taskId: secret }, { state: 'succeeded', taskId: secret }],
        requests: [{ state: 'pending', target: secret }, { state: 'approved', target: secret }],
        resources: [{ text: secret }],
        operations: [{ result: { observation: { nodes: [{ text: secret }] } } }],
      };
    },
    subscribe(callback) { controlEvent = callback; return () => { unsubscribed++; }; },
  };
  const system = { apiLevel: 35, buildVersionCode: 8, networkAvailable: true, token: secret };
  const runtime = createAppDiagnostics({
    appVersion: '0.5.3',
    appVersionCode: 12,
    control,
    native: { diagnosticsGetSystemFacts: async () => system, ...overrides.native },
  });
  return { runtime, get controlEvent() { return controlEvent; }, system, cleanupCount: () => unsubscribed };
}

test('managed diagnostics project app/system/control facts and never fake a business connection', async () => {
  const h = harness();
  try {
    const preview = await h.runtime.collect();
    const bundle = JSON.parse(preview.json);
    assert.deepEqual(bundle.facts.app, { version: '0.5.3', buildVersionCode: 12, platform: 'android' });
    assert.deepEqual(bundle.facts.connection, {});
    assert.deepEqual(bundle.facts.control, {
      supported: true, sourceCount: 1, taskCount: 2, activeTaskCount: 1,
      pendingRequestCount: 1, resourceCount: 1, operationCount: 1,
    });
    assert.deepEqual(preview.summary.connection, {});
    assert.equal(preview.json.includes(secret), false, 'ids and raw payloads must never reach the bundle');
    assert.equal(bundle.sources.system, 'available');
    assert.equal(bundle.sources.control, 'available');
  } finally { h.runtime.dispose(); }
});

test('system facts stay optional and sanitized, and an absent native reader degrades the source', async () => {
  const h = harness({ native: { diagnosticsGetSystemFacts: undefined } });
  try {
    const bundle = JSON.parse((await h.runtime.collect()).json);
    assert.equal(bundle.sources.system, 'unavailable');
    assert.equal(bundle.facts.system.apiLevel, undefined);
    assert.equal(bundle.sources.control, 'available');
  } finally { h.runtime.dispose(); }
});

test('native system facts keep only whitelisted enum/boolean fields', async () => {
  const h = harness({ native: { diagnosticsGetSystemFacts: async () => ({ apiLevel: 35, manufacturer: 'samsung', lowRamDevice: false, networkBlocked: true, hostId: secret, address: secret }) } });
  try {
    const bundle = JSON.parse((await h.runtime.collect()).json);
    assert.deepEqual(bundle.facts.system, { apiLevel: 35, manufacturer: 'samsung', lowRamDevice: false, networkBlocked: true });
    assert.equal((await h.runtime.collect()).json.includes(secret), false);
  } finally { h.runtime.dispose(); }
});

test('control events are projected to flat enums and the lifecycle start is recorded', async () => {
  const h = harness();
  try {
    h.controlEvent({ kind: 'operation', state: 'dispatched', taskId: secret, sourceId: secret, generation: 4,
      operation: { phase: 'dispatched', effect: 'unknown', verification: 'not_checked', error: { message: secret } } });
    h.controlEvent({ kind: 'phase', state: 'running', taskId: secret });
    const bundle = JSON.parse((await h.runtime.collect()).json);
    const lifecycle = bundle.events.filter(event => event.category === 'lifecycle');
    assert.deepEqual(lifecycle.map(({ sequence, elapsedMs, ...event }) => event), [{ category: 'lifecycle', code: 'start' }]);
    const control = bundle.events.filter(event => event.category === 'control');
    assert.deepEqual(control.map(({ sequence, elapsedMs, ...event }) => event), [
      { category: 'control', code: 'operation', phase: 'dispatched', effect: 'unknown', verification: 'not_checked', generation: 4 },
      { category: 'control', code: 'phase', phase: 'running' },
    ]);
    assert.equal(JSON.stringify(bundle).includes(secret), false);
  } finally { h.runtime.dispose(); }
});

test('dispose unsubscribes control exactly once and stays idempotent', async () => {
  const h = harness();
  h.runtime.dispose();
  assert.equal(h.cleanupCount(), 1);
  h.runtime.dispose();
  assert.equal(h.cleanupCount(), 1);
});

test('export availability requires a real native prepare/export bridge', async () => {
  const bare = harness();
  try {
    assert.equal((await bare.runtime.availability()).supported, false);
    const preview = await bare.runtime.collect();
    assert.equal((await bare.runtime.export(preview)).status, 'unavailable');
  } finally { bare.runtime.dispose(); }

  let prepared = 0;
  let exported = 0;
  const bridged = harness({ native: { diagnosticsPrepare: async () => { prepared++; return { supported: true, schemaVersion: 2, maxBytes: 128 * 1024 }; }, diagnosticsExport: async (json) => { exported++; return { status: 'saved', bytes: json.length }; } } });
  try {
    assert.equal((await bridged.runtime.availability()).supported, true);
    const preview = await bridged.runtime.collect();
    assert.equal((await bridged.runtime.export(preview)).status, 'saved');
    assert.equal(prepared, 2, 'availability and export each revalidate the native bridge');
    assert.equal(exported, 1);
  } finally { bridged.runtime.dispose(); }
});

test('an unrecognized event shape is dropped instead of polluting the bundle', async () => {
  const h = harness();
  try {
    h.runtime.record({ category: 'connection', code: 'network', transport: 'carrier-pigeon', hostId: secret });
    const bundle = JSON.parse((await h.runtime.collect()).json);
    const network = bundle.events.filter(event => event.category === 'connection');
    assert.equal(network.length, 1);
    assert.equal(network[0].transport, undefined, 'unknown transport values must be dropped');
    assert.equal(JSON.stringify(bundle).includes(secret), false);
  } finally { h.runtime.dispose(); }
});
