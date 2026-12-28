import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { personalKeys, writePersonalFile } from '@dsh-mobile/protocol/personal-network';
import { PersonalVpn } from '@dsh-mobile/protocol/personal-vpn';
import { Bridge } from '../src/bridge.ts';
import { bindPersonalDomain } from '../src/personal-domain.ts';
import { PersonalService } from '../src/personal-service.ts';
import { assertPersonalReleased, isPersonalRetired, personalTransitionStatus, releasePersonalDomain, withManagedAdmission } from '../src/personal-transition.ts';
import { BridgeStore, newStoreData } from '../src/store.ts';
import { generateTlsMaterial } from '../src/tls.ts';

const denied = { code: 'permission/denied' };
const runtime = process.env.DSH_PHASE_A_RUNTIME_ROOT ?? process.env.DSH_INSTALL_DIR;
const rc1 = { skip: !runtime && 'requires an isolated RC1 JSONL mount' };
const bytes = n => Buffer.alloc(n, 7).toString('base64url');
const device = { bindingId: bytes(16), deviceKey: bytes(32), deviceName: 'phone', witness: 'synthetic',
  scope: { rules: [{ type: 'session', id: 'synthetic', actions: ['session.read'] }] } };
const paths = root => readdirSync(root, { recursive: true }).sort();
const contents = root => paths(root).flatMap(name => {
  const file = join(root, name);
  return lstatSync(file).isFile() ? [[name, readFileSync(file)]] : [];
});
const tmp = t => {
  const home = realpathSync.native(mkdtempSync(join(process.cwd(), '.personal-transition-')));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  return home;
};

test('X03 legacy managed installations with no personal evidence keep their original startup path', async t => {
  const dataDir = tmp(t);
  writeFileSync(join(dataDir, 'bridge-state.json'), 'managed fixture');
  const before = contents(dataDir);
  const ctx = { get: () => undefined };
  assert.equal(await personalTransitionStatus(ctx, dataDir), 'unused');
  await assertPersonalReleased(ctx, dataDir);
  assert.equal(await withManagedAdmission(ctx, dataDir, async () => 42), 42);
  await assert.rejects(releasePersonalDomain(ctx, dataDir, () => {}), denied);
  assert.deepEqual(contents(dataDir), before);
  mkdirSync(join(dataDir, 'personal'));
  await assert.rejects(assertPersonalReleased(ctx, dataDir), denied);
  assert.deepEqual(contents(dataDir), before);
});

let tls;
async function fixture(t, custom = false) {
  const home = tmp(t), root = join(home, 'sessions'), dir = join(home, 'profiles', 'test');
  const dataDir = join(home, custom ? 'custom-bridge' : 'mobile-bridge'), personal = join(dataDir, 'personal');
  for (const path of [root, dir, dataDir]) mkdirSync(path, { recursive: true });
  const installAnchor = realpathSync.native(join(runtime, 'package.json'));
  const load = createRequire(installAnchor), { Context } = load('@deepseek-ai/cordis');
  const jsonl = load('@deepseek-ai/dsh-session-persistence-jsonl');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const profile = { home, name: 'test', dir, installAnchor, runtimeVersion: '0.4.0-rc.1' };
  ctx.provide('profileContext', profile);
  await ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root }).await();
  const bind = (path = dataDir) => bindPersonalDomain({ reader: ctx, dataDir: path, config: {} });
  const status = () => personalTransitionStatus(ctx, dataDir);
  const assertReleased = () => assertPersonalReleased(ctx, dataDir);
  const release = (guard = () => {}) => releasePersonalDomain(ctx, dataDir, guard);
  const open = async () => {
    const keys = await personalKeys(personal, 'workbench', async () => (await (tls ??= generateTlsMaterial('test', []))).material);
    t.after(() => keys.store.close());
    return keys;
  };
  const enroll = async () => {
    const domain = await bind();
    const keys = await open();
    await domain.reserve(keys.identity);
    const lan = { host: '192.168.10.1', port: 2345, fingerprint: bytes(32) };
    const vpn = new PersonalVpn(personal, keys, {}, lan, domain.digest, undefined);
    vpn.routes();
    await vpn.close();
    writePersonalFile(join(personal, 'listener.json'), 'null');
    return { ...keys, domain };
  };
  return { home, root, ctx, profile, personal, dataDir, bind, status, release, assertReleased, open, enroll };
}

test('X03 no configuration alone can transfer the domain and an active or disabled-but-bound owner blocks managed startup', rc1, async t => {
  const f = await fixture(t);
  const { store, domain } = await f.enroll();
  assert.equal(await f.status(), 'blocked');
  await assert.rejects(f.release(), denied);
  store.bind(device);
  store.close();
  const before = contents(f.home);
  let initialized = 0;
  await assert.rejects(withManagedAdmission(f.ctx, f.dataDir, async () => { initialized++; }), denied);
  await assert.rejects(f.release(), denied);
  assert.equal(initialized, 0);
  assert.deepEqual(contents(f.home), before);
  const offline = await f.open();
  offline.store.revoke(device.bindingId, 1);
  offline.store.close();
  assert.equal(await f.status(), 'ready');
  assert.equal(isPersonalRetired(f.ctx, f.dataDir), false);
  const disabled = contents(f.home);
  await assert.rejects(f.assertReleased(), denied);
  let guards = 0;
  await assert.rejects(f.release(() => { if (++guards === 2) throw Error('owner changed'); }), denied);
  assert.equal(guards, 2);
  assert.deepEqual(contents(f.home), disabled);
  domain.recheck();
  const history = contents(f.root);
  await f.release();
  assert.equal(await f.status(), 'released');
  await f.assertReleased();
  assert.equal(await withManagedAdmission(f.ctx, f.dataDir, async () => ++initialized), 1);
  assert.throws(domain.recheck, denied);
  await assert.rejects(f.bind(), denied);
  assert.deepEqual(contents(f.root), history);
  assert.deepEqual(paths(f.root), []);
});

test('X03 Bridge.start refuses before any platform initialization, credential change or listener startup', rc1, async t => {
  const f = await fixture(t);
  const { store } = await f.enroll();
  store.close();
  f.ctx.provide('sessionController', {});
  const network = t.mock.method(os, 'networkInterfaces', () => ({ fixture: [{ address: '100.64.0.8', internal: false }] }));
  syncBuiltinESMExports();
  const before = contents(f.home);
  const bridge = new Bridge(f.ctx, { dataDir: f.dataDir, host: '100.64.0.8', platformId: 'test', platformOrigin: 'https://example.invalid' });
  const init = t.mock.method(bridge, 'initializeStore', async () => assert.fail('must not open a managed identity'));
  try { await assert.rejects(bridge.start(), denied); }
  finally { network.mock.restore(); syncBuiltinESMExports(); await bridge.stop(); }
  assert.equal(init.mock.callCount(), 0);
  assert.deepEqual(contents(f.home), before);
});

test('X03 local management requires an explicit release and refuses offline writes after a rollback', rc1, async t => {
  const f = await fixture(t);
  const { store } = await f.enroll();
  store.bind(device);
  store.close();
  const previous = contents(f.personal).filter(([file]) => file.endsWith('.sqlite'));
  const network = t.mock.method(os, 'networkInterfaces', () => ({}));
  syncBuiltinESMExports();
  const service = new PersonalService({ ctx: f.ctx, dataDir: f.dataDir, domain: f.bind,
    sessions: { listVisible: async () => [] }, workspaces: { available: false } }, 'fixture');
  try {
    const status = await service.execute({ action: 'status' });
    assert.equal(status.transition, 'blocked');
    const revoke = { action: 'revoke', bindingId: device.bindingId, expectedRev: 1 };
    const stopped = await service.execute({ ...revoke, revision: status.revision });
    assert.equal(stopped.transition, 'ready');
    await assert.rejects(service.execute({ action: 'release', revision: stopped.revision }), { code: 'protocol/args-invalid' });
    await assert.rejects(f.assertReleased(), denied);
    const release = { action: 'release', confirm: 'retire-personal' };
    const retired = await service.execute({ ...release, revision: stopped.revision });
    assert.equal(retired.transition, 'released');
    await f.assertReleased();
    for (const [path, bytes] of previous) writeFileSync(join(f.personal, path), bytes);
    const before = contents(f.home);
    const rolledBack = await service.execute({ action: 'status' });
    assert.equal(rolledBack.transition, 'blocked');
    assert.deepEqual(rolledBack.devices, []);
    for (const action of [revoke, { action: 'disable' }, release]) {
      await assert.rejects(service.execute({ ...action, revision: rolledBack.revision }), denied);
    }
    await assert.rejects(f.assertReleased(), denied);
    assert.deepEqual(contents(f.home), before);
  } finally { await service.stop(); network.mock.restore(); syncBuiltinESMExports(); }
});

test('X03 a restored pair of old databases, an altered listener, a replaced profile or a damaged proof cannot revive a binding', rc1, async t => {
  const f = await fixture(t, true);
  const { store } = await f.enroll();
  store.bind(device);
  store.close();
  const old = contents(f.personal);
  const offline = await f.open();
  offline.store.revoke(device.bindingId, 1);
  offline.store.close();
  const other = join(f.home, 'new-bridge');
  mkdirSync(other);
  await assert.rejects(assertPersonalReleased(f.ctx, other), denied);
  await assert.rejects(f.bind(other), denied);
  await f.release();
  const released = contents(f.personal);
  for (const name of ['listener.json', 'identity.json', 'routes.json.witness', 'personal-checkpoint.sqlite']) {
    const path = join(f.personal, name), original = readFileSync(path);
    writeFileSync(path, '{}');
    await assert.rejects(f.assertReleased(), denied);
    writeFileSync(path, original);
  }
  f.profile.name = 'other';
  await assert.rejects(f.assertReleased(), denied);
  f.profile.name = 'test';
  await f.assertReleased();
  for (const [name, bytes] of old) if (name.endsWith('.sqlite')) writeFileSync(join(f.personal, name), bytes);
  await assert.rejects(f.assertReleased(), denied);
  await assert.rejects(f.bind(), denied);
  for (const [name, bytes] of released) if (name.endsWith('.sqlite')) writeFileSync(join(f.personal, name), bytes);
  await f.assertReleased();
  renameSync(f.personal, join(f.dataDir, 'old'));
  await assert.rejects(f.assertReleased(), denied);
  await assert.rejects(f.bind(other), denied);
});

test('X03 a first managed enrollment and a simultaneous personal enable cannot both reserve one home', rc1, async t => {
  const f = await fixture(t, true);
  const initial = await f.bind();
  const before = contents(f.home);
  await assert.rejects(withManagedAdmission(f.ctx, f.dataDir, async () => { throw Error('failed verification'); }), /failed verification/);
  assert.deepEqual(contents(f.home), before);
  await withManagedAdmission(f.ctx, f.dataDir, async () => {
    await assert.rejects(f.bind(), denied);
    await assert.rejects(withManagedAdmission(f.ctx, f.dataDir, async () => assert.fail()), denied);
    const store = new BridgeStore({ dataDir: f.dataDir });
    await store.initialize(newStoreData({ host: { hostId: 'synthetic' }, tls: {} }));
    return store;
  });
  assert.throws(initial.recheck, denied);
  const other = join(f.home, 'mobile-bridge');
  mkdirSync(other);
  await assert.rejects(f.bind(other), denied);
});

test('X03 neither a stale admission lock nor a torn release may be ignored or repaired automatically', rc1, async t => {
  const f = await fixture(t);
  const { store } = await f.enroll();
  store.close();
  const lock = join(f.home, '.cetus-bridge-admission.lock');
  writeFileSync(lock, 'other process');
  assert.equal(await f.status(), 'blocked');
  await assert.rejects(f.release(), denied);
  await assert.rejects(f.bind(), denied);
  assert.equal(readFileSync(lock, 'utf8'), 'other process');
  renameSync(lock, join(f.home, 'saved-lock'));
  await f.release();
  const witness = join(f.personal, 'release.v1');
  assert.equal(isPersonalRetired(f.ctx, f.dataDir), true);
  renameSync(witness, join(f.home, 'saved-proof'));
  assert.equal(isPersonalRetired(f.ctx, f.dataDir), true);
  const before = contents(f.home);
  await assert.rejects(f.assertReleased(), denied);
  await assert.rejects(f.release(), denied);
  await assert.rejects(f.bind(), denied);
  assert.deepEqual(contents(f.home), before);
});

test('X03 a wrong identity, a pending VPN or a listener restored during confirmation cannot authorize handoff', rc1, async t => {
  const f = await fixture(t);
  const { store, identity, domain, sign } = await f.enroll();
  assert.throws(() => domain.reserve({ ...identity, pin: bytes(32) }), denied);
  store.close();
  const route = join(f.personal, 'routes.json'), raw = readFileSync(route, 'utf8');
  const writeRoute = text => {
    writePersonalFile(route, text);
    writePersonalFile(route + '.witness', sign('cetus/personal/v1/local-route-state\n' + text));
  };
  writeRoute(JSON.stringify({ ...JSON.parse(raw), vpn: { host: '100.64.0.1', port: 8443, fingerprint: bytes(32) } }));
  await assert.rejects(f.release(), denied);
  writeRoute(raw);
  assert.equal(await f.status(), 'ready');
  let guard = 0;
  await assert.rejects(f.release(() => {
    if (++guard === 2) writePersonalFile(join(f.personal, 'listener.json'), '{}');
  }), denied);
  assert.equal(await f.status(), 'blocked');
  assert.equal(paths(f.home).some(name => name.endsWith('release.v1')), false);
});
