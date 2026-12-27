import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { deriveHostId, generateEd25519Identity } from '@dsh-mobile/protocol';
import * as row from '../src/platform-provider.ts';
import { PlatformPlane } from '../src/platform-plane.ts';

const runtimeRoot = process.env.DSH_PHASE_A_RUNTIME_ROOT;

test('bridge targets the audited DSH and Node versions', async () => {
  const { engines } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(engines.dsh, '0.4.0-rc.1');
  assert.equal((await import('../src/host-version.ts')).supportedDsh, engines.dsh);
  assert.equal(engines.node, '^24.22.3 || >=26.13.1');
});

test('only the exact DSH target reaches Cordis verification and missing Cordis never grants identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bridge-version-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const version of ['0.4.0-rc.1', '0.3.0-rc.4', '0.4.0-rc.2', '0.4.0-rc.10', '0.4.0', '0.4.0-rc.1+local']) {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }));
    const warnings = [];
    const cleanup = await row.apply({ get: () => ({ installAnchor: join(root, 'package.json') }), reflect: { _getImpl: () => ({}) }, logger: { warn: msg => warnings.push(msg) },
      provide: () => assert.fail('unexpected identity') }, { root, runtimeRoot: root });
    await cleanup();
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].includes('bridge-version-'), false, 'diagnostics cannot reveal an installation path');
    assert.match(warnings[0], version === '0.4.0-rc.1' ? /ENOENT/ : /unsupported dsh/, version);
  }
});
test('a claimed capability or serialized identity cannot bind', async () => {
  const {publicKey} = await generateEd25519Identity();
  await assert.rejects(row.bindPlatformProvider({ reader: {get: () => ({verified:true})}, hostId: await deriveHostId(publicKey),
    publicKey, bootId:'boot', root:tmpdir() }), /registration missing/);
});

test('discovered JSONL child owns the service; effective domain, unload, replacement and boot fence its evidence',
  {skip: runtimeRoot ? false : 'set DSH_PHASE_A_RUNTIME_ROOT to the supported installation'}, async t => {
    const temp = await mkdtemp(join(tmpdir(), 'bridge-provider-'));
    t.after(() => rm(temp, {recursive:true, force:true}));
    let root = join(temp, 'history'), copy = join(temp, 'copy'), dataDir = join(temp, 'authority');
    for (const dir of [root, copy, dataDir]) await mkdir(dir);
    // macOS tmpdir() lives under the /var -> /private/var symlink; the provider
    // canonicalises with realpath, so compare against canonical paths.
    root = await realpath(root); copy = await realpath(copy); dataDir = await realpath(dataDir);
    const { Context } = await import(pathToFileURL(join(runtimeRoot, 'node_modules/@deepseek-ai/cordis/lib/index.js')).href);
    const ctx = new Context();
    ctx.provide('profileContext', { installAnchor: join(runtimeRoot, 'package.json') });
    t.after(() => ctx.fiber.dispose());
    const hostIdentity = await generateEd25519Identity();
    const hostId = await deriveHostId(hostIdentity.publicKey);
    const bind = (bootId, changes={}) => row.bindPlatformProvider({reader:ctx, root, hostId, publicKey:hostIdentity.publicKey, bootId, ...changes});
    const load = async () => {
      const fiber = ctx.plugin({name:row.name, apply:row.apply, Config:row.Config}, {root, runtimeRoot});
      await fiber.await();
      return fiber;
    };
    const first = await load();
    const one = await bind('boot-one');
    const identity = one.identity();
    assert.equal(identity.hostId, hostId);
    const backendRoot = join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl');
    const backendManifest = JSON.parse(await readFile(join(backendRoot, 'package.json'), 'utf8'));
    const backendEntry = await realpath(join(backendRoot, 'lib/index.js'));
    assert.equal(identity.backendVersion, backendManifest.version, 'backend version is discovered from the installed artifact');
    assert.equal(identity.backendSha256, createHash('sha256').update(await readFile(backendEntry)).digest('hex'), 'backend digest is discovered at load');
    assert.equal(identity.providerSha256, createHash('sha256').update(await readFile(new URL('../src/platform-provider.ts', import.meta.url))).digest('hex'));
    assert.equal(identity.canonicalRoot, root);
    assert.deepEqual(await one.list(), []);
    await assert.rejects(bind('boot-one', {root:copy}), /domain or service mismatch/);
    await assert.rejects(bind('boot-one', {hostId:'other-host'}), /host identity mismatch/);
    const plane = new PlatformPlane({hostId,hostIdentity,dataDir,provider:one,origin:'https://host.fixture.example.com',platformId:'fixture',hostName:'fixture',dshVersion:'fixture',bridgeVersion:'fixture'});
    await plane.observeCatalog();
    assert.equal(plane.observedCatalogRevision, 1);
    assert.equal(plane.hasDomainAuthority(), false);
    await plane.stop();
    assert.equal(one.identity(), undefined);
    const second = await bind('boot-two');
    assert.notEqual(second.identity().bootId, identity.bootId);
    await first.dispose();
    assert.equal(second.identity(), undefined);
    await load();
    assert.notEqual((await bind('boot-three')).identity().providerGeneration, identity.providerGeneration);
    assert.equal(second.identity(), undefined);
    const latest = await bind('boot-three');
    const plane2 = new PlatformPlane({hostId,hostIdentity,dataDir,provider:latest,origin:'https://host.fixture.example.com',platformId:'fixture',hostName:'fixture',dshVersion:'fixture',bridgeVersion:'fixture'});
    await plane2.observeCatalog();
    // Use only the loaded backend's supported create/flush on a synthetic root.
    const handle = await ctx.get('sessionPersistence').create({version:4, id:'w1-observation', createdAt:100, isSeeded:false});
    await handle.flush(); await handle.close();
    const beforeWrite = plane2.observedCatalogRevision;
    await plane2.observeCatalog();
    assert.ok(plane2.observedCatalogRevision > beforeWrite, 'stable same-root activity updates the physical observation');
    const [entry] = await latest.list();
    assert.equal(entry.header.id, 'w1-observation');
    assert.equal(entry.location.kind, 'jsonl');
    const backend = ctx.get('sessionPersistence');
    assert.equal(backend.capabilities().delete, true);
    const reservation = await backend.reserveDeletion(entry.header.id);
    try {
      await assert.rejects(backend.open(entry.header.id, 'write'));
      await reservation.delete();
    } finally { await reservation.release(); }
    assert.deepEqual(await latest.list(), []);
    assert.equal(plane2.hasDomainAuthority(), false, 'observing an unopened domain cannot confer access');
    assert.throws(() => plane2.authority.current, /store not loaded/);
    await plane2.stop();
    assert.equal(latest.identity(), undefined);
  });

test('coexists with stock session-persistence-jsonl on same root and never breaks DSH sessionPersistence on failure',
  {skip: runtimeRoot ? false : 'set DSH_PHASE_A_RUNTIME_ROOT to the supported installation'}, async t => {
    const temp = await mkdtemp(join(tmpdir(), 'bridge-provider-coexist-'));
    t.after(() => rm(temp, {recursive:true, force:true}));
    const root = await realpath(await mkdir(join(temp, 'history'), { recursive: true }) ?? join(temp, 'history'));
    const otherRoot = await realpath(await mkdir(join(temp, 'other'), { recursive: true }) ?? join(temp, 'other'));
    const { Context } = await import(pathToFileURL(join(runtimeRoot, 'node_modules/@deepseek-ai/cordis/lib/index.js')).href);
    const jsonl = await import(pathToFileURL(join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js')).href);
    const hostIdentity = await generateEd25519Identity();
    const hostId = await deriveHostId(hostIdentity.publicKey);

    // Cold Web boot starts both rows in the same batch. Re-read the owner after imports settle.
    {
      const ctx = new Context();
      ctx.provide('profileContext', { installAnchor: join(runtimeRoot, 'package.json') });
      t.after(() => ctx.fiber.dispose());
      const loading = row.apply(ctx, { runtimeRoot, root });
      const stock = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root });
      const [close] = await Promise.all([loading, stock.await()]);
      const bound = await row.bindPlatformProvider({ reader: ctx, root, hostId, publicKey: hostIdentity.publicKey, bootId: 'concurrent' });
      assert.equal(bound.identity().canonicalRoot, root);
      const service = ctx.reflect._getImpl('sessionPersistence', true);
      await close();
      assert.equal(bound.identity(), undefined);
      assert.equal(ctx.reflect._getImpl('sessionPersistence', true), service);
      await stock.dispose();
    }
    // 1. Stock session-persistence-jsonl registered on the SAME root: provider attaches without error.
    {
      const ctx = new Context();
      ctx.provide('profileContext', { installAnchor: join(runtimeRoot, 'package.json') });
      t.after(() => ctx.fiber.dispose());
      const stockFiber = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root });
      await stockFiber.await();
      const handle = await ctx.get('sessionPersistence').create({ version: 4, id: 'stock-session', createdAt: 100, isSeeded: false });
      await handle.flush(); await handle.close();

      const providerFiber = ctx.plugin({ name: row.name, apply: row.apply, Config: row.Config }, { root, runtimeRoot });
      await providerFiber.await();
      const bound = await row.bindPlatformProvider({ reader: ctx, root, hostId, publicKey: hostIdentity.publicKey, bootId: 'boot-coexist' });
      assert.equal(bound.identity().canonicalRoot, root);
      assert.ok((await bound.list()).some(entry => entry.header.id === 'stock-session'));

      // Disposing provider leaves stock sessionPersistence intact.
      await providerFiber.dispose();
      assert.equal(bound.identity(), undefined);
      assert.ok(ctx.get('sessionPersistence'));
      assert.ok((await ctx.get('sessionPersistence').list()).some(entry => entry.header.id === 'stock-session'));
    }

    // 2. Stock session-persistence-jsonl on a DIFFERENT root: fail closed (no provider identity), no throw, stock stays alive.
    {
      const ctx = new Context();
      ctx.provide('profileContext', { installAnchor: join(runtimeRoot, 'package.json') });
      t.after(() => ctx.fiber.dispose());
      const warnings = [];
      ctx.logger = { warn: (msg) => warnings.push(msg) };
      const stockFiber = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root: otherRoot });
      await stockFiber.await();
      const providerFiber = ctx.plugin({ name: row.name, apply: row.apply, Config: row.Config }, { root, runtimeRoot });
      await providerFiber.await();
      assert.ok(warnings.some(msg => msg.includes('root mismatch')));
      await assert.rejects(row.bindPlatformProvider({ reader: ctx, root, hostId, publicKey: hostIdentity.publicKey, bootId: 'boot-mismatch' }), /registration missing/);
      assert.ok(ctx.get('sessionPersistence'));
    }

    // A second installation cannot supply a backend, even if it shares the runtime's node_modules.
    {
      const fakeRuntime = join(temp, 'fake-dsh');
      await mkdir(fakeRuntime);
      await writeFile(join(fakeRuntime, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.4.0-rc.1' }));
      await symlink(join(runtimeRoot, 'node_modules'), join(fakeRuntime, 'node_modules'), 'junction');
      const ctx = new Context();
      t.after(() => ctx.fiber.dispose());
      ctx.provide('profileContext', { installAnchor: join(runtimeRoot, 'package.json') });
      await assert.rejects(row.apply(ctx, { root, runtimeRoot: fakeRuntime }), /install anchor mismatch/);
      assert.equal(ctx.get('sessionPersistence'), undefined);
      await assert.rejects(row.bindPlatformProvider({ reader: ctx, root, hostId, publicKey: hostIdentity.publicKey, bootId: 'boot-bad-dsh' }), /registration missing/);
    }
  });

test('takes over when a coexisting stock persistence backend is unmounted at runtime (config-hot-reload hazard)',
  {skip: runtimeRoot ? false : 'set DSH_PHASE_A_RUNTIME_ROOT to the supported installation'}, async t => {
    const temp = await mkdtemp(join(tmpdir(), 'bridge-provider-takeover-'));
    t.after(() => rm(temp, {recursive:true, force:true}));
    const root = await realpath(await mkdir(join(temp, 'history'), { recursive: true }) ?? join(temp, 'history'));
    const { Context } = await import(pathToFileURL(join(runtimeRoot, 'node_modules/@deepseek-ai/cordis/lib/index.js')).href);
    const jsonl = await import(pathToFileURL(join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js')).href);
    const hostIdentity = await generateEd25519Identity();
    const hostId = await deriveHostId(hostIdentity.publicKey);
    const ctx = new Context();
    ctx.provide('profileContext', { installAnchor: join(runtimeRoot, 'package.json') });
    t.after(() => ctx.fiber.dispose());

    const stockFiber = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root });
    await stockFiber.await();
    const providerFiber = ctx.plugin({ name: row.name, apply: row.apply, Config: row.Config }, { root, runtimeRoot });
    await providerFiber.await();
    const first = await row.bindPlatformProvider({ reader: ctx, root, hostId, publicKey: hostIdentity.publicKey, bootId: 'boot-coexist' });
    assert.ok(first.identity(), 'provider coexists with stock persistence once verified');

    // Simulate the same config patch disabling session-persistence-jsonl: the stock
    // backend unmounts while the provider is already active. The provider must take
    // over so DSH never loses sessionPersistence.
    await stockFiber.dispose();
    const deadline = Date.now() + 3000;
    while (ctx.get('sessionPersistence') === undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(ctx.get('sessionPersistence'), 'sessionPersistence survives stock removal via provider takeover');

    let rebound;
    const reboundDeadline = Date.now() + 3000;
    while (!rebound && Date.now() < reboundDeadline) {
      try {
        rebound = await row.bindPlatformProvider({ reader: ctx, root, hostId, publicKey: hostIdentity.publicKey, bootId: 'boot-takeover' });
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    assert.ok(rebound, 'provider identity is available after takeover');
    assert.equal(first.identity(), undefined);
    const handle = await ctx.get('sessionPersistence').create({ version: 4, id: 'after-takeover', createdAt: 100, isSeeded: false });
    await handle.flush(); await handle.close();
    assert.ok((await rebound.list()).some((entry) => entry.header.id === 'after-takeover'));

    await providerFiber.dispose();
    assert.equal(rebound.identity(), undefined);
  });

test('only the Cordis 4.3 providing context identifies the service owner', () => {
  const parent = { uid: 1 };
  const owner = { uid: 2, parent: { fiber: parent } };
  assert.equal(row.implementationOwner({ ctx: { fiber: owner } }), owner);
  assert.equal(row.implementationOwner({ fiber: owner }), undefined);
  assert.equal(row.implementationOwner({}), undefined);
  assert.equal(row.implementationOwner(undefined), undefined);
});

test('unsupported installation cannot mount a fallback backend when no stock provider exists', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bridge-unsupported-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installAnchor = join(root, 'package.json');
  await writeFile(installAnchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.4' }));
  const pkg = join(root, 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'index.js'), 'throw new Error("untrusted module imported");');
  await assert.rejects(row.apply({ get: () => ({ installAnchor }), reflect: { _getImpl: () => undefined } },
    { root, runtimeRoot: root }), /unsupported dsh/);
});
