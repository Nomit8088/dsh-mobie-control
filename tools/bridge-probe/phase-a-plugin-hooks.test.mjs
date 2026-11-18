#!/usr/bin/env node
// Isolated, in-memory SessionStore + Cordis only. No running Host, Agent,
// model, persistence backend, user session, network, tool or approval is opened.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const args = process.argv.slice(2);
const argument = args.indexOf('--runtime-root');
const runtimeRoot = argument < 0 ? process.env.DSH_PHASE_A_RUNTIME_ROOT : args[argument + 1];
if (!runtimeRoot) throw new Error('Required: --runtime-root <installed @deepseek-ai/dsh directory>');
const root = await realpath(runtimeRoot);
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@deepseek-ai/dsh');
const artifact = name => path.join(root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js');
const sessionPath = artifact('dsh-session');
const cordisPath = artifact('cordis');
const { SessionStore } = await import(pathToFileURL(sessionPath).href);
const { Context } = await import(pathToFileURL(cordisPath).href);
const scopePath = artifact('dsh-scope');
const { createScope } = await import(pathToFileURL(scopePath).href);
console.log(JSON.stringify({ runtime: pkg.version, node: process.version, artifacts: await Promise.all([sessionPath, cordisPath, scopePath].map(async file => ({ path: path.relative(root, file).replaceAll('\\', '/'), sha256: createHash('sha256').update(await readFile(file)).digest('hex') }))) }));

async function fixture(t, implementation = SessionStore) {
  const context = new Context();
  const scope = createScope(context, { id: `phase-a-scope-${randomUUID()}` });
  const warnings = [];
  // SessionStore's optional Typert dependency stays absent. Override only the
  // local context logger used for rejected async observer diagnostics.
  const ctx = scope.ctx.extend({ logger: { warn(message) { warnings.push(String(message)); } } });
  const provider = ctx.plugin(implementation);
  await provider.await();
  const sessions = ctx.get('sessions');
  assert.ok(sessions instanceof implementation);
  t.after(() => scope.dispose());
  return { ctx, sessions, warnings, id: () => `phase-a-plugin-${randomUUID()}` };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('real SessionStore dispatches creation observers synchronously', async t => {
  const { ctx, sessions, id } = await fixture(t);
  const observed = [];
  ctx.on('session/created', session => observed.push(session.id));
  const session = sessions.create(id());
  assert.deepEqual(observed, [session.id]);
  assert.equal(sessions.get(session.id), session);
});

test('async bridge admission listener does not hold creation or later publication observers', async t => {
  const { ctx, sessions, id } = await fixture(t);
  const admission = deferred();
  const order = [];
  ctx.on('session/created', async () => {
    order.push('admission-start');
    await admission.promise;
    order.push('admission-durable');
  });
  ctx.on('session/created', () => order.push('publication-observer'));
  const session = sessions.create(id());
  order.push('create-returned');
  assert.equal(sessions.get(session.id), session);
  assert.deepEqual(order, ['admission-start', 'publication-observer', 'create-returned']);
  admission.resolve();
  await admission.promise;
  await Promise.resolve();
  assert.deepEqual(order, ['admission-start', 'publication-observer', 'create-returned', 'admission-durable']);
});

test('async persistence rejection is diagnostic rather than a creation veto', async t => {
  const { ctx, sessions, warnings, id } = await fixture(t);
  ctx.on('session/created', async () => { throw new Error('PHASE_A_DURABILITY_FAILURE'); });
  const session = sessions.create(id());
  await Promise.resolve();
  assert.equal(sessions.get(session.id), session);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /PHASE_A_DURABILITY_FAILURE/);
});

test('synchronous veto cannot retract a previous observer notification', async t => {
  const { ctx, sessions, id } = await fixture(t);
  const observed = [];
  const sessionId = id();
  ctx.on('session/created', session => observed.push(session.id));
  ctx.on('session/created', () => { throw new Error('PHASE_A_SYNC_VETO'); });
  assert.throws(() => sessions.create(sessionId), /PHASE_A_SYNC_VETO/);
  assert.deepEqual(observed, [sessionId]);
  assert.equal(sessions.get(sessionId), undefined, 'real effect rolls back its store entry');
});

// Spike only: no durable watermark, operation ledger, active-create drain,
// storage/import fence or production provider replacement is implemented here.
class BridgeCoordinatedStoreSpike extends SessionStore {
  fenced = false;
  prepare(...args) {
    if (this.fenced) throw new Error('PHASE_A_STORE_FENCED');
    return super.prepare(...args);
  }
  enter(...args) {
    if (this.fenced) throw new Error('PHASE_A_STORE_FENCED');
    return super.enter(...args);
  }
}

test('a formally composed plugin provider can gate direct store and previously prepared entry', async t => {
  const { ctx, sessions, id } = await fixture(t, BridgeCoordinatedStoreSpike);
  const prepared = sessions.prepare(id());
  sessions.fenced = true;
  assert.throws(() => sessions.create(id()), /PHASE_A_STORE_FENCED/);
  assert.throws(() => sessions.prepare(id()), /PHASE_A_STORE_FENCED/);
  assert.throws(() => sessions.enter(prepared), /PHASE_A_STORE_FENCED/);
  assert.equal(sessions.list().length, 0);
  sessions.fenced = false;
  ctx.effect(function* () {
    yield sessions.enter(prepared);
    sessions.announce(prepared);
  });
  assert.equal(sessions.get(prepared.id), prepared);
  assert.ok(sessions.create(id()));
});

test('extra operation metadata is not retained by the current SessionStore header', async t => {
  const { sessions, id } = await fixture(t);
  const session = sessions.create(id(), { meta: { bridgeOperationId: 'phase-a-operation' } });
  assert.equal(Object.hasOwn(session.header, 'bridgeOperationId'), false);
});

test('a bridge-local create wrapper does not gate direct SessionStore creation', async t => {
  const { sessions, id } = await fixture(t);
  let fenced = true;
  const bridgeCreate = sessionId => {
    if (fenced) throw new Error('PHASE_A_BRIDGE_FENCED');
    return sessions.create(sessionId);
  };
  assert.throws(() => bridgeCreate(id()), /PHASE_A_BRIDGE_FENCED/);
  const independent = sessions.create(id());
  assert.equal(sessions.get(independent.id), independent);
  fenced = false;
  assert.ok(bridgeCreate(id()));
});
