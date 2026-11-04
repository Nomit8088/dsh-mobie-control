import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppDiagnostics, observeDiagnosticClient } from '../src/native/diagnostics-integration.ts';

async function harness() {
  let primary, controlEvent;
  let unsubscribed = 0;
  const secret = 'sensitive-host-token-13800138000';
  const client = { phase: { kind: 'ready', generation: 3, hostBootId: secret } };
  const system = { apiLevel: 35, buildVersionCode: 8, token: secret };
  const control = {
    async snapshot() { return { sources: [{ sourceId: secret }], tasks: [{ state: 'ready', taskId: secret }], requests: [{ state: 'pending', target: secret }], resources: [{ text: secret }], operations: [{ result: { observation: { nodes: [{ text: secret }] } } }] }; },
    subscribe(callback) { controlEvent = callback; return () => { unsubscribed++; }; },
  };
  const notifications = {
    snapshot() { return { supported: true, permissionGranted: true, backgroundRunning: false,
      hosts: [{ hostId: secret, hostName: secret, messages: true, background: false, connected: true, suspended: false }],
      channels: { [secret]: true }, error: secret }; },
    subscribe() { return () => { unsubscribed++; }; },
  };
  const runtime = createAppDiagnostics({ client, control, notifications, appVersion: '0.5.3',
    hostStore: { list: async () => [{ hostId: secret, certificate: secret }] },
    native: { diagnosticsGetSystemFacts: async () => system },
    subscribePrimary(callback) { primary = callback; return () => { unsubscribed++; }; },
  });
  return { runtime, primary, controlEvent, client, system, secret, cleanupCount: () => unsubscribed };
}

test('primary and background connection diagnostic taps preserve callbacks and record sanitized snapshots', async () => {
  const h = await harness();
  try {
    const primaryNetwork = { transport: 'relay', connectDurationMs: 300, roundTripMs: 25, fallbackReason: 'lan_timeout' };
    h.client.connectionDiagnostics = { ...primaryNetwork, hostId: h.secret, url: h.secret };
    Object.assign(h.system, { networkAvailable: true, networkBlocked: false, ssid: h.secret, ip: h.secret });
    const primaryPayload = { ...primaryNetwork, hostId: h.secret, url: h.secret, closeReason: h.secret };
    h.primary.onConnectionDiagnostic(primaryPayload);
    const forwarded = [];
    const background = observeDiagnosticClient({
      onPhase() {}, onConnectionDiagnostic(value) { forwarded.push(value); },
    }, h.runtime);
    const backgroundNetwork = { transport: 'lan', connectDurationMs: 0, roundTripMs: 10, fallbackReason: 'relay_failed' };
    const backgroundPayload = { ...backgroundNetwork, bindingId: h.secret, address: h.secret };
    background.onConnectionDiagnostic(backgroundPayload);
    assert.deepEqual(forwarded, [backgroundPayload]);
    assert.equal(forwarded[0], backgroundPayload, 'notification callback must receive the original event exactly once');
    primaryPayload.roundTripMs = 999;
    backgroundPayload.transport = 'relay';
    const preview = await h.runtime.collect();
    const bundle = JSON.parse(preview.json);
    const networkEvents = bundle.events.filter(event => event.category === 'connection' && event.code === 'network');
    assert.deepEqual(networkEvents.map(({ sequence, elapsedMs, ...event }) => event), [
      { category: 'connection', code: 'network', scope: 'primary', ...primaryNetwork },
      { category: 'connection', code: 'network', scope: 'background', ...backgroundNetwork },
    ]);
    assert.deepEqual(bundle.facts.connection, { phase: 'ready', generation: 3, pairedCount: 1, readyCount: 1, ...primaryNetwork });
    assert.deepEqual(preview.summary.connection, bundle.facts.connection);
    assert.deepEqual(preview.summary.network, { networkAvailable: true, networkBlocked: false });
    assert.equal(preview.json.includes(h.secret), false);
    assert.ok(Object.isFrozen(preview.summary.connection) && Object.isFrozen(preview.summary.network));
    h.client.phase = { kind: 'reconnecting', attempt: 1, nextRetryInMs: 500, lastReason: h.secret };
    Object.assign(h.system, { networkAvailable: false, networkBlocked: true });
    const recovering = await h.runtime.collect();
    assert.deepEqual(recovering.summary.connection, { phase: 'recovering', pairedCount: 1, readyCount: 1 });
    assert.deepEqual(recovering.summary.network, { networkAvailable: false, networkBlocked: true });
    assert.equal(preview.summary.connection.transport, 'relay', 'reviewed ready snapshot must not become live connection state');
    assert.deepEqual(preview.summary.network, { networkAvailable: true, networkBlocked: false });
  } finally { h.runtime.dispose(); }
  assert.equal(h.cleanupCount(), 3);
});

test('background connection tap sanitizes invalid optional data and works without an original callback', async () => {
  const h = await harness();
  try {
    const background = observeDiagnosticClient({ onPhase() {} }, h.runtime);
    assert.doesNotThrow(() => background.onConnectionDiagnostic({ transport: h.secret, fallbackReason: h.secret, connectDurationMs: -1, roundTripMs: Infinity, message: h.secret }));
    const bundle = JSON.parse((await h.runtime.collect()).json);
    const network = bundle.events.filter(event => event.code === 'network');
    assert.equal(network.length, 1);
    const { sequence, elapsedMs, ...event } = network[0];
    assert.deepEqual(event, { category: 'connection', code: 'network', scope: 'background' });
    assert.equal(JSON.stringify(bundle).includes(h.secret), false);
  } finally { h.runtime.dispose(); }
});

test('real diagnostics integration projects metadata only from primary/background/control sources', async () => {
  const h = await harness();
  try {
    h.primary.onPhase({ kind: 'fatal', message: h.secret, code: h.secret });
    h.primary.onResyncRequired(h.secret, h.secret);
    h.primary.onRpcDiagnostic({ outcome: 'failure', code: 'timeout', stage: 'queued', dispatchState: 'not_started', elapsedMs: 200, queued: 2, inFlight: 1, arguments: h.secret });
    h.controlEvent({ kind: 'operation', state: 'dispatched', taskId: h.secret, sourceId: h.secret, generation: 4,
      operation: { phase: 'dispatched', effect: 'unknown', verification: 'not_checked', error: { message: h.secret } } });
    let forwarded = 0;
    const background = observeDiagnosticClient({ onPhase() { forwarded++; }, onBye() { forwarded++; }, onRpcDiagnostic() { forwarded++; } }, h.runtime);
    background.onPhase({ kind: 'reconnecting', lastReason: h.secret, attempt: 1, nextRetryInMs: 500 });
    background.onBye({ code: 1006, reason: h.secret });
    background.onRpcDiagnostic({ outcome: 'failure', code: 'queue_full', stage: 'admission', dispatchState: 'not_started', elapsedMs: 0, queued: 64, inFlight: 4 });
    assert.equal(forwarded, 3);
    const preview = await h.runtime.collect();
    const bundle = JSON.parse(preview.json);
    assert.ok(!preview.json.includes(h.secret));
    assert.deepEqual(bundle.facts.connection, { phase: 'ready', generation: 3, pairedCount: 1, readyCount: 1 });
    assert.equal(bundle.facts.control.operationCount, 1);
    assert.equal(bundle.facts.notifications.enabledChannelCount, 1);
    assert.ok(bundle.events.some(event => event.scope === 'background' && event.phase === 'recovering'));
    assert.ok(bundle.events.some(event => event.category === 'rpc' && event.resultCode === 'timeout' && event.queueCount === 2));
    assert.ok(bundle.events.some(event => event.category === 'control' && event.effect === 'unknown'));
    assert.equal((await h.runtime.availability()).supported, false, 'old native builds cannot offer export');
  } finally { h.runtime.dispose(); }
  assert.equal(h.cleanupCount(), 3);
  h.runtime.dispose();
  assert.equal(h.cleanupCount(), 3, 'cleanup is idempotent');
});
