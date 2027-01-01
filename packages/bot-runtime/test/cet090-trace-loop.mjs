import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as p from '@dsh-mobile/protocol';
import { BotAdmissionController, BotLedger, BotWssServer, MastraEngine, generateBotEd25519KeyPair,
  nodeSha256Hex, projectUserBotDescriptor, signBotEnvelope, validateBotRuntimeConfig } from '../lib/index.js';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';
import { removeEngineFixtureDir } from './engine-fixture-cleanup.mjs';
import { scriptedModel } from './p2-engine-fixture.mjs';
import { appClientFor, connectWs } from './p456-transport-fixture.mjs';
import { botKid, botTrustState } from './trust-helper.mjs';
import { hostId } from './cet090-fixture.mjs';

export const caps = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_TOOL_TRACE,
  p.BOT_CAP_TURN_STATUS, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_COORD_VIEW, p.BOT_CAP_COORD_TOPICS, p.BOT_CAP_WORK_LOOKUP];
const id = prefix => `${prefix}_${randomBytes(16).toString('base64url')}`;
const nodeId = `bn_${'1'.repeat(32)}`, platformId = 'plat_trace', platformOrigin = 'https://platform.example.org';
const authEpoch = { node: 1, account: 1, registration: 1, botGrant: 1 };
const modelId = 'mock/p7-engine';

// Separate signed registrations on the same temporary ledger. Reopening a peer retains its device identity.
export async function loop(t, { singleCall = false, settings } = {}) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const dataDir = mkdtempSync(join(tmpdir(), 'bot-trace-'));
  cleanup.defer(() => removeEngineFixtureDir(dataDir));
  const ledger = new BotLedger(join(dataDir, 'ledger.sqlite'));
  cleanup.defer(() => ledger.close());
  const now = Date.now(), expiresAt = now + 3_600_000;
  const clock = () => ({ now, lastTrustedNow: now, trusted: true });
  const gateway = generateBotEd25519KeyPair(), nodeKeyPair = generateBotEd25519KeyPair();
  const keyset = botTrustState(platformId, gateway.publicKeyB64Url, now).keyset;
  const sign = (purpose, payload) => signBotEnvelope({ schemaVersion: 1, purpose, issuer: platformId,
    audience: { kind: 'bot-node', nodeId }, kid: botKid(gateway.publicKeyB64Url),
    payload: { schemaVersion: 1, nodeId, issuedAt: now - 1000, expiresAt, ...payload } }, gateway.privateKey);
  const accountId = id('acc'), botId = 'bot_trace';
  const owners = [{ accountId, botId }, { accountId, botId: 'bot_neighbor' }, { accountId: id('acc'), botId: 'bot_elsewhere' }];
  const devices = [owners[0], ...owners].map(owner => {
    const deviceKey = generateBotEd25519KeyPair();
    return { deviceKey, identity: { ...owner, nodeId, deviceId: `d_${randomBytes(16).toString('hex')}`,
      registrationId: id('reg'), deviceKeyFingerprint: deviceKey.fingerprint } };
  });
  let revision = 0;
  const policy = (revoked = false) => sign('bot-policy', {
    policyRevision: ++revision, nodeEpoch: 1, nodeStatus: 'enabled', nodeApproval: 'approved', revokedLoginSessions: [],
    bots: owners.map(({ botId }) => ({ botId, status: 'enabled', definitionRevision: 1, allowedModels: [modelId], capabilityPacks: ['core'] })),
    accountPolicies: [accountId, owners[2].accountId].map(accountId => ({ accountId, policyRevision: revision, status: 'enabled',
      allowedModels: [modelId], defaultModel: modelId, quotas: p.DEFAULT_BOT_ACCOUNT_QUOTAS,
      permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
      dshHosts: [{ hostId, displayName: 'Demo', displayAlias: null, grantEpoch: 1,
        tailnetEndpoint: 'wss://demo.ts.net:3780/mobile/bot-v1', tlsSpkiSha256B64: 'A'.repeat(43) }] })),
    grants: owners.map(owner => ({ ...owner, role: 'user', grantEpoch: 1, status: 'enabled' })),
    subjectEpochs: devices.map(({ identity, deviceKey }, i) => ({ ...identity, devicePublicKey: deviceKey.publicKeyB64Url,
      accountStatus: 'active', registrationStatus: revoked && !i ? 'disabled' : 'enabled', registrationApproval: 'approved', authEpoch })),
  });
  let signedPolicy = policy();
  const config = validateBotRuntimeConfig({ nodeId, platformId, platformOrigin, dataDir, listenPort: 0,
    models: [{ id: modelId, inputModalities: ['text'] }], providers: { mock: { providerId: 'mock', api: 'chat' } },
    memory: { autoExtract: false }, dshDispatch: { coordTopics: true }, ...settings });
  for (const { accountId, botId } of owners) {
    const operationId = id('op');
    const def = ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
      operationId, revision: 1, issuedAt: now, expiresAt, change: { type: 'upsert', displayName: 'Demo', avatar: null } }, 'fixture');
    ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: 'applied', error: null,
      descriptor: projectUserBotDescriptor(def, [modelId], ['core']) });
    ledger.setDshDispatchEnabled(botId, accountId, true);
  }
  const admission = new BotAdmissionController({ config, nodeKeyPair, ledger, getTime: clock,
    getKeyset: () => keyset, getSignedPolicy: () => signedPolicy,
    getNodeCapabilities: () => ({ webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true }) });
  const outbound = [];
  const block = async () => { outbound.push('unexpected'); throw new Error('unexpected external call'); };
  const dshDispatch = new BotDshDispatch({ admission, ledger, nodeKeyPair, dial: block, issueLease: block });
  const legacyReads = [];
  dshDispatch.read = async (session, request) => {
    if (request.action !== 'list_hosts' || !dshDispatch.usable(session)) return block();
    legacyReads.push(request.action);
    return { hosts: [{ hostId, displayName: 'Demo', online: true }] };
  };
  cleanup.defer(() => dshDispatch.close());
  const model = scriptedModel(), diagnostics = [], reads = [], notices = [];
  const engine = new MastraEngine({ config, ledger, dshDispatch, now: () => now, p2: { dynamic: true },
    modelResolver: () => model, onTurnDiagnostics: value => diagnostics.push(value) });
  cleanup.defer(() => engine.stop());
  await engine.start();

  // Count calls entering the work reader independently of tool requests, progress and engine diagnostics.
  const send = engine.sendTurnStream.bind(engine), observed = new WeakSet();
  const captures = new Map();
  engine.sendTurnStream = input => {
    const { work, turnId, onToolTrace } = input;
    if (onToolTrace) captures.set(turnId, onToolTrace);
    if (work && !observed.has(work)) {
      observed.add(work);
      const trial = work.trial.bind(work);
      work.trial = (...args) => {
        const adapter = trial(...args), reader = adapter.workTurn;
        const read = reader.read.bind(reader);
        reader.read = (query, ...rest) => {
          reads.push({ requestId: args[0], query });
          return read(query, ...rest);
        };
        return adapter;
      };
    }
    // The signed work adapter supplies the directory. Only the model concurrency limit is injected here.
    return send(singleCall ? { ...input, readTrial: { singleCall: true } } : input);
  };
  const server = new BotWssServer({ admission, engine, ledger, dshDispatch, privateChat: config.privateChat,
    sandbox: {}, host: '127.0.0.1', port: 0, now: () => now, onTurnTerminal: event => notices.push(event) });
  cleanup.defer(() => server.close());
  const { url } = await server.listen();
  t.after(() => assert.deepEqual(outbound, []));

  async function open(index = 0, offer = caps, work = offer.includes(p.BOT_CAP_WORK_LOOKUP)) {
    const { identity, deviceKey } = devices[index], leaseId = id('lease');
    const signedLease = sign('bot-lease', { ...identity, leaseId, authEpoch, loginSessionId: id('ls'),
      policyRevision: revision, loginAbsoluteExpiresAt: expiresAt + 3_600_000 });
    const binding = { ...identity, schemaVersion: 1, platformId, platformOrigin, leaseId, expiresAt,
      bindingId: p.computeBotBindingId({ ...identity, platformId, platformOrigin }, nodeSha256Hex),
      transport: 'public-wss', socketUrl: 'wss://bots.example.org/bot/v1', tlsSpkiSha256B64: null,
      nodePublicKey: nodeKeyPair.publicKeyB64Url, nodeKeyFingerprint: nodeKeyPair.fingerprint, definitionRevision: 1, grantEpoch: 1 };
    const peer = connectWs(url), frames = [], requests = [];
    cleanup.defer(() => peer.close());
    await peer.waitOpen();
    peer.ws.on('message', raw => frames.push(JSON.parse(String(raw))));
    const send = peer.send;
    peer.send = frame => {
      if (frame.t === 'req') requests.push(frame);
      if (frame.t === 'bot/offer') assert.deepEqual(frame.caps, offer);
      send(frame);
    };
    const accepted = await peer.handshake(appClientFor({ binding, signedLease, deviceKey, now }), offer);
    assert.equal(accepted.t, 'bot/accepted', accepted.code);
    assert.equal(accepted.context.workLookup, work ? true : undefined);
    return Object.assign(peer, { frames, requests, context: accepted.context, threadId: accepted.context.threadId });
  }

  const threadId = p.botMainThreadId(botId, accountId);
  function insert(title, topic = threadId, owner = owners[0], summary = '本轮结束') {
    const { accountId, botId } = owner;
    const item = ledger.coord.start({ nodeId, botId, accountId, threadId: topic, spaceId: '', route: 'ordinary',
      sourceMessageId: randomUUID(), requestId: randomUUID(), auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
        grantEpoch: 1, switchRevision: ledger.getDshDispatchSettings(botId, accountId).revision, hostId, sessionId: 's' } },
      { revision: 0, kind: 'progress', delivery: 'accepted', at: now - 200, summary: '受理' }, { title, maxPerBot: 100 });
    ledger.coord.append(item, { at: now - 100, revision: 1, runId: 'run', kind: 'closed', summary, ended: true,
      observation: { kind: 'turn_end', sourceId: 'obs', revision: 1, verifiedAt: now } });
  }
  async function turn(peer, steps, text = '月结弄好了没？', topic = peer.threadId) {
    const requestId = randomUUID(), start = model.calls.length;
    model.steps = steps.slice();
    const { turnId } = await rpc(peer, 'bot/turn/send', { requestId, threadId: topic, text,
      ...(peer.context.workLookup && { workContext: { timeZone: 'UTC' } }) });
    const terminal = await end(peer, turnId);
    assert.equal(model.steps.length, 0);
    return { turnId, requestId, terminal, calls: model.calls.slice(start) };
  }
  return { config, model, ledger, open, turn, insert, owners, engine, admission, server, diagnostics, reads, legacyReads, notices, captures,
    topic: () => ledger.threads.createThread(botId, accountId, '其他').threadId,
    revoke: () => { signedPolicy = policy(true); } };
}

export async function rpc(peer, method, args) {
  const response = await peer.rpc(method, args);
  assert.equal(response.ok, true, `${method} ${response.error?.code}`);
  return response.value;
}

export async function end(peer, turnId) {
  const frame = await peer.waitForFrame(f => f.t === 'bot/turn/terminal' && f.turnId === turnId, 15_000);
  assert.equal(frame.status, 'completed', frame.error?.code);
  return frame;
}
