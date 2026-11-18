#!/usr/bin/env node
// A05 isolated provider spike. The installed runtime is imported read-only.
// No Host, profile, model request, tool execution, approval, network or disk backend.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import nodeTest from 'node:test';

const configChild = process.env.DSH_PHASE_A_CONFIG_UNLOAD_CHILD === '1';
// The bounded child runs only the configured teardown probe, without a nested
// node --test worker, so its IPC observations reach the supervising parent.
const test = (name, ...options) => !configChild || name.startsWith('configured exact identity creates') ? nodeTest(name, ...options) : undefined;

const args = process.argv.slice(2);
const argument = args.indexOf('--runtime-root');
const runtimeRoot = argument < 0 ? process.env.DSH_PHASE_A_RUNTIME_ROOT : args[argument + 1];
if (!runtimeRoot) throw new Error('Required: --runtime-root <installed @deepseek-ai/dsh directory>');
const root = await realpath(runtimeRoot);
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@deepseek-ai/dsh');
const artifact = name => path.join(root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js');
const artifacts = ['cordis', 'dsh-scope', 'dsh-session', 'dsh-agent', 'dsh-agent-loop', 'dsh-session-persistence'].map(artifact);
const [{ Context }, { createScope }, { Session, SessionStore }, { AgentRegistry }, { AgentLoop }, { SessionPersistenceNotFoundError }] = await Promise.all(artifacts.map(file => import(pathToFileURL(file).href)));
console.log(JSON.stringify({ runtime: pkg.version, node: process.version, artifacts: await Promise.all(artifacts.map(async file => ({ path: path.relative(root, file).replaceAll('\\', '/'), sha256: createHash('sha256').update(await readFile(file)).digest('hex') }))) }));

// Test-local permit, NOT a durable coordinator or a production authorization API.
// Neither metadata nor an ambient initiator is accepted as permission. A permit
// is bound to one exact id and one provider generation and survives async calls.
function authority(trace) {
  const storage = new AsyncLocalStorage();
  const generation = Symbol('provider generation');
  let active = true;
  return {
    run(id, operation) { return storage.run({ id, generation }, operation); },
    close() { active = false; },
    check(id, boundary) {
      trace.push(boundary);
      const permit = storage.getStore();
      if (!active) throw new Error('PHASE_A_PROVIDER_UNLOADED');
      if (permit?.id !== id || permit.generation !== generation) throw new Error('PHASE_A_PERMIT_REQUIRED');
    },
  };
}

// Independent required dependency fake. This folds the actual installed
// definitions over the real Session log, but is NOT the projection service's
// persistence/cache/catch-up implementation. Typert remains absent.
function projectionFake(trace) {
  return {
    async register(definition) {
      trace.push(`projection.register:${definition.key}`);
      const stateOf = session => session.snapshotEvents().reduce((state, event) => definition.apply(state, event), definition.init());
      return { stateOf, readerFor: session => () => stateOf(session) };
    },
  };
}

async function fixture(t, context = new Context()) {
  const scope = createScope(context, { id: `phase-a-provider-${randomUUID()}` });
  const trace = [];
  const warnings = [];
  const events = [];
  const gate = authority(trace);
  const ctx = scope.ctx.extend({ logger: { warn: message => warnings.push(String(message)) } });
  const cleanup = [];
  for (const name of ['session/created', 'session/disposed', 'agent/created', 'agent/disposed']) {
    // Untagged observers see all real carriers, including AgentLoop's own scope.
    cleanup.push(context.on(name, payload => events.push(`${name}:${payload.agent?.id ?? payload.id}`)));
  }
  ctx.provide('sessionProjections', projectionFake(trace));
  ctx.effect(() => () => gate.close(), 'phase-a.permit-generation()');
  class PermittedSessionStore extends SessionStore {
    prepare(id, options) { gate.check(id, 'sessions.prepare'); return super.prepare(id, options); }
    enter(session) { gate.check(session.id, 'sessions.enter'); return super.enter(session); }
    announce(session) { trace.push('sessions.announce'); return super.announce(session); }
  }
  class PermittedAgentRegistry extends AgentRegistry {
    // Base AgentRegistry only needs sessionProjections. This custom provider's
    // exact-live-session admission adds its own explicit required dependency.
    static inject = [...AgentRegistry.inject, 'sessions'];
    resume(options) { trace.push('agents.resume'); return super.resume(options); }
    enter(agent, owner) {
      gate.check(agent.id, 'agents.enter');
      if (this.ctx.sessions.get(agent.id) !== agent.session) throw new Error('PHASE_A_EXACT_LIVE_SESSION_REQUIRED');
      return super.enter(agent, owner);
    }
    announce(agent, source, signal) { trace.push(`agents.announce:${source}`); return super.announce(agent, source, signal); }
  }
  // Formal Cordis service registration. No service instance replacement and no
  // patching of AgentLoop.initializeAgent/resumeWith (or any runtime method).
  const storeProvider = ctx.plugin(PermittedSessionStore);
  await storeProvider.await();
  const agentProvider = ctx.plugin(PermittedAgentRegistry);
  await agentProvider.await();
  const sessions = ctx.get('sessions');
  const agents = ctx.get('agents');
  assert.ok(sessions instanceof PermittedSessionStore);
  assert.ok(agents instanceof PermittedAgentRegistry);
  t.after(async () => { await scope.dispose(); for (const dispose of cleanup) dispose(); });
  return { context, scope, ctx, trace, warnings, events, gate, sessions, agents, storeProvider, agentProvider };
}

function fakeAgent(ctx, session) {
  const agent = { id: session.id, session, status: 'idle' };
  const scope = createScope(ctx, agent);
  Object.assign(agent, { ctx: scope.ctx, scope });
  return agent;
}

// Required AgentLoop peripherals are explicit independent fakes. Any access to
// llm/tools fails the test, so a provider startup cannot silently start a turn.
async function mountLoop(f, config = { agents: [] }) {
  const forbidden = name => new Proxy({}, { get(_target, key) {
    // Cordis tracing probes symbol metadata; it is not a model/tool operation.
    if (typeof key === 'symbol' || key === 'then') return undefined;
    throw new Error(`PHASE_A_FORBIDDEN_${name}_${String(key)}`);
  } });
  if (f.ctx.get('llm') === undefined) {
    f.ctx.provide('llm', forbidden('LLM'));
    f.ctx.provide('tools', forbidden('TOOLS'));
    f.ctx.provide('systemPrompt', { variable: name => { f.trace.push(`systemPrompt.variable:${name}`); return () => {}; } });
  }
  const scope = createScope(f.ctx, { id: `phase-a-loop-${randomUUID()}` });
  const provider = scope.ctx.plugin(AgentLoop, config);
  await provider.await();
  assert.ok(f.ctx.get('agentLoop') instanceof AgentLoop);
  return { dispose: scope.dispose };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// Entire persistence fixture is process-local memory. Optional guarded=true
// models ONLY an early public facade permit check, not durable fencing.
function memoryPersistence(f, { guarded = false } = {}) {
  const records = new Map();
  let opens = 0;
  let closes = 0;
  const handle = record => ({
    header: record.header,
    inheritedEventCount: 0,
    async read() { f.trace.push('persistence.read'); return { events: structuredClone(record.events), eventState: 'detached' }; },
    async append(events) { f.trace.push('persistence.append'); record.events.push(...structuredClone(events)); },
    async close() { f.trace.push('persistence.close'); closes++; },
  });
  const persistence = {
    async create(header) {
      if (guarded) f.gate.check(header.id, 'persistence.permit:create');
      f.trace.push('persistence.create');
      const record = { header: structuredClone(header), events: [] };
      assert.equal(records.has(header.id), false);
      records.set(header.id, record);
      return handle(record);
    },
    async open(id, mode) {
      if (guarded) f.gate.check(id, 'persistence.permit:open');
      f.trace.push(`persistence.open:${mode}`);
      opens++;
      const record = records.get(id);
      if (!record) throw new SessionPersistenceNotFoundError(id);
      return handle(record);
    },
  };
  f.ctx.provide('sessionPersistence', persistence);
  return {
    records, persistence,
    get opens() { return opens; },
    get closes() { return closes; },
    seed(id, events = []) {
      const session = Session.create(id);
      records.set(id, { header: structuredClone(session.header), events: structuredClone(events) });
    },
  };
}

const id = () => `phase-a-agent-${randomUUID()}`;

test('formally composed real providers register the required projection and reject direct missing-permit entries before publication', async t => {
  const f = await fixture(t);
  assert.deepEqual(f.trace, ['projection.register:turnBoundary']);
  const session = Session.create(id());
  const agent = fakeAgent(f.ctx, session);
  assert.throws(() => f.sessions.create(id()), /PHASE_A_PERMIT_REQUIRED/);
  assert.throws(() => f.sessions.prepare(id()), /PHASE_A_PERMIT_REQUIRED/);
  assert.throws(() => f.sessions.enter(session), /PHASE_A_PERMIT_REQUIRED/);
  assert.throws(() => f.agents.enter(agent, undefined), /PHASE_A_PERMIT_REQUIRED/);
  await assert.rejects(async () => await f.agents.register(agent), /PHASE_A_PERMIT_REQUIRED/);
  assert.deepEqual(f.sessions.list(), []);
  assert.deepEqual(f.agents.list(), []);
  assert.deepEqual(f.events, [], 'neither created nor disposed can precede admission');
});

test('direct register requires the exact live Session from the custom provider', async t => {
  const f = await fixture(t);
  const sessionId = id();
  const external = Session.create(sessionId);
  const agent = fakeAgent(f.ctx, external);
  await assert.rejects(f.gate.run(sessionId, async () => await f.agents.register(agent)), /PHASE_A_EXACT_LIVE_SESSION_REQUIRED/);
  assert.deepEqual(f.events, []);
  await f.gate.run(sessionId, async () => {
    const session = f.sessions.create(sessionId);
    const liveAgent = fakeAgent(f.ctx, session);
    const registration = f.agents.register(liveAgent);
    await registration;
    assert.equal(f.agents.get(sessionId), liveAgent);
    assert.deepEqual(f.events, [`session/created:${sessionId}`, `agent/created:${sessionId}`]);
    await registration();
    assert.equal(f.agents.get(sessionId), undefined);
  });
});

test('a previously prepared Session and a wrong-id permit cannot bypass enter', async t => {
  const f = await fixture(t);
  const sessionId = id();
  const prepared = f.gate.run(sessionId, () => f.sessions.prepare(sessionId));
  assert.throws(() => f.sessions.enter(prepared), /PHASE_A_PERMIT_REQUIRED/);
  assert.throws(() => f.gate.run(id(), () => f.sessions.enter(prepared)), /PHASE_A_PERMIT_REQUIRED/);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.sessions.list(), []);
});

test('public detach capabilities cannot remove a later same-id Agent or Session', async t => {
  const f = await fixture(t);
  const sessionId = id();
  await f.gate.run(sessionId, async () => {
    const first = f.sessions.prepare(sessionId);
    const detachSession = f.sessions.enter(first);
    f.sessions.announce(first);
    const firstAgent = fakeAgent(f.ctx, first);
    const detachAgent = f.agents.enter(firstAgent, undefined);
    await f.agents.announce(firstAgent, 'startup');
    detachAgent();
    detachSession();
    const second = f.sessions.prepare(sessionId);
    const detachSecondSession = f.sessions.enter(second);
    f.sessions.announce(second);
    const secondAgent = fakeAgent(f.ctx, second);
    const detachSecondAgent = f.agents.enter(secondAgent, undefined);
    await f.agents.announce(secondAgent, 'startup');
    detachAgent();
    detachSession();
    assert.equal(f.sessions.get(sessionId), second);
    assert.equal(f.agents.get(sessionId), secondAgent);
    detachSecondAgent();
    detachSecondSession();
  });
  assert.equal(f.events.length, 8);
  assert.deepEqual(f.sessions.list(), []);
  assert.deepEqual(f.agents.list(), []);
});

test('real AgentLoop fresh create crosses both custom providers and leaves the Agent idle', async t => {
  const f = await fixture(t);
  const memory = memoryPersistence(f, { guarded: true });
  const loop = await mountLoop(f);
  const sessionId = id();
  f.trace.length = 0;
  const handle = await f.gate.run(sessionId, () => f.agents.create({ sessionId }));
  assert.equal(handle.agent.status, 'idle');
  assert.equal(f.sessions.get(sessionId), handle.agent.session);
  assert.equal(f.agents.get(sessionId), handle.agent);
  assert.deepEqual(f.trace, ['sessions.prepare', 'persistence.permit:create', 'persistence.create', 'sessions.enter', 'sessions.announce', 'agents.enter', 'agents.announce:startup']);
  await handle.dispose();
  assert.equal(memory.closes, 1);
  assert.deepEqual(f.events, [`session/created:${sessionId}`, `agent/created:${sessionId}`, `agent/disposed:${sessionId}`, `session/disposed:${sessionId}`]);
  await loop.dispose();
  await assert.rejects(f.agents.create({ sessionId: id() }), /no agent factory registered/);
});

test('real restore reaches persistence open/read/repair before SessionStore permission rejects', async t => {
  const f = await fixture(t);
  const memory = memoryPersistence(f);
  const sessionId = id();
  memory.seed(sessionId, [{ seq: 0, time: 1, type: 'turn/start', data: { turn: 1 } }]);
  await mountLoop(f);
  f.trace.length = 0;
  await assert.rejects(f.agents.resume({ resumeSessionId: sessionId }), /PHASE_A_PERMIT_REQUIRED/);
  assert.deepEqual(f.trace, ['agents.resume', 'persistence.open:write', 'persistence.read', 'persistence.append', 'sessions.prepare', 'persistence.close']);
  assert.equal(memory.records.get(sessionId).events.at(-1).type, 'turn/end');
  assert.equal(memory.opens, 1);
  assert.equal(memory.closes, 1);
  assert.deepEqual(f.events, [], 'durable-like memory writes can happen without publication');
});

test('an early public persistence facade denies restore before open/read/repair', async t => {
  const f = await fixture(t);
  const memory = memoryPersistence(f, { guarded: true });
  const sessionId = id();
  memory.seed(sessionId, [{ seq: 0, time: 1, type: 'turn/start', data: { turn: 1 } }]);
  await mountLoop(f);
  f.trace.length = 0;
  await assert.rejects(f.agents.resume({ resumeSessionId: sessionId }), /PHASE_A_PERMIT_REQUIRED/);
  assert.deepEqual(f.trace, ['agents.resume', 'persistence.permit:open']);
  assert.equal(memory.opens, 0);
  assert.equal(memory.records.get(sessionId).events.length, 1);
  assert.deepEqual(f.events, []);
});

test('permitted real resume uses public prepare/enter and announces resume source', async t => {
  const f = await fixture(t);
  const memory = memoryPersistence(f, { guarded: true });
  const sessionId = id();
  memory.seed(sessionId);
  await mountLoop(f);
  f.trace.length = 0;
  const handle = await f.gate.run(sessionId, () => f.agents.resume({ resumeSessionId: sessionId }));
  assert.equal(handle.agent.status, 'idle');
  assert.deepEqual(f.trace, ['agents.resume', 'persistence.permit:open', 'persistence.open:write', 'persistence.read', 'sessions.prepare', 'persistence.append', 'sessions.enter', 'sessions.announce', 'agents.enter', 'agents.announce:resume']);
  assert.equal(memory.records.get(sessionId).events.at(-1).type, 'session/end-seed');
  await handle.dispose();
  assert.equal(memory.closes, 1);
});

test('config startup bypasses public agents.resume but is stopped by the early facade', { timeout: 5000 }, async t => {
  for (const route of ['resumeSessionId', 'sessionId']) {
    const f = await fixture(t);
    const memory = memoryPersistence(f, { guarded: true });
    const sessionId = id();
    memory.seed(sessionId);
    const failure = deferred();
    const dispose = f.context.on('agent-loop/config-start-failed', payload => failure.resolve(payload));
    t.after(dispose);
    await mountLoop(f, { agents: [{ id: `config-${route}`, [route]: sessionId }] });
    const payload = await failure.promise;
    assert.equal(payload.sessionId, sessionId);
    assert.match(String(payload.error), /PHASE_A_PERMIT_REQUIRED/);
    assert.ok(f.trace.includes('persistence.permit:open'));
    assert.equal(f.trace.includes('agents.resume'), false, 'config restore uses its internal route, not public registry resume');
    assert.equal(f.trace.includes('sessions.prepare'), false);
    assert.equal(memory.opens, 0);
    assert.deepEqual(f.events, []);
  }
});

test('config without persistence reaches public SessionStore prepare before any creation event', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const failure = deferred();
  const dispose = f.context.on('agent-loop/config-start-failed', payload => failure.resolve(payload));
  t.after(dispose);
  await mountLoop(f, { agents: [{ id: 'config-fresh' }] });
  const payload = await failure.promise;
  assert.match(String(payload.error), /PHASE_A_PERMIT_REQUIRED/);
  assert.ok(f.trace.includes('sessions.prepare'));
  assert.deepEqual(f.events, []);
});

// The real configured AgentLoop is isolated in a supervised process: a broken
// startup/disposal cannot hang the whole suite. Yield past Cordis initialization
// before awaiting publication-dependent teardown, then verify actual remount.
const configuredProbeName = 'configured exact identity creates, unloads, and restores on real AgentLoop remount';
test(configuredProbeName, { timeout: 10000 }, async t => {
  if (!configChild) {
    const childEnv = { ...process.env, DSH_PHASE_A_RUNTIME_ROOT: root, DSH_PHASE_A_CONFIG_UNLOAD_CHILD: '1' };
    // This is our supervised standalone probe, not a node:test worker.
    delete childEnv.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let stdout = '';
    let stderr = '';
    let observed;
    const hard = setTimeout(() => child.kill(), 7000);
    t.after(() => { clearTimeout(hard); if (child.exitCode === null && child.signalCode === null) child.kill(); });
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('message', message => {
      if (message.type === 'observed') { observed = message.observed; child.kill(); }
    });
    await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    clearTimeout(hard);
    assert.ok(observed, `child must deliver bounded startup observation; stdout=${stdout}; stderr=${stderr}`);
    assert.equal(observed.closes, 2);
    assert.deepEqual(observed.sources, ['startup', 'resume']);
    assert.equal(observed.replaced, true);
    assert.deepEqual(observed.agents, [], JSON.stringify(observed));
    assert.deepEqual(observed.sessions, []);
    assert.deepEqual(observed.warnings, []);
    assert.equal(observed.trace.includes('agents.resume'), false);
    assert.equal(observed.trace.filter(item => item === 'persistence.create').length, 1);
    assert.equal(observed.trace.includes('persistence.open:write'), true);
    assert.deepEqual(observed.events.map(item => item.split(':')[0]), [
      'session/created', 'agent/created', 'agent/disposed', 'session/disposed',
      'session/created', 'agent/created', 'agent/disposed', 'session/disposed',
    ]);
    assert.deepEqual(observed.failures, []);
    return;
  }
  const f = await fixture(t);
  const memory = memoryPersistence(f, { guarded: true });
  const sessionId = id();
  const failures = [];
  const disposeFailure = f.context.on('agent-loop/config-start-failed', payload => failures.push(String(payload.error)));
  t.after(disposeFailure);
  const config = { agents: [{ id: 'stable-config', sessionId }] };
  async function configuredMount() {
    const provider = await f.gate.run(sessionId, () => mountLoop(f, config));
    // Yield out of Cordis init; readiness is the public exact live Agent, not
    // a fixed machine-speed delay or a publication callback waiting on teardown.
    const deadline = performance.now() + 2000;
    let agent;
    do {
      await new Promise(resolve => setTimeout(resolve, 5));
      agent = f.agents.get(sessionId);
    } while (agent?.status !== 'idle' && performance.now() < deadline);
    assert.ok(agent, 'configured Agent must become live within 2000ms');
    assert.equal(agent.status, 'idle');
    await agent.whenIdle();
    return { provider, agent };
  }
  const first = await configuredMount();
  await first.provider.dispose();
  assert.deepEqual(f.agents.list(), []);
  assert.deepEqual(f.sessions.list(), []);
  const second = await configuredMount();
  await second.provider.dispose();
  process.send({ type: 'observed', observed: {
    trace: f.trace, warnings: f.warnings, events: f.events, failures, closes: memory.closes,
    agents: f.agents.list().map(agent => agent.id), sessions: f.sessions.list().map(session => session.id),
    sources: f.trace.filter(item => item.startsWith('agents.announce:')).map(item => item.slice('agents.announce:'.length)),
    replaced: first.agent !== second.agent,
  } });
  // Supervision terminates this process; do not let t.after silently trigger
  // lifecycle teardown and mistake its later events for startup completion.
  await new Promise(() => {});
});

test('provider generation unload rejects retained access, then remounts in the same Cordis Context', async t => {
  const first = await fixture(t);
  const sessionId = id();
  let staleRegistration;
  await first.gate.run(sessionId, async () => {
    const session = first.sessions.create(sessionId);
    staleRegistration = first.agents.register(fakeAgent(first.ctx, session));
    await staleRegistration;
  });
  await first.scope.dispose();
  assert.deepEqual(first.sessions.list(), []);
  assert.deepEqual(first.agents.list(), []);
  assert.throws(() => first.gate.run(sessionId, () => first.sessions.prepare(sessionId)), /PHASE_A_PROVIDER_UNLOADED/);
  const second = await fixture(t, first.context);
  assert.throws(() => first.gate.run(sessionId, () => second.sessions.prepare(sessionId)), /PHASE_A_PERMIT_REQUIRED/);
  await second.gate.run(sessionId, async () => {
    const session = second.sessions.create(sessionId);
    const agent = fakeAgent(second.ctx, session);
    const registration = second.agents.register(agent);
    await registration;
    await staleRegistration();
    assert.equal(second.agents.get(sessionId), agent);
    assert.equal(second.sessions.get(sessionId), session);
    await registration();
  });
});
