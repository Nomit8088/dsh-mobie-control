import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createJsonlFixture, runtimeRootArgument, assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';
import { loadControllerRuntime, mountControllerRuntime } from './phase-a-controller-fixture.mjs';

const runtime = await loadControllerRuntime(runtimeRootArgument());
console.log(JSON.stringify({ runtime: runtime.version, node: process.version, artifacts: runtime.artifacts }));
const id = () => `phase-a-controller-${randomUUID()}`;
async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-controller-'));
  const base = await createJsonlFixture({ runtime, dataRoot: path.join(root, 'sessions') });
  const mounted = await mountControllerRuntime(base, { runtime, workspacePath: path.join(root, 'workspace'), ...options });
  t.after(async () => {
    await mounted.dispose();
    await base.dispose();
    await assertTemporaryDataRoot(root);
    await rm(root, { recursive: true, force: true });
  });
  return { ...mounted, base, root };
}
async function readStored(base, sessionId) {
  const handle = await base.backend.open(sessionId, 'read');
  try { return { header: handle.header, ...await handle.read() }; }
  finally { await handle.close(); }
}

// No prompt() is sent. Synthetic event rows are appended to the real Session
// only to exercise fork/reuse; they do not execute a turn or call a model.
test('formal controller creates final generated identities, runs actual setup and preserves the caller base on unload', async t => {
  const f = await fixture(t);
  const a = await f.controller.create({ cwd: f.workspace.path });
  const b = await f.controller.create({ cwd: f.workspace.path });
  assert.match(a.sessionId, /^session-/);
  assert.notEqual(a.sessionId, b.sessionId, 'omitting sessionId is not idempotent');
  const agent = f.agents.get(a.sessionId);
  assert.ok(agent);
  assert.equal(agent.status, 'idle');
  assert.equal(agent.session.header.cwd, f.workspace.path);
  assert.deepEqual(f.trace.filter(x => x.id === a.sessionId).map(x => x.kind), ['setup.start', 'setup.done', 'agents.enter', 'agents.announce']);
  assert.equal(agent.session.snapshotEvents().some(x => x.type === 'turn/start'), false);
  await f.base.sessions.flush(agent.session);
  await f.base.backend.flush();
  assert.equal((await readStored(f.base, a.sessionId)).header.id, a.sessionId);
  assert.deepEqual(f.forbiddenCalls, []);
  assert.ok(f.boundaries.independentFakes.includes('llm'));
  const persistence = f.base.ctx.get('sessionPersistence');
  const store = f.base.ctx.get('sessions');
  await f.dispose();
  assert.ok(f.base.ctx.get('sessionPersistence'));
  assert.ok(f.base.ctx.get('sessions'));
  assert.equal(f.base.ctx.get('sessions').name, store.name);
  assert.equal(typeof persistence.open, 'function');
  assert.equal((await readStored(f.base, a.sessionId)).header.id, a.sessionId);
});

test('explicit blank live reuse returns same real agent without repeating setup; started identity mints a different final id', async t => {
  const f = await fixture(t);
  const named = id();
  const first = await f.controller.create({ cwd: f.workspace.path, sessionId: named });
  const agent = f.agents.get(named);
  const reused = await f.controller.create({ cwd: f.workspace.path, sessionId: named });
  assert.equal(first.sessionId, named);
  assert.equal(reused.sessionId, named);
  assert.equal(f.agents.get(named), agent);
  assert.equal(f.trace.filter(x => x.kind === 'setup.done' && x.id === named).length, 1);
  agent.session.append('turn/start', { turn: 1 });
  agent.session.append('turn/end', { turn: 1 });
  const afterStarted = await f.controller.create({ cwd: f.workspace.path, sessionId: named });
  assert.notEqual(afterStarted.sessionId, named);
  assert.equal(f.agents.get(named), agent);
  assert.deepEqual(f.forbiddenCalls, []);
});

test('cold blank reuse observes actual JSONL/query and resumes the exact named identity through setup', async t => {
  const f = await fixture(t);
  const named = id();
  await f.controller.create({ cwd: f.workspace.path, sessionId: named });
  await f.base.sessions.flush(f.agents.get(named).session);
  await f.base.backend.flush();
  const old = f.agents.get(named);
  await old.whenIdle();
  await f.disposeAgent(named);
  assert.equal(f.agents.get(named), undefined);
  assert.equal(f.base.sessions.get(named), undefined);
  const observation = await f.query.observeSession(named);
  assert.equal(observation.header.id, named);
  assert.equal(observation.events.some(x => x.type === 'turn/start'), false);
  observation[Symbol.dispose]();
  const reused = await f.controller.create({ cwd: f.workspace.path, sessionId: named });
  assert.equal(reused.sessionId, named);
  assert.notEqual(f.agents.get(named), old);
  assert.equal(f.trace.filter(x => x.kind === 'setup.done' && x.id === named).length, 2);
  assert.equal(f.trace.filter(x => x.kind === 'agents.announce' && x.id === named).at(-1).source, 'resume');
  assert.deepEqual(f.forbiddenCalls, []);
});

test('fork uses real query and seeded AgentLoop, returning the actual new child id persisted in JSONL', async t => {
  const f = await fixture(t);
  const source = await f.controller.create({ cwd: f.workspace.path });
  const session = f.agents.get(source.sessionId).session;
  session.append('turn/start', { turn: 1 });
  session.append('turn/end', { turn: 1 });
  const result = await f.controller.fork({ sessionId: source.sessionId });
  assert.notEqual(result.sessionId, source.sessionId);
  const child = f.agents.get(result.sessionId);
  assert.ok(child);
  assert.equal(child.session.header.isSeeded, true);
  assert.equal(child.session.header.cwd, f.workspace.path);
  assert.deepEqual(child.session.snapshotEvents().slice(0, 2), session.snapshotEvents().slice(0, 2));
  await f.base.sessions.flush(child.session);
  assert.equal((await readStored(f.base, result.sessionId)).header.id, result.sessionId);
  assert.equal(f.trace.filter(x => x.kind === 'setup.done' && x.id === result.sessionId).length, 1);
  assert.deepEqual(f.forbiddenCalls, []);
});

test('workspace attach failure carries already-created actual final session id for create and fork', async t => {
  const f = await fixture(t);
  f.workspace.attachSession = async () => { throw new Error('PHASE_A_ATTACH_FAILED'); };
  let createFailure;
  try { await f.controller.create({ workspaceId: f.workspace.id }); } catch (error) { createFailure = error; }
  assert.equal(createFailure?.code, 'session/workspace-attach-failed');
  const createdId = createFailure.details.sessionId;
  assert.ok(f.agents.get(createdId));
  await f.base.sessions.flush(f.agents.get(createdId).session);
  assert.equal((await readStored(f.base, createdId)).header.id, createdId);
  f.workspace.sessionIds.push(createdId);
  f.agents.get(createdId).session.append('turn/start', { turn: 1 });
  f.agents.get(createdId).session.append('turn/end', { turn: 1 });
  let forkFailure;
  try { await f.controller.fork({ sessionId: createdId }); } catch (error) { forkFailure = error; }
  assert.equal(forkFailure?.code, 'session/workspace-attach-failed');
  assert.notEqual(forkFailure.details.sessionId, createdId);
  assert.ok(f.agents.get(forkFailure.details.sessionId));
  assert.deepEqual(f.forbiddenCalls, []);
});

test('delayed actual workspace attach returns late without rolling back the already published real agent', async t => {
  const f = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.workspace.attachSession = async sessionId => { entered.resolve(sessionId); await release.promise; };
  const request = f.controller.create({ workspaceId: f.workspace.id });
  const candidate = await entered.promise;
  assert.ok(f.agents.get(candidate));
  let settled = false;
  request.then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  release.resolve();
  assert.equal((await request).sessionId, candidate);
  assert.deepEqual(f.forbiddenCalls, []);
});

test('formal custom registry and synchronous admission callback guard actual enter and announce', async t => {
  const checked = [];
  class CustomRegistry extends runtime.AgentRegistry {
    enter(agent, owner) { checked.push(`custom:${agent.id}`); return super.enter(agent, owner); }
  }
  const f = await fixture(t, { agentRegistry: CustomRegistry, agentAdmission(agent, boundary) { checked.push(`${boundary}:${agent.id}`); } });
  const result = await f.controller.create({ cwd: f.workspace.path });
  assert.ok(f.agents instanceof CustomRegistry);
  assert.deepEqual(checked, [`enter:${result.sessionId}`, `custom:${result.sessionId}`, `announce:${result.sessionId}`]);
  assert.deepEqual(f.forbiddenCalls, []);
});
