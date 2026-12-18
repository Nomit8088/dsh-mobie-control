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
  assert.equal(engines.dsh, '0.3.0-rc.4');
  assert.equal((await import('../src/host-version.ts')).supportedDsh, engines.dsh);
  assert.equal(engines.node, '^24.22.3 || >=26.13.1');
});

test('only the exact DSH target reaches Cordis verification and missing Cordis never grants identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bridge-version-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const version of ['0.3.0-rc.4', '0.2.2-rc.4', '0.3.0-rc.3', '0.3.0-rc.40', '0.3.0', '0.3.0-rc.4+local']) {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }));
    const warnings = [];
    const cleanup = await row.apply({ reflect: { _getImpl: () => ({}) }, logger: { warn: msg => warnings.push(msg) },
      provide: () => assert.fail('unexpected identity') }, { root, runtimeRoot: root });
    await cleanup();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], version === '0.3.0-rc.4' ? /ENOENT.*cordis/ : /unsupported dsh/, version);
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
    assert.ok((await latest.list()).some(row => row.header.id === 'w1-observation'));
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

    // 1. Stock session-persistence-jsonl registered on the SAME root: provider attaches without error.
    {
      const ctx = new Context();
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

    // 3. Unsupported DSH line in runtimeRoot when provider owns persistence: keeps sessionPersistence alive, withholds identity.
    {
      const fakeRuntime = join(temp, 'fake-dsh');
      await mkdir(fakeRuntime);
      await writeFile(join(fakeRuntime, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0' }));
      await symlink(join(runtimeRoot, 'node_modules'), join(fakeRuntime, 'node_modules'), 'junction');
      const ctx = new Context();
      t.after(() => ctx.fiber.dispose());
      const warnings = [];
      ctx.logger = { warn: (msg) => warnings.push(msg) };
      const providerFiber = ctx.plugin({ name: row.name, apply: row.apply, Config: row.Config }, { root, runtimeRoot: fakeRuntime });
      await providerFiber.await();
      assert.ok(warnings.some(msg => msg.includes('unsupported dsh line')));
      assert.ok(ctx.get('sessionPersistence'), 'DSH sessionPersistence must stay alive when provider identity fails');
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
    const handle = await ctx.get('sessionPersistence').create({ version: 4, id: 'after-takeover', createdAt: 100, isSeeded: false });
    await handle.flush(); await handle.close();
    assert.ok((await rebound.list()).some((entry) => entry.header.id === 'after-takeover'));

    await providerFiber.dispose();
    assert.equal(rebound.identity(), undefined);
  });

test('service implementation records expose the owning fiber in both Cordis 4.0 and 4.1 shapes', () => {
  const parent = { uid: 1 };
  const owner = { uid: 2, parent: { fiber: parent } };
  assert.equal(row.implementationOwner({ ctx: { fiber: owner } }), owner);
  assert.equal(row.implementationOwner({ fiber: owner }), owner);
  assert.equal(row.implementationOwner({}), undefined);
  assert.equal(row.implementationOwner(undefined), undefined);
});

test('listed sessions without a location derive one from the backend locate path', () => {
  const rows = Object.freeze([
    { header: { id: 'a', cwd: 'C:\\work' }, location: { kind: 'jsonl', path: 'C:\\logs\\a.jsonl' } },
    { header: { id: 'b', cwd: 'C:\\work' } },
    Object.freeze({ header: Object.freeze({ id: 'c' }) }),
  ]);
  const calls = [];
  const located = row.withSessionLocations(rows, function (header) {
    calls.push(header.id);
    return { path: `C:\\logs\\${header.id}.jsonl` };
  });
  assert.equal(calls.join(','), 'b,c');
  assert.deepEqual(located.map(entry => entry.location?.path), ['C:\\logs\\a.jsonl', 'C:\\logs\\b.jsonl', 'C:\\logs\\c.jsonl']);
  assert.equal(rows[1].location, undefined, 'input rows are not mutated');
  assert.equal(row.withSessionLocations(rows, undefined), rows);

  const failing = row.withSessionLocations([{ header: { id: 'd' } }], () => { throw new Error('unresolvable'); });
  assert.equal(failing[0].location, undefined, 'failures stay unmatched for the catalog to block');
});
