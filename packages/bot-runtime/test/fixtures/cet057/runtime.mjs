import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { WebSocket } from 'ws';
import {
  BOT_CAP_AUTO_REVIEW, BOT_CAP_COMPUTER, BOT_CAP_CORE, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_THREADS, BOT_CAP_REVIEW_ROUTING,
  BOT_CAP_TURN_STATUS, DEFAULT_BOT_ACCOUNT_QUOTAS, botMainThreadId, computeBotBindingId, parseBotPrivateResult, parseMacBrowserAction,
} from '@dsh-mobile/protocol';
import {
  BotAppHandshakeClient, createBotRuntimeServer, generateBotEd25519KeyPair, nodeSha256Hex,
  projectUserBotDescriptor, signBotEnvelope,
} from '../../../lib/index.js';
import { connectWs } from '../../p456-transport-fixture.mjs';
import { botKid, botTrustState } from '../../trust-helper.mjs';

const id = prefix => `${prefix}_${randomBytes(16).toString('base64url')}`;
export const reviewer = 'mockprov/reviewer';
const models = ['mockprov/worker', reviewer];
const host = 'gitlab.com';
const project = 'group/project';
export const page = { action: 'click', ref: 'e2' };
export const filter = { action: 'select', ref: 'e1', text: 'opened' };
export const submit = { action: 'click', ref: 'e3' };

// The worker can only request confirmation using the handle returned by the previous real tool call.
async function serveModels(cleanup, state) {
  let step = 0;
  const server = createServer(async (req, res) => {
    const body = await json(req);
    const model = body.model;
    const response = { id: `chatcmpl-${++step}`, created: 1, model };
    if (model === 'reviewer') {
      state.reviews.push(body);
      const content = await state.review(body);
      if (content === undefined) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...response, object: 'chat.completion', usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
      return;
    }
    state.workerPrompts.push(body.messages);
    const last = body.messages.at(-1);
    const requestId = last.role === 'tool' && last.content.match(/"requestId"\s*:\s*"([a-f0-9-]{36})"/)?.[1];
    const args = requestId ? { requestId } : state.actions.shift();
    const name = requestId ? 'bot_computer_browser_confirm' : 'bot_computer_browser';
    const delta = args ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${step}`, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: '已结束。' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason) => res.write(`data: ${JSON.stringify({ ...response, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    send(delta, null);
    send({}, args ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.defer(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${server.address().port}/v1`;
}

async function connectMac(cleanup, bridge, authToken, state) {
  const mac = new WebSocket(bridge.url, { headers: { Authorization: `Bearer ${authToken}`, 'X-Cetus-Computer-Protocol': '1' } });
  cleanup.defer(() => mac.terminate());
  await once(mac, 'open');
  const tabId = randomUUID();
  mac.on('message', async raw => {
    const msg = JSON.parse(raw);
    if (msg.t !== 'rpc') return;
    assert.equal(msg.method, 'computer/browser');
    const { input } = msg.params;
    assert.deepEqual(parseMacBrowserAction(input, 'runtime'), input);
    const reply = { t: 'rpc_result', id: msg.id, ok: true };
    if (state.browser) {
      const { accountId, botId, threadId } = msg.params;
      const result = await state.browser.run({ accountId, botId, threadId }, input);
      if (input.approved) state.attempts.push(input);
      if (result.evidence) state.targets.push(result.evidence);
      reply.result = result;
    } else if (input.approved) {
      state.attempts.push(input);
      const outcome = state.execute(input);
      if (!outcome) return mac.terminate();
      Object.assign(reply, outcome);
    } else {
      state.probes.push(input);
      const label = input.ref === submit.ref ? '提交评论' : input.action === 'select' ? '议题状态' : '下一页';
      const target = input.action === 'select' ? { kind: 'filter', field: 'state', value: input.text }
        : { kind: 'paginate', field: 'page', value: String(state.probes.length + 1) };
      const evidence = input.ref === submit.ref ? undefined : state.evidence({ action: input.action, ...target,
        origin: `https://${host}`, project, projectHash: nodeSha256Hex(`/${project}/-/issues`), tabId, ref: input.ref,
        targetHash: nodeSha256Hex(`${target.field}=${target.value}`), token: randomUUID(), expiresAt: Date.now() + 60_000 });
      if (evidence) state.targets.push(evidence);
      reply.result = { approvalRequired: true, label, reason: label, host, evidence };
    }
    mac.send(JSON.stringify(reply));
  });
  mac.send(JSON.stringify({ t: 'hello', protocolVersion: 1, daemonId: 'mcd_mock01', browserReady: true, controlMode: 'idle' }));
}

export async function setup(t, stage = 'enforce', review = undefined) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const dataDir = await mkdtemp(join(tmpdir(), 'cet057-'));
  cleanup.defer(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5 }));
  const state = { actions: [], workerPrompts: [], reviews: [], attempts: [], probes: [], targets: [], evidence: value => value,
    review: () => JSON.stringify({ decision: 'allow', reason: 'low_risk' }), execute: () => ({ result: { ok: true } }) };
  const baseUrl = await serveModels(cleanup, state);
  const gateway = generateBotEd25519KeyPair(), node = generateBotEd25519KeyPair(), device = generateBotEd25519KeyPair();
  const platformId = 'plat_cet057', nodeId = 'bn_0123456789abcdef0123456789abcdef', platformOrigin = 'https://platform.example.org';
  const botId = 'bot_cet057', accountId = id('acc'), authToken = randomBytes(32).toString('hex');
  const identity = { nodeId, botId, accountId, registrationId: id('reg'), deviceId: 'd_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    deviceKeyFingerprint: device.fingerprint };
  const authEpoch = { node: 1, account: 1, botGrant: 1, registration: 1 };
  // Both simulated peers share the issuer's clock. Wall-clock resync inside a VM
  // must not revoke a test lease. Admission tests exercise actual rollback rejection.
  const now = Date.now(), issued = performance.now(), expiresAt = now + 300_000;
  const clock = () => {
    const sample = now + Math.floor(performance.now() - issued);
    return { now: sample, lastTrustedNow: sample, trusted: true };
  };
  const sign = (purpose, payload) => signBotEnvelope({ schemaVersion: 1, purpose, issuer: platformId,
    audience: { kind: 'bot-node', nodeId }, kid: botKid(gateway.publicKeyB64Url),
    payload: { schemaVersion: 1, nodeId, issuedAt: now - 1000, expiresAt, ...payload } }, gateway.privateKey);
  // Keep the workflow DB in memory to avoid native libSQL file locks on Windows. The approval ledger is on disk.
  const runtime = createBotRuntimeServer({ nodeKeyPair: node, getTime: clock, mastraDbPath: ':memory:', config: {
    nodeId, platformId, platformOrigin, dataDir, listenHost: '127.0.0.1', listenPort: 0, memory: { autoExtract: false },
    privateChat: { records: true, approval: true, autoReview: stage },
    models: [...models, 'mockprov/unassigned'].map(id => ({ id, inputModalities: ['text'] })),
    providers: { mockprov: { providerId: 'mockprov', api: 'chat', apiKey: 'fake', baseUrl } },
    computer: { enabled: true, ownerAccountId: accountId, internalListenPort: 0, authToken },
  }, ...(review && { platformSync: { enabled: true, autoStart: false }, reviewConfigPath: review.path }) });
  cleanup.defer(() => runtime.stop());
  const { ledger } = runtime;
  ledger.advanceTrustedClock(now, now);
  ledger.saveTrustState(botTrustState(platformId, gateway.publicKeyB64Url, now), now);
  const operationId = id('op');
  const def = ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId, revision: 1, issuedAt: now, expiresAt, change: { type: 'upsert', displayName: 'Chrome', avatar: null } }, 'fixture');
  runtime.engine.loadPersonalBot(def);
  ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: 'applied', error: null,
    descriptor: projectUserBotDescriptor(def, models, ['core']) });
  let policyRevision = 0;
  const apply = (allowedModels = models, localReview = review?.settings(accountId)) => runtime.admission.applySignedPolicy(sign('bot-policy', {
    ...(localReview && { localReview }),
    policyRevision: ++policyRevision, nodeStatus: 'enabled', nodeApproval: 'approved', nodeEpoch: 1,
    bots: [{ botId, status: 'enabled', definitionRevision: 1, allowedModels: models, capabilityPacks: ['core'] }],
    accountPolicies: [{ accountId, policyRevision, status: 'enabled', allowedModels, defaultModel: models[0],
      permissions: { search: false, browser: false, schedules: false, connectors: false, computer: true }, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS }],
    grants: [{ botId, accountId, role: 'user', status: 'enabled', grantEpoch: 1 }], revokedLoginSessions: [],
    subjectEpochs: [{ ...identity, devicePublicKey: device.publicKeyB64Url, accountStatus: 'active', registrationStatus: 'enabled',
      registrationApproval: 'approved', authEpoch }],
  }));
  apply();
  const { url } = await runtime.start();
  await connectMac(cleanup, runtime.computerBridge, authToken, state);
  await t.waitFor(() => assert.equal(runtime.computerBridge.browserReady, true), { timeout: 5_000 });
  const threadId = botMainThreadId(botId, accountId);
  async function connect(modern = true) {
    const client = connectWs(url);
    cleanup.defer(() => client.close());
    await client.waitOpen();
    const leaseId = id('lease');
    const lease = sign('bot-lease', { ...identity, leaseId, loginSessionId: id('ls'), authEpoch, policyRevision, loginAbsoluteExpiresAt: now + 3_600_000 });
    const binding = { schemaVersion: 1, ...identity, platformId, platformOrigin, leaseId, expiresAt,
      bindingId: computeBotBindingId({ ...identity, platformId, platformOrigin }, nodeSha256Hex),
      transport: 'public-wss', socketUrl: 'wss://bots.example.org/bot/v1', tlsSpkiSha256B64: null,
      nodePublicKey: node.publicKeyB64Url, nodeKeyFingerprint: node.fingerprint, definitionRevision: 1, grantEpoch: 1 };
    const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_TURN_STATUS, BOT_CAP_COMPUTER, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL];
    if (modern) caps.push(BOT_CAP_AUTO_REVIEW);
    if (modern === 'routing') caps.push(BOT_CAP_REVIEW_ROUTING);
    const accepted = await client.handshake(new BotAppHandshakeClient({ binding, lease, deviceKeyPair: device, time: clock }), caps);
    assert.equal(accepted.t, 'bot/accepted', accepted.code ?? JSON.stringify(accepted.error) ?? 'handshake rejected');
    assert.equal(accepted.context.privateApproval, true);
    assert.equal(accepted.context.autoReview, modern ? stage : undefined);
    assert.equal(accepted.context.reviewRouting, modern === 'routing' ? true : undefined);
    return client;
  }
  async function send(client, ...inputs) {
    state.actions.push(...inputs);
    const result = await client.rpc('bot/turn/send', { requestId: id('req'), threadId, text: '在 GitLab 项目中查询本周分给我的未关闭议题' });
    assert.equal(result.value?.status, 'started', JSON.stringify(result));
    return result.value.turnId;
  }
  async function rpc(client, method, args = {}) {
    const result = await client.rpc(method, { schemaVersion: 1, threadId, ...args });
    assert.equal(result.ok, true, `${method} ${JSON.stringify(result.error)}`);
    assert.deepEqual(parseBotPrivateResult(method, result.value), result.value);
    return result.value;
  }
  return { state, connect, send, rpc, threadId, ledger, owner: { accountId, botId, threadId }, dataDir, runtime, apply,
    settings: () => ledger.getBotComputerSettings(botId, accountId),
    revokeReviewer: () => apply([models[0]]), restoreReviewer: () => apply() };
}

export function decision({ confirmId, turnId, toolCallId, argsDigest, revision }, approved) {
  return { confirmId, turnId, toolCallId, argsDigest, expectedRevision: revision, operationId: id('op'),
    decision: approved ? { approved: true, grantScope: 'once' } : { approved: false } };
}

export async function next(client, turnId, type) {
  const frame = await client.waitForFrame(f => f.turnId === turnId && ['bot/turn/terminal', 'bot/confirm/request'].includes(f.t), 30_000);
  assert.equal(frame.t, type, JSON.stringify(frame));
  if (frame.t === 'bot/turn/terminal') assert.equal(frame.status, 'completed', JSON.stringify(frame));
  return frame;
}
