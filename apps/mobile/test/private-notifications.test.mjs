import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, makeBotPushEventId } from '@dsh-mobile/protocol';
import * as prefsModule from '../src/store/notification-prefs.ts';
import * as centerModule from '../src/store/notification-center.ts';
import { AppEventStream } from '../src/transport/app-event-stream.ts';
import * as startup from '../src/access/startup.ts';
import * as active from '../src/access/active.ts';
import * as manager from '../src/access/manager.ts';
import { ACCESS_KEY } from '../src/agent/install-inspection.ts';

const platformOrigin = 'https://platform.example.com';
const nodeId = `bn_${'5'.repeat(32)}`, botId = 'coder', threadId = 'thr_main';
const targetKey = prefsModule.botTargetKey(nodeId, botId);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const id = confirmId => makeBotPushEventId(nodeId, botId, 'bot/confirm-request', threadId, confirmId, digest);
const source = readFileSync(new URL('../src/bootstrap.ts', import.meta.url), 'utf8');
const boot = compileFunction(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, ['exports', 'require', 'process']);

// Execute createAppDependencies itself. Replace unrelated services, the WS transports and Android.
async function fixture(t, { foreground = false, enabled = true, running = true, storage = new Map(), networkFailure = false } = {}) {
  const posts = [], cancels = [], claims = [], sockets = [];
  const native = {
    async inspectInstall() { return { state: 'absent' }; },
    async compareAndSetActive(expected, next) {
      assert.equal(storage.get(active.ACTIVE_KEY) ?? null, expected);
      storage.set(active.ACTIVE_KEY, next);
    },
    async readPlatformPreset() { return JSON.stringify({ schema: 1, kind: 'managed', origin: platformOrigin, issuer: 'fixture' }); },
    async showEventNotification(post) { posts.push(post); return true; },
    async cancelEventNotification(cancel) { cancels.push(cancel); return true; },
  };
  let accountId = 'acc_alice', sync, ws, seq = 0;
  const networkListeners = new Set(), botNetworks = [], overlayNetworks = [];
  let network = 'online', restored = 0;
  const session = () => ({ platformOrigin, accountId, loginSessionId: `login_${accountId}` });
  class Stub {
    init() { return { ok: true }; }
    getSnapshot() { return { rows: null, hosts: [], service: { running } }; }
    subscribe() {} syncSession() {} setSession() {} schedule() {} loadPreferences() {}
    getRegistration() { return { registrationId: 'reg_1', epoch: 1 }; }
    clearAll() {} context() { return {}; }
  }
  const mocks = new Proxy({
    ...prefsModule, ...centerModule, ...startup, ...active, ...manager, AppEventStream,
    randomUUID: () => 'boot',
    getNativeModule: () => native, createNativeCrypto: () => ({ ensureIdentity: () => ({ deviceId: 'phone' }) }),
    createNativePlatformStore: () => ({ get: async key => storage.get(key) ?? null,
      set: async (k, v) => storage.set(k, v), delete: async k => storage.delete(k) }),
    createPlatformNotificationRuntime: () => ({ init() {}, setLogin: () => true }),
    createPlatformAccountClient: () => ({ init: () => ({ ok: true }), getScope: session, getAuthorizedSession: session,
      subscribeSession(fn) { sync = fn; }, getPlatformOrigin: () => platformOrigin,
      getAppEventsCapabilities: async () => ({ ok: true, value: true }),
      createAppEventAuthFrame: async () => ({ ok: true, value: { frame: {}, generation: {} } }) }),
    createNativePublicWssTransport: () => ({ openSocket(_url, _options, callbacks) {
      sockets.push(callbacks); return { close() {}, send() {} };
    } }),
    BotStore: class extends Stub {
      constructor(options) { super(); ws = options.onNotificationSignal; }
      groups = { subscribe() {}, getSnapshot: () => ({ groups: [], sharedGroups: [] }) };
      setNetworkState(value) { botNetworks.push(value); }
      subscribeTailnetProbe() { return () => {}; }
      getTailnetProbe() { return undefined; }
      getSnapshot() { return { personal: {}, bots: [], cachedBots: [] }; }
    },
    PlatformBusinessStore: class extends Stub {
      getTailnetProbe() { return undefined; }
      networkRestored() { restored++; }
    },
    PlatformOverlay: class extends Stub {
      networkChanged(online) { overlayNetworks.push(online); }
    },
    getNativePlatformPush: () => ({}), PlatformPush: class extends Stub {
      observeForegroundEvents() {} syncDisplayPreferences() {} invalidate() {}
      claimOnlineEvent(key, event) { claims.push([key, event]); return true; }
    },
    utf8: s => Buffer.from(s), sha256: digest, bytesToHex: s => s,
    observeDefaultNetwork: () => ({ getSnapshot: () => network, subscribe: listener => {
      if (networkFailure) throw new Error('sensitive network failure');
      networkListeners.add(listener); return () => networkListeners.delete(listener);
    } }), createWorkbenchAvailability: () => new Stub(),
    availableSkills: () => [], Platform: { Version: 34 },
  }, { get: (obj, key) => obj[key] ?? function () { return new Stub(); } });
  const exports = {};
  boot(exports, () => mocks, { env: {} });
  const { notificationCenter: center, notificationPrefs: prefs, appEventStream: stream } = await exports.createAppDependencies({ kind: 'preset' });
  assert.ok(stream, 'bootstrap must wire the real stream');
  t.after(() => stream.stop());
  await tick();
  prefs.setBackgroundEventsEnabled(enabled);
  center.setAppForeground(foreground);
  stream.setForeground(foreground);
  const send = (frame, socket = sockets.at(-1)) => socket.onText(JSON.stringify(frame));
  const card = (confirmId = 'cf1') => ({ eventId: id(confirmId), kind: 'bot/confirm-request', urgent: true,
    occurredAt: Date.now(), expiresAt: Date.now() + 60_000 });
  const api = {
    posts, cancels, claims, center, prefs, sockets, native, onNotificationSignal: ws,
    botNetworks, overlayNetworks, restored: () => restored,
    changeNetwork(next) { network = next; for (const notify of networkListeners) notify(); },
    unread: () => prefs.getSnapshot().unread[targetKey],
    ws(confirmId = 'cf1', action = 'signal', privateApproval = true) {
      ws({ ...card(confirmId), action, nodeId, botId, threadId, confirmId, privateApproval });
    },
    event(confirmId = 'cf1', replay = false, socket) {
      send({ t: 'event/signal', domain: 'bot', ...card(confirmId), seq: ++seq, replay,
        target: { nodeId, botId, threadId, confirmId } }, socket);
    },
    end() { send({ t: 'event/replay-end', latestSeq: seq, replayedCount: seq }); },
    revoke(confirmId = 'cf1', socket) { send({ t: 'event/revoked', domain: 'bot', seq: ++seq,
      eventId: id(confirmId), revokedAt: Date.now(), targetKey }, socket); },
    async switchAccount() { accountId = 'acc_bob'; sync(); await tick(); prefs.setBackgroundEventsEnabled(true); await tick(); },
  };
  return api;
}

test('a failed network listener does not commit a partially initialized managed profile', async t => {
  const storage = new Map();
  await assert.rejects(fixture(t, { storage, networkFailure: true }), /平台网络监听启动失败/);
  assert.equal(JSON.parse(storage.get(ACCESS_KEY)).activeId, null);
});

test('bootstrap wires network transitions to Bot, overlay and workbench alongside the event stream', async t => {
  const f = await fixture(t);
  assert.deepEqual(f.botNetworks, ['online']);
  f.changeNetwork('unknown');
  f.changeNetwork('offline');
  f.changeNetwork('online');
  f.changeNetwork('online'); // New default link while still online.
  assert.deepEqual(f.botNetworks, ['online', 'unknown', 'offline', 'online', 'online']);
  assert.deepEqual(f.overlayNetworks, [false, true, true]);
  assert.equal(f.restored(), 2);
});

for (const first of ['ws', 'event', 'replay']) test(`private approval ${first} first posts once across both paths and replay`, async t => {
  const h = await fixture(t);
  h.prefs.setPrivacyMode('hidden');
  if (first === 'replay') { h.event('cf1', true); h.end(); } else h[first]();
  assert.equal(h.posts.length, 1);
  h.ws(); h.event(); h.event('cf1', true); h.end();
  assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0].conceal, true);
  assert.equal(h.posts[0].title, 'Cetus');
  assert.equal(h.posts[0].destination.confirmId, 'cf1');
  assert.deepEqual(h.claims, [[targetKey, id('cf1')]]);
  assert.equal(h.unread().count, 1);
  assert.equal(h.unread().urgentCount, 1);
});

test('both revocation paths suppress later arrivals and buffered replay without consuming unread', async t => {
  const h = await fixture(t, { foreground: true });
  h.revoke(); h.ws(); h.event();
  assert.equal(h.center.isRevoked(id('cf1'), targetKey), true);
  h.event('cf2', true); h.ws('cf2', 'revoke'); h.end(); h.ws('cf2');
  assert.equal(h.center.getSnapshot().banners.length, 0);
  assert.equal(h.unread()?.count ?? 0, 0);
});

test('native cancellation is per card, including a replay representative, and fenced by login', async t => {
  const h = await fixture(t);
  h.event(); h.event('cf2');
  h.revoke(); h.ws('cf1', 'revoke');
  await tick();
  assert.deepEqual(h.cancels, [{ loginKey: h.posts[0].loginKey, targetKey, eventId: id('cf1') }]);
  assert.equal(h.unread().urgentCount, 1);
  h.event('cf3', true); h.end(); h.ws('cf3', 'revoke');
  await tick();
  assert.equal(h.cancels.at(-1).eventId, id('cf3'));
  const old = h.sockets.at(-1);
  await h.switchAccount();
  assert.equal(h.center.isRevoked(id('cf1'), targetKey), false);
  h.revoke('cf1', old); h.event('cf2', false, old); h.event();
  assert.equal(h.cancels.length, 2);
  assert.equal(h.posts.length, 4);
  assert.notEqual(h.posts.at(-1).loginKey, h.posts[0].loginKey);
  assert.equal(h.unread().count, 1);
});

test('a revoked replay representative is replaced silently by the surviving card only', async t => {
  const h = await fixture(t);
  h.event('cf1', true); h.event('cf2', true); h.end();
  assert.equal(h.posts.length, 1);
  h.revoke('cf1'); await tick();
  assert.equal(h.cancels[0].eventId, id('cf1'));
  assert.equal(h.posts.length, 2);
  assert.equal(h.posts[1].silent, true);
  assert.equal(h.posts[1].destination.confirmId, 'cf2');
  assert.equal(h.unread().urgentCount, 1);
  h.revoke('cf2'); await tick();
  assert.equal(h.cancels[1].eventId, id('cf2'));
  assert.equal(h.posts.length, 2);
});

test('folded foreground cards preserve the surviving destination and urgent count', async t => {
  const h = await fixture(t, { foreground: true });
  h.ws(); h.event('cf2'); h.ws('cf2', 'revoke'); h.event('cf2');
  const [banner] = h.center.getSnapshot().banners;
  assert.equal(banner.destination.confirmId, 'cf1');
  assert.equal(banner.count, 1);
  assert.equal(h.unread().urgentCount, 1);
});

test('cancellation waits for posting and a dismissed aggregate cannot reappear', async t => {
  const h = await fixture(t);
  const post = Promise.withResolvers();
  h.native.showEventNotification = data => { h.posts.push(data); return post.promise; };
  h.native.cancelEventNotification = async data => { h.cancels.push(data); return false; };
  h.event('cf1', true); h.event('cf2', true); h.end(); h.revoke();
  assert.equal(h.cancels.length, 0);
  post.resolve('posted'); await tick();
  assert.equal(h.cancels.length, 1);
  assert.equal(h.posts.length, 1);
});

test('R4 signed WS close retires only the cleared card before any Gateway revoke', async t => {
  const { createTaskHarness, waitFor } = await import('./support/bot-task-harness.mjs');
  const app = await fixture(t);
  const h = await createTaskHarness(t, {
    storeOptions: { onNotificationSignal: app.onNotificationSignal },
    caps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, privateApproval: true },
  });
  h.setHandler(({ method }, reply) => {
    if (method !== 'bot/private/records') return false;
    reply({ schemaVersion: 1, snapshotRevision: 1, serverTime: Date.now(), tasks: [], cards: [], operations: [] });
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === 'connected');
  if (!(await import('../src/chat/private-chat-variant.ts')).PRIVATE_CHAT_V2) {
    assert.ok(!h.observedOffers[0].caps.includes(BOT_CAP_PRIVATE_APPROVAL));
    assert.equal(h.store.getSnapshot().active.privateCards, undefined);
    assert.deepEqual([app.posts.length, app.cancels.length], [0, 0]);
    return;
  }
  await waitFor(() => h.store.getSnapshot().active?.privateCards);
  const key = prefsModule.botTargetKey(h.nodeId, h.botId);
  const event = id => makeBotPushEventId(h.nodeId, h.botId, 'bot/confirm-request', threadId, `${h.botId}:${h.accountId}:${id}`, digest);
  const push = (id, closed = false) => [...h.activeSockets][0].send(JSON.stringify({
    t: 'bot/private/changed', schemaVersion: 1, kind: 'card', threadId, id, pushEventId: event(id),
    revision: closed ? 2 : 1, ...(!closed && { expiresAt: Date.now() + 60_000 }),
  }));
  push('first'); push('other');
  await waitFor(() => app.posts.length === 2);
  push('first', true);
  await waitFor(() => app.cancels.length === 1);
  assert.deepEqual(app.cancels, [{ loginKey: app.posts[0].loginKey, targetKey: key, eventId: event('first') }]);
  assert.equal(app.center.isRevoked(event('first'), key), true);
  assert.equal(app.center.isRevoked(event('other'), key), false);
  const socket = app.sockets.at(-1);
  for (const [seq, confirmId] of [[1, 'first'], [2, 'other']]) {
    socket.onText(JSON.stringify({ t: 'event/signal', domain: 'bot', kind: 'bot/confirm-request', seq, replay: false,
      eventId: event(confirmId), urgent: true, occurredAt: Date.now(), expiresAt: Date.now() + 60_000,
      target: { nodeId: h.nodeId, botId: h.botId, threadId, confirmId } }));
  }
  assert.equal(app.prefs.getSnapshot().unread[key].count, 2);
  assert.equal(app.prefs.getSnapshot().unread[key].urgentCount, 1);
  assert.equal(app.posts.length, 2);
});

test('background settings, DND, target mute and legacy WS stay silent', async t => {
  for (const options of [{ enabled: false }, { running: false }]) {
    const h = await fixture(t, options); h.ws(); assert.equal(h.posts.length, 0);
  }
  const h = await fixture(t);
  h.ws('legacy', 'signal', false);
  h.prefs.updateDnd({ enabled: true, allowUrgentBypass: false }); h.ws(); h.event();
  h.prefs.updateDnd({ enabled: false }); h.prefs.setTargetMuted(targetKey, { muted: true }); h.ws('cf2'); h.event('cf2');
  assert.equal(h.posts.length, 0);
});
