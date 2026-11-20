import { sha256 } from "@noble/hashes/sha2.js";
import {
  b64urlDecode,
  b64urlEncode,
  base64Decode,
  base64Encode,
  CAP_PLATFORM_SESSION_ACCESS,
  CAP_WORKSPACE_LIST,
  DEFAULT_LIMITS,
  checkPlatformTime,
  isPlatformShareTargetList,
  fromUtf8,
  parseNotificationEventFrame,
  parseNotificationSubscribeArgs,
  parseSessionAccessRevokedFrame,
  parseSessionAccessView,
  PLATFORM_BUSINESS_PATH,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  toHex,
  utf8,
  type AccountContextV2,
  type DeliverableTarget,
  type FileListItem,
  type MethodArgsMap,
  type NotificationCursor,
  type PendingItem,
  type PlatformBusinessBinding,
  type QuestionItem,
  type SessionAccessView,
  type SessionPage,
  type SessionRecord,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient, PlatformAccountFailure } from "../agent/platform-account.ts";
import { platformEd25519Verify } from "../agent/platform-verify.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import type { PlatformNotificationDestination } from "../contracts/notifications.ts";
import { platformExceptionCode, type PlatformConnectStage, type PlatformFailureDiagnostics } from "../contracts/platform-diagnostics.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import type { PinnedTransport } from "../contracts/transport.ts";
import { assertBusinessRoute } from "../native/business-route.ts";
import type { PlatformNotificationRuntime } from "../native/platform-notification-runtime.ts";
import { readPreviewBytes } from "../preview/derived-reader.ts";
import { previewMode, renderByteLimit } from "../preview/model.ts";
import { downloadDeliverable } from "../preview/reader.ts";
import { businessRecord, PlatformBusinessRpc, PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import { connectPlatformBusiness } from "../transport/platform-business.ts";
import { createPlatformScope, platformFenceMatches, platformScopeKey, platformScopeMatches, type PlatformRuntimeFence, type PlatformScope } from "./platform-scope.ts";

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
  readonly workspaceId?: string;
}

interface PlatformWorkspace {
  readonly workspaceId: string;
  readonly title: string;
  readonly sessionCount: number;
}

export function visiblePlatformSessions(state: PlatformBusinessState) {
  return state.workspaceId === null ? state.sessions : state.sessions?.filter((row) => row.workspaceId === state.workspaceId) ?? null;
}

export interface PlatformBusinessState {
  readonly active: (PlatformScope & PlatformRuntimeFence) | null;
  readonly workspaces: readonly PlatformWorkspace[] | null;
  readonly workspaceId: string | null;
  readonly sessions: readonly PlatformBusinessSession[] | null;
  readonly sessionId: string | null;
  readonly history: SessionPage | null;
  readonly following: boolean;
  readonly mode: AccountContextV2["mode"] | null;
  readonly canCreate: boolean;
  readonly canFork: boolean;
  readonly caps: readonly string[];
  readonly access: SessionAccessView | null;
  readonly pending: readonly PendingItem[];
  readonly files: readonly FileListItem[] | null;
  readonly preview: { name: string; text: string } | null;
  readonly fileBytes: { name: string; bytes: Uint8Array; mode: "download" | "pdf"; missingFonts?: readonly string[] } | null;
  readonly accessLost: boolean;
}

export type PlatformBusinessConnectResult = { ok: true } | PlatformAccountFailure | (PlatformFailureDiagnostics & {
  ok: false;
  error: "binding-unavailable" | "binding-invalid" | "connection-unavailable";
});

interface Options {
  account: Pick<PlatformAccountClient, "getSession" | "getScope" | "getDeviceId" | "getDeviceKeyFingerprint" | "currentGeneration" |
    "bumpConnection" | "getTrust" | "sampleTrustedTime" | "syncTime" | "activate" | "acceptScope" | "getBusinessBinding">;
  platformId: string;
  platformOrigin: string;
  crypto: DeviceCrypto;
  transport: PinnedTransport;
  notifications?: PlatformNotificationRuntime;
}

interface Active {
  readonly controller: AbortController;
  readonly identity: PlatformScope & PlatformRuntimeFence;
  readonly context: AccountContextV2;
  readonly rpc: PlatformBusinessRpc;
  readonly isCurrent: () => boolean;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly retiredSessions: Set<string>;
  nativeNotificationsReady: boolean;
  pendingSync?: Promise<void>;
  pendingChanges?: Map<string, PendingItem | null>;
  readonly notificationScopeKey: string;
  notificationSync?: Promise<void>;
  notificationCursor?: NotificationCursor;
  follow?: { subId: string; sessionId: string; cursor: number };
  followAttempt?: Promise<void>;
  followOpening?: { sessionId: string; events: Record<string, unknown>[] };
}

const emptySelection = { sessionId: null, history: null, following: false, access: null, files: null, preview: null, fileBytes: null, accessLost: false };

function isSessionRecord(value: unknown): value is SessionRecord {
  const record = businessRecord(value);
  const event = businessRecord(record?.event);
  return record?.type === "event" && typeof event?.type === "string" && Number.isSafeInteger(event.seq) && Number.isSafeInteger(event.time);
}
const emptyState: PlatformBusinessState = {
  ...emptySelection, active: null, workspaces: null, workspaceId: null, sessions: null, mode: null, canCreate: false, canFork: false, caps: [], pending: [],
};
const unavailable = () => new PlatformBusinessRpcError("authority/unavailable");
const lostSession = () => new PlatformBusinessRpcError("resource/not-found");
const denied = () => new PlatformBusinessRpcError("permission/denied");
const badFrame = () => new PlatformBusinessRpcError("protocol/bad-frame");

const pendingKey = (item: Pick<PendingItem, "kind" | "pendingId">) => `${item.kind}:${item.pendingId}`;

function isQuestion(value: unknown): value is QuestionItem {
  const row = businessRecord(value);
  return !!row && typeof row.id === "string" && row.id.length > 0 && typeof row.question === "string"
    && [row.detail, row.header].every((text) => text === undefined || typeof text === "string")
    && [row.multiSelect, row.allowCustom].every((flag) => flag === undefined || typeof flag === "boolean")
    && (row.options === undefined || (Array.isArray(row.options) && row.options.every((value) => {
      const option = businessRecord(value);
      return !!option && typeof option.label === "string" && (option.description === undefined || typeof option.description === "string");
    })));
}

function parsePending(value: unknown): PendingItem | null {
  const row = businessRecord(value);
  if (!row || typeof row.sessionId !== "string" || !row.sessionId || typeof row.pendingId !== "string" || !row.pendingId
    || typeof row.agentId !== "string" || typeof row.answerable !== "boolean" || !Number.isSafeInteger(row.createdAt)
    || (row.expiresAt !== undefined && !Number.isSafeInteger(row.expiresAt))) return null;
  if (row.kind === "approval" && typeof row.toolName === "string" && [row.callId, row.commandText, row.diffText, row.reason, row.displayReason].every((text) => text === undefined || typeof text === "string")) {
    return row as unknown as PendingItem;
  }
  if (row.kind === "question" && typeof row.callId === "string" && (row.phase === "open" || row.phase === "continued")
    && (row.answerPath === "waterfall" || row.answerPath === "answer") && Array.isArray(row.questions) && row.questions.length > 0
    && row.questions.every(isQuestion)) return row as unknown as PendingItem;
  return null;
}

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
  // The platform binding carries the SPKI pin in the standard padded base64 wire form, while the
  // pinned transport (native PinnedTransport.validatePin) takes base64url without padding. Normalize
  // once here: passing the wire form through made the native call reject before it dialed, which the
  // UI could only report as a generic connection failure.
  return { ...subject, bindingId: value.bindingId, socketUrl: url.href, tlsSpkiSha256B64: b64urlEncode(pin),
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
  private currentFile: AbortController | null = null;
  private notificationCheckpoint: { key: string; cursor: NotificationCursor } | null = null;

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
    this.resetFile();
    const attempt = this.attempt;
    const active = this.active;
    this.attempt = null;
    this.active = null;
    if (active !== null) {
      clearTimeout(active.timer);
      active.rpc.close();
      void this.options.notifications?.unbindScope(active.identity, active.identity).catch(() => {});
    }
    attempt?.abort();
    if (active?.controller !== attempt) active?.controller.abort();
    if (this.state !== emptyState) this.publish(emptyState);
  }

  async connect(input: { hostId: string; registrationId: string; signal?: AbortSignal },
    expected?: { scope: PlatformScope; isCurrent: () => boolean }): Promise<PlatformBusinessConnectResult> {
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
      && (this.active?.controller === controller || (expected?.isCurrent() ?? true))
      && platformGenerationMatches(generation, account.currentGeneration())
      && account.getSession()?.loginSessionId === session.loginSessionId
      && account.getSession()?.accountId === subject.accountId
      && account.getDeviceKeyFingerprint() === subject.deviceKeyFingerprint && account.getDeviceId() === subject.deviceId;
    const closed = () => {
      if (this.attempt === controller || this.active?.controller === controller) this.disconnect();
    };
    let stage: PlatformConnectStage = "syncTime";
    const failed = (code: string) => ({ ok: false, error: "connection-unavailable", stage, code } as const);
    try {
      if (!isCurrent()) return failed("stale-generation");
      const timeResult = await account.syncTime({ signal: controller.signal });
      if (!timeResult.ok) return { ...timeResult, stage };
      if (!isCurrent()) return failed("stale-generation");
      const time = account.sampleTrustedTime();
      if (!checkPlatformTime(time).ok) return failed("time-untrusted");
      // The device proves its own logged-in account to the center and receives the host enrollment;
      // this is the only producer of a binding the store can trust.
      stage = "binding";
      const incoming = await account.getBusinessBinding({
        hostId: input.hostId, registrationId: input.registrationId, signal: controller.signal,
      });
      if (!isCurrent()) return failed("stale-generation");
      if (!incoming.ok) return { ...incoming, stage };
      const bindingTime = account.sampleTrustedTime();
      if (!checkPlatformTime(bindingTime).ok) return failed("time-untrusted");
      let binding: VerifiedPlatformBinding;
      try { binding = validateBinding(incoming.value, subject, bindingTime.now); } catch {
        return { ok: false, error: "binding-invalid", stage };
      }
      stage = "activate";
      const activation = await account.activate({ hostId: subject.hostId, registrationId: subject.registrationId, signal: controller.signal });
      if (!activation.ok) return { ...activation, stage };
      stage = "ws";
      const nonce = b64urlEncode(await options.crypto.randomBytes(32));
      const bindingCurrent = () => {
        if (!isCurrent()) return false;
        const sample = account.sampleTrustedTime();
        return checkPlatformTime(sample).ok && sample.now < binding.expiresAt;
      };
      if (!bindingCurrent()) return failed("stale-generation");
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
      if (!authorized()) return failed("stale-generation");
      stage = "acceptScope";
      const scope = createPlatformScope(accepted.context.scope);
      if (expected && !platformScopeMatches(scope, expected.scope)) return failed("stale-generation");
      const committed = await account.acceptScope(scope, { generation, lease: accepted.lease, signal: controller.signal });
      if (!committed.ok) return { ...committed, stage };
      if (!authorized()) return failed("stale-generation");
      const identity = Object.freeze({ ...scope, ...generation });
      const currentScope = () => {
        const current = account.getScope();
        return authorized() && current !== null && platformScopeMatches(scope, current);
      };
      if (!currentScope()) return failed("stale-generation");
      const timer = setTimeout(closed, Math.max(0, expiresAt - account.sampleTrustedTime().now));
      const notificationScopeKey = JSON.stringify([platformScopeKey(scope), session.loginSessionId, subject.deviceKeyFingerprint]);
      const checkpoint = this.notificationCheckpoint;
      const notificationCursor = checkpoint?.key === notificationScopeKey ? checkpoint.cursor : undefined;
      if (notificationCursor === undefined) this.notificationCheckpoint = null;
      this.active = { controller, identity, context: accepted.context, isCurrent: currentScope, timer,
        retiredSessions: new Set(), nativeNotificationsReady: false, notificationScopeKey, notificationCursor,
        rpc: new PlatformBusinessRpc(accepted.socket, currentScope, (frame) => {
          const active = this.active;
          if (active?.controller === controller) this.receivePush(active, frame);
        }) };
      this.publish({ ...emptyState, active: identity, mode: accepted.context.mode });
      return { ok: true };
    } catch (error) {
      return failed(platformExceptionCode(error) ?? "connection-unavailable");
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

  private hasSession(active: Active, sessionId: string): boolean {
    return this.active === active && active.isCurrent() && !active.retiredSessions.has(sessionId)
      && this.state.sessions?.some((session) => session.sessionId === sessionId) === true;
  }

  private selection(active: Active, sessionId: string, select = true) {
    const generation = this.historyGeneration;
    const isCurrent = () => this.hasSession(active, sessionId)
      && (!select || (this.state.sessionId === sessionId && this.historyGeneration === generation));
    const check = () => {
      this.requireActive(active);
      if (!isCurrent()) throw lostSession();
    };
    check();
    return {
      check,
      request: { sessionId, isCurrent },
      settle: async <T>(result: Promise<T>, sessionScopedNotFound = false) => {
        try {
          return await result;
        } catch (error) {
          if (sessionScopedNotFound && error instanceof PlatformBusinessRpcError && error.code === "resource/not-found"
            && isCurrent()) this.retireSession(active, sessionId);
          throw error;
        }
      },
    };
  }

  private retireSession(active: Active, sessionId: string): void {
    if (this.active !== active || active.retiredSessions.has(sessionId)) return;
    active.retiredSessions.add(sessionId);
    active.rpc.retireSession(sessionId);
    const selected = this.state.sessionId === sessionId;
    if (selected) {
      ++this.historyGeneration;
      this.resetFile();
      this.dropFollow(active);
    }
    this.publish({ ...this.state, ...(selected ? { ...emptySelection, accessLost: true } : {}),
      sessions: this.state.sessions?.filter((session) => session.sessionId !== sessionId) ?? null,
      pending: this.state.pending.filter((item) => item.sessionId !== sessionId) });
    if (this.options.notifications) {
      void this.options.notifications.retireSession(active.identity, active.identity, sessionId).catch(() => {
        // The in-memory scope is already fenced. Stop producing native actions if persistence failed.
        active.nativeNotificationsReady = false;
      });
    }
  }

  private receivePush(active: Active, frame: Record<string, unknown>): void {
    if (!active.isCurrent()) return;
    const revoke = parseSessionAccessRevokedFrame(frame);
    if (revoke !== null) {
      this.retireSession(active, revoke.sessionId);
      return;
    }
    if (frame.t === "event" || frame.t === "sub_end") {
      const follow = active.follow;
      if (follow === undefined) {
        const opening = active.followOpening;
        if (opening && this.state.sessionId === opening.sessionId && this.hasSession(active, opening.sessionId)
          && (frame.t === "sub_end" || frame.sessionId === opening.sessionId) && opening.events.length < 64) opening.events.push(frame);
        return;
      }
      if (frame.subId !== follow.subId || this.state.sessionId !== follow.sessionId || !this.hasSession(active, follow.sessionId)) return;
      if (frame.t === "sub_end") {
        active.follow = undefined;
        this.publish({ ...this.state, following: false });
      } else {
        const record = { type: "event", event: frame.event, ...(frame.truncated === true ? { truncated: true } : {}) };
        if (frame.sessionId !== follow.sessionId || !isSessionRecord(record) || frame.seq !== record.event.seq || record.event.seq <= follow.cursor) return;
        const records = [...(this.state.history?.records ?? []), record];
        follow.cursor = record.event.seq;
        this.publish({ ...this.state, history: { records: records.slice(-500), hasMore: records.length > 500 || this.state.history?.hasMore === true } });
      }
      return;
    }
    if (frame.t === "approval/request" || frame.t === "question/request") {
      const pending = parsePending({ ...frame, kind: frame.t === "approval/request" ? "approval" : "question" });
      if (pending !== null && this.hasSession(active, pending.sessionId)) this.updatePending(active, pendingKey(pending), pending);
      return;
    }
    if (frame.t === "interaction/closed" && (frame.kind === "approval" || frame.kind === "question") && typeof frame.pendingId === "string") {
      this.updatePending(active, pendingKey({ kind: frame.kind, pendingId: frame.pendingId }), null);
      return;
    }
    if (frame.t === "notification/event" && this.state.caps.includes("notification/subscribe")) this.recordNotification(active, frame);
  }

  private updatePending(active: Active, key: string, item: PendingItem | null): void {
    active.pendingChanges?.set(key, item);
    const pending = this.state.pending.filter((row) => pendingKey(row) !== key);
    if (item !== null) pending.push(item);
    if (item !== null || pending.length !== this.state.pending.length) this.publish({ ...this.state, pending });
  }

  private advanceNotificationCursor(active: Active, cursor: NotificationCursor): boolean {
    const old = active.notificationCursor;
    if (old?.hostBootId === cursor.hostBootId && old.seq >= cursor.seq) return false;
    active.notificationCursor = cursor;
    this.notificationCheckpoint = { key: active.notificationScopeKey, cursor };
    return true;
  }

  private recordNotification(active: Active, value: unknown, alert = true): void {
    try {
      const { event } = parseNotificationEventFrame(value);
      if (!this.hasSession(active, event.sessionId) || !this.advanceNotificationCursor(active, event.cursor)) return;
      if (active.nativeNotificationsReady && this.options.notifications) {
        void this.saveNotification(active, event, alert).catch(() => {});
      }
    } catch { /* Ignore malformed notification events. */ }
  }

  private async saveNotification(active: Active, event: ReturnType<typeof parseNotificationEventFrame>["event"], alert: boolean): Promise<void> {
    const guard = this.selection(active, event.sessionId, false);
    let accessRevision: number | undefined;
    if (alert && active.context.mode === "shared") {
      if (!this.state.caps.includes(CAP_PLATFORM_SESSION_ACCESS)) alert = false;
      else {
        const result = await guard.settle(active.rpc.request("session/access/get", { sessionId: event.sessionId }, guard.request), true);
        guard.check();
        accessRevision = this.accessView(active, event.sessionId, result).accessRevision;
      }
    }
    guard.check();
    await this.options.notifications?.record({ recordId: event.id, kind: event.kind, sessionId: event.sessionId, accessRevision,
      scopeKey: platformScopeKey(active.identity), actionIds: [], createdAt: Date.now(), expiresAt: Date.now() + 15 * 60_000,
    }, active.identity, active.identity, alert);
  }

  async loadCapabilities(): Promise<void> {
    const active = this.requireActive();
    const info = businessRecord(await active.rpc.request("host/info", {}));
    this.requireActive(active);
    if (!Array.isArray(info?.caps) || !info.caps.every((cap) => typeof cap === "string")) throw badFrame();
    const caps = Array.from(new Set<string>(info.caps));
    this.publish({ ...this.state, caps,
      canCreate: active.context.actions.includes("session.create") && caps.includes("session/create"),
      canFork: active.context.actions.includes("session.fork") && caps.includes("session/fork"),
      ...(!caps.includes(CAP_WORKSPACE_LIST) && { workspaces: null, workspaceId: null }),
    });
  }

  async subscribeNotifications(): Promise<void> {
    const active = this.requireSessionRead();
    const notifications = this.options.notifications;
    if (!this.state.caps.includes("notification/subscribe") || !notifications) return;
    if (active.notificationSync) return active.notificationSync;
    active.notificationSync = (async () => {
      active.nativeNotificationsReady = await notifications.bindScope(active.identity, active.identity);
      this.requireActive(active);
      if (!active.nativeNotificationsReady) return;
      const cursor = active.notificationCursor;
      const response = await active.rpc.request("notification/subscribe", cursor ? { cursor } : {});
      this.requireActive(active);
      if (!Array.isArray(response?.events)) throw badFrame();
      const checkpoint = parseNotificationSubscribeArgs({ cursor: response.cursor }).cursor;
      for (const event of response.events) {
        if (checkpoint && (event?.cursor?.hostBootId !== checkpoint.hostBootId || event.cursor.seq > checkpoint.seq)) continue;
        if (active.notificationCursor !== cursor && checkpoint && active.notificationCursor?.hostBootId !== checkpoint.hostBootId) continue;
        this.recordNotification(active, { t: "notification/event", event }, false);
      }
      if (checkpoint && (!active.notificationCursor || active.notificationCursor.hostBootId === checkpoint.hostBootId
        || active.notificationCursor === cursor)) this.advanceNotificationCursor(active, checkpoint);
    })().finally(() => { active.notificationSync = undefined; });
    return active.notificationSync;
  }

  async listSessions(): Promise<void> {
    const active = this.requireSessionRead();
    const sequence = ++this.listGeneration;
    const [response, registry] = await Promise.all([
      this.state.caps.includes("session/list") ? active.rpc.request("session/list", {}) : null,
      this.state.caps.includes(CAP_WORKSPACE_LIST) ? active.rpc.request(CAP_WORKSPACE_LIST, {}) : null,
    ]);
    this.requireActive(active);
    if (sequence !== this.listGeneration) return;
    if ((this.state.caps.includes("session/list") && !Array.isArray(response?.items)) ||
      (this.state.caps.includes(CAP_WORKSPACE_LIST) && !Array.isArray(registry?.items))) throw badFrame();
    const workspaces: PlatformWorkspace[] | null = registry?.items.map((row: unknown) => {
      const item = businessRecord(row);
      if (typeof item?.workspaceId !== "string" || !item.workspaceId || typeof item.title !== "string" ||
        typeof item.sessionCount !== "number" || !Number.isSafeInteger(item.sessionCount) || item.sessionCount < 0) throw badFrame();
      return { workspaceId: item.workspaceId, title: item.title, sessionCount: item.sessionCount };
    }) ?? null;
    const sessions: PlatformBusinessSession[] | null = response?.items.map((row: unknown): PlatformBusinessSession => {
      const item = businessRecord(row);
      if (typeof item?.sessionId !== "string" || item.sessionId === "" || item.sessionId.length > 512) throw badFrame();
      return { sessionId: item.sessionId, ...(typeof item.title === "string" && { title: item.title }),
        ...(typeof item.workspaceId === "string" && { workspaceId: item.workspaceId }) };
    }).filter(({ sessionId }: PlatformBusinessSession) => !active.retiredSessions.has(sessionId)) ?? null;
    const currentIds = new Set(sessions?.map(({ sessionId }) => sessionId));
    const workspaceId = workspaces?.some((row) => row.workspaceId === this.state.workspaceId) ? this.state.workspaceId : null;
    const selected = this.state.sessionId;
    if (selected !== null && !sessions?.some((row) => row.sessionId === selected && (workspaceId === null || row.workspaceId === workspaceId))) this.closeSelection();
    this.publish({ ...this.state, sessions, workspaceId, workspaces, pending: this.state.pending.filter((item) => currentIds.has(item.sessionId)) });
  }

  selectWorkspace(workspaceId: string | null): void {
    this.requireSessionRead();
    if (workspaceId !== null && !this.state.workspaces?.some((row) => row.workspaceId === workspaceId)) throw denied();
    if (workspaceId === this.state.workspaceId) return;
    this.closeSelection();
    this.publish({ ...this.state, workspaceId });
  }

  private dropFollow(active: Active, subId = active.follow?.subId): void {
    if (subId === active.follow?.subId) active.follow = undefined;
    if (subId && this.active === active && active.isCurrent()) {
      void active.rpc.request("session/unsubscribe", { subId }).catch(() => {});
    }
  }

  closeSelection(): void {
    ++this.historyGeneration;
    this.resetFile();
    if (this.active) this.dropFollow(this.active);
    this.publish({ ...this.state, ...emptySelection });
  }

  async openHistory(sessionId: string, isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.hasSession(active, sessionId)) throw lostSession();
    if (!this.state.caps.includes("session/subscribe") && !this.state.caps.includes("session/history")) throw denied();
    const workspaceId = this.state.workspaceId;
    if (workspaceId !== null && !this.state.sessions?.some((row) => row.sessionId === sessionId && row.workspaceId === workspaceId)) {
      this.publish({ ...this.state, workspaceId: null });
    }
    ++this.historyGeneration;
    this.resetFile();
    this.dropFollow(active);
    this.publish({ ...this.state, ...emptySelection, sessionId });
    if (this.state.caps.includes("session/subscribe")) await this.followSession(isCurrent);
    else await this.refreshHistory(isCurrent);
  }

  async followSession(isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    const guard = this.selection(active, sessionId);
    const currentAttempt = active.followAttempt;
    if (currentAttempt) {
      try { await currentAttempt; } catch { /* The prior session may have closed. */ }
      guard.check();
      if (!isCurrent()) throw lostSession();
      if (active.follow?.sessionId === sessionId) return;
      return this.followSession(isCurrent);
    }
    this.dropFollow(active);
    if (this.state.following) this.publish({ ...this.state, following: false });
    const opening = { sessionId, events: [] as Record<string, unknown>[] };
    active.followOpening = opening;
    active.followAttempt = (async () => {
      // An obsolete successful subscribe still needs to release its host subscription.
      const response = await guard.settle(active.rpc.request("session/subscribe", { sessionId, assistantStream: false, maxMessages: 40 }), true);
      const subId = typeof response?.subId === "string" && response.subId.length > 0 ? response.subId : undefined;
      try {
        guard.check();
        if (!isCurrent()) throw lostSession();
        const { snapshot } = response;
        if (!subId || !snapshot || !Number.isSafeInteger(snapshot.cursor) || snapshot.cursor < 0
          || typeof snapshot.hasMore !== "boolean" || !Array.isArray(snapshot.records)
          || !snapshot.records.every((record) => isSessionRecord(record) && record.event.seq <= snapshot.cursor)) throw badFrame();
        active.follow = { subId, sessionId, cursor: snapshot.cursor };
        active.followOpening = undefined;
        this.publish({ ...this.state, following: true, history: { records: snapshot.records, hasMore: snapshot.hasMore } });
        for (const frame of opening.events) this.receivePush(active, frame);
      } catch (error) {
        if (subId) this.dropFollow(active, subId);
        throw error;
      }
    })().finally(() => { active.followOpening = undefined; active.followAttempt = undefined; });
    return active.followAttempt;
  }

  async refreshHistory(isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("session/history", { sessionId, throughSeq: Number.MAX_SAFE_INTEGER, maxMessages: 40 }, guard.request), true);
    guard.check();
    if (!isCurrent()) throw lostSession();
    if (!Array.isArray(result?.records) || typeof result.hasMore !== "boolean" || !result.records.every(isSessionRecord)) throw badFrame();
    this.publish({ ...this.state, history: result });
  }

  private async operationId(): Promise<string> {
    const bytes = await this.options.crypto.randomBytes(16);
    if (bytes.length !== 16) throw new PlatformBusinessRpcError("operation/unknown");
    return "bop_" + b64urlEncode(bytes);
  }

  private accessView(active: Active, sessionId: string, value: unknown): SessionAccessView {
    const access = parseSessionAccessView(value);
    const accountId = active.identity.accountId;
    if (access === null || access.sessionId !== sessionId || (access.canManageSharing &&
      (active.context.mode !== "shared" || access.ownerAccountId !== accountId || !active.context.actions.includes("session.share")))) throw badFrame();
    return access;
  }

  async openFromNotification(target: PlatformNotificationDestination, isCurrent: () => boolean): Promise<PlatformBusinessState["active"] | undefined> {
    const { account } = this.options;
    const stillCurrent = () => {
      const scope = account.getScope();
      return isCurrent() && Date.now() < target.expiresAt && scope !== null && platformScopeMatches(scope, target.scope);
    };
    let attempt: { active: Active; selection: number } | undefined;
    try {
      if (!stillCurrent() || this.attempt !== null) return;
      const startingSelection = this.historyGeneration;
      if (this.active === null) {
        // Never let an old action from this running process bind to a newer connection.
        if (target.fence.bootId === account.currentGeneration().bootId) return;
        const connection = await this.connect({ hostId: target.scope.hostId, registrationId: target.scope.registrationId },
          { scope: target.scope, isCurrent: stillCurrent });
        if (!connection.ok || !stillCurrent()) return;
      } else if (!platformFenceMatches(this.active.identity, { ...target.scope, ...target.fence })) return;
      const active = this.requireSessionRead();
      if (!platformScopeMatches(active.identity, target.scope) || active.retiredSessions.has(target.sessionId)) return;
      if (this.state.caps.length === 0) await this.loadCapabilities();
      if (!stillCurrent() || this.historyGeneration !== startingSelection) return;
      if (this.state.sessions === null) await this.listSessions();
      if (!stillCurrent() || this.historyGeneration !== startingSelection || !this.hasSession(active, target.sessionId)) return;
      if (active.context.mode === "shared") {
        if (target.accessRevision === undefined) return;
        const guard = this.selection(active, target.sessionId, false);
        const response = await guard.settle(active.rpc.request("session/access/get", { sessionId: target.sessionId }, guard.request), true);
        guard.check();
        if (!stillCurrent() || this.historyGeneration !== startingSelection || this.accessView(active, target.sessionId, response).accessRevision !== target.accessRevision) return;
      }
      attempt = { active, selection: this.historyGeneration + 1 };
      await this.openHistory(target.sessionId, stillCurrent);
      if (stillCurrent() && this.hasSession(active, target.sessionId) && this.historyGeneration === attempt.selection
        && this.state.sessionId === target.sessionId) {
        attempt = undefined;
        return active.identity;
      }
    } catch {
      // Denied, stale and unreachable targets cannot open a session.
    } finally {
      if (attempt && this.active === attempt.active && this.historyGeneration === attempt.selection) this.closeSelection();
    }
  }

  async getSessionAccess(): Promise<SessionAccessView> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes(CAP_PLATFORM_SESSION_ACCESS)) throw denied();
    const guard = this.selection(active, sessionId);
    const response = await guard.settle(active.rpc.request("session/access/get", { sessionId }, guard.request), true);
    guard.check();
    const access = this.accessView(active, sessionId, response);
    if (this.state.access === null || this.state.access.accessRevision <= access.accessRevision) {
      this.publish({ ...this.state, access });
    }
    return access;
  }

  async setSessionAccess(sharedWith: string[], expectedRevision: number): Promise<SessionAccessView> {
    const active = this.requireSessionRead();
    const { access, sessionId } = this.state;
    if (sessionId === null || access?.canManageSharing !== true || !this.state.caps.includes(CAP_PLATFORM_SESSION_ACCESS)) throw denied();
    if (access.accessRevision !== expectedRevision) throw new PlatformBusinessRpcError("revision/conflict");
    if (!isPlatformShareTargetList(sharedWith) || sharedWith.includes(access.ownerAccountId)) throw new PlatformBusinessRpcError("request/invalid");
    const guard = this.selection(active, sessionId);
    const desired = [...sharedWith];
    const operationId = await this.operationId();
    guard.check();
    if (this.state.access?.accessRevision !== expectedRevision) throw new PlatformBusinessRpcError("revision/conflict");
    const response = await guard.settle(active.rpc.request("session/access/set", {
      sessionId, sharedWith: desired, expectedRevision, operationId,
    }, guard.request), true);
    guard.check();
    const result = this.accessView(active, sessionId, response);
    if (result.accessRevision < expectedRevision || [...result.sharedWith].sort().join("\n") !== desired.sort().join("\n")) throw badFrame();
    if (this.state.access === null || this.state.access.accessRevision <= result.accessRevision) {
      this.publish({ ...this.state, access: result });
    }
    return result;
  }

  async createSession(): Promise<string> {
    const active = this.requireActive();
    const { workspaceId } = this.state;
    const selection = this.historyGeneration;
    const check = () => {
      this.requireActive(active);
      if (!this.state.canCreate || this.historyGeneration !== selection || this.state.workspaceId !== workspaceId ||
        (this.state.caps.includes(CAP_WORKSPACE_LIST) && this.state.workspaces === null)) throw denied();
    };
    check();
    const operationId = await this.operationId();
    check();
    const result = await active.rpc.request("session/create", { ...(workspaceId === null ? { allowUngrouped: true } : { workspaceId }), operationId });
    this.requireActive(active);
    if (typeof result?.sessionId !== "string" || result.sessionId === "") throw badFrame();
    return result.sessionId;
  }

  async sendFirstMessage(message: string): Promise<void> {
    const active = this.requireSessionRead();
    const { workspaceId, caps } = this.state;
    if (!caps.includes("session/send") || !caps.includes("session/list") ||
      !(caps.includes("session/history") || caps.includes("session/subscribe")) || !message.trim() || message.trim().length > 4000) throw denied();
    const generation = this.historyGeneration;
    const id = await this.createSession();
    this.requireActive(active);
    await this.listSessions();
    this.requireActive(active);
    if (this.historyGeneration !== generation || this.state.workspaceId !== workspaceId ||
      !visiblePlatformSessions(this.state)?.some((row) => row.sessionId === id)) throw lostSession();
    await this.openHistory(id);
    this.requireActive(active);
    if (this.historyGeneration !== generation + 1 || this.state.sessionId !== id) throw lostSession();
    await this.sendMessage(message);
  }

  async forkSession(sessionId: string): Promise<string> {
    const active = this.requireSessionRead();
    if (!this.state.canFork) throw denied();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/fork", { sessionId, operationId }, guard.request), true);
    guard.check();
    if (typeof result?.sessionId !== "string" || result.sessionId === "" || result.sessionId === sessionId) throw badFrame();
    return result.sessionId;
  }

  async sendMessage(message: string): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId, history } = this.state;
    const text = message.trim();
    if (!this.state.caps.includes("session/send")) throw denied();
    if (sessionId === null || history === null || text.length === 0 || text.length > 4000) throw unavailable();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/send", {
      sessionId, operationId, requestId: operationId.slice(4), mode: "queue", content: [{ type: "text", text }],
    }, guard.request), true);
    guard.check();
    if (result?.accepted !== true) throw badFrame();
  }

  async stopSession(): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("session/stop")) throw denied();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/stop", { sessionId, operationId }, guard.request), true);
    guard.check();
    if (result?.accepted !== true) throw badFrame();
  }

  async refreshPending(): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("pending/list")) return;
    if (active.pendingSync) return active.pendingSync;
    const changes = new Map<string, PendingItem | null>();
    active.pendingChanges = changes;
    active.pendingSync = active.rpc.request("pending/list", {}).then((result) => {
      this.requireActive(active);
      if (!Array.isArray(result?.items)) throw badFrame();
      const pending = new Map<string, PendingItem>();
      for (const value of result.items) {
        const item = parsePending(value);
        if (item !== null) pending.set(pendingKey(item), item);
      }
      // Frames observed during the round trip take precedence over the older snapshot.
      for (const [key, item] of changes) {
        if (item === null) pending.delete(key);
        else pending.set(key, item);
      }
      this.publish({ ...this.state, pending: [...pending.values()].filter((item) => this.hasSession(active, item.sessionId)) });
    }).finally(() => {
      active.pendingChanges = undefined;
      active.pendingSync = undefined;
    });
    return active.pendingSync;
  }

  async respondPending(sessionId: string, pendingId: string, answer:
    | { kind: "approval"; value: MethodArgsMap["approval/respond"]["value"] }
    | { kind: "question"; answers: MethodArgsMap["question/respond"]["answers"] }): Promise<void> {
    const active = this.requireSessionRead();
    const guard = this.selection(active, sessionId);
    const pending = this.state.pending.find((item) => item.sessionId === sessionId && item.pendingId === pendingId && item.kind === answer.kind);
    const canRespond = () => pending?.answerable === true && this.state.pending.includes(pending)
      && (pending.expiresAt === undefined || pending.expiresAt > this.options.account.sampleTrustedTime().now);
    if (!canRespond()) throw denied();
    const operationId = await this.operationId();
    guard.check();
    if (!canRespond()) throw denied();
    const response = await guard.settle(answer.kind === "approval"
      ? active.rpc.request("approval/respond", { sessionId, pendingId, value: answer.value, operationId }, guard.request)
      : active.rpc.request("question/respond", { sessionId, pendingId, answers: answer.answers, operationId }, guard.request));
    guard.check();
    if (response?.submitted !== true) throw badFrame();
    if (pending !== undefined && this.state.pending.includes(pending)) this.updatePending(active, pendingKey(pending), null);
  }

  private resetFile(): void {
    this.currentFile?.abort();
    this.currentFile = null;
  }

  closeFile(): void {
    this.resetFile();
    if (this.state.preview || this.state.fileBytes) this.publish({ ...this.state, preview: null, fileBytes: null });
  }

  private fileRequest(target: DeliverableTarget) {
    const active = this.requireSessionRead();
    const { sessionId, files } = this.state;
    const item = files?.find(({ seq, index }) => target.seq === seq && target.index === index);
    if (sessionId === null || !this.state.caps.includes("file") || !item || item.absent || !item.inWorkspace) throw denied();
    const guard = this.selection(active, sessionId);
    this.closeFile();
    const controller = new AbortController();
    this.currentFile = controller;
    const isCurrent = () => !controller.signal.aborted && this.currentFile === controller && guard.request.isCurrent();
    const check = () => { guard.check(); if (!isCurrent()) throw lostSession(); };
    return { active, item, args: { sessionId, target: { seq: item.seq, index: item.index } }, check,
      request: { sessionId, isCurrent }, signal: controller.signal };
  }

  async loadFiles(): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("file")) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("file/list", { sessionId, maxItems: 30 }, guard.request), true);
    guard.check();
    if (result?.sessionId !== sessionId || !Array.isArray(result.items) || !result.items.every((item) => item && typeof item.name === "string"
      && Number.isSafeInteger(item.seq) && item.seq >= 0 && Number.isSafeInteger(item.index) && item.index >= 0)) throw badFrame();
    this.publish({ ...this.state, files: result.items });
  }

  async previewText(target: DeliverableTarget): Promise<void> {
    const { active, args, item, check, request } = this.fileRequest(target);
    if (item.kind !== "text" || !item.previewable) throw denied();
    const stat = await active.rpc.request("file/stat", args, request);
    check();
    if (stat?.kind !== "text" || !stat.previewable || stat.inWorkspace !== true || !stat.version) throw denied();
    // A bounded, in-memory preview. Never persist host bytes or expose resource URLs to this panel.
    const length = 8192;
    const read = await active.rpc.request("file/read", {
      ...args, offset: 0, length, purpose: "preview", expectedVersion: stat.version,
    }, request);
    check();
    if (read?.kind !== "text" || read.offset !== 0 || read.version !== stat.version
      || !Number.isSafeInteger(read.length) || read.length < 0 || read.length > length
      || typeof read.data !== "string" || read.data.length > Math.ceil(length / 3) * 4) throw badFrame();
    const bytes = base64Decode(read.data);
    if (bytes.length !== read.length || base64Encode(bytes) !== read.data) throw badFrame();
    this.publish({ ...this.state, preview: { name: item.name, text: fromUtf8(bytes) + (read.eof ? "" : "\n…") } });
  }

  async readFile(target: DeliverableTarget, mode: "download" | "pdf"): Promise<void> {
    const { active, args, check, request, signal } = this.fileRequest(target);
    const stat = await active.rpc.request("file/stat", args, request);
    check();
    if (!stat || stat.inWorkspace !== true || typeof stat.name !== "string" || !stat.name || !stat.version
      || stat.bytes === undefined || !Number.isSafeInteger(stat.bytes) || stat.bytes < 0 || stat.bytes > DEFAULT_LIMITS.fileMaxBytes) throw denied();
    const kind = previewMode(stat.name, stat.kind);
    const derived = mode === "pdf" && kind === "office";
    const pdfArgs = { ...args, format: "pdf" as const, expectedSourceVersion: stat.version };
    if (mode === "pdf" && kind !== "pdf" && (!derived || !this.state.caps.includes("file/preview"))) throw denied();
    const abort = () => {
      if (this.active !== active || !active.isCurrent() || active.retiredSessions.has(args.sessionId)) return;
      const operation = derived ? active.rpc.request("file/preview/abort", { ...args, format: "pdf" })
        : active.rpc.request("file/read/abort", args);
      void operation.catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      let bytes: Uint8Array;
      let missingFonts: string[] | undefined;
      if (derived) {
        const rendered = await active.rpc.request("file/preview/stat", pdfArgs, request);
        check();
        if (rendered?.sourceVersion !== stat.version || !rendered.version || !Array.isArray(rendered.missingFonts)
          || !rendered.missingFonts.every((font) => typeof font === "string")) throw badFrame();
        bytes = await readPreviewBytes(async (offset, length) => {
          check();
          const value = await active.rpc.request("file/preview/read", { ...pdfArgs, expectedVersion: rendered.version, offset, length }, request);
          check();
          return value;
        }, { ...rendered, maxBytes: renderByteLimit("pdf"), chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal });
        missingFonts = rendered.missingFonts;
      } else {
        if (mode === "pdf" && stat.bytes > renderByteLimit("pdf")) throw denied();
        bytes = new Uint8Array(stat.bytes);
        const result = await downloadDeliverable({ stat: async () => stat, read: async (window) => {
          check();
          const value = await active.rpc.request("file/read", window, request);
          check();
          if (value?.bytes !== stat.bytes || value.kind !== stat.kind || (value.offset + value.length === stat.bytes && !value.eof)) throw badFrame();
          return value;
        } }, { sessionId: args.sessionId, ...args.target }, {
          purpose: "download", expectedVersion: stat.version, chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal,
        }, async (chunk, offset) => { check(); bytes.set(chunk, offset); });
        check();
        if (result.received !== stat.bytes) throw badFrame();
      }
      check();
      this.publish({ ...this.state, fileBytes: { name: stat.name, mode, bytes, missingFonts } });
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
}
