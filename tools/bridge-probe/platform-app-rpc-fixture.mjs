import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { EventEmitter, once } from 'node:events';
import { PlatformBusinessStore } from '../../apps/mobile/src/store/platform-business.ts';
import { PendingOperations } from '../../apps/mobile/src/store/pending-operations.ts';
import { Bridge } from '../../packages/dsh-mobile-bridge/src/bridge.ts';
import { SessionService } from '../../packages/dsh-mobile-bridge/src/sessions.ts';
import { MobileTransport } from '../../packages/dsh-mobile-bridge/src/transport.ts';
import { WorkspaceService } from '../../packages/dsh-mobile-bridge/src/workspaces.ts';
import { taskContext, taskRegistry, taskSession } from '../../packages/dsh-mobile-bridge/test/fixtures/task-environment.mjs';

export function attachPlatformApp(t, { plane, binding, lease, signText, sessionId, dataDir }) {
  const prompts = [], historyRequests = [];
  const session = { ...taskSession(sessionId, realpathSync.native(dataDir)), id: sessionId, seq: 0 };
  const sessions = { get: id => id === sessionId ? session : undefined };
  const registry = taskRegistry([]);
  const ctx = taskContext(sessions);
  const query = { async observeSession(id) {
    assert.equal(id, sessionId);
    return { source: 'live', header: session.header, cursor: session.seq - 1, data: session.readonlyView(), [Symbol.dispose]() {} };
  } };
  const controller = {
    list: async () => ({ items: [{ sessionId, title: 'fixture session' }] }),
    async events(request) {
      historyRequests.push(request);
      return { cursor: session.seq - 1, records: [], hasMore: false };
    },
    async *follow(_request, signal) {
      yield { type: 'snapshot', header: session.header, cursor: session.seq - 1, records: [], hasMore: false,
        projections: { asOfSeq: session.seq - 1, values: {} } };
      if (signal && !signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    },
    prompt: async (request) => { prompts.push(request); return { accepted: true }; },
  };
  const host = { sessionController: controller, get: name => ({ sessionQuery: query, workspaceRegistry: registry })[name] ?? ctx.get(name) };
  const bridge = new Bridge(host, { dataDir });
  bridge.hostId = binding.hostId;
  bridge.hostName = 'Platform App fixture';
  bridge.hostBootId = 'boot-platform-app-fixture';
  bridge.store = { current: { devices: {}, bindings: {} } };
  bridge.platformPlane = plane;
  bridge.workspaces = new WorkspaceService(registry, undefined, { host });
  bridge.sessions = new SessionService(controller);
  const transport = new MobileTransport({ maxFrameBytes: 1048576,
    platformTransport: { admission: plane.admission, origin: binding.platformOrigin,
      createSession: () => plane.createHandshakeSession(), capabilities: context => bridge.platformCapabilities(context.mode === 'shared') },
  }, {
    onRequest: (connection, frame) => bridge.handleRequest(connection, frame),
    authorizeResponse: (_connection, frame) => bridge.responseFences.get(frame)?.(),
    onClose: (...args) => bridge.onConnectionClosed(...args),
  }, () => {});
  bridge.transport = transport;
  const sent = [];
  let inject;
  let socket;
  let scope = null;
  let generation = { bootId: 'platform-app-fixture', connectionGeneration: 0, taskGeneration: 0 };
  const login = { accountId: binding.accountId, deviceId: binding.deviceId,
    deviceKeyFingerprint: binding.deviceKeyFingerprint, loginSessionId: lease.payload.loginSessionId };
  const operations = new Map();
  const store = new PlatformBusinessStore({
    pendingOperations: new PendingOperations({
      keys: async prefix => [...operations.keys()].filter(key => key.startsWith(prefix)),
      get: async key => operations.get(key) ?? null,
      set: async (key, value) => { operations.set(key, value); },
      delete: async key => { operations.delete(key); },
    }),
    platformId: binding.platformId, platformOrigin: binding.platformOrigin,
    crypto: { randomBytes: async length => randomBytes(length), signText },
    account: {
      getSession: () => login, getAuthorizedSession: () => login, getScope: () => scope,
      getDeviceId: () => login.deviceId, getDeviceKeyFingerprint: () => login.deviceKeyFingerprint,
      bumpConnection: () => (generation = { ...generation, connectionGeneration: generation.connectionGeneration + 1 }),
      currentGeneration: () => generation, getTrust: () => ({ keyset: plane.trust.keyset }), getEffectiveKeyset: () => plane.trust.keyset,
      sampleTrustedTime: () => plane.time(), ensureBusinessTime: async () => ({ ok: true, value: 'reused' }),
      recordConnectionDiagnostic: () => {},
      getBusinessBinding: async () => ({ ok: true, value: binding }),
      prepareBusinessConnect: async () => ({ ok: true, value: {
        binding, activation: { signedLease: lease, lease: lease.payload }, presence: null,
      } }),
      acceptScope: async next => { scope = next; return { ok: true }; },
    },
    transport: { openSocket(url, pin, app) {
      assert.equal(url, binding.socketUrl);
      assert.deepEqual(Buffer.from(pin, 'base64'), Buffer.from(binding.tlsSpkiSha256B64, 'base64'));
      socket = new EventEmitter();
      socket.readyState = 1;
      socket.send = (data, done) => { done?.(); queueMicrotask(() => app.onText(data.toString())); };
      socket.close = (code, reason) => {
        if (socket.readyState === 3) return;
        socket.readyState = 3;
        queueMicrotask(() => { socket.emit('close', code, Buffer.from(reason ?? '')); app.onClose(code, reason); });
      };
      transport.registerConnection(socket, '127.0.0.1', true);
      inject = text => queueMicrotask(() => {
        if (socket.readyState === 1) socket.emit('message', Buffer.from(text), false);
      });
      queueMicrotask(app.onOpen);
      return { send: text => { sent.push(text); inject(text); }, close: socket.close };
    } },
  });
  t.after(() => store.disconnect());
  return { store, sent, prompts, historyRequests,
    async rejectNoncanonicalRequest() {
      const closed = once(socket, 'close');
      inject('{"t":"req","id":"noncanonical","method":"host/info","args":{}}');
      const [code] = await closed;
      assert.equal(code, 4002);
    },
  };
}
