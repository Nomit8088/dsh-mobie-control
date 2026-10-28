/**
 * mobile/v1 wire frames: server-side constructors, client-side parsers and the
 * exact frame shapes frozen by docs/shared/protocol.md §2–§7.
 */
import { PROTOCOL_VERSION, type Limits } from "./constants.ts";
import { type WireError } from "./errors.ts";
import { type DeviceControlEventFrame, type DeviceControlRequest } from "./device-control.ts";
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
    transport: {
        kind: TransportKind;
    };
    hostProof: {
        alg: "Ed25519";
        sig: string;
    };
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
    proof: {
        alg: string;
        sig: string;
    };
    app?: {
        name?: string;
        version?: string;
        platform?: string;
    };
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
export interface PingFrame {
    t: "ping";
    at: number;
}
export interface PongFrame {
    t: "pong";
    at: number;
}
export interface ReqFrame {
    t: "req";
    id: string;
    method: string;
    args: Record<string, unknown>;
}
export type ResFrame = {
    t: "res";
    id: string;
    ok: true;
    value?: unknown;
} | {
    t: "res";
    id: string;
    ok: false;
    error: WireError;
};
export interface ErrorFrame {
    t: "error";
    error: WireError;
}
export interface ByeFrame {
    t: "bye";
    code: number;
    reason?: string;
}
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
    outcome: {
        kind: "committed";
        eventType: string;
        seq: number;
    } | {
        kind: "abandoned";
    };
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
    options?: Array<{
        label: string;
        description?: string;
    }>;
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
    reason: "settled" | "closed-unconfirmed" | "failed" | "cancelled" | "turn-ended" | "host-restarted" | "bridge-restarted" | "revoked" | "expired";
    outcome?: {
        value: unknown;
    };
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
    args: {
        callId: string;
        reason?: string;
    };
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
export type OutboundFrame = ChallengeFrame | HelloOkFrame | PongFrame | ErrorFrame | ByeFrame | ResFrame | EventFrame | NotificationEventFrame | AssistantFrame | SubEndFrame | ApprovalRequestFrame | QuestionRequestFrame | InteractionClosedFrame | BindingRevokedFrame | DeviceToolCallFrame | DeviceToolCancelFrame | DeviceControlRequest | DeviceControlEventFrame;
export declare function encodeFrame(frame: OutboundFrame | InboundFrame): string;
export declare function frameByteLength(text: string): number;
/** Parse and validate one inbound client frame. */
export declare function parseInboundFrame(text: string, negotiatedCapabilities?: readonly string[]): InboundFrame;
export declare function makeResOk(id: string, value?: unknown): ResFrame;
export declare function makeResError(id: string, error: WireError): ResFrame;
export declare function makeErrorFrame(error: WireError): ErrorFrame;
export declare function makeBye(code: number, reason?: string): ByeFrame;
export declare function makePong(at: number): PongFrame;
export declare function makeHeads(): Limits;
export declare function makeChallenge(input: Omit<ChallengeFrame, "t" | "v">): ChallengeFrame;
export declare function makeHelloOk(input: Omit<HelloOkFrame, "t" | "v">): HelloOkFrame;
export declare function makeEventFrame(input: Omit<EventFrame, "t">): EventFrame;
export declare function makeAssistantFrame(input: Omit<AssistantFrame, "t">): AssistantFrame;
export declare function makeSubEnd(input: Omit<SubEndFrame, "t">): SubEndFrame;
export declare function makeApprovalFrame(input: Omit<ApprovalRequestFrame, "t">): ApprovalRequestFrame;
export declare function makeQuestionFrame(input: Omit<QuestionRequestFrame, "t">): QuestionRequestFrame;
export declare function makeInteractionClosed(input: Omit<InteractionClosedFrame, "t">): InteractionClosedFrame;
export declare function makeBindingRevoked(input: Omit<BindingRevokedFrame, "t">): BindingRevokedFrame;
export declare function makeDeviceToolCall(input: Omit<DeviceToolCallFrame, "t" | "method">): DeviceToolCallFrame;
export declare function makeDeviceToolCancel(input: Omit<DeviceToolCancelFrame, "t" | "method">): DeviceToolCancelFrame;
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
    proof: {
        alg: "Ed25519";
        sig: string;
    };
}
export interface RelayHelloOkFrame {
    t: "relay/hello_ok";
    route: {
        hostId: string;
        linkId: string;
    };
    gateway: {
        id: string;
        version: string;
    };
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
    gateway: {
        id: string;
        version: string;
    };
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
export declare function makeRelayChallenge(input: Omit<RelayChallengeFrame, "t" | "v">): RelayChallengeFrame;
export declare function makeRelayHelloOk(input: Omit<RelayHelloOkFrame, "t">): RelayHelloOkFrame;
export declare function makeUplinkHelloOk(input: Omit<UplinkHelloOkFrame, "t">): UplinkHelloOkFrame;
export declare function makeLinkOpen(input: Omit<LinkOpenFrame, "t">): LinkOpenFrame;
export declare function makeLinkClose(input: Omit<LinkCloseFrame, "t">): LinkCloseFrame;
export declare function makeLinkFrame(linkId: string, frame: unknown): LinkFrameFrame;
export declare function makeLinkRevalidateReq(input: Omit<LinkRevalidateReqFrame, "t" | "op">): LinkRevalidateReqFrame;
export declare function makeLinkRevalidateRes(input: Omit<LinkRevalidateResFrame, "t" | "op">): LinkRevalidateResFrame;
