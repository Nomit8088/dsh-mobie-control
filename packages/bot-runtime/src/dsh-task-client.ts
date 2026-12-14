import { randomBytes, sign } from "node:crypto";
import {
  BotError, b64urlDecode, botTaskProofSigningBytes, checkPlatformWindow, parseBotTaskChallenge,
  parseBotTaskLeaseRequest, platformCanonicalJson, platformExact,
  type BotTaskDirectoryRequest, type BotTaskMethod, type BotTaskOffer,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex, nodeVerifyEd25519, type Ed25519KeyPair } from "./admission.ts";
import type { DshDialer, DshSocket } from "./dsh-transport.ts";
import type { BotPlatformSync } from "./platform-sync.ts";

export interface DshTaskRequest {
  sync: Pick<BotPlatformSync, "taskDirectory" | "issueTaskLease" | "getTrustedTime">;
  nodeKeyPair: Ed25519KeyPair;
  dial: DshDialer;
  /** Recheck the authenticated private actor, switch revision, command and resource grants. Throw on any change. */
  authorize: () => void;
  signal: AbortSignal;
  request: BotTaskDirectoryRequest & { scopeDigest: string } & (
    { purpose: "discover"; taskId?: never } | { purpose: "task"; taskId: string }
  );
  onDirectory?: (revision: number, caps: readonly BotTaskMethod[]) => void;
  method: BotTaskMethod;
  args: unknown;
}

/** One lease, one authenticated channel, one RPC. A lost write response never triggers a resend. */
export async function requestDshTask(options: DshTaskRequest): Promise<unknown> {
  const { sync, nodeKeyPair, dial, authorize, method } = options;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]);
  const check = () => { signal.throwIfAborted(); authorize(); };
  check();
  const { accountId, hostId, grantEpoch, ...scope } = options.request;
  const id = randomBytes(16).toString("hex");
  const frame = platformCanonicalJson({ t: "req", id, method, args: options.args });
  const { args } = JSON.parse(frame);
  if (!args?.scope || nodeSha256Hex(Buffer.from(platformCanonicalJson(args.scope))) !== scope.scopeDigest
    || (scope.purpose === "task" ? args.command?.taskId !== scope.taskId : Object.hasOwn(args, "command"))) {
    throw new BotError("permission/denied");
  }
  const target = { accountId, hostId, grantEpoch };
  const directory = (await sync.taskDirectory(target, signal, check)).payload;
  check();
  const { tailnetEndpoint, tlsSpkiSha256B64, policyRevision } = directory;
  const request = parseBotTaskLeaseRequest({ ...scope, ...target, tailnetEndpoint, tlsSpkiSha256B64, policyRevision, requestedCaps: [method] });
  if (!request || !directory.capabilities.includes(method)) throw new BotError("permission/denied");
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
  try {
    current();
    socket = await dial({ taskVersion: 2, tailnetEndpoint, tlsSpkiSha256B64 }, signal);
    current();
    const offer: BotTaskOffer = { t: "platform/task-offer", schemaVersion: 2, lease, connectionNonce: randomBytes(32).toString("base64url") };
    const text = platformCanonicalJson(offer);
    socket.send(text);
    const challenge = parseBotTaskChallenge(JSON.parse(await socket.next(signal)));
    const digest = nodeSha256Hex(Buffer.from(text));
    if (!challenge || !nodeVerifyEd25519(b64urlDecode(binding.hostPublicKey),
      botTaskProofSigningBytes("host-proof", digest, challenge.nonce), b64urlDecode(challenge.hostProof))) throw new BotError("auth/invalid");
    current();
    const proof = sign(null, botTaskProofSigningBytes("bot-node-proof", digest, challenge.nonce), nodeKeyPair.privateKey);
    socket.send(platformCanonicalJson({ t: "platform/task-hello", schemaVersion: 2, botNodeProof: proof.toString("base64url") }));
    if (!platformExact(JSON.parse(await socket.next(signal)), { t: t => t === "platform/task-accepted", schemaVersion: v => v === 2 })) {
      throw new BotError("dsh/unavailable");
    }
    current();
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
    throw new BotError("dsh/unavailable");
  } catch (error) {
    if (sent && method !== "task/discover" && method !== "task/status") throw new BotError("dsh/result-unknown");
    signal.throwIfAborted();
    throw error instanceof BotError ? error : new BotError("dsh/host-offline");
  } finally {
    socket?.close();
  }
}
