// Real installed bundle/patch/resolver/Loader execution in a caller-owned temp root.
// This is a fixture composition, not the production Host or an authorization API.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

const packageNames = ['dsh-app-boot', 'cordis', 'cordis-plugin-loader', 'cordis-plugin-include', 'dsh-session', 'dsh-agent', 'dsh-agent-loop', 'dsh-session-persistence-jsonl', 'dsh-session-query', 'dsh-session-persistence'];
export async function loadBundleRuntime(runtimeRoot) {
  const root = await realpath(runtimeRoot);
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@deepseek-ai/dsh');
  assert.equal(manifest.version, '0.2.2-rc.1');
  const artifacts = await Promise.all(packageNames.map(async name => {
    const dir = path.join(root, 'node_modules', '@deepseek-ai', name);
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    const file = path.join(dir, 'lib', 'index.js');
    return { name: pkg.name, version: pkg.version, exports: pkg.exports, file, sha256: createHash('sha256').update(await readFile(file)).digest('hex') };
  }));
  const appBoot = await import(pathToFileURL(artifacts[0].file).href);
  const session = await import(pathToFileURL(artifacts[4].file).href);
  const basePatch = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-base', 'cordis.patch.yml');
  const basePatches = appBoot.loadOverlayPatches('phase-a-bundle', basePatch);
  return { root, version: manifest.version, appBoot, session, basePatch, basePatches, artifacts,
    basePatchSha256: createHash('sha256').update(await readFile(basePatch)).digest('hex') };
}

const sessionSource = `import { SessionStore } from '@deepseek-ai/dsh-session';
export const inject = ['phaseABundle'];
export async function apply(ctx) {
  const state = ctx.phaseABundle;
  class BundleSessionStore extends SessionStore {
    prepare(id, options) { state.check('sessions.prepare', id, state.guards.sessions); return super.prepare(id, options); }
    enter(session) { state.check('sessions.enter', session.id, state.guards.sessions); return super.enter(session); }
    announce(session) { state.trace.push('sessions.announce'); return super.announce(session); }
  }
  await ctx.plugin(BundleSessionStore);
  state.trace.push('sessions.ready');
}
`;
const agentSource = `import { AgentRegistry } from '@deepseek-ai/dsh-agent';
// The replacement registry explicitly waits for persistence. The installed
// AgentLoop otherwise treats it as optional on exact-sessionId config startup.
export const inject = ['phaseABundle', 'sessions', 'sessionProjections', 'sessionPersistence'];
export async function apply(ctx) {
  const state = ctx.phaseABundle;
  class BundleAgentRegistry extends AgentRegistry {
    create(options) { state.check('agents.create', options.sessionId, state.guards.agents !== 'none'); return super.create(options); }
    resume(options) { state.check('agents.resume', options.resumeSessionId, state.guards.agents !== 'none'); return super.resume(options); }
    enter(agent, owner) { state.check('agents.enter', agent.id, state.guards.agents === 'all'); return super.enter(agent, owner); }
  }
  await ctx.plugin(BundleAgentRegistry);
  state.trace.push('agents.ready');
}
`;
const persistenceSource = `import { Config, apply as applyJsonl, name } from '@deepseek-ai/dsh-session-persistence-jsonl';
import { SessionPersistence } from '@deepseek-ai/dsh-session-persistence';
export const inject = ['phaseABundle'];
export async function apply(ctx, config) {
  const state = ctx.phaseABundle;
  const rawCtx = ctx.isolate('sessionPersistence');
  await rawCtx.plugin({ Config, apply: applyJsonl, name }, { root: config.root, compression: 'none', listConcurrency: 3 });
  const raw = rawCtx.get('sessionPersistence');
  state.rawBackend = raw;
  for (const seed of state.seeds) {
    const handle = await raw.create(seed.header);
    try { if (seed.events.length) await handle.append(seed.events); await handle.flush(); } finally { await handle.close(); }
  }
  class BundlePersistence extends SessionPersistence {
    create(header, options) { state.check('persistence.create', header.id, state.guards.persistence); return raw.create(header, options); }
    open(id, access, options) { state.check('persistence.open:' + access, id, state.guards.persistence && access === 'write'); return raw.open(id, access, options); }
    list(options) { state.trace.push('persistence.list'); return raw.list(options); }
    stat(id, options) { return raw.stat(id, options); }
    flush() { state.check('persistence.flush', undefined, state.guards.persistence); return raw.flush(); }
  }
  await ctx.plugin(BundlePersistence);
  state.trace.push('persistence.ready');
}
`;
const peripheralsSource = `export const inject = ['phaseABundle'];
export function apply(ctx) {
  const state = ctx.phaseABundle;
  ctx.provide('sessionProjections', {
    async register(definition) {
      state.trace.push('projection.register:' + definition.key);
      const stateOf = session => session.snapshotEvents().reduce((value, event) => definition.apply(value, event), definition.init());
      return { stateOf, readerFor: session => () => stateOf(session) };
    },
  });
  const forbidden = name => new Proxy({}, { get(_target, key) {
    if (typeof key === 'symbol' || key === 'then') return undefined;
    state.forbidden.push(name + '.' + String(key));
    throw new Error('PHASE_A_FORBIDDEN_' + name + '_' + String(key));
  } });
  ctx.provide('llm', forbidden('LLM'));
  ctx.provide('tools', forbidden('TOOLS'));
  ctx.provide('systemPrompt', { variable: () => () => {} });
  state.trace.push('peripherals.ready');
}
`;
const consumerSource = `export const inject = ['phaseABundle', 'sessions', 'agents', 'sessionPersistence'];
export function apply(ctx) {
  const state = ctx.phaseABundle;
  state.trace.push('consumer.start');
  state.consumer = { sessions: ctx.sessions, agents: ctx.agents, persistence: ctx.sessionPersistence };
  ctx.provide('phaseAConsumer', { list: () => ctx.sessionPersistence.list() });
}
`;

/**
 * Executes installed loadProfileDirectory -> createRuntimeResolution ->
 * PluginPackages -> boot -> Include patches -> real provider/consumer imports.
 * Only this function's new profile and bundle inside dataRoot are written.
 * guards are test-only synchronous switches, not durable authorization.
 * strict=false exposes unsafe loader outcomes for negative tests; assertReady()
 * and coverage.safe always report their diagnostic instead of an empty result.
 */
export async function createBundleFixture({ runtimeRoot, runtime: loaded, dataRoot, guards = {}, seeds = [],
  loop = false, configAgents = [], omitProviders = [], duplicateProvider = false,
  missingBundle = false, profilePatches = [], strict = true, consumerFirst = true, replacement = 'disable-insert',
  sourceOverrides = {}, coordination } = {}) {
  const runtime = loaded ?? await loadBundleRuntime(runtimeRoot);
  const root = await assertTemporaryDataRoot(dataRoot);
  await mkdir(root, { recursive: true });
  const profileDir = path.join(root, 'profiles', 'fixture');
  const bundleName = `@phase-a/bridge-${randomUUID()}`;
  const bundleDir = path.join(profileDir, 'node_modules', ...bundleName.split('/'));
  await mkdir(bundleDir, { recursive: true });
  const files = { 'session.mjs': sessionSource, 'agent.mjs': agentSource, 'persistence.mjs': persistenceSource,
    'peripherals.mjs': peripheralsSource, 'consumer.mjs': consumerSource, 'session-duplicate.mjs': sessionSource };
  // Explicit fixture-only implementations, still imported by the real Loader.
  // These are not package discovery, persisted capabilities or trusted inputs.
  for (const [file, source] of Object.entries(sourceOverrides)) {
    assert.ok(Object.hasOwn(files, file) && typeof source === 'string', 'unsupported fixture source override');
    files[file] = source;
  }
  const exports = Object.fromEntries(Object.keys(files).map(file => [`./${file.slice(0, -4)}`, `./${file}`]));
  const bundleManifest = { name: bundleName, version: '1.0.0', type: 'module', exports,
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    dependencies: Object.fromEntries(['cordis', 'dsh-session', 'dsh-agent', 'dsh-agent-loop', 'dsh-session-persistence', 'dsh-session-persistence-jsonl'].map(name => [`@deepseek-ai/${name}`, '*'])) };
  for (const [file, content] of Object.entries(files)) await writeFile(path.join(bundleDir, file), content, { flag: 'wx' });
  await writeFile(path.join(bundleDir, 'package.json'), `${JSON.stringify(bundleManifest, null, 2)}\n`, { flag: 'wx' });
  const baseRows = runtime.appBoot.composeEntries([runtime.basePatches]);
  const consumer = { id: 'phase-a-consumer', name: `${bundleName}/consumer` };
  const additions = [{ id: 'phase-a-peripherals', name: `${bundleName}/peripherals` },
    ...(!consumerFirst ? [consumer] : []), { id: 'phase-a-query', name: '@deepseek-ai/dsh-session-query' }];
  if (duplicateProvider) additions.push({ id: 'phase-a-duplicate-session', name: `${bundleName}/session-duplicate` });
  const replacements = [
    { id: 'session', name: `${bundleName}/session`, config: {} },
    { id: 'agent', name: `${bundleName}/agent`, config: {} },
    { id: 'session-persistence-jsonl', name: `${bundleName}/persistence`, config: { root: path.join(root, 'sessions') } },
  ].map(row => ({ ...row, disabled: omitProviders.includes(row.id) }));
  assert.ok(['disable-insert', 'rename'].includes(replacement));
  // A patch's name is an identity guard, NOT a rename operation. The supported
  // composition disables base rows and inserts distinct replacement rows.
  const providerPatches = replacement === 'rename' ? replacements : [{ insert: replacements.map(row => ({ ...row, id: `phase-a-${row.id}` })) }];
  const loopPatches = loop ? [{ id: 'agent-loop', name: '@deepseek-ai/dsh-agent-loop', disabled: false, config: { agents: configAgents } }] : [];
  // Disable EVERY installed base row before any config expression can activate.
  const patches = [
    ...baseRows.map(row => ({ id: row.id, disabled: true })),
    ...providerPatches, ...loopPatches, { insert: additions },
  ];
  await writeFile(path.join(bundleDir, 'cordis.patch.yml'), `${JSON.stringify(patches, null, 2)}\n`, { flag: 'wx' });
  const selected = ['@deepseek-ai/dsh-base', bundleName, ...(missingBundle ? [`@phase-a/missing-${randomUUID()}`] : [])];
  await writeFile(path.join(profileDir, 'package.json'), `${JSON.stringify({ private: true, type: 'module', dependencies: { [bundleName]: '1.0.0' }, dsh: { profile: { bundles: selected } } }, null, 2)}\n`, { flag: 'wx' });
  await writeFile(path.join(profileDir, 'cordis.patch.yml'), `${JSON.stringify(profilePatches, null, 2)}\n`, { flag: 'wx' });
  const configPath = path.join(profileDir, 'cordis.yml');
  await writeFile(configPath, `${JSON.stringify(consumerFirst ? [consumer] : [], null, 2)}\n`, { flag: 'wx' });
  const installAnchor = path.join(runtime.root, 'package.json');
  const profile = runtime.appBoot.loadProfileDirectory('phase-a-bundle', profileDir, installAnchor);
  const resolution = await runtime.appBoot.createRuntimeResolution({ installAnchor, profile, home: root });
  const allPatches = [...profile.layers.flatMap(layer => layer.patches), ...profile.patches];
  const patchWarnings = [];
  // Match the Include's nonempty root followed by the parsed bundle stack.
  const rows = runtime.appBoot.composeEntries([consumerFirst ? [{ insert: [consumer] }] : [], allPatches], message => patchWarnings.push(message));
  const state = {
    trace: [], failures: [], events: [], forbidden: [], logs: [], seeds, coordination,
    guards: { sessions: true, persistence: true, agents: 'all', ...guards }, allowed: false,
    check(boundary, id, guarded) {
      this.trace.push(boundary);
      if (guarded && !this.allowed) throw new Error(`PHASE_A_BUNDLE_PERMIT_REQUIRED:${boundary}:${id ?? ''}`);
    },
  };
  let ctx;
  const dispose = async () => { if (ctx) await ctx.fiber.dispose(); };
  try {
    ctx = await runtime.appBoot.boot('phase-a-bundle', configPath, allPatches, async target => {
      target.provide('phaseABundle', state);
      target.on('agent-loop/config-start-failed', payload => state.failures.push(payload));
      for (const name of ['session/created', 'agent/created', 'session/disposed', 'agent/disposed']) target.on(name, payload => state.events.push({ name, id: payload.agent?.id ?? payload.id }));
      target.logger.exporter({ levels: { default: 3 }, export: record => {
        if (record.type === 'warn' || record.type === 'error') state.logs.push({ type: record.type, text: record.args.map(String).join(' ') });
      } });
      await target.plugin(runtime.appBoot.PluginPackages, { resolution });
    });
    const diagnostics = [];
    for (const item of profile.skippedBundles) diagnostics.push({ code: 'SKIPPED_BUNDLE', ...item });
    for (const warning of patchWarnings) diagnostics.push({ code: 'PATCH_WARNING', message: warning });
    const providerSpecs = [['session', 'sessions', 'session'], ['agent', 'agents', 'agent'], ['session-persistence-jsonl', 'sessionPersistence', 'persistence']];
    for (const [id, service, subpath] of providerSpecs) {
      const candidates = rows.filter(row => !row.disabled && (row.name === `${bundleName}/${subpath}` || row.name === `${bundleName}/${subpath}-duplicate`));
      if (candidates.length !== 1) diagnostics.push({ code: 'PROVIDER_COUNT', id, count: candidates.length });
      if (ctx.get(service) === undefined) diagnostics.push({ code: 'MISSING_SERVICE', id, service });
    }
    if (ctx.get('phaseAConsumer') === undefined) diagnostics.push({ code: 'CONSUMER_NOT_ACTIVE' });
    if (ctx.get('sessionQuery') === undefined) diagnostics.push({ code: 'QUERY_NOT_ACTIVE' });
    if (state.forbidden.length) diagnostics.push({ code: 'FORBIDDEN_PERIPHERAL', accesses: [...state.forbidden] });
    const coverage = { safe: diagnostics.length === 0, fullHost: false, inventoryComplete: false,
      diagnosticBoundary: 'fixture provider rows and explicit consumers in one independent Context', diagnostics,
      fixtures: ['permit switch', 'projection reducer', 'systemPrompt variable', 'fail-on-access llm/tools'],
      real: ['bundle manifests', 'profile parsing', 'patch application', 'runtime resolver', 'PluginPackages', 'Loader/Include', 'SessionStore', 'AgentRegistry', 'JSONL', 'SessionQueryEngine', ...(loop ? ['AgentLoop config lifecycle'] : [])],
    };
    const assertReady = () => {
      if (!coverage.safe) throw Object.assign(new Error(`PHASE_A_BUNDLE_UNSAFE:${JSON.stringify(diagnostics)}`), { diagnostics });
    };
    if (strict) assertReady();
    return { ctx, state, runtime, profile, resolution, bundleName, bundleDir, profileDir, configPath, rows,
      coverage, assertReady, dispose, backend: ctx.get('sessionPersistence'), rawBackend: state.rawBackend,
      sessions: ctx.get('sessions'), agents: ctx.get('agents'), query: ctx.get('sessionQuery') };
  } catch (error) {
    await dispose();
    throw error;
  }
}
