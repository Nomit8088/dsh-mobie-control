import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bootHost } from './host.mjs';
import { controlledModel, guardTcp } from './model.mjs';

const [, , phase, scenario] = process.argv;
const cwd = realpathSync.native(process.cwd());
const root = dirname(cwd);
const home = join(root, '.dsh');
assert.match(basename(root), /^cetus-rc1-[\w-]{6}$/);
assert.ok(cwd === join(root, 'workspace') && realpathSync.native(home) === home);
assert.ok(process.env.DSH_HOME === home && process.env.HOME === root && process.env.USERPROFILE === root);
assert.ok(process.env.DSH_PROFILE === 'personal-rc1' && ['exercise', 'recover'].includes(phase));
const first = phase === 'exercise';
const stateFile = join(root, 'state.json');
const report = join(root, `${phase}.json`);
const state = first ? {} : JSON.parse(readFileSync(stateFile, 'utf8'));
let lan;
const interfaces = os.networkInterfaces;
if (process.env.CETUS_TEST_LAN_INTERFACE !== undefined) {
  assert.equal(process.env.CETUS_TEST_LAN_INTERFACE, '0');
  assert.equal(pathToFileURL(scenario).href, new URL('../personal-lan/roundtrip.mjs', import.meta.url).href);
  const { personalInterfaces } = await import('../../../packages/mobile-protocol/lib/personal-network.js');
  const rows = personalInterfaces();
  assert.ok(rows.length && rows.filter(row => row.host === rows[0].host).length === 1);
  const port = first ? 0 : state.scenario.port;
  if (!first) assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
  lan = { host: rows[0].host, port };
}
const tcp = guardTcp(lan);
// No Tailnet. Only the opt-in WSS scenario sees the single selected real address.
os.networkInterfaces = () => lan ? Object.fromEntries(Object.entries(interfaces())
  .map(([name, entries]) => [name, entries.filter(row => row.address === lan.host)]).filter(([, rows]) => rows.length)) : {};
syncBuiltinESMExports();
const signal = AbortSignal.timeout(30_000);
let stage = 'boot';
const evidence = {};

async function exerciseHost() {
  if (first) assert.deepEqual(readdirSync(home), []);
  const host = await bootHost({ home, cwd, first });
  const { ctx, controller } = host;
  let model;
  try {
    stage = 'model';
    model = await controlledModel(host);
    const events = async sessionId => {
      const page = await controller.events({ address: { kind: 'session', sessionId }, maxMessages: 100 }, signal);
      assert.equal(page.hasMore, false);
      return page.records.map(row => row.event);
    };
    const settle = async sessionId => {
      const result = await controller.wait({ sessionId, timeoutMs: 8000 }, signal);
      assert.equal(result.reason, 'idle');
      assert.equal(await ctx.sessions.flush(ctx.sessions.get(sessionId)), true);
      const ended = (await events(sessionId)).findLast(event => event.type === 'turn/end');
      assert.equal(ended?.data.reason.kind, 'completed');
    };
    stage = 'inventory';
    const inventory = () => ctx.sessionPersistence.list();
    const before = await inventory();
    const rawController = ctx.sessionController[Symbol.for('cordis.original')];
    assert.equal(rawController, ctx.reflect._getImpl('sessionController', true).value);
    assert.equal(rawController, controller[Symbol.for('cordis.original')]);
    if (first) {
      evidence.initialSessions = before.length;
      assert.equal(before.length, 0);
      assert.equal((await controller.list({}, signal)).items.length, 0);
      evidence.materializedAtCreate = 0;
      const location = lan ? { workspaceId: (await ctx.workspaceRegistry.create(cwd)).id } : { cwd };
      for (const key of ['allowedId', 'otherId']) {
        stage = 'create';
        const { sessionId } = await controller.create(location);
        if (lan) assert.equal(ctx.workspaceRegistry.resolveBySession(sessionId)?.id, location.workspaceId);
        if ((await ctx.sessionPersistence.stat(sessionId))?.location?.path) evidence.materializedAtCreate++;
        state[key] = sessionId;
        stage = 'seed';
        const ack = await controller.prompt({ sessionId, requestId: randomUUID(), mode: 'queue',
          content: [{ type: 'text', text: `synthetic ${key}` }] }, signal);
        assert.equal(ack.accepted, true);
        await settle(sessionId);
      }
      assert.equal(model.calls, 2);
      evidence.seedCalls = model.calls;
    }
    stage = 'verify';
    const { allowedId, otherId } = state;
    assert.notEqual(allowedId, otherId);
    const originals = [allowedId, otherId].sort();
    const created = state.scenario?.createdSessionId;
    const expected = created === undefined ? originals : [...originals, created].sort();
    const persisted = await inventory();
    assert.deepEqual(persisted.map(row => row.header.id).sort(), expected);
    assert.deepEqual((await controller.list({}, signal)).items.map(row => row.sessionId).sort(), expected);
    evidence.materialized = 0;
    for (const id of expected) {
      const stat = await ctx.sessionPersistence.stat(id);
      assert.equal(stat.header.cwd, cwd);
      assert.equal(stat.location.kind, 'jsonl');
      assert.ok(stat.location.path && stat.location.path === persisted.find(row => row.header.id === id).location.path);
      if (first) {
        const session = ctx.sessions.get(id);
        const policy = ctx.sandboxPolicy.resolve({ session });
        assert.equal(policy.sessionId, id);
        assert.equal(policy.mode, 'read-only');
        assert.equal(policy.workspaceRoot, cwd);
        assert.deepEqual(policy.additionalWritableRoots ?? [], []);
        assert.equal(ctx.approval.overrideOf(session), undefined);
        assert.equal(ctx.approval.config.policy, 'ask');
      }
      evidence.materialized++;
    }
    evidence.dsh = ctx.get('profileContext').runtimeVersion;
    evidence.backend = ctx.reflect._getImpl('sessionPersistence', true).ctx.fiber.parent.fiber.runtime.name;
    evidence.cordis = host.cordis;
    evidence.sessions = persisted.length;
    const callbacks = await import(pathToFileURL(scenario).href);
    const api = { ...host, allowedId, otherId, signal, model, events, settle, lan };
    const { withBridge } = await import('./bridge.mjs');
    api.withBridge = run => withBridge(api, tcp, evidence, run);
    stage = 'domain';
    const { bindPersonalDomain } = await import('../../../packages/dsh-mobile-bridge/src/personal-domain.ts');
    const domain = await bindPersonalDomain({ reader: ctx, config: {}, dataDir: host.dataDir });
    const ids = await Promise.all(originals.map(id => domain.checkSession(id)));
    for (const [i, id] of originals.entries()) {
      assert.match(ids[i], /^[a-f0-9]{64}$/);
      domain.recheckSession(id, ids[i]);
      assert.throws(() => domain.recheckSession(id, ids[1 - i]), { code: 'permission/denied' });
    }
    await assert.rejects(domain.checkSession('absent'), { code: 'permission/denied' });
    if (first) state.domain = [domain.digest, ...ids];
    else {
      assert.deepEqual([domain.digest, ...ids], state.domain);
      evidence.stableSessionIdentities = ids.length;
      if (created !== undefined) {
        assert.equal(await domain.checkSession(created), state.createdIdentity);
        domain.recheckSession(created, state.createdIdentity);
        evidence.stableSessionIdentities++;
      }
    }
    evidence[first ? 'liveDomain' : 'coldDomain'] = true;
    stage = 'environment';
    const { captureSessionEnvironment, environmentCurrent } = await import('../../../packages/dsh-mobile-bridge/src/workspace-environment.ts');
    const environment = await captureSessionEnvironment(ctx.workspaceRegistry, allowedId, ctx);
    assert.equal(environment.path, cwd);
    assert.equal(environment.hostId, 'local');
    assert.equal(environmentCurrent(ctx.workspaceRegistry, allowedId, environment, ctx), true);
    if (first) state.environment = environment.identity;
    else assert.equal(environment.identity, state.environment);
    evidence[first ? 'liveEnvironment' : 'coldEnvironment'] = true;
    const initialCalls = model.calls;
    stage = phase;
    if (first) {
      state.scenario = await callbacks.exercise(api);
      const added = state.scenario?.createdSessionId;
      if (added !== undefined) {
        assert.ok(typeof added === 'string' && added.length > 0 && !originals.includes(added));
        state.createdIdentity = await domain.checkSession(added);
        assert.match(state.createdIdentity, /^[a-f0-9]{64}$/);
      }
      writeFileSync(stateFile, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      evidence.targetCalls = model.calls - initialCalls;
    } else {
      await callbacks.recover(api, state.scenario);
      evidence.recoveryCalls = model.calls;
    }
    for (const [key, value] of Object.entries(callbacks.evidence ?? {})) {
      assert.ok(/^[a-z][a-zA-Z0-9]{0,48}$/.test(key) && !Object.hasOwn(evidence, key));
      assert.ok(typeof value === 'boolean' || Number.isSafeInteger(value));
      evidence[key] = value;
    }
    stage = 'dispose';
  } finally {
    await model?.close();
    await ctx.fiber.dispose();
  }
}

try {
  await exerciseHost();
  evidence.externalConnections = tcp.refused;
  evidence.remainingListeners = tcp.listeners;
  assert.equal(evidence.externalConnections, 0);
  assert.equal(evidence.remainingListeners, 0);
} catch (error) {
  // Do not record paths, raw errors, user inputs or generated credentials.
  const code = /^[A-Za-z0-9_/-]{1,50}$/.test(error?.code ?? '') ? error.code : 'error';
    const at = error?.stack?.match(/(?:child|model|host|turn|bridge|roundtrip|files|qr|wss|personal-[a-z-]+)\.(?:mjs|ts|js):\d+:\d+/)?.[0];
  const inactive = error?.entries?.map(({ id, outcome }) => [id, outcome.missing ?? outcome.error?.code]);
  const disabled = error?.composition?.plugins.filter(p => p.state === 'disabled').map(p => p.id);
  evidence.failure = { stage, code, at, inactive, disabled, ...evidence };
  process.exitCode = 1;
}
writeFileSync(report, JSON.stringify(evidence), { flag: 'wx', mode: 0o600 });
