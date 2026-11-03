/**
 * Shared fake bridge/transport for the mobile/v1 protocol client tests.
 *
 * Emulates the P1 bridge at wire level using *real* Ed25519 host/device keys and
 * the frozen signing contexts from @dsh-mobile/protocol, so the client is
 * exercised against the same bytes the real bridge produces.
 *
 * This is a test helper, not a test file (no `.test.` in the name).
 */
import {
  BRIDGE_CAPABILITIES,
  DEFAULT_LIMITS,
  PROTOCOL_VERSION,
  authProofContext,
  b64urlDecode,
  b64urlEncode,
  certificateContext,
  deriveHostId,
  encodePairingUri,
  generateEd25519Identity,
  hostProofContext,
  pairClaimContext,
  signBytes,
  signText,
  verifyText,
  E2eeSession,
  createE2eeEphemeral,
  e2eeAcceptTranscript,
  e2eeHelloTranscript,
} from "@dsh-mobile/protocol";
import { TlsPinMismatchError, TransportError } from "../src/contracts/transport.ts";

const encoder = new TextEncoder();

export function nowMs() {
  return Date.now();
}

export function b64urlRandom(bytes) {
  const raw = new Uint8Array(bytes);
  for (let index = 0; index < raw.length; index += 1) raw[index] = Math.floor(Math.random() * 256);
  return b64urlEncode(raw);
}

export async function signCertificate(hostIdentity, fields) {
  const body = { v: PROTOCOL_VERSION, kind: "binding-certificate", ...fields };
  const bodyJson = serializeCertificateBodyCompat(body);
  const signature = await signBytes(hostIdentity.privateKey, certificateContext(bodyJson));
  return { ...body, sig: { alg: "Ed25519", sig: b64urlEncode(signature) } };
}

// serializeCertificateBody is exported by the protocol package; keep the import
// local so the helper mirrors exactly what the bridge does.
function serializeCertificateBodyCompat(body) {
  const order = [
    "v",
    "kind",
    "hostId",
    "hostName",
    "hostPubKey",
    "deviceId",
    "devicePubKey",
    "bindingId",
    "role",
    "authEpoch",
    "tlsFp",
    "issuedAt",
    "expiresAt",
  ];
  const ordered = {};
  for (const field of order) ordered[field] = body[field];
  return JSON.stringify(ordered);
}

function jsonResponse(status, body) {
  const text = JSON.stringify(body);
  return { status, text, json: body };
}

// ---------------------------------------------------------------------------
// FakeTransport (implements contracts/transport.ts)
// ---------------------------------------------------------------------------

export class FakeTransport {
  constructor() {
    this.kind = "node";
    this.httpRequests = [];
    this.sockets = [];
    this.active = null;
    this.httpHandler = null;
    this.onFrame = null;
    this.onOpenHook = null;
    this.sealer = null;
    this.rawOutbound = [];
    this.openError = null;
  }

  async request(url, expectedSpkiB64, options = {}) {
    this.httpRequests.push({ url, expectedSpkiB64, options });
    if (this.httpHandler === null) throw new TransportError("fake transport has no http handler", false);
    return this.httpHandler(url, expectedSpkiB64, options);
  }

  openSocket(url, expectedSpkiB64, handlers) {
    if (this.openError !== null) throw this.openError;
    const record = { url, expectedSpkiB64, handlers, closed: false };
    this.sockets.push(record);
    this.active = record;
    queueMicrotask(() => {
      if (record.closed) return;
      handlers.onOpen?.();
      this.onOpenHook?.(record);
    });
    return {
      send: (text) => {
        if (record.closed) throw new Error("fake socket is closed");
        this.rawOutbound.push(text);
        let frame = JSON.parse(text);
        if (frame !== null && typeof frame === "object" && frame.t === "seal") {
          if (this.sealer === null) throw new Error("unexpected seal");
          frame = JSON.parse(this.sealer.open(frame));
        }
        this.onFrame?.(frame, record);
      },
      close: (code, reason) => {
        if (record.closed) return;
        record.closed = true;
        record.closeRequested = { code: code ?? 1000, reason: reason ?? "" };
        queueMicrotask(() => handlers.onClose?.(code ?? 1000, reason ?? ""));
      },
    };
  }

  /** server -> client frame on the active socket */
  emit(frame) {
    const record = this.active;
    if (record === null || record.closed) return false;
    const text = this.sealer === null ? JSON.stringify(frame) : this.sealer.seal(JSON.stringify(frame));
    queueMicrotask(() => {
      if (record.closed) return;
      record.handlers.onText(text);
    });
    return true;
  }

  emitError(message) {
    const record = this.active;
    if (record === null || record.closed) return;
    queueMicrotask(() => record.handlers.onError?.(message));
  }

  serverClose(code, reason) {
    const record = this.active;
    if (record === null || record.closed) return;
    record.closed = true;
    queueMicrotask(() => record.handlers.onClose?.(code, reason));
  }
}

// ---------------------------------------------------------------------------
// FakeBridge (mobile/v1 server emulation)
// ---------------------------------------------------------------------------

export async function createFakeBridge(transport, options = {}) {
  const hostIdentity = options.hostIdentity ?? (await generateEd25519Identity());
  const hostId = options.hostId ?? (await deriveHostId(hostIdentity.publicKey));
  const hostPubKey = b64urlEncode(hostIdentity.publicKey);
  const tlsFp = options.tlsFp ?? b64urlEncode(new Uint8Array(32).fill(7));
  const bindingId = options.bindingId ?? "b_" + "1".repeat(32);
  const authEpoch = options.authEpoch ?? 1;
  const certificateExpiresAt = options.certificateExpiresAt ?? nowMs() + 180 * 24 * 60 * 60 * 1000;
  const hostBootId = options.hostBootId ?? "hb_testboot0001";
  const limits = {
    ...DEFAULT_LIMITS,
    pingIntervalMs: 60_000,
    pongTimeoutMs: 60_000,
    reqTimeoutMs: 5_000,
    ...(options.limits ?? {}),
  };
  const caps = options.caps ?? [...BRIDGE_CAPABILITIES];
  const hostName = options.hostName ?? "Test Host";

  const bindingCertificate = await signCertificate(hostIdentity, {
    hostId,
    hostName,
    hostPubKey,
    deviceId: "d_pending",
    devicePubKey: b64urlEncode(new Uint8Array(32)),
    bindingId,
    role: "operator",
    authEpoch,
    tlsFp,
    issuedAt: nowMs() - 60_000,
    expiresAt: certificateExpiresAt,
  });

  const bridge = {
    transport,
    hostIdentity,
    hostId,
    hostName,
    hostPubKey,
    tlsFp,
    bindingId,
    authEpoch,
    hostBootId,
    generation: options.generation ?? 1,
    certificateExpiresAt,
    bindingCertificate,
    limits,
    caps,
    frames: [],
    reqs: [],
    hellos: [],
    pings: [],
    byes: [],
    unknown: [],
    subscriptions: new Map(),
    subCounter: 0,
    pendingItems: options.pendingItems ?? [],
    pendingRevision: options.pendingRevision ?? 0,
    listItems: options.listItems ?? [],
    respondToPing: options.respondToPing !== false,
    helloProofOk: null,
    rejectHello: options.rejectHello ?? null,
    challengeMutator: options.challengeMutator ?? null,
    helloOkMutator: options.helloOkMutator ?? null,
    requestHook: options.requestHook ?? null,
    handlers: new Map(),
    snapshotFactory: options.snapshotFactory ?? null,
    wsUrl: options.wsUrl ?? "wss://127.0.0.1:3780/mobile/v1",
    challengeCount: 0,
    close: null,

    /** The HostBinding the client should use for this fake host. */
    async hostBinding(overrides = {}) {
      const certificate = await signCertificate(hostIdentity, {
        hostId,
        hostName,
        hostPubKey,
        deviceId: overrides.deviceId ?? "d_client",
        devicePubKey: overrides.devicePubKey ?? b64urlEncode(new Uint8Array(32)),
        bindingId,
        role: "operator",
        authEpoch,
        tlsFp,
        issuedAt: nowMs() - 60_000,
        expiresAt: certificateExpiresAt,
      });
      return {
        hostId,
        hostName,
        platform: "test",
        dshVersion: "0.0.0-test",
        bridgeVersion: "0.0.0-test",
        wsUrl: bridge.wsUrl,
        tlsFp,
        hostPubKey,
        bindingId,
        role: "operator",
        authEpoch,
        certificate,
        addedAt: nowMs(),
        lastSeenAt: nowMs(),
        ...overrides,
      };
    },

    on(method, handler) {
      this.handlers.set(method, handler === SILENT ? () => SILENT : handler);
      return this;
    },

    /** (Re)attach this bridge to a transport (used for host switching tests). */
    attach(target) {
      target.onFrame = (frame) => {
        void bridge.handleFrame(frame);
      };
      target.onOpenHook = () => {
        void bridge.sendChallenge();
      };
      return bridge;
    },

    framesOfType(type) {
      return this.frames.filter((frame) => frame.t === type);
    },

    reqsFor(method) {
      return this.reqs.filter((req) => req.method === method);
    },

    async waitFor(predicate, timeoutMs = 5_000, label = "condition") {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const result = predicate();
        if (result !== undefined && result !== false && result !== null) return result;
        await sleep(5);
      }
      throw new Error(
        "timeout waiting for " + label + "; frames=" + JSON.stringify(this.frames.slice(-12)).slice(0, 1200),
      );
    },

    async waitForFrame(type, predicate = () => true, timeoutMs = 5_000) {
      return this.waitFor(() => this.frames.find((frame) => frame.t === type && predicate(frame)), timeoutMs, "frame " + type);
    },

    async waitForReq(method, count = 1, timeoutMs = 5_000) {
      return this.waitFor(() => {
        const matched = this.reqs.filter((req) => req.method === method);
        return matched.length >= count ? matched[count - 1] : undefined;
      }, timeoutMs, "req " + method + " #" + count);
    },

    async waitForSocket(count = 1, timeoutMs = 5_000) {
      return this.waitFor(
        () => (transport.sockets.length >= count ? transport.sockets[count - 1] : undefined),
        timeoutMs,
        "socket #" + count,
      );
    },

    sendChallenge: async () => {
      transport.sealer = null;
      const nonce = b64urlRandom(32);
      let frame = {
        t: "challenge",
        v: PROTOCOL_VERSION,
        hostId,
        hostName,
        hostBootId,
        nonce,
        issuedAt: nowMs(),
        expiresAt: nowMs() + 30_000,
        transport: { kind: "lan" },
        hostProof: { alg: "Ed25519", sig: await signText(hostIdentity.privateKey, hostProofContext(nonce, hostId, "lan")) },
      };
      if (bridge.challengeMutator !== null) frame = await bridge.challengeMutator(frame, { hostIdentity, transport });
      bridge.challengeCount += 1;
      transport.emit(frame);
      return frame;
    },

    sendHelloOk: () => {
      let frame = {
        t: "hello_ok",
        v: PROTOCOL_VERSION,
        hostBootId: bridge.hostBootId,
        generation: bridge.generation,
        host: {
          hostId,
          name: hostName,
          platform: "test",
          dshVersion: "0.0.0-test",
          bridgeVersion: "0.0.0-test",
        },
        binding: {
          bindingId,
          role: "operator",
          authEpoch,
          certificateExpiresAt,
          authMode: "lan-local",
        },
        caps,
        limits,
        time: nowMs(),
      };
      if (bridge.helloOkMutator !== null) frame = bridge.helloOkMutator(frame, { bridge });
      transport.emit(frame);
      return frame;
    },

    sendEvent: (subId, seq, type, data, extra = {}) => {
      const sub = bridge.subscriptions.get(subId);
      const event = { type, seq, time: nowMs(), data, ...extra };
      transport.emit({
        t: "event",
        subId,
        sessionId: sub?.sessionId ?? extra.sessionId ?? "s_unknown",
        seq,
        event,
      });
      return event;
    },

    sendAssistant: (subId, frame) => {
      const sub = bridge.subscriptions.get(subId);
      transport.emit({ t: "assistant", subId, sessionId: sub?.sessionId ?? "s_unknown", frame });
    },

    sendSubEnd: (subId, reason, message) => {
      transport.emit({ t: "sub_end", subId, reason, ...(message === undefined ? {} : { message }) });
    },

    sendApproval: (overrides = {}) => {
      const frame = {
        t: "approval/request",
        pendingId: "p_approval_1",
        sessionId: "s_1",
        agentId: "s_1",
        toolName: "bash",
        callId: "call_1",
        reason: "需要执行 pnpm test",
        createdAt: nowMs(),
        answerable: true,
        ...overrides,
      };
      transport.emit(frame);
      return frame;
    },

    sendQuestion: (overrides = {}) => {
      const frame = {
        t: "question/request",
        pendingId: "p_question_1",
        sessionId: "s_1",
        agentId: "s_1",
        callId: "call_2",
        phase: "open",
        answerPath: "waterfall",
        questions: [{ id: "q1", question: "选哪个？", options: [{ label: "A" }, { label: "B" }] }],
        createdAt: nowMs(),
        answerable: true,
        ...overrides,
      };
      transport.emit(frame);
      return frame;
    },

    sendClosed: (overrides = {}) => {
      const frame = {
        t: "interaction/closed",
        pendingId: "p_approval_1",
        kind: "approval",
        reason: "settled",
        outcome: { value: "allowed-once" },
        outcomeSource: "durable",
        at: nowMs(),
        ...overrides,
      };
      transport.emit(frame);
      return frame;
    },

    sendRevoked: (overrides = {}) => {
      const frame = {
        t: "binding/revoked",
        bindingId,
        authEpoch: authEpoch + 1,
        reason: "binding-revoked",
        at: nowMs(),
        ...overrides,
      };
      transport.emit(frame);
      return frame;
    },

    sendBye: (code, reason) => {
      transport.emit({ t: "bye", code, ...(reason === undefined ? {} : { reason }) });
    },

    sendError: (wire) => {
      transport.emit({ t: "error", error: wire });
    },

    /** Simulate an abrupt network loss (no bye): RST-ish close 1006. */
    drop: (code = 1006, reason = "connection lost") => {
      bridge.close = { code, reason };
      transport.serverClose(code, reason);
    },

    sendPong: (at) => {
      transport.emit({ t: "pong", at, serverTime: nowMs() });
    },

    defaultSnapshot: (args) => {
      if (bridge.snapshotFactory !== null) return bridge.snapshotFactory(args);
      return {
        header: {},
        cursor: 0,
        records: [],
        hasMore: false,
        projections: {},
        ...(options.assistantStream === undefined ? {} : { assistantStream: options.assistantStream }),
      };
    },

    async handleFrame(frame) {
      bridge.frames.push(frame);
      if (frame.t === "hello") {
        bridge.hellos.push(frame);
        await bridge.handleHello(frame);
        return;
      }
      if (frame.t === "e2ee/hello") {
        await bridge.acceptE2ee(frame);
        return;
      }
      if (frame.t === "ping") {
        bridge.pings.push(frame);
        if (bridge.respondToPing) bridge.sendPong(frame.at);
        return;
      }
      if (frame.t === "bye") {
        bridge.byes.push(frame);
        transport.serverClose(frame.code, frame.reason ?? "");
        return;
      }
      if (frame.t === "req") {
        bridge.reqs.push(frame);
        await bridge.handleReq(frame);
        return;
      }
      bridge.unknown.push(frame);
    },

    async handleHello(frame) {
      const expected = options.expectedDevice;
      if (bridge.rejectHello !== null) {
        const { wire, closeCode = 4003 } = bridge.rejectHello;
        bridge.sendError(wire);
        bridge.sendBye(closeCode, wire.code);
        transport.serverClose(closeCode, wire.code);
        return;
      }
      let proofOk = false;
      if (expected !== undefined) {
        try {
          proofOk = await verifyText(
            b64urlDecode(expected.publicKeyB64url),
            authProofContext(frame.nonce, hostId, frame.deviceId, frame.bindingId, frame.authEpoch),
            frame.proof.sig,
          );
        } catch {
          proofOk = false;
        }
      }
      bridge.helloProofOk = proofOk;
      if (expected !== undefined && proofOk !== true) {
        const wire = { code: "auth/bad-proof", message: "hello proof did not verify", retryable: false };
        bridge.sendError(wire);
        bridge.sendBye(4003, "auth-failed");
        transport.serverClose(4003, "auth-failed");
        return;
      }
      bridge.sendHelloOk();
    },

    acceptE2ee: async (frame) => {
      const hello = bridge.hellos.at(-1);
      const expected = options.expectedDevice;
      if (hello === undefined || expected === undefined) {
        bridge.sendBye(4003, "e2ee-unavailable");
        return;
      }
      const context = {
        hostId,
        deviceId: hello.deviceId,
        bindingId: hello.bindingId,
        authEpoch: hello.authEpoch,
        generation: bridge.generation,
        hostBootId: bridge.hostBootId,
      };
      const transcript = e2eeHelloTranscript(context, frame.ek);
      const ok = await verifyText(b64urlDecode(expected.publicKeyB64url), transcript, frame.sig);
      if (!ok) {
        bridge.sendBye(4003, "e2ee-bad-proof");
        return;
      }
      const ephemeral = createE2eeEphemeral();
      const acceptTranscript = e2eeAcceptTranscript(context, frame.ek, ephemeral.publicKey);
      const sig = await signText(hostIdentity.privateKey, acceptTranscript);
      transport.emit({ t: "e2ee/accept", v: 1, ek: ephemeral.publicKey, sig });
      transport.sealer = E2eeSession.open({ role: "host", secretKey: ephemeral.secretKey, remotePublicKey: frame.ek, acceptTranscript });
    },

    async handleReq(frame) {
      const handler = bridge.handlers.get(frame.method);
      try {
        let value;
        if (handler !== undefined) {
          value = await handler(frame.args ?? {}, frame, bridge);
        } else {
          value = await bridge.defaultMethod(frame.method, frame.args ?? {}, frame);
        }
        if (value === SILENT) return;
        if (value !== undefined && value.__raw !== undefined) {
          transport.emit(value.__raw);
          return;
        }
        if (value !== undefined && value.__error !== undefined) {
          transport.emit({ t: "res", id: frame.id, ok: false, error: value.__error });
          return;
        }
        transport.emit({ t: "res", id: frame.id, ok: true, ...(value === undefined ? {} : { value }) });
      } catch (error) {
        transport.emit({
          t: "res",
          id: frame.id,
          ok: false,
          error: { code: "internal/bridge-error", message: String(error?.message ?? error), retryable: false },
        });
      }
    },

    async defaultMethod(method, args) {
      if (bridge.requestHook !== null) {
        const early = await bridge.requestHook(method, args);
        if (early !== undefined) return early;
      }
      switch (method) {
        case "session/list":
          return { items: bridge.listItems };
        case "session/subscribe": {
          bridge.subCounter += 1;
          const subId = "s1_" + bridge.subCounter;
          const snapshot = bridge.defaultSnapshot(args);
          bridge.subscriptions.set(subId, { subId, sessionId: args.sessionId, snapshot });
          return { subId, snapshot };
        }
        case "session/unsubscribe":
          bridge.subscriptions.delete(args.subId);
          return {};
        case "session/history":
          return { records: [], hasMore: false };
        case "session/send":
          return { accepted: true };
        case "session/stop":
          return { accepted: true };
        case "session/create":
          return { sessionId: "s_created" };
        case "pending/list":
          return { revision: bridge.pendingRevision, items: bridge.pendingItems };
        case "approval/respond":
        case "question/respond":
          return { submitted: true, settleState: "submitted", duplicate: false };
        case "host/info":
          return {
            host: { hostId, name: hostName, platform: "test", dshVersion: "0.0.0-test", bridgeVersion: "0.0.0-test" },
            caps,
            limits,
            authEpoch,
          };
        default:
          return { __error: { code: "protocol/unknown-method", message: method, retryable: false } };
      }
    },
  };

  transport.onFrame = (frame) => {
    void bridge.handleFrame(frame);
  };
  transport.onOpenHook = () => {
    void bridge.sendChallenge();
  };
  return bridge;
}
/** Sentinel: registered handler that should not reply. */
export const SILENT = Symbol("silent");

export function silent() {
  return SILENT;
}

export function wireError(code, message = code, retryable = false, details) {
  return { code, message, retryable, ...(details === undefined ? {} : { details }) };
}

// ---------------------------------------------------------------------------
// Pairing fakes
// ---------------------------------------------------------------------------

/**
 * Build a QR URI payload matching docs/shared/protocol.md §3.2.1 / §14.1.
 */
export async function makePairingQr(options) {
  const hostIdentity = options.hostIdentity ?? (await generateEd25519Identity());
  const hostId = options.hostId ?? (await deriveHostId(hostIdentity.publicKey));
  const tlsFp = options.tlsFp ?? b64urlEncode(new Uint8Array(32).fill(9));
  const code = options.code ?? "K7Q2-M4XZ";
  const wsUrl = options.wsUrl ?? "wss://192.168.1.8:3780/mobile/v1";
  const expiresAt = options.expiresAt ?? nowMs() + 60_000;
  const uri = encodePairingUri({
    v: PROTOCOL_VERSION,
    u: wsUrl,
    h: hostId,
    hn: options.hostName ?? "书房 PC",
    hk: b64urlEncode(hostIdentity.publicKey),
    fp: tlsFp,
    c: code,
    exp: expiresAt,
    ...(options.gu === undefined ? {} : { gu: options.gu }),
    ...(options.gp === undefined ? {} : { gp: options.gp }),
  });
  return { uri, hostIdentity, hostId, tlsFp, code, wsUrl, expiresAt, hostPubKey: b64urlEncode(hostIdentity.publicKey) };
}

/**
 * HTTP claim responder for pairWithQr tests: validates the claim proof exactly
 * like the bridge, then returns a host-identity-signed binding certificate.
 */
export function makeClaimResponder(options) {
  const hostIdentity = options.hostIdentity;
  const hostId = options.hostId;
  const hostName = options.hostName ?? "书房 PC";
  const tlsFp = options.tlsFp;
  const bindingId = options.bindingId ?? "b_" + "2".repeat(32);
  const authEpoch = options.authEpoch ?? 1;
  const calls = [];
  const responder = {
    calls,
    async respond(url, pin, requestOptions) {
      const body = JSON.parse(requestOptions.body);
      calls.push({ url, pin, body });
      if (options.failWith !== undefined) {
        return jsonResponse(options.failWith.status, options.failWith.body);
      }
      const devicePubKey = b64urlDecode(body.device.pubKey);
      const proofOk = await verifyText(
        devicePubKey,
        pairClaimContext(body.code, hostId, body.device.deviceId),
        body.claimProof.sig,
      );
      if (!proofOk) {
        return jsonResponse(400, {
          error: { code: "auth/pairing-code-invalid", message: "claim proof did not verify", retryable: false },
        });
      }
      const signer = options.certificateSigner ?? hostIdentity;
      const issuedAt = options.issuedAt ?? nowMs();
      const expiresAt = options.certificateExpiresAt ?? issuedAt + 180 * 24 * 60 * 60 * 1000;
      const certificate = await signCertificate(signer, {
        hostId,
        hostName,
        hostPubKey: b64urlEncode(hostIdentity.publicKey),
        deviceId: body.device.deviceId,
        devicePubKey: body.device.pubKey,
        bindingId,
        role: "operator",
        authEpoch,
        tlsFp,
        issuedAt,
        expiresAt,
      });
      if (options.tamperCertificate !== undefined) options.tamperCertificate(certificate);
      return jsonResponse(200, {
        host: {
          hostId,
          name: hostName,
          platform: "windows",
          dshVersion: "0.2.1-rc.2",
          bridgeVersion: "0.1.0",
        },
        binding: { bindingId, role: "operator", authEpoch },
        certificate,
        endpoints: { wss: options.wsUrl ?? "wss://192.168.1.8:3780/mobile/v1" },
        ...(options.duplicate === true ? { duplicate: true } : {}),
      });
    },
  };
  return responder;
}

/** Install a claim responder as the fake transport HTTP handler. */
export function attachClaimResponder(transport, responder) {
  transport.httpHandler = (url, pin, options) => responder.respond(url, pin, options);
}

export async function makePairingState(options) {
  const qr = await makePairingQr(options);
  const responder = makeClaimResponder({
    hostIdentity: qr.hostIdentity,
    hostId: qr.hostId,
    tlsFp: qr.tlsFp,
    hostName: options?.hostName,
    wsUrl: qr.wsUrl,
    bindingId: options?.bindingId,
  });
  return { qr, responder };
}

// Re-exported so tests do not import the protocol package twice.
export { TlsPinMismatchError, TransportError };

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function textBytes(text) {
  return encoder.encode(text).length;
}
