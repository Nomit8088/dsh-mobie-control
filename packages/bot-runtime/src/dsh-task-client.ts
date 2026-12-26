import { randomBytes, sign } from "node:crypto";
import {
  BotError, b64urlDecode, botTaskProofSigningBytes, checkPlatformWindow, isBotTaskReadMethod, parseBotTaskChallenge,
  parseBotTaskLeaseRequest, platformCanonicalJson, platformExact,
  type BotErrorCode, type BotTaskDirectoryRequest, type BotTaskMethod, type BotTaskOffer,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex, nodeVerifyEd25519, type Ed25519KeyPair } from "./admission.ts";
import type { DshDialer, DshSocket } from "./dsh-transport.ts";
import type { BotPlatformSync } from "./platform-sync.ts";
import {
  agreeBindRefusal, bindRefusalProofSigningBytes, parseBindRefusalAccepted, parseBindRefusalChallenge,
  BIND_REFUSAL_VERSION, type BindChannel,
} from "@dsh-mobile/protocol/task-journal";

export interface DshTaskRequest {
  sync: Pick<BotPlatformSync, "taskDirectory" | "issueTaskLease" | "getTrustedTime">;
  nodeKeyPair: Ed25519KeyPair;
  dial: DshDialer;
  /** Recheck the authenticated private actor, switch revision, command and resource grants. Throw on any change. */
  authorize: () => void;
  canDispatch?: () => boolean;
  signal: AbortSignal;
  request: BotTaskDirectoryRequest & { scopeDigest: string } & (
    { purpose: "discover"; taskId?: never } | { purpose: "task"; taskId: string }
  );
  onDirectory?: (revision: number, caps: readonly BotTaskMethod[]) => void;
  /** Offer schema v3 on this connection. The claim is authenticated by the handshake transcript, never the reply. */
  bindRefusal?: boolean;
  /** Receives the channel negotiated on this exact connection (only after a verified v3 handshake). */
  onBindChannel?: (channel: BindChannel | undefined) => void;
  method: BotTaskMethod;
  args: unknown;
}

/** Bridge errors a read-only method may report verbatim. Everything else stays `dsh/unavailable`. */
const READ_PASSTHROUGH_CODES: ReadonlySet<string> = new Set<BotErrorCode>([
  "file/conflict", "file/not-found", "file/too-large", "file/type-denied", "deliverable/invalid-range", "dsh/target-changed",
  "transport/rate-limited",
]);

/** Read-method error mapping shared by single requests and sessions. `permission/denied` stays as reported. */
function readResponseError(code: unknown): BotError {
  if (code === "permission/denied") return new BotError("permission/denied");
  if (typeof code === "string" && READ_PASSTHROUGH_CODES.has(code)) return new BotError(code as BotErrorCode);
  return new BotError("dsh/unavailable");
}

/** One authenticated `/mobile/bot-v2` channel for a single read-only method. */
export interface DshTaskSession {
  /** Lease end (trusted node time). Renew before it is reached. */
  readonly expiresAt: number;
  readonly closed: boolean;
  /** Send one `req` frame with a fresh id and wait for its `res`. Transport failures close the session. */
  call(args: unknown, signal?: AbortSignal): Promise<unknown>;
  close(): void;
}

/**
 * Open one lease and one authenticated channel for a read-only method (`task/pending`, `task/export/*`) and keep it
 * for several sequential requests. The Bridge rechecks the lease on every frame; the node re-runs the same
 * authorization and trusted-time window checks before and after every call. Write methods never use sessions.
 */
export async function openDshTaskSession(options: Omit<DshTaskRequest, "args">): Promise<DshTaskSession> {
  const { sync, nodeKeyPair, dial, authorize, method } = options;
  if (!isBotTaskReadMethod(method)) throw new BotError("permission/denied");
  const setupSignal = AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]);
  const check = (signal: AbortSignal) => { signal.throwIfAborted(); authorize(); };
  check(setupSignal);
  const { accountId, hostId, grantEpoch, ...scope } = options.request;
  if (scope.purpose !== "task") throw new BotError("permission/denied");
  const target = { accountId, hostId, grantEpoch };
  const directory = (await sync.taskDirectory(target, setupSignal, () => check(setupSignal))).payload;
  check(setupSignal);
  const { tailnetEndpoint, tlsSpkiSha256B64, policyRevision } = directory;
  const request = parseBotTaskLeaseRequest({ ...scope, ...target, tailnetEndpoint, tlsSpkiSha256B64, policyRevision, requestedCaps: [method] });
  if (!request) throw new BotError("permission/denied");
  if (!directory.capabilities.includes(method)) throw new BotError("capability/unavailable");
  options.onDirectory?.(policyRevision, directory.capabilities);
  const lease = await sync.issueTaskLease(request, setupSignal, () => check(setupSignal));
  const { leaseId, purpose, taskId, requestedCaps, scopeDigest, issuedAt, expiresAt, ...binding } = lease.payload;
  const { issuedAt: directoryStart, expiresAt: directoryEnd, ...expected } = directory;
  if (!leaseId || purpose !== request.purpose || taskId !== request.taskId || scopeDigest !== request.scopeDigest
    || requestedCaps.length !== 1 || requestedCaps[0] !== method || binding.nodeKeyFingerprint !== nodeKeyPair.fingerprint
    || platformCanonicalJson(binding) !== platformCanonicalJson(expected)) throw new BotError("dsh/target-changed");
  const current = (signal: AbortSignal) => {
    check(signal);
    const time = sync.getTrustedTime();
    if (!checkPlatformWindow(directoryStart, directoryEnd, time).ok || !checkPlatformWindow(issuedAt, expiresAt, time).ok) {
      throw new BotError("auth/invalid");
    }
  };
  let socket: DshSocket | undefined;
  let closed = false;
  const close = () => { closed = true; socket?.close(); };
  try {
    current(setupSignal);
    socket = await dial({ taskVersion: 2, tailnetEndpoint, tlsSpkiSha256B64 }, options.signal);
    current(setupSignal);
    const offer: BotTaskOffer = { t: "platform/task-offer", schemaVersion: 2, lease, connectionNonce: randomBytes(32).toString("base64url") };
    const text = platformCanonicalJson(offer);
    socket.send(text);
    const challenge = parseBotTaskChallenge(JSON.parse(await socket.next(setupSignal)));
    const digest = nodeSha256Hex(Buffer.from(text));
    if (!challenge || !nodeVerifyEd25519(b64urlDecode(binding.hostPublicKey),
      botTaskProofSigningBytes("host-proof", digest, challenge.nonce), b64urlDecode(challenge.hostProof))) throw new BotError("auth/invalid");
    current(setupSignal);
    const proof = sign(null, botTaskProofSigningBytes("bot-node-proof", digest, challenge.nonce), nodeKeyPair.privateKey);
    socket.send(platformCanonicalJson({ t: "platform/task-hello", schemaVersion: 2, botNodeProof: proof.toString("base64url") }));
    if (!platformExact(JSON.parse(await socket.next(setupSignal)), { t: t => t === "platform/task-accepted", schemaVersion: v => v === 2 })) {
      throw new BotError("dsh/unavailable");
    }
    current(setupSignal);
  } catch (error) {
    close();
    setupSignal.throwIfAborted();
    throw error instanceof BotError ? error : new BotError("dsh/host-offline");
  }
  const open = socket;
  let busy = false;
  return {
    expiresAt: Math.min(expiresAt, directoryEnd),
    get closed() { return closed; },
    close,
    async call(rawArgs, callSignal) {
      if (closed) throw new BotError("dsh/host-offline");
      if (busy) throw new BotError("transport/rate-limited");
      busy = true;
      const signal = AbortSignal.any([options.signal, ...(callSignal ? [callSignal] : []), AbortSignal.timeout(25_000)]);
      try {
        current(signal);
        const id = randomBytes(16).toString("hex");
        const frame = platformCanonicalJson({ t: "req", id, method, args: rawArgs });
        const { args } = JSON.parse(frame);
        if (!args?.scope || nodeSha256Hex(Buffer.from(platformCanonicalJson(args.scope))) !== scopeDigest
          || Object.hasOwn(args, "command") || args.taskId !== taskId) throw new BotError("permission/denied");
        let response: { t?: unknown; id?: unknown; ok?: unknown; value?: unknown; error?: { code?: unknown } };
        try {
          open.send(frame);
          response = JSON.parse(await open.next(signal));
        } catch (error) {
          close();
          signal.throwIfAborted();
          throw error instanceof BotError ? error : new BotError("dsh/host-offline");
        }
        current(signal);
        if (response?.t !== "res" || response.id !== id || typeof response.ok !== "boolean") {
          close();
          throw new BotError("dsh/host-offline");
        }
        if (response.ok && Object.hasOwn(response, "value")) return response.value;
        throw readResponseError(response.error?.code);
      } catch (error) {
        if (error instanceof BotError && error.code === "auth/invalid") close();
        throw error;
      } finally {
        busy = false;
      }
    },
  };
}

/** One lease, one authenticated channel, one RPC. A lost write response never triggers a resend. */
export async function requestDshTask(options: DshTaskRequest): Promise<unknown> {
  if (options.canDispatch?.() === false) throw new BotError("turn/busy");
  const { sync, nodeKeyPair, dial, authorize, method, bindRefusal } = options;
  const readOnly = isBotTaskReadMethod(method);
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]);
  const check = () => { signal.throwIfAborted(); authorize(); };
  check();
  const { accountId, hostId, grantEpoch, ...scope } = options.request;
  const id = randomBytes(16).toString("hex");
  const frame = platformCanonicalJson({ t: "req", id, method, args: options.args });
  const { args } = JSON.parse(frame);
  if (!args?.scope || nodeSha256Hex(Buffer.from(platformCanonicalJson(args.scope))) !== scope.scopeDigest
    || (readOnly
      ? (scope.purpose !== "task" || Object.hasOwn(args, "command") || args.taskId !== scope.taskId)
      : (scope.purpose === "task" ? args.command?.taskId !== scope.taskId : Object.hasOwn(args, "command")))) {
    throw new BotError("permission/denied");
  }
  const target = { accountId, hostId, grantEpoch };
  const directory = (await sync.taskDirectory(target, signal, check)).payload;
  check();
  const { tailnetEndpoint, tlsSpkiSha256B64, policyRevision } = directory;
  const request = parseBotTaskLeaseRequest({ ...scope, ...target, tailnetEndpoint, tlsSpkiSha256B64, policyRevision, requestedCaps: [method] });
  if (!request) throw new BotError("permission/denied");
  if (!directory.capabilities.includes(method)) {
    throw new BotError(readOnly ? "capability/unavailable" : "permission/denied");
  }
  options.onDirectory?.(policyRevision, directory.capabilities);
  const lease = await sync.issueTaskLease(request, signal, check);
  const { leaseId, purpose, taskId, requestedCaps, scopeDigest, issuedAt, expiresAt, ...binding } = lease.payload;
  const { issuedAt: directoryStart, expiresAt: directoryEnd, ...expected } = directory;
  if (!leaseId || purpose !== request.purpose || taskId !== request.taskId || scopeDigest !== request.scopeDigest
    || requestedCaps.length !== 1 || requestedCaps[0] !== method || binding.nodeKeyFingerprint !== nodeKeyPair.fingerprint
    || platformCanonicalJson(binding) !== platformCanonicalJson(expected)) throw new BotError("dsh/target-changed");
  const current = () => {
    check();
    const time = sync.getTrustedTime();
    if (!checkPlatformWindow(directoryStart, directoryEnd, time).ok || !checkPlatformWindow(issuedAt, expiresAt, time).ok) {
      throw new BotError("auth/invalid");
    }
  };
  let socket: DshSocket | undefined;
  let sent = false;
  let channel: BindChannel | undefined;
  try {
    current();
    const open = async (v3: boolean): Promise<{ socket: DshSocket; channel?: BindChannel } | null> => {
      const s = await dial({ taskVersion: 2, tailnetEndpoint, tlsSpkiSha256B64 }, signal);
      try {
        current();
        const connectionNonce = randomBytes(32).toString("base64url");
        const offer = v3
          ? { t: "platform/task-offer", schemaVersion: 3, lease, connectionNonce, bindRefusal: BIND_REFUSAL_VERSION }
          : { t: "platform/task-offer", schemaVersion: 2, lease, connectionNonce } satisfies BotTaskOffer;
        const text = platformCanonicalJson(offer);
        s.send(text);
        const first = JSON.parse(await s.next(signal));
        // An old host rejects schema v3 unparsed and closes. Only that explicit rejection may downgrade this connection.
        if (v3 && platformExact(first, { t: t => t === "platform/bot-rejected", schemaVersion: v => v === 1,
          code: value => value === "protocol/bad-frame" })) {
          s.close();
          return null;
        }
        const challenge = v3 ? parseBindRefusalChallenge(first) : parseBotTaskChallenge(first);
        const digest = nodeSha256Hex(Buffer.from(text));
        const transcript = v3 ? bindRefusalProofSigningBytes : botTaskProofSigningBytes;
        if (!challenge || !nodeVerifyEd25519(b64urlDecode(binding.hostPublicKey),
          transcript("host-proof", digest, challenge.nonce), b64urlDecode(challenge.hostProof))) throw new BotError("auth/invalid");
        current();
        const proof = sign(null, transcript("bot-node-proof", digest, challenge.nonce), nodeKeyPair.privateKey);
        s.send(platformCanonicalJson(v3
          ? { t: "platform/task-hello", schemaVersion: 3, botNodeProof: proof.toString("base64url") }
          : { t: "platform/task-hello", schemaVersion: 2, botNodeProof: proof.toString("base64url") }));
        const accepted = JSON.parse(await s.next(signal));
        const acceptedOk = v3
          ? parseBindRefusalAccepted(accepted) !== null
          : platformExact(accepted, { t: t => t === "platform/task-accepted", schemaVersion: v => v === 2 });
        if (!acceptedOk) throw new BotError("dsh/unavailable");
        current();
        if (!v3) return { socket: s };
        const hostVersion = (challenge as { bindRefusal?: unknown }).bindRefusal;
        const negotiated = agreeBindRefusal({ authenticated: true, version: BIND_REFUSAL_VERSION },
          { authenticated: true, version: hostVersion });
        if (!negotiated) throw new BotError("dsh/unavailable");
        return { socket: s, channel: negotiated };
      } catch (error) {
        s.close();
        throw error;
      }
    };
    const opened = (bindRefusal === true ? await open(true) : null) ?? await open(false);
    if (!opened) throw new BotError("dsh/host-offline");
    socket = opened.socket;
    channel = opened.channel;
    options.onBindChannel?.(channel);
    if (options.canDispatch?.() === false) throw new BotError("turn/busy");
    sent = true;
    socket.send(frame);
    const response = JSON.parse(await socket.next(signal));
    current();
    if (response?.t !== "res" || response.id !== id || typeof response.ok !== "boolean") throw new Error("Invalid task response");
    if (response.ok && Object.hasOwn(response, "value")) return response.value;
    if (!response.ok && response.error?.code === "permission/denied") {
      sent = false;
      throw new BotError("permission/denied");
    }
    // The Bridge refused a part upload for capacity before buffering anything. Keep it apart from a revoked grant.
    // Other methods keep the conservative unknown result.
    if (!response.ok && method === "task/context/put" && response.error?.code === "transport/rate-limited") {
      sent = false;
      throw new BotError("transport/rate-limited");
    }
    if (!response.ok && readOnly) throw readResponseError(response.error?.code);
    throw new BotError("dsh/unavailable");
  } catch (error) {
    if (sent && method !== "task/discover" && method !== "task/status" && !readOnly) {
      throw new BotError("dsh/result-unknown");
    }
    signal.throwIfAborted();
    throw error instanceof BotError ? error : new BotError("dsh/host-offline");
  } finally {
    socket?.close();
  }
}
