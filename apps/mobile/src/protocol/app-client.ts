/**
 * High-level App facade: host switching, automatic reconnect with exponential
 * backoff and the §6.6 recovery order.
 *
 * References: docs/shared/protocol.md §2.3 (every new WS is a new generation), §2.5
 * (heartbeat), §2.8 (close-code decision table), §6.5/§6.6 (gap + reconnect
 * recovery), §7.6 (pending-first recovery), §8.6 (revocation), §4.4 (idempotent
 * retries — session/send keeps its requestId; create/stop are never auto-retried).
 *
 * Snapshot delivery: `ClientEvents` has no snapshot callback, so recovery
 * subscribes the active session first (ordered recovery) and buffers the fresh
 * snapshot; `openSession()` then returns that buffered snapshot when the store
 * reacts to `onResyncRequired(sessionId, "reconnected")` — no duplicate
 * subscribe and no lost messages.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import {
  CAP_E2EE_V1,
  CAP_NOTIFICATION_SUBSCRIBE,
  type NotificationCursor,
  type NotificationSubscribeValue,
  CAP_ATTACHMENT,
  parseSessionAttachmentArgs,
  parseSessionAttachmentValue,
  CAP_DEVICE,
  CAP_DEVICE_CONTROL_V2,
  CAP_SESSION_QUEUE,
  CAP_PLUGIN_INTERACTIONS,
  SCHEDULE_CAPABILITIES,
  parseScheduleGetArgs, parseScheduleHistoryArgs, parseScheduleUpdateArgs, parseScheduleTransitionArgs, parseScheduleRunArgs,
  decodeScheduleCatalogValue, decodeScheduleValue, decodeScheduleHistoryValue, decodeScheduleDeleteValue, decodeScheduleTransitionValue, decodeScheduleRunValue,
  parsePluginInteractionsListArgs, parsePluginInteractionsInvokeArgs, parsePluginInteractionsCancelArgs,
  parsePluginInteractionListValue, parsePluginInteractionInvokeValue,
  type DeviceControlMethod,
  b64urlEncode,
  base64Encode,
  type AnswerValue,
  type ApprovalRequestFrame,
  type AssistantFrame,
  type BindingRevokedFrame,
  type ByeFrame,
  type DeviceToolCallArgs,
  type EventFrame,
  type HelloOkFrame,
  type InteractionClosedFrame,
  type MethodArgsMap,
  type MethodValueMap,
  type PendingItem,
  type PendingItemApproval,
  type PendingItemQuestion,
  type QuestionAnswerItem,
  type QuestionItem,
  type QuestionRequestFrame,
  type RespondValue,
  type SendContentPart,
  type SessionPage,
  type SessionSnapshot,
  type SessionSummary,
  type SessionListPageArgs,
  type SessionListPageValue,
  type SubEndFrame,
  type UploadedAttachment,
  type ControlCatalog,
  type SessionControlSettings,
  type SessionSettingsPatch,
  type ProjectionValue,
  type WorkspaceListValue,
} from "@dsh-mobile/protocol";
import type { DeviceControlRuntime, ControlConnectionRuntime } from "../contracts/control-runtime.ts";
import type { AttachmentLimits } from "../attachments/types.ts";
import {
  ATTACHMENT_TOO_LARGE_TEXT,
  ATTACHMENT_UNAVAILABLE_TEXT,
  DEFAULT_ATTACHMENT_LIMITS,
  attachmentSizeError,
  formatByteSize,
  isAttachmentLocalId,
} from "../attachments/limits.ts";
import { uploadChunkBytes } from "../attachments/bytes.ts";
import type {
  AppClient,
  ClientEvents,
  CreateAppClientOptions,
  CreateSessionOptions,
  CreateSessionResult,
  GatewayHostPresence,
  ListSessionsOptions,
  UploadAttachmentInput,
} from "../contracts/client.ts";
import { hostHasGateway, type ConnectionDiagnostics, type ConnectionPhase, type HostBinding } from "../contracts/host.ts";
import { createConnection, ProtocolConnection } from "./connection.ts";
import {
  ClientProtocolError,
  isFatalClose,
  isRepairRequiredClose,
  isRetryableCloseCode,
  isRevokedClose,
  type CloseInfo,
} from "./errors.ts";
import { issueGatewaySession, listGatewayHosts, type GatewaySession } from "./gateway-auth.ts";

interface ControlConnectionEntry {
  closed: boolean;
  pending: Promise<ControlConnectionRuntime>;
  runtime?: ControlConnectionRuntime;
  unsubscribe?: () => void;
}

type TimerHandle = ReturnType<typeof setTimeout>;

/** Default reconnect bounds from the design (§5.3): 500ms -> 10s. */
const DEFAULT_BACKOFF_MIN_MS = 500;
const DEFAULT_BACKOFF_MAX_MS = 10_000;
const PENDING_SEND_TIMEOUT_MS = 120_000;
const MAX_RECOVERY_BUFFERED_EVENTS = 500;
const OUTBOX_RETRY_BASE_MS = 3000;
const MAX_OUTBOX_RETRIES = 5;
/** Consecutive failed dials before automatic reconnect stops. A later success starts the count again. */
const MAX_CONNECT_FAILURES = 5;

function unrefTimer(handle: TimerHandle): void {
  const candidate = handle as unknown as { unref?: () => void };
  if (typeof candidate.unref === "function") candidate.unref();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Exponential backoff with ±25% jitter, capped at `maxMs`.
 * attempt 1 -> ~min (500ms), 2 -> ~1s, 3 -> ~2s ... cap 10s.
 */
export function computeBackoffDelay(attempt: number, minMs: number, maxMs: number, random: () => number = Math.random): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const base = Math.min(maxMs, minMs * Math.pow(2, safeAttempt - 1));
  const jitter = 0.75 + random() * 0.5;
  return Math.max(1, Math.round(Math.min(maxMs, base * jitter)));
}

interface BufferedSnapshot {
  subId: string;
  snapshot: SessionSnapshot;
  generation: number;
  bufferedEvents: EventFrame[];
  overflow?: boolean;
}

interface PendingSend {
  sessionId: string;
  requestId: string;
  content: SendContentPart[];
  mode: "queue" | "steer";
  /** hostBootId of the process that saw the first attempt (undefined = never sent). */
  hostBootId?: string;
  resolve: (value: MethodValueMap["session/send"]) => void;
  reject: (error: ClientProtocolError) => void;
  timer: TimerHandle;
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Key-order-insensitive JSON used for pending-frame dedupe across wire/list shapes. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + stableStringify(record[key])).join(",") + "}";
}

function approvalFrameFromItem(item: PendingItemApproval): ApprovalRequestFrame {
  return {
    t: "approval/request",
    pendingId: item.pendingId,
    sessionId: item.sessionId,
    agentId: item.agentId,
    toolName: item.toolName,
    ...(item.callId === undefined ? {} : { callId: item.callId }),
    ...(item.reason === undefined ? {} : { reason: item.reason }),
    ...(item.displayReason === undefined ? {} : { displayReason: item.displayReason }),
    ...(item.commandText === undefined ? {} : { commandText: item.commandText }),
    ...(item.diffText === undefined ? {} : { diffText: item.diffText }),
    createdAt: item.createdAt,
    ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
    answerable: item.answerable,
  };
}

function questionFrameFromItem(item: PendingItemQuestion): QuestionRequestFrame {
  return {
    t: "question/request",
    pendingId: item.pendingId,
    sessionId: item.sessionId,
    agentId: item.agentId,
    callId: item.callId,
    phase: item.phase,
    answerPath: item.answerPath,
    questions: item.questions as QuestionItem[],
    createdAt: item.createdAt,
    ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
    answerable: item.answerable,
  };
}

/**
 * Concrete App client. Use `createAppClient()`; the class is exported so the
 * bootstrap can type against additive helpers (renameSession/hostInfo/rpc).
 */
export class AppClientImpl implements AppClient {
  readonly events: ClientEvents;

  private readonly options: CreateAppClientOptions;
  private readonly backoffMinMs: number;
  private readonly backoffMaxMs: number;
  private readonly now: () => number;

  private currentHostValue: HostBinding | null = null;
  private phaseValue: ConnectionPhase = { kind: "offline" };
  private connectionDiagnosticsValue: Readonly<ConnectionDiagnostics> = Object.freeze({});
  private connection: ProtocolConnection | null = null;
  private connectionToken = 0;
  /** Bootstrap owns the adapter; model arguments never supply the caller identity. */
  deviceControlRuntime: DeviceControlRuntime | null = null;
  private readonly controlConnections = new Map<ProtocolConnection, ControlConnectionEntry>();
  private attemptInFlight = false;
  private stopped = true;
  private foreground = true;
  private backgroundEnabled = false;
  private reconnectingValue = false;
  private reconnectAttempt = 0;
  private reconnectTimer: TimerHandle | undefined;
  private activeSessionIdValue: string | null = null;
  private activeSubId: string | null = null;
  private pendingRevisionValue = 0;
  private sessionsValue: SessionSummary[] = [];
  private readonly sessionListReads = new Map<string, Promise<SessionSummary[] | SessionListPageValue>>();
  private sessionListEpoch = 0;
  private workspacesValue: WorkspaceListValue | null = null;
  private readonly recoverySnapshots = new Map<string, BufferedSnapshot>();
  private readonly sessionCursors = new Map<string, number>();
  /**
   * In-flight `openSession` calls, keyed by sessionId.
   *
   * Opening a session used to issue a fresh `session/subscribe` every time, and
   * the opening snapshot is the single most expensive frame in the protocol
   * (docs/shared/protocol.md §5.8.2). Two triggers overlap in practice — the store's
   * `subscribeSession()` and the reconnect/resync path — and each one re-sent
   * the whole window for a session that was already being opened. Coalescing on
   * the sessionId means the second caller awaits the first request instead of
   * paying for another multi-hundred-KB snapshot on a slow link.
   */
  private readonly openingSessions = new Map<string, Promise<{ subId: string; snapshot: SessionSnapshot; bufferedEvents?: EventFrame[] }>>();
  private readonly pendingSends = new Map<string, PendingSend>();
  private readonly pendingFingerprints = new Map<string, string>();
  private flushingSends = false;
  private lastRebaselineAt: number | null = null;
  private lastHostBootId: string | undefined;
  private outboxRetryTimer: TimerHandle | undefined;
  private outboxRetryAttempts = 0;
  /** In-memory Gateway sessions only; never persisted. Key is gatewayUrl + "\0" + pin. */
  private readonly gatewaySessions = new Map<string, GatewaySession>();
  private readonly lastTransportByHost = new Map<string, "lan" | "relay">();
  /**
   * Hosts whose last successful transport has been loaded from durable storage.
   *
   * `lastTransportByHost` alone is not enough: it is an in-memory Map, so it is
   * empty on every cold start. `chooseTransport()` then falls back to `"lan"` for
   * `mode === "initial"` — which, on cellular, means dialing a private LAN
   * address (e.g. `wss://10.10.41.210:3780`) that is unroutable from the public
   * internet. The SYN goes nowhere and the phone sits there until the transport's
   * 10s connect timeout before it even tries the relay that would have answered in
   * ~80ms. That wait is what users experience as "it authenticates every time I
   * open the app" — the UI even labels it 「正在进行设备认证…」 because the phase is
   * set before dialing.
   */
  private readonly transportMemoryLoaded = new Set<string>();

  constructor(options: CreateAppClientOptions) {
    this.options = options;
    this.events = options.events;
    this.now = options.now ?? Date.now;
    this.backoffMinMs = options.backoff?.minMs ?? DEFAULT_BACKOFF_MIN_MS;
    this.backoffMaxMs = options.backoff?.maxMs ?? DEFAULT_BACKOFF_MAX_MS;
  }

  // ---- contracts/client.ts AppClient surface ----

  get currentHost(): HostBinding | null {
    return this.currentHostValue;
  }

  get phase(): ConnectionPhase {
    return this.phaseValue;
  }

  get connectionDiagnostics(): Readonly<ConnectionDiagnostics> {
    return this.connectionDiagnosticsValue;
  }

  private setConnectionDiagnostics(value: ConnectionDiagnostics): void {
    this.connectionDiagnosticsValue = Object.freeze({ ...value });
    this.emit(() => this.events.onConnectionDiagnostic?.(this.connectionDiagnosticsValue));
  }

  get reconnecting(): boolean {
    return this.reconnectingValue;
  }

  get activeSessionId(): string | null {
    return this.activeSessionIdValue;
  }

  /** Additive: last `session/list` result (also refreshed by reconnect recovery). */
  get sessions(): SessionSummary[] {
    return this.sessionsValue;
  }

  /** Additive: last accepted pending/list revision (§7.6). */
  get pendingRevision(): number {
    return this.pendingRevisionValue;
  }

  private log(line: string): void {
    const logger = this.options.logger;
    if (logger === undefined) return;
    try {
      logger("[app-client] " + line);
    } catch {
      // Never let logging break connectivity.
    }
  }

  private emit(callback: () => void): void {
    try {
      callback();
    } catch (error) {
      this.log("event callback threw: " + errorText(error));
    }
  }

  private setPhase(phase: ConnectionPhase): void {
    this.phaseValue = phase;
    this.emit(() => this.events.onPhase(phase));
  }

  private readyPhase(connection: ProtocolConnection): ConnectionPhase {
    const hello = connection.hello;
    return {
      kind: "ready",
      generation: hello?.generation ?? 0,
      hostBootId: hello?.hostBootId ?? "",
      since: this.now(),
    };
  }

  private isStale(connection: ProtocolConnection): boolean {
    return this.connection !== connection;
  }

  // -------------------------------------------------------------------------
  // Host lifecycle
  // -------------------------------------------------------------------------

  async connectHost(host: HostBinding): Promise<HelloOkFrame> {
    this.teardownConnection("host-switch");
    this.resetRuntimeState("host-switch");
    this.currentHostValue = host;
    this.stopped = false;
    this.reconnectAttempt = 0;
    const token = ++this.connectionToken;
    return this.beginConnect(token, "initial");
  }

  async switchHost(host: HostBinding): Promise<void> {
    this.teardownConnection("host-switch");
    this.resetRuntimeState("host-switch");
    this.currentHostValue = host;
    this.stopped = false;
    this.reconnectAttempt = 0;
    const token = ++this.connectionToken;
    await this.beginConnect(token, "initial");
    // Workspace selection and list loading are owned by the store at ready.
  }

  async disconnect(options: { reason?: string; stopReconnect?: boolean } = {}): Promise<void> {
    const stopReconnect = options.stopReconnect !== false;
    if (stopReconnect) {
      this.stopped = true;
      this.reconnectingValue = false;
      this.clearReconnectTimer();
      this.clearOutboxRetryTimer();
    }
    const connection = this.teardownConnection(options.reason ?? "client-disconnect");
    if (connection !== null) connection.close();
    this.rejectPendingSends(new ClientProtocolError("session/send-aborted", "连接已断开，未确认的发送已取消", { retryable: false }));
    if (stopReconnect) {
      this.setPhase({ kind: "offline" });
      this.activeSubId = null;
      this.recoverySnapshots.clear();
      return;
    }
    if (this.currentHostValue !== null && (this.foreground || this.backgroundEnabled)) {
      this.scheduleReconnect({ code: 1006, reason: "client-disconnect", source: "client" });
    }
  }

  setBackgroundEnabled(enabled: boolean): void {
    this.backgroundEnabled = enabled;
    this.setForeground(this.foreground);
  }

  async subscribeNotifications(cursor?: NotificationCursor): Promise<NotificationSubscribeValue> {
    const connection = this.connection;
    if (!connection || !connection.hello?.caps.includes(CAP_NOTIFICATION_SUBSCRIBE)) throw new ClientProtocolError("protocol/unsupported", "此电脑版本不支持完成通知", { retryable: false });
    return connection.rpc("notification/subscribe", cursor ? { cursor } : {});
  }

  async unsubscribeNotifications(): Promise<void> {
    if (this.connection?.hello?.caps.includes(CAP_NOTIFICATION_SUBSCRIBE)) await this.connection.rpc("notification/unsubscribe", {});
  }

  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    if (!foreground && !this.backgroundEnabled) {
      // §2.5: do not reconnect while the App is backgrounded; the OS may freeze us.
      this.clearReconnectTimer();
      this.reconnectingValue = false;
      if (this.phaseValue.kind === "reconnecting" || this.phaseValue.kind === "connecting") {
        this.setPhase({ kind: "offline" });
      }
      return;
    }
    if (this.connection === null && !this.stopped && this.currentHostValue !== null) {
      this.retryNow();
    }
  }

  retryNow(): void {
    if (this.stopped || (!this.foreground && !this.backgroundEnabled) || this.currentHostValue === null) return;
    if (this.connection !== null || this.attemptInFlight) return;
    this.clearReconnectTimer();
    this.reconnectingValue = true;
    const token = ++this.connectionToken;
    void this.beginConnect(token, "reconnect").catch(() => {
      // beginConnect already scheduled the next attempt / updated the phase.
    });
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  /** Detach the current connection so its callbacks become stale. */
  private teardownConnection(reason: string): ProtocolConnection | null {
    const connection = this.connection;
    if (connection) this.endControlConnection(connection);
    this.deviceExecutor?.cancelAll?.();
    this.connection = null;
    this.connectionToken += 1;
    this.setConnectionDiagnostics({});
    this.clearReconnectTimer();
    this.clearOutboxRetryTimer();
    this.recoverySnapshots.clear();
    // Never hand a caller the in-flight open of a connection that just died:
    // every path that invalidates the socket goes through here.
    this.openingSessions.clear();
    this.reconnectingValue = false;
    this.attemptInFlight = false;
    if (connection !== null) {
      this.log("teardown connection: " + reason);
      connection.close();
    }
    return connection;
  }

  private resetRuntimeState(reason: string): void {
    this.activeSessionIdValue = null;
    this.activeSubId = null;
    this.recoverySnapshots.clear();
    // A coalesced open belongs to the connection that is going away: dropping
    // the entry here means a later open on the new connection starts fresh
    // instead of awaiting a promise that will reject with a stale transport
    // error (or, worse, hand back a snapshot from the old generation).
    this.openingSessions.clear();
    this.sessionCursors.clear();
    this.invalidateSessionLists();
    this.sessionsValue = [];
    this.workspacesValue = null;
    this.pendingRevisionValue = 0;
    this.pendingFingerprints.clear();
    this.lastRebaselineAt = null;
    this.lastHostBootId = undefined;
    this.clearOutboxRetryTimer();
    this.rejectPendingSends(
      new ClientProtocolError("session/send-aborted", "已切换电脑或连接，未确认的发送已取消（" + reason + "）", { retryable: false }),
    );
  }

  private scheduleReconnect(info: CloseInfo): void {
    if (this.stopped || (!this.foreground && !this.backgroundEnabled) || this.currentHostValue === null) {
      this.reconnectingValue = false;
      this.setPhase({ kind: "offline" });
      return;
    }
    this.reconnectAttempt += 1;
    if (this.reconnectAttempt >= MAX_CONNECT_FAILURES) {
      this.stopped = true;
      this.reconnectingValue = false;
      this.clearReconnectTimer();
      this.setPhase({
        kind: "fatal",
        code: "auth/attempt-limit",
        message: "认证已连续失败 5 次，已停止自动重试。",
      });
      this.log("reconnect stopped after " + String(this.reconnectAttempt) + " failures");
      return;
    }
    this.reconnectingValue = true;
    const delay = computeBackoffDelay(this.reconnectAttempt, this.backoffMinMs, this.backoffMaxMs);
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      const token = ++this.connectionToken;
      void this.beginConnect(token, "reconnect").catch(() => {
        // beginConnect schedules the next attempt.
      });
    }, delay);
    unrefTimer(this.reconnectTimer);
    this.setPhase({
      kind: "reconnecting",
      attempt: this.reconnectAttempt,
      nextRetryInMs: delay,
      ...(isSafeInteger(info.code) ? { lastCloseCode: info.code } : {}),
      ...(info.reason.length > 0 ? { lastReason: info.reason } : {}),
    });
    this.log(
      "reconnect attempt " + String(this.reconnectAttempt) + " in " + String(delay) + "ms (close " + String(info.code) + ")",
    );
  }

  private gatewaySessionKey(url: string, pin: string): string {
    return url + "\0" + pin;
  }

  private gatewayAuthDeps() {
    return {
      transport: this.options.transport,
      crypto: this.options.crypto,
      platform: this.options.platform,
      appName: "dsh-mobile",
      ...(this.options.gatewayHttp === undefined ? {} : { request: this.options.gatewayHttp }),
    };
  }

  private async ensureGatewaySession(host: HostBinding): Promise<string> {
    if (!hostHasGateway(host) || host.gatewayUrl === undefined || host.gatewayPin === undefined) {
      throw new ClientProtocolError("gateway/not-configured", "当前电脑未配置网关", { retryable: false });
    }
    const key = this.gatewaySessionKey(host.gatewayUrl, host.gatewayPin);
    const cached = this.gatewaySessions.get(key);
    if (cached !== undefined && cached.expiresAt > this.now() + 30_000) {
      return cached.sessionToken;
    }
    this.gatewaySessions.delete(key);
    const session = await issueGatewaySession(this.gatewayAuthDeps(), host.gatewayUrl, host.gatewayPin);
    this.gatewaySessions.set(key, session);
    this.log("issued gateway session for " + host.hostId);
    return session.sessionToken;
  }

  private transportMemoryKey(hostId: string): string {
    return "client/" + hostId + "/lastTransport";
  }

  /**
   * Read the durable last-successful-transport for a host, at most once per host
   * per process. Best effort: a read failure leaves the in-memory map untouched,
   * which just means the next dial uses the pre-existing (LAN-first) behaviour.
   *
   * This is a **performance hint, never a security decision**: it may be stale
   * (the user walked home and LAN works again — the LAN attempt then simply
   * succeeds and overwrites it), and it can never grant access. docs/archive/design/security-v1-draft.md
   * keeps durable KV out of every authorization path for exactly this reason.
   */
  private async loadTransportMemory(hostId: string): Promise<void> {
    if (this.transportMemoryLoaded.has(hostId)) return;
    this.transportMemoryLoaded.add(hostId);
    try {
      const stored = await this.options.store.get(this.transportMemoryKey(hostId));
      if (stored === "lan" || stored === "relay") this.lastTransportByHost.set(hostId, stored);
    } catch (error) {
      this.log("load transport memory failed: " + errorText(error));
    }
  }

  private async persistTransportMemory(hostId: string, kind: "lan" | "relay"): Promise<void> {
    try {
      await this.options.store.set(this.transportMemoryKey(hostId), kind);
    } catch (error) {
      this.log("persist transport memory failed: " + errorText(error));
    }
  }

  /**
   * Which endpoint to dial first.
   *
   * The explicit per-host preference wins outright; otherwise the remembered
   * last-successful transport decides, and `"lan"` is the fallback for a host
   * this app has never reached. `mode` deliberately no longer changes the answer:
   * reading the memory only in `reconnect` is what made every cold start pay the
   * unroutable-LAN timeout.
   */
  private chooseTransport(host: HostBinding): "lan" | "relay" {
    if (host.preferredTransport === "relay" && hostHasGateway(host)) return "relay";
    if (host.preferredTransport === "lan") return "lan";
    if (this.lastTransportByHost.get(host.hostId) === "relay" && hostHasGateway(host)) {
      return "relay";
    }
    return "lan";
  }

  private isRetryableNetworkError(error: ClientProtocolError): boolean {
    if (error.code === "auth/tls-pin-mismatch") return false;
    if (error.code.startsWith("auth/")) return false;
    if (
      error.code === "protocol/version-unsupported" ||
      error.code === "protocol/unsupported-capability" ||
      error.code === "protocol/transport-mismatch"
    ) {
      return false;
    }
    return (
      error.retryable ||
      error.code === "transport/error" ||
      error.code === "transport/open-failed" ||
      error.code === "transport/closed" ||
      error.code === "protocol/handshake-timeout"
    );
  }

  private async applyHostInfo(connection: ProtocolConnection): Promise<void> {
    const host = this.currentHostValue;
    if (host === null) return;
    try {
      const info = await connection.rpc("host/info", {}, 15_000);
      const gateway = info.gateway;
      if (gateway !== undefined && typeof gateway.url === "string" && typeof gateway.pin === "string") {
        this.currentHostValue = { ...host, gatewayUrl: gateway.url, gatewayPin: gateway.pin };
      }
    } catch (error) {
      this.log("host/info failed: " + errorText(error));
    }
  }

  private async beginConnect(token: number, mode: "initial" | "reconnect"): Promise<HelloOkFrame> {
    const host = this.currentHostValue;
    if (host === null) throw new ClientProtocolError("protocol/no-host", "尚未选择电脑", { retryable: false });
    if (this.attemptInFlight) {
      throw new ClientProtocolError("protocol/already-connected", "已有连接尝试进行中", { retryable: true });
    }
    this.attemptInFlight = true;
    this.reconnectingValue = mode === "reconnect";
    this.setPhase({ kind: "connecting", attempt: mode === "reconnect" ? Math.max(1, this.reconnectAttempt) : 1 });
    // Read the durable transport hint before choosing, so a cold start outside the
    // LAN dials the relay straight away instead of timing out on a private IP.
    // One awaited read per host per process (then cached); it is what saves ~10s.
    await this.loadTransportMemory(host.hostId);
    const primary = this.chooseTransport(host);
    const startedAt = this.now();
    const canRelay = hostHasGateway(host);
    try {
      try {
        return await this.dial(token, mode, host, primary, startedAt);
      } catch (error) {
        const normalized = this.normalizeError(error, this.connection?.closeInfo);
        if (token !== this.connectionToken) throw normalized;
        // Which endpoint to fall back to.
        //
        //  - LAN failed → try the relay (unchanged from before this feature).
        //  - RELAY failed → try LAN, but only when the relay was chosen from the
        //    remembered transport, not from an explicit user preference. The
        //    memory is a heuristic and must be allowed to degrade, otherwise a
        //    gateway restart would pin the phone to a path that just failed. An
        //    explicit 「优先网关中继」 is a decision the user made: honouring it and
        //    reporting the failure fast is better than silently spending another
        //    connect timeout on a LAN address they deliberately declined.
        const explicitRelay = host.preferredTransport === "relay";
        const fallback = primary === "lan" && canRelay
          ? "relay"
          : primary === "relay" && !explicitRelay
            ? "lan"
            : undefined;
        if (fallback !== undefined && this.isRetryableNetworkError(normalized)) {
          this.log(primary + " connect failed, trying " + fallback);
          try {
            return await this.dial(token, mode, host, fallback, startedAt,
              primary === "lan"
                ? normalized.code.includes("timeout") ? "lan_timeout" : "lan_failed"
                : normalized.code.includes("timeout") ? "relay_timeout" : "relay_failed");
          } catch (relayError) {
            const relayNorm = this.normalizeError(relayError, this.connection?.closeInfo);
            if (token !== this.connectionToken) throw relayNorm;
            this.handleConnectFailure(relayNorm);
            throw relayNorm;
          }
        }
        this.handleConnectFailure(normalized);
        throw normalized;
      }
    } finally {
      if (token === this.connectionToken) {
        this.attemptInFlight = false;
      }
    }
  }

  private async dial(
    token: number,
    mode: "initial" | "reconnect",
    host: HostBinding,
    transportKind: "lan" | "relay",
    startedAt: number,
    fallbackReason?: ConnectionDiagnostics["fallbackReason"],
  ): Promise<HelloOkFrame> {
    let relayParams: { gatewayUrl: string; gatewayPin: string; sessionToken: string } | undefined;
    if (transportKind === "relay") {
      const sessionToken = await this.ensureGatewaySession(host);
      relayParams = {
        gatewayUrl: host.gatewayUrl as string,
        gatewayPin: host.gatewayPin as string,
        sessionToken,
      };
    }
    const connection = createConnection({
      transport: this.options.transport,
      crypto: this.options.crypto,
      binding: host,
      platform: this.options.platform,
      appVersion: this.options.appVersion,
      optionalCaps: [CAP_NOTIFICATION_SUBSCRIBE, CAP_E2EE_V1, CAP_PLUGIN_INTERACTIONS, ...SCHEDULE_CAPABILITIES, ...(this.deviceControlRuntime ? [CAP_DEVICE_CONTROL_V2] : [])],
      ...(this.options.logger === undefined ? {} : { logger: this.options.logger }),
      now: this.now,
      transportKind,
      ...(relayParams === undefined ? {} : { relayParams }),
      callbacks: {
        onRoundTrip: (roundTripMs) => this.forward(connection, () => {
          this.setConnectionDiagnostics({ ...this.connectionDiagnosticsValue, roundTripMs });
        }),
        onRpcDiagnostic: (value) => this.forward(connection, () => this.events.onRpcDiagnostic?.(value)),
        onNotification: (frame) => this.forward(connection, () => this.events.onNotification?.(frame)),
        onEvent: (frame) => this.handleEvent(connection, frame),
        onAssistant: (frame) => this.handleAssistant(connection, frame),
        onSubEnd: (frame) => this.handleSubEnd(connection, frame),
        onApproval: (frame) => {
          this.rememberPending(frame.pendingId, frame);
          this.forward(connection, () => this.events.onApproval(frame));
        },
        onQuestion: (frame) => {
          this.rememberPending(frame.pendingId, frame);
          this.forward(connection, () => this.events.onQuestion(frame));
        },
        onInteractionClosed: (frame) => this.handleInteractionClosed(connection, frame),
        onBindingRevoked: (frame) => this.handleBindingRevoked(connection, frame),
        onDeviceCall: (args, respond) => this.handleDeviceCall(connection, args, respond),
        onDeviceControl: (method, args, respond) => {
          void this.handleDeviceControl(connection, method, args).then(
            (value) => respond({ ok: true, value }),
            (error: unknown) => respond({ ok: false, code: typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "device/unavailable", message: errorText(error) }),
          );
        },
        onDeviceCancel: (callId) => { if (!this.isStale(connection)) this.deviceExecutor?.cancel(callId); },
        onBye: (frame) => this.handleBye(connection, frame),
        onResyncRequired: (sessionId, reason) => this.handleResyncRequired(connection, sessionId, reason),
        onAssistantRebaseline: (sessionId, attemptId, reason) =>
          this.handleAssistantRebaseline(connection, sessionId, attemptId, reason),
        onClose: (info) => this.handleConnectionClosed(connection, token, info),
      },
    });
    this.connection = connection;
    this.setPhase({ kind: "handshaking" });
    try {
      const hello = await connection.connect();
      if (token !== this.connectionToken || this.connection !== connection) {
        connection.close();
        throw new ClientProtocolError("protocol/superseded", "连接尝试已被新的连接取代", { retryable: false });
      }
      const elapsed = this.now() - startedAt;
      this.setConnectionDiagnostics({ transport: transportKind,
        ...(Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= 86_400_000 ? { connectDurationMs: Math.floor(elapsed) } : {}),
        ...(fallbackReason ? { fallbackReason } : {}) });
      this.reconnectAttempt = 0;
      this.reconnectingValue = false;
      this.lastTransportByHost.set(host.hostId, transportKind);
      void this.persistTransportMemory(host.hostId, transportKind);
      // Probe gateway discovery only on a fresh connect: a reconnect must keep
      // the §6.6 recovery order (pending/list first), so no extra RPC precedes it.
      if (mode === "initial") await this.applyHostInfo(connection);
      if (mode === "reconnect") {
        await this.runRecovery(connection);
      } else {
        this.setPhase(this.readyPhase(connection));
      }
      // Device channel (§5.12): the capability report is per connection
      // generation, so it rides every fresh connect — the bridge refuses
      // dispatches until it has one.
      void this.reportDeviceCapabilities(connection);
      void this.persistLastSeen(host.hostId);
      this.log(
        "connected to " + host.hostId + " generation=" + String(hello.generation) + " transport=" + transportKind,
      );
      return hello;
    } catch (error) {
      this.endControlConnection(connection);
      if (this.connection === connection) this.connection = null;
      connection.close();
      throw this.normalizeError(error, connection.closeInfo);
    }
  }

  private normalizeError(error: unknown, close: CloseInfo | undefined): ClientProtocolError {
    if (error instanceof ClientProtocolError) return error;
    return new ClientProtocolError("transport/error", errorText(error), {
      retryable: true,
      ...(close === undefined ? {} : { close }),
    });
  }

  private handleConnectFailure(error: ClientProtocolError): void {
    const info = error.close;
    this.log("connect failed: " + error.code + " (" + error.message + ")");
    if (error.code === "auth/tls-pin-mismatch") {
      this.handleFatal(error.code, error.message);
      return;
    }
    if (info !== undefined) {
      if (isRevokedClose(info)) {
        this.handleRevoked(info);
        return;
      }
      if (isFatalClose(info)) {
        this.handleFatal(info.wireError?.code ?? String(info.code), error.message);
        return;
      }
      if (isRepairRequiredClose(info)) {
        this.handleRepairRequired(error.code, error.message);
        return;
      }
      if (isRetryableCloseCode(info.code) || error.retryable) {
        this.scheduleReconnect(info);
        return;
      }
      this.handleFatal(error.code, error.message);
      return;
    }
    if (error.code === "protocol/version-unsupported" || error.code === "protocol/unsupported-capability") {
      this.handleFatal(error.code, error.message);
      return;
    }
    if (error.code === "auth/binding-revoked" || error.code === "auth/unknown-binding") {
      this.handleRevoked({ code: 4001, reason: error.code, source: "server", wireError: error.toWire() });
      return;
    }
    if (
      error.code === "auth/bad-proof" ||
      error.code === "auth/epoch-mismatch" ||
      error.code === "auth/certificate-expired" ||
      error.code === "auth/role-forbidden"
    ) {
      this.handleRepairRequired(error.code, error.message);
      return;
    }
    // Network/TLS/timeout failures are retryable; a permanent unknown failure
    // would otherwise silently stop reconnecting, so default to backoff.
    this.scheduleReconnect({ code: 1006, reason: error.code, source: "transport", wireError: error.toWire() });
  }

  private handleConnectionClosed(connection: ProtocolConnection, token: number, info: CloseInfo): void {
    if (this.connection !== connection || token !== this.connectionToken) return;
    this.endControlConnection(connection);
    this.deviceExecutor?.cancelAll?.();
    this.connection = null;
    this.setConnectionDiagnostics({});
    this.attemptInFlight = false;
    this.log("connection closed: code=" + String(info.code) + " reason=" + info.reason);
    // `onBindingRevoked` already moved the client into a terminal phase; the
    // socket close that follows the frame must not re-emit phase callbacks
    // (the UI would clear host credentials twice).
    if (this.phaseValue.kind === "revoked" || this.phaseValue.kind === "fatal") {
      this.activeSubId = null;
      return;
    }
    if (isRevokedClose(info)) {
      this.handleRevoked(info);
      return;
    }
    if (isFatalClose(info)) {
      this.handleFatal(info.wireError?.code ?? String(info.code), info.reason.length > 0 ? info.reason : "连接已结束");
      return;
    }
    if (isRepairRequiredClose(info)) {
      this.handleRepairRequired(info.wireError?.code ?? String(info.code), info.reason.length > 0 ? info.reason : "需要重新配对");
      return;
    }
    if (this.stopped) {
      this.setPhase({ kind: "offline" });
      return;
    }
    if (isRetryableCloseCode(info.code)) {
      this.scheduleReconnect(info);
      return;
    }
    // Close code 1000 without an explicit stop: the server closed normally
    // (e.g. bridge shutdown without bye). Keep the App offline but reconnect on
    // the next foreground/retry trigger instead of looping.
    this.reconnectingValue = false;
    this.setPhase({ kind: "offline" });
  }

  private handleRevoked(info: CloseInfo): void {
    if (this.connection) this.endControlConnection(this.connection);
    this.deviceExecutor?.cancelAll?.();
    this.stopped = true;
    this.reconnectingValue = false;
    this.clearReconnectTimer();
    this.rejectPendingSends(new ClientProtocolError("auth/binding-revoked", "绑定已被吊销，未确认的发送已取消", { retryable: false }));
    this.activeSubId = null;
    this.recoverySnapshots.clear();
    this.setPhase({ kind: "revoked", reason: info.reason.length > 0 ? info.reason : "binding revoked" });
    this.log("binding revoked: " + info.reason);
  }

  private handleRepairRequired(code: string, message: string): void {
    if (this.connection) this.endControlConnection(this.connection);
    this.deviceExecutor?.cancelAll?.();
    this.stopped = true;
    this.reconnectingValue = false;
    this.clearReconnectTimer();
    this.rejectPendingSends(new ClientProtocolError(code, "需要重新配对，未确认的发送已取消", { retryable: false }));
    this.activeSubId = null;
    this.recoverySnapshots.clear();
    this.setPhase({ kind: "fatal", code, message: message + "（请重新配对这台电脑）" });
  }

  private handleFatal(code: string, message: string): void {
    if (this.connection) this.endControlConnection(this.connection);
    this.deviceExecutor?.cancelAll?.();
    this.stopped = true;
    this.reconnectingValue = false;
    this.clearReconnectTimer();
    this.rejectPendingSends(new ClientProtocolError(code, "连接已终止，未确认的发送已取消", { retryable: false }));
    this.activeSubId = null;
    this.recoverySnapshots.clear();
    this.setPhase({ kind: "fatal", code, message });
  }

  private async persistLastSeen(hostId: string): Promise<void> {
    try {
      await this.options.store.set("client/" + hostId + "/lastSeenAt", String(this.now()));
    } catch (error) {
      this.log("persist lastSeenAt failed: " + errorText(error));
    }
  }

  // -------------------------------------------------------------------------
  // Connection callbacks + recovery
  // -------------------------------------------------------------------------

  private forward(connection: ProtocolConnection, callback: () => void): void {
    if (this.isStale(connection)) return;
    this.emit(callback);
  }

  private handleEvent(connection: ProtocolConnection, frame: EventFrame): void {
    if (this.isStale(connection)) return;
    const recovery = this.recoverySnapshots.get(frame.sessionId);
    if (recovery !== undefined) {
      if (recovery.overflow) return;
      if (recovery.bufferedEvents.length >= MAX_RECOVERY_BUFFERED_EVENTS) {
        recovery.overflow = true;
        recovery.bufferedEvents = [];
        this.log("recovery event buffer overflow for " + frame.sessionId + ", resync required");
        this.emit(() => this.events.onResyncRequired(frame.sessionId, "recovery-buffer-overflow"));
        return;
      }
      recovery.bufferedEvents.push(frame);
      if (isSafeInteger(frame.seq)) this.sessionCursors.set(frame.sessionId, frame.seq);
      return;
    }
    if (isSafeInteger(frame.seq)) this.sessionCursors.set(frame.sessionId, frame.seq);
    this.emit(() => this.events.onEvent(frame));
  }

  private handleAssistant(connection: ProtocolConnection, frame: AssistantFrame): void {
    if (this.isStale(connection)) return;
    this.emit(() => this.events.onAssistant(frame));
  }

  private handleSubEnd(connection: ProtocolConnection, frame: SubEndFrame): void {
    if (this.isStale(connection)) return;
    if (this.activeSubId === frame.subId) this.activeSubId = null;
    this.emit(() => this.events.onSubEnd(frame));
  }

  private handleInteractionClosed(connection: ProtocolConnection, frame: InteractionClosedFrame): void {
    if (this.isStale(connection)) return;
    this.pendingFingerprints.delete(frame.pendingId);
    this.emit(() => this.events.onInteractionClosed(frame));
  }

  private rememberPending(pendingId: string, frame: ApprovalRequestFrame | QuestionRequestFrame): void {
    this.pendingFingerprints.set(pendingId, stableStringify(frame));
  }

  /** True when this exact pending frame was already dispatched (dedupe). */
  private isPendingAlreadyDispatched(frame: ApprovalRequestFrame | QuestionRequestFrame): boolean {
    return this.pendingFingerprints.get(frame.pendingId) === stableStringify(frame);
  }

  private handleBindingRevoked(connection: ProtocolConnection, frame: BindingRevokedFrame): void {
    if (this.isStale(connection)) return;
    this.emit(() => this.events.onBindingRevoked(frame));
    this.handleRevoked({
      code: 4001,
      reason: frame.reason,
      source: "server",
      wireError: { code: "auth/binding-revoked", message: frame.reason, retryable: false },
    });
  }

  private handleBye(connection: ProtocolConnection, frame: ByeFrame): void {
    if (this.isStale(connection)) return;
    this.endControlConnection(connection);
    this.emit(() => this.events.onBye?.(frame));
  }

  private handleResyncRequired(connection: ProtocolConnection, sessionId: string, reason: string): void {
    if (this.isStale(connection)) return;
    if (this.activeSessionIdValue === sessionId) this.activeSubId = null;
    this.emit(() => this.events.onResyncRequired(sessionId, reason));
  }

  private handleAssistantRebaseline(
    connection: ProtocolConnection,
    sessionId: string,
    attemptId: string,
    reason: string,
  ): void {
    if (this.isStale(connection)) return;
    this.emit(() => this.events.onAssistantRebaseline(sessionId, attemptId, reason));
    if (this.activeSessionIdValue !== sessionId) return;
    const now = this.now();
    if (this.lastRebaselineAt !== null && now - this.lastRebaselineAt < 1_000) {
      // Guard against a rebaseline loop; the reducer surfaced the event already.
      this.log("suppressing repeated assistant rebaseline for " + sessionId);
      return;
    }
    this.lastRebaselineAt = now;
    void this.rebuildSession(connection, sessionId, reason).catch((error: unknown) => {
      this.log("assistant rebaseline re-subscribe failed: " + errorText(error));
    });
  }

  private async rebuildSession(connection: ProtocolConnection, sessionId: string, reason: string): Promise<void> {
    const value = await connection.subscribe(sessionId, { assistantStream: true });
    if (this.isStale(connection)) return;
    this.activeSubId = value.subId;
    this.sessionCursors.set(sessionId, value.snapshot.cursor);
    this.recoverySnapshots.set(sessionId, {
      subId: value.subId,
      snapshot: value.snapshot,
      generation: connection.hello?.generation ?? 0,
      bufferedEvents: [],
    });
    this.emit(() => this.events.onResyncRequired(sessionId, "assistant-rebaseline: " + reason));
  }

  /**
   * §6.6 recovery order: pending/list -> current session subscribe -> session/list.
   * The fresh snapshot is buffered for the store's `openSession()` re-open.
   */
  private async runRecovery(connection: ProtocolConnection): Promise<void> {
    const host = this.currentHostValue;
    // 1) pending cards first.
    try {
      const list = await connection.pendingList();
      const scopeReset =
        this.lastHostBootId !== undefined &&
        connection.hostBootId !== undefined &&
        this.lastHostBootId !== connection.hostBootId;
      this.lastHostBootId = connection.hostBootId;
      if (scopeReset) {
        this.pendingRevisionValue = 0;
      }
      this.applyPendingList(list.revision, list.items);
      this.emit(() =>
        this.events.onPendingReconciled?.({
          revision: list.revision,
          items: list.items,
          scopeReset,
        }),
      );
    } catch (error) {
      this.log("recovery pending/list failed: " + errorText(error));
    }
    // 2) current active session snapshot (replace local transient view, §6.6).
    const activeSessionId = this.activeSessionIdValue;
    let rebuilt = false;
    if (activeSessionId !== null) {
      try {
        const value = await connection.subscribe(activeSessionId, { assistantStream: true });
        this.activeSubId = value.subId;
        this.sessionCursors.set(activeSessionId, value.snapshot.cursor);
        this.recoverySnapshots.set(activeSessionId, {
          subId: value.subId,
          snapshot: value.snapshot,
          generation: connection.hello?.generation ?? 0,
          bufferedEvents: [],
        });
        rebuilt = true;
      } catch (error) {
        this.log("recovery subscribe failed: " + errorText(error));
        this.activeSubId = null;
        this.emit(() => this.events.onResyncRequired(activeSessionId, "recovery-subscribe-failed"));
      }
    }
    // 3) session list refresh (after pending + snapshot, avoids UI flicker).
    if (!connection.hello?.caps.includes("session/list/page")) {
      try {
        this.sessionsValue = await connection.listSessions();
        if (!this.isStale(connection)) this.emit(() => this.events.onSessionsReconciled?.(this.sessionsValue));
      } catch (error) {
        this.log("recovery session/list failed: " + errorText(error));
      }
    }
    // 4) idempotent outbox: retry unconfirmed sends with their stable requestId.
    void this.flushPendingSends(connection);
    // 5) phase ready only after ordered recovery; then let the UI rebuild.
    this.setPhase(this.readyPhase(connection));
    if (rebuilt && activeSessionId !== null) {
      this.emit(() => this.events.onResyncRequired(activeSessionId, "reconnected"));
    }
    if (host !== null) this.log("recovery complete for " + host.hostId);
  }

  private applyPendingList(revision: number, items: PendingItem[]): void {
    if (revision < this.pendingRevisionValue) {
      // §7.6: only accept a bigger revision; an older list must not overwrite.
      this.log("ignoring stale pending/list revision " + String(revision) + " < " + String(this.pendingRevisionValue));
      return;
    }
    this.pendingRevisionValue = revision;
    for (const item of items) {
      try {
        if (item.kind === "approval") {
          const frame = approvalFrameFromItem(item);
          if (this.isPendingAlreadyDispatched(frame)) continue;
          this.rememberPending(item.pendingId, frame);
          this.emit(() => this.events.onApproval(frame));
        } else {
          const frame = questionFrameFromItem(item);
          if (this.isPendingAlreadyDispatched(frame)) continue;
          this.rememberPending(item.pendingId, frame);
          this.emit(() => this.events.onQuestion(frame));
        }
      } catch (error) {
        this.log("pending/list item dispatch failed: " + errorText(error));
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pending outbox (session/send idempotency, §4.4)
  // -------------------------------------------------------------------------

  private async newSendRequestId(): Promise<string> {
    const random = await this.options.crypto.randomBytes(12);
    return "r_" + b64urlEncode(random);
  }

  private enqueuePendingSend(input: {
    sessionId: string;
    requestId: string;
    content: SendContentPart[];
    mode: "queue" | "steer";
    hostBootId?: string;
  }): Promise<MethodValueMap["session/send"]> {
    if (this.pendingSends.has(input.requestId)) {
      throw new ClientProtocolError("session/request-id-conflict", "duplicate pending send for requestId " + input.requestId, {
        retryable: false,
      });
    }
    return new Promise<MethodValueMap["session/send"]>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingSends.get(input.requestId);
        if (pending === undefined) return;
        this.pendingSends.delete(input.requestId);
        pending.reject(
          new ClientProtocolError("session/send-unconfirmed", "发送结果未知（等待重连超时），请在会话中确认是否已送达", {
            retryable: false,
          }),
        );
      }, PENDING_SEND_TIMEOUT_MS);
      unrefTimer(timer);
      this.pendingSends.set(input.requestId, {
        sessionId: input.sessionId,
        requestId: input.requestId,
        content: input.content,
        mode: input.mode,
        ...(input.hostBootId === undefined ? {} : { hostBootId: input.hostBootId }),
        resolve,
        reject,
        timer,
      });
      this.log("queued session/send " + input.requestId + " for reconnect");
      if (this.connection !== null && this.connection.isReady) {
        this.scheduleOutboxRetry(this.connection);
      }
    });
  }

  private rejectPendingSends(error: ClientProtocolError): void {
    this.clearOutboxRetryTimer();
    if (this.pendingSends.size === 0) return;
    const pending = [...this.pendingSends.values()];
    this.pendingSends.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private scheduleOutboxRetry(connection: ProtocolConnection): void {
    if (this.outboxRetryTimer !== undefined) return;
    if (this.outboxRetryAttempts >= MAX_OUTBOX_RETRIES) return;
    if (this.connection !== connection || !connection.isReady || this.pendingSends.size === 0) return;

    const attempt = this.outboxRetryAttempts + 1;
    const base = Math.min(15_000, OUTBOX_RETRY_BASE_MS * Math.pow(1.5, attempt - 1));
    const jitter = Math.random() * 1500;
    const delay = Math.round(base + jitter);

    this.outboxRetryTimer = setTimeout(() => {
      this.outboxRetryTimer = undefined;
      if (this.connection !== connection || !connection.isReady || this.pendingSends.size === 0) {
        return;
      }
      this.outboxRetryAttempts += 1;
      void this.flushPendingSends(connection);
    }, delay);
    unrefTimer(this.outboxRetryTimer);
  }

  private clearOutboxRetryTimer(): void {
    if (this.outboxRetryTimer !== undefined) {
      clearTimeout(this.outboxRetryTimer);
      this.outboxRetryTimer = undefined;
    }
    this.outboxRetryAttempts = 0;
  }

  private async flushPendingSends(connection: ProtocolConnection): Promise<void> {
    if (this.flushingSends || this.pendingSends.size === 0) return;
    this.flushingSends = true;
    try {
      const pending = [...this.pendingSends.values()];
      for (const entry of pending) {
        if (this.connection !== connection) return;
        if (entry.hostBootId !== undefined && connection.hostBootId !== entry.hostBootId) {
          // Bridge restarted: the in-flight idempotency table is gone; resending
          // could duplicate a message. Fail honestly (§4.4).
          this.pendingSends.delete(entry.requestId);
          clearTimeout(entry.timer);
          entry.reject(
            new ClientProtocolError("session/send-interrupted", "电脑端已重启，未确认的发送可能已丢失；请在会话中确认后重发", {
              retryable: false,
            }),
          );
          continue;
        }
        try {
          const value = await connection.send(entry.sessionId, entry.requestId, entry.content, entry.mode);
          if (!this.pendingSends.has(entry.requestId)) continue;
          this.pendingSends.delete(entry.requestId);
          clearTimeout(entry.timer);
          entry.resolve(value);
        } catch (error) {
          const normalized =
            error instanceof ClientProtocolError
              ? error
              : new ClientProtocolError("transport/error", errorText(error), { retryable: true });
          if (!normalized.retryable && this.pendingSends.delete(entry.requestId)) {
            clearTimeout(entry.timer);
            entry.reject(normalized);
          }
          // Retryable failures stay queued for the next reconnect (same requestId).
        }
      }
    } finally {
      this.flushingSends = false;
      if (this.pendingSends.size === 0) {
        this.clearOutboxRetryTimer();
      } else if (this.connection === connection && connection.isReady) {
        this.scheduleOutboxRetry(connection);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Session operations
  // -------------------------------------------------------------------------

  private requireConnection(): ProtocolConnection {
    const connection = this.connection;
    if (connection === null || !connection.isReady) {
      throw new ClientProtocolError("protocol/not-ready", "尚未连接到电脑", { retryable: true });
    }
    return connection;
  }

  invalidateSessionLists(): void {
    this.sessionListEpoch += 1;
    this.sessionListReads.clear();
  }

  private sessionListRead<T extends SessionSummary[] | SessionListPageValue>(key: string, read: () => Promise<T>): Promise<T> {
    const existing = this.sessionListReads.get(key);
    if (existing !== undefined) return existing as Promise<T>;
    const pending = read().finally(() => { if (this.sessionListReads.get(key) === pending) this.sessionListReads.delete(key); });
    this.sessionListReads.set(key, pending);
    return pending;
  }

  async refreshSessions(options: ListSessionsOptions = {}): Promise<SessionSummary[]> {
    const connection = this.requireConnection();
    const epoch = this.sessionListEpoch;
    const key = JSON.stringify([epoch, connection.hello?.generation, "list", options.archived ?? "hide"]);
    const items = await this.sessionListRead(key, () => connection.listSessions(options));
    if (!this.isStale(connection) && epoch === this.sessionListEpoch) this.sessionsValue = items;
    return items;
  }

  refreshSessionPage(options: SessionListPageArgs = {}): Promise<SessionListPageValue> {
    const connection = this.requireCapability("session/list/page");
    const key = JSON.stringify([this.sessionListEpoch, connection.hello?.generation, "page", options.archived ?? "hide",
      options.workspaceId ?? null, options.query?.trim() ?? "", options.cursor ?? null, options.limit ?? 50]);
    return this.sessionListRead(key, () => connection.listSessionPage(options));
  }

  /**
   * `workspace/list` (protocol §5.8.1). Returns null when the host does not
   * advertise the capability, so callers fall back to a flat session list
   * instead of surfacing an error the user cannot act on.
   */
  async refreshWorkspaces(): Promise<WorkspaceListValue | null> {
    const connection = this.requireConnection();
    const caps = connection.hello?.caps;
    if (caps === undefined || !caps.includes("workspace/list")) return null;
    this.workspacesValue = await connection.listWorkspaces();
    return this.workspacesValue;
  }

  get capabilities(): string[] {
    const connection = this.connection;
    const strict = new Set<string>([CAP_PLUGIN_INTERACTIONS, ...SCHEDULE_CAPABILITIES]);
    return (connection?.hello?.caps ?? []).filter(cap => !strict.has(cap) || connection?.caps.includes(cap));
  }

  /**
   * Attachment limits (protocol §5.10.1). Values come from `hello_ok.limits`;
   * before connecting (or on a host that advertised none) the frozen defaults
   * apply so pickers can still cap image size locally.
   */
  get attachmentLimits(): AttachmentLimits {
    const limits = this.connection?.limits;
    if (limits === undefined) return { ...DEFAULT_ATTACHMENT_LIMITS };
    return {
      maxBytes: limits.attachmentMaxBytes,
      chunkBytes: limits.attachmentChunkBytes,
      maxCount: limits.attachmentMaxCount,
      ttlMs: limits.attachmentTtlMs,
    };
  }

  private requireCapability(capability: string): ProtocolConnection {
    const connection = this.requireConnection();
    if (!connection.hello?.caps.includes(capability)) {
      throw new ClientProtocolError("control/unsupported", `这台电脑不支持 ${capability}`, { retryable: false });
    }
    return connection;
  }

  async controlCatalog(): Promise<ControlCatalog | null> {
    this.requireConnection();
    if (!this.capabilities.includes("control/catalog")) return null;
    return this.requireCapability("control/catalog").rpc("control/catalog", {});
  }

  async commandList(sessionId: string): Promise<MethodValueMap["command/list"] | null> {
    this.requireConnection();
    if (!this.capabilities.includes("command/list")) return null;
    return this.requireCapability("command/list").rpc("command/list", { sessionId });
  }

  async skillList(target: string | { draft: true; workspaceId?: string }): Promise<MethodValueMap["skill/list"] | null> {
    this.requireConnection();
    if (!this.capabilities.includes("skill/list")) return null;
    const args = typeof target === "string" ? { sessionId: target } : {
      draft: true as const,
      ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
    };
    return this.requireCapability("skill/list").rpc("skill/list", args);
  }

  async executeCommand(args: MethodArgsMap["command/execute"]): Promise<MethodValueMap["command/execute"]> {
    return this.requireCapability("command/execute").rpc("command/execute", args);
  }

  async sessionSettings(sessionId: string): Promise<SessionControlSettings | null> {
    this.requireConnection();
    if (!this.capabilities.includes("session/settings/get")) return null;
    return this.requireCapability("session/settings/get").rpc("session/settings/get", { sessionId });
  }

  async updateSessionSettings(patch: SessionSettingsPatch): Promise<SessionControlSettings> {
    return this.requireCapability("session/settings/update").rpc("session/settings/update", patch);
  }

  private async currentRpc<K extends keyof MethodArgsMap>(capability: string, method: K, args: MethodArgsMap[K], decode: (value: unknown) => MethodValueMap[K]): Promise<MethodValueMap[K]> {
    const connection = this.requireCapability(capability);
    if (!connection.caps.includes(capability)) throw new ClientProtocolError("control/unsupported", `这台电脑未协商 ${capability}`, { retryable: false });
    const value = await connection.rpc(method, args);
    if (this.isStale(connection) || !connection.isReady) {
      throw new ClientProtocolError("protocol/not-authenticated", "操作所属连接已经变化，请核对实际状态；不会自动重试", { retryable: false });
    }
    return decode(value);
  }
  async scheduleCatalog(): Promise<MethodValueMap["schedule/catalog"]> {
    return this.currentRpc("schedule/read", "schedule/catalog", {}, decodeScheduleCatalogValue);
  }
  async scheduleGet(args: MethodArgsMap["schedule/get"]): Promise<MethodValueMap["schedule/get"]> {
    return this.currentRpc("schedule/read", "schedule/get", parseScheduleGetArgs(args), decodeScheduleValue);
  }
  async scheduleHistory(args: MethodArgsMap["schedule/history"]): Promise<MethodValueMap["schedule/history"]> {
    return this.currentRpc("schedule/history", "schedule/history", parseScheduleHistoryArgs(args), decodeScheduleHistoryValue);
  }
  async scheduleUpdate(args: MethodArgsMap["schedule/update"]): Promise<MethodValueMap["schedule/update"]> {
    return this.currentRpc("schedule/update", "schedule/update", parseScheduleUpdateArgs(args), decodeScheduleValue);
  }
  async scheduleDelete(args: MethodArgsMap["schedule/delete"]): Promise<MethodValueMap["schedule/delete"]> {
    return this.currentRpc("schedule/delete", "schedule/delete", parseScheduleTransitionArgs(args), decodeScheduleDeleteValue);
  }
  async schedulePause(args: MethodArgsMap["schedule/pause"]): Promise<MethodValueMap["schedule/pause"]> {
    return this.currentRpc("schedule/pause", "schedule/pause", parseScheduleTransitionArgs(args), decodeScheduleTransitionValue);
  }
  async scheduleResume(args: MethodArgsMap["schedule/resume"]): Promise<MethodValueMap["schedule/resume"]> {
    return this.currentRpc("schedule/resume", "schedule/resume", parseScheduleTransitionArgs(args), decodeScheduleTransitionValue);
  }
  async scheduleRun(args: MethodArgsMap["schedule/run"]): Promise<MethodValueMap["schedule/run"]> {
    return this.currentRpc("schedule/run", "schedule/run", parseScheduleRunArgs(args), decodeScheduleRunValue);
  }
  async pluginInteractions(sessionId: string): Promise<MethodValueMap["plugin/interactions/list"]> {
    return this.currentRpc(CAP_PLUGIN_INTERACTIONS, "plugin/interactions/list", parsePluginInteractionsListArgs({ sessionId }), parsePluginInteractionListValue);
  }
  async invokePluginInteraction(args: MethodArgsMap["plugin/interactions/invoke"]): Promise<MethodValueMap["plugin/interactions/invoke"]> {
    return this.currentRpc(CAP_PLUGIN_INTERACTIONS, "plugin/interactions/invoke", parsePluginInteractionsInvokeArgs(args), parsePluginInteractionInvokeValue);
  }
  async cancelPluginInteraction(args: MethodArgsMap["plugin/interactions/cancel"]): Promise<MethodValueMap["plugin/interactions/cancel"]> {
    return this.currentRpc(CAP_PLUGIN_INTERACTIONS, "plugin/interactions/cancel", parsePluginInteractionsCancelArgs(args), (value) => {
      if (!value || typeof value !== "object" || (value as { cancelled?: unknown }).cancelled !== true) throw new ClientProtocolError("protocol/bad-frame", "插件取消响应无效", { retryable: false });
      return { cancelled: true };
    });
  }

  async sessionGoal(sessionId: string): Promise<MethodValueMap["session/goal/get"]> {
    return this.requireCapability("session/goal/get").rpc("session/goal/get", { sessionId });
  }

  async updateSessionGoal(args: MethodArgsMap["session/goal/update"]): Promise<MethodValueMap["session/goal/update"]> {
    return this.requireCapability("session/goal/update").rpc("session/goal/update", args);
  }

  async sessionProjections(sessionId: string): Promise<ProjectionValue> {
    return this.requireCapability("session/projections").rpc("session/projections", { sessionId });
  }

  /**
   * Pending-inbox mutation (protocol §5.13).
   *
   * Gated on `session/queue` so a host that never advertised the verb is refused
   * locally instead of answering `protocol/unknown-method`. Never auto-retried:
   * the host commits the mutation durably, and a blind retry of a `steer` could
   * interrupt a turn that already moved on.
   */
  async updateSessionQueue(args: MethodArgsMap["session/queue/update"]): Promise<MethodValueMap["session/queue/update"]> {
    return this.requireCapability(CAP_SESSION_QUEUE).rpc("session/queue/update", args);
  }

  private activityConnection(capability: string): ProtocolConnection {
    const connection = this.requireConnection();
    if (!connection.hello?.caps.includes(capability)) {
      throw new ClientProtocolError("activity/unsupported", "这台电脑不支持此会话活动功能", { retryable: false });
    }
    return connection;
  }

  async sessionActivity(sessionId: string): Promise<MethodValueMap["session/activity"]> {
    return this.activityConnection("session/activity").rpc("session/activity", { sessionId });
  }

  async subagentHistory(args: MethodArgsMap["session/activity/history"]): Promise<MethodValueMap["session/activity/history"]> {
    return this.activityConnection("session/activity/history").rpc("session/activity/history", args);
  }

  async jobOutput(args: MethodArgsMap["session/job/output"]): Promise<MethodValueMap["session/job/output"]> {
    return this.activityConnection("session/job/output").rpc("session/job/output", args);
  }

  async killJob(args: MethodArgsMap["session/job/kill"]): Promise<MethodValueMap["session/job/kill"]> {
    // Cancellation is admitted once; never auto-retry an ambiguous response.
    return this.activityConnection("session/job/kill").rpc("session/job/kill", args);
  }

  async sessionAttachment(args: MethodArgsMap["session/attachment"]): Promise<MethodValueMap["session/attachment"]> {
    const connection = this.activityConnection("session/attachment");
    const value = await connection.rpc("session/attachment", parseSessionAttachmentArgs(args), 30_000);
    if (this.isStale(connection) || !connection.isReady) throw new ClientProtocolError("session/attachment-unavailable", "图片所属连接已变化", { retryable: false });
    return parseSessionAttachmentValue(value);
  }

  async fileStat(args: MethodArgsMap["file/stat"]): Promise<MethodValueMap["file/stat"]> {
    return this.requireConnection().rpc("file/stat", args);
  }

  async fileRead(args: MethodArgsMap["file/read"]): Promise<MethodValueMap["file/read"]> {
    // A window is bounded disk I/O over a pinned socket; 30s leaves room for
    // relay latency without inviting an hour-long hang.
    return this.requireConnection().rpc("file/read", args, 30_000);
  }

  async fileReadAbort(args: MethodArgsMap["file/read/abort"]): Promise<MethodValueMap["file/read/abort"]> {
    // Idempotent cooperative no-op on the host; never auto-retried.
    return this.requireConnection().rpc("file/read/abort", args);
  }

  async filePreviewStat(args: MethodArgsMap["file/preview/stat"]): Promise<MethodValueMap["file/preview/stat"]> {
    return this.activityConnection("file/preview").rpc("file/preview/stat", args, 120_000);
  }

  async filePreviewRead(args: MethodArgsMap["file/preview/read"]): Promise<MethodValueMap["file/preview/read"]> {
    return this.activityConnection("file/preview").rpc("file/preview/read", args, 30_000);
  }

  async filePreviewAbort(args: MethodArgsMap["file/preview/abort"]): Promise<MethodValueMap["file/preview/abort"]> {
    return this.activityConnection("file/preview").rpc("file/preview/abort", args);
  }

  async fileResourceStat(args: MethodArgsMap["file/resource/stat"]): Promise<MethodValueMap["file/resource/stat"]> {
    return this.activityConnection("file/resource").rpc("file/resource/stat", args, 30_000);
  }

  async fileResourceRead(args: MethodArgsMap["file/resource/read"]): Promise<MethodValueMap["file/resource/read"]> {
    return this.activityConnection("file/resource").rpc("file/resource/read", args, 30_000);
  }

  async fileResourceAbort(args: MethodArgsMap["file/resource/abort"]): Promise<MethodValueMap["file/resource/abort"]> {
    return this.activityConnection("file/resource").rpc("file/resource/abort", args);
  }

  /**
   * Device tool execution seam (§5.12): bound by bootstrap to the
   * DeviceExecutor over the native kernel. Absent ⇒ dispatched device calls
   * are refused with device/unavailable instead of silently dropping.
   */
  deviceExecutor: { handle(args: { callId: string; tool: string; args: Record<string, unknown>; deadlineMs?: number }, respond: (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }) => void, sink?: { sendDeviceResult(input: { callId: string; ok: boolean; value?: unknown; error?: { code: string; message?: string; retryable?: boolean }; durationMs?: number }): void }): Promise<void>; cancel(callId: string): void; cancelAll?(): void; toolStates(): Promise<Array<{ id: string; v: number; state: "granted" | "partial" | "denied" | "unavailable" | "unsupported"; granted?: string[] }>> } | null = null;

  private async handleDeviceControl(connection: ProtocolConnection, method: DeviceControlMethod, args: Record<string, unknown>): Promise<unknown> {
    if (this.isStale(connection) || !connection.isReady || !connection.caps.includes(CAP_DEVICE_CONTROL_V2)) {
      throw new ClientProtocolError("device/offline", "控制请求所属连接已结束或未协商", { retryable: false });
    }
    const adapter = this.deviceControlRuntime;
    const host = this.currentHostValue;
    const hello = connection.hello;
    if (!adapter || !host || !hello) throw new ClientProtocolError("device/unavailable", "控制内核不可用", { retryable: false });
    let entry = this.controlConnections.get(connection);
    if (!entry) {
      const token = this.connectionToken;
      const next: ControlConnectionEntry = {
        closed: false,
        pending: Promise.resolve().then(async () => {
          const identity = await this.options.crypto.ensureIdentity();
          if (next.closed || this.isStale(connection)) throw new ClientProtocolError("device/offline", "连接已结束", { retryable: false });
          const sourceId = "host:" + host.hostId + ":" + host.bindingId;
          const connectionId = "conn:" + [...sha256(new TextEncoder().encode(JSON.stringify([host.hostId, host.bindingId, hello.hostBootId, hello.generation, token])))].map((n) => n.toString(16).padStart(2, "0")).join("");
          await connection.bindControlIdentity({ sourceId, connectionId });
          if (next.closed || this.isStale(connection)) throw new ClientProtocolError("device/offline", "连接已结束", { retryable: false });
          const runtime = await adapter.connect({
            sourceId,
            hostId: host.hostId, bindingId: host.bindingId,
            hostBootId: hello.hostBootId,
            connectionId,
            generation: hello.generation, deviceId: identity.deviceId,
            authLeaseExpiresAt: Math.min(hello.binding.certificateExpiresAt, hello.binding.authLeaseExpiresAt ?? Number.MAX_SAFE_INTEGER),
          });
          next.runtime = runtime;
          if (next.closed || this.isStale(connection)) {
            await runtime.disconnect();
            throw new ClientProtocolError("device/offline", "连接已结束", { retryable: false });
          }
          next.unsubscribe = runtime.subscribe((event) => {
            if (next.closed || this.isStale(connection)) return;
            try { connection.sendDeviceControlEvent(event); } catch { this.log("control event transport unavailable"); }
          });
          return runtime;
        }),
      };
      entry = next;
      this.controlConnections.set(connection, next);
    }
    const runtime = await entry.pending;
    if (entry.closed || this.isStale(connection)) throw new ClientProtocolError("device/offline", "连接已结束", { retryable: false });
    const result = await runtime.rpc(method, args);
    if (entry.closed || this.isStale(connection)) throw new ClientProtocolError("device/offline", "结果所属连接已结束", { retryable: false });
    return result;
  }

  private endControlConnection(connection: ProtocolConnection): void {
    const entry = this.controlConnections.get(connection);
    if (!entry || entry.closed) return;
    entry.closed = true;
    entry.unsubscribe?.();
    this.controlConnections.delete(connection);
    if (entry.runtime) {
      try { void Promise.resolve(entry.runtime.disconnect()).catch(() => this.log("control cleanup failed")); }
      catch { this.log("control cleanup failed"); }
    }
  }

  private handleDeviceCall(
    connection: ProtocolConnection,
    args: DeviceToolCallArgs,
    respond: (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }) => void,
  ): void {
    if (this.isStale(connection)) {
      respond({ ok: false, code: "device/offline", message: "设备请求所属连接已结束" });
      return;
    }
    if (this.deviceControlRuntime !== null) {
      respond({ ok: false, code: "device/version-unsupported", message: "手机已启用按来源任务授权，请升级电脑端并使用 device-control/v2；旧的全局授权不能用于此调用" });
      return;
    }
    const executor = this.deviceExecutor;
    if (executor === null) {
      respond({ ok: false, code: "device/unavailable", message: "此构建未启用设备工具" });
      return;
    }
    void executor.handle(args, respond, {
      sendDeviceResult: (input) => {
        // A late result never moves to the replacement connection.
        if (this.isStale(connection)) return;
        connection.sendDeviceResult({ callId: input.callId, ok: input.ok, value: input.value, durationMs: input.durationMs, ...(input.error === undefined ? {} : { error: { code: input.error.code, message: input.error.message ?? input.error.code, retryable: input.error.retryable ?? false } }) });
      },
    }).catch((error: unknown) => {
      this.log("device call failed: " + (error instanceof Error ? error.message : String(error)));
    });
  }

  /** Final device-call outcome for the active connection (executor sink). */
  sendDeviceResult(input: { callId: string; ok: boolean; value?: unknown; error?: { code: string; message?: string; retryable?: boolean }; durationMs?: number }): void {
    try {
      this.connection?.sendDeviceResult({
        callId: input.callId,
        ok: input.ok,
        ...(input.value === undefined ? {} : { value: input.value }),
        ...(input.error === undefined
          ? {}
          : { error: { code: input.error.code, message: input.error.message ?? input.error.code, retryable: input.error.retryable ?? false } }),
        ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
      });
    } catch (error) {
      this.log("device result send failed: " + (error instanceof Error ? error.message : String(error)));
    }
  }

  private async reportDeviceCapabilities(connection: ProtocolConnection): Promise<void> {
    // v2 resource metadata is released only through its source-bound task view.
    if (this.deviceControlRuntime !== null) return;
    const executor = this.deviceExecutor;
    if (executor === null) return;
    const caps = connection.hello?.caps;
    if (caps === undefined || !caps.includes(CAP_DEVICE)) return;
    try {
      const tools = await executor.toolStates();
      await connection.rpc("device/capabilities", { tools });
    } catch (error) {
      this.log("device/capabilities report failed: " + (error instanceof Error ? error.message : String(error)));
    }
  }

  /** Report per-tool platform states; the bridge intersects with its grants. */
  async deviceCapabilities(args: MethodArgsMap["device/capabilities"]): Promise<MethodValueMap["device/capabilities"]> {
    return this.requireConnection().rpc("device/capabilities", args);
  }

  async deviceGrant(args: MethodArgsMap["device/grant"]): Promise<MethodValueMap["device/grant"]> {
    return this.requireConnection().rpc("device/grant", args);
  }

  async deviceRevoke(args: MethodArgsMap["device/revoke"]): Promise<MethodValueMap["device/revoke"]> {
    return this.requireConnection().rpc("device/revoke", args);
  }

  async createSession(options: CreateSessionOptions = {}): Promise<CreateSessionResult> {
    // Non-idempotent (§4.4): never auto-retried; the UI reconciles via list.
    return this.requireConnection().createSession(options);
  }

  async openSession(sessionId: string): Promise<{ subId: string; snapshot: SessionSnapshot; bufferedEvents?: EventFrame[] }> {
    // Coalesce concurrent opens of the SAME session onto one subscription. The
    // store's subscribe path and the reconnect/resync path can both ask within
    // the same tick, and a duplicate `session/subscribe` costs a whole extra
    // snapshot frame — the most expensive single transfer in the protocol.
    const inFlight = this.openingSessions.get(sessionId);
    if (inFlight !== undefined) return inFlight;
    const opening = this.openSessionOnce(sessionId);
    this.openingSessions.set(sessionId, opening);
    try {
      return await opening;
    } finally {
      if (this.openingSessions.get(sessionId) === opening) this.openingSessions.delete(sessionId);
    }
  }

  private async openSessionOnce(sessionId: string): Promise<{ subId: string; snapshot: SessionSnapshot; bufferedEvents?: EventFrame[] }> {
    const connection = this.requireConnection();
    const buffered = this.recoverySnapshots.get(sessionId);
    const generation = connection.hello?.generation ?? 0;
    if (buffered !== undefined && buffered.generation === generation) {
      // Recovery already subscribed this session; hand the snapshot to the store
      // instead of opening a second subscription.
      this.recoverySnapshots.delete(sessionId);
      this.activeSessionIdValue = sessionId;
      this.activeSubId = buffered.subId;
      this.sessionCursors.set(sessionId, buffered.snapshot.cursor);
      return {
        subId: buffered.subId,
        snapshot: buffered.snapshot,
        ...(buffered.bufferedEvents.length > 0 ? { bufferedEvents: buffered.bufferedEvents } : {}),
      };
    }
    this.recoverySnapshots.clear();
    if (this.activeSessionIdValue !== null && this.activeSessionIdValue !== sessionId) {
      await this.closeSession(this.activeSessionIdValue);
    }
    const value = await connection.subscribe(sessionId, { assistantStream: true });
    this.activeSessionIdValue = sessionId;
    this.activeSubId = value.subId;
    this.sessionCursors.set(sessionId, value.snapshot.cursor);
    return { subId: value.subId, snapshot: value.snapshot };
  }

  async closeSession(sessionId: string): Promise<void> {
    const connection = this.connection;
    const activeSubId = this.activeSubId;
    if (connection !== null && connection.isReady && this.activeSessionIdValue === sessionId && activeSubId !== null) {
      try {
        await connection.unsubscribe(activeSubId);
      } catch (error) {
        this.log("unsubscribe failed: " + errorText(error));
      }
    }
    this.recoverySnapshots.delete(sessionId);
    if (this.activeSessionIdValue === sessionId) {
      this.activeSessionIdValue = null;
      this.activeSubId = null;
    }
  }

  async loadHistory(sessionId: string, beforeSeq: number): Promise<SessionPage> {
    const connection = this.requireConnection();
    const subId = connection.subIdForSession(sessionId);
    const lastSeq = subId === null ? null : connection.lastSeqFor(subId);
    const throughSeq = lastSeq ?? this.sessionCursors.get(sessionId);
    if (throughSeq === undefined || throughSeq === null) {
      throw new ClientProtocolError("protocol/no-subscription", "会话尚未打开，无法翻页", { retryable: false });
    }
    return connection.history({ sessionId, throughSeq, beforeSeq, maxMessages: 50 });
  }

  async sendMessage(
    sessionId: string,
    text: string,
    mode: "queue" | "steer",
    requestId?: string,
  ): Promise<MethodValueMap["session/send"]> {
    const stableRequestId = requestId ?? (await this.newSendRequestId());
    return this.sendContent(sessionId, stableRequestId, [{ type: "text", text }], mode);
  }

  /**
   * `session/send` with an explicit content array (protocol §5.3/§5.10).
   * Text-only sends delegate here, so both share the same offline outbox,
   * 120s unconfirmed-send window and stable-requestId idempotency (§4.4).
   */
  async sendContent(
    sessionId: string,
    requestId: string,
    content: SendContentPart[],
    mode: "queue" | "steer",
  ): Promise<MethodValueMap["session/send"]> {
    if (!Array.isArray(content) || content.length === 0) {
      throw new ClientProtocolError("protocol/args-invalid", "发送内容不能为空", { retryable: false });
    }
    for (const part of content) {
      if (part.type === "text") {
        if (typeof part.text !== "string" || part.text.trim().length === 0) {
          throw new ClientProtocolError("protocol/args-invalid", "文本内容不能为空", { retryable: false });
        }
      } else if (part.type === "image" || part.type === "file") {
        if (typeof part.attachmentId !== "string" || part.attachmentId.length === 0) {
          throw new ClientProtocolError("protocol/args-invalid", "附件引用缺少 attachmentId", { retryable: false });
        }
      } else {
        throw new ClientProtocolError("protocol/args-invalid", "未知的内容类型", { retryable: false });
      }
    }
    if (typeof requestId !== "string" || !/^[A-Za-z0-9._-]{8,128}$/.test(requestId)) {
      throw new ClientProtocolError("protocol/args-invalid", "requestId 无效", { retryable: false });
    }
    const stableContent = content.map((part) => ({ ...part }));
    const connection = this.connection;
    if (connection === null || !connection.isReady) {
      if (this.currentHostValue === null || this.stopped) {
        throw new ClientProtocolError("protocol/not-ready", "尚未连接到电脑", { retryable: true });
      }
      // Offline: queue with a stable requestId; flushed after reconnect.
      return this.enqueuePendingSend({ sessionId, requestId, content: stableContent, mode });
    }
    try {
      return await connection.send(sessionId, requestId, stableContent, mode);
    } catch (error) {
      const normalized =
        error instanceof ClientProtocolError
          ? error
          : new ClientProtocolError("transport/error", errorText(error), { retryable: true });
      const transportFailure =
        normalized.code === "transport/closed" || normalized.code === "transport/timeout" || normalized.code === "transport/error";
      if (normalized.retryable && transportFailure) {
        const hostBootId = connection.hostBootId;
        return this.enqueuePendingSend({
          sessionId,
          requestId,
          content: stableContent,
          mode,
          ...(hostBootId === undefined ? {} : { hostBootId }),
        });
      }
      throw normalized;
    }
  }

  /**
   * Upload one attachment (protocol §5.10): idempotent begin -> sequential
   * chunks -> commit. A dropped connection keeps the bridge's staged bytes, so
   * the caller retries with the same `localId` and this method resumes from the
   * reported `nextIndex` instead of re-sending the whole file.
   */
  async uploadAttachment(
    sessionId: string,
    input: UploadAttachmentInput,
    onProgress?: (received: number, total: number) => void,
  ): Promise<UploadedAttachment> {
    const connection = this.requireConnection();
    if (!this.capabilities.includes(CAP_ATTACHMENT)) {
      throw new ClientProtocolError("attachment/unavailable", ATTACHMENT_UNAVAILABLE_TEXT, { retryable: false });
    }
    const bytes = input.bytes;
    const total = input.byteLength;
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw new ClientProtocolError("protocol/args-invalid", "附件内容为空", { retryable: false });
    }
    if (!isAttachmentLocalId(input.localId)) {
      throw new ClientProtocolError("protocol/args-invalid", "附件上传标识无效", { retryable: false });
    }
    if (typeof input.name !== "string" || input.name.trim().length === 0) {
      throw new ClientProtocolError("protocol/args-invalid", "附件缺少文件名", { retryable: false });
    }
    if (input.kind !== "image" && input.kind !== "file") {
      throw new ClientProtocolError("protocol/args-invalid", "附件类型无效", { retryable: false });
    }
    if (input.kind === "image" && input.mediaType === undefined) {
      throw new ClientProtocolError("protocol/args-invalid", "图片附件缺少 mediaType", { retryable: false });
    }
    if (!isSafeInteger(total) || total !== bytes.length) {
      throw new ClientProtocolError("protocol/args-invalid", "附件大小与内容不一致", { retryable: false });
    }
    const limits = this.attachmentLimits;
    if (total > limits.maxBytes) {
      throw new ClientProtocolError(
        "attachment/too-large",
        attachmentSizeError(total, limits.maxBytes, input.kind) ?? ATTACHMENT_TOO_LARGE_TEXT,
        { retryable: false },
      );
    }
    const reportProgress = (received: number, size: number): void => {
      if (onProgress === undefined) return;
      try {
        onProgress(Math.max(0, Math.min(received, size)), size);
      } catch {
        // A progress observer must never fail the upload.
      }
    };

    let begin: MethodValueMap["attachment/begin"];
    try {
      begin = await connection.attachmentBegin({
        uploadId: input.localId,
        sessionId,
        kind: input.kind,
        name: input.name,
        ...(input.mediaType === undefined ? {} : { mediaType: input.mediaType }),
        byteLength: total,
      });
    } catch (error) {
      throw this.uploadFailure(error, connection, total, "开始附件上传失败");
    }
    // Never exceed the bridge's chunk budget (raw bytes) or the frozen 96 KiB.
    const chunkBytes = uploadChunkBytes(begin.chunkBytes, limits.chunkBytes);
    let received = begin.received;
    let nextIndex = begin.nextIndex;
    reportProgress(received, total);
    try {
      while (received < total) {
        const slice = bytes.subarray(received, Math.min(received + chunkBytes, total));
        if (slice.length === 0) {
          throw new ClientProtocolError("protocol/bad-frame", "电脑端返回的续传位置超出附件长度", { retryable: false });
        }
        const advanced = await connection.attachmentChunk({
          uploadId: input.localId,
          index: nextIndex,
          data: base64Encode(slice),
        });
        if (advanced.nextIndex <= nextIndex || advanced.received < received || advanced.received > total) {
          throw new ClientProtocolError("protocol/bad-frame", "电脑端未推进附件分片序号", { retryable: false });
        }
        received = advanced.received;
        nextIndex = advanced.nextIndex;
        reportProgress(received, total);
      }
      return await connection.attachmentCommit({ uploadId: input.localId });
    } catch (error) {
      const normalized = this.normalizeError(error, connection.closeInfo);
      if (normalized.retryable) {
        throw this.uploadFailure(normalized, connection, total, "附件上传中断");
      }
      // A non-retryable failure leaves unusable staged bytes behind: abort them
      // so a fresh pick can reuse a clean uploadId. not-found/expired/conflict
      // mean the staging is already gone or belongs to another upload.
      const code = normalized.code;
      if (code !== "attachment/not-found" && code !== "attachment/expired" && code !== "attachment/conflict") {
        await this.abortAttachment(connection, input.localId);
      }
      throw normalized;
    }
  }

  /** Best-effort staged-byte discard; abort is idempotent (§5.10.2). */
  private async abortAttachment(connection: ProtocolConnection, uploadId: string): Promise<void> {
    try {
      await connection.attachmentAbort({ uploadId });
    } catch (error) {
      this.log("attachment/abort failed: " + errorText(error));
    }
  }

  /**
   * Normalize an upload failure: transport drops become retryable
   * `transport/error` (the staged bridge state makes resume safe), everything
   * else keeps its frozen wire/client code.
   */
  private uploadFailure(error: unknown, connection: ProtocolConnection, total: number, prefix: string): ClientProtocolError {
    const normalized = this.normalizeError(error, connection.closeInfo);
    if (!normalized.retryable) return normalized;
    return new ClientProtocolError(
      "transport/error",
      `${prefix}（${formatByteSize(total)}）：${normalized.message}。可重试，将从断点续传。`,
      {
        retryable: true,
        ...(normalized.wire === undefined ? {} : { wire: normalized.wire }),
        ...(normalized.close === undefined ? {} : { close: normalized.close }),
      },
    );
  }

  stopSession(sessionId: string): Promise<MethodValueMap["session/stop"]> {
    // §4.4: session/stop is never auto-retried.
    return this.requireConnection().stop(sessionId);
  }

  async refreshPending(): Promise<{ revision: number; items: PendingItem[] }> {
    const connection = this.requireConnection();
    const list = await connection.pendingList();
    const scopeReset =
      this.lastHostBootId !== undefined &&
      connection.hostBootId !== undefined &&
      this.lastHostBootId !== connection.hostBootId;
    this.lastHostBootId = connection.hostBootId;
    if (scopeReset) {
      this.pendingRevisionValue = 0;
    }
    if (list.revision >= this.pendingRevisionValue) this.pendingRevisionValue = list.revision;
    this.emit(() =>
      this.events.onPendingReconciled?.({
        revision: list.revision,
        items: list.items,
        scopeReset,
      }),
    );
    return list;
  }

  answerApproval(pendingId: string, value: AnswerValue): Promise<RespondValue> {
    return this.requireConnection().respondApproval(pendingId, value);
  }

  answerQuestion(pendingId: string, answers: QuestionAnswerItem[]): Promise<RespondValue> {
    return this.requireConnection().respondQuestion(pendingId, answers);
  }

  // -------------------------------------------------------------------------
  // Additive helpers for the UI / e2e (not part of contracts/client.ts)
  // -------------------------------------------------------------------------

  async renameSession(sessionId: string, title: string): Promise<MethodValueMap["session/rename"]> {
    return this.requireConnection().rpc("session/rename", { sessionId, title }, 30_000);
  }

  // -------------------------------------------------------------------------
  // Session organization (protocol §5.8.2/§5.8.4)
  // -------------------------------------------------------------------------
  //
  // Non-idempotent per §4.4: no auto-retry here. The store owns the user-facing
  // retry/undo decision, and a failure propagates the frozen WireError code
  // (`session/active` when the host refuses to archive a running session).

  async archiveSession(sessionId: string, options: { stopActivity?: boolean } = {}): Promise<string[]> {
    return this.requireConnection().archiveSession(sessionId, options);
  }

  async unarchiveSession(sessionId: string): Promise<string[]> {
    return this.requireConnection().unarchiveSession(sessionId);
  }

  async pinSession(sessionId: string): Promise<string[]> {
    return this.requireConnection().pinSession(sessionId);
  }

  async unpinSession(sessionId: string): Promise<string[]> {
    return this.requireConnection().unpinSession(sessionId);
  }

  /**
   * `session/reorder`. The bridge derives the container from registry ownership
   * and returns it (possibly the `"__ungrouped__"` sentinel); the phone treats
   * it as opaque and re-reads the authoritative order via `session/list`.
   */
  async reorderSession(sessionId: string, beforeSessionId?: string): Promise<{ workspaceId: string; sessionIds: string[] }> {
    return this.requireConnection().reorderSession(sessionId, beforeSessionId);
  }

  async forkSession(sessionId: string): Promise<{ sessionId: string }> {
    return this.requireConnection().forkSession(sessionId);
  }

  async refreshGatewayPresence(hosts: HostBinding[]): Promise<GatewayHostPresence[]> {
    const groups = new Map<string, { url: string; pin: string }>();
    for (const host of hosts) {
      if (!hostHasGateway(host) || host.gatewayUrl === undefined || host.gatewayPin === undefined) continue;
      groups.set(this.gatewaySessionKey(host.gatewayUrl, host.gatewayPin), { url: host.gatewayUrl, pin: host.gatewayPin });
    }
    if (groups.size === 0) return [];
    const seen = new Map<string, GatewayHostPresence>();
    for (const group of groups.values()) {
      try {
        let token: string;
        const key = this.gatewaySessionKey(group.url, group.pin);
        const cached = this.gatewaySessions.get(key);
        if (cached !== undefined && cached.expiresAt > this.now() + 30_000) {
          token = cached.sessionToken;
        } else {
          const session = await issueGatewaySession(this.gatewayAuthDeps(), group.url, group.pin);
          this.gatewaySessions.set(key, session);
          token = session.sessionToken;
        }
        let items;
        try {
          items = await listGatewayHosts(this.gatewayAuthDeps(), group.url, group.pin, token);
        } catch (error) {
          const normalized = this.normalizeError(error, undefined);
          if (normalized.code === "gateway/unauthorized") {
            this.gatewaySessions.delete(key);
            const session = await issueGatewaySession(this.gatewayAuthDeps(), group.url, group.pin);
            this.gatewaySessions.set(key, session);
            items = await listGatewayHosts(this.gatewayAuthDeps(), group.url, group.pin, session.sessionToken);
          } else {
            throw normalized;
          }
        }
        for (const item of items) {
          seen.set(item.hostId, {
            hostId: item.hostId,
            online: item.online,
            ...(item.lastSeenAt === undefined ? {} : { lastSeenAt: item.lastSeenAt }),
          });
        }
      } catch (error) {
        this.log("gateway presence failed: " + errorText(error));
      }
    }
    return [...seen.values()];
  }

  async searchSessions(query: string): Promise<MethodValueMap["session/search"]> {
    return this.requireConnection().rpc("session/search", { query }, 30_000);
  }

  async hostInfo(): Promise<MethodValueMap["host/info"]> {
    return this.requireConnection().rpc("host/info", {}, 15_000);
  }

  /** Raw RPC escape hatch (mobile/v1 whitelist still applies on the bridge). */
  async rpc<K extends keyof MethodValueMap & keyof MethodArgsMap>(
    method: K,
    args: MethodArgsMap[K],
    timeoutMs?: number,
  ): Promise<MethodValueMap[K]> {
    return this.requireConnection().rpc(method, args, timeoutMs);
  }
}

/** Create the App's mobile/v1 client facade (contracts/client.ts). */
export function createAppClient(options: CreateAppClientOptions): AppClient {
  return new AppClientImpl(options);
}
