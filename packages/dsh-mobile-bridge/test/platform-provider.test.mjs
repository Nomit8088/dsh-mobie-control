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
test('a claimed capability or serialized identity cannot bind', async () => {
  const {publicKey} = await generateEd25519Identity();
  await assert.rejects(row.bindPlatformProvider({ reader: {get: () => ({verified:true})}, hostId: await deriveHostId(publicKey),
    publicKey, bootId:'boot', root:tmpdir() }), /registration missing/);
});

test('discovered JSONL child owns the service; effective domain, unload, replacement and boot fence its evidence',
  {skip: runtimeRoot ? false : 'set DSH_PHASE_A_RUNTIME_ROOT to the supported installation'}, async t => {
    const temp = await mkdtemp(join(tmpdir(), 'bridge-provider-'));
    t.after(() => rm(temp, {recursive:true, force:true}));
    const root = join(temp, 'history'), copy = join(temp, 'copy'), dataDir = join(temp, 'authority');
    for (const dir of [root, copy, dataDir]) await mkdir(dir);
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
