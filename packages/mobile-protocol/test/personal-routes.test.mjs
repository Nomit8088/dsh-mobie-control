import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import * as p from '../lib/index.js';

const bytes = (n, fill) => Buffer.alloc(n, fill).toString('base64url');
const identity = { targetId: bytes(16, 1), kind: 'workbench', pin: bytes(32, 3), signKey: bytes(32, 2) };
const peer = { ...identity, grantRev: 1, bindingId: bytes(16, 4), connectionId: bytes(16, 5) };
const value = { targetId: peer.targetId, routeRev: 2, routes: [
  { routeId: bytes(16, 6), kind: 'lan', host: '192.168.1.10', port: 12345 },
  { routeId: bytes(16, 7), kind: 'systemVpn', host: '100.66.0.1', port: 34567 },
] };

test('personal routes are signed for the active grant and never update a pin or target', () => {
  const keys = generateKeyPairSync('ed25519');
  const text = p.personalRoutesText(peer, value);
  assert.match(text, /^cetus\/personal\/v1\/routes\n/);
  const sig = sign(null, Buffer.from(text), keys.privateKey);
  const reply = { ...value, proof: sig.toString('base64url') };
  assert.deepEqual(p.parsePersonalRoutes(reply, identity.targetId, 2), reply);
  assert.equal(p.parsePersonalRoutes(reply, identity.targetId, 3), null);
  assert.equal(p.parsePersonalRoutes(reply, bytes(16, 9), 1), null);
  for (const change of [{ grantRev: 2 }, { bindingId: bytes(16, 2) }, { connectionId: bytes(16, 7) }, { pin: bytes(32, 9) }]) {
    assert.equal(verify(null, Buffer.from(p.personalRoutesText({ ...peer, ...change }, value)), keys.publicKey, sig), false);
  }
  const changed = structuredClone(value);
  changed.routes[1].port++;
  assert.equal(verify(null, Buffer.from(p.personalRoutesText(peer, changed)), keys.publicKey, sig), false);
  for (const patch of [{ pin: identity.pin }, { host: '192.168.1.10:80' }, { kind: 'embedded' }, { port: 0 },
    { host: '100.64.0.1' }, { host: 'localhost' }, { host: '10.1.2.3?x' }, { host: '169.254.1.1' }, { host: '203.0.113.1' }]) {
    assert.equal(p.parsePersonalRoutes({ ...reply, routes: [{ ...value.routes[0], ...patch }] }, identity.targetId, 1), null);
  }
  assert.equal(p.parsePersonalRoutes({ ...reply, routes: [value.routes[1], value.routes[1]] }, identity.targetId, 1), null);
  assert.equal(p.parsePersonalRoutes({ ...reply, routes: [] }, identity.targetId, 1).routes.length, 0);
});

test('routes are read only and cannot request arbitrary destinations', () => {
  const req = { t: 'req', id: 'route', method: 'personal/routes/get', args: {} };
  assert.deepEqual(p.parsePersonalRpc(req, 'workbench'), req);
  assert.equal(p.parsePersonalRpc({ ...req, args: { host: '192.168.1.2' } }, 'workbench'), null);
  assert.equal(p.parsePersonalRpc({ ...req, operationId: '1'.repeat(32) }, 'bot'), null);
});
