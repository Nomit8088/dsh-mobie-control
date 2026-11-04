/**
 * mobile/v1 protocol connection for the App client: challenge/hello handshake,
 * RPC multiplexing, heartbeat, subscriptions, assistant-stream validation and
 * pending-interaction fan-out.
 *
 * References:
 *   - docs/shared/protocol.md §2.3/§2.5/§2.8 connection order, heartbeat, close codes
 *   - §3.3.1–§3.3.4 challenge/hello/hello_ok and the frozen signing contexts
 *   - §4.1–§4.5 frames, errors, idempotency, ordering
 *   - §5/§6 subscribe + durable events + assistant revision/index rules
 *   - §7 pending frames
 *   - §8.6 revocation
 *   - docs/shared/implementation-facts.md §C2 (assistant-stream revision/index/retire)
 *
 * Security invariants:
 *   - the transport must already have verified the TLS SPKI pin before the
 *     socket is usable; a challenge is additionally verified against the
 *     paired hostPubKey *before* any device-identifying frame (hello) is sent.
 *   - the device private key never enters this module: all signatures go
 *     through `DeviceCrypto.signText`.
 *   - logs never contain tokens, pair codes, signatures or private keys.
 */
import {
  CAP_NOTIFICATION_SUBSCRIBE,
  parseNotificationEventFrame,
  type NotificationEventFrame,
  DEFAULT_LIMITS,
  CAP_DEVICE_CONTROL_V2,
  CAP_E2EE_V1,
  E2eeSession,
  createE2eeEphemeral,
  e2eeAcceptTranscript,
  e2eeHelloTranscript,
  readE2eeAccept,
  type E2eeEphemeral,
  parseDeviceControlRequest,
  type DeviceControlEventFrame,
  type DeviceControlMethod,
  MAX_INBOUND_FRAME_BYTES,
  PROTOCOL_VERSION,
  authProofContext,
  b64urlEncode,
  frameByteLength,
  hostProofContext,
  relayProofContext,
  type AnswerValue,
  type ApprovalRequestFrame,
  type ArchivedFilter,
  type AssistantFrame,
  type AttachmentKind,
  type BindingRevokedFrame,
  type ByeFrame,
  type ChallengeFrame,
  type RelayChallengeFrame,
  type RelayHelloFrame,
  type RelayHelloOkFrame,
  type DeviceToolCallArgs,
  type DeviceToolCallFrame,
  type DeviceToolCancelFrame,
  type DeviceToolProgressFrame,
  type DeviceToolResultFrame,
  type ErrorFrame,
  type EventFrame,
  type HelloFrame,
  type HelloOkFrame,
  type ImageMediaType,
  type InteractionClosedFrame,
  type Limits,
  type MethodArgsMap,
  type MethodValueMap,
  type PendingItem,
  type PongFrame,
  type QuestionAnswerItem,
  type QuestionRequestFrame,
  type ReqFrame,
  type ResFrame,
  type RespondValue,
  type SendContentPart,
  type SessionPage,
  type SessionSnapshot,
  type SessionSummary,
  type SessionListPageArgs,
  type SessionListPageValue,
  type SubEndFrame,
  type UploadedAttachment,
  type WireError,
  type WorkspaceListValue,
  type WorkspaceSummary,
} from "@dsh-mobile/protocol";
import type { DeviceCrypto, DeviceIdentity } from "../contracts/crypto.ts";
import type { HostBinding } from "../contracts/host.ts";
import type { PinnedSocket, PinnedTransport } from "../contracts/transport.ts";
import { isSupportedImageMediaType } from "../attachments/limits.ts";
import { verifyBindingCertificate, type CertificateFailure } from "./certificate.ts";
import { ClientProtocolError, isRetryableCloseCode, type ClientProtocolErrorOptions, type CloseInfo } from "./errors.ts";

/** Caps the App requires from the bridge; sent in hello (§3.3.2 / §3.5). */
export const DEFAULT_CLIENT_CAPS: readonly string[] = [
  "host/info",
  // Workspace and DSH configuration verbs are discovered from hello_ok.caps.
  // Do not require them during hello: old/non-web hosts reject unknown caps.
  "session/list",
  "session/create",
  "session/history",
  "session/send",
  "session/stop",
  "session/subscribe",
  "session/projections",
  "pending/list",
  "approval",
  "question",
];

/** Per-method RPC deadlines (§4.2 allows subscribe/send/create up to 60s). */
const METHOD_TIMEOUT_OVERRIDES: Readonly<Record<string, number>> = {
  "session/subscribe": 60_000,
  "session/send": 60_000,
  "session/create": 60_000,
  "session/fork": 60_000,
  "session/history": 30_000,
};

const HANDSHAKE_TIMEOUT_MS = 15_000;
const CLOSE_FALLBACK_MS = 1_500;
const MAX_TRACKED_ATTEMPTS = 64;
/** Client-local waiting budget; independent of the host's maxInFlight limit. */
export const DEFAULT_MAX_QUEUED_REQUESTS = 64;
const MAX_TIMER_MS = 2_147_483_647;

type TimerHandle = ReturnType<typeof setTimeout>;

function unrefTimer(handle: TimerHandle): void {
  // React Native timers are numbers; Node timers expose unref(). Guarded so the
  // same code runs in both runtimes.
  const candidate = handle as unknown as { unref?: () => void };
  if (typeof candidate.unref === "function") candidate.unref();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function normalizeLimits(raw: unknown): Limits {
  const limits: Limits = { ...DEFAULT_LIMITS };
  if (!isRecord(raw)) return limits;
  for (const key of Object.keys(limits) as Array<keyof Limits>) {
    const value = raw[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) limits[key] = value;
  }
  return limits;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Callback + option surface
// ---------------------------------------------------------------------------

export interface ConnectionCallbacks {
  /** A matching application pong measured using the local clock. */
  onRoundTrip?: (elapsedMs: number) => void;
  /** Local metadata only: no method names, IDs, arguments or response contents. */
  onRpcDiagnostic?: (value: import("../contracts/client.ts").RpcDiagnostic) => void;
  onEvent?: (frame: EventFrame) => void;
  onAssistant?: (frame: AssistantFrame) => void;
  onSubEnd?: (frame: SubEndFrame) => void;
  onNotification?: (frame: NotificationEventFrame) => void;
  onApproval?: (frame: ApprovalRequestFrame) => void;
  onQuestion?: (frame: QuestionRequestFrame) => void;
  onInteractionClosed?: (frame: InteractionClosedFrame) => void;
  onBindingRevoked?: (frame: BindingRevokedFrame) => void;
  onBye?: (frame: ByeFrame) => void;
  /** A durable subscription lost sequencing; it has been dropped (§6.5). */
  onResyncRequired?: (sessionId: string, reason: string) => void;
  /** Assistant stream violated revision/index rules; re-subscribe (§6.3/§6.5). */
  onAssistantRebaseline?: (sessionId: string, attemptId: string, reason: string) => void;
  /** The connection ended (exactly once). */
  onClose?: (info: CloseInfo) => void;
  /** Raw server frames, for e2e/wire assertions (not used by the App UI). */
  onFrame?: (frame: ServerFrame) => void;
  /**
   * Bridge→phone device tool call (§5.12). `respond` acknowledges or fast-
   * refuses the dispatch; the final outcome goes through
   * {@link MobileProtocolConnection.sendDeviceResult} exactly once.
   */
  onDeviceCall?: (args: DeviceToolCallArgs, respond: (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }) => void) => void;
  /** Control v2 is dispatched only after explicit bilateral negotiation. */
  onDeviceControl?: (method: DeviceControlMethod, args: Record<string, unknown>, respond: (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }) => void) => void;
  /** Best-effort cancellation of an in-flight device call (§5.12). */
  onDeviceCancel?: (callId: string, reason?: string) => void;
}

export type RpcStage = "admission" | "queued" | "preparing" | "dispatching" | "awaiting-response";

/** These are local facts: cancellation after send does not undo remote effects. */
export interface RpcFailureDetails {
  dispatchState: "not_started" | "unknown";
  stage: RpcStage;
}

export class RpcLocalError extends ClientProtocolError {
  readonly details: Readonly<RpcFailureDetails>;

  constructor(code: string, message: string, details: RpcFailureDetails, options: ClientProtocolErrorOptions = {}) {
    super(code, message, options);
    this.details = Object.freeze({ ...details });
  }

  override toWire(): WireError {
    const error = super.toWire();
    return { ...error, details: { ...error.details, ...this.details } };
  }
}

export interface RpcOptions {
  /** Stops local waiting only; no remote cancellation or automatic replay. */
  signal?: AbortSignal;
}

export interface ConnectionOptions {
  transport: PinnedTransport;
  crypto: DeviceCrypto;
  binding: HostBinding;
  platform: string;
  appVersion: string;
  appName?: string;
  /** Capabilities required by the client (defaults to DEFAULT_CLIENT_CAPS). */
  caps?: readonly string[];
  /** Optional extensions offered only when the authenticated host challenge advertises them. */
  optionalCaps?: readonly string[];
  callbacks?: ConnectionCallbacks;
  logger?: (line: string) => void;
  now?: () => number;
  /** ±20% ping jitter source, injectable for determinism (§2.5). */
  random?: () => number;
  handshakeTimeoutMs?: number;
  /** Nonnegative client-local waiting capacity; 0 rejects when all slots are occupied. */
  maxQueuedRequests?: number;
  /** P3: transport kind (defaults to "lan") */
  transportKind?: "lan" | "relay";
  /** P3: relay parameters when transportKind is "relay" */
  relayParams?: {
    gatewayUrl: string;
    gatewayPin: string;
    sessionToken: string;
  };
}

/** Server→client frames; kept in one union for the onFrame tap. */
export type ServerFrame =
  | NotificationEventFrame
  | ChallengeFrame
  | RelayChallengeFrame
  | RelayHelloOkFrame
  | HelloOkFrame
  | PongFrame
  | ResFrame
  | ErrorFrame
  | ByeFrame
  | EventFrame
  | AssistantFrame
  | SubEndFrame
  | ApprovalRequestFrame
  | QuestionRequestFrame
  | InteractionClosedFrame
  | BindingRevokedFrame
  | DeviceToolCallFrame
  | DeviceToolCancelFrame;

interface PendingRpc {
  method: string;
  args: Record<string, unknown>;
  socket: PinnedSocket;
  generation: number | undefined;
  deadline: number;
  startedAt: number;
  timeoutMs: number;
  stage: RpcStage;
  dispatched: boolean;
  settled: boolean;
  hasSlot: boolean;
  id: string | undefined;
  timer: TimerHandle | undefined;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface AttemptTracking {
  nextIndex: number;
  startedAfterSeq: number;
  turn: number;
  step: number;
  ended: boolean;
}

interface AssistantTracking {
  /** Last observed assistant-stream revision; baseline from the snapshot. */
  revision: number;
  attempts: Map<string, AttemptTracking>;
}

interface SubscriptionState {
  subId: string;
  sessionId: string;
  lastSeq: number | null;
  cursor: number;
  assistant: AssistantTracking;
  /** Set after a revision/index violation; assistant frames are ignored until re-subscribe. */
  assistantInvalid: boolean;
}

interface AssistantStartLike {
  attemptId: string;
  startedAfterSeq: number;
  turn: number;
  step: number;
}

function buildAssistantTracking(raw: unknown): AssistantTracking {
  const tracking: AssistantTracking = { revision: 0, attempts: new Map<string, AttemptTracking>() };
  if (!isRecord(raw)) return tracking;
  if (isSafeInteger(raw.revision) && raw.revision >= 0) tracking.revision = raw.revision;
  const active = raw.activeAttempt;
  if (
    isRecord(active) &&
    isNonEmptyString(active.attemptId) &&
    isSafeInteger(active.nextIndex) &&
    isSafeInteger(active.startedAfterSeq) &&
    isSafeInteger(active.turn) &&
    isSafeInteger(active.step)
  ) {
    tracking.attempts.set(active.attemptId, {
      nextIndex: active.nextIndex,
      startedAfterSeq: active.startedAfterSeq,
      turn: active.turn,
      step: active.step,
      ended: false,
    });
  }
  return tracking;
}

function certificateFailureCode(reason: CertificateFailure | undefined): string {
  switch (reason) {
    case "expired":
    case "not-yet-valid":
      return "auth/certificate-expired";
    case "tls-fp-mismatch":
      return "auth/tls-pin-mismatch";
    default:
      return "auth/bad-proof";
  }
}

// ---------------------------------------------------------------------------
// ProtocolConnection
// ---------------------------------------------------------------------------

/**
 * One authenticated mobile/v1 connection. A new WebSocket is always a new
 * connection generation (§2.3); the App client creates a fresh instance per
 * dial. Implements contracts/client.ts `MobileConnection`.
 */
export class ProtocolConnection {
  readonly binding: HostBinding;
  readonly transportKind: "lan" | "relay";
  private readonly options: ConnectionOptions;
  private readonly transport: PinnedTransport;
  private readonly crypto: DeviceCrypto;
  private readonly callbacks: ConnectionCallbacks;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly requestedCaps: readonly string[];
  private offeredCaps: readonly string[] = [];
  private readonly handshakeTimeoutMs: number;
  private readonly maxQueuedRequests: number;

  private identity: DeviceIdentity | undefined;
  private socket: PinnedSocket | undefined;
  private state: "idle" | "connecting" | "handshaking" | "ready" | "closing" | "closed" = "idle";
  private helloOk: HelloOkFrame | undefined;
  private limitsValue: Limits | undefined;
  private negotiatedCaps: string[] = [];
  private handshake: { resolve: (value: HelloOkFrame) => void; reject: (error: ClientProtocolError) => void } | undefined;
  private handshakeTimer: TimerHandle | undefined;
  private e2ee: E2eeSession | undefined;
  private e2eePending = false;
  private e2eeClientKey: E2eeEphemeral | undefined;
  private challengeReceived = false;
  private readonly pending = new Map<string, PendingRpc>();
  /** Includes queued requests and requests still waiting on async request IDs. */
  private readonly activeRpcs = new Set<PendingRpc>();
  private rpcCounter = 0;
  private inFlight = 0;
  private slotWaiters: PendingRpc[] = [];
  private static readonly MAX_PENDING_SUB_EVENTS = 50;
  private static readonly PENDING_SUB_EVENT_TTL_MS = 2_000;
  private readonly subs = new Map<string, SubscriptionState>();
  private readonly pendingSubEvents = new Map<string, { timer: TimerHandle; frames: EventFrame[] }>();
  private readonly interactions = new Map<string, { kind: "approval" | "question"; fingerprint: string }>();
  private closeInfoValue: CloseInfo | undefined;
  private lastWireError: WireError | undefined;
  private serverBye: ByeFrame | undefined;
  private clientClose: { code: number; reason: string } | undefined;
  private revokedFrame: BindingRevokedFrame | undefined;
  private pingTimer: TimerHandle | undefined;
  private pongTimer: TimerHandle | undefined;
  private closeFallbackTimer: TimerHandle | undefined;
  private lastPingAt = 0;
  private readonly loggedUnknownFrames = new Set<string>();

  constructor(options: ConnectionOptions) {
    this.options = options;
    this.binding = options.binding;
    this.transportKind = options.transportKind ?? "lan";
    this.transport = options.transport;
    this.crypto = options.crypto;
    this.callbacks = options.callbacks ?? {};
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.requestedCaps = options.caps ?? DEFAULT_CLIENT_CAPS;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
    const maxQueuedRequests = options.maxQueuedRequests === undefined ? DEFAULT_MAX_QUEUED_REQUESTS : options.maxQueuedRequests;
    if (!Number.isSafeInteger(maxQueuedRequests) || maxQueuedRequests < 0) {
      throw new RangeError("maxQueuedRequests must be a nonnegative safe integer");
    }
    this.maxQueuedRequests = maxQueuedRequests;
  }

  // ---- public read-only surface (contracts/client.ts MobileConnection) ----

  async bindControlIdentity(identity: { connectionId: string; sourceId: string }): Promise<void> {
    if (this.state !== "ready" || !this.socket) throw new ClientProtocolError("device/offline", "控制连接已结束", { retryable: false });
    if (this.transport.kind === "android" && !this.socket.bindControlIdentity) throw new ClientProtocolError("device/version-unsupported", "请更新手机 App 以安全绑定控制连接", { retryable: false });
    await this.socket.bindControlIdentity?.(identity);
  }

  get hello(): HelloOkFrame | undefined {
    return this.helloOk;
  }

  get limits(): Limits | undefined {
    return this.limitsValue;
  }

  /** Caps enabled on both sides (§3.5/§14.3). */
  get caps(): readonly string[] {
    return this.negotiatedCaps;
  }

  get generation(): number | undefined {
    return this.helloOk?.generation;
  }

  get hostBootId(): string | undefined {
    return this.helloOk?.hostBootId;
  }

  get closeInfo(): CloseInfo | undefined {
    return this.closeInfoValue;
  }

  get isReady(): boolean {
    return this.state === "ready";
  }

  private log(line: string): void {
    const logger = this.options.logger;
    if (logger === undefined) return;
    try {
      logger("[mobile/v1] " + line);
    } catch {
      // Logging must never break the protocol loop.
    }
  }

  // -------------------------------------------------------------------------
  // Connect / handshake
  // -------------------------------------------------------------------------

  async connect(): Promise<HelloOkFrame> {
    if (this.state !== "idle") {
      throw new ClientProtocolError("protocol/already-connected", "connection is already connecting, ready or closed", {
        retryable: false,
      });
    }
    this.state = "connecting";
    try {
      this.identity = await this.crypto.ensureIdentity();
    } catch (error) {
      this.state = "closed";
      throw new ClientProtocolError("auth/device-key-unavailable", "无法读取设备密钥：" + errorText(error), { retryable: false });
    }
    const device = this.identity;
    if (!isNonEmptyString(device.deviceId) || !isNonEmptyString(device.publicKeyB64url)) {
      this.state = "closed";
      throw new ClientProtocolError("auth/device-key-unavailable", "设备身份无效（缺少 deviceId/publicKey）", { retryable: false });
    }
    const handshake = new Promise<HelloOkFrame>((resolve, reject) => {
      this.handshake = { resolve, reject };
    });
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = undefined;
      this.failHandshake(
        new ClientProtocolError(
          "protocol/handshake-timeout",
          "在 " + String(this.handshakeTimeoutMs) + "ms 内未完成 challenge/hello/hello_ok",
          { retryable: true },
        ),
        4004,
      );
    }, this.handshakeTimeoutMs);
    unrefTimer(this.handshakeTimer);
    try {
      const targetUrl = this.transportKind === "relay"
        ? `${this.options.relayParams!.gatewayUrl.replace(/\/+$/, "")}/v1/connect`
        : this.binding.wsUrl;
      const targetPin = this.transportKind === "relay"
        ? this.options.relayParams!.gatewayPin
        : this.binding.tlsFp;

      this.socket = this.transport.openSocket(targetUrl, targetPin, {
        onOpen: () => this.handleSocketOpen(),
        onText: (text) => this.handleSocketText(text),
        onClose: (code, reason) => this.handleSocketClose(code, reason),
        onError: (message) => this.handleSocketError(message),
      });
    } catch (error) {
      this.clearHandshakeTimer();
      this.handshake = undefined;
      this.state = "closed";
      throw new ClientProtocolError("transport/open-failed", "无法建立 WSS 连接：" + errorText(error), { retryable: true });
    }
    this.state = "handshaking";
    return handshake;
  }

  private handleSocketOpen(): void {
    if (this.state === "connecting") this.state = "handshaking";
  }

  private handleSocketError(message: string): void {
    this.log("transport error: " + message);
    if (this.state === "connecting" || this.state === "handshaking") {
      if (/pin mismatch|spki/i.test(message)) {
        this.lastWireError = { code: "auth/tls-pin-mismatch", message, retryable: false };
      }
      this.rejectHandshake(
        new ClientProtocolError(this.lastWireError?.code ?? "transport/error", message, {
          retryable: this.lastWireError === undefined,
          ...(this.lastWireError === undefined ? {} : { wire: this.lastWireError }),
        }),
      );
    }
  }

  private handleSocketText(text: string): void {
    let decoded: unknown;
    try {
      decoded = JSON.parse(text);
    } catch {
      this.failProtocol("protocol/bad-frame", "server frame is not JSON");
      return;
    }
    if (this.e2ee !== undefined) {
      try {
        decoded = JSON.parse(this.e2ee.open(decoded));
      } catch {
        this.failProtocol("protocol/bad-frame", "e2ee open failed");
        return;
      }
    } else if (this.e2eePending) {
      void this.handleE2eeAccept(decoded).catch((error: unknown) => {
        this.e2eeClientKey?.secretKey.fill(0);
        this.e2eeClientKey = undefined;
        this.e2eePending = false;
        if (error instanceof ClientProtocolError) this.failHandshake(error, this.closeCodeForWire(error.code));
        else this.failHandshake(new ClientProtocolError("protocol/bad-frame", errorText(error), { retryable: false }), 4003);
      });
      return;
    }
    if (!isRecord(decoded) || !isNonEmptyString(decoded.t)) {
      this.failProtocol("protocol/bad-frame", "server frame has no type");
      return;
    }
    const frame = decoded as unknown as ServerFrame;
    try {
      this.callbacks.onFrame?.(frame);
    } catch (error) {
      this.log("onFrame observer threw: " + errorText(error));
    }
    try {
      this.dispatchFrame(frame);
    } catch (error) {
      this.failProtocol("protocol/bad-frame", "frame handling failed: " + errorText(error));
    }
  }

  private dispatchFrame(frame: ServerFrame): void {
    switch (frame.t) {
      case "relay/challenge":
        void this.handleRelayChallenge(frame as RelayChallengeFrame).catch((error: unknown) => {
          if (error instanceof ClientProtocolError) this.failHandshake(error, this.closeCodeForWire(error.code));
          else this.failHandshake(new ClientProtocolError("protocol/bad-frame", errorText(error), { retryable: false }), 4003);
        });
        return;
      case "relay/hello_ok":
        this.handleRelayHelloOk(frame as RelayHelloOkFrame);
        return;
      case "challenge":
        void this.handleChallenge(frame).catch((error: unknown) => {
          if (error instanceof ClientProtocolError) this.failHandshake(error, this.closeCodeForWire(error.code));
          else this.failHandshake(new ClientProtocolError("protocol/bad-frame", errorText(error), { retryable: false }), 4003);
        });
        return;
      case "hello_ok":
        this.handleHelloOk(frame);
        return;
      case "pong":
        this.handlePong(frame);
        return;
      case "res":
        this.handleRes(frame);
        return;
      case "error":
        this.handleErrorFrame(frame);
        return;
      case "bye":
        this.handleBye(frame);
        return;
      case "event":
        this.handleEventFrame(frame);
        return;
      case "assistant":
        this.handleAssistantFrame(frame);
        return;
      case "sub_end":
        this.handleSubEnd(frame);
        return;
      case "notification/event":
        if (this.state === "ready" && this.negotiatedCaps.includes(CAP_NOTIFICATION_SUBSCRIBE)) {
          try { this.callbacks.onNotification?.(parseNotificationEventFrame(frame)); }
          catch { this.log("ignoring invalid notification event"); }
        }
        return;
      case "approval/request":
        this.handleInteractionFrame("approval", frame.pendingId, frame, () => this.callbacks.onApproval?.(frame));
        return;
      case "question/request":
        this.handleInteractionFrame("question", frame.pendingId, frame, () => this.callbacks.onQuestion?.(frame));
        return;
      case "interaction/closed":
        this.interactions.delete(frame.pendingId);
        this.callbacks.onInteractionClosed?.(frame);
        return;
      case "binding/revoked":
        this.handleBindingRevoked(frame);
        return;
      case "req":
        this.handleDeviceReqFrame(frame as unknown as ReqFrame);
        return;
      default: {
        // Unknown server frame types are tolerated for forward compatibility of
        // optional additions (§2.4); a newer bridge may add notification frames.
        const type = (frame as { t: string }).t;
        if (!this.loggedUnknownFrames.has(type)) {
          this.loggedUnknownFrames.add(type);
          this.log("ignoring unknown server frame type " + JSON.stringify(type));
        }
        return;
      }
    }
  }

  private async handleRelayChallenge(challenge: RelayChallengeFrame): Promise<void> {
    if (this.state !== "handshaking") {
      throw new ClientProtocolError("protocol/bad-frame", "relay/challenge received outside the handshake", { retryable: false });
    }
    const relayParams = this.options.relayParams;
    if (!relayParams) {
      throw new ClientProtocolError("protocol/transport-mismatch", "missing relayParams for relay connection", { retryable: false });
    }
    const identity = this.identity;
    if (!identity) {
      throw new ClientProtocolError("auth/device-key-unavailable", "设备身份尚未加载", { retryable: false });
    }

    const context = relayProofContext(
      challenge.nonce,
      challenge.gatewayId,
      this.binding.hostId,
      identity.deviceId,
      this.binding.bindingId
    );
    const sig = await this.crypto.signText(context);

    this.sendFrame({
      t: "relay/hello",
      v: PROTOCOL_VERSION,
      sessionToken: relayParams.sessionToken,
      hostId: this.binding.hostId,
      deviceId: identity.deviceId,
      bindingId: this.binding.bindingId,
      proof: { alg: "Ed25519", sig },
    });
  }

  private handleRelayHelloOk(helloOk: RelayHelloOkFrame): void {
    if (this.state !== "handshaking") return;
    this.log("relay/hello_ok: route=" + helloOk.route.hostId + " linkId=" + helloOk.route.linkId);
  }

  private async handleChallenge(challenge: ChallengeFrame): Promise<void> {
    if (this.state !== "handshaking") {
      throw new ClientProtocolError("protocol/bad-frame", "challenge received outside the handshake", { retryable: false });
    }
    if (this.challengeReceived) throw new ClientProtocolError("protocol/bad-frame", "duplicate challenge", { retryable: false });
    if (challenge.v !== PROTOCOL_VERSION) {
      throw new ClientProtocolError("protocol/version-unsupported", "bridge protocol version " + String(challenge.v) + " unsupported", {
        retryable: false,
      });
    }
    if (!isNonEmptyString(challenge.hostId) || challenge.hostId !== this.binding.hostId) {
      throw new ClientProtocolError("auth/bad-proof", "challenge hostId 与绑定记录不一致（可能连接到了错误的电脑）", {
        retryable: false,
      });
    }
    if (!isRecord(challenge.transport) || challenge.transport.kind !== this.transportKind) {
      const kind = isRecord(challenge.transport) ? String(challenge.transport.kind) : "missing";
      throw new ClientProtocolError("protocol/transport-mismatch", `当前绑定要求 ${this.transportKind} 传输，但 bridge 声明 ` + kind, {
        retryable: false,
      });
    }
    if (!isNonEmptyString(challenge.nonce) || !isSafeInteger(challenge.issuedAt) || !isSafeInteger(challenge.expiresAt)) {
      throw new ClientProtocolError("protocol/bad-frame", "challenge 字段无效", { retryable: false });
    }
    if (!isRecord(challenge.hostProof) || challenge.hostProof.alg !== "Ed25519" || !isNonEmptyString(challenge.hostProof.sig)) {
      throw new ClientProtocolError("protocol/bad-frame", "challenge hostProof 字段无效", { retryable: false });
    }
    const identity = this.identity;
    if (identity === undefined) throw new ClientProtocolError("auth/device-key-unavailable", "设备身份尚未加载", { retryable: false });
    if (this.binding.authEpoch !== this.binding.certificate.authEpoch) {
      throw new ClientProtocolError("auth/bad-proof", "本地绑定记录与绑定证书的 authEpoch 不一致", { retryable: false });
    }

    // §3.3.1: verify the host identity *locally* before sending hello.
    const verification = await verifyBindingCertificate(this.crypto, this.binding.hostPubKey, this.binding.certificate, {
      hostId: this.binding.hostId,
      deviceId: identity.deviceId,
      devicePubKey: identity.publicKeyB64url,
      tlsFp: this.transportKind === "relay" ? undefined : this.binding.tlsFp,
      now: this.now(),
    });
    if (!verification.ok) {
      throw new ClientProtocolError(certificateFailureCode(verification.reason), "绑定证书校验失败：" + String(verification.reason), {
        retryable: false,
      });
    }
    const hostProofContextText = hostProofContext(challenge.nonce, challenge.hostId, this.transportKind);
    const hostProofOk = await this.crypto.verifyText(this.binding.hostPubKey, hostProofContextText, challenge.hostProof.sig);
    if (!hostProofOk) {
      throw new ClientProtocolError(
        "auth/bad-proof",
        "challenge hostProof 验证失败：TLS 后面的主机密钥不是配对时的那把（请重新配对）",
        { retryable: false },
      );
    }

    const authEpoch = this.binding.authEpoch;
    const helloProof = await this.crypto.signText(
      authProofContext(challenge.nonce, this.binding.hostId, identity.deviceId, this.binding.bindingId, authEpoch),
    );
    this.offeredCaps = [...new Set([
      ...this.requestedCaps,
      ...(this.options.optionalCaps ?? []).filter((cap) => challenge.caps?.includes(cap)),
    ])];
    const hello: HelloFrame = {
      t: "hello",
      v: PROTOCOL_VERSION,
      nonce: challenge.nonce,
      hostId: this.binding.hostId,
      deviceId: identity.deviceId,
      bindingId: this.binding.bindingId,
      authEpoch,
      proof: { alg: "Ed25519", sig: helloProof },
      app: {
        name: this.options.appName ?? "dsh-mobile",
        version: this.options.appVersion,
        platform: this.options.platform,
      },
      caps: [...this.offeredCaps],
    };
    this.challengeReceived = true;
    try {
      this.sendFrame(hello);
    } catch (error) {
      throw error instanceof ClientProtocolError
        ? error
        : new ClientProtocolError("transport/closed", "发送 hello 失败：" + errorText(error), { retryable: true });
    }
  }

  private handleHelloOk(frame: HelloOkFrame): void {
    if (this.state !== "handshaking" || !this.challengeReceived) {
      this.failProtocol("protocol/bad-frame", "unexpected hello_ok");
      return;
    }
    try {
      this.validateHelloOk(frame);
    } catch (error) {
      if (error instanceof ClientProtocolError) this.failHandshake(error, this.closeCodeForWire(error.code));
      else this.failHandshake(new ClientProtocolError("protocol/bad-frame", errorText(error), { retryable: false }), 4003);
      return;
    }
    this.helloOk = frame;
    this.limitsValue = normalizeLimits(frame.limits);
    const serverCaps = new Set(frame.caps);
    this.negotiatedCaps = this.offeredCaps.filter((cap) => serverCaps.has(cap));
    if (this.negotiatedCaps.includes(CAP_E2EE_V1)) {
      void this.beginE2ee(frame).catch((error: unknown) => {
        this.e2eeClientKey?.secretKey.fill(0);
        this.e2eeClientKey = undefined;
        this.e2eePending = false;
        if (error instanceof ClientProtocolError) this.failHandshake(error, this.closeCodeForWire(error.code));
        else this.failHandshake(new ClientProtocolError("protocol/bad-frame", errorText(error), { retryable: false }), 4003);
      });
      return;
    }
    this.finishReady(frame);
  }

  private e2eeContext(frame: HelloOkFrame) {
    const identity = this.identity;
    if (identity === undefined) {
      throw new ClientProtocolError("protocol/bad-frame", "e2ee identity is missing", { retryable: false });
    }
    return {
      hostId: this.binding.hostId,
      deviceId: identity.deviceId,
      bindingId: this.binding.bindingId,
      authEpoch: this.binding.authEpoch,
      generation: frame.generation,
      hostBootId: frame.hostBootId,
    };
  }

  private async beginE2ee(frame: HelloOkFrame): Promise<void> {
    if (this.state !== "handshaking") return;
    const { e2eeEphemeralSeed } = await import("./e2ee-random.ts");
    const seed = await e2eeEphemeralSeed();
    let ephemeral;
    try {
      if (this.state !== "handshaking") return;
      ephemeral = createE2eeEphemeral(seed);
    } finally {
      seed?.fill(0);
    }
    this.e2eeClientKey = ephemeral;
    this.e2eePending = true;
    const transcript = e2eeHelloTranscript(this.e2eeContext(frame), ephemeral.publicKey);
    const sig = await this.crypto.signText(transcript);
    if (this.state !== "handshaking" || !this.e2eePending) return;
    this.sendFrame({ t: "e2ee/hello", v: 1, ek: ephemeral.publicKey, sig });
  }

  private async handleE2eeAccept(value: unknown): Promise<void> {
    const frame = this.helloOk;
    const ephemeral = this.e2eeClientKey;
    if (!this.e2eePending || frame === undefined || ephemeral === undefined) {
      throw new ClientProtocolError("protocol/bad-frame", "unexpected e2ee accept", { retryable: false });
    }
    const accept = readE2eeAccept(value);
    if (accept === undefined) throw new ClientProtocolError("protocol/bad-frame", "e2ee accept is invalid", { retryable: false });
    const transcript = e2eeAcceptTranscript(this.e2eeContext(frame), ephemeral.publicKey, accept.ek);
    const ok = await this.crypto.verifyText(this.binding.hostPubKey, transcript, accept.sig);
    if (!ok) throw new ClientProtocolError("auth/bad-proof", "e2ee accept proof failed", { retryable: false });
    if (this.state !== "handshaking") return;
    this.e2ee = E2eeSession.open({ role: "client", secretKey: ephemeral.secretKey, remotePublicKey: accept.ek, acceptTranscript: transcript });
    this.e2eeClientKey = undefined;
    this.e2eePending = false;
    this.finishReady(frame);
  }

  private finishReady(frame: HelloOkFrame): void {
    this.state = "ready";
    this.clearHandshakeTimer();
    const handshake = this.handshake;
    this.handshake = undefined;
    this.scheduleNextPing();
    this.log(
      "ready: host=" + frame.host.hostId + " generation=" + String(frame.generation) + " hostBootId=" + frame.hostBootId,
    );
    handshake?.resolve(frame);
  }

  private validateHelloOk(frame: HelloOkFrame): void {
    if (frame.v !== PROTOCOL_VERSION) {
      throw new ClientProtocolError("protocol/version-unsupported", "hello_ok version " + String(frame.v) + " unsupported", {
        retryable: false,
      });
    }
    if (!isNonEmptyString(frame.hostBootId) || !isSafeInteger(frame.generation) || frame.generation <= 0) {
      throw new ClientProtocolError("protocol/bad-frame", "hello_ok hostBootId/generation 无效", { retryable: false });
    }
    if (!isRecord(frame.host) || !isNonEmptyString(frame.host.hostId)) {
      throw new ClientProtocolError("protocol/bad-frame", "hello_ok host 无效", { retryable: false });
    }
    if (frame.host.hostId !== this.binding.hostId) {
      throw new ClientProtocolError("auth/bad-proof", "hello_ok hostId 与绑定记录不一致", { retryable: false });
    }
    if (!isRecord(frame.binding)) {
      throw new ClientProtocolError("protocol/bad-frame", "hello_ok binding 无效", { retryable: false });
    }
    if (frame.binding.bindingId !== this.binding.bindingId) {
      throw new ClientProtocolError("auth/epoch-mismatch", "hello_ok bindingId 与本地绑定不一致（bridge 状态可能已重置）", {
        retryable: false,
      });
    }
    if (frame.binding.authEpoch !== this.binding.authEpoch) {
      throw new ClientProtocolError("auth/epoch-mismatch", "hello_ok authEpoch 与本地绑定不一致", { retryable: false });
    }
    if (frame.binding.role !== "operator") {
      throw new ClientProtocolError("auth/role-forbidden", "hello_ok role 不是 operator", { retryable: false });
    }
    const now = this.now();
    if (!isSafeInteger(frame.binding.certificateExpiresAt)) {
      throw new ClientProtocolError("protocol/bad-frame", "hello_ok certificateExpiresAt 无效", { retryable: false });
    }
    if (now >= frame.binding.certificateExpiresAt) {
      throw new ClientProtocolError("auth/certificate-expired", "绑定证书已过期，请重新配对", { retryable: false });
    }
    if (frame.binding.certificateExpiresAt !== this.binding.certificate.expiresAt) {
      throw new ClientProtocolError("protocol/bad-frame", "hello_ok 证书到期时间与本地绑定证书不一致", { retryable: false });
    }
    if (!Array.isArray(frame.caps) || !frame.caps.every((cap) => typeof cap === "string")) {
      throw new ClientProtocolError("protocol/bad-frame", "hello_ok caps 无效", { retryable: false });
    }
    const serverCaps = new Set<string>(frame.caps);
    for (const required of this.requestedCaps) {
      if (!serverCaps.has(required)) {
        throw new ClientProtocolError("protocol/unsupported-capability", "bridge 未启用必需能力 " + required, { retryable: false });
      }
    }
    if (this.transportKind === "lan" && frame.binding.authMode !== "lan-local") {
      // P1 LAN bindings are lan-local; gateway-managed leases are P3 (§3.3.3).
      throw new ClientProtocolError("protocol/unsupported-capability", "当前版本不支持 authMode=" + String(frame.binding.authMode), {
        retryable: false,
      });
    }
  }

  private closeCodeForWire(code: string): number {
    switch (code) {
      case "auth/binding-revoked":
        return 4001;
      case "protocol/version-unsupported":
      case "protocol/unsupported-capability":
        return 4002;
      case "auth/challenge-expired":
        return 4004;
      case "transport/frame-too-large":
        return 4007;
      case "transport/rate-limited":
        return 4011;
      case "protocol/transport-mismatch":
        return 4013;
      default:
        return 4003;
    }
  }

  private failHandshake(error: ClientProtocolError, closeCode: number): void {
    if (this.state === "closed" || this.state === "closing") return;
    this.lastWireError = error.wire ?? this.lastWireError;
    this.log("handshake failed: " + error.code + " (" + error.message + ")");
    this.rejectHandshake(error);
    this.requestClose(closeCode, error.code, "client");
  }

  private rejectHandshake(error: ClientProtocolError): void {
    const handshake = this.handshake;
    this.handshake = undefined;
    this.clearHandshakeTimer();
    handshake?.reject(error);
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== undefined) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
    }
  }

  // -------------------------------------------------------------------------
  // Socket lifecycle
  // -------------------------------------------------------------------------

  private sendFrame(frame: HelloFrame | RelayHelloFrame | ReqFrame | ByeFrame | ResFrame | DeviceToolResultFrame | DeviceToolProgressFrame | DeviceControlEventFrame | { t: "ping"; at: number } | { t: "e2ee/hello"; v: 1; ek: string; sig: string }): void {
    const socket = this.socket;
    if (socket === undefined || this.state === "closed") {
      throw new ClientProtocolError("transport/closed", "connection is not open", { retryable: true });
    }
    let text = JSON.stringify(frame);
    if (this.e2ee !== undefined) {
      try {
        text = this.e2ee.seal(text);
      } catch {
        this.failProtocol("protocol/bad-frame", "e2ee seal failed");
        throw new ClientProtocolError("protocol/bad-frame", "e2ee seal failed", { retryable: false });
      }
    }
    const bytes = frameByteLength(text);
    if (bytes > MAX_INBOUND_FRAME_BYTES) {
      throw new ClientProtocolError("transport/frame-too-large", "outbound frame is " + String(bytes) + " bytes (max 256 KiB)", {
        retryable: false,
      });
    }
    socket.send(text);
  }

  // -------------------------------------------------------------------------
  // Device tool channel (§5.12): the one bridge→phone RPC direction
  // -------------------------------------------------------------------------

  private handleDeviceReqFrame(frame: ReqFrame): void {
    if (this.state !== "ready") {
      this.sendFrame({ t: "res", id: frame.id, ok: false, error: { code: "protocol/not-authenticated", message: "device req before ready", retryable: false } });
      return;
    }
    if (frame.method.startsWith("device/control/")) {
      const respond = (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }): void => {
        try {
          this.sendFrame(outcome.ok
            ? { t: "res", id: frame.id, ok: true, value: outcome.value ?? {} }
            : { t: "res", id: frame.id, ok: false, error: { code: outcome.code, message: outcome.message ?? outcome.code, retryable: false } });
        } catch { this.log("control response connection unavailable"); }
      };
      try {
        const request = parseDeviceControlRequest(frame, this.negotiatedCaps);
        if (!this.callbacks.onDeviceControl) {
          respond({ ok: false, code: "device/unavailable", message: "手机控制内核未启用" });
          return;
        }
        this.callbacks.onDeviceControl(request.method, request.args as Record<string, unknown>, respond);
      } catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "protocol/args-invalid";
        respond({ ok: false, code, message: errorText(error) });
      }
      return;
    }
    if (frame.method === "device/tool/call") {
      // A v2 source must not retain a second path through the old global grants.
      if (this.negotiatedCaps.includes(CAP_DEVICE_CONTROL_V2)) {
        this.sendFrame({ t: "res", id: frame.id, ok: false, error: { code: "device/permission-denied", message: "此连接的设备访问必须使用来源任务授权", retryable: false } });
        return;
      }
      const raw = frame.args as Record<string, unknown>;
      if (!isNonEmptyString(raw.callId) || !isNonEmptyString(raw.tool)) {
        this.sendFrame({ t: "res", id: frame.id, ok: false, error: { code: "protocol/args-invalid", message: "callId and tool are required", retryable: false } });
        return;
      }
      const args: DeviceToolCallArgs = {
        callId: raw.callId,
        tool: raw.tool,
        ...(isNonEmptyString(raw.scope) ? { scope: raw.scope } : {}),
        args: isRecord(raw.args) ? raw.args : {},
        ...(isSafeInteger(raw.deadlineMs) ? { deadlineMs: raw.deadlineMs } : { deadlineMs: 30_000 }),
      };
      const respond = (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }): void => {
        try {
          if (outcome.ok) {
            this.sendFrame({ t: "res", id: frame.id, ok: true, value: outcome.value ?? { accepted: true, callId: args.callId } });
          } else {
            this.sendFrame({ t: "res", id: frame.id, ok: false, error: { code: outcome.code, message: outcome.message ?? "device call refused", retryable: false } });
          }
        } catch (error) {
          this.log("device call respond failed: " + errorText(error));
        }
      };
      try {
        this.callbacks.onDeviceCall?.(args, respond);
      } catch (error) {
        respond({ ok: false, code: "internal/upstream-error", message: errorText(error) });
      }
      return;
    }
    if (frame.method === "device/tool/cancel") {
      const callId = frame.args.callId;
      if (isNonEmptyString(callId)) this.callbacks.onDeviceCancel?.(callId, typeof frame.args.reason === "string" ? frame.args.reason : undefined);
      this.sendFrame({ t: "res", id: frame.id, ok: true, value: {} });
      return;
    }
    this.sendFrame({ t: "res", id: frame.id, ok: false, error: { code: "protocol/unknown-method", message: "unsupported device method " + frame.method, retryable: false } });
  }

  /** Events remain tied to this authenticated socket and its task generation. */
  sendDeviceControlEvent(frame: DeviceControlEventFrame): void {
    if (!this.negotiatedCaps.includes(CAP_DEVICE_CONTROL_V2)) return;
    this.sendFrame(frame);
  }

  /** Final outcome of one dispatched device call; exactly once per callId. */
  sendDeviceResult(input: Omit<DeviceToolResultFrame, "t">): void {
    this.sendFrame({ t: "device/tool/result", ...input });
  }

  /** Optional progress for long-running device calls. */
  sendDeviceProgress(input: Omit<DeviceToolProgressFrame, "t">): void {
    try {
      this.sendFrame({ t: "device/tool/progress", ...input });
    } catch {
      // Progress is advisory; a failed send must never fail the call.
    }
  }

  private handleSocketClose(code: number, reason: string): void {
    this.socket = undefined;
    if (this.closeInfoValue !== undefined) return;
    if (this.serverBye !== undefined) {
      this.finalizeClose({
        code: this.serverBye.code,
        reason: this.serverBye.reason ?? reason,
        source: "server",
        ...(this.lastWireError === undefined ? {} : { wireError: this.lastWireError }),
      });
      return;
    }
    const clientClose = this.clientClose;
    if (clientClose !== undefined) {
      this.finalizeClose({
        code: clientClose.code,
        reason: clientClose.reason,
        source: "client",
        ...(this.lastWireError === undefined ? {} : { wireError: this.lastWireError }),
      });
      return;
    }
    this.finalizeClose({
      code,
      reason,
      source: "transport",
      ...(this.lastWireError === undefined ? {} : { wireError: this.lastWireError }),
    });
  }

  private requestClose(code: number, reason: string, source: "client" | "transport"): void {
    if (this.closeInfoValue !== undefined) return;
    this.clientClose = { code, reason };
    this.state = "closing";
    this.clearTimers();
    this.rejectAllRpcs(new ClientProtocolError(this.lastWireError?.code ?? "transport/closed", reason, {
      retryable: isRetryableCloseCode(code), wire: this.lastWireError,
      close: { code, reason, source, ...(this.lastWireError === undefined ? {} : { wireError: this.lastWireError }) },
    }));
    try {
      this.socket?.close(code, reason);
    } catch (error) {
      this.log("socket close failed: " + errorText(error));
    }
    if (this.closeFallbackTimer !== undefined) clearTimeout(this.closeFallbackTimer);
    this.closeFallbackTimer = setTimeout(() => {
      this.closeFallbackTimer = undefined;
      this.finalizeClose({
        code,
        reason,
        source,
        ...(this.lastWireError === undefined ? {} : { wireError: this.lastWireError }),
      });
    }, CLOSE_FALLBACK_MS);
    unrefTimer(this.closeFallbackTimer);
  }

  /** Close locally and stop; the App client decides whether to reconnect. */
  close(): void {
    if (this.state === "closed" || this.state === "closing") return;
    if (this.state === "idle") {
      this.finalizeClose({ code: 1000, reason: "client-close", source: "client" });
      return;
    }
    if (this.state === "ready") {
      try {
        this.sendFrame({ t: "bye", code: 1000, reason: "client-close" });
      } catch (error) {
        this.log("bye before close failed: " + errorText(error));
      }
    }
    this.requestClose(1000, "client-close", "client");
  }

  private finalizeClose(info: CloseInfo): void {
    if (this.closeInfoValue !== undefined) return;
    this.closeInfoValue = info;
    this.state = "closed";
    this.clearTimers();
    const error = new ClientProtocolError(
      info.wireError?.code ?? "transport/closed",
      info.reason.length > 0 ? info.reason : "connection closed (code " + String(info.code) + ")",
      {
        retryable: isRetryableCloseCode(info.code),
        ...(info.wireError === undefined ? {} : { wire: info.wireError }),
        close: info,
      },
    );
    this.rejectHandshake(error);
    this.rejectAllRpcs(error);
    if (info.code === 4001 || info.wireError?.code === "auth/binding-revoked") this.dispatchRevoked();
    this.callbacks.onClose?.(info);
  }

  private clearTimers(): void {
    this.clearHandshakeTimer();
    if (this.pingTimer !== undefined) {
      clearTimeout(this.pingTimer);
      this.pingTimer = undefined;
    }
    if (this.pongTimer !== undefined) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
    if (this.closeFallbackTimer !== undefined) {
      clearTimeout(this.closeFallbackTimer);
      this.closeFallbackTimer = undefined;
    }
    this.clearAllPendingSubEvents();
  }

  private bufferPendingSubEvent(frame: EventFrame): void {
    const existing = this.pendingSubEvents.get(frame.subId);
    if (existing !== undefined) {
      if (existing.frames.length < ProtocolConnection.MAX_PENDING_SUB_EVENTS) {
        existing.frames.push(frame);
      }
      return;
    }
    if (this.pendingSubEvents.size >= 100) {
      const firstKey = this.pendingSubEvents.keys().next().value;
      if (firstKey !== undefined) {
        this.clearPendingSubEventsFor(firstKey);
      }
    }
    const timer = setTimeout(() => {
      this.clearPendingSubEventsFor(frame.subId);
      this.log("expired buffered events for unknown subscription " + frame.subId);
    }, ProtocolConnection.PENDING_SUB_EVENT_TTL_MS);
    unrefTimer(timer);
    this.pendingSubEvents.set(frame.subId, {
      timer,
      frames: [frame],
    });
  }

  private clearPendingSubEventsFor(subId: string): void {
    const entry = this.pendingSubEvents.get(subId);
    if (entry !== undefined) {
      clearTimeout(entry.timer);
      this.pendingSubEvents.delete(subId);
    }
  }

  private clearAllPendingSubEvents(): void {
    for (const entry of this.pendingSubEvents.values()) {
      clearTimeout(entry.timer);
    }
    this.pendingSubEvents.clear();
  }

  private failProtocol(code: string, message: string): void {
    this.log("protocol violation: " + code + " " + message);
    if (this.state === "connecting" || this.state === "handshaking") {
      this.failHandshake(new ClientProtocolError(code, message, { retryable: false }), this.closeCodeForWire(code));
      return;
    }
    if (this.state === "ready") {
      this.lastWireError = { code, message, retryable: false };
      this.requestClose(this.closeCodeForWire(code), code, "client");
    }
  }

  // -------------------------------------------------------------------------
  // Heartbeat (§2.5)
  // -------------------------------------------------------------------------

  private scheduleNextPing(): void {
    if (this.state !== "ready") return;
    const limits = this.limitsValue ?? DEFAULT_LIMITS;
    // pingIntervalMs ±20% jitter between application-level pings.
    const jitter = 0.8 + this.random() * 0.4;
    const delay = Math.max(1, Math.round(limits.pingIntervalMs * jitter));
    if (this.pingTimer !== undefined) clearTimeout(this.pingTimer);
    this.pingTimer = setTimeout(() => {
      this.pingTimer = undefined;
      this.sendPing();
    }, delay);
    unrefTimer(this.pingTimer);
  }

  private sendPing(): void {
    if (this.state !== "ready") return;
    try {
      this.lastPingAt = this.now();
      this.sendFrame({ t: "ping", at: this.lastPingAt });
    } catch (error) {
      this.log("ping failed: " + errorText(error));
      this.requestClose(4008, "ping-failed", "client");
      return;
    }
    const limits = this.limitsValue ?? DEFAULT_LIMITS;
    if (this.pongTimer !== undefined) clearTimeout(this.pongTimer);
    this.pongTimer = setTimeout(() => {
      this.pongTimer = undefined;
      this.log("pong timeout after " + String(limits.pongTimeoutMs) + "ms; closing connection");
      // §2.5: no pong within pongTimeoutMs => the phone closes and reconnects.
      try {
        this.sendFrame({ t: "bye", code: 4008, reason: "pong-timeout" });
      } catch {
        // Ignore: the socket is already unusable.
      }
      this.requestClose(4008, "pong-timeout", "client");
    }, limits.pongTimeoutMs);
    unrefTimer(this.pongTimer);
  }

  private handlePong(frame: PongFrame): void {
    if (this.state !== "ready") return;
    if (this.pongTimer !== undefined) {
      // A stale or unsolicited pong is not a latency sample. Keep the existing
      // liveness semantics, but never infer timing from the peer's clock.
      const elapsed = this.now() - this.lastPingAt;
      if (frame.at === this.lastPingAt && Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= 86_400_000) {
        try { this.callbacks.onRoundTrip?.(Math.floor(elapsed)); }
        catch { /* Observers cannot change heartbeat liveness. */ }
      }
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
    this.scheduleNextPing();
  }

  // -------------------------------------------------------------------------
  // RPC (§4.2 / §4.4 / §4.5)
  // -------------------------------------------------------------------------

  private timeoutForMethod(method: string): number {
    const override = METHOD_TIMEOUT_OVERRIDES[method];
    if (override !== undefined) return override;
    return this.limitsValue?.reqTimeoutMs ?? DEFAULT_LIMITS.reqTimeoutMs;
  }

  private async nextRequestId(): Promise<string> {
    const counter = ++this.rpcCounter;
    const random = await this.crypto.randomBytes(6);
    return "c_" + counter.toString(36) + "_" + b64urlEncode(random);
  }

  private rpcError(entry: PendingRpc, error: unknown): RpcLocalError {
    const normalized = error instanceof ClientProtocolError
      ? error
      : new ClientProtocolError("transport/error", errorText(error), { retryable: true });
    return new RpcLocalError(normalized.code, normalized.message, {
      dispatchState: entry.dispatched ? "unknown" : "not_started",
      stage: entry.stage,
    }, { retryable: normalized.retryable, wire: normalized.wire, close: normalized.close });
  }

  private failRpc(entry: PendingRpc, error: unknown): void {
    if (!entry.settled) this.settleRpc(entry, { ok: false, error: this.rpcError(entry, error) });
  }

  private rpcTimeout(entry: PendingRpc): void {
    this.failRpc(entry, new ClientProtocolError("transport/timeout",
      entry.method + " timed out after " + String(entry.timeoutMs) + "ms (including queueing)", { retryable: true }));
  }

  /** Rechecked after every async boundary and serialization, before any write. */
  private rpcIsCurrent(entry: PendingRpc): boolean {
    if (entry.settled) return false;
    if (entry.signal?.aborted) {
      this.failRpc(entry, new ClientProtocolError("transport/aborted", entry.method + " was cancelled locally", { retryable: false }));
      return false;
    }
    if (this.state !== "ready" || this.socket !== entry.socket || this.generation !== entry.generation) {
      this.failRpc(entry, new ClientProtocolError("transport/closed", "connection changed before " + entry.method + " completed", { retryable: true }));
      return false;
    }
    if (this.now() >= entry.deadline) {
      this.rpcTimeout(entry);
      return false;
    }
    return true;
  }

  private settleRpc(entry: PendingRpc, outcome: { ok: true; value: unknown } | { ok: false; error: Error }): void {
    if (entry.settled) return;
    entry.settled = true;
    this.activeRpcs.delete(entry);
    if (entry.id !== undefined && this.pending.get(entry.id) === entry) this.pending.delete(entry.id);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    if (entry.onAbort !== undefined) entry.signal?.removeEventListener("abort", entry.onAbort);
    entry.timer = undefined;
    entry.onAbort = undefined;
    const queuedIndex = this.slotWaiters.indexOf(entry);
    if (queuedIndex !== -1) this.slotWaiters.splice(queuedIndex, 1);
    const heldSlot = entry.hasSlot;
    entry.hasSlot = false;
    if (heldSlot) this.inFlight -= 1;
    if (outcome.ok) entry.resolve(outcome.value);
    else entry.reject(outcome.error);
    if (heldSlot) this.drainRpcQueue();
    this.reportRpcDiagnostic(entry.stage, entry.dispatched, entry.startedAt, outcome.ok ? undefined : outcome.error);
  }

  private reportRpcDiagnostic(stage: RpcStage, dispatched: boolean, startedAt: number, error?: unknown): void {
    const code = error instanceof ClientProtocolError ? error.code : error === undefined ? "ok" : "unknown";
    const classifications: Record<string, import("../contracts/client.ts").RpcDiagnostic["code"]> = {
      ok: "ok", "transport/timeout": "timeout", "transport/aborted": "cancelled",
      "transport/queue-full": "queue_full", "protocol/not-ready": "not_ready",
      "transport/closed": "closed", "protocol/args-invalid": "invalid", "transport/frame-too-large": "invalid",
    };
    try {
      this.callbacks.onRpcDiagnostic?.({ outcome: error === undefined ? "success" : "failure", stage,
        dispatchState: dispatched ? "unknown" : "not_started", elapsedMs: Math.max(0, this.now() - startedAt),
        queued: this.slotWaiters.length, inFlight: this.inFlight, code: classifications[code] ?? "remote_error" });
    } catch { /* Diagnostics never owns RPC settlement or connection recovery. */ }
  }

  private drainRpcQueue(): void {
    const max = this.limitsValue?.maxInFlight ?? DEFAULT_LIMITS.maxInFlight;
    while (this.state === "ready" && this.inFlight < max && this.slotWaiters.length > 0) {
      const entry = this.slotWaiters.shift()!;
      if (this.rpcIsCurrent(entry)) this.startRpc(entry);
    }
  }

  private startRpc(entry: PendingRpc): void {
    entry.hasSlot = true;
    entry.stage = "preparing";
    this.inFlight += 1;
    // The returned RPC promise already exists. Observe preparation failures here
    // even if its crypto promise settles after timeout/abort/close.
    void this.prepareRpc(entry).catch((error: unknown) => this.failRpc(entry, error));
  }

  private async prepareRpc(entry: PendingRpc): Promise<void> {
    if (!this.rpcIsCurrent(entry)) return;
    const id = await this.nextRequestId();
    if (!this.rpcIsCurrent(entry)) return;
    const frame: ReqFrame = { t: "req", id, method: entry.method, args: entry.args };
    let text = JSON.stringify(frame);
    if (this.negotiatedCaps.includes(CAP_E2EE_V1)) {
      if (this.e2ee === undefined) {
        throw new ClientProtocolError("protocol/not-ready", "e2ee session is not ready", { retryable: false });
      }
      text = this.e2ee.seal(text);
    }
    const bytes = frameByteLength(text);
    if (bytes > MAX_INBOUND_FRAME_BYTES) {
      throw new ClientProtocolError("transport/frame-too-large", "request frame is " + String(bytes) + " bytes (max 256 KiB)", {
        retryable: false,
      });
    }
    // JSON serialization can invoke user-provided toJSON/getters. Recheck even
    // without an await: those can abort/close or consume the remaining budget.
    if (!this.rpcIsCurrent(entry)) return;
    entry.id = id;
    this.pending.set(id, entry);
    entry.stage = "dispatching";
    entry.dispatched = true; // A send which throws may already have written bytes.
    try {
      entry.socket.send(text);
    } catch (error) {
      throw new ClientProtocolError("transport/closed", "failed to send " + entry.method + ": " + errorText(error), {
        retryable: true,
      });
    }
    if (!entry.settled) {
      entry.stage = "awaiting-response";
      this.rpcIsCurrent(entry);
    }
  }

  private rejectAllRpcs(error: Error): void {
    // Includes requests without IDs, not just the on-wire pending table.
    // Closing state prevents settlement from transferring slots to queued work.
    for (const entry of [...this.activeRpcs]) this.failRpc(entry, error);
  }

  /** timeoutMs is a total local budget from entry, including queue and crypto. */
  rpc<K extends keyof MethodValueMap & keyof MethodArgsMap>(
    method: K,
    args: MethodArgsMap[K],
    timeoutMs?: number,
    options: RpcOptions = {},
  ): Promise<MethodValueMap[K]> {
    const startedAt = this.now();
    const timeout = timeoutMs ?? this.timeoutForMethod(String(method));
    return new Promise<MethodValueMap[K]>((resolve, reject) => {
      const refuse = (code: string, message: string, retryable = false) => {
        const error = new RpcLocalError(code, message, { dispatchState: "not_started", stage: "admission" }, { retryable });
        reject(error);
        this.reportRpcDiagnostic("admission", false, startedAt, error);
      };
      if (!Number.isFinite(timeout) || timeout < 0 || timeout > MAX_TIMER_MS) {
        refuse("protocol/args-invalid", "RPC timeout must be finite, nonnegative and within the timer range");
        return;
      }
      if (options.signal?.aborted) {
        refuse("transport/aborted", String(method) + " was cancelled locally");
        return;
      }
      const socket = this.socket;
      if (this.state !== "ready" || socket === undefined) {
        refuse("protocol/not-ready", "connection is not ready", true);
        return;
      }
      const max = this.limitsValue?.maxInFlight ?? DEFAULT_LIMITS.maxInFlight;
      const queued = this.inFlight >= max || this.slotWaiters.length > 0;
      if (queued && this.slotWaiters.length >= this.maxQueuedRequests) {
        refuse("transport/queue-full", "client RPC waiting queue is full");
        return;
      }
      const entry: PendingRpc = {
        method: String(method), args: args as Record<string, unknown>, socket, generation: this.generation,
        deadline: startedAt + timeout, startedAt, timeoutMs: timeout, stage: queued ? "queued" : "preparing",
        dispatched: false, settled: false, hasSlot: false, id: undefined, timer: undefined,
        signal: options.signal, onAbort: undefined, resolve: (value) => resolve(value as MethodValueMap[K]), reject,
      };
      this.activeRpcs.add(entry);
      entry.timer = setTimeout(() => this.rpcTimeout(entry), Math.max(0, entry.deadline - this.now()));
      unrefTimer(entry.timer);
      if (entry.signal !== undefined) {
        entry.onAbort = () => this.failRpc(entry, new ClientProtocolError("transport/aborted",
          entry.method + " was cancelled locally", { retryable: false }));
        entry.signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      if (!this.rpcIsCurrent(entry)) return;
      if (queued) this.slotWaiters.push(entry);
      else this.startRpc(entry);
    });
  }

  private handleRes(frame: ResFrame): void {
    const entry = this.pending.get(frame.id);
    if (entry === undefined) {
      // A late/duplicate res for a timed-out or already-completed RPC (§4.5).
      this.log("ignoring res for unknown/finished rpc id " + frame.id);
      return;
    }
    // A response delivered before the timer callback still cannot overrun the
    // absolute deadline or revive a cancelled/replaced operation.
    if (!this.rpcIsCurrent(entry)) return;
    this.settleRpc(entry, frame.ok
      ? { ok: true, value: frame.value }
      : { ok: false, error: ClientProtocolError.fromWire(frame.error) });
  }

  private handleErrorFrame(frame: ErrorFrame): void {
    this.lastWireError = frame.error;
    this.log("server error frame: " + frame.error.code + " (" + frame.error.message + ")");
    if (frame.error.code === "auth/binding-revoked") this.dispatchRevoked();
    if (this.state === "connecting" || this.state === "handshaking") {
      this.failHandshake(ClientProtocolError.fromWire(frame.error), this.closeCodeForWire(frame.error.code));
    }
  }

  private handleBye(frame: ByeFrame): void {
    this.serverBye = frame;
    this.callbacks.onBye?.(frame);
    this.log("server bye: code=" + String(frame.code) + " reason=" + (frame.reason ?? ""));
    if (frame.code === 4001) {
      if (this.lastWireError === undefined) {
        // An active connection revoked by the bridge gets `binding/revoked` then
        // bye{4001} (no error frame); expose the wire code for the close report.
        this.lastWireError = { code: "auth/binding-revoked", message: frame.reason ?? "revoked", retryable: false };
      }
      this.dispatchRevoked();
    }
    this.finalizeClose({
      code: frame.code,
      reason: frame.reason ?? "",
      source: "server",
      ...(this.lastWireError === undefined ? {} : { wireError: this.lastWireError }),
    });
  }

  // -------------------------------------------------------------------------
  // Pending interactions (§7)
  // -------------------------------------------------------------------------

  private handleInteractionFrame(
    kind: "approval" | "question",
    pendingId: string,
    frame: ApprovalRequestFrame | QuestionRequestFrame,
    emit: () => void,
  ): void {
    if (!isNonEmptyString(pendingId)) {
      this.log("ignoring " + kind + " frame without pendingId");
      return;
    }
    const fingerprint = JSON.stringify(frame);
    const cached = this.interactions.get(pendingId);
    if (cached !== undefined && cached.fingerprint === fingerprint) {
      // Re-delivery of the same occurrence (§7.1/§7.2): dedupe.
      return;
    }
    this.interactions.set(pendingId, { kind, fingerprint });
    emit();
  }

  private handleBindingRevoked(frame: BindingRevokedFrame): void {
    this.revokedFrame = frame;
    this.callbacks.onBindingRevoked?.(frame);
  }

  private dispatchRevoked(): void {
    if (this.revokedFrame !== undefined) return;
    const frame: BindingRevokedFrame = {
      t: "binding/revoked",
      bindingId: this.binding.bindingId,
      authEpoch: this.binding.authEpoch,
      reason: "binding-revoked",
      at: this.now(),
    };
    this.revokedFrame = frame;
    this.callbacks.onBindingRevoked?.(frame);
  }

  // -------------------------------------------------------------------------
  // Durable events (§6.2)
  // -------------------------------------------------------------------------

  private handleEventFrame(frame: EventFrame): void {
    const sub = this.subs.get(frame.subId);
    if (sub === undefined) {
      this.bufferPendingSubEvent(frame);
      return;
    }
    if (frame.sessionId !== sub.sessionId) {
      this.dropSubscription(sub, "event sessionId mismatch");
      return;
    }
    if (!isSafeInteger(frame.seq) || !isRecord(frame.event)) {
      this.dropSubscription(sub, "malformed event frame");
      return;
    }
    const expected = sub.lastSeq === null ? frame.seq : sub.lastSeq + 1;
    if (frame.seq !== expected) {
      // §6.5/§14.6: never guess or fill gaps; drop and re-sync from a snapshot.
      this.dropSubscription(sub, "seq gap: expected " + String(expected) + " got " + String(frame.seq));
      return;
    }
    sub.lastSeq = frame.seq;
    sub.cursor = frame.seq;
    this.callbacks.onEvent?.(frame);
  }

  private dropSubscription(sub: SubscriptionState, reason: string): void {
    this.clearPendingSubEventsFor(sub.subId);
    this.subs.delete(sub.subId);
    this.log("subscription " + sub.subId + " dropped: " + reason);
    this.callbacks.onResyncRequired?.(sub.sessionId, reason);
  }

  private handleSubEnd(frame: SubEndFrame): void {
    const sub = this.subs.get(frame.subId);
    if (sub === undefined) {
      this.clearPendingSubEventsFor(frame.subId);
      this.log("ignoring sub_end for unknown subscription " + frame.subId);
      return;
    }
    this.clearPendingSubEventsFor(frame.subId);
    this.subs.delete(frame.subId);
    this.callbacks.onSubEnd?.(frame);
    if (frame.reason === "resync-required" || frame.reason === "host-restarted" || frame.reason === "error") {
      this.callbacks.onResyncRequired?.(sub.sessionId, "sub_end:" + frame.reason + (frame.message === undefined ? "" : ": " + frame.message));
    }
  }

  // -------------------------------------------------------------------------
  // Assistant stream (§6.3 / §6.4 / §6.5)
  // -------------------------------------------------------------------------

  private handleAssistantFrame(frame: AssistantFrame): void {
    const sub = this.subs.get(frame.subId);
    if (sub === undefined) {
      this.log("ignoring assistant frame for unknown/closed subscription " + frame.subId);
      return;
    }
    if (sub.assistantInvalid) return;
    const inner = frame.frame;
    if (!isRecord(inner) || !isNonEmptyString(inner.type)) {
      this.triggerRebaseline(sub, "unknown", "malformed assistant frame");
      return;
    }
    const revision = inner.revision;
    if (!isSafeInteger(revision) || revision < 0) {
      this.triggerRebaseline(sub, this.attemptIdOf(inner), "assistant frame has invalid revision");
      return;
    }
    const tracking = sub.assistant;
    if (inner.type === "start") {
      const attemptId = this.attemptIdOf(inner);
      if (!this.isValidStart(inner)) {
        this.triggerRebaseline(sub, attemptId, "assistant start frame is malformed");
        return;
      }
      // §6.3 rule 2: start with revision 1 while a non-zero baseline exists is a
      // new attached Agent lifecycle (discard old transient state, accept it).
      if (tracking.revision !== 0 && revision === 1) {
        tracking.attempts.clear();
        tracking.revision = 1;
        this.registerAttempt(tracking, inner);
        this.callbacks.onAssistant?.(frame);
        return;
      }
      if (revision !== tracking.revision + 1) {
        this.triggerRebaseline(sub, attemptId, "assistant revision expected " + String(tracking.revision + 1) + " got " + String(revision));
        return;
      }
      for (const [otherId, attempt] of tracking.attempts) {
        if (!attempt.ended) {
          this.triggerRebaseline(sub, attemptId, "start received while attempt " + otherId + " is still active");
          return;
        }
      }
      if (tracking.attempts.has(attemptId)) {
        this.triggerRebaseline(sub, attemptId, "duplicate assistant start for attempt " + attemptId);
        return;
      }
      tracking.revision = revision;
      this.registerAttempt(tracking, inner);
      this.callbacks.onAssistant?.(frame);
      return;
    }
    if (inner.type === "chunk") {
      if (revision !== tracking.revision + 1) {
        this.triggerRebaseline(sub, this.attemptIdOf(inner), "assistant revision expected " + String(tracking.revision + 1) + " got " + String(revision));
        return;
      }
      const attemptId = this.attemptIdOf(inner);
      const attempt = tracking.attempts.get(attemptId);
      if (attempt === undefined) {
        this.triggerRebaseline(sub, attemptId, "assistant chunk for unknown attempt " + attemptId);
        return;
      }
      if (attempt.ended) {
        this.triggerRebaseline(sub, attemptId, "assistant chunk after end for attempt " + attemptId);
        return;
      }
      if (!isSafeInteger(inner.index) || inner.index < 0) {
        this.triggerRebaseline(sub, attemptId, "assistant chunk has invalid index");
        return;
      }
      if (inner.index !== attempt.nextIndex) {
        this.triggerRebaseline(sub, attemptId, "assistant chunk index expected " + String(attempt.nextIndex) + " got " + String(inner.index));
        return;
      }
      attempt.nextIndex += 1;
      tracking.revision = revision;
      this.callbacks.onAssistant?.(frame);
      return;
    }
    if (inner.type === "end") {
      if (revision !== tracking.revision + 1) {
        this.triggerRebaseline(sub, this.attemptIdOf(inner), "assistant revision expected " + String(tracking.revision + 1) + " got " + String(revision));
        return;
      }
      const attemptId = this.attemptIdOf(inner);
      const attempt = tracking.attempts.get(attemptId);
      if (attempt === undefined) {
        this.triggerRebaseline(sub, attemptId, "assistant end for unknown attempt " + attemptId);
        return;
      }
      if (attempt.ended) {
        this.triggerRebaseline(sub, attemptId, "duplicate assistant end for attempt " + attemptId);
        return;
      }
      if (!isSafeInteger(inner.index) || inner.index < 0) {
        this.triggerRebaseline(sub, attemptId, "assistant end has invalid index");
        return;
      }
      if (inner.index !== attempt.nextIndex) {
        // §6.3 rule 3: end.index is the number of chunks already sent.
        this.triggerRebaseline(sub, attemptId, "assistant end.index expected " + String(attempt.nextIndex) + " got " + String(inner.index));
        return;
      }
      if (!this.isValidOutcome(inner.outcome)) {
        this.triggerRebaseline(sub, attemptId, "assistant end outcome is malformed");
        return;
      }
      attempt.ended = true;
      tracking.revision = revision;
      this.pruneAttempts(tracking);
      this.callbacks.onAssistant?.(frame);
      return;
    }
    this.triggerRebaseline(sub, "unknown", "unknown assistant frame type");
  }

  private attemptIdOf(inner: Record<string, unknown>): string {
    return isNonEmptyString(inner.attemptId) ? inner.attemptId : "unknown";
  }

  private isValidStart(inner: Record<string, unknown>): inner is Record<string, unknown> & AssistantStartLike {
    return (
      isNonEmptyString(inner.attemptId) &&
      isSafeInteger(inner.startedAfterSeq) &&
      isSafeInteger(inner.turn) &&
      isSafeInteger(inner.step)
    );
  }

  private registerAttempt(tracking: AssistantTracking, inner: Record<string, unknown>): void {
    if (!this.isValidStart(inner)) return;
    tracking.attempts.set(inner.attemptId, {
      nextIndex: isSafeInteger(inner.nextIndex) ? inner.nextIndex : 0,
      startedAfterSeq: inner.startedAfterSeq,
      turn: inner.turn,
      step: inner.step,
      ended: false,
    });
  }

  private isValidOutcome(outcome: unknown): boolean {
    if (!isRecord(outcome) || !isNonEmptyString(outcome.kind)) return false;
    if (outcome.kind === "abandoned") return true;
    if (outcome.kind !== "committed") return false;
    return isNonEmptyString(outcome.eventType) && isSafeInteger(outcome.seq);
  }

  private pruneAttempts(tracking: AssistantTracking): void {
    if (tracking.attempts.size <= MAX_TRACKED_ATTEMPTS) return;
    for (const [attemptId, attempt] of tracking.attempts) {
      if (attempt.ended) tracking.attempts.delete(attemptId);
      if (tracking.attempts.size <= MAX_TRACKED_ATTEMPTS) return;
    }
  }

  private triggerRebaseline(sub: SubscriptionState, attemptId: string, reason: string): void {
    if (sub.assistantInvalid) return;
    sub.assistantInvalid = true;
    this.log("assistant stream " + sub.subId + " requires rebaseline: " + reason);
    this.callbacks.onAssistantRebaseline?.(sub.sessionId, attemptId, reason);
  }

  // -------------------------------------------------------------------------
  // Public operations (contracts/client.ts MobileConnection)
  // -------------------------------------------------------------------------

  listSessions(options: { archived?: ArchivedFilter } = {}): Promise<SessionSummary[]> {
    return this.rpc(
      "session/list",
      options.archived === undefined ? {} : { archived: options.archived },
      15_000,
    ).then((value) => {
      if (!isRecord(value) || !Array.isArray(value.items)) {
        throw new ClientProtocolError("protocol/bad-frame", "session/list response is malformed", { retryable: false });
      }
      return value.items as SessionSummary[];
    });
  }

  /**
   * `workspace/list` — read-only, re-read on every call (protocol §5.8.1).
   * Callers must check the `workspace/list` capability first; a host without a
   * workspace controller does not advertise it.
   */
  async listSessionPage(options: SessionListPageArgs = {}): Promise<SessionListPageValue> {
    const value = await this.rpc("session/list/page", options, 15_000);
    if (!isRecord(value) || !Array.isArray(value.items) || typeof value.hasMore !== "boolean" ||
        typeof value.total !== "number" || !Number.isSafeInteger(value.total) || value.total < 0 ||
        (value.nextCursor !== undefined && (typeof value.nextCursor !== "string" || value.nextCursor.length === 0)) ||
        (value.hasMore && typeof value.nextCursor !== "string") ||
        (value.titlesPending !== undefined && typeof value.titlesPending !== "boolean")) {
      throw new ClientProtocolError("protocol/bad-frame", "session/list/page response is malformed", { retryable: false });
    }
    return value as unknown as SessionListPageValue;
  }

  async listWorkspaces(): Promise<WorkspaceListValue> {
    const value = await this.rpc("workspace/list", {}, 15_000);
    if (!isRecord(value) || !Array.isArray(value.items)) {
      throw new ClientProtocolError("protocol/bad-frame", "workspace/list response is malformed", { retryable: false });
    }
    return {
      items: value.items as WorkspaceSummary[],
      archivedSessionIds: Array.isArray(value.archivedSessionIds) ? (value.archivedSessionIds as string[]) : [],
      // §5.8.4: an absent `pinnedSessionIds` means the host exposes no pin set
      // at all, so the phone must hide every pin affordance. Never fabricate an
      // empty array here: that would claim "no session is pinned".
      ...(Array.isArray(value.pinnedSessionIds) ? { pinnedSessionIds: value.pinnedSessionIds as string[] } : {}),
      ...(isNonEmptyString(value.defaultWorkspaceId) ? { defaultWorkspaceId: value.defaultWorkspaceId } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Session organization (protocol §5.8.2/§5.8.4)
  // -------------------------------------------------------------------------
  //
  // All five mutations change host state and are non-idempotent per §4.4: they
  // are never auto-retried, and a failure keeps the frozen wire code so the
  // caller can act on it (`session/active` -> "stop the session first").

  /** `session/archive`; `stopActivity` mirrors the host verb (§5.8.2). */
  async archiveSession(sessionId: string, options: { stopActivity?: boolean } = {}): Promise<string[]> {
    const value = await this.rpc(
      "session/archive",
      { sessionId, ...(options.stopActivity === true ? { stopActivity: true } : {}) },
      30_000,
    );
    if (!isRecord(value) || !Array.isArray(value.archivedSessionIds)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/archive response is malformed", { retryable: false });
    }
    return value.archivedSessionIds as string[];
  }

  async unarchiveSession(sessionId: string): Promise<string[]> {
    const value = await this.rpc("session/unarchive", { sessionId }, 30_000);
    if (!isRecord(value) || !Array.isArray(value.archivedSessionIds)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/unarchive response is malformed", { retryable: false });
    }
    return value.archivedSessionIds as string[];
  }

  async pinSession(sessionId: string): Promise<string[]> {
    const value = await this.rpc("session/pin", { sessionId }, 30_000);
    if (!isRecord(value) || !Array.isArray(value.pinnedSessionIds)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/pin response is malformed", { retryable: false });
    }
    return value.pinnedSessionIds as string[];
  }

  async unpinSession(sessionId: string): Promise<string[]> {
    const value = await this.rpc("session/unpin", { sessionId }, 30_000);
    if (!isRecord(value) || !Array.isArray(value.pinnedSessionIds)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/unpin response is malformed", { retryable: false });
    }
    return value.pinnedSessionIds as string[];
  }

  /**
   * `session/reorder`. `beforeSessionId` absent = move to the end of the
   * container. The returned `workspaceId` is the ordering container — a real
   * Workspace id for grouped sessions, the `"__ungrouped__"` sentinel for
   * ungrouped ones — and is deliberately NOT validated against the known
   * Workspace list.
   */
  async reorderSession(
    sessionId: string,
    beforeSessionId?: string,
  ): Promise<{ workspaceId: string; sessionIds: string[] }> {
    const value = await this.rpc(
      "session/reorder",
      { sessionId, ...(beforeSessionId === undefined ? {} : { beforeSessionId }) },
      30_000,
    );
    if (!isRecord(value) || !isNonEmptyString(value.workspaceId) || !Array.isArray(value.sessionIds)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/reorder response is malformed", { retryable: false });
    }
    return { workspaceId: value.workspaceId, sessionIds: value.sessionIds as string[] };
  }

  async forkSession(sessionId: string): Promise<{ sessionId: string }> {
    const value = await this.rpc("session/fork", { sessionId }, 60_000);
    if (!isRecord(value) || !isNonEmptyString(value.sessionId)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/fork response is malformed", { retryable: false });
    }
    return { sessionId: value.sessionId };
  }

  /**
   * `session/create` — non-idempotent (§4.4); the bridge may reuse a blank
   * session. Callers must not auto-retry: reconcile with session/list first.
   *
   * `workspaceId` and `cwd` are mutually exclusive (§5.9.1); `allowUngrouped`
   * opts out of the host's configured default Workspace for this call only.
   */
  async createSession(
    options: { workspaceId?: string; cwd?: string; agentPreset?: string; allowUngrouped?: boolean } = {},
  ): Promise<{ sessionId: string; agentPreset?: string; workspaceId?: string }> {
    const value = await this.rpc(
      "session/create",
      {
        ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
        ...(options.allowUngrouped === true ? { allowUngrouped: true } : {}),
      },
      60_000,
    );
    if (!isRecord(value) || !isNonEmptyString(value.sessionId)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/create response is malformed", { retryable: false });
    }
    return {
      sessionId: value.sessionId,
      ...(isNonEmptyString(value.agentPreset) ? { agentPreset: value.agentPreset } : {}),
      ...(isNonEmptyString(value.workspaceId) ? { workspaceId: value.workspaceId } : {}),
    };
  }

  async subscribe(
    sessionId: string,
    options: { maxMessages?: number; assistantStream?: boolean } = {},
  ): Promise<{ subId: string; snapshot: SessionSnapshot }> {
    const args: MethodArgsMap["session/subscribe"] = {
      sessionId,
      assistantStream: options.assistantStream ?? true,
      ...(options.maxMessages === undefined ? {} : { maxMessages: options.maxMessages }),
    };
    const value = await this.rpc("session/subscribe", args, 60_000);
    if (!isRecord(value) || !isNonEmptyString(value.subId) || !isRecord(value.snapshot)) {
      throw new ClientProtocolError("protocol/bad-frame", "session/subscribe response is malformed", { retryable: false });
    }
    const snapshot = value.snapshot as unknown as SessionSnapshot;
    if (!isSafeInteger(snapshot.cursor) || !Array.isArray(snapshot.records) || typeof snapshot.hasMore !== "boolean") {
      throw new ClientProtocolError("protocol/bad-frame", "session/subscribe snapshot is malformed", { retryable: false });
    }
    // A new subscription always replaces any previous local window for the same
    // session (old subId invalid after reconnect, §2.3).
    for (const [oldId, oldSub] of [...this.subs]) {
      if (oldSub.sessionId === sessionId && oldId !== value.subId) {
        this.clearPendingSubEventsFor(oldId);
        this.subs.delete(oldId);
      }
    }
    const subState: SubscriptionState = {
      subId: value.subId,
      sessionId,
      lastSeq: snapshot.cursor,
      cursor: snapshot.cursor,
      assistant: buildAssistantTracking(snapshot.assistantStream),
      assistantInvalid: false,
    };
    this.subs.set(value.subId, subState);

    // Replay any buffered frames received before this subscription registration
    const buffered = this.pendingSubEvents.get(value.subId);
    if (buffered !== undefined) {
      clearTimeout(buffered.timer);
      this.pendingSubEvents.delete(value.subId);
      const frames = buffered.frames.slice().sort((a, b) => a.seq - b.seq);
      for (const frame of frames) {
        if (!this.subs.has(value.subId)) break;
        if (frame.sessionId !== sessionId) {
          this.dropSubscription(subState, "event sessionId mismatch");
          break;
        }
        if (!isSafeInteger(frame.seq) || !isRecord(frame.event)) {
          this.dropSubscription(subState, "malformed event frame");
          break;
        }
        if (frame.seq <= (subState.lastSeq ?? snapshot.cursor)) {
          continue;
        }
        const expected = subState.lastSeq === null ? frame.seq : subState.lastSeq + 1;
        if (frame.seq !== expected) {
          this.dropSubscription(subState, "seq gap: expected " + String(expected) + " got " + String(frame.seq));
          break;
        }
        subState.lastSeq = frame.seq;
        subState.cursor = frame.seq;
        this.callbacks.onEvent?.(frame);
      }
    }
    return { subId: value.subId, snapshot };
  }

  async unsubscribe(subId: string): Promise<void> {
    try {
      await this.rpc("session/unsubscribe", { subId }, 5_000);
    } catch (error) {
      // Idempotent (§4.4): a subscription the bridge already ended is fine.
      if (!(error instanceof ClientProtocolError) || error.code !== "stream/unknown-subscription") throw error;
    } finally {
      this.clearPendingSubEventsFor(subId);
      this.subs.delete(subId);
    }
  }

  history(args: { sessionId: string; throughSeq: number; beforeSeq?: number; maxMessages?: number; turnWindow?: number }): Promise<SessionPage> {
    return this.rpc("session/history", args, 30_000).then((value) => {
      if (!isRecord(value) || !Array.isArray(value.records) || typeof value.hasMore !== "boolean") {
        throw new ClientProtocolError("protocol/bad-frame", "session/history response is malformed", { retryable: false });
      }
      return value as unknown as SessionPage;
    });
  }

  send(
    sessionId: string,
    requestId: string,
    content: SendContentPart[],
    mode: "queue" | "steer" = "queue",
  ): Promise<MethodValueMap["session/send"]> {
    return this.rpc("session/send", { sessionId, requestId, mode, content }, 60_000);
  }

  // -- attachment upload (protocol §5.10.2) --------------------------------

  /**
   * `attachment/begin`: idempotent for the same `uploadId`; a retried begin
   * reports the bytes already staged plus the next chunk index, which is what
   * makes resume after a dropped connection cheap.
   */
  async attachmentBegin(args: MethodArgsMap["attachment/begin"]): Promise<MethodValueMap["attachment/begin"]> {
    const value = await this.rpc("attachment/begin", args, 30_000);
    if (
      !isRecord(value) ||
      value.uploadId !== args.uploadId ||
      !isSafeInteger(value.received) ||
      value.received < 0 ||
      value.received > args.byteLength ||
      !isSafeInteger(value.nextIndex) ||
      value.nextIndex < 0 ||
      !isSafeInteger(value.chunkBytes) ||
      value.chunkBytes <= 0 ||
      !isSafeInteger(value.expiresAt) ||
      value.expiresAt <= 0
    ) {
      throw new ClientProtocolError("protocol/bad-frame", "attachment/begin response is malformed", { retryable: false });
    }
    return {
      uploadId: args.uploadId,
      received: value.received,
      nextIndex: value.nextIndex,
      chunkBytes: value.chunkBytes,
      expiresAt: value.expiresAt,
    };
  }

  /** `attachment/chunk`: one sequential base64 chunk, index must match. */
  async attachmentChunk(args: MethodArgsMap["attachment/chunk"]): Promise<MethodValueMap["attachment/chunk"]> {
    if (!isSafeInteger(args.index) || args.index < 0 || !isNonEmptyString(args.data)) {
      throw new ClientProtocolError("protocol/args-invalid", "attachment/chunk args are invalid", { retryable: false });
    }
    const value = await this.rpc("attachment/chunk", args, 60_000);
    if (
      !isRecord(value) ||
      !isSafeInteger(value.received) ||
      value.received < 0 ||
      !isSafeInteger(value.nextIndex) ||
      value.nextIndex < 0
    ) {
      throw new ClientProtocolError("protocol/bad-frame", "attachment/chunk response is malformed", { retryable: false });
    }
    return { received: value.received, nextIndex: value.nextIndex };
  }

  /**
   * `attachment/commit`: finalizes the staged upload and returns the opaque
   * attachmentId prompt content parts cite. Idempotent (same attachmentId).
   */
  async attachmentCommit(args: MethodArgsMap["attachment/commit"]): Promise<UploadedAttachment> {
    const value = await this.rpc("attachment/commit", args, 180_000);
    const kind = isRecord(value) ? value.kind : undefined;
    const mediaType = isRecord(value) ? value.mediaType : undefined;
    if (
      !isRecord(value) ||
      !isNonEmptyString(value.attachmentId) ||
      !isNonEmptyString(value.name) ||
      (kind !== "image" && kind !== "file") ||
      !isSafeInteger(value.byteLength) ||
      value.byteLength < 0 ||
      !isSafeInteger(value.expiresAt) ||
      value.expiresAt <= 0 ||
      (mediaType !== undefined && !isSupportedImageMediaType(mediaType))
    ) {
      throw new ClientProtocolError("protocol/bad-frame", "attachment/commit response is malformed", { retryable: false });
    }
    return {
      attachmentId: value.attachmentId,
      kind: kind as AttachmentKind,
      name: value.name,
      ...(isSupportedImageMediaType(mediaType) ? { mediaType: mediaType as ImageMediaType } : {}),
      byteLength: value.byteLength,
      expiresAt: value.expiresAt,
    } as UploadedAttachment;
  }

  /** `attachment/abort`: idempotent discard of staged bytes (best effort). */
  async attachmentAbort(args: MethodArgsMap["attachment/abort"]): Promise<void> {
    await this.rpc("attachment/abort", args, 10_000);
  }

  stop(sessionId: string): Promise<MethodValueMap["session/stop"]> {
    return this.rpc("session/stop", { sessionId }, 30_000);
  }

  async pendingList(): Promise<{ revision: number; items: PendingItem[] }> {
    const value = await this.rpc("pending/list", {}, 15_000);
    if (!isRecord(value) || !isSafeInteger(value.revision) || !Array.isArray(value.items)) {
      throw new ClientProtocolError("protocol/bad-frame", "pending/list response is malformed", { retryable: false });
    }
    return { revision: value.revision, items: value.items as PendingItem[] };
  }

  respondApproval(pendingId: string, value: AnswerValue): Promise<RespondValue> {
    return this.rpc("approval/respond", { pendingId, value }, 20_000).then((responded) => this.asRespondValue(responded));
  }

  respondQuestion(pendingId: string, answers: QuestionAnswerItem[]): Promise<RespondValue> {
    return this.rpc("question/respond", { pendingId, answers }, 20_000).then((responded) => this.asRespondValue(responded));
  }

  private asRespondValue(value: unknown): RespondValue {
    if (!isRecord(value) || value.submitted !== true || !isNonEmptyString(value.settleState)) {
      throw new ClientProtocolError("protocol/bad-frame", "interaction response is malformed", { retryable: false });
    }
    const settleState = value.settleState;
    if (settleState !== "submitted" && settleState !== "queued" && settleState !== "settled") {
      throw new ClientProtocolError("protocol/bad-frame", "unknown settleState " + settleState, { retryable: false });
    }
    return value as unknown as RespondValue;
  }

  lastSeqFor(subId: string): number | null {
    return this.subs.get(subId)?.lastSeq ?? null;
  }

  /** Additive helper: the live subscription for a session (AppClient bookkeeping). */
  subIdForSession(sessionId: string): string | null {
    for (const [subId, sub] of this.subs) {
      if (sub.sessionId === sessionId) return subId;
    }
    return null;
  }

  /** Additive helper: durable cursor of a session's subscription (§5.5/§6.6). */
  cursorForSession(sessionId: string): number | null {
    for (const sub of this.subs.values()) {
      if (sub.sessionId === sessionId) return sub.cursor;
    }
    return null;
  }
}

/** Factory used by the App client and the Node e2e harness. */
export function createConnection(options: ConnectionOptions): ProtocolConnection {
  return new ProtocolConnection(options);
}
