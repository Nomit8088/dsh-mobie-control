import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setImmediate as immediate } from 'node:timers/promises';
import test from 'node:test';
import { createBundleFixture, loadBundleRuntime } from './phase-a-bundle-fixture.mjs';
import { runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';

const runtimeRoot = runtimeRootArgument();
let runtime;
async function fixture(t, options = {}) {
  runtime ??= await loadBundleRuntime(runtimeRoot);
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-bundle-'));
  let result;
  t.after(async () => {
    await immediate();
    await result?.dispose();
    assert.ok(path.basename(root).startsWith('dsh-phase-a-bundle-'));
    await rm(root, { recursive: true, force: true });
  });
  result = await createBundleFixture({ runtime, dataRoot: root, ...options });
  return result;
}
function header(id) { return { version: 4, id, createdAt: 1, isSeeded: false }; }
async function until(predicate, message) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, message);
    await immediate();
  }
}
function assertNoAgentWork(f) { assert.deepEqual(f.state.forbidden, []); }

// No installed package, profile, service, model, tools, or actual sessions are
// mutated. The fixture writes only its mkdtemp root and unloads the real Loader.
test('installed profile bundles and real Loader replace providers before an early consumer activates', async t => {
  const f = await fixture(t);
  assert.equal(f.coverage.safe, true);
  assert.equal(f.coverage.fullHost, false);
  assert.equal(f.coverage.inventoryComplete, false);
  assert.equal(f.rows[0].id, 'phase-a-consumer');
  assert.deepEqual(f.profile.layers.map(layer => layer.packageName), ['@deepseek-ai/dsh-base', f.bundleName]);
  assert.equal(f.profile.skippedBundles.length, 0);
  for (const id of ['session', 'agent', 'session-persistence-jsonl']) assert.equal(f.rows.find(row => row.id === id).disabled, true);
  // Cordis injects context-bound service proxies, so reference equality across
  // consumer/plugin Contexts is not an identity test. Exercise the guards.
  assert.throws(() => f.state.consumer.sessions.prepare('consumer-session'), /PHASE_A_BUNDLE_PERMIT_REQUIRED:sessions.prepare/);
  assert.throws(() => f.state.consumer.agents.create({ sessionId: 'consumer-agent' }), /PHASE_A_BUNDLE_PERMIT_REQUIRED:agents.create/);
  assert.throws(() => f.state.consumer.persistence.create(header('consumer-write')), /PHASE_A_BUNDLE_PERMIT_REQUIRED:persistence.create/);
  assert.notEqual(f.backend, f.rawBackend);
  assert.ok(f.query);
  assert.equal(f.state.trace.filter(item => item === 'consumer.start').length, 1);
  const rootText = JSON.parse(await readFile(f.configPath, 'utf8'));
  assert.equal(rootText[0].id, 'phase-a-consumer', 'consumer really precedes all provider inserts in the loaded root');
  assertNoAgentWork(f);
  t.diagnostic(JSON.stringify({ runtime: runtime.version, artifacts: runtime.artifacts, basePatchSha256: runtime.basePatchSha256, coverage: f.coverage }));
});

test('the real loaded consumer/query use the wrapper and explicit permit gates real create/open(write)', async t => {
  const f = await fixture(t);
  assert.throws(() => f.backend.create(header('roundtrip')), /PHASE_A_BUNDLE_PERMIT_REQUIRED:persistence.create/);
  assert.deepEqual(await f.ctx.get('phaseAConsumer').list(), []);
  f.state.allowed = true;
  const writer = await f.backend.create(header('roundtrip'));
  await writer.flush();
  await writer.close();
  f.state.allowed = false;
  assert.throws(() => f.backend.open('roundtrip', 'write'), /PHASE_A_BUNDLE_PERMIT_REQUIRED:persistence.open:write/);
  assert.deepEqual((await f.query.listSessions()).map(row => row.header.id), ['roundtrip']);
  assert.equal((await f.query.readSession('roundtrip')).session.id, 'roundtrip');
  f.state.allowed = true;
  const reopened = await f.backend.open('roundtrip', 'write');
  await reopened.flush();
  await reopened.close();
  assert.ok(f.state.trace.includes('persistence.list'));
  assertNoAgentWork(f);
});

test('official patch name is an identity guard and cannot rename a base provider', async t => {
  const f = await fixture(t, { replacement: 'rename', strict: false });
  assert.equal(f.coverage.safe, false);
  assert.equal(f.sessions, undefined);
  assert.equal(f.agents, undefined);
  assert.equal(f.backend, undefined);
  assert.equal(f.state.trace.includes('consumer.start'), false);
  assert.equal(f.coverage.diagnostics.filter(row => row.code === 'PATCH_WARNING' && /name mismatch/.test(row.message)).length, 3);
  assert.throws(f.assertReady, /PHASE_A_BUNDLE_UNSAFE/);
});

test('missing required provider cannot turn into an empty successful inventory', async t => {
  const f = await fixture(t, { omitProviders: ['session'], strict: false });
  assert.equal(f.coverage.safe, false);
  assert.ok(f.coverage.diagnostics.some(row => row.code === 'PROVIDER_COUNT' && row.id === 'session' && row.count === 0));
  assert.ok(f.coverage.diagnostics.some(row => row.code === 'CONSUMER_NOT_ACTIVE'));
  assert.equal(f.state.trace.includes('consumer.start'), false);
  assert.throws(f.assertReady, /PHASE_A_BUNDLE_UNSAFE/);
});

test('duplicate provider declarations are rejected even if the Loader merely logs service conflicts', async t => {
  await assert.rejects(fixture(t, { duplicateProvider: true }), error => {
    assert.match(String(error), /PHASE_A_BUNDLE_UNSAFE|duplicate|already|conflict/i);
    if (error.diagnostics) assert.ok(error.diagnostics.some(row => row.code === 'PROVIDER_COUNT' && row.id === 'session' && row.count === 2));
    return true;
  });
});

test('missing selected bundle and a later disabling profile patch are explicitly unsafe', async t => {
  const missing = await fixture(t, { missingBundle: true, strict: false });
  assert.ok(missing.coverage.diagnostics.some(row => row.code === 'SKIPPED_BUNDLE'));
  assert.throws(missing.assertReady, /PHASE_A_BUNDLE_UNSAFE/);
  // Unload the first runtime interceptor before mounting another fixture.
  await missing.dispose();
  const disabled = await fixture(t, { profilePatches: [{ id: 'phase-a-session-persistence-jsonl', disabled: true }], strict: false });
  assert.ok(disabled.coverage.diagnostics.some(row => row.code === 'MISSING_SERVICE' && row.service === 'sessionPersistence'));
  assert.equal(disabled.state.trace.includes('consumer.start'), false);
  assert.throws(disabled.assertReady, /PHASE_A_BUNDLE_UNSAFE/);
});

for (const route of ['resumeSessionId', 'sessionId']) {
  test(`real bundle AgentLoop config ${route} bypasses public resume but early persistence guard rejects before repair`, { timeout: 10000 }, async t => {
    const id = `restore-${route}`;
    const f = await fixture(t, {
      seeds: [{ header: header(id), events: [{ seq: 0, time: 1, type: 'turn/start', data: { turn: 1 } }] }],
      loop: true, configAgents: [{ id: `config-${route}`, [route]: id }],
    });
    await until(() => f.state.failures.length > 0, 'expected config-start-failed');
    assert.match(String(f.state.failures[0].error), /PHASE_A_BUNDLE_PERMIT_REQUIRED:persistence.open:write/);
    assert.ok(f.state.trace.includes('persistence.open:write'));
    assert.equal(f.state.trace.includes('agents.resume'), false);
    assert.equal(f.state.trace.includes('sessions.prepare'), false);
    assert.equal(f.agents.get(id), undefined);
    assert.equal(f.sessions.get(id), undefined);
    assert.deepEqual(f.state.events, []);
    const reader = await f.rawBackend.open(id, 'read');
    try { assert.deepEqual((await reader.read()).events.map(row => row.type), ['turn/start']); } finally { await reader.close(); }
    assertNoAgentWork(f);
  });
}

test('late SessionStore guard rejects configured restore only after real JSONL repair has appended', { timeout: 10000 }, async t => {
  const id = 'late-repair';
  const f = await fixture(t, {
    guards: { persistence: false, sessions: true, agents: 'all' },
    seeds: [{ header: header(id), events: [{ seq: 0, time: 1, type: 'turn/start', data: { turn: 1 } }] }],
    loop: true, configAgents: [{ id: 'late-config', resumeSessionId: id }],
  });
  await until(() => f.state.failures.length > 0, 'expected late rejection');
  assert.match(String(f.state.failures[0].error), /PHASE_A_BUNDLE_PERMIT_REQUIRED:sessions.prepare/);
  assert.equal(f.state.trace.includes('agents.resume'), false);
  assert.ok(f.state.trace.indexOf('persistence.open:write') < f.state.trace.indexOf('sessions.prepare'));
  assert.deepEqual(f.state.events, []);
  // The real provider appends repair in memory before late denial. Flush is
  // explicit here to inspect that accepted write; this is not crash durability.
  await f.rawBackend.flush();
  const reader = await f.rawBackend.open(id, 'read');
  try { assert.deepEqual((await reader.read()).events.map(row => row.type), ['turn/start', 'turn/end']); } finally { await reader.close(); }
  assertNoAgentWork(f);
});

test('fresh configured startup reaches the replaced SessionStore prepare before any publication', { timeout: 10000 }, async t => {
  const f = await fixture(t, { loop: true, configAgents: [{ id: 'fresh-config' }] });
  await until(() => f.state.failures.length > 0, 'expected fresh rejection');
  assert.match(String(f.state.failures[0].error), /PHASE_A_BUNDLE_PERMIT_REQUIRED:sessions.prepare/);
  assert.equal(f.state.trace.includes('agents.create'), false);
  assert.equal(f.state.trace.includes('persistence.create'), false);
  assert.deepEqual(f.state.events, []);
  assertNoAgentWork(f);
});

const childName = 'public registry guard alone is bypassed by real configured startup in the loaded bundle';
test(childName, { timeout: 12000 }, async t => {
  if (process.env.DSH_PHASE_A_BUNDLE_CHILD !== '1') {
    const env = { ...process.env, DSH_PHASE_A_BUNDLE_CHILD: '1' };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--test', '--test-name-pattern', childName, fileURLToPath(import.meta.url)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), 10000);
    t.after(() => { clearTimeout(timer); if (child.exitCode === null) child.kill(); });
    const result = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', (code, signal) => resolve({ code, signal })); });
    assert.equal(result.code, 0, `${JSON.stringify(result)}\n${stdout}\n${stderr}`);
    assert.match(stdout, /CONFIG_BYPASS_REAL_IDLE_AGENT/);
    return;
  }
  const id = 'public-only-bypass';
  const f = await fixture(t, { guards: { agents: 'public', persistence: false, sessions: false },
    seeds: [{ header: header(id), events: [] }], loop: true,
    configAgents: [{ id: 'bypass-config', resumeSessionId: id }] });
  await until(() => f.agents.get(id) !== undefined, 'expected real idle configured Agent');
  assert.equal(f.agents.get(id).status, 'idle');
  assert.equal(f.state.trace.includes('agents.resume'), false);
  assert.ok(f.state.trace.includes('agents.enter'));
  assert.ok(f.state.trace.includes('sessions.prepare'));
  assert.ok(f.state.events.some(event => event.name === 'agent/created'));
  assert.throws(() => f.agents.resume({ resumeSessionId: id }), /PHASE_A_BUNDLE_PERMIT_REQUIRED:agents.resume/);
  assertNoAgentWork(f);
  await immediate();
  t.diagnostic('CONFIG_BYPASS_REAL_IDLE_AGENT');
});
