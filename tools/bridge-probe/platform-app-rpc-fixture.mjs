import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { PlatformBusinessStore } from '../../apps/mobile/src/store/platform-business.ts';
import { Bridge } from '../../packages/dsh-mobile-bridge/src/bridge.ts';
import { SessionService } from '../../packages/dsh-mobile-bridge/src/sessions.ts';
import { MobileTransport } from '../../packages/dsh-mobile-bridge/src/transport.ts';

export function attachPlatformApp(t, { plane, binding, lease, signText, sessionId, dataDir }) {
  const prompts = [];
  const controller = {
    list: async () => ({ items: [{ sessionId, title: 'fixture session' }] }),
    page: async () => ({ records: [], hasMore: false }),
    async *follow(_request, signal) {
      yield { type: 'snapshot', cursor: 1 };
      if (signal && !signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    },
    prompt: async (request) => { prompts.push(request); return { accepted: true }; },
  };
  const bridge = new Bridge({ sessionController: controller, get: () => undefined }, { dataDir });
  bridge.hostId = binding.hostId;
  bridge.hostName = 'Platform App fixture';
  bridge.hostBootId = 'boot-platform-app-fixture';
  bridge.store = { current: { devices: {}, bindings: {} } };
  bridge.platformPlane = plane;
  bridge.sessions = new SessionService(controller);
  const transport = new MobileTransport({ maxFrameBytes: 1048576, hostId: binding.hostId,
    hostName: bridge.hostName, hostBootId: bridge.hostBootId, store: bridge.store, caps: [],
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
  const session = { accountId: binding.accountId, deviceId: binding.deviceId,
    deviceKeyFingerprint: binding.deviceKeyFingerprint, loginSessionId: lease.payload.loginSessionId };
  const store = new PlatformBusinessStore({
    platformId: binding.platformId, platformOrigin: binding.platformOrigin,
    crypto: { randomBytes: async length => randomBytes(length), signText },
    account: {
      getSession: () => session, getAuthorizedSession: () => session, getScope: () => scope,
      getDeviceId: () => session.deviceId, getDeviceKeyFingerprint: () => session.deviceKeyFingerprint,
      bumpConnection: () => (generation = { ...generation, connectionGeneration: generation.connectionGeneration + 1 }),
      currentGeneration: () => generation, getTrust: () => ({ keyset: plane.trust.keyset }), getEffectiveKeyset: () => plane.trust.keyset,
      sampleTrustedTime: () => plane.time(), ensureBusinessTime: async () => ({ ok: true, value: 'reused' }),
      recordConnectionDiagnostic: () => {},
      getBusinessBinding: async () => ({ ok: true, value: binding }),
      activate: async () => ({ ok: true, value: { signedLease: lease, lease: lease.payload } }),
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
  return { store, sent, prompts,
    async rejectNoncanonicalRequest() {
      const closed = once(socket, 'close');
      inject('{"t":"req","id":"noncanonical","method":"host/info","args":{}}');
      const [code] = await closed;
      assert.equal(code, 4002);
    },
  };
}
