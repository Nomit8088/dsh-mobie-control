import test from 'node:test';
import assert from 'node:assert/strict';
import { AdminServer, isLoopback } from '../src/admin.ts';

test('isLoopback accepts only IPv4 and IPv6 loopback literals', () => {
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('100.64.0.1'), false);
  assert.equal(isLoopback(undefined), false);
});

test('AdminServer serves JSON diagnostics on loopback with bearer or query token and 404s removed v2 routes', async (t) => {
  const token = 'secret-admin-token';
  const admin = new AdminServer({
    info: async () => ({ hostId: 'host_1', transport: 'mobile/v3' }),
    debug: () => ({ state: 'ready' }),
    token: () => token,
    log() {},
  });
  await admin.start('127.0.0.1', 0);
  t.after(() => admin.stop());

  const unauth = await fetch(`${admin.url}/info`);
  assert.equal(unauth.status, 401);

  const wrong = await fetch(`${admin.url}/debug`, {
    headers: { authorization: 'Bearer wrong-token' },
  });
  assert.equal(wrong.status, 401);

  const infoRes = await fetch(`${admin.url}/info`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(infoRes.status, 200);
  assert.deepEqual(await infoRes.json(), { hostId: 'host_1', transport: 'mobile/v3' });

  const debugRes = await fetch(`${admin.url}/debug?token=${encodeURIComponent(token)}`);
  assert.equal(debugRes.status, 200);
  assert.deepEqual(await debugRes.json(), { state: 'ready' });

  const healthRes = await fetch(`${admin.url}/health`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(typeof health.now, 'number');

  for (const removed of ['/admin/bindings', '/admin/revoke', '/admin/account', '/']) {
    const base = admin.url.replace(/\/admin$/, '');
    const res = await fetch(`${base}${removed}?token=${encodeURIComponent(token)}`);
    assert.equal(res.status, 404, removed);
  }
});
