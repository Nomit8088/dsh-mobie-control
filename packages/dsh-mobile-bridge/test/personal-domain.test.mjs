import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { AdminServer } from '../src/admin.ts';
import { Bridge } from '../src/bridge.ts';
import { Config } from '../src/config.ts';
import { OwnerEventClient } from '../src/owner-client.ts';
import { FixedOwnerDomain } from '../src/platform-fixed-owner.ts';
import { apply as applyProvider, name as providerName, serviceName } from '../src/platform-provider.ts';
import { MobileTransport, decideTransportUpgrade } from '../src/transport.ts';

function fixture(t) {
  const home = realpathSync.native(mkdtempSync(join(process.cwd(), '.personal-domain-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'sessions');
  const dir = join(home, 'profiles', 'personal-rc1');
  const dataDir = join(home, 'mobile-bridge');
  for (const path of [root, dir, dataDir]) mkdirSync(path, { recursive: true });
  return { home, root, dir, dataDir };
}

function mockNetwork(t, addresses = []) {
  const interfaces = t.mock.method(os, 'networkInterfaces', () => ({ fixture: addresses.map(address => ({ address, internal: false })) }));
  syncBuiltinESMExports();
  t.after(() => { interfaces.mock.restore(); syncBuiltinESMExports(); });
  t.mock.method(OwnerEventClient.prototype, 'start', async () => {});
  const admin = t.mock.method(AdminServer.prototype, 'start', async () => {});
  const transport = t.mock.method(MobileTransport.prototype, 'start', async function () {
    return { wsUrl: '', listenAddress: this.deps.bindHost, port: this.deps.port };
  });
  return { admin, transport };
}

const host = () => ({ sessionController: {}, get() {}, on() {}, webServer: {}, userQuestions: {}, connection: {} });
const denied = { code: 'permission/denied' };

test('management storage inside the host history must fail before writing admin or platform state', async t => {
  mockNetwork(t);
  const { home, root } = fixture(t);
  const ctx = { ...host(), get: name => name === 'profileContext' ? { home } : undefined };
  for (const dataDir of [root, join(root, 'nested', 'data')]) {
    const bridge = new Bridge(ctx, { dataDir });
    try { await assert.rejects(bridge.start(), denied); } finally { await bridge.stop(); }
    assert.deepEqual(readdirSync(root), []);
  }
});

test('personal owner events require explicit enable, usable freshness and stable loopback origin', async t => {
  mockNetwork(t);
  const { dataDir } = fixture(t);
  let origin = 'http://192.168.0.5:3000';
  const ctx = { ...host(), get: name => name === 'typertGateway' ? { getPendingRemoteEvents: () => [] } : undefined,
    webServer: { getOrigin: () => origin }, userQuestions: { answer() {} }, emit() {} };
  const bridge = new Bridge(ctx, { dataDir });
  try {
    await bridge.start();
    const deps = bridge.personalDependencies();
    const starts = OwnerEventClient.prototype.start.mock;
    assert.equal(starts.callCount(), 0);
    assert.equal(deps.ownerReady, false);
    await deps.enableLocal();
    assert.equal(starts.callCount(), 0);
    await deps.disableLocal();
    origin = 'http://127.0.0.1:3000';
    await deps.enableLocal();
    assert.equal(starts.callCount(), 1);
    assert.ok(deps.pending);
    assert.equal(deps.pending.deps.personal, true);
    assert.equal(deps.pending.deps.strictApprovalEvidence, true);
    origin = 'http://127.0.0.1:3001';
    assert.throws(() => bridge.owner.deps.getOrigin());
    await deps.disableLocal();
    assert.equal(deps.ownerReady, false);
    assert.equal(deps.pending, undefined);
  } finally { await bridge.stop(); }
});

test('offline activation loads local admin and host services without any business listener or platform bootstrap', async t => {
  const { admin, transport } = mockNetwork(t, ['192.168.11.1']);
  for (const config of [{}, { platformId: 'configured', platformOrigin: 'https://gateway.example.invalid' }, { host: '192.168.11.1' }]) {
    const { dataDir } = fixture(t);
    const ctx = host();
    const bridge = new Bridge(ctx, Config({ ...config, dataDir }));
    const platform = t.mock.method(bridge, 'startPlatformPlane', async () => {});
    try {
      await bridge.start();
      const deps = bridge.personalDependencies();
      assert.equal(deps.ctx, ctx);
      assert.equal(deps.controller, ctx.sessionController);
      assert.equal(deps.dataDir, dataDir);
      assert.equal(typeof deps.sessions.prompt, 'function');
      assert.equal(typeof deps.workspaces.captureSessionEnvironment, 'function');
      assert.equal(platform.mock.callCount(), 0);
      assert.equal(transport.mock.callCount(), 0);
      assert.equal(admin.mock.calls.at(-1).arguments[0], '127.0.0.1');
      assert.equal(bridge.adminInfo().wsUrl, '');
      assert.equal(bridge.adminInfo().hostPubKey, undefined);
      assert.deepEqual(readdirSync(dataDir), ['admin.token']);
      await assert.rejects(deps.domain(), denied);
      assert.ok(!bridge.adminDebug().logs.some(line => line.includes(bridge.adminToken) || line.includes('tailnet bridge ready')));
    } finally { await bridge.stop(); }
    assert.throws(() => bridge.personalDependencies(), denied);
  }
  assert.equal(admin.mock.callCount(), 3);
});

test('admin cannot bind to LAN even if requested and an unconfigured Tailnet route still refuses with 404', async t => {
  const { admin, transport } = mockNetwork(t, ['100.64.0.8']);
  const { dataDir } = fixture(t);
  const bridge = new Bridge(host(), { dataDir, adminHost: '0.0.0.0' });
  try {
    await bridge.start();
    assert.equal(admin.mock.callCount(), 0);
    assert.equal(transport.mock.callCount(), 1);
    const { deps } = transport.mock.calls[0].this;
    assert.equal(deps.bindHost, '100.64.0.8');
    assert.equal(decideTransportUpgrade('/mobile/v3', deps.platformRequired, deps.isPlatformAvailable()).status, 404);
    assert.equal(deps.platformTransport, undefined);
    assert.equal(bridge.hostIdentity, undefined);
  } finally { await bridge.stop(); }
});

test('a managed Tailnet listener still requires platform authority and never grants personal access', async t => {
  const { transport } = mockNetwork(t, ['100.64.0.8']);
  const { dataDir } = fixture(t);
  const bridge = new Bridge(host(), {
    dataDir, host: '100.64.0.8', platformId: 'fixture', platformOrigin: 'https://gateway.example.invalid', platformControlEnabled: false,
  }, { transport: { async send() { throw new Error('synthetic offline'); } } });
  try {
    await bridge.start();
    assert.equal(transport.mock.callCount(), 1);
    const { deps } = transport.mock.calls[0].this;
    assert.equal(deps.bindHost, '100.64.0.8');
    assert.equal(decideTransportUpgrade('/mobile/v3', deps.platformRequired, deps.isPlatformAvailable()).status, 503);
    assert.ok(deps.platformTransport);
    await assert.rejects(bridge.personalDependencies().domain(), denied);
  } finally { await bridge.stop(); }
});

const runtimeRoot = process.env.DSH_PHASE_A_RUNTIME_ROOT;
const rc1 = { skip: runtimeRoot ? false : 'set DSH_PHASE_A_RUNTIME_ROOT to an RC1 installation' };

async function native(t) {
  const { bindPersonalDomain } = await import('../src/personal-domain.ts');
  const { home, root, dir, dataDir } = fixture(t);
  const installed = name => import(pathToFileURL(join(runtimeRoot, 'node_modules/@deepseek-ai', name, 'lib/index.js')).href);
  const { Context } = await installed('cordis');
  const jsonl = await installed('dsh-session-persistence-jsonl');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const profile = { home, dir, name: 'personal-rc1', installAnchor: join(runtimeRoot, 'package.json'), runtimeVersion: '0.4.0-rc.1' };
  ctx.provide('profileContext', profile);
  const mount = async (path = root) => {
    const fiber = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root: path });
    await fiber.await();
    return fiber;
  };
  const bind = (config = {}) => bindPersonalDomain({ reader: ctx, dataDir, config });
  return { ctx, root, home, dataDir, profile, mount, bind };
}

test('Cordis trace proxies can change without replacing the live controller; actual service replacement revokes access', rc1, async t => {
  mockNetwork(t);
  const { ctx, dataDir, mount } = await native(t);
  await mount();
  const value = { [Symbol.for('cordis.tracker')]: {} };
  const unmount = ctx.provide('sessionController', value);
  assert.notEqual(ctx.sessionController, ctx.sessionController);
  const bridge = new Bridge(ctx, { dataDir });
  try {
    await bridge.start();
    const deps = bridge.personalDependencies();
    const domain = await deps.domain();
    domain.recheck();
    await unmount();
    ctx.provide('sessionController', { ...value });
    assert.throws(domain.recheck, denied);
    await assert.rejects(deps.domain(), denied);
    await assert.rejects(bridge.personalDependencies().domain(), denied);
  } finally { await bridge.stop(); }
});

test('read-only admission never mounts a backend and verifies materialized session coordinates against native JSONL', rc1, async t => {
  const { ctx, root, dataDir, bind, mount } = await native(t);
  await assert.rejects(bind(), denied);
  assert.equal(ctx.get('sessionPersistence'), undefined);
  await mount();
  const original = ctx.reflect._getImpl('sessionPersistence', true);
  const empty = await bind();
  await assert.rejects(empty.checkSession('missing'), denied);
  const handle = await ctx.get('sessionPersistence').create({ version: 4, id: 'allowed', createdAt: 10, isSeeded: false });
  await assert.rejects(empty.checkSession('allowed'), denied, 'pending memory-only session is not a durable grant target');
  await handle.flush();
  await handle.close();
  const files = readdirSync(root, { recursive: true });
  const current = await bind();
  assert.equal(current.digest, empty.digest);
  assert.match(current.digest, /^[0-9a-f]{64}$/);
  const id = await empty.checkSession('allowed');
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, await current.checkSession('allowed'));
  current.recheckSession('allowed', id);
  assert.throws(() => current.recheckSession('wrong', id), denied);
  assert.throws(() => current.recheckSession('allowed', '0'.repeat(64)), denied);
  await assert.rejects(current.checkSession('missing'), denied);
  current.recheck();
  assert.equal(ctx.reflect._getImpl('sessionPersistence', true), original);
  assert.equal(ctx.get(serviceName), undefined);
  assert.deepEqual(readdirSync(root, { recursive: true }), files);
  assert.deepEqual(readdirSync(dataDir), []);
  const { location } = await ctx.get('sessionPersistence').stat('allowed');
  const oldPath = join(dataDir, 'previous');
  renameSync(location.path, oldPath);
  copyFileSync(oldPath, location.path);
  assert.throws(() => current.recheckSession('allowed', id), denied);
  await assert.rejects(current.checkSession('allowed'), denied);
  assert.notEqual(await (await bind()).checkSession('allowed'), id, 'same id over a copied log needs a new grant');
});

test('managed hints, active provider, shared authority, fixed owner or damaged ownership evidence block personal use', rc1, async t => {
  const { ctx, root, home, dataDir, bind, mount } = await native(t);
  await mount();
  for (const config of [{ platformId: 'p' }, { platformOrigin: 'https://gateway.example.invalid' }, { platformProviderEnabled: true },
    { platformHistoryRoot: root }, { personalBot: {} }, { platformTaskWritesEnabled: true }]) await assert.rejects(bind(config), denied);
  const domain = await bind();
  const dispose = ctx.provide(serviceName, {});
  await assert.rejects(bind(), denied);
  assert.throws(domain.recheck, denied);
  await dispose();
  assert.throws(domain.recheck, denied, 'old grant stays invalid');
  const other = join(home, 'different');
  mkdirSync(other);
  const pending = await bind();
  const provider = ctx.plugin({ name: providerName, apply: applyProvider }, { root: other, runtimeRoot });
  await provider.await();
  assert.equal(ctx.get(serviceName), undefined, 'the mismatched provider did not issue an identity');
  assert.throws(pending.recheck, denied, 'a configured provider still blocks personal admission');
  await assert.rejects(bind(), denied);
  await provider.dispose();
  for (const name of ['platform-authority.json', 'platform-authority.json.witness', 'platform-trust.json', 'platform-domain-catalog.sqlite', 'bridge-state.json']) {
    const live = await bind();
    const file = join(dataDir, name);
    writeFileSync(file, '{"mode":"shared"}');
    assert.throws(live.recheck, denied);
    await assert.rejects(bind(), denied);
    rmSync(file);
  }
  const unclaimed = await bind();
  new FixedOwnerDomain(root).claim({ platformId: 'p', ownerId: 'owner', hostId: 'host', operationId: 'claim', authorityPath: join(dataDir, 'authority') });
  assert.throws(unclaimed.recheck, denied);
  await assert.rejects(bind(), denied);
  rmSync(join(root, '.cetus-fixed-owner.v1'));
  await assert.rejects(bind(), denied, 'external witness alone also blocks admission');
});

test('profile change, different root, replaced directory, unmount and remount invalidate admission', rc1, async t => {
  const { ctx, root, profile, home, bind, mount } = await native(t);
  const other = join(home, 'other');
  mkdirSync(other);
  const wrong = await mount(other);
  await assert.rejects(bind(), denied);
  await wrong.dispose();
  const stock = await mount();
  for (const [key, changed] of [['installAnchor', join(other, 'package.json')], ['name', 'other'], ['dir', other], ['home', other], ['runtimeVersion', '0.4.0']]) {
    const domain = await bind();
    const old = profile[key];
    profile[key] = changed;
    assert.throws(domain.recheck, denied, key);
    profile[key] = old;
    assert.throws(domain.recheck, denied, key);
  }
  const initial = await bind();
  await stock.dispose();
  await mount();
  assert.throws(initial.recheck, denied);
  assert.ok(ctx.get('sessionPersistence'));
  const beforeSwap = await bind();
  renameSync(root, join(home, 'old-history'));
  mkdirSync(root);
  assert.throws(beforeSwap.recheck, denied);
  assert.notEqual((await bind()).digest, beforeSwap.digest);
  const second = join(home, 'profiles', 'second');
  mkdirSync(second);
  const isolated = await bind();
  writeFileSync(join(second, 'package.json'), '{}');
  assert.throws(isolated.recheck, denied);
  await assert.rejects(bind(), denied);
});
