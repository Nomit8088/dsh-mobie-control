import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Bridge } from '../../../packages/dsh-mobile-bridge/src/bridge.ts';

function assertUnmanaged({ home, dataDir, ctx }) {
  assert.equal(ctx.get('mobilePlatformProviderIdentity'), undefined);
  assert.equal(existsSync(join(home, 'sessions', '.cetus-fixed-owner.v1')), false);
  const forbidden = /^(?:platform-|bridge-state\.|task-host\.|knowledge-host\.|dispatch-)/i;
  assert.ok(!readdirSync(dataDir).some(name => forbidden.test(name)));
}

// Direct class entry, with the kernel choosing the admin port. No Web plugin entry or WebServer.
export async function withBridge(host, tcp, evidence, run) {
  const { ctx, dataDir, signal } = host;
  const original = ctx.reflect._getImpl('sessionPersistence', true);
  const listeners = tcp.listeners;
  const before = new Set(readdirSync(dataDir));
  assertUnmanaged(host);
  const bridge = new Bridge(ctx, { dataDir, adminPort: 0, platformControlEnabled: false });
  let domain;
  try {
    await bridge.start();
    assert.equal(tcp.listeners, listeners + 1 + Number(!!host.lan?.port));
    assert.deepEqual(new Set(readdirSync(dataDir)), before.add('admin.token'));
    const { adminUrl, wsUrl, hostPubKey } = bridge.adminInfo();
    assert.equal(wsUrl, '');
    assert.equal(hostPubKey, undefined);
    assert.equal(bridge.adminDebug().platform, null);
    assert.match(adminUrl, /^http:\/\/127\.0\.0\.1:[1-9]\d*\/admin$/);
    const url = `${adminUrl}/health`;
    const anonymous = await fetch(url, { signal, redirect: 'error' });
    assert.equal(anonymous.status, 401);
    await anonymous.body.cancel();
    const response = await fetch(url, { signal, redirect: 'error', headers: { authorization: `Bearer ${bridge.adminToken}` } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
    evidence.loopbackAdmin = true;
    const deps = bridge.personalDependencies();
    domain = await deps.domain();
    assert.equal(ctx.reflect._getImpl('sessionPersistence', true), original);
    return await run(deps, bridge);
  } finally {
    await bridge.stop();
    assert.equal(tcp.listeners, listeners);
    assert.throws(() => bridge.personalDependencies(), { code: 'permission/denied' });
    if (domain) assert.throws(domain.recheck, { code: 'permission/denied' });
    assert.equal(ctx.reflect._getImpl('sessionPersistence', true), original);
    assertUnmanaged(host);
    evidence.managedRecords = 0;
    evidence.bridgeStopped = true;
  }
}
