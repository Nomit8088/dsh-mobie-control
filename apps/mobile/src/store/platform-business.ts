import { sha256 } from "@noble/hashes/sha2.js";
import {
  b64urlDecode,
  b64urlEncode,
  base64Decode,
  base64Encode,
  checkPlatformTime,
  fromUtf8,
  PLATFORM_BUSINESS_PATH,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  toHex,
  utf8,
  type AccountContextV2,
  type PlatformBusinessBinding,
  type SessionPage,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient, PlatformAccountFailure } from "../agent/platform-account.ts";
import { platformEd25519Verify } from "../agent/platform-verify.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import type { PinnedTransport } from "../contracts/transport.ts";
import { assertBusinessRoute } from "../native/business-route.ts";
import { businessRecord, PlatformBusinessRpc, PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import { connectPlatformBusiness } from "../transport/platform-business.ts";
import { createPlatformScope, platformScopeMatches, type PlatformRuntimeFence, type PlatformScope } from "./platform-scope.ts";

export interface PlatformBindingSubject {
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly accountId: string;
  readonly hostId: string;
  readonly registrationId: string;
  readonly deviceId: string;
  readonly deviceKeyFingerprint: string;
}

/** Only an independently authenticated provider may construct this descriptor. */
export type VerifiedPlatformBinding = Readonly<PlatformBusinessBinding>;

export interface PlatformBusinessSession {
  readonly sessionId: string;
  readonly title?: string;
}

export interface PlatformBusinessState {
  readonly active: (PlatformScope & PlatformRuntimeFence) | null;
  readonly sessions: readonly PlatformBusinessSession[] | null;
  readonly sessionId: string | null;
  readonly history: SessionPage | null;
}

export type PlatformBusinessConnectResult = { ok: true } | PlatformAccountFailure | {
  ok: false;
  error: "binding-unavailable" | "binding-invalid" | "connection-unavailable";
};

interface Options {
  account: Pick<PlatformAccountClient, "getSession" | "getScope" | "getDeviceId" | "getDeviceKeyFingerprint" | "currentGeneration" |
    "bumpConnection" | "getTrust" | "sampleTrustedTime" | "syncTime" | "activate" | "acceptScope" | "getBusinessBinding">;
  platformId: string;
  platformOrigin: string;
  crypto: DeviceCrypto;
  transport: PinnedTransport;
}

interface Active {
  readonly controller: AbortController;
  readonly identity: PlatformScope & PlatformRuntimeFence;
  readonly context: AccountContextV2;
  readonly rpc: PlatformBusinessRpc;
  readonly isCurrent: () => boolean;
  readonly timer: ReturnType<typeof setTimeout>;
}

const emptyState: PlatformBusinessState = { active: null, sessions: null, sessionId: null, history: null };
const unavailable = () => new PlatformBusinessRpcError("authority/unavailable");

function validateBinding(value: VerifiedPlatformBinding, subject: PlatformBindingSubject, now: number): VerifiedPlatformBinding {
  const keys = Object.keys(subject) as (keyof PlatformBindingSubject)[];
  if (!keys.every((key) => value[key] === subject[key]) || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now) {
    throw unavailable();
  }
  createPlatformScope(value);
  const url = assertBusinessRoute(value.socketUrl, "socket");
  if (url.pathname !== PLATFORM_BUSINESS_PATH) throw unavailable();
  const pin = base64Decode(value.tlsSpkiSha256B64);
  const key = b64urlDecode(value.hostPublicKey);
  if (pin.length !== 32 || base64Encode(pin) !== value.tlsSpkiSha256B64
    || key.length !== 32 || b64urlEncode(key) !== value.hostPublicKey
    || toHex(sha256(key)) !== value.hostKeyFingerprint) throw unavailable();
  // The id is derived from the subject tuple, not chosen by the producer: a binding re-issued for
  // another host/account/device cannot keep a previously trusted id.
  if (value.bindingId !== platformBindingIdFromDigest(toHex(sha256(utf8(platformBindingIdInput(subject)))))) {
    throw unavailable();
  }
  return { ...subject, bindingId: value.bindingId, socketUrl: url.href, tlsSpkiSha256B64: value.tlsSpkiSha256B64,
    hostPublicKey: value.hostPublicKey, hostKeyFingerprint: value.hostKeyFingerprint, expiresAt: value.expiresAt };
}

/** Platform view state belongs to one accepted authority and is discarded on retirement. */
export class PlatformBusinessStore {
  private state = emptyState;
  private active: Active | null = null;
  private attempt: AbortController | null = null;
  private listeners = new Set<() => void>();
  private listGeneration = 0;
  private historyGeneration = 0;

  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
  }

  readonly getSnapshot = (): PlatformBusinessState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: PlatformBusinessState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  disconnect(): void {
    const attempt = this.attempt;
    const active = this.active;
    this.attempt = null;
    this.active = null;
    if (active !== null) {
      clearTimeout(active.timer);
      active.rpc.close();
    }
    attempt?.abort();
    if (active?.controller !== attempt) active?.controller.abort();
    if (this.state !== emptyState) this.publish(emptyState);
  }

  async connect(input: { hostId: string; registrationId: string; signal?: AbortSignal }): Promise<PlatformBusinessConnectResult> {
    this.disconnect();
    const { account } = this.options;
    const session = account.getSession();
    if (session === null) return { ok: false, error: "not-logged-in", recoverable: true };
    const controller = new AbortController();
    this.attempt = controller;
    const cancel = () => controller.abort();
    input.signal?.addEventListener("abort", cancel, { once: true });
    if (input.signal?.aborted) cancel();
    const generation = account.bumpConnection();
    const options = this.options;
    const subject: PlatformBindingSubject = Object.freeze({ platformId: options.platformId, platformOrigin: options.platformOrigin,
      accountId: session.accountId, hostId: input.hostId, registrationId: input.registrationId,
      deviceId: session.deviceId, deviceKeyFingerprint: session.deviceKeyFingerprint });
    const isCurrent = () => !controller.signal.aborted
      && (this.attempt === controller || this.active?.controller === controller)
      && platformGenerationMatches(generation, account.currentGeneration())
      && account.getSession()?.loginSessionId === session.loginSessionId
      && account.getSession()?.accountId === subject.accountId
      && account.getDeviceKeyFingerprint() === subject.deviceKeyFingerprint && account.getDeviceId() === subject.deviceId;
    const closed = () => {
      if (this.attempt === controller || this.active?.controller === controller) this.disconnect();
    };
    const failed = { ok: false, error: "connection-unavailable" } as const;
    try {
      if (!isCurrent()) return failed;
      const timeResult = await account.syncTime({ signal: controller.signal });
      if (!timeResult.ok) return timeResult;
      if (!isCurrent()) return failed;
      const time = account.sampleTrustedTime();
      if (!checkPlatformTime(time).ok) return failed;
      // The device proves its own logged-in account to the center and receives the host enrollment;
      // this is the only producer of a binding the store can trust.
      const incoming = await account.getBusinessBinding({
        hostId: input.hostId, registrationId: input.registrationId, signal: controller.signal,
      });
      if (!isCurrent()) return failed;
      if (!incoming.ok) return incoming;
      const bindingTime = account.sampleTrustedTime();
      if (!checkPlatformTime(bindingTime).ok) return failed;
      let binding: VerifiedPlatformBinding;
      try { binding = validateBinding(incoming.value, subject, bindingTime.now); } catch {
        return { ok: false, error: "binding-invalid" };
      }
      const activation = await account.activate({ hostId: subject.hostId, registrationId: subject.registrationId, signal: controller.signal });
      if (!activation.ok) return activation;
      const nonce = b64urlEncode(await options.crypto.randomBytes(32));
      const bindingCurrent = () => {
        if (!isCurrent()) return false;
        const sample = account.sampleTrustedTime();
        return checkPlatformTime(sample).ok && sample.now < binding.expiresAt;
      };
      if (!bindingCurrent()) return failed;
      const accepted = await connectPlatformBusiness({
        transport: options.transport,
        url: binding.socketUrl,
        expectedSpkiB64: binding.tlsSpkiSha256B64,
        handshake: {
          lease: activation.value.signedLease, bindingId: binding.bindingId, connectionNonce: nonce,
          deviceId: subject.deviceId, deviceKeyFingerprint: subject.deviceKeyFingerprint, hostId: subject.hostId,
          hostKeyFingerprint: binding.hostKeyFingerprint, hostPublicKey: binding.hostPublicKey,
          platformId: subject.platformId, origin: subject.platformOrigin, keyset: () => account.getTrust()?.keyset ?? null,
          sign: (message) => options.crypto.signText(fromUtf8(message)), verify: platformEd25519Verify,
          sha256Hex: (bytes) => toHex(sha256(bytes)), time: () => account.sampleTrustedTime(), isCurrent: bindingCurrent,
        },
        signal: controller.signal,
        // Unsolicited frames before durable scope acceptance cannot reach the store.
        onText: (text) => { if (this.active?.controller === controller) this.active.rpc.receive(text); },
        onClosed: closed,
      });
      const expiresAt = Math.min(binding.expiresAt, accepted.lease.expiresAt, accepted.context.policyExpiresAt);
      const authorized = () => bindingCurrent() && account.sampleTrustedTime().now < expiresAt;
      if (!authorized()) return failed;
      const scope = createPlatformScope(accepted.context.scope);
      const committed = await account.acceptScope(scope, { generation, lease: accepted.lease, signal: controller.signal });
      if (!committed.ok) return committed;
      if (!authorized()) return failed;
      const identity = Object.freeze({ ...scope, ...generation });
      const currentScope = () => {
        const current = account.getScope();
        return authorized() && current !== null && platformScopeMatches(scope, current);
      };
      if (!currentScope()) return failed;
      const timer = setTimeout(closed, Math.max(0, expiresAt - account.sampleTrustedTime().now));
      this.active = { controller, identity, context: accepted.context, isCurrent: currentScope, timer,
        rpc: new PlatformBusinessRpc(accepted.socket, currentScope) };
      this.publish({ ...emptyState, active: identity });
      return { ok: true };
    } catch {
      return failed;
    } finally {
      input.signal?.removeEventListener("abort", cancel);
      if (this.attempt === controller) this.attempt = null;
      if (this.active?.controller !== controller) controller.abort();
    }
  }

  private requireActive(expected?: Active): Active {
    const active = this.active;
    if (active === null || (expected !== undefined && active !== expected)) throw unavailable();
    if (!active.isCurrent()) {
      this.disconnect();
      throw unavailable();
    }
    return active;
  }

  private requireSessionRead(): Active {
    const active = this.requireActive();
    if (!active.context.actions.includes("session.read")) throw new PlatformBusinessRpcError("permission/denied");
    return active;
  }

  async listSessions(): Promise<void> {
    const active = this.requireSessionRead();
    const sequence = ++this.listGeneration;
    const response = businessRecord(await active.rpc.request("session/list", {}));
    this.requireActive(active);
    if (!Array.isArray(response?.items)) throw new PlatformBusinessRpcError("protocol/bad-frame");
    const sessions = response.items.map((row: unknown): PlatformBusinessSession => {
      const item = businessRecord(row);
      if (typeof item?.sessionId !== "string" || item.sessionId === "" || item.sessionId.length > 512) {
        throw new PlatformBusinessRpcError("protocol/bad-frame");
      }
      return { sessionId: item.sessionId, ...(typeof item.title === "string" ? { title: item.title } : {}) };
    });
    if (sequence !== this.listGeneration) return;
    const keepSelection = this.state.sessionId !== null && sessions.some(({ sessionId }) => sessionId === this.state.sessionId);
    this.publish({ ...this.state, sessions, ...(keepSelection ? {} : { sessionId: null, history: null }) });
  }

  async openHistory(sessionId: string): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.state.sessions?.some((session) => session.sessionId === sessionId)) throw unavailable();
    const sequence = ++this.historyGeneration;
    this.publish({ ...this.state, sessionId, history: null });
    const result = await active.rpc.request("session/history", { sessionId, throughSeq: Number.MAX_SAFE_INTEGER, maxMessages: 40 });
    this.requireActive(active);
    if (!Array.isArray(result?.records) || typeof result.hasMore !== "boolean" || !result.records.every((record) =>
      record?.type === "event" && typeof record.event?.type === "string" && Number.isSafeInteger(record.event.seq))) {
      throw new PlatformBusinessRpcError("protocol/bad-frame");
    }
    if (sequence === this.historyGeneration && this.state.sessionId === sessionId) this.publish({ ...this.state, history: result });
  }

  async sendMessage(message: string): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId, history } = this.state;
    const text = message.trim();
    if (sessionId === null || history === null || text.length === 0 || text.length > 4000) throw unavailable();
    const requestId = b64urlEncode(await this.options.crypto.randomBytes(16));
    this.requireActive(active);
    if (this.state.sessionId !== sessionId) throw unavailable();
    const result = await active.rpc.request("session/send", { sessionId, requestId, mode: "queue", content: [{ type: "text", text }] });
    this.requireActive(active);
    if (result?.accepted !== true) throw new PlatformBusinessRpcError("protocol/bad-frame");
  }
}
