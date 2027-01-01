/** Bot WebSocket handshake, RPC frames, and event encoding. */
import { type BotAttachmentRef, type BotAuthEpoch, type BotBinding, type BotChatFeatures, type BotConfirmDecision, type BotContextV1, type BotDeliverableSummary, type BotHandshakeChallenge, type BotHandshakeRejectCode, type BotPendingConfirmation, type BotReasoningEffort, type BotResult, type BotSha256Hex, type BotSigned, type BotTurnTerminalStatus, type BotTurnUsage, type BotVerify, type BotWireError } from "./bot-contracts.ts";
import { type BotPersonalSettingsSetArgs } from "./bot-personal.ts";
import { type BotMemoryChangeEvent, type BotMemoryClearArgs, type BotMemoryDeleteArgs, type BotMemoryListArgs, type BotMemorySearchArgs, type BotMemoryUpsertArgs } from "./bot-memory.ts";
import { type BotThreadClearArgs, type BotThreadCreateArgs, type BotThreadDeleteArgs, type BotThreadListArgs, type BotThreadSuggestion, type BotThreadUpdateArgs } from "./bot-threads.ts";
import { type BotSkillDeleteArgs, type BotSkillGetArgs, type BotSkillListArgs, type BotSkillUpsertArgs } from "./bot-skills.ts";
import { type BotManagedSkillListArgs, type BotManagedSkillSetArgs } from "./bot-managed-skills.ts";
import { type BotConnectorAccessRequest, type BotConnectorChangedFrame } from "./bot-connector-access.ts";
import { type BotGoogleConnectionRequest } from "./bot-google.ts";
import { type BotCliConnectionRequest } from "./bot-cli-connectors.ts";
import { type BotMcpConnectionRequest } from "./bot-mcp.ts";
import { type BotMailConnectionRequest } from "./bot-mail.ts";
import { type BotCTeamConnectionRequest, type BotGitLabConnectionRequest, type BotObsidianConnectionRequest } from "./bot-app-connections.ts";
import { type BotDshConnectionRequest, type BotDshDispatchReceipt } from "./bot-dsh.ts";
import { type PersonalRequest } from "./personal.ts";
import { type BotComputerControlArgs, type BotComputerSettingsSetArgs, type BotComputerStateFrame, type BotComputerStreamCloseArgs } from "./bot-computer.ts";
import { type BotConnectorHint, type BotTurnSource } from "./bot-turn-sources.ts";
import { type BotGroupPushFrame, type BotGroupRpcArgsMap } from "./bot-groups.ts";
import { type PlatformTime } from "./platform-sign.ts";
export interface BotOfferFrame {
    readonly t: "bot/offer";
    readonly schemaVersion: 1;
    readonly caps: readonly string[];
    readonly binding: BotBinding;
    readonly connectionNonce: string;
    readonly lease: BotSigned<"bot-lease">;
}
export interface BotChallengeFrame {
    readonly t: "bot/challenge";
    readonly proof: BotSigned<"node-proof">;
}
export interface BotHelloFrame {
    readonly t: "bot/hello";
    readonly proof: BotSigned<"app-proof">;
}
export interface BotAcceptedFrame {
    readonly t: "bot/accepted";
    readonly context: BotContextV1;
}
export interface BotRejectedFrame {
    readonly t: "bot/rejected";
    readonly code: BotHandshakeRejectCode;
    readonly message?: string;
}
export type BotHandshakeFrame = BotOfferFrame | BotChallengeFrame | BotHelloFrame | BotAcceptedFrame | BotRejectedFrame;
export interface BotPingFrame {
    readonly t: "ping";
    readonly at: number;
}
export interface BotPongFrame {
    readonly t: "pong";
    readonly at: number;
}
export interface BotByeFrame {
    readonly t: "bye";
    readonly code: number;
    readonly reason?: string;
}
export interface BotErrorFrame {
    readonly t: "error";
    readonly error: BotWireError;
}
export interface BotTurnSendArgs {
    readonly requestId: string;
    readonly text: string;
    readonly threadId?: string;
    readonly workContext?: BotWorkContext;
    readonly attachments?: readonly BotAttachmentRef[];
    readonly modelOverride?: string;
    /**
     * P7: space the user explicitly addressed with this message (App selection, never model output).
     * Only valid on sessions that negotiated `bot/v1/spaces`. On an empty unbound topic the node binds
     * the topic to it; otherwise a space other than the primary one runs in a temporary context.
     */
    readonly spaceTarget?: string;
}
export interface BotTurnCancelArgs {
    readonly turnId: string;
    readonly threadId?: string;
    readonly reason?: string;
}
export interface BotTurnSubscribeArgs {
    readonly threadId?: string;
    readonly turnId?: string;
    readonly afterSeq?: number;
}
export interface BotTurnStatusArgs {
    readonly requestId: string;
    readonly threadId: string;
}
export interface BotTurnStatusResponse {
    readonly requestId: string;
    readonly status: BotTurnTerminalStatus | "running" | "not_dispatched";
    /** May be absent for a request undergoing preflight or with no ledger record. */
    readonly turnId?: string;
}
export interface BotHistoryArgs {
    readonly threadId?: string;
    readonly cursor?: string;
    readonly limit?: number;
    /** Requires {@link BOT_CAP_RECENT_HISTORY}. Starts at the newest page and returns a cursor for older pages. */
    readonly order?: "recent";
}
export interface BotConfirmRespondArgs {
    readonly confirmId: string;
    readonly turnId: string;
    readonly toolCallId: string;
    readonly argsDigest: string;
    readonly decision: BotConfirmDecision;
}
export interface BotModelOptions {
    readonly modelCatalog: readonly string[];
    readonly selectedModel: string | null;
    readonly modelEfforts: Readonly<Record<string, readonly BotReasoningEffort[]>>;
    readonly selectedReasoningEffort: BotReasoningEffort | null;
    readonly imageModels: readonly string[];
    readonly attachmentMimeTypes: BotChatFeatures["attachmentMimeTypes"];
}
export interface BotModelSetArgs {
    readonly model: string;
    /** Requires {@link BOT_CAP_REASONING}. Omitted selects the model default. */
    readonly reasoningEffort?: BotReasoningEffort;
}
export interface BotScheduleListArgs {
    readonly threadId?: string;
}
export interface BotScheduleCreateArgs {
    readonly threadId?: string;
    readonly name?: string;
    readonly prompt: string;
    readonly cron?: string;
    readonly runAt?: number;
    readonly endAt?: number;
    readonly timezone?: string;
    readonly status?: "active" | "paused";
}
export interface BotScheduleUpdateArgs {
    readonly scheduleId: string;
    readonly name?: string;
    readonly prompt?: string;
    readonly cron?: string;
    readonly runAt?: number;
    readonly endAt?: number | null;
    readonly timezone?: string;
    readonly status?: "active" | "paused";
}
export interface BotSchedulePauseArgs {
    readonly scheduleId: string;
}
export interface BotScheduleDeleteArgs {
    readonly scheduleId: string;
}
export interface BotAttachmentBeginArgs {
    readonly uploadId: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly totalBytes: number;
    readonly sha256?: string;
}
export interface BotAttachmentChunkArgs {
    readonly uploadId: string;
    readonly seq: number;
    readonly data: string;
}
export interface BotAttachmentCommitArgs {
    readonly uploadId: string;
    readonly sha256?: string;
}
export interface BotAttachmentAbortArgs {
    readonly uploadId: string;
}
export interface BotDeliverableReadArgs {
    readonly deliverableId: string;
    readonly offset?: number;
    readonly length?: number;
}
import { type BotRouteRpcArgsMap } from "./bot-route.ts";
import { type BotPrivateChanged, type BotPrivateLookupArgs, type BotPrivateRpcArgsMap } from "./bot-private.ts";
import { type BotDispatchConfigRpcArgsMap, type BotDispatchLookupArgs, type BotDispatchPreviewChanged, type BotDispatchTaskChanged } from "./bot-dispatch-config.ts";
import { type BotCoordChanged, type BotCoordRpcArgsMap } from "./bot-coord.ts";
import { type BotToolTraceArgs } from "./bot-tool-trace.ts";
import { type BotWorkEntryArgs, type BotWorkContext, type BotWorkLookupArgs, type BotWorkViewFrame } from "./bot-work.ts";
import { type BotSpaceRpcArgsMap, type BotTurnSpaceRoute } from "./bot-spaces.ts";
import { type BotKnowledgeRpcArgsMap } from "./bot-knowledge.ts";
import { type TaskRpcArgsMap } from "./bot-tasks.ts";
export interface BotRpcArgsMap extends BotGroupRpcArgsMap, TaskRpcArgsMap, BotRouteRpcArgsMap, BotCoordRpcArgsMap, BotSpaceRpcArgsMap, BotKnowledgeRpcArgsMap, Omit<BotPrivateRpcArgsMap, "bot/private/lookup">, BotDispatchConfigRpcArgsMap {
    "bot/private/lookup": BotPrivateLookupArgs | BotDispatchLookupArgs;
    "bot/private/toolTrace": BotToolTraceArgs;
    "bot/work/lookup": BotWorkLookupArgs;
    "bot/work/entry": BotWorkEntryArgs;
    "bot/turn/send": BotTurnSendArgs;
    "bot/turn/cancel": BotTurnCancelArgs;
    "bot/turn/subscribe": BotTurnSubscribeArgs;
    "bot/turn/status": BotTurnStatusArgs;
    "bot/history": BotHistoryArgs;
    "bot/confirm/respond": BotConfirmRespondArgs;
    "bot/model/options": Record<string, never>;
    "bot/model/set": BotModelSetArgs;
    "bot/personal/settings/get": Record<string, never>;
    "bot/personal/settings/set": BotPersonalSettingsSetArgs;
    "bot/memory/list": BotMemoryListArgs;
    "bot/memory/search": BotMemorySearchArgs;
    "bot/memory/upsert": BotMemoryUpsertArgs;
    "bot/memory/delete": BotMemoryDeleteArgs;
    "bot/memory/clear": BotMemoryClearArgs;
    "bot/thread/list": BotThreadListArgs;
    "bot/thread/create": BotThreadCreateArgs;
    "bot/thread/update": BotThreadUpdateArgs;
    "bot/thread/clear": BotThreadClearArgs;
    "bot/thread/delete": BotThreadDeleteArgs;
    "bot/skill/managed/list": BotManagedSkillListArgs;
    "bot/skill/managed/set": BotManagedSkillSetArgs;
    "bot/skill/list": BotSkillListArgs;
    "bot/skill/get": BotSkillGetArgs;
    "bot/skill/upsert": BotSkillUpsertArgs;
    "bot/skill/delete": BotSkillDeleteArgs;
    "bot/connector/access": BotConnectorAccessRequest;
    "bot/google/connection": BotGoogleConnectionRequest;
    "bot/cli/connection": BotCliConnectionRequest;
    "bot/mcp/connection": BotMcpConnectionRequest;
    "bot/mail/connection": BotMailConnectionRequest;
    "bot/gitlab/connection": BotGitLabConnectionRequest;
    "bot/cteam/connection": BotCTeamConnectionRequest;
    "bot/obsidian/connection": BotObsidianConnectionRequest;
    "bot/personal": PersonalRequest;
    "bot/dsh/connection": BotDshConnectionRequest;
    "bot/computer/status": Record<string, never>;
    "bot/computer/stream/open": Record<string, never>;
    "bot/computer/stream/close": BotComputerStreamCloseArgs;
    "bot/computer/control": BotComputerControlArgs;
    "bot/computer/settings/get": Record<string, never>;
    "bot/computer/settings/set": BotComputerSettingsSetArgs;
    "bot/schedule/list": BotScheduleListArgs;
    "bot/schedule/create": BotScheduleCreateArgs;
    "bot/schedule/update": BotScheduleUpdateArgs;
    "bot/schedule/pause": BotSchedulePauseArgs;
    "bot/schedule/delete": BotScheduleDeleteArgs;
    "bot/attachment/begin": BotAttachmentBeginArgs;
    "bot/attachment/chunk": BotAttachmentChunkArgs;
    "bot/attachment/commit": BotAttachmentCommitArgs;
    "bot/attachment/abort": BotAttachmentAbortArgs;
    "bot/deliverable/read": BotDeliverableReadArgs;
}
export type BotRpcMethod = keyof BotRpcArgsMap;
export declare const BOT_RPC_METHODS: readonly BotRpcMethod[];
export type BotReqFrame<M extends BotRpcMethod = BotRpcMethod> = M extends BotRpcMethod ? {
    readonly t: "req";
    readonly id: string;
    readonly method: M;
    readonly args: BotRpcArgsMap[M];
} : never;
export type BotResFrame = {
    readonly t: "res";
    readonly id: string;
    readonly ok: true;
    readonly value?: unknown;
} | {
    readonly t: "res";
    readonly id: string;
    readonly ok: false;
    readonly error: BotWireError;
};
export interface BotTurnStartedFrame {
    readonly t: "bot/turn/started";
    readonly turnId: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly seq: number;
    readonly model: string;
    readonly startedAt: number;
    /** P7: route of a single-Bot turn, only on sessions that negotiated `bot/v1/spaces`. */
    readonly space?: BotTurnSpaceRoute;
}
export interface BotTurnDeltaFrame {
    readonly t: "bot/turn/delta";
    readonly turnId: string;
    readonly threadId: string;
    readonly seq: number;
    readonly kind: "text" | "reasoning";
    readonly delta: string;
    readonly at: number;
}
export interface BotToolProgressFrame {
    readonly t: "bot/tool/progress";
    readonly turnId: string;
    readonly threadId: string;
    readonly seq: number;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation";
    readonly summary?: string;
    readonly deliverableIds?: readonly string[];
    readonly at: number;
}
export interface BotConfirmRequestFrame {
    readonly t: "bot/confirm/request";
    readonly turnId: string;
    readonly threadId: string;
    readonly seq: number;
    readonly confirmation: BotPendingConfirmation;
    readonly pushEventId?: string;
}
export type BotConfirmClosedReason = "approved" | "declined" | "expired" | "cancelled" | "revoked" | "turn_ended";
export interface BotConfirmClosedFrame {
    readonly t: "bot/confirm/closed";
    readonly confirmId: string;
    readonly turnId: string;
    readonly threadId: string;
    readonly seq?: number;
    readonly reason: BotConfirmClosedReason;
    readonly at: number;
}
export interface BotTurnTerminalFrame {
    readonly t: "bot/turn/terminal";
    readonly turnId: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly seq: number;
    readonly status: BotTurnTerminalStatus;
    readonly text?: string;
    readonly assistantMessageId?: string;
    readonly sources?: readonly BotTurnSource[];
    readonly connectorHints?: readonly BotConnectorHint[];
    readonly memoryEvents?: readonly BotMemoryChangeEvent[];
    readonly dshDispatches?: readonly BotDshDispatchReceipt[];
    /** Only with `bot/v1/thread-suggest`, on completed turns: the Bot suggests a new thread for this request. */
    readonly threadSuggestion?: BotThreadSuggestion;
    readonly usage?: BotTurnUsage;
    readonly deliverables?: readonly BotDeliverableSummary[];
    readonly error?: BotWireError;
    readonly finishedAt: number;
    readonly pushEventId?: string;
}
export type BotAccessRevokedReason = "grant_revoked" | "grant_disabled" | "account_disabled" | "registration_revoked" | "login_revoked" | "node_revoked" | "epoch_mismatch" | "lease_expired" | "policy_expired" | "time_untrusted";
export interface BotAccessRevokedFrame {
    readonly t: "bot/access/revoked";
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly reason: BotAccessRevokedReason;
    readonly authEpoch?: BotAuthEpoch;
    readonly at: number;
}
export type BotPushFrame = BotCoordChanged | BotPrivateChanged | BotConnectorChangedFrame | {
    readonly t: 'bot/gitlab/project-changed';
} | BotDispatchTaskChanged | BotDispatchPreviewChanged | BotTurnStartedFrame | BotTurnDeltaFrame | BotToolProgressFrame | BotConfirmRequestFrame | BotConfirmClosedFrame | BotTurnTerminalFrame | BotAccessRevokedFrame | BotComputerStateFrame | BotGroupPushFrame;
export type BotClientFrame = BotOfferFrame | BotHelloFrame | BotReqFrame | BotPingFrame | BotByeFrame;
export type BotServerFrame = BotChallengeFrame | BotAcceptedFrame | BotRejectedFrame | BotResFrame | BotWorkViewFrame | BotPushFrame | BotPongFrame | BotByeFrame | BotErrorFrame;
export declare function computeBotOfferDigest(offer: BotOfferFrame, sha256Hex: BotSha256Hex): string;
export interface BotNodeProofVerifyContext {
    readonly binding: BotBinding;
    readonly offer: BotOfferFrame;
    readonly time: PlatformTime;
    readonly verify: BotVerify;
    readonly sha256Hex: BotSha256Hex;
}
/**
 * Verifies a node's `bot/challenge` (`node-proof`) strictly against the Gateway-attested
 * `BotBinding.nodePublicKey` and `nodeKeyFingerprint`, binding the channel to `offerDigest`
 * and `connectionNonce`.
 */
export declare function verifyBotNodeProof(value: unknown, context: BotNodeProofVerifyContext): BotResult<BotSigned<"node-proof">, BotHandshakeRejectCode>;
export interface BotAppProofVerifyContext {
    readonly expectedChallenge: BotHandshakeChallenge;
    readonly devicePublicKey: string;
    readonly deviceKeyFingerprint: string;
    readonly isChallengeConsumed: (challengeId: string) => boolean;
    readonly time: PlatformTime;
    readonly verify: BotVerify;
    readonly sha256Hex: BotSha256Hex;
}
/**
 * Verifies the App's `bot/hello` (`app-proof`) strictly against the policy-attested
 * device public key and expected handshake challenge, rejecting replays.
 */
export declare function verifyBotAppProof(value: unknown, context: BotAppProofVerifyContext): BotResult<BotSigned<"app-proof">, BotHandshakeRejectCode>;
export declare function parseBotModelOptions(value: unknown): BotModelOptions | null;
export declare function parseBotContextV1(value: unknown): BotContextV1 | null;
export declare function parseBotHandshakeFrame(value: unknown): BotHandshakeFrame | null;
export declare function isBotRpcMethod(method: unknown): method is BotRpcMethod;
export declare function parseBotRpcArgs<M extends BotRpcMethod>(method: M, rawArgs: unknown): BotRpcArgsMap[M];
export declare function parseBotTurnStatusResponse(value: unknown): BotTurnStatusResponse | null;
export declare function encodeBotFrame(frame: BotClientFrame | BotServerFrame): string;
/**
 * Parses and validates one inbound client frame on `/bot/v1`.
 * Throws `BotError` with `transport/frame-too-large`, `protocol/bad-frame`,
 * `protocol/unknown-method`, or `protocol/args-invalid`.
 */
export declare function parseBotClientFrame(rawText: string, maxBytes?: number): BotClientFrame;
/**
 * Parses and validates one outbound server frame on `/bot/v1`.
 */
export declare function parseBotServerFrame(rawText: string, maxBytes?: number): BotServerFrame;
