#!/usr/bin/env node
// No network, live profile, real Session data, model, tool or approval API is used.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const self = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
}
const runtimeRoot = option('--runtime-root');
if (!runtimeRoot) throw new Error('Required: --runtime-root <installed @deepseek-ai/dsh directory>');
const root = realpathSync(runtimeRoot);
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@deepseek-ai/dsh');
const artifact = name => path.join(root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js');
const controllerPath = artifact('dsh-api-session-controller');
const queryPath = artifact('dsh-session-query');
const { SessionController } = await import(pathToFileURL(controllerPath).href);
const { SessionQueryEngine, SessionQueryError } = await import(pathToFileURL(queryPath).href);
const { Context, Service } = await import(pathToFileURL(artifact('cordis')).href);
const reportRoot = path.join(path.dirname(self), 'phase-a-host-runs');
const workerDir = option('--crash-worker');
function assertOwnPath(value) {
  const absolute = path.resolve(value);
  assert.ok(absolute.startsWith(reportRoot + path.sep), `write outside owned fixture: ${absolute}`);
  return absolute;
}
const runDir = assertOwnPath(workerDir ?? path.join(reportRoot, `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`));
assert.ok(!existsSync(runDir) || workerDir, 'run directories are never overwritten');
await mkdir(runDir, { recursive: true });
const json = async (file, value) => writeFile(assertOwnPath(file), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
const header = (id, cwd) => ({ id, createdAt: 1, ...(cwd === undefined ? {} : { cwd }) });
const terminalEvent = { type: 'turn/end', seq: 0, time: 1, data: { turn: 1, outcome: { kind: 'completed' } } };

// The actual controller creates directories and generates IDs. External registries,
// Agent lifecycle, persistence, projections, Typert and plugin mounting are fixtures.
// agents.create never calls setup, runs an Agent loop, sends a prompt, or mounts plugins.
async function fixture(name, behavior = {}) {
  const dir = assertOwnPath(path.join(runDir, name));
  const cwd = path.join(dir, 'workspace');
  await mkdir(dir, { recursive: true });
  const agents = new Map();
  const sessions = new Map();
  const cold = new Map();
  const writes = [];
  const calls = [];
  const workspace = {
    id: 'phase-a-workspace', path: cwd, sessionIds: [],
    async attachSession(id) {
      if (behavior.attachFails) throw new Error('PHASE_A_INJECTED_ATTACH_FAILURE');
      if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
    },
  };
  const services = new Map();
  const persistence = { async list() { return [...cold.values()].map(value => ({ header: value.header, formatStatus: 'current' })); } };
  const ctx = {
    fiber: new Context().fiber,
    reflect: { provide(name, service) { services.set(name, service); } },
    get(name) { return services.get(name); },
    // Optional persistence injection is executed only against the synthetic corpus.
    inject(_names, callback) { callback({ sessionPersistence: persistence, effect() {} }); return { dispose() {} }; },
    effect(callback) { callback(); }, on() {}, emit() {}, plugin() {},
    logger: { warn(message) { throw new Error(`unexpected warning: ${message}`); } },
    typert: { resources: { register() {} }, lookups: { configure() {} }, contexts: { configureHost() {} } },
    fileUploads: { registerAgentResolver() { return () => {}; } },
    agentDefaultModel: { currentSelection() { return { provider: 'fixture-never-invoked', model: 'fixture-never-invoked' }; } },
    remoteAccess: { allows() { return true; } },
    sessions: { get(id) { return sessions.get(id); }, list() { return [...sessions.values()]; } },
    sessionProjections: {
      async register() { return { stateOf(session) { return { blank: session.blank, lastPromptAt: null }; } }; },
      summaryKeys() { return []; }, snapshot() { return { asOfSeq: -1, values: {} }; }, onEventChanged() {},
    },
    workspaceRegistry: {
      archivedSessionIds: [], get(id) { return id === workspace.id ? workspace : undefined; }, list() { return [workspace]; },
    },
    agents: {
      get(id) { return agents.get(id); },
      turnBoundaryOf(session) { return { openTurnStartSeq: null, lastTurn: session.blank ? 0 : 1 }; },
      async create(request) {
        assert.equal(request.meta.cwd, cwd, 'real controller writes only owned workspace');
        calls.push({ sessionId: request.sessionId, seeded: request.seed !== undefined });
        const session = { id: request.sessionId, header: header(request.sessionId, cwd), events: request.seed ?? [], blank: request.seed === undefined };
        const agent = { id: request.sessionId, session, status: 'idle' };
        agents.set(agent.id, agent); sessions.set(agent.id, session);
        writes.push({ sessionId: agent.id, seeded: request.seed !== undefined, inheritedEventCount: request.inheritedEventCount });
        await json(path.join(dir, `created-${writes.length}.json`), writes.at(-1));
        if (behavior.crashAfterPublish) process.exit(86);
        if (behavior.failAfterPublish) throw new Error('PHASE_A_INJECTED_POST_PUBLICATION_FAILURE');
        if (behavior.delayMs) await new Promise(resolve => setTimeout(resolve, behavior.delayMs));
        return { agent };
      },
      async resume({ resumeSessionId }) {
        const source = cold.get(resumeSessionId);
        assert.ok(source, 'resume only fixture data');
        const session = { id: resumeSessionId, header: source.header, events: source.events, blank: true };
        const agent = { id: resumeSessionId, session, status: 'idle' };
        agents.set(agent.id, agent); sessions.set(agent.id, session);
        return { agent };
      },
    },
  };
  const query = new SessionQueryEngine(ctx);
  ctx.sessionQuery = {
    listSessions: query.listSessions.bind(query),
    async observeSession(id) {
      const source = cold.get(id);
      if (!source) throw new SessionQueryError('fixture missing', 'SESSION_QUERY_SESSION_NOT_FOUND');
      return { ...source, projections: { values: {}, asOfSeq: -1 }, [Symbol.dispose]() {} };
    },
  };
  const controller = new SessionController(ctx, {});
  await controller[Service.init]();
  function live(id, blank = true) {
    const session = { id, header: header(id, cwd), events: blank ? [] : [terminalEvent], blank };
    sessions.set(id, session); agents.set(id, { id, session, status: 'idle' });
  }
  function stored(id, events = [], withCwd = true) {
    cold.set(id, { header: header(id, withCwd ? cwd : undefined), events });
  }
  return { controller, ctx, dir, cwd, workspace, agents, sessions, cold, writes, calls, live, stored };
}
function failure(error) {
  // RemoteError is a typed Error; preserve only its public correlation fields.
  return { code: error.code, message: error.message, details: error.details };
}
async function rejected(call) {
  try { await call(); } catch (error) { return failure(error); }
  throw new Error('Expected rejection');
}

if (workerDir) {
  // Crash window: fixture store has published, real controller has not returned.
  const operation = option('--operation') ?? 'create';
  assert.ok(['create', 'fork'].includes(operation));
  await json(path.join(runDir, 'intent.json'), { operation, requestKey: 'fixture-intent-1', state: 'pending' });
  const f = await fixture('crash-operation', { crashAfterPublish: true });
  f.stored('phase-a-source', [terminalEvent]);
  if (operation === 'fork') await f.controller.fork({ sessionId: 'phase-a-source' });
  else await f.controller.create({ cwd: f.cwd });
  throw new Error('crash worker unexpectedly returned');
}

const cases = [];
async function test(name, run) {
  try { cases.push({ name, status: 'passed', evidence: await run() }); }
  catch (error) { cases.push({ name, status: 'failed', error: String(error), stack: error.stack }); }
}
await test('create-blank-live-reuse', async () => {
  const f = await fixture('live-reuse'); f.live('phase-a-blank');
  const result = await f.controller.create({ cwd: f.cwd, sessionId: 'phase-a-blank' });
  assert.equal(result.sessionId, 'phase-a-blank'); assert.equal(f.calls.length, 0);
  return { result, agentsCreateCalls: f.calls.length };
});
await test('create-blank-cold-reuse', async () => {
  const f = await fixture('cold-reuse'); f.stored('phase-a-cold');
  const result = await f.controller.create({ cwd: f.cwd, sessionId: 'phase-a-cold' });
  assert.equal(result.sessionId, 'phase-a-cold'); assert.equal(f.calls.length, 0);
  return { result, agentsCreateCalls: f.calls.length, resumedFixture: true };
});
await test('create-started-requested-id-returns-different-id', async () => {
  const f = await fixture('different-id'); f.live('phase-a-used', false);
  const result = await f.controller.create({ cwd: f.cwd, sessionId: 'phase-a-used' });
  assert.notEqual(result.sessionId, 'phase-a-used'); assert.equal(f.calls.length, 1);
  return { requested: 'phase-a-used', result, agentsCreateCalls: 1 };
});
await test('create-archived-blank-not-reused', async () => {
  const f = await fixture('archived'); f.live('phase-a-archived');
  f.ctx.workspaceRegistry.archivedSessionIds.push('phase-a-archived');
  const result = await f.controller.create({ cwd: f.cwd, sessionId: 'phase-a-archived' });
  assert.notEqual(result.sessionId, 'phase-a-archived');
  return { result };
});
await test('create-replay-without-id-is-not-idempotent', async () => {
  const f = await fixture('repeat');
  const a = await f.controller.create({ cwd: f.cwd });
  const b = await f.controller.create({ cwd: f.cwd });
  assert.notEqual(a.sessionId, b.sessionId); assert.equal(f.calls.length, 2);
  return { first: a, second: b, agentsCreateCalls: 2 };
});
await test('create-attach-failure-carries-created-id', async () => {
  const f = await fixture('attach-failure', { attachFails: true });
  const error = await rejected(() => f.controller.create({ workspaceId: f.workspace.id }));
  assert.equal(error.code, 'session/workspace-attach-failed');
  assert.equal(error.details.sessionId, f.writes[0].sessionId);
  return { error, published: f.writes };
});
await test('create-post-publication-generic-error-loses-id', async () => {
  const f = await fixture('create-generic', { failAfterPublish: true });
  const error = await rejected(() => f.controller.create({ cwd: f.cwd }));
  assert.equal(error.code, 'gateway/internal'); assert.equal(error.details?.sessionId, undefined);
  assert.equal(f.writes.length, 1);
  return { error, fixtureOnlyPublishedId: f.writes[0].sessionId, automaticCorrelation: 'blocked' };
});
await test('fork-mints-child-and-copies-prefix', async () => {
  const f = await fixture('fork'); f.stored('phase-a-source', [terminalEvent]);
  const result = await f.controller.fork({ sessionId: 'phase-a-source' });
  assert.notEqual(result.sessionId, 'phase-a-source');
  assert.equal(f.writes[0].inheritedEventCount, 1); assert.equal(f.writes[0].seeded, true);
  return { result, published: f.writes };
});
await test('fork-attach-failure-carries-child-id', async () => {
  const f = await fixture('fork-attach', { attachFails: true }); f.stored('phase-a-source', [terminalEvent]);
  f.workspace.sessionIds.push('phase-a-source');
  const error = await rejected(() => f.controller.fork({ sessionId: 'phase-a-source' }));
  assert.equal(error.code, 'session/workspace-attach-failed');
  assert.equal(error.details.sessionId, f.writes[0].sessionId);
  return { error, published: f.writes };
});
await test('fork-post-publication-generic-error-loses-child-id', async () => {
  const f = await fixture('fork-generic', { failAfterPublish: true }); f.stored('phase-a-source', [terminalEvent]);
  const error = await rejected(() => f.controller.fork({ sessionId: 'phase-a-source' }));
  assert.equal(error.code, 'gateway/internal'); assert.equal(error.details?.sessionId, undefined);
  assert.equal(f.writes.length, 1);
  return { error, fixtureOnlyPublishedId: f.writes[0].sessionId, automaticCorrelation: 'blocked' };
});
await test('create-timeout-does-not-cancel-or-replay', async () => {
  const f = await fixture('timeout', { delayMs: 60 });
  const pending = f.controller.create({ cwd: f.cwd });
  let timer;
  const observed = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(() => resolve('caller-timeout'), 10); })]);
  clearTimeout(timer); assert.equal(observed, 'caller-timeout');
  const lateResult = await pending; assert.equal(f.calls.length, 1);
  return { observed, lateResult, agentsCreateCalls: 1, retryIssued: false, responseLostRecovery: 'blocked without reliable host correlation' };
});
await test('fork-timeout-does-not-cancel-or-replay', async () => {
  const f = await fixture('fork-timeout', { delayMs: 60 }); f.stored('phase-a-source', [terminalEvent]);
  const pending = f.controller.fork({ sessionId: 'phase-a-source' });
  let timer;
  const observed = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(() => resolve('caller-timeout'), 10); })]);
  clearTimeout(timer); assert.equal(observed, 'caller-timeout');
  const lateResult = await pending; assert.equal(f.calls.length, 1);
  return { observed, lateResult, agentsCreateCalls: 1, retryIssued: false, responseLostRecovery: 'blocked without reliable host correlation' };
});
await test('create-cwd-conflict-carries-requested-id', async () => {
  const f = await fixture('cwd-conflict'); f.live('phase-a-conflict');
  f.sessions.get('phase-a-conflict').header.cwd = path.join(f.cwd, 'other');
  const error = await rejected(() => f.controller.create({ cwd: f.cwd, sessionId: 'phase-a-conflict' }));
  assert.equal(error.code, 'session/conflict'); assert.equal(error.details.sessionId, 'phase-a-conflict');
  assert.equal(f.calls.length, 0);
  return { error, agentsCreateCalls: 0 };
});
await test('same-id-concurrent-blank-reuse-is-only-local-serialization', async () => {
  const f = await fixture('same-id');
  const results = await Promise.all([f.controller.create({ cwd: f.cwd, sessionId: 'phase-a-same' }), f.controller.create({ cwd: f.cwd, sessionId: 'phase-a-same' })]);
  assert.equal(results[0].sessionId, 'phase-a-same'); assert.equal(results[1].sessionId, 'phase-a-same');
  assert.equal(f.calls.length, 1);
  return { results, agentsCreateCalls: 1, idempotencyGuarantee: false, note: 'same requested ID, same controller, still blank only' };
});
await test('cold-archive-and-hidden-enumeration', async () => {
  const f = await fixture('enumeration');
  f.stored('phase-a-history'); f.stored('phase-a-archived'); f.stored('phase-a-hidden-no-cwd', [], false);
  f.ctx.workspaceRegistry.archivedSessionIds.push('phase-a-archived');
  const corpus = await f.ctx.sessionQuery.listSessions();
  const listed = await f.controller.list({});
  assert.equal(corpus.length, 3);
  assert.deepEqual(listed.items.map(item => item.sessionId).sort(), ['phase-a-archived', 'phase-a-history']);
  assert.equal('watermark' in listed, false);
  return { corpusIds: corpus.map(item => item.header.id), publicIds: listed.items.map(item => item.sessionId), archivedIds: f.ctx.workspaceRegistry.archivedSessionIds, responseKeys: Object.keys(listed), completePublicEnumeration: 'blocked' };
});
await test('same-controller-two-concurrent-creates-have-no-global-admission-freeze', async () => {
  const f = await fixture('concurrency', { delayMs: 30 });
  const first = f.controller.create({ cwd: f.cwd });
  // Both calls use this single actual controller instance and fixture Agent
  // service. This is no evidence for multiple controllers or desktop execution.
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = f.controller.create({ cwd: f.cwd });
  const results = await Promise.all([first, second]);
  assert.equal(f.writes.length, 2); assert.notEqual(results[0].sessionId, results[1].sessionId);
  return { results, agentsCreateCalls: f.calls.length, publicMigrationLock: 'blocked', coverage: 'one actual controller instance, two concurrent create calls, fixture Agent service; no second controller or desktop execution' };
});
for (const operation of ['create', 'fork']) await test(`process-crash-after-${operation}-before-response`, async () => {
  const crashDir = assertOwnPath(path.join(runDir, `crash-worker-${operation}`));
  const child = spawnSync(process.execPath, [self, '--runtime-root', root, '--crash-worker', crashDir, '--operation', operation], { stdio: 'ignore', timeout: 10000 });
  if (child.error) throw child.error;
  assert.equal(child.status, 86);
  const intent = JSON.parse(await readFile(path.join(crashDir, 'intent.json'), 'utf8'));
  const published = JSON.parse(await readFile(path.join(crashDir, 'crash-operation', 'created-1.json'), 'utf8'));
  assert.equal(intent.state, 'pending'); assert.equal(intent.sessionId, undefined);
  return { childExitCode: child.status, intent, fixtureOnlyPublishedId: published.sessionId, controllerResponseRecorded: false, automaticCorrelation: 'blocked', retryIssued: false, coverage: 'actual imported controller in separate child; fixture Agent persistence and intentional process.exit' };
});

const artifacts = [];
for (const file of [path.join(root, 'package.json'), path.join(root, 'lib', 'bin.js'), controllerPath,
  path.join(path.dirname(controllerPath), 'types', 'types.d.ts'), path.join(path.dirname(controllerPath), 'client.js'), queryPath, artifact('dsh-workspace'), artifact('dsh-typert-protocol'),
  path.join(root, 'node_modules', '@deepseek-ai', 'dsh-session', 'lib', 'types', 'fork.js'), self]) {
  const bytes = await readFile(file);
  artifacts.push({ path: file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
}
const installedPackages = [];
for (const name of ['dsh-api-session-controller', 'dsh-session-query', 'dsh-session', 'dsh-workspace', 'cordis']) {
  const file = path.join(root, 'node_modules', '@deepseek-ai', name, 'package.json');
  const bytes = await readFile(file);
  const value = JSON.parse(bytes);
  installedPackages.push({ name: value.name, version: value.version, path: realpathSync(file), sha256: createHash('sha256').update(bytes).digest('hex') });
}
const report = {
  installedPackages,
  recordedAt: new Date().toISOString(), node: process.version, platform: process.platform,
  runtimeRoot: root, installedVersion: pkg.version,
  validationLevel: 'actual installed controller and query engine; synthetic external services; no live-profile integration',
  safety: { networkUsed: false, liveSessionsAccessed: false, modelCalls: 0, toolCalls: 0, approvalCalls: 0, hostRestarted: false, writesRoot: runDir },
  loadedRuntime: { controllerMemoryHashProven: false, note: 'Read-only process command-line evidence is recorded separately; import targets prove this probe only.' },
  artifacts, cases,
  summary: { passed: cases.filter(item => item.status === 'passed').length, failed: cases.filter(item => item.status === 'failed').length,
    initialPlatformModeEnablement: 'blocked', migrationReadiness: 'blocked', correlationAfterResponseLoss: 'blocked', desktopCreationCoordination: 'blocked' },
};
await json(path.join(runDir, 'result.json'), report);
console.log(JSON.stringify({ report: path.join(runDir, 'result.json'), ...report.summary }, null, 2));
if (report.summary.failed) process.exitCode = 1;
