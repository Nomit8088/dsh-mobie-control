// Installed 0.2.2-rc.1 public service composition. Caller owns base persistence.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadJsonlRuntime, assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

export async function loadControllerRuntime(runtimeRoot) {
  const runtime = await loadJsonlRuntime(runtimeRoot);
  const names = ['dsh-agent', 'dsh-agent-loop', 'dsh-api-session-controller'];
  const files = names.map(name => path.join(runtime.root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js'));
  const [agent, agentLoop, controller] = await Promise.all(files.map(file => import(pathToFileURL(file).href)));
  return { ...runtime, AgentRegistry: agent.AgentRegistry, AgentLoop: agentLoop.AgentLoop, SessionController: controller.SessionController,
    artifacts: [...runtime.artifacts, ...await Promise.all(files.map(async (file, i) => ({ name: names[i], path: path.relative(runtime.root, file).replaceAll('\\', '/'), sha256: createHash('sha256').update(await readFile(file)).digest('hex') })))],
  };
}

// Independent projection peripheral: folds the actual installed definitions.
// No incremental cache, persisted projection cache, schema or notification proof.
function projections(trace) {
  const definitions = new Map();
  const stateOf = (definition, session) => session.snapshotEvents().reduce((state, event) => definition.apply(state, event), definition.init());
  return {
    async register(definition) {
      trace.push({ kind: 'projection.register', key: definition.key });
      definitions.set(definition.key, definition);
      return { stateOf: session => stateOf(definition, session), readerFor: session => () => stateOf(definition, session) };
    },
    summaryKeys() { return [...definitions.values()].filter(d => d.wire && d.wire.summary !== false).map(d => d.key); },
    snapshot(session) {
      const values = {};
      for (const d of definitions.values()) if (d.wire) values[d.key] = d.wire.view(stateOf(d, session));
      return { asOfSeq: session.snapshotEvents().at(-1)?.seq ?? -1, values };
    },
    hydrate(session) { return this.snapshot(session); },
    onEventChanged() { return () => {}; },
  };
}

/**
 * Mount consumers over an existing formal SessionStore/persistence provider.
 * All writes must remain in caller-owned OS temp roots. dispose() unloads ONLY
 * this mount, preserving base sessions, persistence, journal and writer gates.
 * agentAdmission is synchronous and runs before real public enter/announce.
 * agentRegistry is an optional formal subclass, never an instance monkeypatch.
 */
export async function mountControllerRuntime({ ctx: baseCtx }, {
  runtimeRoot, runtime: loaded, workspacePath, workspaceId = 'phase-a-workspace',
  workspaceRegistry, agentRegistry, agentAdmission, onSetup, loopConfig = { agents: [] },
} = {}) {
  const runtime = loaded?.AgentLoop ? loaded : await loadControllerRuntime(runtimeRoot ?? loaded?.root);
  const cwd = await assertTemporaryDataRoot(workspacePath);
  assert.ok(baseCtx.get('sessions'), 'base must already provide SessionStore');
  assert.ok(baseCtx.get('sessionPersistence'), 'base must already provide persistence');
  assert.equal(baseCtx.get('agents'), undefined, 'base already owns AgentRegistry');
  const { scopeOf } = await import(pathToFileURL(path.join(runtime.root, 'node_modules', '@deepseek-ai', 'dsh-scope', 'lib', 'index.js')).href);
  // Explicitly link the consumer scope to its persistence owner. Otherwise the
  // SessionStore carrier excludes the tagged provider's live-event observers.
  const scope = runtime.createScope(baseCtx, { id: `phase-a-controller-${randomUUID()}` }, { parent: scopeOf(baseCtx) });
  const ctx = scope.ctx;
  const fibers = [];
  const trace = [];
  const fakeServices = [];
  const forbiddenCalls = [];
  const agentHandles = new Map();
  const forbidden = name => new Proxy({}, { get(_target, key) {
    if (typeof key === 'symbol' || key === 'then') return undefined;
    forbiddenCalls.push(`${name}.${String(key)}`);
    throw new Error(`PHASE_A_FORBIDDEN_${name}_${String(key)}`);
  } });
  const supply = (name, value) => {
    if (ctx.get(name) !== undefined) return;
    ctx.provide(name, value);
    fakeServices.push(name);
  };
  const record = kind => (...args) => { trace.push({ kind, key: args[0] }); return () => {}; };
  const workspace = {
    id: workspaceId, path: cwd, sessionIds: [],
    async attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id); },
  };
  const mount = async (plugin, config) => { const fiber = ctx.plugin(plugin, config); fibers.push(fiber); await fiber.await(); return fiber; };
  const dispose = async () => {
    try { for (const fiber of [...fibers].reverse()) await fiber.dispose(); }
    finally { await scope.dispose(); }
  };
  try {
    supply('sessionProjections', projections(trace));
    supply('llm', forbidden('LLM'));
    supply('tools', forbidden('TOOLS'));
    supply('approvals', forbidden('APPROVALS'));
    supply('systemPrompt', { variable: record('systemPrompt.variable') });
    supply('agentDefaultModel', { currentSelection: () => ({ provider: 'phase-a-no-model', model: 'phase-a-no-model' }), saveSelection: forbidden('SAVE_SELECTION') });
    supply('typert', {
      resources: { register: record('typert.resources.register') },
      lookups: { register: record('typert.lookups.register'), configure: record('typert.lookups.configure') },
      contexts: { registerHost: record('typert.contexts.registerHost'), configureHost: record('typert.contexts.configureHost') },
    });
    supply('typertGateway', forbidden('GATEWAY'));
    supply('attachments', { imageLimits: { maxImageBytes: 1, maxImagesPerMessage: 1, maxMessageImageBytes: 1, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: [] } });
    supply('fileUploads', { registerAgentResolver: record('fileUploads.registerAgentResolver'), resolve: forbidden('FILE_UPLOAD') });
    supply('remoteAccess', { allows: () => true });
    supply('fs', forbidden('FS'));
    supply('fileReferences', forbidden('FILE_REFERENCES'));
    supply('workingDirectory', { defaultDirectory: cwd, ensure: forbidden('WORKING_DIRECTORY') });
    supply('workspaceRegistry', workspaceRegistry ?? {
      archivedSessionIds: [], get: id => id === workspace.id ? workspace : undefined, list: () => [workspace],
    });
    if (!ctx.get('sessionQuery')) await mount(runtime.SessionQueryEngine);
    const ParentRegistry = agentRegistry ?? runtime.AgentRegistry;
    class ObservedRegistry extends ParentRegistry {
      async create(options) {
        const handle = await super.create(this.observedSetup(options));
        agentHandles.set(handle.agent.id, handle);
        return handle;
      }
      async resume(options) {
        const handle = await super.resume(this.observedSetup(options));
        agentHandles.set(handle.agent.id, handle);
        return handle;
      }
      observedSetup(options) {
        if (!options.setup) return options;
        return { ...options, setup: async (agentCtx, agent) => {
          trace.push({ kind: 'setup.start', id: agent.id });
          const result = await options.setup(agentCtx, agent);
          trace.push({ kind: 'setup.done', id: agent.id });
          await onSetup?.(agentCtx, agent);
          return result;
        } };
      }
      enter(agent, owner) {
        const result = agentAdmission?.(agent, 'enter');
        assert.ok(!result || typeof result.then !== 'function', 'agentAdmission must be synchronous');
        trace.push({ kind: 'agents.enter', id: agent.id });
        return super.enter(agent, owner);
      }
      announce(agent, source, signal) {
        const result = agentAdmission?.(agent, 'announce');
        assert.ok(!result || typeof result.then !== 'function', 'agentAdmission must be synchronous');
        trace.push({ kind: 'agents.announce', id: agent.id, source });
        return super.announce(agent, source, signal);
      }
    }
    await mount(ObservedRegistry);
    await mount(runtime.AgentLoop, loopConfig);
    await mount(runtime.SessionController, { nativeOpen: false });
    const controller = ctx.get('sessionController');
    assert.ok(controller instanceof runtime.SessionController);
    return { ctx, controller, agents: ctx.get('agents'), loop: ctx.get('agentLoop'), query: ctx.get('sessionQuery'),
      workspace: ctx.get('workspaceRegistry').get(workspaceId), trace, forbiddenCalls, artifacts: runtime.artifacts, runtime, dispose,
      async disposeAgent(id) {
        const handle = agentHandles.get(id);
        assert.ok(handle, 'no public factory lifecycle handle captured for this identity');
        await handle.dispose();
        if (agentHandles.get(id) === handle) agentHandles.delete(id);
      },
      boundaries: { actual: ['Cordis/createScope', 'SessionStore (caller-owned)', 'JSONL/persistence (caller-owned)', 'SessionQueryEngine', 'AgentRegistry', 'AgentLoop', 'SessionController', 'ReactLoopAgent', 'controller setup/installModelSelection'],
        independentFakes: fakeServices, noTransport: true, noModelTurn: true, noProfile: true, projectionCacheAndNotifications: false, baseOwnedByCaller: true,
        artifactsDescribeImports: true, storageWorkspaceArtifactsImportedButNotMounted: true,
        liveEventRoutingAndDurabilityPolicyOwnedByBase: true },
    };
  } catch (error) { await dispose(); throw error; }
}
