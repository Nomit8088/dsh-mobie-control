import assert from 'node:assert/strict';
import { get, Server } from 'node:https';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { generateEd25519Identity } from '@dsh-mobile/protocol';
import { PlatformPlane } from '../src/platform-plane.ts';
import { MobileTransport } from '../src/transport.ts';
import { generateTlsMaterial } from '../src/tls.ts';

const ok = { deliveries: [] };

async function fixture(t, poll, transport) {
  const logs = [];
  const calls = [];
  const plane = new PlatformPlane({
    hostId: `h_${'1'.repeat(32)}`, hostName: 'fixture', hostIdentity: await generateEd25519Identity(),
    origin: 'https://gateway.fixture.example.com', platformId: 'plat_fixture', dataDir: 'unused',
    dshVersion: 'test', bridgeVersion: 'test', transport,
    clock: () => ({ bootId: 'test', monotonicMs: Date.now(), wallClockMs: Date.now() }),
    log: (_, message) => logs.push(message),
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  if (poll) plane.pollOnce = async wait => {
    calls.push(wait);
    return poll(calls.length);
  };
  return {
    plane, calls, logs,
    state: () => plane.businessAvailabilityDiagnostics().controlLoop,
    async tick(ms) { t.mock.timers.tick(ms); await setImmediate(); },
  };
}

test('first and recovery polls never wait for the long-poll deadline, diagnostics omit raw errors', async t => {
  const { plane, calls, logs, state, tick } = await fixture(t, n => {
    if (n === 2) throw Object.assign(new Error('sensitive peer:443'), { code: 'ETIMEDOUT', phase: 'connect' });
    return ok;
  });
  await plane.startControlLoop();
  await tick(0);
  assert.deepEqual(calls, [0, 25_000]);
  const debug = plane.businessAvailabilityDiagnostics();
  assert.equal(debug.lastPollError, 'connect-timeout');
  assert.equal(state().mode, 'recovery');
  assert.doesNotMatch(JSON.stringify([logs, debug]), /sensitive/);
  const delay = state().retryInMs;
  assert.ok(delay >= 1_000 && delay < 1_250);
  await tick(delay);
  assert.equal(state().lastRecoveryMs, delay);
  assert.equal(state().consecutiveFailures, 0);
  assert.equal(plane.businessAvailabilityDiagnostics().lastPollError, undefined);
  await tick(0);
  assert.deepEqual(calls, [0, 25_000, 0, 25_000]);
  assert.equal(plane.businessAvailable, false, 'polling alone never authorizes a host');
  await plane.stop();
});

for (const outage of [10_000, 30_000, 65_000]) {
  test(`network returns after ${outage}ms: quick poll succeeds within one backoff, without a phone wake`, async t => {
    const { plane, calls, state, tick } = await fixture(t, n => {
      if (n > 1 && Date.now() < 100_000 + outage) throw new Error('offline');
      return ok;
    });
    await plane.startControlLoop();
    await tick(0);
    for (let i = 0; i < 20 && state().mode === 'recovery'; i++) await tick(state().retryInMs);
    assert.equal(state().mode, 'normal');
    assert.equal(calls[1], 25_000);
    assert.ok(calls.slice(2).every(wait => wait === 0));
    assert.ok(state().lastRecoveryMs >= outage && state().lastRecoveryMs < outage + 5250);
    await plane.stop();
  });
}

test('mobile wake coalesces in flight, respects cooldown and never starts a disabled loop', async t => {
  const gate = Promise.withResolvers();
  const { plane, calls, state, tick } = await fixture(t, n => {
    if (n === 2) return gate.promise;
    throw new Error('offline');
  });
  plane.wakeControlLoop();
  assert.deepEqual(calls, []);
  await plane.startControlLoop();
  for (let n = 0; n < 20; n++) plane.wakeControlLoop();
  await plane.startControlLoop();
  await tick(1_500);
  assert.deepEqual(calls, [0, 0]);
  gate.reject(new Error('offline'));
  await tick(0);
  plane.wakeControlLoop();
  assert.equal(calls.length, 2);
  for (const base of [2_000, 3_000, 5_000, 5_000]) {
    const delay = state().retryInMs;
    assert.ok(delay >= base && delay < base + 250);
    await tick(delay);
  }
  plane.wakeControlLoop();
  await tick(0);
  assert.equal(calls.length, 7);
  await plane.stop();
  plane.wakeControlLoop();
  await tick(60_000);
  assert.equal(calls.length, 7);
});

test('mobile upgrades cannot shorten a rate limit or an authorization refusal', async t => {
  const { plane, calls, state, tick } = await fixture(t, n => {
    throw Object.assign(new Error('secret response'), n === 1 ? { status: 429, retryAfterMs: 20_000 } : { challengeStatus: 403 });
  });
  await plane.startControlLoop();
  await tick(19_999);
  plane.wakeControlLoop();
  assert.deepEqual(calls, [0]);
  await tick(state().retryInMs);
  assert.equal(plane.businessAvailabilityDiagnostics().lastPollError, 'http-403');
  plane.wakeControlLoop();
  assert.deepEqual(calls, [0, 0]);
  assert.ok(state().retryInMs >= 10_000);
  await plane.stop();
});

test('stale checkpoint stays closed through wake until a matching control response arrives', async t => {
  const { plane, tick } = await fixture(t);
  const ownerId = 'acc_' + Buffer.alloc(16, 1).toString('base64url');
  const domainId = 'a'.repeat(64);
  const checkpoint = { domainId, ownerId, controlCursor: 2, policyRevision: 3 };
  const policy = { fixedOwnerDomainId: domainId, exclusiveOwnerAccountId: ownerId, mode: 'exclusive', policyRevision: 3 };
  plane.healthy = true;
  plane.verifiedProvider = { identity: () => ({}), close() {} };
  plane.domain = { domainId, floor: () => 4 };
  plane.claim = { ownerId };
  plane.authority = { current: { policy, controlCursor: 2 }, commitGeneration: 4 };
  const recovered = Promise.withResolvers();
  const waits = [];
  plane.control.pendingReconciliations = () => [];
  plane.control.observeRestriction = () => {};
  plane.control.poll = async (_, __, wait) => {
    waits.push(wait);
    if (waits.length === 1) return { ...ok, fixedOwnerCheckpoint: checkpoint };
    if (waits.length === 2) throw new Error('offline');
    return recovered.promise;
  };
  await plane.startControlLoop();
  assert.equal(plane.businessAvailable, true);
  await tick(59_999);
  assert.equal(plane.businessAvailable, true);
  await tick(1);
  assert.equal(plane.businessAvailabilityDiagnostics().reason, 'checkpoint-stale');
  plane.wakeControlLoop();
  assert.deepEqual(waits, [0, 25_000, 0]);
  assert.equal(plane.businessAvailable, false);
  recovered.resolve({ ...ok, fixedOwnerCheckpoint: checkpoint });
  await setImmediate();
  assert.equal(plane.businessAvailable, true);
  await plane.stop();
});

test('stop interrupts the stream, drains first-round ACK, then closes only owned pools', async t => {
  const gate = Promise.withResolvers();
  const events = [];
  const { plane, state, tick } = await fixture(t, async () => {
    await gate.promise;
    events.push('ack');
    return ok;
  });
  plane.control.closeStream = () => events.push('stream');
  plane.transport.close = () => events.push('control');
  plane.shortRequestTransport.close = () => events.push('short');
  const first = plane.startControlLoop();
  const stopped = plane.stop();
  await tick(5_000);
  assert.deepEqual(events, ['stream']);
  gate.resolve();
  await Promise.all([first, stopped]);
  assert.deepEqual(events, ['stream', 'ack', 'control', 'short']);
  assert.equal(state().mode, 'off');
});

test('stopping a plane does not close a caller-owned transport', async t => {
  const { plane } = await fixture(t, () => ok, { close: () => assert.fail('external transport closed') });
  await plane.stop();
});

test('only stale authorization yields a refreshing 503, even when upgrade logs are throttled', async t => {
  const { material: tls } = await generateTlsMaterial('fixture', ['100.64.0.1']);
  const reasons = [];
  let reason = 'provider-missing';
  const transport = new MobileTransport({
    tls, bindHost: '100.64.0.1', port: 0, platformRequired: true, isPlatformAvailable: () => false,
    platformUnavailableReason: () => reason, onPlatformUnavailableUpgrade: value => reasons.push(value),
  }, {}, () => {});
  const listen = Server.prototype.listen;
  const shim = t.mock.method(Server.prototype, 'listen', function (port, host, callback) {
    return listen.call(this, port, '127.0.0.1', callback);
  });
  const { port } = await transport.start();
  shim.mock.restore();
  t.after(() => transport.stop());
  const upgrade = () => new Promise((resolve, reject) => {
    get({ host: '127.0.0.1', port, path: '/mobile/v3', ca: tls.certPem, agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket' } }, response => {
      response.resume();
      resolve(response);
    }).on('error', reject);
  });
  assert.equal((await upgrade()).headers['x-cetus-error'], 'authority/unavailable');
  reason = 'checkpoint-stale';
  const response = await upgrade();
  assert.equal(response.statusCode, 503);
  assert.equal(response.headers['retry-after'], '5');
  assert.equal(response.headers['x-cetus-error'], 'authority/refreshing');
  assert.deepEqual(reasons, ['provider-missing', 'checkpoint-stale']);
});
