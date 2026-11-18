// Fixture-only boot composition. No production profile, Host or capability claim.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createBundleFixture, loadBundleRuntime } from './phase-a-bundle-fixture.mjs';
import { durablePersistenceProvider } from './phase-a-durable-provider.mjs';
import { mountControllerRuntime } from './phase-a-controller-fixture.mjs';
import { createControllerOperationFixture } from './phase-a-controller-operation.mjs';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

const sources = {
  'session.mjs': `export const inject = ['phaseABundle'];
export async function apply(ctx) {
  const state = ctx.phaseABundle;
  await ctx.plugin(state.coordination.sessionStore).await();
  state.trace.push('coordinated.sessions.ready');
}`,
  'persistence.mjs': `export const inject = ['phaseABundle'];
export async function apply(ctx) {
  const state = ctx.phaseABundle;
  state.rawBackend = await state.coordination.installPersistence(ctx);
  state.trace.push('coordinated.persistence.ready');
}`,
  'agent.mjs': `export const inject = ['phaseABundle', 'sessions', 'sessionPersistence'];
export async function apply(ctx) {
  const state = ctx.phaseABundle;
  await state.coordination.installController(ctx);
  state.trace.push('coordinated.controller.ready');
  ctx.provide('phaseACoordinatorReady', true);
}`,
  'peripherals.mjs': `export const inject = ['phaseABundle'];
export function apply(ctx) { ctx.phaseABundle.trace.push('coordinated.peripherals.owned-by-controller'); }`,
  'consumer.mjs': `export const inject = ['phaseABundle', 'sessions', 'agents', 'sessionPersistence', 'sessionController', 'phaseACoordinatorReady'];
export function apply(ctx) {
  const state = ctx.phaseABundle;
  state.trace.push('consumer.start');
  state.consumer = { sessions: ctx.sessions, agents: ctx.agents, persistence: ctx.sessionPersistence, controller: ctx.sessionController };
  ctx.provide('phaseAConsumer', { list: () => ctx.sessionPersistence.list() });
}`,
};
sources['session-duplicate.mjs'] = sources['session.mjs'];

/** All service implementations are constructed INSIDE their loaded row's apply.
 * The in-memory state.coordination factory is a fixture input, not a discovery or
 * production integration guarantee. Journal/gate/result instances belong to the
 * original operation fixture; no shadow coordinator or post-boot alias exists.
 */
export async function composeLoadedCoordinator({ runtime, dataRoot, workspacePath, journal,
  sessionStore, gate, checkpoint, agentAdmission, onSetup, workspaceRegistry, bundleOptions = {},
} = {}) {
  const root = await assertTemporaryDataRoot(dataRoot);
  const bundleRuntime = await loadBundleRuntime(runtime.root);
  const { SessionPersistenceNotFoundError } = await import(pathToFileURL(path.join(runtime.root,
    'node_modules', '@deepseek-ai', 'dsh-session-persistence', 'lib', 'index.js')).href);
  let rawContext, rawScope, rawBackend, backend, control, mounted;
  const coordination = {
    sessionStore,
    async installPersistence(ctx) {
      assert.equal(rawBackend, undefined, 'duplicate persistence apply');
      rawContext = new runtime.Context();
      rawScope = runtime.createScope(rawContext, { id: `phase-a-loaded-raw-${randomUUID()}` });
      // Owned by the actual loaded plugin. Direct root fiber.dispose reaches it.
      ctx.effect(() => () => rawScope.dispose(), 'phase-a loaded raw JSONL ownership');
      const fiber = rawScope.ctx.plugin({ name: runtime.jsonl.name, Config: runtime.jsonl.Config, apply: runtime.jsonl.apply },
        { root, compression: 'none', listConcurrency: 3 });
      await fiber.await();
      rawBackend = rawScope.ctx.get('sessionPersistence');
      ({ backend, control } = durablePersistenceProvider(rawBackend, journal,
        { checkpoint, gate, SessionPersistenceNotFoundError }));
      ctx.provide('sessionPersistence', backend);
      control.install(ctx);
      return rawBackend;
    },
    async installController(ctx) {
      mounted = await mountControllerRuntime({ ctx }, { runtime, workspacePath, workspaceRegistry,
        agentAdmission, onSetup });
      ctx.effect(() => () => mounted.dispose(), 'phase-a loaded controller ownership');
    },
  };
  const loaded = await createBundleFixture({ ...bundleOptions, runtime: bundleRuntime,
    dataRoot: path.join(path.dirname(root), `loaded-bundle-${randomUUID()}`),
    coordination, sourceOverrides: sources });
  assert.ok(control && mounted?.controller, 'coordinated loaded rows did not initialize');
  const base = {
    ctx: loaded.ctx, rawContext, rawBackend, backend, control,
    sessions: loaded.sessions, dataRoot: root, loaded,
    header(id) { return { version: runtime.session.SESSION_FORMAT_VERSION, id: runtime.session.SessionId(id), createdAt: Date.now(), isSeeded: false }; },
    // No pre-shutdown: this entry is deliberately the actual Cordis lifecycle.
    scopeDispose: () => loaded.ctx.fiber.dispose(),
    rawScopeDispose: () => rawScope.dispose(),
    dispose: () => loaded.dispose(),
  };
  const coverage = { ...loaded.coverage, fullHost: false, complete: false,
    fixtureCoordinationFactory: true, sourceOverrides: Object.keys(sources),
    originalJournalAndGate: true, originalOperationResultStore: true,
    rawIndependentContext: rawContext !== loaded.ctx,
    real: [...loaded.coverage.real, 'durablePersistenceProvider in loaded persistence row',
      'CoordinatedSessions in loaded session row', 'actual AgentLoop/SessionController in loaded agent row'],
    limitations: ['post-mutation event capture', 'no production Host/profile', 'independent peripheral fakes',
      'no model/tool/approval execution', 'no promise that direct disposal preserves late event capture'],
  };
  base.coverage = coverage;
  return { base, mounted };
}

export async function createLoadedCoordinatorFixture({ bundleOptions = {}, ...options } = {}) {
  return createControllerOperationFixture({ ...options,
    compose: input => composeLoadedCoordinator({ ...input, bundleOptions }) });
}
