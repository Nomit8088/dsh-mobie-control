#!/usr/bin/env node
// Isolated actual Cordis/SessionStore/JSONL/AgentRegistry/AgentLoop. No model,
// network, production bridge, user profile, tools, approvals or service restart.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
const args = process.argv.slice(2);
const root = await realpath(args[args.indexOf('--runtime-root') + 1]);
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@deepseek-ai/dsh');
const artifact = name => path.join(root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js');
const load = name => import(pathToFileURL(artifact(name)).href);
const { Context, Service } = await load('cordis');
const { createScope } = await load('dsh-scope');
const { SessionStore } = await load('dsh-session');
const { SessionPersistence } = await load('dsh-session-persistence');
const jsonlPlugin = await load('dsh-session-persistence-jsonl');
const { AgentLoop } = await load('dsh-agent-loop');
const { AgentRegistry } = await load('dsh-agent');
const { SessionQueryEngine } = await load('dsh-session-query');
const { SessionProjectionRegistry } = await load('dsh-session-projection');
const self = fileURLToPath(import.meta.url);
const runsRoot = path.join(path.dirname(self), 'phase-a-host-runs');
const workerAt = args.indexOf('--worker');
const runRoot = workerAt < 0 ? path.join(runsRoot, `coordination-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`) : path.resolve(args[workerAt + 1]);
assert.ok(path.resolve(runRoot).startsWith(runsRoot + path.sep));
await mkdir(runRoot, { recursive: true });
const header = id => ({ version: 4, id, createdAt: 1, isSeeded: false });
const sources = ['cordis', 'dsh-scope', 'dsh-session', 'dsh-session-persistence', 'dsh-session-persistence-jsonl', 'dsh-agent-loop', 'dsh-agent', 'dsh-session-projection', 'dsh-session-query', 'dsh-workspace', 'dsh-api-session-controller', 'dsh-schedule', 'dsh-subagent', 'dsh-acp', 'dsh-sdk-jsonrpc-server'];
const artifactPaths = [...sources.map(artifact), path.join(root, 'node_modules', '@deepseek-ai', 'dsh-base', 'cordis.patch.yml'), path.join(root, 'node_modules', '@deepseek-ai', 'dsh-api-session-controller', 'lib', 'client.js')];
const artifacts = await Promise.all(artifactPaths.map(async file => ({ path: path.relative(root, file).replaceAll('\\', '/'), sha256: createHash('sha256').update(await readFile(file)).digest('hex') })));
console.log(JSON.stringify({ runtime: pkg.version, node: process.version, scope: 'actual isolated providers and idle Agent lifecycle; llm/tools/systemPrompt stubs, no model/tool use', artifacts }));

// Admission evidence is private to this fixture. It only demonstrates that the
// public prepare/enter and persistence.create seams can enforce this policy.
// No durable global transaction, operation ledger or cross-process lock claimed.
class Coordinator {
  fenced = false;
  active = new Set();
  prepared = new Map();
  admitted = new WeakSet();
  restoreReceipts = new Set();
  assertOpen() { if (this.fenced) throw new Error('PHASE_A_COORDINATION_FENCED'); }
  async call(fn) {
    this.assertOpen();
    const settled = Promise.withResolvers();
    this.active.add(settled.promise);
    try { return await fn(); }
    finally { this.active.delete(settled.promise); settled.resolve(); }
  }
  async freeze() { this.fenced = true; await Promise.all([...this.active]); }
}
function coordinatedStore(coordinator) {
  return class BridgeStoreSpike extends SessionStore {
    prepare(...args) {
      coordinator.assertOpen();
      const session = super.prepare(...args);
      coordinator.prepared.set(session.id, session);
      if (args[1]?.eventState && coordinator.restoreReceipts.delete(session.id)) coordinator.admitted.add(session);
      return session;
    }
    enter(session) {
      coordinator.assertOpen();
      if (!coordinator.admitted.has(session)) throw new Error('PHASE_A_NO_DURABLE_ADMISSION');
      return super.enter(session);
    }
  };
}
async function fixture(t, name, options = {}) {
  const dir = path.join(runRoot, name);
  await mkdir(dir, { recursive: true });
  const scope = createScope(new Context(), { id: `host-coordination-${randomUUID()}` });
  const warnings = [];
  const ctx = scope.ctx.extend({ logger: { warn: message => warnings.push(String(message)) } });
  const coordinator = new Coordinator();
  const privateCtx = ctx.isolate('sessionPersistence');
  const backendFiber = privateCtx.plugin(jsonlPlugin, { root: path.join(dir, 'sessions'), compression: 'none', listConcurrency: 2 });
  await backendFiber.await();
  const backend = privateCtx.get('sessionPersistence');
  assert.ok(backend);
  assert.equal(ctx.get('sessionPersistence'), undefined);
  class BridgePersistenceFacade extends SessionPersistence {
    async create(value, settings) {
      return coordinator.call(async () => {
        await options.beforeCreate?.(value);
        const handle = await backend.create(value, settings);
        await handle.flush(); // materialize even an empty ID before publication
        const prepared = coordinator.prepared.get(value.id);
        if (prepared && prepared.header === value) coordinator.admitted.add(prepared);
        return handle;
      });
    }
    async open(id, access, settings) {
      return access === 'write' ? coordinator.call(async () => {
        const handle = await backend.open(id, access, settings);
        await handle.flush();
        coordinator.restoreReceipts.add(id);
        return handle;
      }) : backend.open(id, access, settings);
    }
    list(...params) { return backend.list(...params); }
    stat(...params) { return backend.stat(...params); }
    locate(...params) { return backend.locate(...params); }
    flush(...params) { return backend.flush(...params); }
  }
  const facadeFiber = ctx.plugin(BridgePersistenceFacade);
  await facadeFiber.await();
  const storeFiber = ctx.plugin(coordinatedStore(coordinator));
  await storeFiber.await();
  const persistence = ctx.get('sessionPersistence');
  const sessions = ctx.get('sessions');
  assert.ok(persistence instanceof BridgePersistenceFacade);
  t.after(() => scope.dispose());
  return { ctx, scope, coordinator, persistence, sessions, backend, privateCtx, dir, warnings, facadeFiber };
}
function publish(f, session) { f.ctx.effect(function* () { yield f.sessions.enter(session); f.sessions.announce(session); }); }

async function durableLine(file, value) {
  const out = await open(file, 'a');
  try { await out.write(`${JSON.stringify(value)}\n`); await out.sync(); }
  finally { await out.close(); }
}
if (workerAt >= 0) {
  const checkpoint = args[workerAt + 2];
  const f = await fixture({ after() {} }, 'child');
  const session = f.sessions.prepare('exact-attempted-id');
  await durableLine(path.join(runRoot, 'intent.jsonl'), { operationId: 'operation-123', state: 'pending', actualSessionId: session.id });
  if (checkpoint === 'intent') process.exit(86);
  const handle = await f.backend.create(session.header);
  if (checkpoint === 'pending') process.exit(86);
  await handle.flush();
  if (checkpoint === 'materialized') process.exit(86);
  throw new Error(`Unknown crash checkpoint ${checkpoint}`);
}

test('official provider composition hides raw JSONL and publishes only after materialization', async t => {
  const f = await fixture(t, 'composition');
  let observed;
  const consumer = f.ctx.plugin({ name: 'consumer', inject: ['sessions', 'sessionPersistence'], apply(ctx) { observed = { persistence: ctx.sessionPersistence.identity, store: ctx.sessions }; } });
  await consumer.await();
  assert.equal(observed.persistence, f.persistence.identity);
  assert.ok(observed.store instanceof SessionStore);
  assert.notEqual(f.persistence.identity, f.backend.identity);
  const session = f.sessions.prepare('bound');
  const handle = await f.persistence.create(session.header);
  assert.equal(f.sessions.get('bound'), undefined);
  const other = f.ctx.isolate('sessionPersistence');
  await other.plugin(jsonlPlugin, { root: path.join(f.dir, 'sessions'), compression: 'none' }).await();
  assert.ok((await other.get('sessionPersistence').list()).some(item => item.header.id === 'bound'));
  publish(f, session);
  assert.equal(f.sessions.get('bound').id, session.id);
  await handle.close();
});

test('direct create and direct enter without durable admission fail closed while fence is open', async t => {
  const f = await fixture(t, 'capability');
  assert.throws(() => f.sessions.create('direct'), /PHASE_A_NO_DURABLE_ADMISSION/);
  const session = f.sessions.prepare('prepared');
  assert.throws(() => f.sessions.enter(session), /PHASE_A_NO_DURABLE_ADMISSION/);
  assert.equal(f.sessions.list().length, 0);
  const handle = await f.persistence.create(session.header);
  publish(f, session);
  assert.equal(f.sessions.get(session.id).id, session.id);
  await handle.close();
});

test('fence drains admitted storage and rejects preprepared entry, new IDs and cold write restore', async t => {
  const started = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const f = await fixture(t, 'drain', { beforeCreate: async () => { started.resolve(); await blocked.promise; } });
  const prepared = f.sessions.prepare('inflight');
  const pending = f.persistence.create(prepared.header);
  await started.promise;
  let done = false;
  const freeze = f.coordinator.freeze().then(() => { done = true; });
  await Promise.resolve();
  assert.equal(done, false);
  assert.throws(() => f.sessions.create('direct'), /PHASE_A_COORDINATION_FENCED/);
  assert.throws(() => f.sessions.enter(prepared), /PHASE_A_COORDINATION_FENCED/);
  await assert.rejects(f.persistence.create(header('late')), /PHASE_A_COORDINATION_FENCED/);
  await assert.rejects(f.persistence.open('inflight', 'write'), /PHASE_A_COORDINATION_FENCED/);
  blocked.resolve();
  const handle = await pending;
  await freeze;
  assert.equal(done, true);
  assert.deepEqual((await f.persistence.list()).map(item => item.header.id), ['inflight']);
  assert.equal(f.sessions.list().length, 0);
  await handle.close();
});

test('real raw JSONL create is pending until flush; reliable publication must force it', async t => {
  const f = await fixture(t, 'pending');
  const handle = await f.backend.create(header('raw'));
  const physical = f.backend.locate(header('raw')).path;
  await assert.rejects(readFile(physical), { code: 'ENOENT' });
  assert.ok((await f.backend.list()).some(item => item.header.id === 'raw'));
  await handle.flush();
  assert.ok((await readFile(physical)).length > 0);
  await handle.close();
});

test('real JSONL + Query include live/cold no-cwd, but bad and future history require a strict physical audit', async t => {
  const f = await fixture(t, 'inventory');
  const cold = await f.persistence.create(header('cold-no-cwd'));
  await cold.close();
  const live = f.sessions.prepare('live-no-cwd');
  const liveHandle = await f.persistence.create(live.header);
  publish(f, live);
  const location = f.persistence.locate(header('cold-no-cwd')).path;
  const first = JSON.parse((await readFile(location, 'utf8')).split('\n')[0]);
  const bad = f.persistence.locate(header('bad')).path;
  const future = f.persistence.locate(header('future')).path.replace('session.v4.jsonl', 'session.v999.jsonl');
  await mkdir(path.dirname(bad), { recursive: true });
  await mkdir(path.dirname(future), { recursive: true });
  await writeFile(bad, '{bad json\n');
  await writeFile(future, `${JSON.stringify({ ...first, id: 'future', version: 999 })}\n`);
  await f.ctx.plugin(SessionQueryEngine).await();
  const logical = await f.ctx.get('sessionQuery').listSessions();
  assert.deepEqual(logical.map(item => item.header.id).sort(), ['cold-no-cwd', 'live-no-cwd']);
  assert.ok(logical.every(item => item.header.cwd === undefined));
  const files = (await readdir(path.join(f.dir, 'sessions'), { recursive: true })).filter(file => file.endsWith('.jsonl'));
  assert.equal(files.length, 4);
  assert.equal(logical.length, 2);
  console.log(JSON.stringify({ inventory: { logical: logical.map(item => ({ id: item.header.id, live: item.live, persisted: item.persisted })), physicalCount: files.length, diagnosticRequired: ['bad JSON', 'future format'], globalWatermark: false } }));
  await liveHandle.close();
});

test('real second JSONL provider bypasses an in-process fence for a different identity', async t => {
  const f = await fixture(t, 'foreign-bypass');
  await f.coordinator.freeze();
  const other = f.ctx.isolate('sessionPersistence');
  await other.plugin(jsonlPlugin, { root: path.join(f.dir, 'sessions'), compression: 'none' }).await();
  const handle = await other.get('sessionPersistence').create(header('foreign'));
  await handle.flush();
  await handle.close();
  assert.ok((await f.persistence.list()).some(item => item.header.id === 'foreign'));
  assert.equal(f.coordinator.admitted.has(f.sessions.get('foreign') ?? {}), false);
});

test('facade removal has no silent fallback; fence blocks store during lifecycle replacement', async t => {
  const f = await fixture(t, 'lifecycle');
  const handle = await f.persistence.create(header('retained'));
  await handle.close();
  await f.coordinator.freeze();
  await f.facadeFiber.dispose();
  assert.equal(f.ctx.get('sessionPersistence'), undefined);
  assert.ok(f.privateCtx.get('sessionPersistence'));
  assert.ok((await f.backend.list()).some(item => item.header.id === 'retained'));
  assert.throws(() => f.sessions.create('replacement'), /PHASE_A_COORDINATION_FENCED/);
});

test('actual AgentRegistry seed create and resume plus configured AgentLoop paths hit gates before Agent construction', async t => {
  const f = await fixture(t, 'agent-boundaries');
  await f.coordinator.freeze();
  let forbidden = 0;
  const dependencies = f.ctx.plugin({ name: 'no-model-dependencies', apply(ctx) {
    for (const [name, value] of Object.entries({
      llm: { invoke() { forbidden++; throw new Error('NO_MODEL'); } }, tools: {}, systemPrompt: { variable() {} },
      sessionProjections: { async register() { return { readerFor() { forbidden++; throw new Error('NO_AGENT_CONSTRUCTION'); } }; } },
    })) ctx.provide(name, value);
  } });
  await dependencies.await();
  await f.ctx.plugin(AgentRegistry).await();
  const loop = f.ctx.plugin(AgentLoop, { agents: [
    { id: 'config-fresh', sessionId: 'configured-exact' },
    { id: 'config-random' },
    { id: 'config-resume', resumeSessionId: 'configured-resume' },
  ], maxParallelToolCalls: 1 });
  await loop.await();
  const agents = f.ctx.get('agents');
  assert.ok(agents instanceof AgentRegistry);
  await assert.rejects(agents.create({ sessionId: 'fresh' }), /PHASE_A_COORDINATION_FENCED/);
  await assert.rejects(agents.create({ sessionId: 'fork', seed: [], inheritedEventCount: 0 }), /PHASE_A_COORDINATION_FENCED/);
  await assert.rejects(agents.resume({ resumeSessionId: 'cold' }), /PHASE_A_COORDINATION_FENCED/);
  await new Promise(resolve => setImmediate(resolve));
  for (const id of ['configured-exact', 'config-random', 'configured-resume']) assert.ok(f.warnings.some(message => message.includes(id) && message.includes('PHASE_A_COORDINATION_FENCED')));
  assert.equal(forbidden, 0);
  assert.equal(f.sessions.list().length, 0);
  assert.equal((await f.persistence.list()).length, 0);
  console.log(JSON.stringify({ configuredWarnings: f.warnings, scope: 'real Registry+Loop, denied before constructing ReactLoopAgent; no successful Agent lifecycle claimed' }));
});

test('actual AgentRegistry and AgentLoop create seeded child, publish durable identity, dispose and restore without model calls', async t => {
  const operations = new AsyncLocalStorage();
  const ledger = path.join(runRoot, 'agent-operation-intents.jsonl');
  const f = await fixture(t, 'agent-positive', { beforeCreate: value => durableLine(ledger, { operationId: operations.getStore(), actualSessionId: value.id, state: 'pending' }) });
  let modelCalls = 0;
  await f.ctx.plugin({ name: 'idle-only-model-dependencies', apply(ctx) {
    ctx.provide('llm', { invoke() { modelCalls++; throw new Error('NO_MODEL'); } });
    ctx.provide('tools', {});
    ctx.provide('systemPrompt', { variable() {} });
  } }).await();
  await f.ctx.plugin(SessionProjectionRegistry).await();
  await f.ctx.plugin(AgentRegistry).await();
  await f.ctx.plugin(AgentLoop, { agents: [], maxParallelToolCalls: 1 }).await();
  const agents = f.ctx.get('agents');
  const plain = await operations.run('create-operation', () => agents.create({ sessionId: 'ordinary' }));
  assert.equal(plain.agent.status, 'idle');
  const seeded = await operations.run('fork-operation', () => agents.create({ sessionId: 'seeded', seed: [], inheritedEventCount: 0, meta: { parentSession: plain.agent.session.id } }));
  assert.deepEqual((await readFile(ledger, 'utf8')).trim().split('\n').map(line => JSON.parse(line)), [
    { operationId: 'create-operation', actualSessionId: 'ordinary', state: 'pending' },
    { operationId: 'fork-operation', actualSessionId: 'seeded', state: 'pending' },
  ]);
  assert.equal(seeded.agent.session.header.parentSession, 'ordinary');
  assert.equal(seeded.agent.session.header.origin, undefined);
  assert.deepEqual(f.sessions.list().map(session => session.id).sort(), ['ordinary', 'seeded']);
  assert.deepEqual((await f.persistence.list()).map(item => item.header.id).sort(), ['ordinary', 'seeded']);
  await seeded.dispose();
  assert.equal(f.sessions.get('seeded'), undefined);
  const restored = await agents.resume({ resumeSessionId: 'seeded' });
  assert.equal(restored.agent.session.header.parentSession, 'ordinary');
  assert.equal(restored.agent.status, 'idle');
  assert.equal(modelCalls, 0);
  await restored.dispose();
  await plain.dispose();
});

for (const checkpoint of ['intent', 'pending', 'materialized']) test(`abrupt process exit at ${checkpoint} retains exact operation candidate, never manufactures successful completion`, async () => {
  const crashRoot = path.join(runRoot, `crash-${checkpoint}`);
  await mkdir(crashRoot, { recursive: true });
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [self, '--runtime-root', root, '--worker', crashRoot, checkpoint], { stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  assert.equal(result.code, 86);
  const records = (await readFile(path.join(crashRoot, 'intent.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(records, [{ operationId: 'operation-123', state: 'pending', actualSessionId: 'exact-attempted-id' }]);
  const ctx = new Context();
  const scope = createScope(ctx, { id: `verify-crash-${checkpoint}` });
  try {
    await scope.ctx.plugin(jsonlPlugin, { root: path.join(crashRoot, 'child', 'sessions'), compression: 'none' }).await();
    const identities = (await scope.ctx.get('sessionPersistence').list()).map(item => item.header.id);
    assert.deepEqual(identities, checkpoint === 'materialized' ? ['exact-attempted-id'] : []);
    console.log(JSON.stringify({ checkpoint, childExit: result.code, durableIntent: records[0], recoveredIds: identities, outcome: 'unknown/quarantine', automaticRetry: false, scope: 'process exit only, no power-loss or ACL atomic commit claim' }));
  } finally { await scope.dispose(); }
});

await writeFile(path.join(runRoot, 'source-manifest.json'), JSON.stringify({ runtime: pkg.version, node: process.version, artifacts }, null, 2));
