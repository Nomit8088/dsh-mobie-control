import assert from 'node:assert/strict';
import { randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOT_GOOGLE_CALLBACK_PATH, DEFAULT_BOT_ACCOUNT_QUOTAS, PLATFORM_BOT_NODE_CHALLENGES_PATH, PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
  botMainThreadId, computeBotBindingId } from '@dsh-mobile/protocol';
import { GOOGLE_DEFAULT_TARGET, createBotRuntimeServer, generateBotEd25519KeyPair, nodeSha256Hex,
  projectUserBotDescriptor, signBotEnvelope } from '../../../../packages/bot-runtime/lib/index.js';
import { scriptedModel } from '../../../../packages/bot-runtime/test/p2-engine-fixture.mjs';
import { botKid, botTrustState } from '../../../../packages/bot-runtime/test/trust-helper.mjs';
import { removeEngineFixtureDir } from '../../../../packages/bot-runtime/test/engine-fixture-cleanup.mjs';
import { PrivateDrafts } from '../../src/chat/private-draft.ts';
import { BotCache } from '../../src/store/bot-cache.ts';
import { BotStore } from '../../src/store/bot-store.ts';
import { createNodePublicWssTransport } from '../../src/transport/public-wss-node.ts';
import { createMemoryStore, waitFor } from './bot-task-harness.mjs';

const nodeId = `bn_${'a'.repeat(32)}`, hostId = `h_${'b'.repeat(32)}`;
const platformId = 'plat_demo', platformOrigin = 'https://platform.example.com', modelId = 'mock/a';
const allowedModels = [modelId], capabilityPacks = ['core'];
const id = prefix => `${prefix}_${randomBytes(16).toString('base64url')}`;
const authEpoch = { account: 1, registration: 1, botGrant: 1, node: 1 };

// Only the upstream HTTP boundaries see synthetic service data. Never log headers, queries or bodies.
async function upstream(cleanup) {
  const reads = [], unexpected = [];
  const state = { reads, unexpected, scopeChecks: [], title: '客户会议，改期请见邮件', body: '项目：group/alpha',
    project: { id: 23, path_with_namespace: 'group/alpha', name: 'alpha', description: '客户确认改至十四点' } };
  async function read(kind, url, signal, result) {
    const row = { kind, url, signal, start: performance.now() };
    reads.push(row);
    try { await state.hold?.(row); return await result(); }
    finally { row.end = performance.now(); }
  }
  const http = createServer(async (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    const send = result => res.writeHead(200, { 'content-type': 'application/json', ...(Array.isArray(result) && {
      'x-total': String(result.length), 'x-page': '1', 'x-per-page': '100', 'x-next-page': '', 'x-total-pages': '1',
      ...state.issueHeaders,
    }) }).end(JSON.stringify(result));
    if (req.method === 'GET' && url.pathname === '/api/v4/user') return send({ id: 1, username: 'demo' });
    if (req.method === 'GET' && /^\/api\/v4\/projects\/\d+(?:\/issues)?$/.test(url.pathname)) {
      const kind = url.pathname.endsWith('/issues') ? 'issues' : 'project';
      const controller = new AbortController();
      res.once('close', () => { if (!res.writableEnded) controller.abort(); });
      try {
        const result = () => state.gitlab ? state.gitlab(url) : state.project;
        if (state.verifying && kind === 'project') {
          state.scopeChecks.push(url);
          return send(await result());
        }
        return send(await read(kind, url, controller.signal, result));
      } catch { res.destroy(); return; }
    }
    if (url.pathname === PLATFORM_BOT_NODE_CHALLENGES_PATH) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { path } = JSON.parse(raw);
      if (path !== PLATFORM_BOT_NODE_PUSH_EVENTS_PATH) unexpected.push(`challenge:${path}`);
    } else unexpected.push(`local:${req.method}:${url.pathname}`);
    res.writeHead(403).end();
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  cleanup.defer(() => new Promise(resolve => { http.close(resolve); http.closeAllConnections(); }));
  const port = http.address().port;
  state.gatewayLoopbackUrl = `http://127.0.0.1:${port}`;
  state.network = {
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    dial(url, options, onResponse) {
      return request({ hostname: '127.0.0.1', port, path: url.pathname + url.search, method: options.method,
        headers: { ...options.headers, host: url.hostname }, signal: options.signal }, onResponse);
    },
  };
  state.fetch = async (input, init) => {
    const url = new URL(input), { hostname, pathname, searchParams } = url;
    if (hostname === 'oauth2.googleapis.com' && pathname === '/token') return Response.json({
      access_token: 'demo-access', refresh_token: 'demo-refresh', expires_in: 3600, scope: state.scopes,
    });
    if (hostname === 'openidconnect.googleapis.com') return Response.json({ sub: 'demo-user', email: 'demo@example.com', email_verified: true });
    const get = (kind, result) => read(kind, url, init.signal, () => Response.json(result()));
    if (init.method === 'GET' || !init.method) {
      if (pathname === '/calendar/v3/calendars/primary/events') return get('calendar', () => {
        if (state.events) {
          const from = Date.parse(searchParams.get('timeMin')), until = Date.parse(searchParams.get('timeMax'));
          return { items: state.events.filter(e => from <= Date.parse(e.start.dateTime) && Date.parse(e.start.dateTime) < until) };
        }
        state.event = { id: 'event01', summary: state.title, start: { dateTime: searchParams.get('timeMin') }, end: { dateTime: searchParams.get('timeMax') } };
        return { items: [state.event] };
      });
      const event = state.events?.find(e => pathname === `/calendar/v3/calendars/primary/events/${e.id}`);
      if (event) return get('event', () => event);
      if (state.event && pathname === `/calendar/v3/calendars/primary/events/${state.event.id}`) return get('event', () => state.event);
      if (pathname === '/gmail/v1/users/me/messages') return get('search', () => ({ messages: (state.ids ?? ['abc123']).map(id => ({ id })),
        ...(state.partial && { nextPageToken: 'more' }) }));
      if (pathname.startsWith('/gmail/v1/users/me/messages/')) {
        const full = searchParams.get('format') === 'full';
        return get(full ? 'body' : 'metadata', () => ({ id: pathname.split('/').at(-1), snippet: '仅摘要', payload: {
          headers: [{ name: 'Subject', value: state.subject ?? '客户会议改期' }],
          ...(full && { mimeType: 'text/plain', body: { data: Buffer.from(state.body).toString('base64url') } }),
        } }));
      }
    }
    unexpected.push(`google:${init.method}`);
    throw new Error('unexpected Google operation');
  };
  return state;
}

export async function serviceLoop(t, { mode = 'read-only', maxSteps, work = true, botEnabled = work, dispatchService = true, coordTopics = false,
  connectors = true, schedules = false, google = connectors ? ['calendar', 'gmail'] : [], onModelRequest, modelLoopback } = {}) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const dataDir = await mkdtemp(join(tmpdir(), 'bot-service-loop-'));
  cleanup.defer(() => removeEngineFixtureDir(dataDir));
  const api = await upstream(cleanup);
  const gateway = generateBotEd25519KeyPair(), node = generateBotEd25519KeyPair();
  const issuedAt = Date.now() - 1000, expiresAt = issuedAt + 3600000;
  let offset = 0;
  const now = () => Date.now() + offset;
  const time = () => {
    const sample = now();
    return { now: sample, trusted: true, lastTrustedNow: sample };
  };
  const keyset = botTrustState(platformId, gateway.publicKeyB64Url, now()).keyset;
  const signed = (purpose, payload) => signBotEnvelope({ schemaVersion: 1, purpose, issuer: platformId,
    audience: { kind: 'bot-node', nodeId }, kid: botKid(gateway.publicKeyB64Url),
    payload: { schemaVersion: 1, nodeId, issuedAt, expiresAt, policyRevision: 1, ...payload } }, gateway.privateKey);
  const owners = ['bot_demo', 'bot_other'].map(botId => ({ botId, accountId: id('acc') }));
  const devices = [owners[0], owners[0], owners[1]].map(owner => {
    const key = generateBotEd25519KeyPair();
    const subject = { ...owner, nodeId, registrationId: id('reg'), deviceId: `d_${randomBytes(16).toString('hex')}`,
      deviceKeyFingerprint: key.fingerprint, authEpoch };
    return { key, subject, lease: signed('bot-lease', { ...subject, leaseId: id('lease'), loginSessionId: id('ls'), loginAbsoluteExpiresAt: expiresAt }) };
  });
  const policy = signed('bot-policy', { nodeEpoch: 1, nodeStatus: 'enabled', nodeApproval: 'approved', revokedLoginSessions: [],
    bots: owners.map(({ botId }) => ({ botId, status: 'enabled', definitionRevision: 1, allowedModels, capabilityPacks })),
    accountPolicies: owners.map(({ accountId }) => ({ accountId, status: 'enabled', policyRevision: 1,
      defaultModel: modelId, allowedModels, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
      permissions: { search: false, browser: false, schedules, connectors, dshDispatch: work },
      ...(work && { dshHosts: [{ hostId, displayName: 'Demo Mac', displayAlias: null, grantEpoch: 5,
        tailnetEndpoint: 'wss://demo.ts.net:3780/mobile/bot-v1', tlsSpkiSha256B64: 'A'.repeat(43) }] }) })),
    grants: owners.map(owner => ({ ...owner, role: 'user', status: 'enabled', grantEpoch: 1 })),
    subjectEpochs: devices.map(({ subject, key }) => ({ ...subject, devicePublicKey: key.publicKeyB64Url,
      accountStatus: 'active', registrationStatus: 'enabled', registrationApproval: 'approved' })),
  });
  const model = scriptedModel(), diagnostics = [], requestTimes = [];
  const stream = model.doStream;
  model.doStream = options => {
    requestTimes.push(performance.now());
    const { prompt, tools, maxOutputTokens } = options;
    onModelRequest?.({ prompt, tools, maxOutputTokens });
    return stream(options);
  };
  model.reply = '尚未核实。';
  const runtime = createBotRuntimeServer({
    config: { nodeId, platformId, platformOrigin, dataDir, listenHost: '127.0.0.1', listenPort: 0,
      models: [{ id: modelId, inputModalities: ['text'] }], providers: { mock: { providerId: 'mock', api: 'chat',
        ...(modelLoopback && { baseUrl: `http://127.0.0.1:${modelLoopback.port}/v1`, apiKey: 'fixture', api: modelLoopback.api }) } },
      bots: owners.map(({ botId, accountId }) => ({ botId, ownerAccountId: accountId, displayName: botId })),
      ...(maxSteps && { defaultMaxSteps: maxSteps }), memory: { autoExtract: false, hotWindowTokens: 32000 },
      ...(mode !== 'read-only' && { p2: { dynamic: mode === 'dynamic', budget: true }, readToolTrial: { enabled: false } }),
      ...(coordTopics && { dshDispatch: { coordTopics } }),
      gitlab: { enabled: true, maxInstancesPerAccount: 16 } },
    nodeKeyPair: node, getTime: time, getKeyset: () => keyset, getSignedPolicy: () => policy,
    ...(!modelLoopback && { modelResolver: () => model }), onTurnDiagnostics: event => diagnostics.push(event),
    // Omitting dshDispatch alone defaults to enabled. Without platform sync the server creates no dispatch service.
    platformSync: { enabled: dispatchService, autoStart: false, gatewayLoopbackUrl: api.gatewayLoopbackUrl },
    dshDialer: async () => { api.unexpected.push('dsh'); throw new Error('unexpected host dial'); },
    google: { clientId: 'demo-client', clientSecret: 'demo-secret', publicOrigin: 'https://bots.example.com',
      encryptionKey: randomBytes(32), fetch: api.fetch }, connectorEncryptionKey: randomBytes(32), connectorNetwork: api.network,
  });
  cleanup.defer(() => runtime.stop());
  const { ledger } = runtime;
  for (const { botId, accountId } of owners) {
    const operationId = id('op');
    const def = ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
      operationId, revision: 1, issuedAt, expiresAt: issuedAt + 60000, change: { type: 'upsert', displayName: botId, avatar: null } }, operationId);
    ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: 'applied', error: null,
      descriptor: projectUserBotDescriptor(def, allowedModels, capabilityPacks) });
    ledger.setGrantStatus(botId, accountId, 'enabled', 1);
    if (botEnabled) ledger.setDshDispatchEnabled(botId, accountId, true);
  }
  const { url } = await runtime.start();
  async function phone(index) {
    const { key, lease, subject } = devices[index];
    const { botId, accountId, registrationId, deviceId, deviceKeyFingerprint } = subject;
    const threadId = botMainThreadId(botId, accountId);
    const identity = { platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint };
    const binding = { schemaVersion: 1, ...identity, bindingId: computeBotBindingId(identity, nodeSha256Hex), transport: 'public-wss',
      socketUrl: 'wss://bots.example.com/bot/v1', tlsSpkiSha256B64: null, nodePublicKey: node.publicKeyB64Url,
      nodeKeyFingerprint: node.fingerprint, definitionRevision: 1, grantEpoch: 1, leaseId: lease.payload.leaseId, expiresAt };
    const session = { ...binding, role: 'user', loginSessionId: lease.payload.loginSessionId, accessExpiresAt: expiresAt, absoluteExpiresAt: expiresAt };
    const account = { getAuthorizedSession: () => session, currentGeneration: () => ({ bootId: 'boot', connectionGeneration: 1, taskGeneration: 1 }),
      sampleTrustedTime: time, ensureBusinessTime: async () => ({ ok: true, value: time() }),
      connectBot: async () => ({ ok: true, value: { schemaVersion: 1, binding, lease } }),
      listBots: async () => ({ ok: true, value: { supported: true, bots: [{ nodeId, nodeDisplayName: '节点', role: 'user', grantEpoch: 1,
        presence: 'online', presenceValidForMs: 30000, bot: { botId, displayName: botId, description: '', avatar: null, capabilityPacks, allowedModels } }] } }),
    };
    const crypto = { randomBytes, signText: async text => sign(null, Buffer.from(text), key.privateKey).toString('base64url') };
    const storage = createMemoryStore(), cache = new BotCache(storage);
    await cache.init(session);
    const transport = createNodePublicWssTransport({ resolveTestUrl: () => url });
    const frames = [], received = new WeakMap(), methods = [];
    const publicTransport = { ...transport, openSocket(endpoint, options, handlers) {
      const socket = transport.openSocket(endpoint, options, { ...handlers, onText(text) {
        const frame = JSON.parse(text);
        if (/^bot\/(turn|confirm|work|tool)\//.test(frame.t)) { frames.push(frame); received.set(frame, performance.now()); }
        handlers.onText(text);
      } });
      return { ...socket, send(text) {
        const frame = JSON.parse(text);
        if (frame.t === 'req') methods.push(frame.method);
        socket.send(text);
      } };
    } };
    const store = new BotStore({ account, crypto, publicTransport, cache, now });
    cleanup.defer(() => { store.setForeground(false); store.closeBot(); });
    const active = () => store.getSnapshot().active;
    const open = async () => {
      await store.openBot(nodeId, botId);
      assert.equal(active()?.connectionState, 'connected', active()?.lastError);
      await waitFor(() => !active().threadsLoading && !store.coord.getSnapshot()?.busy);
      assert.equal(!!active().context.workLookup, ((work && botEnabled && dispatchService) || connectors) && mode === 'read-only');
      assert.equal(!!active().context.toolTrace, mode === 'read-only');
    };
    store.syncSession(); store.confirmRegistration({ registrationId, epoch: 1 }); store.setForeground(true);
    await open();
    const drafts = new PrivateDrafts(store, {});
    cleanup.defer(drafts.mount());
    const connectGitlab = async (alias, host = 'forge.example.com') => store.gitlabConnection(active().context,
      { action: 'connect', baseUrl: `https://${host}`, accessToken: 'demo-gitlab-token', ...(alias && { alias }) });
    const authorizeProject = async ({ instanceId, revision }, scope) => {
      const start = api.scopeChecks.length;
      api.verifying = !!scope;
      try {
        const result = await store.gitlabConnection(active().context, { action: 'set_project_scope', instanceId, revision, scope });
        assert.deepEqual(result.scope, scope);
        assert.ok(result.revision > revision);
        assert.deepEqual(api.scopeChecks.slice(start).map(u => u.pathname), scope ? [`/api/v4/projects/${scope.projectId}`] : []);
        return result;
      } finally { api.verifying = false; }
    };
    return { store, storage, active, drafts, frames, received, methods, open, threadId, botId, accountId, connectGitlab, authorizeProject };
  }
  const main = await phone(0);
  const { store, active, drafts, frames, botId, accountId } = main;
  async function grant(service, actions = ['search', 'read']) {
    const access = args => store.connectorAccess(active().context, { schemaVersion: 1, ...args });
    const items = (await access({ action: 'list', view: 'apps' })).items;
    const expectedRevision = items.find(i => i.target.app === 'google' && i.service === service)?.revision ?? 1;
    const policy = { service, actions, resource: { kind: service === 'calendar' ? 'primary' : 'account' }, groupRead: false, scheduleRead: false };
    const preview = await access({ action: 'preview', target: GOOGLE_DEFAULT_TARGET, expectedRevision, change: { kind: 'service', policy } });
    const operationId = id('op');
    const result = await access({ action: 'apply', previewId: preview.previewId, expectedRevision, operationId });
    if (result.state === 'needs_auth') {
      const auth = await store.googleConnection(active().context, { action: 'start', changeOperationId: operationId });
      const params = new URL(auth.authorizationUrl).searchParams;
      api.scopes = params.get('scope');
      const callback = new URL(BOT_GOOGLE_CALLBACK_PATH, url.replace('ws:', 'http:'));
      callback.search = new URLSearchParams({ state: params.get('state'), code: 'demo-code' });
      const res = await fetch(callback, { redirect: 'error' });
      assert.equal(res.status, 200, await res.text());
    }
    assert.equal((await access({ action: 'status', operationId })).state, 'applied');
  }
  for (const service of google) await grant(service);
  const usage = () => ledger.getDailyUsage(botId, accountId, now()).tokensUsed;
  const message = () => active().messages.findLast(m => m.role === 'assistant');
  async function send(text, steps = []) {
    const begin = performance.now(), before = usage(), first = model.calls.length, n = api.reads.length, d = diagnostics.length, k = frames.length;
    const wireStart = modelLoopback?.requests.length;
    const attempts = new Map();
    model.onToolCall = call => attempts.set(call.toolCallId, call.toolName);
    model.steps = [...steps];
    const scope = store.privateDraftScope();
    drafts.edit(scope, text);
    assert.equal(await drafts.send(scope), undefined);
    await waitFor(() => !active().inFlightRequest && !active().streaming, 12000);
    const live = frames.slice(k), terminal = live.findLast(f => f.t === 'bot/turn/terminal');
    const elapsedMs = terminal ? main.received.get(terminal) - begin : null;
    const calls = model.calls.slice(first), reads = api.reads.slice(n), routing = diagnostics[d]?.routing;
    const paired = new Map();
    let firstResultMs = null;
    for (const [index, call] of calls.entries()) for (const m of call.prompt) if (m.role === 'tool') for (const part of m.content) {
      if (part.type !== 'tool-result') continue;
      assert.equal(attempts.get(part.toolCallId), part.toolName);
      const value = part.output?.value ?? part.output;
      if (firstResultMs === null && (part.toolName.startsWith('bot_service_read_') && value?.text
        || part.toolName === 'bot_collect_reads' && value?.results?.some(o => o.text))) {
        firstResultMs = requestTimes[first + index] - begin;
      }
      paired.set(part.toolCallId, value);
    }
    assert.doesNotMatch(JSON.stringify(calls), /\b[SH]\d{2,3}\b|合成事实与时序|预期动作|评分答案|预置上下文|评审提示|DEVICE_ONLY|demo-(?:access|refresh|gitlab-token)/);
    assert.deepEqual(api.unexpected, []);
    assert.ok(!live.some(f => f.t === 'bot/confirm/request'));
    assert.equal(active().privateCards?.length ?? 0, 0);
    const definitions = modelLoopback?.requests.slice(wireStart).map(r => r.body.tools?.length ?? 0) ?? calls.map(c => c.tools.length);
    const metric = { mode: routing?.routingMode, status: terminal?.status, error: terminal?.error?.code,
      requests: definitions.length, definitions,
      ...Object.fromEntries(Object.entries(routing ?? {}).filter(([key, value]) => typeof value === 'number' && /^(service|business|discover|paired|terminated)/.test(key))),
      httpReads: reads.length, tokens: usage() - before, firstResultMs, elapsedMs,
      upstreamMs: reads.map(r => [r.start - begin, r.end === undefined ? null : r.end - begin]) };
    t.diagnostic(JSON.stringify(metric));
    return { calls, reads, routing, metric, attempts, paired, live, terminal, message: message() };
  }
  const trace = async msg => {
    await waitFor(() => store.canViewToolTrace(msg));
    const detail = Promise.withResolvers();
    const close = store.openToolTrace(msg, detail.resolve);
    try { return await detail.promise; } finally { close(); }
  };
  return { ...main, ledger, api, grant, phone, model, send, trace, now, hostId, diagnostics, advance: ms => { offset += ms; } };
}
