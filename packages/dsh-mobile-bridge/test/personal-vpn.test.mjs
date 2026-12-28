import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { isPersonalId, parsePersonalRoutes, personalRoutesText, verifyText, b64urlDecode } from '@dsh-mobile/protocol';
import { personalKeys } from '@dsh-mobile/protocol/personal-network';
import { generateTlsMaterial } from '../src/tls.ts';

const domain = 'a'.repeat(64);
const host = '100.65.4.5';
const own = () => {};
const address = ip => ({ address: ip, family: 'IPv4', internal: false, cidr: `${ip}/24`, mac: '00:00:11:22:33:44' });
const bytes = n => Buffer.alloc(n, 7).toString('base64url');

async function fixture(t) {
  const { PersonalVpn } = await import('@dsh-mobile/protocol/personal-vpn');
  const root = realpathSync.native(mkdtempSync(join(process.cwd(), '.test-personal-vpn-')));
  const dir = join(root, 'personal');
  const keys = await personalKeys(dir, 'workbench', async () => (await generateTlsMaterial('fixture', [])).material);
  const lan = { host: '192.168.1.2', port: 4040, fingerprint: bytes(32), close: () => assert.fail('LAN must remain open') };
  const adapters = { lan: [address(lan.host)], vpn: [address(host)], local: [address('10.0.1.9')], invalid: [address('203.0.113.1')] };
  const interfaces = t.mock.method(os, 'networkInterfaces', () => adapters);
  syncBuiltinESMExports();
  const state = { servers: [], afterListen: undefined };
  // Exercise the actual listener validation and callbacks without changing or opening a network interface.
  t.mock.method(https.Server.prototype, 'listen', function (options, done) {
    state.servers.push(this);
    assert.equal(options.exclusive, true);
    this.address = () => ({ address: options.host, port: options.port || 5000 + state.servers.length });
    state.afterListen?.();
    done();
    return this;
  });
  const list = [];
  const target = { close: () => assert.fail('shared target must remain active') };
  function make(overrides = {}) {
    const vpn = new PersonalVpn(dir, overrides.keys ?? keys, target, overrides.lan ?? lan, overrides.domain ?? domain, WebSocketServer);
    list.push(vpn);
    return vpn;
  }
  t.after(async () => {
    interfaces.mock.restore();
    syncBuiltinESMExports();
    for (const vpn of list) await vpn.close();
    keys.store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 2 });
  });
  return { state, make, dir, keys, lan, adapters };
}

test('VPN requires a distinct, explicitly chosen, uniquely available interface and a current owner', async t => {
  const { make, dir, state, adapters, lan } = await fixture(t);
  const before = readdirSync(dir);
  const vpn = make();
  await vpn.restore();
  assert.deepEqual(readdirSync(dir), before);
  assert.deepEqual(vpn.status().vpnAddresses.sort(), ['10.0.1.9', host]);
  for (const ip of [lan.host, '0.0.0.0', '127.0.0.1', '100.128.0.1', '203.0.113.1', '10.1.1.1', 'desk.ts.net']) {
    await assert.rejects(vpn.enable(ip, own));
  }
  adapters.other = [address(host)];
  await assert.rejects(vpn.enable(host, own));
  delete adapters.other;
  await assert.rejects(vpn.enable(host, () => { throw new Error('owner expired'); }));
  assert.equal(state.servers.length, 0);
  let current = true;
  state.afterListen = () => { current = false; };
  await assert.rejects(vpn.enable(host, () => { if (!current) throw new Error('owner expired'); }));
  assert.equal(vpn.status().vpnHost, undefined);
  assert.equal(vpn.routes().routes.length, 1);
  await vpn.close();
  await make().restore();
  assert.equal(state.servers.length, 1);
});

test('signed routes bind the target and endpoint types, survive restart and advance on VPN removal and LAN change', async t => {
  const { make, keys, lan, state } = await fixture(t);
  const vpn = make();
  const initial = vpn.routes();
  assert.equal(initial.routes.length, 1);
  await vpn.enable(host, own);
  const active = vpn.routes();
  assert.ok(active.routeRev > initial.routeRev);
  assert.equal(active.targetId, keys.identity.targetId);
  assert.deepEqual(active.routes[0], initial.routes[0]);
  assert.deepEqual(active.routes.map(({ kind, host }) => [kind, host]), [['lan', lan.host], ['systemVpn', host]]);
  assert.equal(active.routes[1].port, vpn.status().vpnPort);
  assert.notEqual(active.routes[0].routeId, active.routes[1].routeId);
  assert.ok(active.routes.every(r => isPersonalId(r.routeId)));
  const peer = { ...keys.identity, bindingId: bytes(16), grantRev: 1, connectionId: bytes(16) };
  const text = personalRoutesText(peer, active);
  const proof = keys.sign(text);
  assert.ok(await verifyText(b64urlDecode(keys.identity.signKey), text, proof));
  assert.ok(parsePersonalRoutes({ ...active, proof }, active.targetId, active.routeRev));
  await vpn.close();
  const restored = make();
  await restored.restore();
  assert.deepEqual(restored.routes(), active);
  assert.equal(state.servers.length, 2);
  await restored.disable();
  const disabled = restored.routes();
  assert.ok(disabled.routeRev > active.routeRev);
  assert.deepEqual(disabled.routes, initial.routes);
  await restored.close();
  const after = make({ lan: { ...lan, port: lan.port + 1 } });
  await after.restore();
  assert.equal(after.status().vpnHost, undefined);
  assert.ok(after.routes().routeRev > disabled.routeRev);
  assert.notEqual(after.routes().routes[0].routeId, initial.routes[0].routeId);
  assert.equal(state.servers.length, 2);
});

test('restart rejects a different identity, domain, interface fingerprint or modified preference without opening another listener', async t => {
  const { make, keys, dir, adapters, state, lan } = await fixture(t);
  const first = make();
  await first.enable(host, own);
  await first.close();
  for (const overrides of [{ domain: 'b'.repeat(64) }, { lan: { ...lan, port: 4041 } },
    { keys: { ...keys, identity: { ...keys.identity, pin: bytes(32) } } }]) {
    const next = make(overrides);
    await next.restore();
    assert.equal(next.status().vpnHost, undefined);
    await next.close();
  }
  adapters.vpn[0].mac = 'aa:bb:cc:00:00:00';
  const changed = make();
  await changed.restore();
  assert.equal(changed.status().vpnHost, undefined);
  await changed.close();
  adapters.vpn[0] = address(host);
  const file = join(dir, 'routes.json');
  const raw = readFileSync(file, 'utf8');
  writeFileSync(file, raw.replace(host, '10.0.1.9'));
  const damaged = make();
  await damaged.restore();
  assert.equal(damaged.status().vpnHost, undefined);
  assert.equal(state.servers.length, 1);
});

test('VPN loss retires its connections and a stale listener cannot retire the next activation', async t => {
  const { make, state, adapters } = await fixture(t);
  const vpn = make();
  await vpn.enable(host, own);
  const before = vpn.routes();
  const old = state.servers[0];
  let retired = 0;
  // Register the synthetic transport with the listener's socket tracker, bypassing Node's TLS parser.
  old.listeners('connection').at(-1)({ once() {}, destroy() { retired++; } });
  old.emit('error', new Error('test offline'));
  assert.equal(retired, 1);
  assert.equal(vpn.status().vpnHost, undefined);
  assert.ok(vpn.routes().routeRev > before.routeRev);
  assert.deepEqual(vpn.routes().routes, [before.routes[0]]);
  await vpn.enable('10.0.1.9', own);
  old.emit('error', new Error('old socket'));
  assert.equal(vpn.status().vpnHost, '10.0.1.9');
  delete adapters.local;
  assert.deepEqual(vpn.routes().routes, [before.routes[0]]);
  assert.equal(vpn.status().vpnHost, undefined);
});

test('closing while a VPN bind is pending cannot publish or restore a late listener', async t => {
  const { make, state } = await fixture(t);
  const vpn = make();
  const opening = vpn.enable(host, own);
  const stop = vpn.close();
  await assert.rejects(opening);
  await stop;
  assert.throws(() => vpn.routes(), { code: 'authority/unavailable' });
  await make().restore();
  assert.equal(state.servers.length, 1);
});
