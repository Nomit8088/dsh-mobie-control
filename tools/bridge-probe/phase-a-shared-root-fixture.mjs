// Shared-root experiment: normal public Host APIs, never arbitrary JSONL writes.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertTemporaryDataRoot, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';
import { loadControllerRuntime, mountControllerRuntime } from './phase-a-controller-fixture.mjs';
import { createLoadedCoordinatorFixture } from './phase-a-loaded-coordinator.mjs';
import { openWriterGate } from './phase-a-writer-gate.mjs';

const self = fileURLToPath(import.meta.url);

export async function createUncoordinatedHost({ runtime, dataRoot, workspacePath } = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  const context = new runtime.Context();
  let ctx;
  const owner = context.plugin({ name: 'phase-a-uncoordinated-owner', async apply(ownerCtx) {
    ctx = ownerCtx;
    await ownerCtx.plugin({ name: runtime.jsonl.name, Config: runtime.jsonl.Config, apply: runtime.jsonl.apply },
      { root, compression: 'none', listConcurrency: 3 }).await();
    await ownerCtx.plugin(runtime.SessionStore).await();
    await ownerCtx.plugin(runtime.SessionQueryEngine).await();
  } });
  await owner.await();
  const base = { ctx, runtime, dataRoot: root, backend: ctx.get('sessionPersistence'), rawBackend: ctx.get('sessionPersistence'),
    sessions: ctx.get('sessions'), query: ctx.get('sessionQuery'), dispose: () => owner.dispose() };
  let mounted;
  try {
    mounted = await mountControllerRuntime(base, { runtime, workspacePath });
    return { ...base, mounted, controller: mounted.controller,
      coordinationLoaded: false,
      async dispose() { try { await mounted.dispose(); } finally { await base.dispose(); } },
    };
  } catch (error) { await base.dispose(); throw error; }
}

export async function normalHostWrite(host, method, request = {}) {
  assert.ok(['create', 'fork'].includes(method));
  const returned = await host.controller[method](request);
  const session = host.sessions.get(returned.sessionId);
  assert.ok(session, 'normal public controller must publish its returned identity');
  // The actual public SessionStore emits session/flush; original JSONL handles it.
  await host.sessions.flush(session);
  const stored = await host.rawBackend.stat(returned.sessionId);
  assert.ok(stored?.location?.path, 'normal public flush must materialize a file');
  const reader = await host.rawBackend.open(returned.sessionId, 'read');
  let header, events;
  try { header = reader.header; events = (await reader.read()).events; }
  finally { await reader.close(); }
  return { method, request, returned, finalId: returned.sessionId,
    jsonlRoot: await realpath(host.dataRoot), path: await realpath(stored.location.path),
    header, events, forbiddenCalls: [...host.mounted.forbiddenCalls],
    normalApis: ['SessionController.' + method, 'SessionStore.get', 'SessionStore.flush', 'SessionPersistence.stat', 'SessionPersistence.open(read)'],
    coordinationLoaded: host.coordinationLoaded,
  };
}

export async function createSharedRootFixture({ runtime, dataRoot } = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  await mkdir(root, { recursive: true });
  const coordinator = await createLoadedCoordinatorFixture({ runtime, dataRoot: path.join(root, 'coordinator') });
  await mkdir(path.join(coordinator.dataRoot, 'jsonl'), { recursive: true });
  const jsonlRoot = await realpath(path.join(coordinator.dataRoot, 'jsonl'));
  const hosts = [];
  const extraCleanup = [];
  return {
    root, coordinator, jsonlRoot, writerGateFile: coordinator.writerGate.file,
    addCleanup(cleanup) { extraCleanup.push(cleanup); },
    async createUncoordinatedHost() {
      const host = await createUncoordinatedHost({ runtime, dataRoot: jsonlRoot,
        workspacePath: path.join(root, 'outside-workspace-' + randomUUID()) });
      hosts.push(host);
      assert.notEqual(host.ctx, coordinator.ctx);
      assert.equal(host.dataRoot, jsonlRoot);
      return host;
    },
    async runHostChild(actions) {
      const reportPath = path.join(root, 'child-report-' + randomUUID() + '.json');
      const taskPath = path.join(root, 'child-task-' + randomUUID() + '.json');
      await writeFile(taskPath, JSON.stringify({ actions, jsonlRoot, gateFile: coordinator.writerGate.file,
        workspacePath: path.join(root, 'child-workspace-' + randomUUID()), reportPath }));
      const child = fork(self, ['--host-worker', taskPath, '--runtime-root', runtime.root], { stdio: 'inherit' });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 20000);
      let code;
      try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); }); }
      finally { clearTimeout(timer); }
      assert.equal(timedOut, false, 'normal Host child exceeded its watchdog');
      const report = JSON.parse(await readFile(reportPath, 'utf8'));
      assert.equal(code, 0, JSON.stringify(report));
      return report;
    },
    async dispose() {
      const errors = [];
      for (const host of hosts.reverse()) try { await host.dispose(); } catch (error) { errors.push(error); }
      for (const cleanup of extraCleanup.reverse()) try { await cleanup(); } catch (error) { errors.push(error); }
      try { await coordinator.dispose(); } catch (error) { errors.push(error); }
      if (errors.length) throw new AggregateError(errors, 'shared root fixture cleanup');
    },
  };
}

// A public empty profile boot plus exact installed source anchors. This is not
// a proof about every future/third-party loader or arbitrary filesystem writers.
export async function inspectProfileOptionality({ runtime, dataRoot } = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  await mkdir(root, { recursive: true });
  const appBootPath = path.join(runtime.root, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  const jsonlPath = path.join(runtime.root, 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js');
  const appBoot = await import(pathToFileURL(appBootPath).href);
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'phase-a-empty-shared-root-profile', private: true,
    type: 'module', dsh: { profile: { bundles: [] } } }));
  const config = path.join(root, 'cordis.patch.yml');
  await writeFile(config, '[]\n');
  const profile = appBoot.loadProfileDirectory('phase-a-shared-root', root, path.join(runtime.root, 'package.json'));
  const resolution = await appBoot.createRuntimeResolution({ installAnchor: path.join(runtime.root, 'package.json'), profile,
    home: path.join(root, 'independent-home') });
  const ctx = await appBoot.boot('phase-a-shared-root', config, [], async bootCtx => {
    await bootCtx.plugin(appBoot.PluginPackages, { resolution }).await();
  });
  let result;
  try {
    result = { profileLayers: profile.layers.map(layer => layer.packageName), skippedBundles: profile.skippedBundles,
      sessionsMounted: Boolean(ctx.get('sessions')), persistenceMounted: Boolean(ctx.get('sessionPersistence')),
      bootReturned: true, forcedSharedRootRegistrationObserved: false, fullHost: false,
      sourceEvidence: [
        { path: appBootPath, sha256: createHash('sha256').update(await readFile(appBootPath)).digest('hex'),
          anchors: ['loadProfileDirectory:1795-1831 selects profile manifest bundles and optional profile patch',
            'readProfilePatches:1908-1914 adds home/cordis.patch.yml after profile and before launcher overlays',
            'boot:5259-5286 constructs new Context and loads provided config/patches/prepare'] },
        { path: path.join(runtime.root, 'lib/profile-boot-e2mS45fC.js'),
          sha256: createHash('sha256').update(await readFile(path.join(runtime.root, 'lib/profile-boot-e2mS45fC.js'))).digest('hex'),
          anchors: ['composeProfile documentation:224-230 normal profiles include home-level user layer',
            'runProfile:291-303 obtains resolved home and calls boot with readProfilePatches'] },
        { path: jsonlPath, sha256: createHash('sha256').update(await readFile(jsonlPath)).digest('hex'),
          anchors: ['JsonlSessionPersistence constructor:2430-2444 config.root resolves within this provider',
            'Config/apply:3619-3650 root is required; apply mounts provider in this Context'] },
      ],
      limits: ['empty boot is not a full production Host', 'static installed-path audit plus controlled boot, not a universal absence proof',
        'shared-root participation must be required at a common trusted startup/storage boundary; optional per-Context plugins cannot bind an unmodified other Context'],
    };
  } finally { await ctx.fiber.dispose(); }
  return result;
}

/** Two explicit application-owned profiles, one temporary home layer. The home
 * row installs a public SessionController subclass around create/fork. This
 * proves distribution and those selected calls, NOT every Host writer route.
 */
export async function createHomeGateProfiles({ runtime, dataRoot, jsonlRoot, gateFile } = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  const storageRoot = await assertTemporaryDataRoot(jsonlRoot);
  const gatePath = await assertTemporaryDataRoot(gateFile);
  await mkdir(root, { recursive: true });
  const home = path.join(root, 'home');
  await mkdir(home, { recursive: true });
  const appBoot = await import(pathToFileURL(path.join(runtime.root, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js')).href);
  const source = path.join(root, 'home-root-gate-plugin.mjs');
  await writeFile(source, `export const inject = ['phaseAHomeFactory'];\nexport async function apply(ctx, config) { await ctx.phaseAHomeFactory(ctx, config); }\n`);
  const homeRow = { id: 'phase-a-home-root-gate', name: pathToFileURL(source).href,
    disabled: false, config: { jsonlRoot: storageRoot, gateFile: gatePath } };
  await writeFile(path.join(home, 'cordis.patch.yml'), JSON.stringify([{ insert: [homeRow] }]));
  const profiles = [];
  try {
    for (const name of ['profile-a', 'profile-b']) {
      const dir = path.join(root, name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, private: true, type: 'module', dsh: { profile: { bundles: [] } } }));
      await writeFile(path.join(dir, 'cordis.patch.yml'), '[]\n');
      const configPath = path.join(dir, 'cordis.root.yml');
      await writeFile(configPath, '[]\n');
      const installAnchor = path.join(runtime.root, 'package.json');
      const profile = appBoot.loadProfileDirectory('phase-a-home', dir, installAnchor);
      const context = { dir, patchPath: profile.patchPath, installAnchor, home, overlays: [] };
      const patches = appBoot.readProfilePatches('phase-a-home', context, profile);
      const resolution = await appBoot.createRuntimeResolution({ installAnchor, profile, home });
      let host, gate;
      const ctx = await appBoot.boot('phase-a-home', configPath, patches, async bootCtx => {
        bootCtx.provide('phaseAHomeFactory', async (pluginCtx, config) => {
          assert.equal(config.jsonlRoot, storageRoot); assert.equal(config.gateFile, gatePath);
          gate = await openWriterGate(config.gateFile);
          const run = async action => {
            const lease = gate.tryAcquire('home-profile-controller');
            if (!lease.acquired) throw Object.assign(new Error('PHASE_A_HOME_ROOT_BUSY'), { code: 'PHASE_A_HOME_ROOT_BUSY' });
            try { return await action(); } finally { lease.release(); }
          };
          class HomeGatedController extends runtime.SessionController {
            async create(request) { return run(() => super.create(request)); }
            async fork(request) { return run(() => super.fork(request)); }
          }
          try {
            host = await createUncoordinatedHost({ runtime: { ...runtime, SessionController: HomeGatedController },
              dataRoot: storageRoot, workspacePath: path.join(root, name + '-workspace') });
            host.coordinationLoaded = true;
            pluginCtx.provide('phaseAHomeHost', host);
            pluginCtx.provide('phaseAHomeGate', { file: gate.file, tryAcquire: label => gate.tryAcquire(label) });
            pluginCtx.effect(() => async () => { try { await host.dispose(); } finally { gate.close(); } }, 'home gate profile owner');
          } catch (error) { gate.close(); throw error; }
        });
        await bootCtx.plugin(appBoot.PluginPackages, { resolution }).await();
      });
      assert.equal(ctx.get('phaseAHomeHost')?.dataRoot, storageRoot);
      profiles.push({ name, dir, ctx, host, gate: ctx.get('phaseAHomeGate'), patches,
        rows: appBoot.composeEntries([patches]), profile, home });
    }
    return { home, jsonlRoot: storageRoot, gateFile: gatePath, profiles,
      coverage: { formal: ['readProfilePatches', 'composeEntries', 'PluginPackages', 'boot/Include', 'home row apply',
        'public SessionController subclass create/fork', 'actual JSONL/SessionStore/AgentLoop'],
        sameControlledHome: true, arbitraryOtherHome: false, allHostWriters: false, fullHost: false,
        limitations: ['launcher overlays apply after home and can override it', 'home row factory/peripherals are explicit fixture inputs',
          'selected controller call guard only: event appends/flush/import/config/raw/HMR are not proven root participants',
          'normal Host provider instances are owned by the loaded home plugin in separate ordinary Contexts'] },
      async dispose() { for (const item of [...profiles].reverse()) await item.ctx.fiber.dispose(); },
    };
  } catch (error) { for (const item of profiles.reverse()) await item.ctx.fiber.dispose(); throw error; }
}

const workerIndex = process.argv.indexOf('--host-worker');
if (workerIndex >= 0 && path.resolve(process.argv[1]) === self) {
  const task = JSON.parse(await readFile(process.argv[workerIndex + 1], 'utf8'));
  let host, gate;
  try {
    const runtime = await loadControllerRuntime(runtimeRootArgument());
    gate = await openWriterGate(task.gateFile);
    const attempt = gate.tryAcquire('cooperative-child-positive-control');
    if (attempt.acquired) attempt.release();
    host = await createUncoordinatedHost({ runtime, dataRoot: task.jsonlRoot, workspacePath: task.workspacePath });
    const writes = [];
    for (const action of task.actions) {
      const request = action.sourcePrevious ? { sessionId: writes.at(-1).finalId } : action.request ?? {};
      writes.push(await normalHostWrite(host, action.method, request));
      if (action.completedTurn) {
        const session = host.sessions.get(writes.at(-1).finalId);
        session.append('turn/start', { turn: 1 }); session.append('turn/end', { turn: 1 });
        await host.sessions.flush(session);
      }
    }
    await writeFile(task.reportPath, JSON.stringify({ pid: process.pid, gateAttempt: { acquired: attempt.acquired, reason: attempt.reason },
      gateFile: gate.file, writes, forbiddenCalls: host.mounted.forbiddenCalls }));
    await host.dispose(); host = undefined;
    gate.close(); gate = undefined;
    process.exit(0);
  } catch (error) {
    await writeFile(task.reportPath, JSON.stringify({ error: { name: error.name, message: error.message, stack: error.stack } }));
    try { await host?.dispose(); } catch {}
    try { gate?.close(); } catch {}
    process.exit(1);
  }
}
