/**
 * mobile/v1 wire frames: server-side constructors, client-side parsers and the
 * exact frame shapes frozen by docs/shared/protocol.md §2–§7.
 */
import { MAX_INBOUND_FRAME_BYTES, DEFAULT_LIMITS, PROTOCOL_VERSION, type Limits } from "./constants.ts";
import { BridgeError, type WireError } from "./errors.ts";
import { utf8 } from "./util.ts";
import { isDeviceControlMethod, validateDeviceControlArgs, parseDeviceControlEvent, type DeviceControlEventFrame, type DeviceControlRequest } from "./device-control.ts";
import type { NotificationEventFrame } from "./notifications.ts";
export type TransportKind = "lan" | "relay";

export interface HostInfo {
  hostId: string;
  name: string;
  platform: string;
  dshVersion: string;
  bridgeVersion: string;
}

export interface BindingInfo {
  bindingId: string;
  role: "operator";
  authEpoch: number;
  certificateExpiresAt: number;
  authMode: "lan-local" | "gateway-managed";
  authLeaseExpiresAt?: number;
}

export interface ChallengeFrame {
  t: "challenge";
  v: typeof PROTOCOL_VERSION;
  hostId: string;
  hostName: string;
  hostBootId: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  transport: { kind: TransportKind };
  hostProof: { alg: "Ed25519"; sig: string };
  /** Optional extension offer; old peers need not send new hello capabilities. */
  caps?: string[];
}

export interface HelloFrame {
  t: "hello";
  v: string;
  nonce: string;
  hostId: string;
  deviceId: string;
  bindingId: string;
  authEpoch: number;
  proof: { alg: string; sig: string };
  app?: { name?: string; version?: string; platform?: string };
  caps?: string[];
}

export interface HelloOkFrame {
  t: "hello_ok";
  v: typeof PROTOCOL_VERSION;
  hostBootId: string;
  generation: number;
  host: HostInfo;
  binding: BindingInfo;
  caps: string[];
  limits: Limits;
  time: number;
}

export interface PingFrame { t: "ping"; at: number }
export interface PongFrame { t: "pong"; at: number }

export interface ReqFrame {
  t: "req";
  id: string;
  method: string;
  args: Record<string, unknown>;
}

export type ResFrame =
  | { t: "res"; id: string; ok: true; value?: unknown }
  | { t: "res"; id: string; ok: false; error: WireError };

export interface ErrorFrame { t: "error"; error: WireError }
export interface ByeFrame { t: "bye"; code: number; reason?: string }

/** Raw durable DSH session event; structural fields must pass through unchanged. */
export interface RawSessionEvent {
  type: string;
  seq: number;
  time: number;
  data: unknown;
  surfaceOp?: unknown;
  sourceEventSeqs?: number[];
  [key: string]: unknown;
}

export interface EventFrame {
  t: "event";
  subId: string;
  sessionId: string;
  seq: number;
  event: RawSessionEvent;
  truncated?: boolean;
  originalBytes?: number;
}

export type AssistantStartFrame = {
  type: "start";
  attemptId: string;
  revision: number;
  startedAfterSeq: number;
  turn: number;
  step: number;
};
export type AssistantChunkFrame = {
  type: "chunk";
  attemptId: string;
  revision: number;
  index: number;
  time: number;
  chunk: unknown;
};
export type AssistantEndFrame = {
  type: "end";
  attemptId: string;
  revision: number;
  index: number;
  outcome: { kind: "committed"; eventType: string; seq: number } | { kind: "abandoned" };
};
export type AssistantInnerFrame = AssistantStartFrame | AssistantChunkFrame | AssistantEndFrame;

export interface AssistantFrame {
  t: "assistant";
  subId: string;
  sessionId: string;
  frame: AssistantInnerFrame;
}

export interface SubEndFrame {
  t: "sub_end";
  subId: string;
  reason: "unsubscribed" | "resync-required" | "host-restarted" | "error";
  message?: string;
}

export interface ApprovalRequestFrame {
  t: "approval/request";
  pendingId: string;
  sessionId: string;
  agentId: string;
  toolName: string;
  callId?: string;
  reason?: string;
  displayReason?: string;
  /** Bridge-enriched command / args preview (S8). Optional. */
  commandText?: string;
  /** Bridge-enriched diff / patch preview (S8). Optional. */
  diffText?: string;
  createdAt: number;
  expiresAt?: number;
  answerable: boolean;
  /** Owning Workspace, derived by the bridge (protocol §5.8). Optional. */
  workspaceId?: string;
}

export interface QuestionItem {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  options?: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  allowCustom?: boolean;
  intent?: unknown;
}

export type QuestionPhase = "open" | "continued";
export type QuestionAnswerPath = "waterfall" | "answer";

export interface QuestionRequestFrame {
  t: "question/request";
  pendingId: string;
  sessionId: string;
  agentId: string;
  callId: string;
  phase: QuestionPhase;
  answerPath: QuestionAnswerPath;
  questions: QuestionItem[];
  createdAt: number;
  expiresAt?: number;
  answerable: boolean;
  unavailableReason?: "unavailable" | "expired" | "turn-ended" | "revoked";
  /** Owning Workspace, derived by the bridge (protocol §5.8). Optional. */
  workspaceId?: string;
}

export interface InteractionClosedFrame {
  t: "interaction/closed";
  pendingId: string;
  kind: "approval" | "question";
  reason:
    | "settled"
    | "closed-unconfirmed"
    | "failed"
    | "cancelled"
    | "turn-ended"
    | "host-restarted"
    | "bridge-restarted"
    | "revoked"
    | "expired";
  outcome?: { value: unknown };
  outcomeSource?: "durable" | "bridge";
  byDeviceId?: string;
  external?: boolean;
  at: number;
}

export interface BindingRevokedFrame {
  t: "binding/revoked";
  bindingId: string;
  /** Authorization epoch after the revocation (docs/shared/protocol.md §8.6). */
  authEpoch: number;
  reason: "device-revoked" | "binding-revoked" | "auth-epoch-changed";
  at: number;
}

// ---------------------------------------------------------------------------
// Device tool channel (protocol §5.12): the one bridge→phone RPC direction.
// ---------------------------------------------------------------------------

/** Phone→bridge reply to a bridge→phone `req` (id namespace `h_*`). */
export type ClientResFrame = ResFrame;

/** bridge→phone: dispatch one device tool call (protocol §5.12.3). */
export interface DeviceToolCallArgs {
  /** Bridge-minted idempotency key; retries with the same id return the recorded outcome. */
  callId: string;
  /** Tool id as reported via `device/capabilities` (e.g. `fs.read`). */
  tool: string;
  /** The authorization scope this call is being made under. */
  scope?: string;
  /** Tool-specific arguments; validated by the phone executor. */
  args: Record<string, unknown>;
  /** Relative deadline; the bridge also runs a fallback timer. */
  deadlineMs: number;
}

export interface DeviceToolCallFrame {
  t: "req";
  id: string;
  method: "device/tool/call";
  args: DeviceToolCallArgs;
}

/** bridge→phone: best-effort cancellation of an in-flight call. */
export interface DeviceToolCancelFrame {
  t: "req";
  id: string;
  method: "device/tool/cancel";
  args: { callId: string; reason?: string };
}

/** phone→bridge: final outcome of a dispatched call (exactly once per callId). */
export interface DeviceToolResultFrame {
  t: "device/tool/result";
  callId: string;
  ok: boolean;
  value?: unknown;
  error?: WireError;
  durationMs?: number;
}

/** phone→bridge: optional progress for long calls (only when stream was allowed). */
export interface DeviceToolProgressFrame {
  t: "device/tool/progress";
  callId: string;
  seq: number;
  phase?: string;
  done?: number;
  total?: number;
}

export type InboundFrame = HelloFrame | ReqFrame | PingFrame | ByeFrame | ClientResFrame | DeviceToolResultFrame | DeviceToolProgressFrame | DeviceControlEventFrame;
export type OutboundFrame =
  | ChallengeFrame
  | HelloOkFrame
  | PongFrame
  | ErrorFrame
  | ByeFrame
  | ResFrame
  | EventFrame
  | NotificationEventFrame
  | AssistantFrame
  | SubEndFrame
  | ApprovalRequestFrame
  | QuestionRequestFrame
  | InteractionClosedFrame
  | BindingRevokedFrame
  | DeviceToolCallFrame
  | DeviceToolCancelFrame
  | DeviceControlRequest
  | DeviceControlEventFrame;

export function encodeFrame(frame: OutboundFrame | InboundFrame): string {
  return JSON.stringify(frame);
}

export function frameByteLength(text: string): number {
  return utf8(text).length;
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new BridgeError("protocol/bad-frame", field + " must be an object");
  return value as Record<string, unknown>;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw new BridgeError("protocol/bad-frame", field + " must be a non-empty string");
  return value;
}

function asInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new BridgeError("protocol/bad-frame", field + " must be a safe integer");
  return value;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** Parse and validate one inbound client frame. */
export function parseInboundFrame(text: string, negotiatedCapabilities?: readonly string[]): InboundFrame {
  if (frameByteLength(text) > MAX_INBOUND_FRAME_BYTES) throw new BridgeError("transport/frame-too-large");
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new BridgeError("protocol/bad-frame", "frame is not JSON");
  }
  const frame = asRecord(decoded, "frame");
  const type = asString(frame.t, "t");
  switch (type) {
    case "hello": {
      const proof = asRecord(frame.proof, "proof");
      const authEpoch = asInt(frame.authEpoch, "authEpoch");
      if (authEpoch <= 0) throw new BridgeError("protocol/bad-frame", "authEpoch must be positive");
      const app = frame.app === undefined ? undefined : asRecord(frame.app, "app");
      const caps = frame.caps === undefined ? undefined : Array.isArray(frame.caps) && frame.caps.every((item) => typeof item === "string") ? (frame.caps as string[]) : undefined;
      if (frame.caps !== undefined && caps === undefined) throw new BridgeError("protocol/bad-frame", "caps must be a string array");
      return {
        t: "hello",
        v: asString(frame.v, "v"),
        nonce: asString(frame.nonce, "nonce"),
        hostId: asString(frame.hostId, "hostId"),
        deviceId: asString(frame.deviceId, "deviceId"),
        bindingId: asString(frame.bindingId, "bindingId"),
        authEpoch,
        proof: { alg: String(proof.alg), sig: asString(proof.sig, "proof.sig") },
        ...(app === undefined ? {} : { app: app as HelloFrame["app"] }),
        ...(caps === undefined ? {} : { caps }),
      };
    }
    case "req": {
      const id = asString(frame.id, "id");
      const method = asString(frame.method, "method");
      const control = isDeviceControlMethod(method);
      if (!(control ? /^[A-Za-z0-9._:-]{1,64}$/ : REQUEST_ID_PATTERN).test(id)) throw new BridgeError("protocol/bad-frame", "invalid request id");
      const args = asRecord(frame.args, "args");
      if (control) validateDeviceControlArgs(method, args);
      return { t: "req", id, method, args };
    }
    case "ping": {
      return { t: "ping", at: asInt(frame.at, "at") };
    }
    case "res": {
      // Phone reply to a bridge→phone device req (§5.12). Same shape as the
      // bridge's own res frames; id must match an outstanding h_* request.
      const id = asString(frame.id, "id");
      if (!/^[A-Za-z0-9._:-]{1,64}$/.test(id)) throw new BridgeError("protocol/bad-frame", "invalid request id");
      if (frame.ok === true) return { t: "res", id, ok: true, ...(frame.value === undefined ? {} : { value: frame.value }) };
      if (frame.ok === false) {
        const error = asRecord(frame.error, "error");
        return { t: "res", id, ok: false, error: error as unknown as WireError };
      }
      throw new BridgeError("protocol/bad-frame", "res.ok must be a boolean");
    }
    case "device/control/event": {
      return parseDeviceControlEvent(frame, negotiatedCapabilities ?? []);
    }
    case "device/tool/result": {
      const result: DeviceToolResultFrame = {
        t: "device/tool/result",
        callId: asString(frame.callId, "callId"),
        ok: frame.ok === true,
        ...(frame.value === undefined ? {} : { value: frame.value }),
        ...(frame.error === undefined ? {} : { error: asRecord(frame.error, "error") as unknown as WireError }),
        ...(frame.durationMs === undefined ? {} : { durationMs: asInt(frame.durationMs, "durationMs") }),
      };
      if (!result.ok && result.error === undefined) throw new BridgeError("protocol/bad-frame", "failed result must carry error");
      return result;
    }
    case "device/tool/progress": {
      return {
        t: "device/tool/progress",
        callId: asString(frame.callId, "callId"),
        seq: asInt(frame.seq, "seq"),
        ...(frame.phase === undefined ? {} : { phase: String(frame.phase) }),
        ...(frame.done === undefined ? {} : { done: asInt(frame.done, "done") }),
        ...(frame.total === undefined ? {} : { total: asInt(frame.total, "total") }),
      };
    }
    case "bye": {
      const code = asInt(frame.code, "code");
      const reason = frame.reason === undefined ? undefined : String(frame.reason);
      return { t: "bye", code, ...(reason === undefined ? {} : { reason }) };
    }
    default:
      throw new BridgeError("protocol/bad-frame", "unknown frame type " + JSON.stringify(type));
  }
}

export function makeResOk(id: string, value?: unknown): ResFrame {
  return value === undefined ? { t: "res", id, ok: true } : { t: "res", id, ok: true, value };
}

export function makeResError(id: string, error: WireError): ResFrame {
  return { t: "res", id, ok: false, error };
}

export function makeErrorFrame(error: WireError): ErrorFrame {
  return { t: "error", error };
}

export function makeBye(code: number, reason?: string): ByeFrame {
  return reason === undefined ? { t: "bye", code } : { t: "bye", code, reason };
}

export function makePong(at: number): PongFrame {
  return { t: "pong", at };
}

export function makeHeads(): Limits {
  return { ...DEFAULT_LIMITS };
}

export function makeChallenge(input: Omit<ChallengeFrame, "t" | "v">): ChallengeFrame {
  return { t: "challenge", v: PROTOCOL_VERSION, ...input };
}

export function makeHelloOk(input: Omit<HelloOkFrame, "t" | "v">): HelloOkFrame {
  return { t: "hello_ok", v: PROTOCOL_VERSION, ...input };
}

export function makeEventFrame(input: Omit<EventFrame, "t">): EventFrame {
  return { t: "event", ...input };
}

export function makeAssistantFrame(input: Omit<AssistantFrame, "t">): AssistantFrame {
  return { t: "assistant", ...input };
}

export function makeSubEnd(input: Omit<SubEndFrame, "t">): SubEndFrame {
  return { t: "sub_end", ...input };
}

export function makeApprovalFrame(input: Omit<ApprovalRequestFrame, "t">): ApprovalRequestFrame {
  return { t: "approval/request", ...input };
}

export function makeQuestionFrame(input: Omit<QuestionRequestFrame, "t">): QuestionRequestFrame {
  return { t: "question/request", ...input };
}

export function makeInteractionClosed(input: Omit<InteractionClosedFrame, "t">): InteractionClosedFrame {
  return { t: "interaction/closed", ...input };
}

export function makeBindingRevoked(input: Omit<BindingRevokedFrame, "t">): BindingRevokedFrame {
  return { t: "binding/revoked", ...input };
}

export function makeDeviceToolCall(input: Omit<DeviceToolCallFrame, "t" | "method">): DeviceToolCallFrame {
  return { t: "req", method: "device/tool/call", ...input };
}

export function makeDeviceToolCancel(input: Omit<DeviceToolCancelFrame, "t" | "method">): DeviceToolCancelFrame {
  return { t: "req", method: "device/tool/cancel", ...input };
}

export interface RelayChallengeFrame {
  t: "relay/challenge";
  v: typeof PROTOCOL_VERSION;
  gatewayId: string;
  nonce: string;
  expiresAt: number;
}

export interface RelayHelloFrame {
  t: "relay/hello";
  v: typeof PROTOCOL_VERSION;
  sessionToken: string;
  hostId: string;
  deviceId: string;
  bindingId: string;
  proof: { alg: "Ed25519"; sig: string };
}

export interface RelayHelloOkFrame {
  t: "relay/hello_ok";
  route: { hostId: string; linkId: string };
  gateway: { id: string; version: string };
}

export interface UplinkHelloFrame {
  t: "uplink/hello";
  workerCredential: string;
  /** One-time host-enroll join code; required the first time this hostId registers. */
  enrollCode?: string;
  hostId: string;
  hostName: string;
  platform: string;
  hostPubKey: string;
  dshVersion?: string;
  bridgeVersion?: string;
  caps?: string[];
}

export interface UplinkHelloOkFrame {
  t: "uplink/hello_ok";
  gateway: { id: string; version: string };
}

export interface AuthSyncReqFrame {
  t: "auth/sync";
  op: "req";
}

export interface AuthSyncBindingItem {
  bindingId: string;
  deviceId: string;
  devicePubKey: string;
  deviceName?: string;
  role: "operator";
  authEpoch: number;
  revokedAt?: number | null;
}

export interface AuthSyncResFrame {
  t: "auth/sync";
  op: "res";
  hostId: string;
  authEpoch: number;
  bindings: AuthSyncBindingItem[];
  revokedBindings?: string[];
}

export interface LinkOpenFrame {
  t: "link/open";
  linkId: string;
  bindingId: string;
  deviceId: string;
  authEpoch: number;
  deviceAuthEpoch?: number;
  role: string;
}

export interface LinkCloseFrame {
  t: "link/close";
  linkId: string;
  code?: number;
  reason?: string;
}

export interface LinkFrameFrame {
  t: "link/frame";
  linkId: string;
  frame: unknown;
}

export interface LinkRevalidateReqFrame {
  t: "link/revalidate";
  op: "req";
  linkId: string;
  bindingId: string;
  authEpoch: number;
}

export interface LinkRevalidateResFrame {
  t: "link/revalidate";
  op: "res";
  linkId: string;
  valid: boolean;
  reason?: string;
}

export function makeRelayChallenge(input: Omit<RelayChallengeFrame, "t" | "v">): RelayChallengeFrame {
  return { t: "relay/challenge", v: PROTOCOL_VERSION, ...input };
}

export function makeRelayHelloOk(input: Omit<RelayHelloOkFrame, "t">): RelayHelloOkFrame {
  return { t: "relay/hello_ok", ...input };
}

export function makeUplinkHelloOk(input: Omit<UplinkHelloOkFrame, "t">): UplinkHelloOkFrame {
  return { t: "uplink/hello_ok", ...input };
}

export function makeLinkOpen(input: Omit<LinkOpenFrame, "t">): LinkOpenFrame {
  return { t: "link/open", ...input };
}

export function makeLinkClose(input: Omit<LinkCloseFrame, "t">): LinkCloseFrame {
  return { t: "link/close", ...input };
}

export function makeLinkFrame(linkId: string, frame: unknown): LinkFrameFrame {
  return { t: "link/frame", linkId, frame };
}

export function makeLinkRevalidateReq(input: Omit<LinkRevalidateReqFrame, "t" | "op">): LinkRevalidateReqFrame {
  return { t: "link/revalidate", op: "req", ...input };
}

export function makeLinkRevalidateRes(input: Omit<LinkRevalidateResFrame, "t" | "op">): LinkRevalidateResFrame {
  return { t: "link/revalidate", op: "res", ...input };
}

