import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppDiagnostics, observeDiagnosticClient } from '../src/native/diagnostics-integration.ts';

async function harness() {
  let primary, controlEvent;
  let unsubscribed = 0;
  const secret = 'sensitive-host-token-13800138000';
  const client = { phase: { kind: 'ready', generation: 3, hostBootId: secret } };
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
    native: { diagnosticsGetSystemFacts: async () => ({ apiLevel: 35, buildVersionCode: 8, token: secret }) },
    subscribePrimary(callback) { primary = callback; return () => { unsubscribed++; }; },
  });
  return { runtime, primary, controlEvent, secret, cleanupCount: () => unsubscribed };
}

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
