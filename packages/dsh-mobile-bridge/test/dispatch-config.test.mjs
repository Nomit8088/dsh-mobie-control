import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  BOT_DSH_CONFIG,
  BOT_DSH_KNOWLEDGE,
  BOT_DSH_CONFIG_ORDINARY_METHODS,
  BOT_DSH_CONFIG_PERSONAL_METHODS,
  botDshConfigScopeDigest,
  botDshProofSigningBytes,
  platformCanonicalJson,
  platformSigningBytes,
} from '@dsh-mobile/protocol';
import { BotDshHandshake } from '../src/bot-dsh-transport.ts';
import { DispatchConfigService, collectActualCallsEvidence, configOwnerKey, configRpcId } from '../src/dispatch-config.ts';
import { PlatformAdmissionGate } from '../src/platform-admission.ts';
import { sha256Hex } from '../src/platform-http.ts';

const rawPub = k => k.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url');
const makeSigner = pair => ({ sign: bytes => sign(null, bytes, pair.privateKey) });

function makeLeasePair({ hostKey, nodeKey, authKey, hostId, nodeId, accountId, botId, route = 'ordinary', mandatory = false, now = 1_000_000 }) {
  const epoch = { account: 1, host: 1, membership: 1, node: 1 };
  const nodeFp = sha256Hex(Buffer.from(rawPub(nodeKey.publicKey), 'base64url'));
  const hostPub = rawPub(hostKey.publicKey);
  const authKid = sha256Hex(Buffer.from(rawPub(authKey.publicKey), 'base64url'));
  const ordUnsigned = {
    schemaVersion: 1, purpose: 'bot-dsh-lease', issuer: 'plat', audience: { kind: 'host', hostId }, kid: authKid,
    payload: {
      schemaVersion: 1, leaseId: `lease_${'A'.repeat(22)}`, accountId, nodeId, nodeKeyFingerprint: nodeFp,
      hostId, hostPublicKey: hostPub, authEpoch: epoch, botHostGrantEpoch: 1, policyRevision: 5,
      issuedAt: now, expiresAt: now + 20_000,
    },
  };
  const ord = { ...ordUnsigned, signature: sign(null, platformSigningBytes(ordUnsigned), authKey.privateKey).toString('base64url') };
  const ordDigest = sha256Hex(platformCanonicalJson(ord));
  const methods = route === 'personal' ? [...BOT_DSH_CONFIG_PERSONAL_METHODS] : [...BOT_DSH_CONFIG_ORDINARY_METHODS];
  const cfgUnsigned = {
    schemaVersion: 1, purpose: 'bot-dsh-config-lease', issuer: 'plat', audience: { kind: 'host', hostId }, kid: authKid,
    payload: {
      schemaVersion: 1, leaseId: `lease_${'Q'.repeat(22)}`, pairedLeaseId: ord.payload.leaseId, pairedLeaseDigest: ordDigest,
      accountId, nodeId, nodeKeyFingerprint: nodeFp, botId, hostId, hostPublicKey: hostPub, route,
      authEpoch: epoch, botHostGrantEpoch: 1, policyRevision: 5, allowedMethods: methods,
      enforcementMode: mandatory ? 'mandatory' : 'optional', issuedAt: now, expiresAt: now + 18_000,
    },
  };
  const cfg = { ...cfgUnsigned, signature: sign(null, platformSigningBytes(cfgUnsigned), authKey.privateKey).toString('base64url') };
  const scopeDigest = botDshConfigScopeDigest({
    leaseId: cfg.payload.leaseId, pairedLeaseDigest: ordDigest, accountId, nodeId, botId, hostId, route,
    grantEpoch: 1, policyRevision: 5, authEpoch: epoch, allowedMethods: methods, enforcementMode: cfg.payload.enforcementMode,
  }, sha256Hex);
  return { ord, cfg, ordDigest, scopeDigest, epoch, nodeFp, hostPub, methods };
}

test('C04: BotDshHandshake verifies full paired offer, rejects bare lease under mandatory, separates routes', () => {
  const hostKey = generateKeyPairSync('ed25519');
  const nodeKey = generateKeyPairSync('ed25519');
  const authKey = generateKeyPairSync('ed25519');
  const hostId = `h_${'1'.repeat(32)}`;
  const nodeId = `bn_${'2'.repeat(32)}`;
  const accountId = `acc_${'A'.repeat(22)}`;
  const now = 1_000_000;
  let mandatory = true;

  const pair = makeLeasePair({ hostKey, nodeKey, authKey, hostId, nodeId, accountId, botId: 'bot_1', route: 'ordinary', mandatory, now });
  const admission = new PlatformAdmissionGate({
    hostId,
    authority: {
      effectivePolicy: () => ({
        schemaVersion: 1, hostId, policyRevision: 5, mode: 'exclusive', hostEpoch: 1,
        hostStatus: 'enabled', hostApproval: 'approved', exclusiveOwnerAccountId: accountId,
        issuedAt: now - 1000, expiresAt: now + 60_000,
        members: [{ accountId, status: 'enabled', membershipEpoch: 1 }],
        phoneGrants: [], subjectEpochs: [], revokedLoginSessions: [],
        botHostGrants: [{
          accountId, nodeId, nodePublicKey: rawPub(nodeKey.publicKey), nodeKeyFingerprint: pair.nodeFp,
          grantEpoch: 1, authEpoch: pair.epoch, configPolicy: { mandatory, revision: 1 },
        }],
      }),
    },
    time: () => ({ now, lastTrustedNow: now, trusted: true }),
    verified: () => true,
    botDsh: {
      hostPublicKey: pair.hostPub,
      configMandatory: false,
      leaseError: () => undefined,
      configLeaseError: () => undefined,
    },
  });

  // Bare lease rejected under mandatory policy
  const hsBare = new BotDshHandshake(admission, makeSigner(hostKey), false, false, false, 'ordinary');
  const bareOffer = { t: 'platform/bot-offer', schemaVersion: 1, lease: pair.ord, connectionNonce: 'A'.repeat(43) };
  assert.deepEqual(hsBare.offer(bareOffer, false, true), { t: 'platform/bot-rejected', schemaVersion: 1, code: 'permission/denied' });

  // Wrong route rejected
  const hsPersonal = new BotDshHandshake(admission, makeSigner(hostKey), false, false, false, 'personal');
  const offer = {
    t: 'platform/bot-offer', schemaVersion: 1, lease: pair.ord, connectionNonce: 'A'.repeat(43),
    config: { capability: BOT_DSH_CONFIG, configLease: pair.cfg, scopeDigest: pair.scopeDigest },
  };
  assert.deepEqual(hsPersonal.offer(offer, false, true), { t: 'platform/bot-rejected', schemaVersion: 1, code: 'permission/denied' });

  // Tampered scopeDigest rejected
  const hsTamper = new BotDshHandshake(admission, makeSigner(hostKey), false, false, false, 'ordinary');
  assert.deepEqual(hsTamper.offer({ ...offer, config: { ...offer.config, scopeDigest: 'f'.repeat(64) } }, false, true),
    { t: 'platform/bot-rejected', schemaVersion: 1, code: 'permission/denied' });

  // Valid paired offer succeeds & proof covers entire offer including config
  const hsOk = new BotDshHandshake(admission, makeSigner(hostKey), false, false, false, 'ordinary');
  const ch = hsOk.offer(offer, false, true);
  assert.equal(ch.t, 'platform/bot-challenge');
  const offerDigest = sha256Hex(platformCanonicalJson(offer));
  const nodeProof = sign(null, botDshProofSigningBytes('bot-node-proof', offerDigest, ch.nonce), nodeKey.privateKey).toString('base64url');
  const hello = hsOk.hello({ t: 'platform/bot-hello', schemaVersion: 1, botNodeProof: nodeProof });
  assert.ok('configLease' in hello && hello.configLease);
  assert.ok(hsOk.configScope);

  // A paired capability alone cannot opt this host into a knowledge RPC, or vice versa.
  const knowledge = { capability: BOT_DSH_KNOWLEDGE, scopeDigest: 'd'.repeat(64) };
  const handshake = () => new BotDshHandshake(admission, makeSigner(hostKey), false, false, false, 'ordinary');
  assert.equal(handshake().offer({ ...offer, knowledge }, false, true, false).code, 'protocol/bad-frame');
  assert.equal(handshake().offer({ ...bareOffer, knowledge }, false, true, true).code, 'protocol/bad-frame');
  assert.equal(handshake().offer({ ...offer, knowledge: { ...knowledge, path: '/tmp' } }, false, true, true).code, 'protocol/bad-frame');
  const hsScoped = handshake();
  const scoped = hsScoped.offer({ ...offer, knowledge }, false, true, true);
  assert.equal(scoped.t, 'platform/bot-challenge');
  const unbound = sign(null, botDshProofSigningBytes('bot-node-proof', offerDigest, scoped.nonce), nodeKey.privateKey);
  assert.equal(hsScoped.hello({ t: 'platform/bot-hello', schemaVersion: 1, botNodeProof: unbound.toString('base64url') }).code, 'auth/invalid');
  assert.equal(hsScoped.knowledgeScope, undefined);

  // Proof computed only over bare offer fails verification!
  const hsBadProof = new BotDshHandshake(admission, makeSigner(hostKey), false, false, false, 'ordinary');
  const ch2 = hsBadProof.offer(offer, false, true);
  const bareDigest = sha256Hex(platformCanonicalJson(bareOffer));
  const wrongProof = sign(null, botDshProofSigningBytes('bot-node-proof', bareDigest, ch2.nonce), nodeKey.privateKey).toString('base64url');
  assert.deepEqual(hsBadProof.hello({ t: 'platform/bot-hello', schemaVersion: 1, botNodeProof: wrongProof }), { code: 'auth/invalid' });
  void mandatory;
});

function createBridgeHarness(dir, { route = 'ordinary', failPrompt = false, interleaveOnSelect = false, defaultDrifted = false, now = 1_000_000 } = {}) {
  const hostKey = generateKeyPairSync('ed25519');
  const nodeKey = generateKeyPairSync('ed25519');
  const authKey = generateKeyPairSync('ed25519');
  const hostId = `h_${'1'.repeat(32)}`;
  const nodeId = `bn_${'2'.repeat(32)}`;
  const accountId = `acc_${'A'.repeat(22)}`;
  const pair = makeLeasePair({ hostKey, nodeKey, authKey, hostId, nodeId, accountId, botId: 'bot_1', route, mandatory: true, now });

  const scope = {
    connectionId: 'conn_1', accountId, nodeId, hostId, grantEpoch: 1,
    configScope: sha256Hex('cfg-scope'), configLease: pair.cfg, configMandatory: true,
    taskWrites: false, authorize: () => {}, trustedNow: () => now, leaseRemainingMs: () => 15_000,
  };

  let createdCounter = 0;
  const globalDefault = { provider: 'prov_a', model: 'm_default', reasoningEffort: 'medium' };
  const globalDefaultBefore = structuredClone(globalDefault);
  const resolveAgentCalls = [];
  const selectModelCalls = [];
  const promptCalls = [];
  const sessionsMap = new Map();

  function addSession(id, wsId, sel, { cold = false, migration = false } = {}) {
    const events = [];
    if (sel) events.push({ seq: 0, type: 'model/selection', data: structuredClone(sel) });
    const proj = { lastUsed: null, pending: sel ? structuredClone(sel) : null };
    const agent = {
      id, status: 'idle', inbox: { nextStep: [], nextTurn: [] }, cold, migration,
      session: {
        id, inheritedEventCount: 0,
        get seq() { return events.length; },
        snapshotEvents: (start = 0) => structuredClone(events.slice(start)),
        append(type, data) {
          const ev = { seq: events.length, type, time: now + events.length, data: structuredClone(data) };
          events.push(ev);
          if (type === 'model/selection') proj.pending = structuredClone(data);
          return ev;
        },
      },
      model: {
        current: () => {
          const r = proj.pending ?? proj.lastUsed;
          return r ? structuredClone(r) : undefined;
        },
        select(next) {
          const cur = proj.pending ?? proj.lastUsed;
          if (cur && cur.provider === next.provider && cur.model === next.model && cur.reasoningEffort === next.reasoningEffort) return;
          agent.session.append('model/selection', next);
          if (interleaveOnSelect) {
            agent.session.append('user/message', { role: 'user', content: [{ type: 'text', text: 'foreign' }], source: { kind: 'user', rpcId: 'desktop_1' } });
          }
        },
      },
    };
    sessionsMap.set(id, { agent, events, proj, wsId, blank: true });
    return sessionsMap.get(id);
  }

  addSession('sess_a', 'ws_1', { provider: 'prov_a', model: 'm_default', reasoningEffort: 'medium' });
  addSession('sess_b', 'ws_1', { provider: 'prov_a', model: 'm_default', reasoningEffort: 'medium' });
  addSession('sess_cold', 'ws_1', { provider: 'prov_b', model: 'm_b', reasoningEffort: 'low' }, { cold: true });
  addSession('sess_migr', 'ws_1', { provider: 'prov_a', model: 'm_default', reasoningEffort: 'medium' }, { cold: true, migration: true });

  const catalogObj = {
    default: globalDefault,
    groups: [
      {
        id: 'prov_a', name: 'Same Name',
        models: [
          { id: 'm_default', name: 'Model A', reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'medium' } },
          { id: 'm_no_effort', name: 'No Effort' },
          { id: 'm_bad_effort', name: 'Bad Effort', reasoning: { efforts: [] } },
        ],
      },
      {
        id: 'prov_b', name: 'Same Name',
        models: [
          { id: 'm_b', name: 'Model B', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' } },
        ],
      },
    ],
    failures: [{ id: 'prov_fail', name: 'Broken', message: 'SECRET_TOKEN_XYZ' }],
  };

  let cursorSeq = 1;
  const environment = { workspaceId: 'ws_1', hostId: 'local', path: dir, environmentId: 'env_1', identity: 'environment-1' };
  const catalog = { catalog: async () => structuredClone(catalogObj) };
  const observations = [];
  const deps = {
    ctx: {
      get: name => name === 'modelController' ? catalog : name === 'llm' ? {
        isModelInCatalog: (p, m) => catalogObj.groups.some(g => g.id === p && g.models.some(x => x.id === m)),
        resolveCallConfig: async cfg => {
          const g = catalogObj.groups.find(x => x.id === cfg.provider);
          const m = g?.models.find(x => x.id === cfg.model);
          if (!m) throw new Error('missing');
          if (!m.reasoning) {
            if (cfg.reasoningEffort !== undefined) throw new Error('unsupported effort');
            return { provider: cfg.provider, model: cfg.model };
          }
          const ef = cfg.reasoningEffort ?? m.reasoning.defaultEffort;
          if (!m.reasoning.efforts.some(e => e.id === ef)) throw new Error('bad effort');
          return { provider: cfg.provider, model: cfg.model, reasoningEffort: ef };
        },
      } : name === 'agentDefaultModel' ? { currentSelection: () => ({ ...globalDefault }) } : undefined,
    },
    sessions: {
      create: async ({ workspaceId }) => {
        const id = `sess_new_${++createdCounter}`;
        addSession(id, workspaceId, defaultDrifted ? { provider: 'prov_b', model: 'm_b', reasoningEffort: 'high' } : globalDefault);
        return { sessionId: id };
      },
      resolveAgent: async id => {
        resolveAgentCalls.push(id);
        const s = sessionsMap.get(id);
        if (!s) throw new Error('missing');
        s.agent.cold = false;
        return s.agent;
      },
      prompt: async req => {
        promptCalls.push(req);
        if (failPrompt) throw new Error('network drop');
        const s = sessionsMap.get(req.sessionId);
        const msg = { id: `m_${s.events.length}`, role: 'user', source: { kind: 'user', rpcId: req.requestId }, content: req.content };
        s.agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [msg] });
        s.agent.inbox.nextTurn.push(msg);
        return { accepted: true };
      },
    },
    controller: {
      projections: async ({ sessionId }) => {
        const s = sessionsMap.get(sessionId);
        if (!s) return null;
        if (s.agent.migration) return { kind: 'migration-required', values: { modelSelection: { next: s.proj.pending } } };
        return { kind: 'sequenced', asOfSeq: s.events.length - 1, values: { modelSelection: { next: s.proj.pending ?? s.proj.lastUsed, lastUsed: s.proj.lastUsed }, sessionListMetadata: { blank: s.blank } } };
      },
      selectModel: () => { selectModelCalls.push(true); throw new Error('MUST NOT CALL controller.selectModel'); },
    },
    workspaces: {
      pathFor: id => id === 'ws_1' ? dir : undefined,
      localWorkspaceEnvironment: id => id === 'ws_1' ? { ...environment } : undefined,
      localSessionEnvironment: (id, source) => {
        const row = sessionsMap.get(id);
        if (!row || row.unsafe || source !== row.agent.session) return undefined;
        return { ...environment, workspaceId: row.wsId };
      },
      async captureSessionEnvironment(id) {
        observations.push(id);
        if (sessionsMap.get(id)?.unsafe) throw Error('unsafe environment');
        return { ...environment };
      },
      environmentCurrent: (id, captured) => captured.identity === environment.identity && !sessionsMap.get(id)?.unsafe,
      workspaceIdFor: id => sessionsMap.get(id)?.wsId,
      archivedSessionIds: () => [],
    },
    agent: id => {
      const s = sessionsMap.get(id);
      return s && !s.agent.cold ? s.agent : undefined;
    },
    pending: () => false,
    flush: async () => true,
    approval: () => true,
    readPersonalCursor: async () => `cur_${cursorSeq}`,
    authorize: () => {},
    now: () => now,
  };

  return {
    service: new DispatchConfigService(dir, () => now),
    scope, deps, sessionsMap, globalDefault, globalDefaultBefore, environment, catalog, catalogObj, observations,
    resolveAgentCalls, selectModelCalls, promptCalls, hostId, pair, now,
    getCursor: () => `cur_${cursorSeq}`,
  };
}

function dispatchFixture(t, route = 'ordinary') {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-bcfg-rc1-'));
  const h = createBridgeHarness(dir, { route });
  t.after(() => { h.service.close(); rmSync(dir, { recursive: true, force: true }); });
  const sessionId = 'sess_a';
  const target = { hostId: h.hostId, workspaceId: 'ws_1', route, mode: 'continue', sessionId };
  const text = 'Check deployment';
  const preview = async (where = target) => h.service.catalog(h.scope, { schemaVersion: 1, target: where }, h.deps);
  const prepare = async (where = target) => {
    const { configRevision, catalogRevision } = await preview(where);
    const bound = { target: where, configRevision, catalogRevision,
      dispatchId: 'dp_rc1', attemptId: 'att_rc1', sendRequestId: `bot_${'a'.repeat(32)}`,
      choice: { provider: 'prov_b', model: 'm_b', effortMode: 'explicit', reasoningEffort: 'high' },
      instructionDigest: sha256Hex(text), bindingDigest: 'a'.repeat(64), executeBy: h.now + 10_000,
      originRevision: 1, sourceRevision: 1 };
    return { schemaVersion: 1, bound, sessionId: where.sessionId, text, ...(route === 'personal' ? { cursor: h.getCursor() } : {}) };
  };
  const restart = () => { h.service.close(); h.service = new DispatchConfigService(dir, () => h.now); };
  return { h, dir, prepare, preview, target, restart, row: h.sessionsMap.get(sessionId),
    send: args => h.service.send(h.scope, args, h.deps),
    inspect: ({ bound: { dispatchId, attemptId, sendRequestId } }, id = sessionId) => h.service.inspect(h.scope,
      { schemaVersion: 1, dispatchId, attemptId, sendRequestId, sessionId: id }, h.deps) };
}

test('RC1 model catalog uses the independent service only, including absence and failure', async t => {
  const { h, preview } = dispatchFixture(t);
  let obsoleteCalls = 0;
  h.deps.controller.modelCatalog = () => { obsoleteCalls++; return h.catalogObj; };
  const available = await preview();
  assert.equal(available.models.length, 4);
  assert.equal(available.selected.model, 'm_default');
  for (const method of [undefined, async () => { throw Error('private provider message'); }]) {
    h.catalog.catalog = method;
    const result = await preview();
    assert.deepEqual(result.models, []);
    assert.equal(result.partial, true);
    assert.equal(result.selected, undefined);
    assert.ok(!JSON.stringify(result).includes('private provider message'));
  }
  assert.equal(obsoleteCalls, 0);
});

test('RC1 installed modelController and synthetic catalog give the same dispatch choices',
  { skip: !process.env.DSH_PHASE_A_RUNTIME_ROOT }, async t => {
    const require = createRequire(join(process.env.DSH_PHASE_A_RUNTIME_ROOT, 'package.json'));
    assert.equal(require('./package.json').version, '0.4.0-rc.1');
    const load = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href);
    const { ModelController } = await load('dsh-api-settings-controller');
    const { SessionController } = await load('dsh-api-session-controller');
    assert.equal(SessionController.prototype.modelCatalog, undefined);
    const { h, preview } = dispatchFixture(t);
    const expected = await preview();
    const ctx = {
      get: () => undefined,
      agentDefaultModel: h.deps.ctx.get('agentDefaultModel'),
      llm: {
        listProviders: () => [...h.catalogObj.groups, ...h.catalogObj.failures],
        listModels(id) {
          const group = h.catalogObj.groups.find(group => group.id === id);
          if (!group) throw Error('private failure');
          return group.models;
        },
        resolveModelInfo(id, model) { return this.listModels(id).find(m => m.id === model); },
      },
    };
    h.catalog.catalog = () => ModelController.prototype.catalog.call({ ctx });
    assert.deepEqual(await preview(), expected);
    assert.deepEqual(h.resolveAgentCalls, []);
  });

test('RC1 changed environment invalidates confirmed model choice before activation or selection', async t => {
  const { h, prepare, send, row } = dispatchFixture(t);
  const args = await prepare();
  h.environment.identity = 'another environment at the same path';
  await assert.rejects(send(args), { code: 'dsh/target-changed' });
  assert.deepEqual(h.resolveAgentCalls, []);
  assert.equal(row.agent.model.current().model, 'm_default');
  assert.deepEqual(h.promptCalls, []);
});

test('RC1 cold target uses passive evidence before reads or agent activation', async t => {
  const { h, preview, target } = dispatchFixture(t);
  h.sessionsMap.get('sess_cold').unsafe = true;
  await assert.rejects(preview({ ...target, sessionId: 'sess_cold' }), { code: 'dsh/target-changed' });
  assert.deepEqual(h.observations, ['sess_cold']);
  assert.deepEqual(h.resolveAgentCalls, []);
});

test('RC1 cold selection remains usable only at its exact cut after activation', async t => {
  const { h, prepare, target, send } = dispatchFixture(t);
  const args = await prepare({ ...target, sessionId: 'sess_cold' });
  assert.deepEqual(h.resolveAgentCalls, []);
  assert.equal((await send(args)).accepted, true);
  assert.deepEqual(h.resolveAgentCalls, ['sess_cold']);
  assert.equal(h.promptCalls.length, 1);
});

test('RC1 expired execution permit during model validation grants no model write or prompt', async t => {
  const { h, prepare, row, send } = dispatchFixture(t);
  const args = await prepare();
  const get = h.deps.ctx.get;
  h.deps.ctx.get = name => {
    const service = get(name);
    if (name === 'llm') {
      const resolve = service.resolveCallConfig;
      service.resolveCallConfig = async cfg => { h.deps.now = () => args.bound.executeBy; return resolve(cfg); };
    }
    return service;
  };
  await assert.rejects(send(args), { code: 'permission/denied' });
  assert.equal(row.agent.model.current().model, 'm_default');
  assert.equal(h.promptCalls.length, 0);
});

test('RC1 dispatch rechecks enrollment and permission after personal cursor verification', async t => {
  const { h, prepare, send, row } = dispatchFixture(t, 'personal');
  const args = await prepare();
  h.deps.readPersonalCursor = async () => { row.unsafe = true; return args.cursor; };
  await assert.rejects(send(args), { code: 'dsh/target-changed' });
  assert.equal(row.agent.model.current().model, 'm_default');
  assert.deepEqual(h.promptCalls, []);
});

test('RC1 late native pending state never changes the selected model', async t => {
  const { h, prepare, send, row } = dispatchFixture(t, 'personal');
  const args = await prepare();
  h.deps.readPersonalCursor = async () => { h.deps.pending = () => true; return args.cursor; };
  await assert.rejects(send(args), { code: 'session/agent-busy' });
  assert.equal(row.agent.model.current().model, 'm_default');
  assert.deepEqual(h.promptCalls, []);
});

test('RC1 dispatch revocation during personal authorization prevents selection and prompt', async t => {
  const { h, prepare, send, row } = dispatchFixture(t, 'personal');
  const args = await prepare();
  h.deps.readPersonalCursor = async () => { h.deps.authorize = () => { throw Error('revoked'); }; return args.cursor; };
  await assert.rejects(send(args), /revoked/);
  assert.equal(row.agent.model.current().model, 'm_default');
  assert.deepEqual(h.promptCalls, []);
});

test('RC1 change during prompt admission leaves an unknown receipt and blocks retry', async t => {
  const { h, prepare, send, row } = dispatchFixture(t);
  const args = await prepare();
  const prompt = h.deps.sessions.prompt;
  h.deps.sessions.prompt = async request => { await prompt(request); row.unsafe = true; };
  await assert.rejects(send(args), { code: 'operation/unknown' });
  row.unsafe = false;
  await assert.rejects(send(args), { code: 'operation/unknown' });
  assert.equal(h.promptCalls.length, 1);
});

test('RC1 stale receipt, cross-session read and recovery never rebind or replay an accepted prompt', async t => {
  const { h, prepare, send, inspect, restart } = dispatchFixture(t);
  const args = await prepare();
  await send(args);
  await assert.rejects(inspect(args, 'sess_b'), { code: 'dsh/target-changed' });
  restart();
  h.environment.identity = 'replaced';
  await assert.rejects(send(args), { code: 'dsh/target-changed' });
  await assert.rejects(inspect(args), { code: 'dsh/target-changed' });
  assert.equal(h.promptCalls.length, 1);
});

test('RC1 upgrade keeps pre-environment intent rows fenced without inventing their original roots', async t => {
  const { h, dir, prepare, send, inspect } = dispatchFixture(t, 'personal');
  const args = await prepare();
  await send(args);
  const owner = configOwnerKey(h.scope, h.scope.configLease);
  const { sessionId, bound: { dispatchId, attemptId, sendRequestId } } = args;
  const lookup = () => h.service.lookupPersonalIntent(owner, sessionId, sendRequestId, h.environment.identity);
  const watch = () => h.service.verifyWatchTarget(owner, dispatchId, attemptId, sendRequestId, sessionId, h.deps);
  assert.ok(lookup());
  assert.equal(watch(), true);
  h.service.close();
  const db = new DatabaseSync(join(dir, 'dispatch-config.sqlite'));
  try { db.exec('ALTER TABLE dispatch_config_intents DROP COLUMN environment_identity'); } finally { db.close(); }
  h.service = new DispatchConfigService(dir, () => h.now);
  assert.equal(lookup(), undefined);
  assert.equal(watch(), false);
  await assert.rejects(send(args), { code: 'dsh/target-changed' });
  await assert.rejects(inspect(args), { code: 'dsh/target-changed' });
  assert.equal(h.promptCalls.length, 1);
});

test('RC1 terminal evidence must be durable and remain in the same environment across flush', async t => {
  const { h, prepare, send, inspect, row } = dispatchFixture(t);
  const args = await prepare();
  await send(args);
  const message = row.agent.inbox.nextTurn.shift();
  row.agent.session.append('turn/start', { turn: 1 });
  row.agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
  row.agent.session.append('user/message', message);
  row.agent.session.append('step/start', { turn: 1, step: 1 });
  row.agent.session.append('request/header', { header: { config: row.agent.model.current() } });
  row.agent.session.append('assistant/message', { turn: 1, step: 1 });
  row.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  assert.equal((await inspect(args)).verification, 'matched');
  h.deps.flush = async () => false;
  const uncertain = await inspect(args);
  assert.equal(uncertain.verification, 'unknown');
  assert.equal(uncertain.executionEnded, undefined);
  h.deps.flush = async () => { row.unsafe = true; return true; };
  await assert.rejects(inspect(args), { code: 'dsh/target-changed' });
  assert.equal(h.promptCalls.length, 1);
});

test('RC1 creation binds the approved workspace environment and replay checks the created session', async t => {
  const { h, prepare, target, restart } = dispatchFixture(t);
  const { bound } = await prepare({ hostId: target.hostId, workspaceId: target.workspaceId, route: target.route, mode: 'create' });
  const open = () => h.service.open(h.scope, { schemaVersion: 1, bound }, h.deps);
  h.environment.identity = 'replaced';
  await assert.rejects(open(), { code: 'dsh/target-changed' });
  h.environment.identity = 'environment-1';
  const opened = await open();
  assert.equal(opened.sessionId, 'sess_new_1');
  restart();
  h.sessionsMap.get(opened.sessionId).unsafe = true;
  await assert.rejects(open(), { code: 'dsh/target-changed' });
  assert.equal(h.sessionsMap.size, 5);
});

test('C05: read-only catalog isolates cold sessions, partial failures, duplicate provider names, effort modes, and A-B-A drift', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-bcfg-c05-'));
  const h = createBridgeHarness(dir);
  t.after(() => { h.service.close(); rmSync(dir, { recursive: true, force: true }); });

  // Cold session does not wake resolveAgent
  const cold = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'continue', sessionId: 'sess_cold' },
  }, h.deps);
  assert.deepEqual(h.resolveAgentCalls, []);
  assert.equal(cold.partial, true);
  assert.ok(!JSON.stringify(cold).includes('SECRET_TOKEN_XYZ'));
  assert.equal(cold.selected?.provider, 'prov_b');
  assert.equal(cold.models.find(m => m.model === 'm_no_effort')?.effortSupport, 'unsupported');
  assert.equal(cold.models.find(m => m.model === 'm_bad_effort')?.effortSupport, 'unknown');

  // Pagination keeps catalogRevision identical
  const page1 = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'create' }, limit: 2,
  }, h.deps);
  const page2 = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'create' }, limit: 2, cursor: page1.nextCursor,
  }, h.deps);
  assert.equal(page1.catalogRevision, page2.catalogRevision);
  assert.equal(page1.models.length, 2);
  assert.equal(page2.models.length, 2);

  // migration-required cold session returns undefined selected (cannot verify!)
  const migr = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'continue', sessionId: 'sess_migr' },
  }, h.deps);
  assert.equal(migr.selected, undefined);

  // A -> B -> A drift changes configRevision!
  const before = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'continue', sessionId: 'sess_a' },
  }, h.deps);
  const a = h.sessionsMap.get('sess_a').agent;
  a.model.select({ provider: 'prov_b', model: 'm_b', reasoningEffort: 'high' });
  a.model.select({ provider: 'prov_a', model: 'm_default', reasoningEffort: 'medium' });
  const after = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'continue', sessionId: 'sess_a' },
  }, h.deps);
  assert.notEqual(before.configRevision, after.configRevision);
});

test('C06/C08: open + send isolate session A, skip same-value select, block foreign personal event, and verify request/header evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-bcfg-c06-'));
  const h = createBridgeHarness(dir);
  t.after(() => { h.service.close(); rmSync(dir, { recursive: true, force: true }); });

  const cat = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'continue', sessionId: 'sess_a' },
  }, h.deps);
  const text = 'Build report';
  const choice = { provider: 'prov_b', model: 'm_b', effortMode: 'explicit', reasoningEffort: 'high' };
  const bound = {
    dispatchId: 'dp_1', attemptId: 'att_1', sendRequestId: `bot_${'1'.repeat(32)}`,
    target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'continue', sessionId: 'sess_a' },
    choice, catalogRevision: cat.catalogRevision, configRevision: cat.configRevision,
    instructionDigest: sha256Hex(text), bindingDigest: '0'.repeat(64), executeBy: h.now + 10_000,
    originRevision: 1, sourceRevision: 1,
  };
  const bBefore = h.sessionsMap.get('sess_b').agent.model.current();
  const sent = await h.service.send(h.scope, { schemaVersion: 1, bound, sessionId: 'sess_a', text }, h.deps);
  assert.equal(sent.accepted, true);
  assert.deepEqual(h.selectModelCalls, []);
  assert.deepEqual(h.globalDefault, h.globalDefaultBefore);
  assert.deepEqual(h.sessionsMap.get('sess_b').agent.model.current(), bBefore);
  assert.deepEqual(h.sessionsMap.get('sess_a').agent.model.current(), { provider: 'prov_b', model: 'm_b', reasoningEffort: 'high' });

  // Replay returns cached accepted without calling prompt again
  const sent2 = await h.service.send(h.scope, { schemaVersion: 1, bound, sessionId: 'sess_a', text }, h.deps);
  assert.equal(sent2.accepted, true);
  assert.equal(h.promptCalls.length, 1);

  // Same-value select writes zero new model/selection events
  const catSame = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'continue', sessionId: 'sess_a' },
  }, h.deps);
  const seqBefore = h.sessionsMap.get('sess_a').events.length;
  h.sessionsMap.get('sess_a').agent.inbox.nextTurn.length = 0; // simulate idle
  const text2 = 'Second task';
  const boundSame = {
    ...bound, dispatchId: 'dp_2', attemptId: 'att_2', sendRequestId: `bot_${'2'.repeat(32)}`,
    configRevision: catSame.configRevision, instructionDigest: sha256Hex(text2),
  };
  await h.service.send(h.scope, { schemaVersion: 1, bound: boundSame, sessionId: 'sess_a', text: text2 }, h.deps);
  assert.equal(h.sessionsMap.get('sess_a').events.slice(seqBefore).some(e => e.type === 'model/selection'), false);

  // Evidence check: lone header without assistant/attempt is NOT matched!
  const owner = configOwnerKey(h.scope, h.pair.cfg);
  const rpcId = configRpcId(owner, 'ordinary', bound.sendRequestId);
  const ev = h.sessionsMap.get('sess_a').events;
  const msgId = ev.find(e => e.type === 'agent/inbox/spliced' && e.data.inserted[0]?.source?.rpcId === rpcId).data.inserted[0].id;
  const eventsForProof = [
    ...ev.slice(0, 3),
    { seq: 3, type: 'turn/start', time: h.now + 10, data: { turn: 1 } },
    { seq: 4, type: 'agent/inbox/spliced', time: h.now + 11, data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { seq: 5, type: 'user/message', time: h.now + 12, data: { id: msgId, role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] } },
    { seq: 6, type: 'step/start', time: h.now + 13, data: { turn: 1, step: 1 } },
    { seq: 7, type: 'request/header', time: h.now + 14, data: { header: { config: { provider: 'prov_b', model: 'm_b', reasoningEffort: 'high' } } } },
  ];
  const lone = collectActualCallsEvidence(eventsForProof, rpcId, sha256Hex(text), 0, 2, choice, 'ordinary');
  assert.equal(lone.verification, 'unknown');
  assert.equal(lone.reasonCode, 'header_without_attempt');

  const withMsg = [
    ...eventsForProof,
    { seq: 8, type: 'assistant/message', time: h.now + 15, data: { turn: 1, step: 1 } },
    { seq: 9, type: 'deliverables/presented', time: h.now + 16, data: { turn: 1, callId: 'c1', files: [{ path: '/secret/dir/out.md' }] } },
    { seq: 10, type: 'turn/end', time: h.now + 17, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const matched = collectActualCallsEvidence(withMsg, rpcId, sha256Hex(text), 0, 2, choice, 'ordinary');
  assert.equal(matched.verification, 'matched');
  assert.equal(matched.actual.length, 1);
  assert.deepEqual(matched.files, [{ seq: 9, index: 0, name: 'out.md' }]);

  // Mismatched actual header reported as mismatch
  const mismatched = collectActualCallsEvidence(
    withMsg.map(e => e.seq === 7 ? { ...e, data: { header: { config: { provider: 'prov_b', model: 'm_b', reasoningEffort: 'low' } } } } : e),
    rpcId, sha256Hex(text), 0, 2, choice, 'ordinary',
  );
  assert.equal(mismatched.verification, 'mismatch');

  // Personal route with interleaved foreign event stops as configured/not_sent without rollback!
  const dir2 = mkdtempSync(join(tmpdir(), 'cetus-bcfg-pers-'));
  const hp = createBridgeHarness(dir2, { route: 'personal', interleaveOnSelect: true });
  t.after(() => { hp.service.close(); rmSync(dir2, { recursive: true, force: true }); });
  const pcat = await hp.service.catalog(hp.scope, {
    schemaVersion: 1, target: { hostId: hp.hostId, workspaceId: 'ws_1', route: 'personal', mode: 'continue', sessionId: 'sess_a' },
  }, hp.deps);
  const pbound = {
    ...bound, dispatchId: 'dp_p1', attemptId: 'att_p1', sendRequestId: `bot_${'3'.repeat(32)}`,
    target: { hostId: hp.hostId, workspaceId: 'ws_1', route: 'personal', mode: 'continue', sessionId: 'sess_a' },
    catalogRevision: pcat.catalogRevision, configRevision: pcat.configRevision,
  };
  await assert.rejects(
    () => hp.service.send(hp.scope, { schemaVersion: 1, bound: pbound, sessionId: 'sess_a', text, cursor: hp.getCursor() }, hp.deps),
    e => e.code === 'dsh/target-changed',
  );
  assert.equal(hp.promptCalls.length, 0);
  const inspected = await hp.service.inspect(hp.scope, {
    schemaVersion: 1, dispatchId: pbound.dispatchId, attemptId: pbound.attemptId, sendRequestId: pbound.sendRequestId, sessionId: 'sess_a',
  }, hp.deps);
  assert.equal(inspected.delivery, 'configured');
  assert.equal(inspected.reasonCode, 'configured_not_sent');
});

test('C06/C07: open dedups create and lost prompt reply never resends across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-bcfg-crash-'));
  const h = createBridgeHarness(dir, { failPrompt: true, defaultDrifted: true });
  let active = h.service;
  t.after(() => { active.close(); rmSync(dir, { recursive: true, force: true }); });
  const cat = await h.service.catalog(h.scope, {
    schemaVersion: 1, target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'create' },
  }, h.deps);
  const text = 'New session task';
  const bound = {
    dispatchId: 'dp_o1', attemptId: 'att_o1', sendRequestId: `bot_${'4'.repeat(32)}`,
    target: { hostId: h.hostId, workspaceId: 'ws_1', route: 'ordinary', mode: 'create' },
    choice: { provider: 'prov_a', model: 'm_default', effortMode: 'default', effectiveDefault: 'medium' },
    catalogRevision: cat.catalogRevision, configRevision: cat.configRevision,
    instructionDigest: sha256Hex(text), bindingDigest: '1'.repeat(64), executeBy: h.now + 10_000,
    originRevision: 1, sourceRevision: 1,
  };
  const opened = await h.service.open(h.scope, { schemaVersion: 1, bound }, h.deps);
  assert.equal(opened.defaultDrifted, true);
  // Replay open returns same session without second create
  const opened2 = await h.service.open(h.scope, { schemaVersion: 1, bound }, h.deps);
  assert.equal(opened2.sessionId, opened.sessionId);

  // Send fails during prompt -> unknown, restart keeps unknown and refuses resend!
  await assert.rejects(
    () => h.service.send(h.scope, { schemaVersion: 1, bound, sessionId: opened.sessionId, text, boundConfigRevision: opened.boundConfigRevision }, h.deps),
    e => e.code === 'operation/unknown',
  );
  h.service.close();
  const restarted = new DispatchConfigService(dir, () => h.now);
  active = restarted;
  await assert.rejects(
    () => restarted.send(h.scope, { schemaVersion: 1, bound, sessionId: opened.sessionId, text, boundConfigRevision: opened.boundConfigRevision }, h.deps),
    e => e.code === 'operation/unknown',
  );
  assert.equal(h.promptCalls.length, 1);
  // Avoid unused import warning
  assert.equal(typeof createHash, 'function');
});

test('slash-delimited custom provider/model IDs (e.g. magpie-responses + codex/gpt-6.3-astra) verify as matched', () => {
  const rpcId = 'bot_dsh_' + 'a'.repeat(64);
  const text = '盘点项目待开发需求';
  const choice = {
    provider: 'magpie-responses',
    model: 'codex/gpt-6.3-astra',
    effortMode: 'explicit',
    reasoningEffort: 'medium',
  };
  const events = [
    { seq: 0, type: 'session/init', time: 1, data: {} },
    { seq: 1, type: 'model/selection', time: 2, data: { provider: 'magpie-responses', model: 'codex/gpt-6.3-astra', reasoningEffort: 'medium' } },
    { seq: 2, type: 'agent/inbox/spliced', time: 3, data: { target: 'next-turn', start: 0, inserted: [{ id: 'm1', role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] }] } },
    { seq: 3, type: 'turn/start', time: 4, data: { turn: 1 } },
    { seq: 4, type: 'agent/inbox/spliced', time: 5, data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { seq: 5, type: 'user/message', time: 6, data: { id: 'm1', role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] } },
    { seq: 6, type: 'step/start', time: 7, data: { turn: 1, step: 1 } },
    { seq: 7, type: 'request/header', time: 8, data: { header: { config: { provider: 'magpie-responses', model: 'codex/gpt-6.3-astra', reasoningEffort: 'medium', maxTokens: 128000 }, adapterDefaults: { maxTokens: true } } } },
    { seq: 8, type: 'assistant/message', time: 9, data: { turn: 1, step: 1 } },
    { seq: 9, type: 'turn/end', time: 10, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const proof = collectActualCallsEvidence(events, rpcId, sha256Hex(text), 0, 2, choice, 'ordinary');
  assert.equal(proof.verification, 'matched');
  assert.equal(proof.executionEnded, true);
  assert.equal(proof.turnOutcome, 'completed');
  assert.equal(proof.actual.length, 1);
  assert.deepEqual(proof.actual[0].choice, choice);
});
