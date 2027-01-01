/** Bot WebSocket handshake, RPC frames, and event encoding. */
import {
  BOT_SHARED_GROUP_ANCHOR,
  BOT_CAP_MULTI_USER_GROUPS,
  BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
  BOT_CAPABILITY_PACKS,
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_MODEL_OPTIONS,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_TURN_STATUS,
  BOT_CHAT_ATTACHMENT_MIME_TYPES,
  BOT_DEFAULT_LIMITS,
  BOT_ERROR_DEFINITIONS,
  BOT_HANDSHAKE_REJECT_CODES,
  BOT_MAX_MODELS_PER_NODE,
  BOT_PROTOCOL_PATH,
  BOT_PROTOCOL_VERSION,
  BOT_REASONING_EFFORTS,
  type BotAttachmentRef,
  type BotAuthEpoch,
  type BotBinding,
  type BotChatFeatures,
  type BotConfirmDecision,
  type BotContextV1,
  type BotDeliverableSummary,
  BotError,
  type BotHandshakeChallenge,
  type BotHandshakeRejectCode,
  type BotPendingConfirmation,
  type BotReasoningEffort,
  type BotResult,
  type BotSha256Hex,
  type BotSigned,
  type BotTurnTerminalStatus,
  type BotTurnUsage,
  type BotVerify,
  type BotWireError,
  type Check,
  botCanonicalJson,
  botSigningBytes,
  checkArray,
  checkBotAuthEpoch,
  checkBotBinding,
  checkBotCapabilityPack,
  checkBotSigned,
  isAccountId,
  isBotBindingId,
  isBotId,
  isBotNodeId,
  isCapName,
  isDeviceId,
  isLeaseId,
  isModelId,
  isPlainRecord,
  isRegistrationId,
  isSha256Hex,
  literal,
  nullable,
  oneOf,
  parseBotBinding,
  parseBotHandshakeChallenge,
  parseBotSigned,
  positiveInt,
  sameBotAudience,
} from "./bot-contracts.ts";
import {
  type BotPersonalSettingsSetArgs,
  parseBotPersonalSettingsSetArgs,
} from "./bot-personal.ts";
import {
  BOT_CAP_MEMORY,
  type BotMemoryChangeEvent,
  type BotMemoryClearArgs,
  type BotMemoryDeleteArgs,
  type BotMemoryListArgs,
  type BotMemorySearchArgs,
  type BotMemoryUpsertArgs,
  isBotMemoryChangeEvents,
  isBotMemoryContext,
  parseBotMemoryClearArgs,
  parseBotMemoryDeleteArgs,
  parseBotMemoryListArgs,
  parseBotMemorySearchArgs,
  parseBotMemoryUpsertArgs,
} from "./bot-memory.ts";
import {
  BOT_CAP_THREADS,
  type BotThreadClearArgs,
  type BotThreadCreateArgs,
  type BotThreadDeleteArgs,
  type BotThreadListArgs,
  type BotThreadSuggestion,
  type BotThreadUpdateArgs,
  isBotCoordTopicId,
  isOwnedBotThreadId,
  isBotThreadSuggestion,
  isBotThreadsContext,
  parseBotThreadClearArgs,
  parseBotThreadCreateArgs,
  parseBotThreadDeleteArgs,
  parseBotThreadListArgs,
  parseBotThreadUpdateArgs,
} from "./bot-threads.ts";
import {
  BOT_CAP_SKILLS,
  type BotSkillDeleteArgs,
  type BotSkillGetArgs,
  type BotSkillListArgs,
  type BotSkillUpsertArgs,
  isBotSkillsContext,
  parseBotSkillDeleteArgs,
  parseBotSkillGetArgs,
  parseBotSkillListArgs,
  parseBotSkillUpsertArgs,
} from "./bot-skills.ts";
import {
  BOT_CAP_MANAGED_SKILLS,
  type BotManagedSkillListArgs,
  type BotManagedSkillSetArgs,
  parseBotManagedSkillListArgs,
  parseBotManagedSkillSetArgs,
} from "./bot-managed-skills.ts";
import { isSkillResourceId } from "./skill-resources.ts";
import {
  BOT_CAP_ACCOUNT_CONNECTORS,
  BOT_CAP_CONNECTOR_ACCESS,
  type BotConnectorAccessRequest,
  type BotConnectorChangedFrame,
  isBotConnectorChangedFrame,
  parseBotConnectorAccessRequest,
} from "./bot-connector-access.ts";
import {
  BOT_CAP_GOOGLE_CONNECTION,
  type BotGoogleConnectionRequest,
  parseBotGoogleConnectionRequest,
} from "./bot-google.ts";
import {
  BOT_CAP_CLI_CONNECTORS,
  type BotCliConnectionRequest,
  isBotCliConnectorsContext,
  parseBotCliConnectionRequest,
} from "./bot-cli-connectors.ts";
import {
  BOT_CAP_MCP_CONNECTIONS,
  type BotMcpConnectionRequest,
  isBotMcpConnectionsContext,
  parseBotMcpConnectionRequest,
} from "./bot-mcp.ts";
import {
  BOT_CAP_MAIL_CONNECTION,
  type BotMailConnectionRequest,
  isBotMailConnectionContext,
  parseBotMailConnectionRequest,
} from "./bot-mail.ts";
import {
  BOT_CAP_CTEAM_CONNECTION, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_OBSIDIAN_CONNECTION,
  type BotCTeamConnectionRequest, type BotGitLabConnectionRequest, type BotObsidianConnectionRequest,
  parseBotCTeamConnectionRequest, parseBotGitLabConnectionRequest, parseBotObsidianConnectionRequest,
} from "./bot-app-connections.ts";
import {
  BOT_CAP_DSH_DISPATCH, parseBotDshDispatches, parseBotDshConnectionRequest,
  type BotDshConnectionRequest, type BotDshDispatchReceipt,
} from "./bot-dsh.ts";
import { BOT_CAP_PERSONAL, parsePersonalRequest, type PersonalRequest } from "./personal.ts";
import { BOT_CAP_AUTO_REVIEW, BOT_CAP_REVIEW_ROUTING } from "./bot-auto-review.ts";
import {
  BOT_CAP_COMPUTER,
  type BotComputerControlArgs,
  type BotComputerSettingsSetArgs,
  type BotComputerStateFrame,
  type BotComputerStreamCloseArgs,
  checkBotComputerStateFrame,
  isBotComputerContext,
  parseBotComputerControlArgs,
  parseBotComputerSettingsSetArgs,
  parseBotComputerStreamCloseArgs,
} from "./bot-computer.ts";
import {
  BOT_CAP_TURN_SOURCES,
  type BotConnectorHint,
  type BotTurnSource,
  isBotConnectorHints,
  isBotTurnSources,
} from "./bot-turn-sources.ts";
import {
  BOT_CAP_GROUPS, BOT_CAP_GROUP_SENDER_NAME, BOT_GROUP_RPC_METHODS, checkBotGroupPushFrame, isBotGroupRpcMethod, isBotGroupsContext,
  parseBotGroupRpcArgs, type BotGroupPushFrame, type BotGroupRpcArgsMap,
} from "./bot-groups.ts";
import { isBotPushEventId } from "./bot-push.ts";
import { platformParseData } from "./platform-data.ts";
import { type PlatformTime, checkPlatformWindow } from "./platform-sign.ts";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";
import { b64urlDecode, base64Decode, utf8 } from "./util.ts";

// ---------------------------------------------------------------------------
// Handshake, RPC & Push frames
// ---------------------------------------------------------------------------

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

export type BotHandshakeFrame =
  | BotOfferFrame
  | BotChallengeFrame
  | BotHelloFrame
  | BotAcceptedFrame
  | BotRejectedFrame;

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

import { BOT_CAP_ROUTE_OPTIONS, BOT_ROUTE_RPC_METHODS, isBotRouteRpcMethod, parseBotRouteRpcArgs, type BotRouteRpcArgsMap } from "./bot-route.ts";
import { BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_REVISE, BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_PRIVATE_RPC_METHODS, isBotPrivateChanged,
  BOT_CAP_REPLY_ACTIONS, isBotPrivateMethod, parseBotPrivateRpcArgs, type BotPrivateChanged, type BotPrivateLookupArgs, type BotPrivateRpcArgsMap } from "./bot-private.ts";
import {
  BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_PLAN, BOT_DISPATCH_CONFIG_RPC_METHODS, isBotDispatchConfigMethod, isBotDispatchLookupArgs,
  isBotDispatchPreviewChanged, isBotDispatchTaskChanged, parseBotDispatchConfigRpcArgs, parseBotDispatchLookupArgs,
  type BotDispatchConfigRpcArgsMap, type BotDispatchLookupArgs, type BotDispatchPreviewChanged, type BotDispatchTaskChanged,
} from "./bot-dispatch-config.ts";
import { BOT_CAP_CHAT_FOLLOW, BOT_CAP_COORD_PLAN, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_TASK_PUSH, BOT_COORD_RPC_METHODS, isBotCoordChanged,
  isBotCoordMethod, parseBotCoordRpcArgs, type BotCoordChanged, type BotCoordRpcArgsMap } from "./bot-coord.ts";
import { ID_TOKEN_RE } from "./bot-fields.ts";
import { acceptsBotToolTrace, parseBotToolTraceArgs, type BotToolTraceArgs } from "./bot-tool-trace.ts";
import { BOT_CAP_WORK_LOOKUP, isBotWorkThread, parseBotWorkContext, parseBotWorkLookupArgs, parseBotWorkViewFrame, parseBotWorkEntryArgs, type BotWorkEntryArgs,
  type BotWorkContext, type BotWorkLookupArgs, type BotWorkViewFrame } from "./bot-work.ts";
import { BOT_CAP_SPACES, BOT_SPACE_RPC_METHODS, isBotSpaceId, isBotSpaceRpcMethod, isBotTurnSpaceRoute, parseBotSpaceRpcArgs, type BotSpaceRpcArgsMap, type BotTurnSpaceRoute } from "./bot-spaces.ts";
import { BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB, BOT_KNOWLEDGE_RPC_METHODS, isBotKnowledgeRpcMethod, parseBotKnowledgeRpcArgs, type BotKnowledgeRpcArgsMap } from "./bot-knowledge.ts";
import { BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_FILES, BOT_CAP_TASK_FILE_REFS, BOT_CAP_TASK_QUEUE, BOT_CAP_TASKS_EXECUTE, BOT_CAP_TASK_ANCHORS, BOT_CAP_TASK_COMMAND_READ, TASK_RPC_METHODS, isTaskRpcMethod, checkTaskArgs, type TaskRpcArgsMap } from "./bot-tasks.ts";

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

export const BOT_RPC_METHODS: readonly BotRpcMethod[] = [
  ...TASK_RPC_METHODS,
  ...BOT_ROUTE_RPC_METHODS,
  ...BOT_COORD_RPC_METHODS,
  ...BOT_PRIVATE_RPC_METHODS,
  ...BOT_DISPATCH_CONFIG_RPC_METHODS,
  "bot/private/toolTrace",
  "bot/work/lookup",
  "bot/work/entry",
  "bot/turn/send",
  "bot/turn/cancel",
  "bot/turn/subscribe",
  "bot/turn/status",
  "bot/history",
  "bot/confirm/respond",
  "bot/model/options",
  "bot/model/set",
  "bot/personal/settings/get",
  "bot/personal/settings/set",
  "bot/memory/list",
  "bot/memory/search",
  "bot/memory/upsert",
  "bot/memory/delete",
  "bot/memory/clear",
  "bot/thread/list",
  "bot/thread/create",
  "bot/thread/update",
  "bot/thread/clear",
  "bot/thread/delete",
  "bot/skill/managed/list",
  "bot/skill/managed/set",
  "bot/skill/list",
  "bot/skill/get",
  "bot/skill/upsert",
  "bot/skill/delete",
  "bot/connector/access",
  "bot/google/connection",
  "bot/cli/connection",
  "bot/mcp/connection",
  "bot/mail/connection",
  "bot/gitlab/connection",
  "bot/cteam/connection",
  "bot/obsidian/connection",
  "bot/personal", "bot/dsh/connection",
  "bot/computer/status",
  "bot/computer/stream/open",
  "bot/computer/stream/close",
  "bot/computer/control",
  "bot/computer/settings/get",
  "bot/computer/settings/set",
  "bot/schedule/list",
  "bot/schedule/create",
  "bot/schedule/update",
  "bot/schedule/pause",
  "bot/schedule/delete",
  "bot/attachment/begin",
  "bot/attachment/chunk",
  "bot/attachment/commit",
  "bot/attachment/abort",
  "bot/deliverable/read",
  ...BOT_GROUP_RPC_METHODS,
  ...BOT_SPACE_RPC_METHODS,
  ...BOT_KNOWLEDGE_RPC_METHODS,
] as const;

export type BotReqFrame<M extends BotRpcMethod = BotRpcMethod> = M extends BotRpcMethod
  ? {
      readonly t: "req";
      readonly id: string;
      readonly method: M;
      readonly args: BotRpcArgsMap[M];
    }
  : never;

export type BotResFrame =
  | { readonly t: "res"; readonly id: string; readonly ok: true; readonly value?: unknown }
  | { readonly t: "res"; readonly id: string; readonly ok: false; readonly error: BotWireError };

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

export type BotConfirmClosedReason =
  | "approved"
  | "declined"
  | "expired"
  | "cancelled"
  | "revoked"
  | "turn_ended";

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

export type BotAccessRevokedReason =
  | "grant_revoked"
  | "grant_disabled"
  | "account_disabled"
  | "registration_revoked"
  | "login_revoked"
  | "node_revoked"
  | "epoch_mismatch"
  | "lease_expired"
  | "policy_expired"
  | "time_untrusted";

export interface BotAccessRevokedFrame {
  readonly t: "bot/access/revoked";
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly reason: BotAccessRevokedReason;
  readonly authEpoch?: BotAuthEpoch;
  readonly at: number;
}

export type BotPushFrame =
  | BotCoordChanged
  | BotPrivateChanged
  | BotConnectorChangedFrame
  | { readonly t: 'bot/gitlab/project-changed' }
  | BotDispatchTaskChanged
  | BotDispatchPreviewChanged
  | BotTurnStartedFrame
  | BotTurnDeltaFrame
  | BotToolProgressFrame
  | BotConfirmRequestFrame
  | BotConfirmClosedFrame
  | BotTurnTerminalFrame
  | BotAccessRevokedFrame
  | BotComputerStateFrame
  | BotGroupPushFrame;

export type BotClientFrame =
  | BotOfferFrame
  | BotHelloFrame
  | BotReqFrame
  | BotPingFrame
  | BotByeFrame;

export type BotServerFrame =
  | BotChallengeFrame
  | BotAcceptedFrame
  | BotRejectedFrame
  | BotResFrame
  | BotWorkViewFrame // Connection-local only. Never a replayable BotPushFrame.
  | BotPushFrame
  | BotPongFrame
  | BotByeFrame
  | BotErrorFrame;

// ---------------------------------------------------------------------------
// Handshake proof verification
// ---------------------------------------------------------------------------

export function computeBotOfferDigest(offer: BotOfferFrame, sha256Hex: BotSha256Hex): string {
  return sha256Hex(utf8(botCanonicalJson(offer)));
}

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
export function verifyBotNodeProof(
  value: unknown,
  context: BotNodeProofVerifyContext,
): BotResult<BotSigned<"node-proof">, BotHandshakeRejectCode> {
  const binding = parseBotBinding(context.binding);
  if (!binding) return { ok: false, error: "auth/invalid" };

  const rawNodePub = b64urlDecode(binding.nodePublicKey);
  if (context.sha256Hex(rawNodePub) !== binding.nodeKeyFingerprint) {
    return { ok: false, error: "auth/node-key-mismatch" };
  }

  const signed = parseBotSigned(value);
  if (!signed || signed.purpose !== "node-proof") {
    return { ok: false, error: "auth/invalid" };
  }
  if (
    signed.issuer !== binding.nodeId ||
    !sameBotAudience(signed.audience, { kind: "device", deviceId: binding.deviceId })
  ) {
    return { ok: false, error: "auth/invalid" };
  }
  if (
    signed.kid !== binding.nodeKeyFingerprint ||
    signed.payload.keyFingerprint !== binding.nodeKeyFingerprint
  ) {
    return { ok: false, error: "auth/node-key-mismatch" };
  }

  try {
    if (!context.verify(rawNodePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
      return { ok: false, error: "auth/node-key-mismatch" };
    }
  } catch {
    return { ok: false, error: "auth/node-key-mismatch" };
  }

  const ch = signed.payload.challenge;
  const chWindow = checkPlatformWindow(ch.issuedAt, ch.expiresAt, context.time);
  if (!chWindow.ok) {
    return {
      ok: false,
      error: chWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
    };
  }

  const expectedOfferDigest = computeBotOfferDigest(context.offer, context.sha256Hex);
  if (
    ch.purpose !== "bot-handshake" ||
    ch.issuer !== binding.nodeId ||
    !sameBotAudience(ch.audience, { kind: "device", deviceId: binding.deviceId }) ||
    ch.origin !== binding.platformOrigin ||
    ch.path !== BOT_PROTOCOL_PATH ||
    ch.offerDigest !== expectedOfferDigest ||
    ch.connectionNonce !== context.offer.connectionNonce ||
    ch.leaseId !== binding.leaseId ||
    ch.bindingId !== binding.bindingId ||
    ch.subject.nodeId !== binding.nodeId ||
    ch.subject.botId !== binding.botId ||
    ch.subject.accountId !== binding.accountId ||
    ch.subject.registrationId !== binding.registrationId ||
    ch.subject.deviceId !== binding.deviceId
  ) {
    return { ok: false, error: "auth/invalid" };
  }

  return { ok: true, value: signed };
}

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
export function verifyBotAppProof(
  value: unknown,
  context: BotAppProofVerifyContext,
): BotResult<BotSigned<"app-proof">, BotHandshakeRejectCode> {
  const challenge = parseBotHandshakeChallenge(context.expectedChallenge);
  if (!challenge || !isPlatformBase64url(context.devicePublicKey, 32) || !isSha256Hex(context.deviceKeyFingerprint)) {
    return { ok: false, error: "auth/invalid" };
  }

  const rawDevicePub = b64urlDecode(context.devicePublicKey);
  if (context.sha256Hex(rawDevicePub) !== context.deviceKeyFingerprint) {
    return { ok: false, error: "auth/invalid" };
  }

  if (context.isChallengeConsumed(challenge.challengeId)) {
    return { ok: false, error: "auth/replay" };
  }

  const signed = parseBotSigned(value);
  if (!signed || signed.purpose !== "app-proof") {
    return { ok: false, error: "auth/invalid" };
  }

  if (context.isChallengeConsumed(signed.payload.challenge.challengeId)) {
    return { ok: false, error: "auth/replay" };
  }

  const chWindow = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, context.time);
  if (!chWindow.ok) {
    return {
      ok: false,
      error: chWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
    };
  }

  if (
    signed.issuer !== challenge.subject.deviceId ||
    !sameBotAudience(signed.audience, { kind: "bot-node", nodeId: challenge.subject.nodeId }) ||
    signed.kid !== context.deviceKeyFingerprint ||
    signed.payload.keyFingerprint !== context.deviceKeyFingerprint ||
    botCanonicalJson(signed.payload.challenge) !== botCanonicalJson(challenge)
  ) {
    return { ok: false, error: "auth/invalid" };
  }

  try {
    if (!context.verify(rawDevicePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
      return { ok: false, error: "auth/invalid" };
    }
  } catch {
    return { ok: false, error: "auth/invalid" };
  }

  return { ok: true, value: signed };
}

// ---------------------------------------------------------------------------
// Accessor-safe general JSON snapshot for business wire frames & BotContextV1
// ---------------------------------------------------------------------------

function botDataSnapshot(value: unknown): unknown {
  const active = new Set<object>();
  let budget = 0;
  function copy(v: unknown, depth: number): unknown {
    if (++budget > 262_144 || depth > 32) throw new TypeError("Invalid bot data budget");
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v) || Object.is(v, -0)) throw new TypeError("Invalid bot number");
      return v;
    }
    if (!v || typeof v !== "object" || active.has(v)) throw new TypeError("Invalid bot data");
    const proto = Object.getPrototypeOf(v);
    const keys = Reflect.ownKeys(v);
    active.add(v);
    let result: unknown;
    if (Array.isArray(v)) {
      const length = Object.getOwnPropertyDescriptor(v, "length");
      if (
        proto !== Array.prototype ||
        !length ||
        !Object.hasOwn(length, "value") ||
        !Number.isSafeInteger(length.value) ||
        length.value < 0 ||
        length.value > 10_000 ||
        keys.length !== length.value + 1
      ) {
        throw new TypeError("Invalid bot array");
      }
      const items: unknown[] = [];
      for (let i = 0; i < length.value; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) throw new TypeError("Invalid bot array element");
        items.push(copy(d.value, depth + 1));
      }
      result = items;
    } else {
      if (proto !== Object.prototype && proto !== null) throw new TypeError("Invalid bot record");
      const data: Record<string, unknown> = {};
      for (const key of keys) {
        if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") {
          throw new TypeError("Invalid bot object key");
        }
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) throw new TypeError("Invalid bot property descriptor");
        data[key] = copy(d.value, depth + 1);
      }
      result = data;
    }
    active.delete(v);
    return result;
  }
  return copy(value, 0);
}

// ---------------------------------------------------------------------------
// BotContextV1 & handshake frame parsers
// ---------------------------------------------------------------------------

const isNonEmptyString = (v: unknown, max = 1024): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

const checkBotLimits: Check = v =>
  platformExact(v, {
    maxFrameBytes: positiveInt,
    maxAttachmentBytes: positiveInt,
    maxAttachmentChunkBytes: positiveInt,
    maxDeliverableChunkBytes: positiveInt,
    confirmationTtlMs: positiveInt,
  });

const checkBotActiveTurnSnapshot: Check = v =>
  platformExact(v, {
    turnId: x => isNonEmptyString(x, 128),
    requestId: x => isNonEmptyString(x, 128),
    threadId: x => isNonEmptyString(x, 256),
    status: oneOf(["running", "awaiting_confirmation"]),
    model: isModelId,
    startedAt: platformInteger,
    lastSeq: platformInteger,
  });

const checkBotPendingConfirmation: Check = v =>
  isPlainRecord(v) &&
  platformExact(v, {
    ...(Object.hasOwn(v, "legacyLive") ? { legacyLive: (x: unknown) => x === true } : {}),
    confirmId: x => isNonEmptyString(x, 128),
    turnId: x => isNonEmptyString(x, 128),
    toolCallId: x => isNonEmptyString(x, 128),
    toolName: x => isNonEmptyString(x, 128),
    title: x => isNonEmptyString(x, 256),
    summary: x => typeof x === "string" && x.length <= 2048,
    argsDigest: isSha256Hex,
    argsPreview: x => isPlainRecord(x),
    ...(Object.hasOwn(v, "allowTurnGrant") ? { allowTurnGrant: (x: unknown) => typeof x === "boolean" } : {}),
    createdAt: platformInteger,
    expiresAt: platformInteger,
  });

const isBotReasoningEffort: Check = v =>
  typeof v === "string" && (BOT_REASONING_EFFORTS as readonly string[]).includes(v);

const checkBotModelEfforts: Check = v => {
  if (!isPlainRecord(v)) return false;
  const keys = Object.keys(v);
  return keys.length <= BOT_MAX_MODELS_PER_NODE && keys.every(key => {
    const efforts = (v as Record<string, unknown>)[key];
    return isModelId(key) && checkArray<string>(isBotReasoningEffort, e => e, BOT_REASONING_EFFORTS.length)(efforts)
      && (efforts as unknown[]).length > 0;
  });
};

const checkBotModelList = checkArray<string>(isModelId, model => model, BOT_MAX_MODELS_PER_NODE);
const checkBotChatAttachmentMimeTypes = checkArray<string>(oneOf(BOT_CHAT_ATTACHMENT_MIME_TYPES), mime => mime, BOT_CHAT_ATTACHMENT_MIME_TYPES.length);

export function parseBotModelOptions(value: unknown): BotModelOptions | null {
  let snap: unknown;
  try {
    snap = botDataSnapshot(value);
  } catch {
    return null;
  }
  if (!platformExact(snap, {
    modelCatalog: checkBotModelList,
    selectedModel: nullable(isModelId),
    modelEfforts: checkBotModelEfforts,
    selectedReasoningEffort: nullable(isBotReasoningEffort),
    imageModels: checkBotModelList,
    attachmentMimeTypes: checkBotChatAttachmentMimeTypes,
  })) return null;
  const options = snap as BotModelOptions;
  const { modelCatalog, selectedModel, modelEfforts, selectedReasoningEffort, imageModels } = options;
  const models = new Set(modelCatalog);
  if ((selectedModel !== null && !models.has(selectedModel)) ||
      !imageModels.every(model => models.has(model)) ||
      !Object.keys(modelEfforts).every(model => models.has(model))) return null;
  if (selectedReasoningEffort !== null && (selectedModel === null ||
      !Object.hasOwn(modelEfforts, selectedModel) || !modelEfforts[selectedModel]?.includes(selectedReasoningEffort))) return null;
  return options;
}

const checkBotWebFeatureState = oneOf(["available", "unconfigured", "disabled"]);
const checkBotChatFeatures: Check = v => platformExact(v, {
  webSearch: checkBotWebFeatureState,
  webRead: checkBotWebFeatureState,
  defaultModel: nullable(isModelId),
  imageModels: checkBotModelList,
  attachmentMimeTypes: checkBotChatAttachmentMimeTypes,
});

const checkBotContextV1: Check = v => {
  if (!isPlainRecord(v)) return false;
  const {
    modelEfforts,
    selectedReasoningEffort,
    modelOptions,
    connectorAccess,
    accountConnectors,
    googleConnection,
    cliConnectors,
    mcpConnections,
    mailConnection,
    gitlabConnection,
    cteamConnection,
    obsidianConnection,
    pendingDispatch, coordView, coordTopics, coordPlan, chatFollow, taskPush, workLookup,
    dshDispatch, routeOptions, personal, tasks, tasksView, taskInteractions, taskFiles, taskFileRefs, taskQueue, tasksExecute, taskAnchors, taskCommandRead,
    spaces, knowledge, knowledgeHub,
    computer,
    chatFeatures,
    turnStatus,
    recentHistory,
    turnSources,
    memory,
    threadsSummary,
    privateRecords, toolTrace, privateApproval, privateRevise, autoReview, reviewRouting, replyActions, dispatchConfig, dispatchPlan,
    agentProfile,
    skills,
    managedSkillSpaceId,
    groups,
    groupSenderName,
    multiUserGroups,
    ...rest
  } = v as Record<string, unknown>;
  if (!checkBotContextBase(rest)) return false;
  const context = rest as unknown as BotContextV1;
  if (Object.hasOwn(v, "modelOptions") && (modelOptions !== true || !context.negotiatedCaps.includes(BOT_CAP_MODEL_OPTIONS))) return false;
  if (Object.hasOwn(v, "connectorAccess") && (connectorAccess !== true || context.botId === BOT_SHARED_GROUP_ANCHOR
    || context.threadId.startsWith("group:") || !context.negotiatedCaps.includes(BOT_CAP_CONNECTOR_ACCESS))) return false;
  if (Object.hasOwn(v, "accountConnectors") && (accountConnectors !== true || connectorAccess !== true
    || !context.negotiatedCaps.includes(BOT_CAP_ACCOUNT_CONNECTORS))) return false;
  if (Object.hasOwn(v, "googleConnection") && (googleConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION))) return false;
  if (Object.hasOwn(v, "cliConnectors") && (!context.negotiatedCaps.includes(BOT_CAP_CLI_CONNECTORS) || !isBotCliConnectorsContext(cliConnectors))) return false;
  if (Object.hasOwn(v, "mcpConnections") && (!context.negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS) || !isBotMcpConnectionsContext(mcpConnections))) return false;
  if (Object.hasOwn(v, "mailConnection") && (!context.negotiatedCaps.includes(BOT_CAP_MAIL_CONNECTION) || !isBotMailConnectionContext(mailConnection))) return false;
  if (Object.hasOwn(v, "gitlabConnection") && (gitlabConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_GITLAB_CONNECTION))) return false;
  if (Object.hasOwn(v, "cteamConnection") && (cteamConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_CTEAM_CONNECTION))) return false;
  if (Object.hasOwn(v, "obsidianConnection") && (obsidianConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_OBSIDIAN_CONNECTION))) return false;
  if (Object.hasOwn(v, "tasks") && (tasks !== true || !context.negotiatedCaps.includes(BOT_CAP_TASKS) || !managedSkillSpaceId || dshDispatch !== true)) return false;
  if (Object.hasOwn(v, "tasksView") && (tasksView !== true || !context.negotiatedCaps.includes(BOT_CAP_TASKS_VIEW) || tasks !== true || !managedSkillSpaceId || dshDispatch !== true)) return false;
  if (Object.hasOwn(v, "taskInteractions") && (taskInteractions !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS) || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true)) return false;
  if (Object.hasOwn(v, "taskFiles") && (taskFiles !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_FILES) || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true)) return false;
  if (Object.hasOwn(v, "taskFileRefs") && (taskFileRefs !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_FILE_REFS) || taskFiles !== true || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true)) return false;
  if (Object.hasOwn(v, "taskQueue") && (taskQueue !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_QUEUE) || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true)) return false;
  if (Object.hasOwn(v, "taskCommandRead") && (taskCommandRead !== true || taskAnchors !== true
    || !context.negotiatedCaps.includes(BOT_CAP_TASK_COMMAND_READ))) return false;
  if (Object.hasOwn(v, "taskAnchors") && (taskAnchors !== true || tasksView !== true
    || tasksExecute !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_ANCHORS))) return false;
  if (Object.hasOwn(v, "tasksExecute") && (tasksExecute !== true || !context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE) || tasks !== true || !managedSkillSpaceId || dshDispatch !== true)) return false;
  if (Object.hasOwn(v, "personal") && (personal !== true || dshDispatch !== true || !context.negotiatedCaps.includes(BOT_CAP_PERSONAL))) return false;
  if (Object.hasOwn(v, "dshDispatch") && (dshDispatch !== true || !context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH))) return false;
  for (const [flag, cap] of [["pendingDispatch", BOT_CAP_PENDING_DISPATCH], ["coordView", BOT_CAP_COORD_VIEW], ["taskPush", BOT_CAP_TASK_PUSH]] as const) {
    if (Object.hasOwn(v, flag) && (v[flag] !== true || dshDispatch !== true || context.botId === BOT_SHARED_GROUP_ANCHOR
      || !context.negotiatedCaps.includes(cap))) return false;
  }
  if (Object.hasOwn(v, "coordTopics") && (coordTopics !== true || coordView !== true || !threadsSummary
    || !context.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS))) return false;
  if (Object.hasOwn(v, "workLookup") && (workLookup !== true || !isBotThreadsContext(threadsSummary)
    || !context.negotiatedCaps.includes(BOT_CAP_WORK_LOOKUP)
    || ![context.threadId, threadsSummary.activeThreadId].every(id => isBotWorkThread(id) && isOwnedBotThreadId(id, context.botId, context.accountId)))) return false;
  if (Object.hasOwn(v, "coordPlan") && (coordPlan !== true || coordView !== true || !dshDispatch
    || !context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN))) return false;
  if (Object.hasOwn(v, "chatFollow") && (chatFollow !== true || coordView !== true || !threadsSummary
    || context.threadId.startsWith("group:") || !context.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW))) return false;
  if (Object.hasOwn(v, "routeOptions") && (routeOptions !== true || dshDispatch !== true
    || context.botId === BOT_SHARED_GROUP_ANCHOR || !context.negotiatedCaps.includes(BOT_CAP_ROUTE_OPTIONS))) return false;
  if (Object.hasOwn(v, "spaces") && (spaces !== true || !context.negotiatedCaps.includes(BOT_CAP_SPACES))) return false;
  if (Object.hasOwn(v, "knowledge") && (knowledge !== true || spaces !== true || !context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE))) return false;
  if (Object.hasOwn(v, "knowledgeHub") && (knowledgeHub !== true || knowledge !== true || !context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE_HUB)
    || context.botId === BOT_SHARED_GROUP_ANCHOR || context.threadId.startsWith("group:") || isBotCoordTopicId(context.threadId))) return false;
  if (Object.hasOwn(v, "computer") && (!context.negotiatedCaps.includes(BOT_CAP_COMPUTER) || !isBotComputerContext(computer))) return false;
  if (Object.hasOwn(v, "turnStatus") && (turnStatus !== true || !context.negotiatedCaps.includes(BOT_CAP_TURN_STATUS))) return false;
  if (Object.hasOwn(v, "recentHistory") && (recentHistory !== true || !context.negotiatedCaps.includes(BOT_CAP_RECENT_HISTORY))) return false;
  if (Object.hasOwn(v, "turnSources") && (turnSources !== true || !context.negotiatedCaps.includes(BOT_CAP_TURN_SOURCES))) return false;
  if (Object.hasOwn(v, "memory") && (!context.negotiatedCaps.includes(BOT_CAP_MEMORY) || !isBotMemoryContext(memory))) return false;
  if (Object.hasOwn(v, "threadsSummary") && (!context.negotiatedCaps.includes(BOT_CAP_THREADS) || !isBotThreadsContext(threadsSummary))) return false;
  if (Object.hasOwn(v, "privateRecords") && (privateRecords !== true || !threadsSummary || context.botId === BOT_SHARED_GROUP_ANCHOR
    || context.threadId.startsWith("group:") || !context.negotiatedCaps.includes(BOT_CAP_PRIVATE_RECORDS))) return false;
  if (Object.hasOwn(v, "toolTrace") && (toolTrace !== true || !acceptsBotToolTrace(context.negotiatedCaps, v as unknown as BotContextV1))) return false;
  if (Object.hasOwn(v, "privateApproval") && (privateApproval !== true || privateRecords !== true
    || !context.negotiatedCaps.includes(BOT_CAP_PRIVATE_APPROVAL))) return false;
  // Older nodes echo unrecognised offers. Only an explicit marker advertises support.
  if (Object.hasOwn(v, "privateRevise") && (privateRevise !== true || privateApproval !== true || isBotCoordTopicId(context.threadId)
    || !context.negotiatedCaps.includes(BOT_CAP_PRIVATE_REVISE))) return false;
  if (Object.hasOwn(v, "autoReview") && ((autoReview !== "shadow" && autoReview !== "enforce")
    || privateApproval !== true || !computer || isBotCoordTopicId(context.threadId)
    || !context.negotiatedCaps.includes(BOT_CAP_AUTO_REVIEW))) return false;
  if (Object.hasOwn(v, "reviewRouting") && (reviewRouting !== true || !autoReview
    || !context.negotiatedCaps.includes(BOT_CAP_REVIEW_ROUTING))) return false;
  if (Object.hasOwn(v, "replyActions") && (replyActions !== true || privateRecords !== true
    || isBotCoordTopicId(context.threadId) || !context.negotiatedCaps.includes(BOT_CAP_REPLY_ACTIONS))) return false;
  if (Object.hasOwn(v, "dispatchConfig") && (dispatchConfig !== true || privateApproval !== true || privateRecords !== true
    || dshDispatch !== true || context.botId === BOT_SHARED_GROUP_ANCHOR || context.threadId.startsWith("group:")
    || isBotCoordTopicId(context.threadId) || !context.negotiatedCaps.includes(BOT_CAP_DISPATCH_CONFIG))) return false;
  if (Object.hasOwn(v, "dispatchPlan") && (dispatchPlan !== true || dispatchConfig !== true
    || !context.negotiatedCaps.includes(BOT_CAP_DISPATCH_PLAN))) return false;
  if (context.negotiatedCaps.includes(BOT_CAP_PRIVATE_LEGACY_LIVE) ? privateApproval !== true
    : context.pendingConfirmations.some(item => item.legacyLive)) return false;
  if (Object.hasOwn(v, "agentProfile") && (agentProfile !== true || !context.negotiatedCaps.includes(BOT_CAP_AGENT_PROFILE))) return false;
  if (Object.hasOwn(v, "managedSkillSpaceId") && (!context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS)
    || !isSkillResourceId(managedSkillSpaceId, "space") || context.botId === BOT_SHARED_GROUP_ANCHOR)) return false;
  if (Object.hasOwn(v, "skills") && (!context.negotiatedCaps.includes(BOT_CAP_SKILLS) || !isBotSkillsContext(skills))) return false;
  if (Object.hasOwn(v, "groups") && (!context.negotiatedCaps.includes(BOT_CAP_GROUPS) || !isBotGroupsContext(groups))) return false;
  if (Object.hasOwn(v, "groupSenderName") && (groupSenderName !== true || groups === undefined
    || !context.negotiatedCaps.includes(BOT_CAP_GROUP_SENDER_NAME))) return false;
  if ((context.botId === BOT_SHARED_GROUP_ANCHOR) !== (multiUserGroups === true)) return false;
  if (Object.hasOwn(v, "multiUserGroups") && (multiUserGroups !== true || groups === undefined
    || !context.negotiatedCaps.includes(BOT_CAP_MULTI_USER_GROUPS))) return false;
  if (Object.hasOwn(v, "chatFeatures")) {
    if (!context.negotiatedCaps.includes(BOT_CAP_CHAT_FEATURES) || !checkBotChatFeatures(chatFeatures)) return false;
    const features = chatFeatures as BotChatFeatures;
    if ((features.defaultModel !== null && !context.modelCatalog.includes(features.defaultModel)) ||
        !features.imageModels.every(model => context.modelCatalog.includes(model))) return false;
  }
  if (modelEfforts !== undefined && !checkBotModelEfforts(modelEfforts)) return false;
  if (selectedReasoningEffort !== undefined && !nullable(isBotReasoningEffort)(selectedReasoningEffort)) return false;
  // A selection only makes sense next to the per-model map that defines it.
  if (selectedReasoningEffort !== undefined && selectedReasoningEffort !== null) {
    const model = (rest as { selectedModel?: unknown }).selectedModel;
    const allowed = typeof model === "string" ? (modelEfforts as Record<string, readonly string[]> | undefined)?.[model] : undefined;
    if (allowed === undefined || !allowed.includes(selectedReasoningEffort as string)) return false;
  }
  return true;
};

const checkBotContextBase: Check = v =>
  platformExact(v, {
    schemaVersion: literal(1),
    protocolVersion: literal(BOT_PROTOCOL_VERSION),
    nodeId: isBotNodeId,
    botId: isBotId,
    accountId: isAccountId,
    registrationId: isRegistrationId,
    deviceId: isDeviceId,
    leaseId: isLeaseId,
    bindingId: isBotBindingId,
    threadId: x => isNonEmptyString(x, 256),
    negotiatedCaps: checkArray<string>(isCapName, c => c, 128),
    limits: checkBotLimits,
    authEpoch: checkBotAuthEpoch,
    policyRevision: positiveInt,
    leaseExpiresAt: positiveInt,
    policyExpiresAt: positiveInt,
    selectedModel: nullable(isModelId),
    modelCatalog: checkArray<string>(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
    capabilityPacks: checkArray<string>(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length),
    activeTurn: nullable(checkBotActiveTurnSnapshot),
    pendingConfirmations: checkArray<BotPendingConfirmation>(
      checkBotPendingConfirmation,
      c => c.confirmId,
      64,
    ),
  });

export function parseBotContextV1(value: unknown): BotContextV1 | null {
  try {
    const snap = botDataSnapshot(value);
    return checkBotContextV1(snap) ? (snap as BotContextV1) : null;
  } catch {
    return null;
  }
}

export function parseBotHandshakeFrame(value: unknown): BotHandshakeFrame | null {
  let snap: unknown;
  try {
    snap = botDataSnapshot(value);
  } catch {
    return null;
  }
  if (!isPlainRecord(snap)) return null;
  switch (snap.t) {
    case "bot/offer": {
      if (
        !platformExact(snap, {
          t: literal("bot/offer"),
          schemaVersion: literal(1),
          caps: checkArray<string>(isCapName, c => c, 128),
          binding: checkBotBinding,
          connectionNonce: n => isPlatformBase64url(n, 32),
          lease: l => checkBotSigned(l) && (l as BotSigned).purpose === "bot-lease",
        })
      ) {
        return null;
      }
      return snap as unknown as BotOfferFrame;
    }
    case "bot/challenge": {
      if (
        !platformExact(snap, {
          t: literal("bot/challenge"),
          proof: p => checkBotSigned(p) && (p as BotSigned).purpose === "node-proof",
        })
      ) {
        return null;
      }
      return snap as unknown as BotChallengeFrame;
    }
    case "bot/hello": {
      if (
        !platformExact(snap, {
          t: literal("bot/hello"),
          proof: p => checkBotSigned(p) && (p as BotSigned).purpose === "app-proof",
        })
      ) {
        return null;
      }
      return snap as unknown as BotHelloFrame;
    }
    case "bot/accepted": {
      if (
        !platformExact(snap, {
          t: literal("bot/accepted"),
          context: checkBotContextV1,
        })
      ) {
        return null;
      }
      return snap as unknown as BotAcceptedFrame;
    }
    case "bot/rejected": {
      if (
        !platformExact(snap, {
          t: literal("bot/rejected"),
          code: oneOf(BOT_HANDSHAKE_REJECT_CODES),
          ...(Object.hasOwn(snap, "message")
            ? { message: (m: unknown) => typeof m === "string" && m.length <= 512 }
            : {}),
        })
      ) {
        return null;
      }
      return snap as unknown as BotRejectedFrame;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Business RPC argument parsers & wire frame codecs
// ---------------------------------------------------------------------------

function checkOptionalKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every(k => allowed.includes(k));
}

function isCanonicalStandardBase64(text: string): boolean {
  if (typeof text !== "string" || text.length === 0 || text.length % 4 !== 0) return false;
  try {
    base64Decode(text);
    return true;
  } catch {
    return false;
  }
}

const checkBotAttachmentRef: Check = v =>
  platformExact(v, {
    attachmentId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
    fileName: x => isNonEmptyString(x, 256) && !/[\\/\u0000-\u001f\u007f]/.test(x as string),
    mimeType: x => typeof x === "string" && (BOT_ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(x),
    bytes: x => positiveInt(x) && (x as number) <= BOT_DEFAULT_LIMITS.maxAttachmentBytes,
    sha256: isSha256Hex,
  });

export function isBotRpcMethod(method: unknown): method is BotRpcMethod {
  return typeof method === "string" && (BOT_RPC_METHODS as readonly string[]).includes(method);
}

export function parseBotRpcArgs<M extends BotRpcMethod>(method: M, rawArgs: unknown): BotRpcArgsMap[M];
export function parseBotRpcArgs(method: BotRpcMethod, rawArgs: unknown): unknown {
  let args: unknown;
  try {
    args = botDataSnapshot(rawArgs);
  } catch {
    throw new BotError("protocol/args-invalid", `invalid args snapshot for ${method}`);
  }
  if (!isPlainRecord(args)) {
    throw new BotError("protocol/args-invalid", `${method} args must be a plain object`);
  }

  if (isTaskRpcMethod(method)) {
    if (!checkTaskArgs(method, args)) throw new BotError("protocol/args-invalid");
    return args;
  }
  // Exact dispatch for CET-055 methods BEFORE legacy private or coord prefix handlers.
  if (isBotDispatchConfigMethod(method)) {
    const parsed = parseBotDispatchConfigRpcArgs(method, args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }
  if (method === "bot/private/lookup" && isBotDispatchLookupArgs(args)) {
    const parsed = parseBotDispatchLookupArgs(args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }
  if (isBotPrivateMethod(method)) {
    const parsed = parseBotPrivateRpcArgs(method, args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }
  if (isBotCoordMethod(method)) {
    const parsed = parseBotCoordRpcArgs(method, args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }
  if (isBotRouteRpcMethod(method)) {
    const parsed = parseBotRouteRpcArgs(method, args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }
  if (isBotSpaceRpcMethod(method)) {
    const parsed = parseBotSpaceRpcArgs(method, args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }
  if (isBotKnowledgeRpcMethod(method)) {
    const parsed = parseBotKnowledgeRpcArgs(method, args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }
  if (isBotGroupRpcMethod(method)) {
    const parsed = parseBotGroupRpcArgs(method, args);
    if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
    return parsed;
  }

  switch (method) {
    case "bot/private/toolTrace": {
      const parsed = parseBotToolTraceArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid");
      return parsed;
    }
    case 'bot/work/entry': {
      const parsed = parseBotWorkEntryArgs(args);
      if (!parsed) throw new BotError('protocol/args-invalid');
      return parsed;
    }
    case "bot/work/lookup": {
      const parsed = parseBotWorkLookupArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid");
      return parsed;
    }
    case "bot/turn/send": {
      if (!checkOptionalKeys(args, ["requestId", "text", "threadId", "attachments", "modelOverride", "spaceTarget", "workContext"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/send");
      }
      if (Object.hasOwn(args, "workContext") && (!isBotWorkThread(args.threadId) || args.spaceTarget !== undefined
        || !parseBotWorkContext(args.workContext))) throw new BotError("protocol/args-invalid", "invalid workContext");
      if (typeof args.requestId !== "string" || !ID_TOKEN_RE.test(args.requestId)) {
        throw new BotError("protocol/args-invalid", "invalid requestId");
      }
      if (typeof args.text !== "string" || args.text.length > 64_000) {
        throw new BotError("protocol/args-invalid", "invalid text");
      }
      if (args.threadId !== undefined && (!isNonEmptyString(args.threadId, 256))) {
        throw new BotError("protocol/args-invalid", "invalid threadId");
      }
      if (
        args.attachments !== undefined &&
        !checkArray<BotAttachmentRef>(checkBotAttachmentRef, a => a.attachmentId, 16)(args.attachments)
      ) {
        throw new BotError("protocol/args-invalid", "invalid attachments");
      }
      if (args.spaceTarget !== undefined && (!isBotSpaceId(args.spaceTarget) || args.threadId === undefined
          || (args.threadId as string).startsWith("group:"))) {
        throw new BotError("protocol/args-invalid", "invalid spaceTarget");
      }
      if (args.text.trim().length === 0 && (!args.attachments || (args.attachments as unknown[]).length === 0)) {
        throw new BotError("protocol/args-invalid", "turn requires non-empty text or attachments");
      }
      if (args.modelOverride !== undefined && !isModelId(args.modelOverride)) {
        throw new BotError("protocol/args-invalid", "invalid modelOverride");
      }
      return args;
    }

    case "bot/turn/cancel": {
      if (!checkOptionalKeys(args, ["turnId", "threadId", "reason"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/cancel");
      }
      if (typeof args.turnId !== "string" || !ID_TOKEN_RE.test(args.turnId)) {
        throw new BotError("protocol/args-invalid", "invalid turnId");
      }
      if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
        throw new BotError("protocol/args-invalid", "invalid threadId");
      }
      if (args.reason !== undefined && (typeof args.reason !== "string" || args.reason.length > 256)) {
        throw new BotError("protocol/args-invalid", "invalid reason");
      }
      return args;
    }

    case "bot/turn/subscribe": {
      if (!checkOptionalKeys(args, ["threadId", "turnId", "afterSeq"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/subscribe");
      }
      if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
        throw new BotError("protocol/args-invalid", "invalid threadId");
      }
      if (args.turnId !== undefined && (typeof args.turnId !== "string" || !ID_TOKEN_RE.test(args.turnId))) {
        throw new BotError("protocol/args-invalid", "invalid turnId");
      }
      if (args.afterSeq !== undefined && !platformInteger(args.afterSeq)) {
        throw new BotError("protocol/args-invalid", "invalid afterSeq");
      }
      return args;
    }

    case "bot/turn/status": {
      if (!platformExact(args, {
        requestId: value => typeof value === "string" && ID_TOKEN_RE.test(value),
        threadId: value => isNonEmptyString(value, 256),
      })) {
        throw new BotError("protocol/args-invalid", "invalid turn status query");
      }
      return args;
    }

    case "bot/history": {
      if (!checkOptionalKeys(args, ["threadId", "cursor", "limit", "order"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/history");
      }
      if (args.order !== undefined && args.order !== "recent") {
        throw new BotError("protocol/args-invalid", "invalid history order");
      }
      if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
        throw new BotError("protocol/args-invalid", "invalid threadId");
      }
      if (args.cursor !== undefined && !isNonEmptyString(args.cursor, 256)) {
        throw new BotError("protocol/args-invalid", "invalid cursor");
      }
      if (args.limit !== undefined && (!positiveInt(args.limit) || (args.limit as number) > 200)) {
        throw new BotError("protocol/args-invalid", "invalid limit");
      }
      return args;
    }

    case "bot/confirm/respond": {
      if (!checkOptionalKeys(args, ["confirmId", "turnId", "toolCallId", "argsDigest", "decision"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/confirm/respond");
      }
      if (
        typeof args.confirmId !== "string" ||
        !ID_TOKEN_RE.test(args.confirmId) ||
        typeof args.turnId !== "string" ||
        !ID_TOKEN_RE.test(args.turnId) ||
        typeof args.toolCallId !== "string" ||
        !ID_TOKEN_RE.test(args.toolCallId) ||
        !isSha256Hex(args.argsDigest)
      ) {
        throw new BotError("protocol/args-invalid", "invalid confirmation identifiers");
      }
      if (!isPlainRecord(args.decision) || typeof args.decision.approved !== "boolean") {
        throw new BotError("protocol/args-invalid", "invalid confirmation decision");
      }
      if (args.decision.approved) {
        if (
          !checkOptionalKeys(args.decision, ["approved", "grantScope"]) ||
          (args.decision.grantScope !== undefined &&
            args.decision.grantScope !== "once" &&
            args.decision.grantScope !== "turn")
        ) {
          throw new BotError("protocol/args-invalid", "invalid approved decision");
        }
      } else {
        if (
          !checkOptionalKeys(args.decision, ["approved", "reason"]) ||
          (args.decision.reason !== undefined &&
            (typeof args.decision.reason !== "string" || args.decision.reason.length > 512))
        ) {
          throw new BotError("protocol/args-invalid", "invalid declined decision");
        }
      }
      return args;
    }

    case "bot/model/options": {
      if (!platformExact(args, {})) {
        throw new BotError("protocol/args-invalid", "invalid Bot model options query");
      }
      return args;
    }

    case "bot/model/set": {
      if (!checkOptionalKeys(args, ["model", "reasoningEffort"]) || !isModelId(args.model)) {
        throw new BotError("protocol/args-invalid", "invalid model");
      }
      if (args.reasoningEffort !== undefined && !isBotReasoningEffort(args.reasoningEffort)) {
        throw new BotError("protocol/args-invalid", "invalid reasoningEffort");
      }
      return args;
    }

    case "bot/personal/settings/get": {
      if (!platformExact(args, {})) {
        throw new BotError("protocol/args-invalid", "invalid personal Bot settings query");
      }
      return args;
    }

    case "bot/personal/settings/set": {
      const parsed = parseBotPersonalSettingsSetArgs(args);
      if (!parsed) {
        throw new BotError("protocol/args-invalid", "invalid personal Bot settings");
      }
      return parsed;
    }

    case "bot/memory/list": {
      const parsed = parseBotMemoryListArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/memory/list args");
      return parsed;
    }

    case "bot/memory/search": {
      const parsed = parseBotMemorySearchArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/memory/search args");
      return parsed;
    }

    case "bot/memory/upsert": {
      const parsed = parseBotMemoryUpsertArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/memory/upsert args");
      return parsed;
    }

    case "bot/memory/delete": {
      const parsed = parseBotMemoryDeleteArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/memory/delete args");
      return parsed;
    }

    case "bot/memory/clear": {
      const parsed = parseBotMemoryClearArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/memory/clear args");
      return parsed;
    }

    case "bot/thread/list": {
      const parsed = parseBotThreadListArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/thread/list args");
      return parsed;
    }

    case "bot/thread/create": {
      const parsed = parseBotThreadCreateArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/thread/create args");
      return parsed;
    }

    case "bot/thread/update": {
      const parsed = parseBotThreadUpdateArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/thread/update args");
      return parsed;
    }

    case "bot/thread/clear": {
      const parsed = parseBotThreadClearArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/thread/clear args");
      return parsed;
    }

    case "bot/thread/delete": {
      const parsed = parseBotThreadDeleteArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/thread/delete args");
      return parsed;
    }

    case "bot/skill/managed/list":
    case "bot/skill/managed/set": {
      const parsed = method === "bot/skill/managed/list" ? parseBotManagedSkillListArgs(args) : parseBotManagedSkillSetArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", `invalid ${method} args`);
      return parsed;
    }

    case "bot/skill/list": {
      const parsed = parseBotSkillListArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/skill/list args");
      return parsed;
    }

    case "bot/skill/get": {
      const parsed = parseBotSkillGetArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/skill/get args");
      return parsed;
    }

    case "bot/skill/upsert": {
      const parsed = parseBotSkillUpsertArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/skill/upsert args");
      return parsed;
    }

    case "bot/skill/delete": {
      const parsed = parseBotSkillDeleteArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/skill/delete args");
      return parsed;
    }

    case "bot/connector/access": {
      const request = parseBotConnectorAccessRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid connector access request");
      return request;
    }

    case "bot/google/connection": {
      const request = parseBotGoogleConnectionRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid Google connection request");
      return request;
    }

    case "bot/cli/connection": {
      const request = parseBotCliConnectionRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid CLI connection request");
      return request;
    }

    case "bot/mcp/connection": {
      const request = parseBotMcpConnectionRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid MCP connection request");
      return request;
    }

    case "bot/mail/connection": {
      const request = parseBotMailConnectionRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid mail connection request");
      return request;
    }

    case "bot/gitlab/connection":
    case "bot/cteam/connection":
    case "bot/obsidian/connection": {
      const request = method === "bot/gitlab/connection" ? parseBotGitLabConnectionRequest(args)
        : method === "bot/cteam/connection" ? parseBotCTeamConnectionRequest(args)
        : parseBotObsidianConnectionRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid connector request");
      return request;
    }

    case "bot/personal": {
      const request = parsePersonalRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid personal queue request");
      return request;
    }
    case "bot/dsh/connection": {
      const request = parseBotDshConnectionRequest(args);
      if (!request) throw new BotError("protocol/args-invalid", "invalid DSH connection request");
      return request;
    }

    case "bot/computer/status":
    case "bot/computer/stream/open":
    case "bot/computer/settings/get": {
      if (!platformExact(args, {})) {
        throw new BotError("protocol/args-invalid", `unexpected field in ${method}`);
      }
      return args;
    }

    case "bot/computer/settings/set": {
      const parsed = parseBotComputerSettingsSetArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/computer/settings/set args");
      return parsed;
    }

    case "bot/computer/stream/close": {
      const parsed = parseBotComputerStreamCloseArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/computer/stream/close args");
      return parsed;
    }

    case "bot/computer/control": {
      const parsed = parseBotComputerControlArgs(args);
      if (!parsed) throw new BotError("protocol/args-invalid", "invalid bot/computer/control args");
      return parsed;
    }

    case "bot/schedule/list": {
      if (!checkOptionalKeys(args, ["threadId"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/list");
      }
      if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
        throw new BotError("protocol/args-invalid", "invalid threadId");
      }
      return args;
    }

    case "bot/schedule/create": {
      if (!checkOptionalKeys(args, ["threadId", "name", "prompt", "cron", "runAt", "endAt", "timezone", "status"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/create");
      }
      if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
        throw new BotError("protocol/args-invalid", "invalid threadId");
      }
      if (!isNonEmptyString(args.prompt, 8_000)) {
        throw new BotError("protocol/args-invalid", "invalid schedule prompt");
      }
      if (args.name !== undefined && !isNonEmptyString(args.name, 128)) {
        throw new BotError("protocol/args-invalid", "invalid schedule name");
      }
      const hasCron = args.cron !== undefined;
      const hasRunAt = args.runAt !== undefined;
      if (hasCron === hasRunAt) {
        throw new BotError("protocol/args-invalid", "schedule requires exactly one of cron or runAt");
      }
      if (hasCron && !isNonEmptyString(args.cron, 128)) {
        throw new BotError("protocol/args-invalid", "invalid cron expression");
      }
      if (hasRunAt && !positiveInt(args.runAt)) {
        throw new BotError("protocol/args-invalid", "invalid runAt");
      }
      if (args.endAt !== undefined && (!hasCron || !positiveInt(args.endAt))) {
        throw new BotError("protocol/args-invalid", "invalid endAt");
      }
      if (args.timezone !== undefined && !isNonEmptyString(args.timezone, 100)) {
        throw new BotError("protocol/args-invalid", "invalid timezone");
      }
      if (args.status !== undefined && args.status !== "active" && args.status !== "paused") {
        throw new BotError("protocol/args-invalid", "invalid schedule status");
      }
      return args;
    }

    case "bot/schedule/update": {
      if (
        !checkOptionalKeys(args, [
          "scheduleId",
          "name",
          "prompt",
          "cron",
          "runAt",
          "endAt",
          "timezone",
          "status",
        ])
      ) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/update");
      }
      if (typeof args.scheduleId !== "string" || !ID_TOKEN_RE.test(args.scheduleId)) {
        throw new BotError("protocol/args-invalid", "invalid scheduleId");
      }
      if (args.name !== undefined && !isNonEmptyString(args.name, 128)) {
        throw new BotError("protocol/args-invalid", "invalid schedule name");
      }
      if (args.prompt !== undefined && !isNonEmptyString(args.prompt, 8_000)) {
        throw new BotError("protocol/args-invalid", "invalid schedule prompt");
      }
      if (args.cron !== undefined && !isNonEmptyString(args.cron, 128)) {
        throw new BotError("protocol/args-invalid", "invalid cron");
      }
      if (args.runAt !== undefined && !positiveInt(args.runAt)) {
        throw new BotError("protocol/args-invalid", "invalid runAt");
      }
      if (args.endAt !== undefined && args.endAt !== null && !positiveInt(args.endAt)) {
        throw new BotError("protocol/args-invalid", "invalid endAt");
      }
      if (args.timezone !== undefined && !isNonEmptyString(args.timezone, 100)) {
        throw new BotError("protocol/args-invalid", "invalid timezone");
      }
      if (args.status !== undefined && args.status !== "active" && args.status !== "paused") {
        throw new BotError("protocol/args-invalid", "invalid status");
      }
      return args;
    }

    case "bot/schedule/pause":
    case "bot/schedule/delete": {
      if (!checkOptionalKeys(args, ["scheduleId"])) {
        throw new BotError("protocol/args-invalid", `unexpected field in ${method}`);
      }
      if (typeof args.scheduleId !== "string" || !ID_TOKEN_RE.test(args.scheduleId)) {
        throw new BotError("protocol/args-invalid", "invalid scheduleId");
      }
      return args;
    }

    case "bot/attachment/begin": {
      if (!checkOptionalKeys(args, ["uploadId", "fileName", "mimeType", "totalBytes", "sha256"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/begin");
      }
      if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
        throw new BotError("protocol/args-invalid", "invalid uploadId");
      }
      if (
        !isNonEmptyString(args.fileName, 256) ||
        /[\\/\u0000-\u001f\u007f]/.test(args.fileName)
      ) {
        throw new BotError("protocol/args-invalid", "invalid fileName");
      }
      if (!isNonEmptyString(args.mimeType, 160)) {
        throw new BotError("protocol/args-invalid", "invalid mimeType");
      }
      if (!positiveInt(args.totalBytes)) {
        throw new BotError("protocol/args-invalid", "invalid totalBytes");
      }
      if (args.sha256 !== undefined && !isSha256Hex(args.sha256)) {
        throw new BotError("protocol/args-invalid", "invalid sha256");
      }
      return args;
    }

    case "bot/attachment/chunk": {
      if (!checkOptionalKeys(args, ["uploadId", "seq", "data"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/chunk");
      }
      if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
        throw new BotError("protocol/args-invalid", "invalid uploadId");
      }
      if (!platformInteger(args.seq)) {
        throw new BotError("protocol/args-invalid", "invalid chunk seq");
      }
      if (typeof args.data !== "string" || !isCanonicalStandardBase64(args.data)) {
        throw new BotError("protocol/args-invalid", "invalid base64 chunk data");
      }
      return args;
    }

    case "bot/attachment/commit": {
      if (!checkOptionalKeys(args, ["uploadId", "sha256"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/commit");
      }
      if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
        throw new BotError("protocol/args-invalid", "invalid uploadId");
      }
      if (args.sha256 !== undefined && !isSha256Hex(args.sha256)) {
        throw new BotError("protocol/args-invalid", "invalid sha256");
      }
      return args;
    }

    case "bot/attachment/abort": {
      if (!checkOptionalKeys(args, ["uploadId"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/abort");
      }
      if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
        throw new BotError("protocol/args-invalid", "invalid uploadId");
      }
      return args;
    }

    case "bot/deliverable/read": {
      if (!checkOptionalKeys(args, ["deliverableId", "offset", "length"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/deliverable/read");
      }
      if (typeof args.deliverableId !== "string" || !ID_TOKEN_RE.test(args.deliverableId)) {
        throw new BotError("protocol/args-invalid", "invalid deliverableId");
      }
      if (args.offset !== undefined && !platformInteger(args.offset)) {
        throw new BotError("protocol/args-invalid", "invalid offset");
      }
      if (
        args.length !== undefined &&
        (!positiveInt(args.length) || (args.length as number) > BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes)
      ) {
        throw new BotError("protocol/args-invalid", "invalid length");
      }
      return args;
    }
  }
}

export function parseBotTurnStatusResponse(value: unknown): BotTurnStatusResponse | null {
  return platformParseData<BotTurnStatusResponse>(value, response =>
    isPlainRecord(response) && platformExact(response, {
      requestId: id => typeof id === "string" && ID_TOKEN_RE.test(id),
      status: oneOf(["running", "completed", "cancelled", "failed", "incomplete", "unknown", "not_dispatched"]),
      ...(Object.hasOwn(response, "turnId") ? { turnId: (id: unknown) => typeof id === "string" && ID_TOKEN_RE.test(id) } : {}),
    }),
  );
}

export function encodeBotFrame(frame: BotClientFrame | BotServerFrame): string {
  return JSON.stringify(frame);
}

/**
 * Parses and validates one inbound client frame on `/bot/v1`.
 * Throws `BotError` with `transport/frame-too-large`, `protocol/bad-frame`,
 * `protocol/unknown-method`, or `protocol/args-invalid`.
 */
export function parseBotClientFrame(
  rawText: string,
  maxBytes: number = BOT_DEFAULT_LIMITS.maxFrameBytes,
): BotClientFrame {
  if (utf8(rawText).length > maxBytes) {
    throw new BotError("transport/frame-too-large");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    throw new BotError("protocol/bad-frame", "frame is not valid JSON");
  }
  let snap: unknown;
  try {
    snap = botDataSnapshot(decoded);
  } catch {
    throw new BotError("protocol/bad-frame", "frame contains invalid values");
  }
  if (!isPlainRecord(snap) || typeof snap.t !== "string") {
    throw new BotError("protocol/bad-frame", "frame must be an object with string field t");
  }

  switch (snap.t) {
    case "bot/offer":
    case "bot/hello": {
      const hs = parseBotHandshakeFrame(snap);
      if (!hs || (hs.t !== "bot/offer" && hs.t !== "bot/hello")) {
        throw new BotError("protocol/bad-frame", `invalid ${snap.t} frame`);
      }
      return hs;
    }
    case "req": {
      if (!checkOptionalKeys(snap, ["t", "id", "method", "args"])) {
        throw new BotError("protocol/bad-frame", "unexpected field in req frame");
      }
      if (typeof snap.id !== "string" || !ID_TOKEN_RE.test(snap.id)) {
        throw new BotError("protocol/bad-frame", "invalid req id");
      }
      if (!isBotRpcMethod(snap.method)) {
        throw new BotError("protocol/unknown-method", `unknown bot method: ${String(snap.method)}`);
      }
      const args = parseBotRpcArgs(snap.method, snap.args);
      return { t: "req", id: snap.id, method: snap.method, args } as BotReqFrame;
    }
    case "ping": {
      if (!platformExact(snap, { t: literal("ping"), at: platformInteger })) {
        throw new BotError("protocol/bad-frame", "invalid ping frame");
      }
      return snap as unknown as BotPingFrame;
    }
    case "bye": {
      if (
        !checkOptionalKeys(snap, ["t", "code", "reason"]) ||
        !platformInteger(snap.code) ||
        (snap.reason !== undefined && (typeof snap.reason !== "string" || snap.reason.length > 512))
      ) {
        throw new BotError("protocol/bad-frame", "invalid bye frame");
      }
      return snap as unknown as BotByeFrame;
    }
    default:
      throw new BotError("protocol/bad-frame", `unsupported client frame type: ${snap.t}`);
  }
}

const checkBotWireError: Check = v =>
  isPlainRecord(v) &&
  checkOptionalKeys(v, ["code", "message", "retryable", "details"]) &&
  typeof v.code === "string" &&
  Object.hasOwn(BOT_ERROR_DEFINITIONS, v.code) &&
  typeof v.message === "string" &&
  typeof v.retryable === "boolean" &&
  (v.details === undefined || isPlainRecord(v.details));

const checkBotTurnUsage: Check = v =>
  platformExact(v, {
    inputTokens: platformInteger,
    outputTokens: platformInteger,
    totalTokens: platformInteger,
  });

const checkBotDeliverableSummary: Check = v =>
  platformExact(v, {
    deliverableId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
    fileName: x => isNonEmptyString(x, 256),
    mimeType: x => isNonEmptyString(x, 160),
    bytes: platformInteger,
    sha256: isSha256Hex,
    createdAt: platformInteger,
  });

/**
 * Parses and validates one outbound server frame on `/bot/v1`.
 */
export function parseBotServerFrame(
  rawText: string,
  maxBytes: number = BOT_DEFAULT_LIMITS.maxFrameBytes,
): BotServerFrame {
  if (utf8(rawText).length > maxBytes) {
    throw new BotError("transport/frame-too-large");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    throw new BotError("protocol/bad-frame", "frame is not valid JSON");
  }
  let snap: unknown;
  try {
    snap = botDataSnapshot(decoded);
  } catch {
    throw new BotError("protocol/bad-frame", "frame contains invalid values");
  }
  if (!isPlainRecord(snap) || typeof snap.t !== "string") {
    throw new BotError("protocol/bad-frame", "frame must be an object with string field t");
  }

  switch (snap.t) {
    case "bot/work/view": {
      const parsed = parseBotWorkViewFrame(snap);
      if (!parsed) throw new BotError("protocol/bad-frame");
      return parsed;
    }
    case 'bot/gitlab/project-changed':
      if (!platformExact(snap, { t: literal('bot/gitlab/project-changed') })) throw new BotError('protocol/bad-frame');
      return { t: 'bot/gitlab/project-changed' };
    case "bot/connector/changed":
      if (!isBotConnectorChangedFrame(snap)) throw new BotError("protocol/bad-frame");
      return snap;
    case "bot/private/changed":
      if (!isBotPrivateChanged(snap) && !isBotDispatchTaskChanged(snap) && !isBotDispatchPreviewChanged(snap)) throw new BotError("protocol/bad-frame");
      return snap;
    case "bot/coord/changed":
      if (!isBotCoordChanged(snap)) throw new BotError("protocol/bad-frame");
      return snap;
    case "bot/challenge":
    case "bot/accepted":
    case "bot/rejected": {
      const hs = parseBotHandshakeFrame(snap);
      if (!hs || (hs.t !== "bot/challenge" && hs.t !== "bot/accepted" && hs.t !== "bot/rejected")) {
        throw new BotError("protocol/bad-frame", `invalid ${snap.t} frame`);
      }
      return hs;
    }
    case "res": {
      if (typeof snap.id !== "string" || !ID_TOKEN_RE.test(snap.id) || typeof snap.ok !== "boolean") {
        throw new BotError("protocol/bad-frame", "invalid res frame");
      }
      if (snap.ok) {
        if (!checkOptionalKeys(snap, ["t", "id", "ok", "value"])) {
          throw new BotError("protocol/bad-frame", "unexpected field in ok res frame");
        }
        return snap as unknown as BotResFrame;
      }
      if (!checkOptionalKeys(snap, ["t", "id", "ok", "error"]) || !checkBotWireError(snap.error)) {
        throw new BotError("protocol/bad-frame", "invalid error res frame");
      }
      return snap as unknown as BotResFrame;
    }
    case "pong": {
      if (!platformExact(snap, { t: literal("pong"), at: platformInteger })) {
        throw new BotError("protocol/bad-frame", "invalid pong frame");
      }
      return snap as unknown as BotPongFrame;
    }
    case "bye": {
      if (
        !checkOptionalKeys(snap, ["t", "code", "reason"]) ||
        !platformInteger(snap.code) ||
        (snap.reason !== undefined && typeof snap.reason !== "string")
      ) {
        throw new BotError("protocol/bad-frame", "invalid bye frame");
      }
      return snap as unknown as BotByeFrame;
    }
    case "error": {
      if (!platformExact(snap, { t: literal("error"), error: checkBotWireError })) {
        throw new BotError("protocol/bad-frame", "invalid error frame");
      }
      return snap as unknown as BotErrorFrame;
    }
    case "bot/turn/started": {
      if (
        !platformExact(snap, {
          t: literal("bot/turn/started"),
          turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          requestId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          threadId: x => isNonEmptyString(x, 256),
          seq: positiveInt,
          model: isModelId,
          startedAt: platformInteger,
          ...(Object.hasOwn(snap, "space") ? { space: isBotTurnSpaceRoute } : {}),
        })
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/turn/started frame");
      }
      return snap as unknown as BotTurnStartedFrame;
    }
    case "bot/turn/delta": {
      if (
        !platformExact(snap, {
          t: literal("bot/turn/delta"),
          turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          threadId: x => isNonEmptyString(x, 256),
          seq: positiveInt,
          kind: oneOf(["text", "reasoning"]),
          delta: x => typeof x === "string",
          at: platformInteger,
        })
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/turn/delta frame");
      }
      return snap as unknown as BotTurnDeltaFrame;
    }
    case "bot/tool/progress": {
      if (
        !checkOptionalKeys(snap, [
          "t",
          "turnId",
          "threadId",
          "seq",
          "toolCallId",
          "toolName",
          "phase",
          "summary",
          "deliverableIds",
          "at",
        ]) ||
        typeof snap.turnId !== "string" ||
        !ID_TOKEN_RE.test(snap.turnId) ||
        !isNonEmptyString(snap.threadId, 256) ||
        !positiveInt(snap.seq) ||
        typeof snap.toolCallId !== "string" ||
        !ID_TOKEN_RE.test(snap.toolCallId) ||
        !isNonEmptyString(snap.toolName, 128) ||
        !oneOf(["started", "progress", "completed", "failed", "awaiting_confirmation"])(snap.phase) ||
        (snap.summary !== undefined && typeof snap.summary !== "string") ||
        (snap.deliverableIds !== undefined &&
          !checkArray<string>(x => typeof x === "string" && ID_TOKEN_RE.test(x), id => id, 64)(snap.deliverableIds)) ||
        !platformInteger(snap.at)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/tool/progress frame");
      }
      return snap as unknown as BotToolProgressFrame;
    }
    case "bot/confirm/request": {
      if (
        !platformExact(snap, {
          t: literal("bot/confirm/request"),
          turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          threadId: x => isNonEmptyString(x, 256),
          seq: positiveInt,
          confirmation: checkBotPendingConfirmation,
          ...(Object.hasOwn(snap, "pushEventId") ? { pushEventId: isBotPushEventId } : {}),
        })
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/confirm/request frame");
      }
      return snap as unknown as BotConfirmRequestFrame;
    }
    case "bot/confirm/closed": {
      if (
        !checkOptionalKeys(snap, ["t", "confirmId", "turnId", "threadId", "seq", "reason", "at"]) ||
        typeof snap.confirmId !== "string" ||
        !ID_TOKEN_RE.test(snap.confirmId) ||
        typeof snap.turnId !== "string" ||
        !ID_TOKEN_RE.test(snap.turnId) ||
        !isNonEmptyString(snap.threadId, 256) ||
        (snap.seq !== undefined && !positiveInt(snap.seq)) ||
        !oneOf(["approved", "declined", "expired", "cancelled", "revoked", "turn_ended"])(snap.reason) ||
        !platformInteger(snap.at)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/confirm/closed frame");
      }
      return snap as unknown as BotConfirmClosedFrame;
    }
    case "bot/turn/terminal": {
      if (
        !checkOptionalKeys(snap, [
          "t",
          "turnId",
          "requestId",
          "threadId",
          "seq",
          "status",
          "text",
          "assistantMessageId",
          "sources",
          "connectorHints",
          "memoryEvents",
          "dshDispatches",
          "threadSuggestion",
          "usage",
          "deliverables",
          "error",
          "finishedAt",
          "pushEventId",
        ]) ||
        typeof snap.turnId !== "string" ||
        !ID_TOKEN_RE.test(snap.turnId) ||
        typeof snap.requestId !== "string" ||
        !ID_TOKEN_RE.test(snap.requestId) ||
        !isNonEmptyString(snap.threadId, 256) ||
        !positiveInt(snap.seq) ||
        !oneOf(["completed", "cancelled", "failed", "incomplete", "unknown"])(snap.status) ||
        (snap.text !== undefined && typeof snap.text !== "string") ||
        (snap.assistantMessageId !== undefined &&
          (typeof snap.assistantMessageId !== "string" || !ID_TOKEN_RE.test(snap.assistantMessageId))) ||
        (snap.sources !== undefined && !isBotTurnSources(snap.sources)) ||
        (snap.connectorHints !== undefined && !isBotConnectorHints(snap.connectorHints)) ||
        (snap.memoryEvents !== undefined && !isBotMemoryChangeEvents(snap.memoryEvents)) ||
        (snap.dshDispatches !== undefined && !parseBotDshDispatches(snap.dshDispatches)) ||
        (snap.threadSuggestion !== undefined && !isBotThreadSuggestion(snap.threadSuggestion)) ||
        (snap.usage !== undefined && !checkBotTurnUsage(snap.usage)) ||
        (snap.deliverables !== undefined &&
          !checkArray<BotDeliverableSummary>(checkBotDeliverableSummary, d => d.deliverableId, 64)(
            snap.deliverables,
          )) ||
        (snap.error !== undefined && !checkBotWireError(snap.error)) ||
        (snap.pushEventId !== undefined && !isBotPushEventId(snap.pushEventId)) ||
        !platformInteger(snap.finishedAt)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/turn/terminal frame");
      }
      return snap as unknown as BotTurnTerminalFrame;
    }
    case "bot/access/revoked": {
      if (
        !checkOptionalKeys(snap, ["t", "nodeId", "botId", "accountId", "reason", "authEpoch", "at"]) ||
        !isBotNodeId(snap.nodeId) ||
        !isBotId(snap.botId) ||
        !isAccountId(snap.accountId) ||
        !oneOf([
          "grant_revoked",
          "grant_disabled",
          "account_disabled",
          "registration_revoked",
          "login_revoked",
          "node_revoked",
          "epoch_mismatch",
          "lease_expired",
          "policy_expired",
          "time_untrusted",
        ])(snap.reason) ||
        (snap.authEpoch !== undefined && !checkBotAuthEpoch(snap.authEpoch)) ||
        !platformInteger(snap.at)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/access/revoked frame");
      }
      return snap as unknown as BotAccessRevokedFrame;
    }
    case "bot/computer/state": {
      if (!checkBotComputerStateFrame(snap)) {
        throw new BotError("protocol/bad-frame", "invalid bot/computer/state frame");
      }
      return snap as unknown as BotComputerStateFrame;
    }
    default:
      if (checkBotGroupPushFrame(snap)) return snap;
      throw new BotError("protocol/bad-frame", `unsupported server frame type: ${snap.t}`);
  }
}
