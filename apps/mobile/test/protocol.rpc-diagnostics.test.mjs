import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnection } from '../src/protocol/connection.ts';
import { createNodeCrypto } from '../src/transport/node.ts';
import { createFakeBridge, FakeTransport, silent } from './protocol.fake-peer.mjs';

async function setup(t, callback, maxQueuedRequests = 64) {
  const transport = new FakeTransport(), crypto = createNodeCrypto();
  const device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, { expectedDevice: device, limits: { maxInFlight: 1 } });
  const binding = await bridge.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  const connection = createConnection({ transport, crypto, binding, platform: 'test', appVersion: '0.0.1',
    maxQueuedRequests, callbacks: { onRpcDiagnostic: callback } });
  t.after(() => connection.close());
  await connection.connect();
  return { connection, bridge };
}

test('RPC diagnostic classifies admission and cancellation without request contents', async t => {
  const events = [];
  const { connection, bridge } = await setup(t, event => events.push(event), 0);
  bridge.on('session/stop', silent());
  const controller = new AbortController();
  const first = connection.rpc('session/stop', { sessionId: 'private-input-sk-1234567890' }, 1000, { signal: controller.signal });
  const firstRejected = assert.rejects(first, { code: 'transport/aborted' });
  await assert.rejects(connection.rpc('session/stop', { sessionId: 'private-queued-input' }), { code: 'transport/queue-full' });
  controller.abort();
  await firstRejected;
  assert.equal(events.length, 2);
  assert.equal(events[0].code, 'queue_full');
  assert.equal(events[0].stage, 'admission');
  assert.equal(events[0].dispatchState, 'not_started');
  assert.equal(events[1].code, 'cancelled');
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort(), ['code', 'dispatchState', 'elapsedMs', 'inFlight', 'outcome', 'queued', 'stage'].sort());
    assert.ok(!JSON.stringify(event).includes('private'));
  }
});

test('RPC diagnostic never forwards remote error message or arbitrary code', async t => {
  const events = [];
  const { connection, bridge } = await setup(t, value => events.push(value));
  bridge.on('session/stop', () => { throw new Error('private-text'); });
  // The fake peer converts handler exceptions into a wire error.
  await assert.rejects(connection.rpc('session/stop', { sessionId: 'secret-session' }));
  assert.equal(events.at(-1).code, 'remote_error');
  assert.equal(events.at(-1).outcome, 'failure');
  assert.ok(!JSON.stringify(events).includes('private-text'));
  assert.ok(!JSON.stringify(events).includes('secret-session'));
});

test('throwing RPC diagnostic observer cannot change settlement or strand a slot', async t => {
  const { connection } = await setup(t, () => { throw new Error('observer failed'); });
  assert.equal((await connection.rpc('session/stop', { sessionId: 'one' })).accepted, true);
  assert.equal((await connection.rpc('session/stop', { sessionId: 'two' })).accepted, true);
  await assert.rejects(connection.rpc('session/stop', { sessionId: 'three' }, -1), { code: 'protocol/args-invalid' });
  assert.equal((await connection.rpc('session/stop', { sessionId: 'four' })).accepted, true);
});
