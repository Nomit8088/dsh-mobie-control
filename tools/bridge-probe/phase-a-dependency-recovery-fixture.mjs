// Independent A05 experiment: public Loader rows and dependency-owned ready gate.
// No production profile, global root ownership or automatic recovery verdict.
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createBundleFixture, loadBundleRuntime } from './phase-a-bundle-fixture.mjs';
import { createControllerOperationFixture } from './phase-a-controller-operation.mjs';
import { mountControllerRuntime } from './phase-a-controller-fixture.mjs';
import { durablePersistenceProvider } from './phase-a-durable-provider.mjs';

const sources = {
  'session.mjs': `export const inject=['phaseABundle'];
export async function apply(ctx){await ctx.plugin(ctx.phaseABundle.coordination.sessionStore).await();}`,
  'persistence.mjs': `export const inject=['phaseABundle'];
export async function apply(ctx){await ctx.phaseABundle.coordination.installPersistence(ctx);}`,
  'agent.mjs': `export const inject=['phaseABundle','sessions','sessionPersistence','phaseARootReady'];
export async function apply(ctx){await ctx.phaseABundle.coordination.installController(ctx);}`,
  'peripherals.mjs': `export function apply(){}`,
  'consumer.mjs': `export const inject=['phaseABundle','sessions','sessionPersistence','sessionController','phaseARootReady'];
export function apply(ctx){const s=ctx.phaseABundle;s.trace.push('consumer.ready');
ctx.provide('phaseAConsumer',{list:()=>ctx.sessionPersistence.list()});}`,
};

export async function createDependencyRecoveryFixture(options) {
  let dependency;
  const fixture = await createControllerOperationFixture({ ...options, compose: async input => {
    const { runtime, dataRoot, journal, sessionStore, gate, checkpoint } = input;
    const bundleRuntime = await loadBundleRuntime(runtime.root);
    const { SessionPersistenceNotFoundError } = await import(pathToFileURL(path.join(runtime.root,
      'node_modules', '@deepseek-ai', 'dsh-session-persistence', 'lib', 'index.js')).href);
    const generations = [];
    let loaded, current, currentMounted, finalizing = false;
    const coordination = {
      sessionStore,
      async installPersistence(ctx) {
        const record = { generation: generations.length + 1 };
        generations.push(record); current = record;
        record.rawContext = new runtime.Context();
        record.rawScope = runtime.createScope(record.rawContext, { id: `dependency-raw-${randomUUID()}` });
        ctx.effect(() => async () => {
          try { await record.control?.shutdown(); }
          finally { await record.rawScope.dispose(); }
        }, 'dependency provider public ownership');
        record.rawFiber = record.rawScope.ctx.plugin({
          name: 'phase-a-dependency-jsonl', Config: runtime.jsonl.Config,
          async apply(rawCtx, config) {
            await runtime.jsonl.apply(rawCtx, config);
            // This wrapper owns the actual JSONL provider and uses public effects.
            rawCtx.effect(() => async () => {
              if (!finalizing) journal.block('owned raw provider disposed; explicit recovery required');
              await record.readyFiber?.dispose();
            }, 'dependency raw persistent fence');
          },
        }, { root: dataRoot, compression: 'none', listConcurrency: 3 });
        await record.rawFiber.await();
        record.rawBackend = record.rawScope.ctx.get('sessionPersistence');
        Object.assign(record, durablePersistenceProvider(record.rawBackend, journal,
          { gate, checkpoint, SessionPersistenceNotFoundError }));
        ctx.provide('sessionPersistence', record.backend);
        record.control.install(ctx);
        if (!journal.state().recoveryRequired) {
          record.readyFiber = ctx.plugin({ name: 'phase-a-dependency-root-ready',
            apply(readyCtx) { readyCtx.provide('phaseARootReady', { generation: record.generation }); } });
          await record.readyFiber.await();
        }
        // Last effect runs before provider removal; no exception-based unload veto.
        ctx.effect(() => () => {
          if (!finalizing) journal.block('formal persistence row disposed; explicit recovery required');
        }, 'dependency row persistent fence');
      },
      async installController(ctx) {
        const mounted = await mountControllerRuntime({ ctx }, input);
        currentMounted = mounted;
        ctx.effect(() => () => mounted.dispose(), 'dependency actual controller ownership');
      },
    };
    // strict=false permits boot into a BLOCKED state with ready-dependent rows pending.
    loaded = await createBundleFixture({ runtime: bundleRuntime,
      dataRoot: path.join(path.dirname(dataRoot), `dependency-bundle-${randomUUID()}`),
      coordination, sourceOverrides: sources, strict: false });
    const persistenceEntry = [...loaded.ctx.loader.entries()].find(entry => entry.options.id === 'phase-a-session-persistence-jsonl');
    assert.ok(persistenceEntry, 'formal loaded persistence row must exist');
    dependency = {
      loaded, generations, persistenceEntry,
      get current() { return current; },
      ready() { return Boolean(loaded.ctx.get('phaseARootReady')); },
      consumerActive() { return Boolean(loaded.ctx.get('phaseAConsumer')); },
      async disable() { await persistenceEntry.update({ disabled: true }); await loaded.ctx.loader.await(); },
      async enable() { await persistenceEntry.update({ disabled: false }); await loaded.ctx.loader.await(); },
      async disposeRaw() { await current.rawFiber.dispose(); await loaded.ctx.loader.await(); },
      coverage: { fullHost: false, complete: false, globalParticipantsVerified: false,
        automaticRecoveryCommit: false, requiredGateForDeclaredRowsOnly: true },
    };
    const base = {
      ctx: loaded.ctx, sessions: loaded.sessions, dataRoot,
      get rawBackend() { return current.rawBackend; },
      get backend() { return current.backend; },
      get control() { return current.control; },
      async dispose() { finalizing = true; await loaded.dispose(); },
    };
    // Existing operation adapter accesses these getters at call time after remount.
    const dispatch = (method, request) => {
      const controller = loaded.ctx.get('sessionController');
      if (!dependency.ready() || !controller) throw new Error('DEPENDENCY_ROOT_NOT_READY');
      return controller[method](request);
    };
    const mounted = {
      // Stable public dispatcher; blocked boots have no actual controller service.
      controller: { create: request => dispatch('create', request), fork: request => dispatch('fork', request) },
      async dispose() { finalizing = true; await currentMounted?.dispose(); },
    };
    return { base, mounted };
  } });
  return { ...fixture, dependency };
}
