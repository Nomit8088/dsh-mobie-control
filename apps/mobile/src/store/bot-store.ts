/**
 * Pure-TS state store for independent remote Bots (`/bot/v1`, M4).
 *
 * Zero React Native imports so `node --test` drives the complete lifecycle directly:
 *  - Bot directory refresh (`GET /api/v1/app/bots`) with old-Gateway `404` & `503 keyset` graceful degradation;
 *  - On-demand `/bot/v1` session connection, 4-step Ed25519 handshake, `bot/history` load, and heartbeat;
 *  - Reconnection with `bot/turn/subscribe({ afterSeq })` and gap/snapshot reconciliation;
 *  - Streaming delta + tool progress projection, explicit cancellation, and strict NO auto-replay on `unknown` turns;
 *  - Confirmation cards (6-tuple binding, single-submit guard, `bot/confirm/closed` synchronization);
 *  - Whitelist model switching (`bot/model/set`), personal schedules CRUD (`bot/schedule/*`);
 *  - Chunked attachment upload (`bot/attachment/*`) and verified chunked deliverable reads (`bot/deliverable/read`);
 *  - Offline read-only fallback via Keystore-encrypted `BotCache`;
 *  - Immediate disconnect + cache retirement on `bot/access/revoked`, logout, account switch, or registrationEpoch bump.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
  BOT_DEFAULT_LIMITS,
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_COMPUTER,
  BOT_CAP_CTEAM_CONNECTION,
  BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, type TaskRpcMethod,
  BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_MEMORY,
  BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_REASONING,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MANAGED_SKILLS_DISPATCH,
  type BotManagedSkillSummary,
  parseBotManagedSkillListResponse,
  parseBotManagedSkillSetResponse,
  BOT_CAP_THREADS,
  BOT_CAP_TURN_STATUS,
  BOT_REASONING_EFFORTS,
  BotError,
  parseBotCliConnectionResponse,
  parseBotCTeamConnectionRequest,
  parseBotCTeamConnectionResponse,
  parseBotDshConnectionRequest,
  parseBotDshConnectionView,
  parseBotDshDispatches,
  parseBotGitLabConnectionRequest,
  parseBotGitLabConnectionResponse,
  parseBotGoogleConnectionResponse,
  parseBotMailConnectionResponse,
  parseBotMcpConnectionResponse,
  parseBotMemoryClearResponse,
  parseBotMemoryDeleteResponse,
  parseBotMemoryListResponse,
  parseBotMemorySearchResponse,
  parseBotMemoryUpsertResponse,
  parseBotModelOptions,
  parseBotObsidianConnectionRequest,
  parseBotObsidianConnectionResponse,
  parseBotPersonalMutation,
  parseBotPersonalSettings,
  parseBotSkillDeleteResponse,
  parseBotSkillGetResponse,
  parseBotSkillListResponse,
  parseBotSkillUpsertResponse,
  parseBotThreadClearResponse,
  parseBotThreadCreateResponse,
  parseBotThreadDeleteResponse,
  parseBotThreadListResponse,
  parseBotThreadUpdateResponse,
  parseBotTurnStatusResponse,
  base64Decode,
  b64urlEncode,
  isBotChatImageMimeType,
  isBotMemoryChangeEvents,
  isBotThreadSuggestion,
  isBotTurnSources,
  isBotConnectorHints,
  type AppBotDirectoryItem,
  type BotAccessRevokedReason,
  type BotAttachmentRef,
  type BotChatAttachmentMimeType,
  type BotCliConnectionRequest,
  type BotCliConnectionResponse,
  type BotComputerContext,
  type BotComputerControlAction,
  type BotComputerControlResult,
  type BotComputerSettings,
  type BotComputerSettingsSetArgs,
  type BotComputerStateMode,
  type BotComputerStatusResult,
  type BotComputerStreamCloseResult,
  type BotComputerStreamOpenResult,
  type BotConfirmDecision,
  type BotConnectorHint,
  type BotCTeamConnectionRequest,
  type BotCTeamConnectionResponse,
  type BotGitLabConnectionRequest,
  type BotGitLabConnectionResponse,
  type BotObsidianConnectionRequest,
  type BotObsidianConnectionResponse,
  type BotReasoningEffort,
  type BotContextV1,
  type BotDeliverableChunk,
  type BotDeliverableSummary,
  type BotDshConnectionRequest,
  type BotDshConnectionView,
  type BotDshDispatchReceipt,
  type BotGoogleConnectionRequest,
  type BotGoogleConnectionResponse,
  type BotMailConnectionRequest,
  type BotMailConnectionResponse,
  type BotMcpConnectionRequest,
  type BotMcpConnectionResponse,
  type BotHistoryItem,
  type BotHistoryPage,
  type BotMemoryChangeEvent,
  type BotThreadSuggestion,
  type BotMemoryClearArgs,
  type BotMemoryClearResponse,
  type BotMemoryDeleteArgs,
  type BotMemoryDeleteResponse,
  type BotMemoryListArgs,
  type BotMemoryListResponse,
  type BotMemorySearchArgs,
  type BotMemorySearchResponse,
  type BotMemoryUpsertArgs,
  type BotMemoryUpsertResponse,
  type BotPendingConfirmation,
  type BotPersonalAppDirectory,
  type BotPersonalAvatar,
  type BotPersonalItem,
  type BotPersonalMutation,
  type BotPersonalSettingsSetArgs,
  type BotPushFrame,
  type BotRpcArgsMap,
  type BotSchedule,
  type BotScheduleCreateArgs,
  type BotScheduleUpdateArgs,
  type BotSha256Hex,
  type BotSkillDeleteResponse,
  type BotSkillDetail,
  type BotSkillListResponse,
  type BotSkillSource,
  type BotSkillUpsertArgs,
  type BotSkillUpsertResponse,
  type BotThreadClearResponse,
  type BotThreadDeleteResponse,
  type BotThreadSummary,
  type BotThreadUpdateArgs,
  type BotTurnStatusResponse,
  type BotTurnSource,
  type BotVerify,
  type MacHostProfile,
} from "@dsh-mobile/protocol";
import { isChromeTool } from "../computer/browser.ts";
import type {
  AppBotsDirectoryResult,
  PlatformAccountClient,
  PlatformAccountFailure,
  PlatformAccountResult,
} from "../agent/platform-account.ts";
import { encodeBase64 } from "../preview/model.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { PinnedTransport, PublicWssTransport } from "../contracts/transport.ts";
import { connectBotSession, supportsBotModelOptions, type BotConnectionHandle } from "../transport/bot-connection.ts";
import { isBotAvatarAccessory, type BotAvatarAccessory } from "../theme/bot-appearance.ts";
import {
  BotCache,
  extractBotPreviewText,
  type BotCacheRegistration,
  type BotCacheScopeTuple,
  type CachedBotSummary,
} from "./bot-cache.ts";
import { BotGroupStore } from "./bot-group-store.ts";
import { SkillResourcesStore } from "./skill-resources.ts";
import { botPrefKey, getBotHomePrefsStore } from "./bot-home-prefs.ts";
import { botDshApprovalTarget, isBotDshWriteTool } from "./bot-dsh-view.ts";

export type BotDirectoryStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unsupported"
  | "error";

export type BotConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline"
  | "revoked"
  | "error";

export interface BotToolActivity {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation";
  readonly summary?: string;
  readonly deliverableIds?: readonly string[];
  readonly at: number;
}

export interface BotChatMessage {
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: number;
  readonly truncated?: true;
  readonly deliverables?: readonly BotDeliverableSummary[];
  readonly dshDispatches?: readonly BotDshDispatchReceipt[];
  readonly sources?: readonly BotTurnSource[];
  readonly connectorHints?: readonly BotConnectorHint[];
  readonly memoryEvents?: readonly BotMemoryChangeEvent[];
  /** `bot/v1/thread-suggest`: the Bot suggests continuing the triggering request in a new thread. */
  readonly threadSuggestion?: BotThreadSuggestion;
}

export interface BotStreamingTurn {
  readonly turnId: string;
  readonly requestId: string;
  readonly threadId: string;
  readonly model: string;
  readonly startedAt: number;
  readonly lastSeq: number;
  readonly text: string;
  readonly reasoning: string;
  readonly tools: readonly BotToolActivity[];
}

export interface BotInFlightTurnRequest {
  readonly requestId: string;
  readonly createdAt: number;
  readonly text?: string;
  readonly attachments?: readonly BotAttachmentRef[];
  readonly outcome: "sending" | "dispatched" | "unknown";
  readonly turnId?: string;
}

export interface BotTurnRecovery {
  readonly request: BotInFlightTurnRequest;
  readonly status: BotTurnStatusResponse["status"] | "checking" | "legacy" | "unavailable";
}

export interface BotConfirmationEntry {
  readonly confirmation: BotPendingConfirmation;
  readonly submitting: boolean;
  readonly error?: string;
}

export interface BotLoadedDeliverable {
  readonly deliverableId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly sha256: string;
}

/**
 * Memory-only record attaching an inline 16:10 Mac screen preview card to a completed
 * turn's assistant message. NEVER persisted to `BotCache`.
 *  - `live === true` ONLY while this is the most recent turn and no subsequent user turn
 *    has been sent yet (clickable to enter fullscreen `BotComputerModal`).
 *  - Once the user sends the next turn (or disconnects), `live` flips to `false` so the
 *    scrolling card turns into a grayed-out locked non-clickable box.
 */
export interface BotComputerTurnRecord {
  readonly browser?: boolean;
  readonly messageId: string;
  readonly turnId: string;
  readonly live: boolean;
  readonly summary: string;
  readonly toolCount: number;
  readonly finishedAt: number;
}

export interface ActiveBotSessionSnapshot {
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly nodeDisplayName: string;
  readonly description: string;
  readonly connectionState: BotConnectionState;
  readonly offlineReadOnly: boolean;
  readonly offlineSavedAt: number | null;
  readonly context: BotContextV1 | null;
  readonly managedSkills?: {
    readonly items: readonly BotManagedSkillSummary[];
    readonly busy: boolean;
    readonly message?: string;
  };
  readonly activeThreadId: string | null;
  readonly threads: readonly BotThreadSummary[];
  readonly threadsLoading: boolean;
  readonly threadsError: string | null;
  readonly undoneMemoryEventIds: readonly string[];
  readonly messages: readonly BotChatMessage[];
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly loadingHistory: boolean;
  readonly historyLoaded: boolean;
  readonly streaming: BotStreamingTurn | null;
  /** Most recent successful live terminal observed in this active session. */
  readonly completedTurnId: string | null;
  readonly inFlightRequest: BotInFlightTurnRequest | null;
  readonly turnRecovery: BotTurnRecovery | null;
  readonly pendingConfirmations: readonly BotConfirmationEntry[];
  readonly selectedModel: string | null;
  readonly modelCatalog: readonly string[];
  /** Adjustable efforts per model id from the handshake or a model options refresh. */
  readonly modelEfforts: Readonly<Record<string, readonly BotReasoningEffort[]>>;
  /** Stored effort for {@link selectedModel}. `null` means the model default. */
  readonly selectedReasoningEffort: BotReasoningEffort | null;
  readonly imageModels: readonly string[];
  /** Undefined when a legacy runtime did not advertise attachment types. */
  readonly attachmentMimeTypes: readonly BotChatAttachmentMimeType[] | undefined;
  readonly loadingModelOptions: boolean;
  readonly modelOptionsError: string | null;
  readonly savingModel: boolean;
  readonly schedules: readonly BotSchedule[];
  readonly schedulesLoading: boolean;
  readonly schedulesError: string | null;
  readonly deliverables: readonly BotDeliverableSummary[];
  /** Admin Mac computer live state (memory-only; NEVER persisted to BotCache). */
  readonly computer: BotComputerContext | null;
  readonly computerStateMode: BotComputerStateMode | null;
  readonly computerStateReason: string | null;
  readonly computerProfile: MacHostProfile | null;
  readonly computerTurnRecords: readonly BotComputerTurnRecord[];
  readonly revokedReason: BotAccessRevokedReason | null;
  readonly lastError: string | null;
}

export type BotActiveState = ActiveBotSessionSnapshot;

function isBotReasoningEffort(value: unknown): value is BotReasoningEffort {
  return typeof value === "string" && (BOT_REASONING_EFFORTS as readonly string[]).includes(value);
}

/** An older runtime may echo the cap without the fields; then no effort UI is offered. */
function contextReasoning(ctx: BotContextV1): Pick<ActiveBotSessionSnapshot, "modelEfforts" | "selectedReasoningEffort"> {
  if (!ctx.negotiatedCaps.includes(BOT_CAP_REASONING) || ctx.modelEfforts === undefined) {
    return { modelEfforts: {}, selectedReasoningEffort: null };
  }
  return { modelEfforts: ctx.modelEfforts, selectedReasoningEffort: ctx.selectedReasoningEffort ?? null };
}

interface BotTurnReplay {
  readonly turnId: string;
  throughSeq: number | null;
  pendingCompletion: { seq: number; previousCompletedTurnId: string | null } | null;
}

type PersonalCreateIntent = Extract<BotPersonalMutation, { type: "create" }> & {
  readonly accessory?: BotAvatarAccessory;
};

function parsePersonalCreateIntent(saved: unknown): PersonalCreateIntent | null {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
  const { accessory, ...input } = saved as Record<string, unknown>;
  const mutation = parseBotPersonalMutation(input);
  if (mutation?.type !== "create") return null;
  return isBotAvatarAccessory(accessory) ? { ...mutation, accessory } : mutation;
}

interface PersonalBotsSnapshot {
  readonly scope: number | null;
  readonly status: "idle" | "ready" | "unsupported" | "error";
  readonly refreshing: boolean;
  readonly directory: BotPersonalAppDirectory | null;
  readonly error: PlatformAccountFailure | null;
  readonly createIntent: PersonalCreateIntent | null;
  readonly submitting: boolean;
  readonly journalError: boolean;
}

const emptyPersonalBots: PersonalBotsSnapshot = {
  scope: null, status: "idle", refreshing: false, directory: null, error: null,
  createIntent: null, submitting: false, journalError: false,
};

export function canCreatePersonalBot(personal: PersonalBotsSnapshot): boolean {
  return personal.scope !== null && personal.status === "ready" && personal.error === null && !personal.journalError
    && personal.directory?.creation?.available === true && !personal.createIntent && !personal.submitting;
}

function stalePersonalRequest() {
  return { ok: false, error: "stale-generation", recoverable: true } as const;
}

function unknownPersonalOutcome(failure: PlatformAccountFailure): boolean {
  return failure.recoverable === true && (failure.status === undefined || failure.status >= 500);
}

export interface BotMessagePreview {
  readonly text: string;
  readonly at: number;
}

export interface BotStoreSnapshot {
  readonly directoryStatus: BotDirectoryStatus;
  readonly bots: readonly AppBotDirectoryItem[];
  readonly cachedBots: readonly CachedBotSummary[];
  readonly recentPreviews?: Readonly<Record<string, BotMessagePreview>>;
  readonly directoryError: PlatformAccountFailure | null;
  readonly refreshingDirectory: boolean;
  readonly checkedAt: number | null;
  readonly personal: PersonalBotsSnapshot;
  readonly active: ActiveBotSessionSnapshot | null;
}

export interface BotStoreOptions {
  readonly account: Pick<
    PlatformAccountClient,
    | "getAuthorizedSession"
    | "listBots"
    | "connectBot"
    | "ensureBusinessTime"
    | "sampleTrustedTime"
    | "currentGeneration"
  > & Partial<Pick<PlatformAccountClient, "getAccountProfile" | "listPersonalBots" | "mutatePersonalBot" | "listSharedBotGroups" | "saveSharedBotGroup"
    | "retireSharedBotGroup" | "sharedBotGroupInvites" | "connectSharedBotGroup" | "skillResource">>;
  readonly personalStorage?: Pick<KeyValueStore, "get" | "set" | "delete">;
  readonly appearanceStorage?: KeyValueStore;
  readonly crypto: DeviceCrypto;
  readonly publicTransport: PublicWssTransport;
  readonly pinnedTransport?: Pick<PinnedTransport, "openSocket">;
  readonly cache: BotCache;
  readonly sha256Hex?: BotSha256Hex;
  readonly verify?: BotVerify;
  readonly now?: () => number;
  readonly heartbeatIntervalMs?: number;
  readonly onBotRevoked?: (event: { nodeId: string; botId: string; reason: BotAccessRevokedReason }) => void;
  readonly onConfirmClosed?: (event: { nodeId: string; botId: string; confirmId: string }) => void;
  /** Stops all native Mac computer stream loopback proxies on teardown, switch, logout, or revocation. */
  readonly stopComputerStreams?: () => void;
}

const APP_CONNECTION_CAPS = {
  gitlab: BOT_CAP_GITLAB_CONNECTION,
  cteam: BOT_CAP_CTEAM_CONNECTION,
  obsidian: BOT_CAP_OBSIDIAN_CONNECTION,
} as const;

export type BotAppConnector = keyof typeof APP_CONNECTION_CAPS;

function historyOrder(ctx: BotContextV1): { order: "recent" } | undefined {
  return ctx.recentHistory === true && ctx.negotiatedCaps.includes(BOT_CAP_RECENT_HISTORY) ? { order: "recent" } : undefined;
}

function hasTurnStatus(ctx: BotContextV1): boolean {
  return ctx.turnStatus === true && ctx.negotiatedCaps.includes(BOT_CAP_TURN_STATUS);
}

function unknownSendResult() {
  return { ok: false, code: "turn/result-unknown", message: "发送状态待确认，请检查原消息状态" } as const;
}

export function humanizeBotRpcError(code: string, fallback: string): string {
  switch (code) {
    case "turn/quota-exceeded":
      return "今日账号 Bot 交互额度已用完（UTC 00:00 重置），如需调整请联系管理员。";
    case "turn/model-not-allowed":
      return "当前模型未分配给此账号，请在底部切换已分配的模型。";
    case "search/quota-exceeded":
      return "今日账号联网搜索次数已达上限（UTC 00:00 重置）。";
    case "schedule/quota-exceeded":
      return "账号活跃定时任务数量已达上限。";
    case "schedule/interval-too-short":
      return "定时任务触发间隔短于管理员配置的最小间隔。";
    case "capability/unavailable":
      return "管理员未对当前账号开放该能力，或节点尚未启用此能力。";
    case "permission/denied":
      return "当前账号没有执行该操作的权限。";
    case "turn/busy":
      return "当前已有回合正在执行，请等待完成后重试。";
    case "computer/unavailable":
      return "Mac 宿主机守护进程未连接或未启用，请检查 Mac mini 运行状态。";
    case "computer/permission-missing":
      return "Mac 缺少「录屏与系统录音」或「辅助功能」权限，请在 Mac mini 系统设置中授权后重试。";
    case "computer/screen-locked":
      return "Mac 当前处于锁屏状态，桌面画面与 GUI 操作暂不可用（配置查询与审批命令仍可用）。";
    case "computer/host-busy":
      return "检测到你正在 Mac 本机操作键鼠，Bot 已自动暂停礼让。";
    case "computer/blocked-app":
      return "副屏前台命中受保护的敏感应用，Bot 已自动拦截，请改由手机人工接管处理。";
    case "computer/takeover-active":
      return "当前处于人工接管模式，已暂停 Bot 键鼠操作；点击「交还 Bot」后继续。";
    case "computer/model-no-vision":
      return "当前所选模型不支持图片输入，无法执行视觉桌面操作，请切换支持图片的模型。";
    case "computer/exec-denied":
      return "该本机命令触及宿主机安全护栏，已被硬性拒绝。";
    case "computer/exec-timeout":
      return "Mac 本机命令执行超时并已中止，请缩小范围或延长超时后重试。";
    case "computer/busy-by-other-bot":
      return "另一只 Bot 正在使用 Mac 副屏，请稍后再试。";
    case "memory/locked":
      return "该条记忆已锁定，无法自动改删，请先在记忆管理页解锁。";
    case "memory/secret-rejected":
      return "内容疑似包含密码、Token 或密钥，已自动拦截，不会写入长期记忆。";
    case "memory/limit-exceeded":
      return "当前作用域的记忆条目已达上限，请先清理部分旧记忆后再保存。";
    case "memory/not-found":
      return "未找到对应的记忆条目，可能已被删除。";
    case "thread/has-active-schedules":
      return "该话题下仍有活跃定时任务，请先暂停或删除相关定时任务后再删除话题。";
    case "thread/cannot-delete-main":
      return "默认主话题不支持删除，如需重置对话请使用「清空当前上下文」。";
    case "thread/limit-exceeded":
      return "该 Bot 的话题数量已达上限，请先归档或删除不再需要的话题。";
    case "thread/forbidden":
      return "无权访问或修改该话题。";
    case "thread/not-found":
      return "未找到对应的话题，可能已被删除。";
    case "skill/invalid":
      return "Skill 格式或内容不符合安全规范（仅支持声明式 Markdown，≤ 16 KiB，禁止脚本）。";
    case "skill/limit-exceeded":
      return "账号私有 Skill 数量已达上限，请先删除不需要的 Skill 后再添加。";
    case "skill/not-found":
      return "未找到对应的 Skill。";
    case "connector/target-blocked":
      return "节点的连接策略拦截了此目标，请检查地址或联系管理员。";
    case "connector/auth-failed":
      return "授权验证失败，请检查访问令牌和权限。";
    case "connector/connect-failed":
      return "节点暂时无法连接到此服务，请检查服务地址和状态。";
    case "connector/not-connected":
      return "连接已断开或需要重新授权，请刷新后查看。";
    case "connector/conflict":
      return "连接设置已变更，请刷新后重试。";
    case "connector/limit-exceeded":
      return "连接数量已达上限，请先断开不再使用的连接。";
    case "obsidian/unsafe-path":
      return "笔记或 Skills 目录不符合安全规则，请使用仓库内的相对路径。";
    case "obsidian/quota-exceeded":
      return "仓库超出同步容量上限，请缩小同步范围或清理仓库后重试。";
    case "obsidian/sync-failed":
      return "仓库同步失败，请检查分支、访问权限及远程仓库状态。";
    default:
      return fallback;
  }
}

function defaultSha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

function sameSession(a: PlatformSessionRecord | null, b: PlatformSessionRecord | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.loginSessionId === b.loginSessionId &&
      a.accountId === b.accountId &&
      a.deviceId === b.deviceId &&
      a.deviceKeyFingerprint === b.deviceKeyFingerprint &&
      a.platformOrigin === b.platformOrigin &&
      a.platformId === b.platformId)
  );
}

function mergeHistoryItems(
  existing: readonly BotChatMessage[],
  incoming: readonly BotHistoryItem[],
  mode: "replace" | "prepend" | "append",
): BotChatMessage[] {
  const mapped: BotChatMessage[] = [];
  for (const item of incoming) {
    if (item.role !== "user" && item.role !== "assistant") continue;
    const dshDispatches = parseBotDshDispatches(item.dshDispatches);
    mapped.push({
      messageId: item.messageId,
      role: item.role,
      text: item.text,
      createdAt: item.createdAt,
      ...(dshDispatches?.length ? { dshDispatches } : {}),
      ...(isBotTurnSources(item.sources) ? { sources: item.sources } : {}),
      ...(isBotConnectorHints(item.connectorHints) ? { connectorHints: item.connectorHints } : {}),
      ...(isBotMemoryChangeEvents(item.memoryEvents) ? { memoryEvents: item.memoryEvents } : {}),
      ...(item.role === "assistant" && isBotThreadSuggestion(item.threadSuggestion) ? { threadSuggestion: item.threadSuggestion } : {}),
    });
  }
  if (mode === "replace") {
    const previous = new Map(existing.map(message => [message.messageId, message] as const));
    return mapped.map(message => {
      const old = previous.get(message.messageId);
      if (!old) return message;
      const { truncated: _cachedPreview, dshDispatches: _previousDshDispatches, ...metadata } = old;
      return { ...metadata, ...message };
    });
  }
  const seen = new Set(existing.map(m => m.messageId));
  const additions = mapped.filter(m => !seen.has(m.messageId));
  if (mode === "prepend") return [...additions, ...existing];
  return [...existing, ...additions].sort((left, right) => left.createdAt - right.createdAt);
}

function applyLatestHistory(
  active: ActiveBotSessionSnapshot,
  page: BotHistoryPage,
  recent: boolean,
): Pick<ActiveBotSessionSnapshot, "messages" | "historyCursor" | "hasMoreHistory" | "historyLoaded"> {
  const messages = mergeHistoryItems(active.messages, page.items, "replace");
  if (recent && messages.length && active.historyLoaded) {
    const newIds = new Set(messages.map(message => message.messageId));
    const firstOverlap = active.messages.findIndex(message => newIds.has(message.messageId));
    if (firstOverlap > 0) {
      return {
        messages: [...active.messages.slice(0, firstOverlap), ...messages],
        historyCursor: active.historyCursor,
        hasMoreHistory: active.hasMoreHistory,
        historyLoaded: true,
      };
    }
  }
  return { messages, historyCursor: page.nextCursor, hasMoreHistory: page.hasMore, historyLoaded: true };
}

function toHistoryItemsForCache(messages: readonly BotChatMessage[]): BotHistoryItem[] {
  return messages.map(m => ({
    messageId: m.messageId,
    role: m.role,
    text: m.text,
    createdAt: m.createdAt,
  }));
}

export class BotStore {
  readonly groups: BotGroupStore;
  /** Gateway Skill resources of the current account, scoped to the same login and registration. */
  readonly skillResources: SkillResourcesStore;
  private groupDirectory: readonly AppBotDirectoryItem[] = [];
  private readonly options: BotStoreOptions;
  private readonly sha256Hex: BotSha256Hex;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();

  private owner: PlatformSessionRecord | null = null;
  private registration: BotCacheRegistration | null | undefined;
  private foreground = false;
  private sessionGeneration = 0;

  private directoryAbort: AbortController | null = null;
  private personalAbort: AbortController | null = null;
  private mutationAbort: AbortController | null = null;
  private personalPoll: ReturnType<typeof setTimeout> | null = null;
  private personalScope = 0;
  private personalStorageKey: string | null = null;
  private personalJournal: Promise<void> = Promise.resolve();
  private connectAbort: AbortController | null = null;
  private connection: BotConnectionHandle | null = null;
  private modelOptionsRequest = 0;
  private lastTrackedTurn: { turnId: string; lastSeq: number } | null = null;
  private computerActiveTurnId: string | null = null;
  private turnReplay: BotTurnReplay | null = null;
  private readonly seenTerminalTurnIds = new Set<string>();
  private readonly deliverableCache = new Map<string, BotLoadedDeliverable>();
  private readonly threadStates = new Map<
    string,
    {
      readonly messages: readonly BotChatMessage[];
      readonly historyCursor: string | null;
      readonly hasMoreHistory: boolean;
      readonly historyLoaded: boolean;
    }
  >();

  private snapshot: BotStoreSnapshot;

  constructor(options: BotStoreOptions) {
    this.options = options;
    this.groups = new BotGroupStore(options);
    this.skillResources = new SkillResourcesStore({ account: options.account, crypto: options.crypto, now: options.now });
    this.sha256Hex = options.sha256Hex ?? defaultSha256Hex;
    this.now = options.now ?? Date.now;
    this.snapshot = {
      directoryStatus: "idle",
      bots: [],
      cachedBots: options.cache.getSnapshot().bots,
      recentPreviews: {},
      directoryError: null,
      refreshingDirectory: false,
      checkedAt: null,
      personal: emptyPersonalBots,
      active: null,
    };
    options.cache.subscribe(() => {
      const cachedBots = options.cache.getSnapshot().bots;
      if (cachedBots !== this.snapshot.cachedBots) {
        this.publish({ ...this.snapshot, cachedBots });
      }
    });
  }

  readonly getSnapshot = (): BotStoreSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: BotStoreSnapshot): void {
    if (next.active?.managedSkills && (next.active.connectionState !== "connected" || next.active.context !== this.snapshot.active?.context)) {
      next = { ...next, active: { ...next.active, managedSkills: undefined } };
    }
    this.snapshot = next;
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  private updateActive(updater: (active: ActiveBotSessionSnapshot) => ActiveBotSessionSnapshot): void {
    const active = this.snapshot.active;
    if (!active) return;
    const next = updater(active);
    if (next !== active) {
      this.publish({ ...this.snapshot, active: next });
    }
  }

  /** Sync with the active platform login session (called on boot and login/logout/switch). */
  syncSession(): void {
    const session = this.options.account.getAuthorizedSession();
    if (sameSession(this.owner, session)) return;
    this.resetSession(session);
    if (this.foreground && session) {
      void this.refreshDirectory();
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (foreground) this.syncSession();
    this.groups.setForeground(foreground);
    if (foreground) {
      if (this.owner) {
        void this.refreshDirectory();
        const active = this.snapshot.active;
        if (active && (active.connectionState === "offline" || active.connectionState === "error") && this.registration) {
          void this.reconnectActive();
        }
      }
    } else {
      this.directoryAbort?.abort();
      this.directoryAbort = null;
      this.personalAbort?.abort();
      this.personalAbort = null;
      if (this.snapshot.personal.refreshing) this.setPersonal({ refreshing: false });
      this.schedulePersonalPoll();
    }
  }

  confirmRegistration(registration: BotCacheRegistration | null): void {
    const changed =
      this.registration === undefined ||
      this.registration?.registrationId !== registration?.registrationId ||
      this.registration?.epoch !== registration?.epoch;
    this.registration = registration;
    this.options.cache.confirmRegistration(registration);
    if (changed) {
      this.groupDirectory = [];
      this.groups.reset(registration);
      this.skillResources.reset(registration);
      this.resetPersonalAuthorization();
      if (registration && this.owner && this.options.account.listPersonalBots) {
        this.setPersonal({ scope: this.personalScope });
        this.restorePersonalCreateIntent(this.owner, registration);
        if (this.foreground) void this.refreshPersonalDirectory();
      }
      this.teardownConnection("registration-changed");
      this.lastTrackedTurn = null;
      this.seenTerminalTurnIds.clear();
      this.threadStates.clear();
      if (this.snapshot.recentPreviews && Object.keys(this.snapshot.recentPreviews).length > 0) {
        this.publish({ ...this.snapshot, recentPreviews: {} });
      }
      this.updateActive(a => {
        const cached = registration ? this.options.cache.getActiveHistory(a.nodeId, a.botId) : null;
        return {
          ...a,
          connectionState: registration ? "offline" : "revoked",
          offlineReadOnly: Boolean(cached?.messages.length),
          offlineSavedAt: cached?.savedAt ?? null,
          context: null,
          activeThreadId: null,
          threads: [],
          threadsLoading: false,
          threadsError: null,
          undoneMemoryEventIds: [],
          messages: cached?.messages ?? [],
          historyCursor: null,
          hasMoreHistory: cached?.partial ?? false,
          historyLoaded: false,
          loadingHistory: false,
          streaming: null,
          completedTurnId: null,
          inFlightRequest: null,
          turnRecovery: null,
          pendingConfirmations: [],
          deliverables: [],
          computer: null,
          computerStateMode: null,
          computerStateReason: null,
          computerProfile: null,
          computerTurnRecords: [],
          schedules: [],
          schedulesLoading: false,
          schedulesError: null,
          selectedModel: null,
          modelEfforts: {},
          selectedReasoningEffort: null,
          imageModels: [],
          attachmentMimeTypes: undefined,
          loadingModelOptions: false,
          modelOptionsError: null,
          savingModel: false,
          revokedReason: null,
          lastError: registration ? "手机登记已更新，请重新连接" : "手机登记已失效",
        };
      });
      if (registration && this.snapshot.bots.length > 0) {
        this.options.cache.reconcileDirectory(this.snapshot.bots);
      }
      if (registration && this.snapshot.active && this.foreground && this.snapshot.active.connectionState === "offline") {
        void this.reconnectActive();
      }
    }
  }

  /** Synchronous fence on logout, account switch, or session expiration. */
  invalidate(): void {
    this.resetSession(null);
  }

  private resetSession(session: PlatformSessionRecord | null): void {
    this.sessionGeneration++;
    this.owner = session;
    this.registration = undefined;
    this.directoryAbort?.abort();
    this.directoryAbort = null;
    this.resetPersonalAuthorization();
    this.teardownConnection("session-invalidated");
    this.seenTerminalTurnIds.clear();
    this.threadStates.clear();
    this.options.publicTransport.closeAll?.();
    // Bootstrap has already loaded the cache for this login. Set the target owner directly.
    this.options.cache.setSession(session);
    this.groupDirectory = [];
    this.groups.reset(null);
    this.skillResources.reset(null);
    this.publish({
      directoryStatus: "idle",
      bots: [],
      cachedBots: this.options.cache.getSnapshot().bots,
      recentPreviews: {},
      directoryError: null,
      refreshingDirectory: false,
      checkedAt: null,
      personal: emptyPersonalBots,
      active: null,
    });
  }

  async retireLogin(): Promise<void> {
    this.invalidate();
    await this.options.cache.retireLogin();
  }

  async refreshDirectory(): Promise<void> {
    this.syncSession();
    await Promise.all([this.refreshBotDirectory(), this.refreshPersonalDirectory()]);
  }

  private async refreshBotDirectory(): Promise<void> {
    const session = this.owner;
    if (!session) return;
    const gen = this.sessionGeneration;
    this.directoryAbort?.abort();
    const controller = new AbortController();
    this.directoryAbort = controller;
    this.publish({
      ...this.snapshot,
      refreshingDirectory: true,
      directoryStatus: this.snapshot.directoryStatus === "idle" ? "loading" : this.snapshot.directoryStatus,
      directoryError: null,
    });

    const result = await this.options.account
      .listBots({ signal: controller.signal })
      .catch(() => ({ ok: false, error: "network", recoverable: true } as const));

    if (controller.signal.aborted || gen !== this.sessionGeneration || !sameSession(this.owner, this.options.account.getAuthorizedSession())) {
      return;
    }
    if (this.directoryAbort === controller) this.directoryAbort = null;

    if (!result.ok) {
      this.publish({
        ...this.snapshot,
        directoryStatus: this.snapshot.bots.length > 0 ? "ready" : "error",
        directoryError: result,
        refreshingDirectory: false,
      });
      return;
    }

    const payload: AppBotsDirectoryResult = result.value;
    if (!payload.supported) {
      this.groupDirectory = [];
      this.options.cache.reconcileGroupGrants(this.groupDirectory);
      this.groups.syncDirectory(this.groupDirectory, this.snapshot.personal.directory?.bots ?? []);
      this.publish({
        ...this.snapshot,
        directoryStatus: "unsupported",
        bots: [],
        directoryError: null,
        refreshingDirectory: false,
        checkedAt: this.now(),
      });
      return;
    }

    const bots = payload.bots.flatMap(item => {
      const personal = this.findPersonalBot(item.nodeId, item.bot.botId);
      if (!personal) return [item];
      if (personal.state !== "ready") return [];
      return [{ ...item, bot: { ...item.bot, displayName: personal.displayName, avatar: personal.avatar } }];
    });
    const previousCache = this.snapshot.cachedBots;
    if (this.registration) {
      this.options.cache.reconcileDirectory(bots);
      this.groupDirectory = bots;
      this.groups.syncDirectory(bots, this.snapshot.personal.directory?.bots ?? []);
    }

    // Fence open history even if the socket has not yet authenticated for this launch.
    const active = this.snapshot.active;
    let nextActive = active;
    if (active) {
      const match = bots.find(b => b.nodeId === active.nodeId && b.bot.botId === active.botId);
      const cachedGrantEpoch = active.offlineSavedAt !== null
        ? previousCache.find(bot => bot.nodeId === active.nodeId && bot.botId === active.botId)?.grantEpoch
        : undefined;
      const currentGrantEpoch = active.context?.authEpoch.botGrant ?? cachedGrantEpoch;
      const personal = this.findPersonalBot(active.nodeId, active.botId);
      const awaitingFirstGrant = personal?.state === "ready" && currentGrantEpoch === undefined;
      if ((!match && !awaitingFirstGrant) || (match && currentGrantEpoch !== undefined && match.grantEpoch !== currentGrantEpoch)) {
        this.teardownConnection("grant-changed");
        this.options.cache.retireBot(active.nodeId, active.botId);
        this.threadStates.clear();
        nextActive = {
          ...active,
          connectionState: "revoked",
          offlineReadOnly: false,
          activeThreadId: null,
          threads: [],
          threadsLoading: false,
          threadsError: null,
          undoneMemoryEventIds: [],
          messages: [],
          streaming: null,
          inFlightRequest: null,
          turnRecovery: null,
          pendingConfirmations: [],
          computer: null,
          computerStateMode: null,
          computerStateReason: null,
          computerProfile: null,
          computerTurnRecords: [],
          revokedReason: "grant_revoked",
          lastError: "该 Bot 的授权已撤销或变更，本地缓存已清理",
        };
      } else if (match) {
        nextActive = {
          ...active,
          displayName: match.bot.displayName,
          nodeDisplayName: match.nodeDisplayName,
          description: match.bot.description,
        };
      }
    }

    this.publish({
      ...this.snapshot,
      directoryStatus: "ready",
      bots,
      cachedBots: this.options.cache.getSnapshot().bots,
      directoryError: null,
      refreshingDirectory: false,
      checkedAt: this.now(),
      active: nextActive,
    });
  }

  private setPersonal(update: Partial<PersonalBotsSnapshot>): void {
    this.publish({ ...this.snapshot, personal: { ...this.snapshot.personal, ...update } });
    if (update.directory !== undefined) this.groups.syncDirectory(this.groupDirectory, update.directory?.bots ?? []);
    this.schedulePersonalPoll();
  }

  private schedulePersonalPoll(): void {
    if (this.personalPoll) clearTimeout(this.personalPoll);
    this.personalPoll = null;
    const personal = this.snapshot.personal;
    if (!this.foreground || personal.refreshing || !personal.directory?.bots.some(item => item.state === "preparing" || item.state === "deleting")) return;
    this.personalPoll = setTimeout(() => {
      this.personalPoll = null;
      void this.refreshPersonalDirectory();
    }, personal.error ? 10_000 : 3_000);
  }

  private resetPersonalAuthorization(): void {
    this.personalScope++;
    this.personalAbort?.abort();
    this.personalAbort = null;
    this.mutationAbort?.abort();
    this.mutationAbort = null;
    this.clearPersonalCreateJournal();
    this.personalStorageKey = null;
    this.setPersonal(emptyPersonalBots);
  }

  private restorePersonalCreateIntent(session: PlatformSessionRecord, registration: BotCacheRegistration): void {
    const storage = this.options.personalStorage;
    if (!storage) return;
    const scope = this.personalScope;
    const tuple = [session.platformOrigin, session.platformId, session.accountId, session.loginSessionId,
      session.deviceId, session.deviceKeyFingerprint, registration.registrationId, registration.epoch];
    const key = `cetus.bot.personal.create.v1.${this.sha256Hex(new TextEncoder().encode(JSON.stringify(tuple)))}`;
    this.personalStorageKey = key;
    this.personalJournal = this.personalJournal.then(async () => {
      if (this.personalScope !== scope) return;
      try {
        const saved = await storage.get(key);
        if (this.personalScope !== scope) return;
        const intent = saved === null ? null : parsePersonalCreateIntent(JSON.parse(saved));
        this.setPersonal({ createIntent: intent });
      } catch {
        if (this.personalScope === scope) this.setPersonal({ journalError: true });
      }
    });
  }

  private clearPersonalCreateJournal(): void {
    const key = this.personalStorageKey;
    if (key) this.personalJournal = this.personalJournal.then(() => this.options.personalStorage?.delete(key)).catch(() => {});
  }

  private async savePersonalAccessory(item: BotPersonalItem, accessory: BotAvatarAccessory | null): Promise<void> {
    const storage = this.options.appearanceStorage;
    const owner = this.owner;
    if (!storage || !owner) throw new Error("Bot appearance storage unavailable");
    await getBotHomePrefsStore(storage, owner).setAppearance(botPrefKey(item.nodeId, item.botId), { avatar: null, accessory });
  }

  async refreshPersonalDirectory(): Promise<void> {
    const registration = this.registration;
    const account = this.options.account;
    const scope = this.snapshot.personal.scope;
    if (!registration || scope === null || !account.listPersonalBots || this.personalAbort) return;
    const generation = account.currentGeneration();
    const controller = new AbortController();
    this.personalAbort = controller;
    const current = () => !controller.signal.aborted && this.personalScope === scope
      && platformGenerationMatches(generation, account.currentGeneration())
      && sameSession(this.owner, account.getAuthorizedSession());
    this.setPersonal({ refreshing: true });
    try {
      await this.personalJournal;
      if (!current()) return;
      const result = await account.listPersonalBots(registration.registrationId, controller.signal);
      if (!current()) return;
      if (!result.ok) {
        this.setPersonal({ status: "error", error: result });
        return;
      }
      const directory = result.value;
      const becameReady = directory?.bots.some(item => item.state === "ready"
        && this.findPersonalBot(item.nodeId, item.botId)?.state === "preparing");
      const intent = this.snapshot.personal.createIntent;
      const match = !this.snapshot.personal.submitting && intent
        ? directory?.bots.find(item => item.operationId === intent.operationId)
        : undefined;
      let reconciled = match !== undefined;
      if (match && intent?.accessory) {
        try { await this.savePersonalAccessory(match, intent.accessory); }
        catch { reconciled = false; }
        if (!current() || this.personalAbort !== controller) return;
      }
      if (reconciled) this.clearPersonalCreateJournal();
      this.setPersonal({ status: directory ? "ready" : "unsupported", error: null, directory,
        ...(reconciled ? { createIntent: null } : {}) });
      this.enforcePersonalAvailability();
      if (becameReady) void this.refreshBotDirectory();
    } catch {
      if (current()) this.setPersonal({ status: "error", error: { ok: false, error: "network", recoverable: true } });
    } finally {
      if (this.personalAbort === controller) {
        this.personalAbort = null;
        this.setPersonal({ refreshing: false });
      }
    }
  }

  findPersonalBot(nodeId: string, botId: string): BotPersonalItem | undefined {
    return this.snapshot.personal.directory?.bots.find(item => item.nodeId === nodeId && item.botId === botId);
  }

  async newPersonalOperationId(): Promise<string> {
    return `op_${b64urlEncode(await this.options.crypto.randomBytes(16))}`;
  }

  async createPersonalBot(
    scope: number, displayName: string, avatar: BotPersonalAvatar, accessory: BotAvatarAccessory | null = null,
  ): Promise<PlatformAccountResult<BotPersonalItem>> {
    const personal = this.snapshot.personal;
    if (personal.scope !== scope) return stalePersonalRequest();
    let intent = personal.createIntent;
    if (!intent) {
      if (!canCreatePersonalBot(personal)) return { ok: false, error: "conflict", recoverable: true };
      let operationId: string;
      try { operationId = await this.newPersonalOperationId(); }
      catch { return { ok: false, error: "storage", recoverable: true }; }
      intent = this.snapshot.personal.createIntent ?? {
        type: "create", operationId, displayName: displayName.trim(), avatar, ...(accessory ? { accessory } : {}),
      };
    }
    const { accessory: chosenAccessory, ...mutation } = intent;
    return this.mutatePersonalBot(scope, mutation, chosenAccessory);
  }

  async mutatePersonalBot(
    scope: number, input: BotPersonalMutation, accessory?: BotAvatarAccessory | null,
  ): Promise<PlatformAccountResult<BotPersonalItem>> {
    const registration = this.registration;
    const account = this.options.account;
    if (!registration || this.snapshot.personal.scope !== scope || !account.mutatePersonalBot) return stalePersonalRequest();
    if (this.mutationAbort) return { ok: false, error: "conflict", recoverable: true };
    const mutation = parseBotPersonalMutation(input);
    if (!mutation || (accessory != null && !isBotAvatarAccessory(accessory))) {
      return { ok: false, error: "invalid-input", recoverable: false };
    }
    if (mutation.type !== "create" && !this.findPersonalBot(mutation.nodeId, mutation.botId)) return stalePersonalRequest();
    if (mutation.type !== "delete" && accessory !== undefined && !this.options.appearanceStorage) {
      return { ok: false, error: "storage", recoverable: true };
    }
    const generation = account.currentGeneration();
    const controller = new AbortController();
    this.mutationAbort = controller;
    const current = () => !controller.signal.aborted && this.personalScope === scope
      && platformGenerationMatches(generation, account.currentGeneration())
      && sameSession(this.owner, account.getAuthorizedSession());
    this.setPersonal({ submitting: true });
    try {
      if (mutation.type === "create") {
        const key = this.personalStorageKey;
        const intent: PersonalCreateIntent = accessory ? { ...mutation, accessory } : mutation;
        if (key && this.snapshot.personal.createIntent?.operationId !== mutation.operationId) {
          const write = this.personalJournal.then(async () => {
            if (current()) await this.options.personalStorage?.set(key, JSON.stringify(intent));
          });
          this.personalJournal = write.catch(() => {});
          try { await write; }
          catch { return { ok: false, error: "storage", recoverable: true }; }
        }
        if (this.personalScope === scope) this.setPersonal({ createIntent: intent });
      }
      if (!current()) return stalePersonalRequest();
      let result: PlatformAccountResult<BotPersonalItem>;
      try { result = await account.mutatePersonalBot(registration.registrationId, mutation, controller.signal); }
      catch { result = { ok: false, error: "network", recoverable: true }; }
      if (!current()) return stalePersonalRequest();
      if (result.ok && mutation.type !== "create" && (result.value.botId !== mutation.botId || result.value.nodeId !== mutation.nodeId)) {
        result = { ok: false, error: "invalid-response", recoverable: true };
      }
      if (result.ok && mutation.type !== "delete" && accessory !== undefined) {
        try { await this.savePersonalAccessory(result.value, accessory); }
        catch { return { ok: false, error: "storage", recoverable: true }; }
        if (!current()) return stalePersonalRequest();
      }
      if (mutation.type === "create" && (result.ok || !unknownPersonalOutcome(result))) {
        this.clearPersonalCreateJournal();
        this.setPersonal({ createIntent: null });
      }
      if (result.ok) {
        const existing = this.snapshot.personal.directory;
        const item = result.value;
        const bots = existing?.bots ?? [];
        const otherBots = bots.filter(bot => bot.nodeId !== item.nodeId || bot.botId !== item.botId);
        const previous = this.findPersonalBot(item.nodeId, item.botId);
        this.personalAbort?.abort();
        this.personalAbort = null;
        this.setPersonal({ directory: {
          schemaVersion: 1, creation: mutation.type === "update" ? existing?.creation ?? null : null,
          bots: [...otherBots, previous && previous.revision > item.revision ? previous : item],
        }, refreshing: false });
        this.enforcePersonalAvailability();
        if (item.state === "ready" || item.state === "deleted" || item.state === "deleting") void this.refreshBotDirectory();
        void this.refreshPersonalDirectory();
      } else if (result.status !== undefined) {
        void this.refreshPersonalDirectory();
      }
      return result;
    } finally {
      if (this.mutationAbort === controller) {
        this.mutationAbort = null;
        this.setPersonal({ submitting: false });
      }
    }
  }

  private enforcePersonalAvailability(): void {
    const active = this.snapshot.active;
    for (const item of this.snapshot.personal.directory?.bots ?? []) {
      if (item.state === "ready") continue;
      if (active?.nodeId === item.nodeId && active.botId === item.botId) this.closeBot();
      if (item.state !== "preparing") this.options.cache.retireBot(item.nodeId, item.botId);
    }
  }

  /** Open a Bot session: hydrates encrypted offline cache immediately, then connects `/bot/v1`. */
  async openBot(nodeId: string, botId: string): Promise<void> {
    this.syncSession();
    const session = this.owner;
    if (!session) return;

    const personal = this.findPersonalBot(nodeId, botId);
    if (personal && personal.state !== "ready") return;

    // Tear down any previous bot connection
    if (this.snapshot.active && (this.snapshot.active.nodeId !== nodeId || this.snapshot.active.botId !== botId)) {
      this.teardownConnection("switch-bot");
    } else if (this.connection?.isOpen() && this.snapshot.active?.nodeId === nodeId && this.snapshot.active?.botId === botId) {
      return;
    }

    const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);
    const cachedEntry = this.snapshot.cachedBots.find(b => b.nodeId === nodeId && b.botId === botId);
    const cachedHistory = this.options.cache.getActiveHistory(nodeId, botId, dirEntry?.grantEpoch);

    const initialMessages: BotChatMessage[] = cachedHistory
      ? cachedHistory.messages.map(m => ({
          messageId: m.messageId,
          role: m.role,
          text: m.text,
          createdAt: m.createdAt,
          ...(m.truncated ? { truncated: true } : {}),
        }))
      : [];

    this.lastTrackedTurn = null;
    this.seenTerminalTurnIds.clear();
    this.deliverableCache.clear();
    this.threadStates.clear();

    const cachedThreads = this.options.cache.getActiveThreads(nodeId, botId);
    const initialThreads: BotThreadSummary[] = cachedThreads
      ? cachedThreads.threads.map(t => ({
          threadId: t.threadId,
          title: t.title,
          isMain: t.isMain,
          pinned: t.pinned,
          archived: t.archived,
          messageCount: t.messageCount,
          lastMessageAt: t.lastMessageAt,
          createdAt: cachedThreads.savedAt,
          updatedAt: cachedThreads.savedAt,
        }))
      : [];

    const activeSnapshot: ActiveBotSessionSnapshot = {
      nodeId,
      botId,
      displayName: personal?.displayName ?? dirEntry?.bot.displayName ?? cachedEntry?.displayName ?? botId,
      nodeDisplayName: dirEntry?.nodeDisplayName ?? cachedEntry?.nodeDisplayName ?? nodeId,
      description: dirEntry?.bot.description ?? cachedEntry?.description ?? "",
      connectionState: "connecting",
      offlineReadOnly: initialMessages.length > 0,
      offlineSavedAt: cachedHistory?.savedAt ?? null,
      context: null,
      activeThreadId: null,
      threads: initialThreads,
      threadsLoading: false,
      threadsError: null,
      undoneMemoryEventIds: [],
      messages: initialMessages,
      historyCursor: null,
      hasMoreHistory: cachedHistory?.partial ?? false,
      loadingHistory: false,
      historyLoaded: false,
      streaming: null,
      completedTurnId: null,
      inFlightRequest: null,
      turnRecovery: null,
      pendingConfirmations: [],
      selectedModel: null,
      modelEfforts: {},
      selectedReasoningEffort: null,
      modelCatalog: dirEntry?.bot.allowedModels ? [...dirEntry.bot.allowedModels] : cachedEntry?.allowedModels ? [...cachedEntry.allowedModels] : [],
      imageModels: [],
      attachmentMimeTypes: undefined,
      loadingModelOptions: false,
      modelOptionsError: null,
      savingModel: false,
      schedules: [],
      schedulesLoading: false,
      schedulesError: null,
      deliverables: [],
      computer: null,
      computerStateMode: null,
      computerStateReason: null,
      computerProfile: null,
      computerTurnRecords: [],
      revokedReason: null,
      lastError: null,
    };
    this.publish({ ...this.snapshot, active: activeSnapshot });

    await this.dialActiveBot(false);
  }

  async reconnectActive(): Promise<void> {
    if (!this.snapshot.active) return;
    await this.dialActiveBot(true);
  }

  closeBot(): void {
    this.teardownConnection("user-closed");
    this.lastTrackedTurn = null;
    this.computerActiveTurnId = null;
    this.seenTerminalTurnIds.clear();
    this.threadStates.clear();
    if (this.snapshot.active !== null) {
      this.publish({ ...this.snapshot, active: null });
    }
  }

  private async dialActiveBot(isReconnect: boolean): Promise<void> {
    const active = this.snapshot.active;
    const session = this.owner;
    if (!active || !session) return;

    const registration = this.registration;
    if (!registration) {
      this.updateActive(a => ({
        ...a,
        connectionState: "offline",
        offlineReadOnly: true,
        lastError: "手机登记尚未确认，当前为离线只读视图",
      }));
      return;
    }

    const gen = this.sessionGeneration;
    this.teardownConnection("redial");
    const controller = new AbortController();
    this.connectAbort = controller;
    const { nodeId, botId } = active;

    this.updateActive(a => ({
      ...a,
      connectionState: isReconnect ? "reconnecting" : "connecting",
      loadingModelOptions: false,
      modelOptionsError: null,
      savingModel: false,
      inFlightRequest: a.inFlightRequest ? { ...a.inFlightRequest, outcome: "unknown" } : null,
      turnRecovery: a.turnRecovery?.status === "checking" ? null : a.turnRecovery,
      loadingHistory: false,
      lastError: null,
      revokedReason: null,
    }));

    const isStillTarget = () =>
      !controller.signal.aborted &&
      gen === this.sessionGeneration &&
      sameSession(this.owner, this.options.account.getAuthorizedSession()) &&
      this.snapshot.active?.nodeId === nodeId &&
      this.snapshot.active?.botId === botId;

    // 1. Ensure trusted time anchor so `verifyBotNodeProof` verifies against verified authority time.
    const timeRes = await this.options.account.ensureBusinessTime({ signal: controller.signal });
    if (!isStillTarget()) return;
    if (!timeRes.ok) {
      this.fallbackToOffline(timeRes.code ?? timeRes.error, false);
      return;
    }

    // 2. Request `BotBinding + BotLease` via POST /api/v1/bot-connect.
    const connectRes = await this.options.account.connectBot({
      nodeId,
      botId,
      registrationId: registration.registrationId,
      signal: controller.signal,
    });
    if (!isStillTarget()) return;
    if (!connectRes.ok) {
      const revoked =
        connectRes.status === 403 ||
        connectRes.code === "permission/denied" ||
        connectRes.code === "device/not-approved";
      if (revoked) {
        this.groups.retireAnchor(nodeId, botId);
        this.threadStates.clear();
        this.updateActive(a => ({
          ...a,
          connectionState: "revoked",
          offlineReadOnly: false,
          activeThreadId: null,
          threads: [],
          threadsLoading: false,
          threadsError: null,
          undoneMemoryEventIds: [],
          messages: [],
          streaming: null,
          inFlightRequest: null,
          turnRecovery: null,
          pendingConfirmations: [],
          computer: null,
          computerStateMode: null,
          computerStateReason: null,
          computerProfile: null,
          computerTurnRecords: [],
          revokedReason: "grant_revoked",
          lastError: connectRes.code === "device/not-approved" ? "手机登记已失效" : "该 Bot 授权已被撤销",
        }));
      } else {
        this.fallbackToOffline(connectRes.code ?? connectRes.error, false);
      }
      return;
    }

    const { binding, lease } = connectRes.value;
    const platformGeneration = this.options.account.currentGeneration();

    // 3. Establish `/bot/v1` connection with full 4-step mutual Ed25519 handshake.
    try {
      const conn = await connectBotSession({
        binding,
        lease,
        publicTransport: this.options.publicTransport,
        pinnedTransport: this.options.pinnedTransport,
        crypto: this.options.crypto,
        generation: platformGeneration,
        isCurrent: isStillTarget,
        time: () => this.options.account.sampleTrustedTime(),
        sha256Hex: this.sha256Hex,
        verify: this.options.verify,
        signal: controller.signal,
        heartbeatIntervalMs: this.options.heartbeatIntervalMs,
        onPush: frame => this.handlePushFrame(nodeId, botId, gen, frame),
        onRevoked: frame => this.handleRevoked(nodeId, botId, gen, frame.reason),
        onClosed: info => this.handleSocketClosed(nodeId, botId, gen, conn, info),
      });

      if (!isStillTarget()) {
        conn.close(1000, "superseded");
        return;
      }

      this.connection = conn;
      this.connectAbort = null;
      const ctx = conn.context;
      const chatFeatures = ctx.negotiatedCaps.includes(BOT_CAP_CHAT_FEATURES) ? ctx.chatFeatures : undefined;
      const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);

      this.updateActive(a => {
        const dropPreview = a.offlineSavedAt !== null
          && !this.options.cache.getActiveHistory(nodeId, botId, ctx.authEpoch.botGrant);
        const computerCtx =
          ctx.negotiatedCaps.includes(BOT_CAP_COMPUTER) && ctx.computer?.enabled === true
            ? ctx.computer
            : null;
        const supportsThreads = ctx.negotiatedCaps.includes(BOT_CAP_THREADS);
        const resolvedThreadId =
          supportsThreads && a.activeThreadId
            ? a.activeThreadId
            : (ctx.threadsSummary?.activeThreadId ?? ctx.threadId);
        return {
          ...a,
          connectionState: "connected",
          offlineReadOnly: false,
          offlineSavedAt: null,
          context: ctx,
          activeThreadId: resolvedThreadId,
          ...(supportsThreads ? {} : { threads: [], threadsLoading: false, threadsError: null }),
          ...(dropPreview && { messages: [], hasMoreHistory: false }),
          selectedModel: ctx.selectedModel,
          modelCatalog: [...ctx.modelCatalog],
          ...contextReasoning(ctx),
          imageModels: chatFeatures?.imageModels ?? [],
          attachmentMimeTypes: chatFeatures?.attachmentMimeTypes,
          pendingConfirmations: ctx.pendingConfirmations.map(c => ({ confirmation: c, submitting: false })),
          computer: computerCtx,
          computerStateMode: computerCtx?.controlMode ?? null,
          computerStateReason: null,
          computerProfile: null,
          lastError: null,
          revokedReason: null,
        };
      });

      const scope = this.activeCacheScope();
      const pending = scope ? this.options.cache.getPendingTurn(scope) : null;
      if (pending) {
        this.updateActive(a => a.inFlightRequest ? a : {
          ...a,
          inFlightRequest: { ...pending, outcome: "unknown" },
        });
      }

      // 4. Hydrate history & subscribe to active turn (with `afterSeq` on reconnect!).
      await this.hydrateAfterConnect(conn, dirEntry, isStillTarget);
    } catch (error) {
      if (!isStillTarget()) return;
      const code = error instanceof BotError ? error.code : "transport/internal";
      if (code === "permission/denied") {
        this.groups.retireAnchor(nodeId, botId);
        this.threadStates.clear();
        this.updateActive(a => ({
          ...a,
          connectionState: "revoked",
          offlineReadOnly: false,
          activeThreadId: null,
          threads: [],
          threadsLoading: false,
          threadsError: null,
          undoneMemoryEventIds: [],
          messages: [],
          streaming: null,
          inFlightRequest: null,
          turnRecovery: null,
          pendingConfirmations: [],
          computer: null,
          computerStateMode: null,
          computerStateReason: null,
          computerProfile: null,
          computerTurnRecords: [],
          revokedReason: "grant_revoked",
          lastError: "该 Bot 授权已被撤销",
        }));
      } else {
        const message =
          code === "auth/node-key-mismatch"
            ? "节点身份公钥校验失败，已拒绝连接"
            : error instanceof Error
              ? error.message
              : "连接 Bot 失败";
        this.fallbackToOffline(message, code === "auth/node-key-mismatch");
      }
    }
  }

  private currentThreadId(conn: BotConnectionHandle): string {
    const active = this.snapshot.active;
    if (conn.context.negotiatedCaps.includes(BOT_CAP_THREADS) && active?.activeThreadId) {
      return active.activeThreadId;
    }
    return conn.context.threadId;
  }

  private async hydrateAfterConnect(
    conn: BotConnectionHandle,
    dirEntry: AppBotDirectoryItem | undefined,
    isStillTarget: () => boolean,
  ): Promise<void> {
    const ctx = conn.context;
    const prevTracked = this.lastTrackedTurn;
    const targetThreadId = this.currentThreadId(conn);

    // Fetch latest persisted history for the active thread
    try {
      const historyRaw = (await conn.rpc("bot/history", { threadId: targetThreadId, limit: 40, ...historyOrder(ctx) })) as BotHistoryPage;
      if (!isStillTarget() || this.connection !== conn) return;
      this.updateActive(a => {
        if ((a.activeThreadId ?? ctx.threadId) !== targetThreadId) return a;
        return { ...a, ...applyLatestHistory(a, historyRaw, Boolean(historyOrder(ctx))) };
      });
      const active = this.snapshot.active;
      if (active && (active.activeThreadId ?? ctx.threadId) === targetThreadId) {
        this.persistActiveHistory(active.messages, active.hasMoreHistory, dirEntry);
      }
    } catch {
      /* History failure will still allow subscribe/retry. */
    }

    if (!isStillTarget() || this.connection !== conn) return;

    // Resume in-progress turn or catch up missed events after reconnect (`afterSeq`).
    const turnIdToSub = ctx.activeTurn?.turnId ?? prevTracked?.turnId ?? this.snapshot.active?.inFlightRequest?.turnId;
    if (turnIdToSub) await this.resumeTurn(conn, turnIdToSub, dirEntry, isStillTarget);
    if (!isStillTarget() || this.connection !== conn) return;
    const pending = this.snapshot.active?.inFlightRequest;
    if (pending?.outcome === "unknown" && hasTurnStatus(conn.context)) {
      void this.checkTurnStatus(conn, pending);
    }
    // Load threads & schedules best-effort
    if (ctx.negotiatedCaps.includes(BOT_CAP_THREADS)) {
      void this.refreshThreads();
    }
    void this.refreshSchedules();
  }

  private async resumeTurn(
    conn: BotConnectionHandle,
    turnIdToSub: string,
    dirEntry: AppBotDirectoryItem | undefined,
    isStillTarget: () => boolean,
  ): Promise<void> {
    const ctx = conn.context;
    const targetThreadId = this.snapshot.active?.streaming?.threadId ?? this.currentThreadId(conn);
    const prevTracked = this.lastTrackedTurn;
    const afterSeq = prevTracked && prevTracked.turnId === turnIdToSub ? prevTracked.lastSeq : 0;
    const replay: BotTurnReplay = { turnId: turnIdToSub, throughSeq: null, pendingCompletion: null };
    this.turnReplay = replay;
    try {
      const sub = (await conn.rpc("bot/turn/subscribe", {
        threadId: targetThreadId,
        turnId: turnIdToSub,
        afterSeq,
      })) as {
        active?: boolean;
        gap?: boolean;
        lastSeq?: number;
        activeTurn?: BotContextV1["activeTurn"];
        pendingConfirmations?: readonly BotPendingConfirmation[];
      };
      if (!isStillTarget() || this.turnReplay !== replay) return;
      // The response's lastSeq covers the buffered frames sent through the push channel.
      replay.throughSeq = sub.lastSeq ?? Number.POSITIVE_INFINITY;
      const pending = replay.pendingCompletion;
      replay.pendingCompletion = null;
      if (pending && pending.seq > replay.throughSeq) {
        this.updateActive(a => a.completedTurnId === pending.previousCompletedTurnId
          ? { ...a, completedTurnId: replay.turnId }
          : a);
      }
      if (!isStillTarget() || this.connection !== conn) return;
      if (sub.pendingConfirmations) {
        this.updateActive(a => ({
          ...a,
          pendingConfirmations: sub.pendingConfirmations!.map(c => ({ confirmation: c, submitting: false })),
        }));
      }
      if (sub.gap || !sub.active) {
        // Reload history snapshot to ensure zero missing turns if buffer wrapped or turn completed while offline.
        const refreshed = (await conn.rpc("bot/history", { threadId: targetThreadId, limit: 40, ...historyOrder(ctx) })) as BotHistoryPage;
        if (!isStillTarget() || this.connection !== conn) return;
        this.updateActive(a => {
          if ((a.activeThreadId ?? ctx.threadId) !== targetThreadId) {
            return sub.active ? a : { ...a, streaming: null };
          }
          return {
            ...a,
            ...applyLatestHistory(a, refreshed, Boolean(historyOrder(ctx))),
            ...(sub.active ? {} : { streaming: null }),
          };
        });
        const active = this.snapshot.active;
        if (active && (active.activeThreadId ?? ctx.threadId) === targetThreadId) {
          this.persistActiveHistory(active.messages, active.hasMoreHistory, dirEntry);
        }
      }
    } catch {
      /* Subscribe failure is non-fatal; history is already synced. */
    }
  }

  private fallbackToOffline(message: string, securityReject: boolean): void {
    this.updateActive(a => {
      const hasCached = a.messages.length > 0 && !securityReject;
      return {
        ...a,
        connectionState: securityReject ? "error" : hasCached ? "offline" : "error",
        offlineReadOnly: hasCached,
        lastError: message,
      };
    });
  }

  private handleSocketClosed(
    nodeId: string,
    botId: string,
    gen: number,
    conn: BotConnectionHandle,
    info: { code: number; reason: string; revoked?: unknown; error?: BotError },
  ): void {
    if (this.connection !== conn) return;
    this.connection = null;
    if (gen !== this.sessionGeneration) return;
    const active = this.snapshot.active;
    if (!active || active.nodeId !== nodeId || active.botId !== botId) return;
    if (active.connectionState === "revoked") return;

    // RED LINE: if a turn send was dispatched and socket dropped before terminal, mark as `unknown`
    // and NEVER auto-replay!
    const nextInFlight: BotInFlightTurnRequest | null =
      active.inFlightRequest && active.inFlightRequest.outcome !== "unknown"
        ? {
            ...active.inFlightRequest,
            outcome: "unknown",
          }
        : active.inFlightRequest;

    this.stopComputerStreamsBestEffort();
    this.updateActive(a => ({
      ...a,
      connectionState: "offline",
      offlineReadOnly: a.messages.length > 0,
      loadingModelOptions: false,
      modelOptionsError: null,
      savingModel: false,
      computer: null,
      computerStateMode: null,
      computerStateReason: null,
      computerProfile: null,
      computerTurnRecords: a.computerTurnRecords.map(r => (r.live ? { ...r, live: false } : r)),
      inFlightRequest: nextInFlight,
      turnRecovery: nextInFlight && a.turnRecovery?.status === "checking" ? null : a.turnRecovery,
      lastError: info.error?.message ?? "与 Bot 节点的连接已断开",
    }));
  }

  private handleRevoked(nodeId: string, botId: string, gen: number, reason: BotAccessRevokedReason): void {
    if (gen !== this.sessionGeneration) return;
    this.stopComputerStreamsBestEffort();
    this.options.cache.retireBot(nodeId, botId, false);
    this.groups.retireAnchor(nodeId, botId, reason);
    this.deliverableCache.clear();
    this.threadStates.clear();
    this.lastTrackedTurn = null;
    this.computerActiveTurnId = null;
    const remainingBots = this.snapshot.bots.filter(b => !(b.nodeId === nodeId && b.bot.botId === botId));
    const active = this.snapshot.active;
    const nextActive =
      active && active.nodeId === nodeId && active.botId === botId
        ? {
            ...active,
            connectionState: "revoked" as const,
            offlineReadOnly: false,
            loadingModelOptions: false,
            modelOptionsError: null,
            savingModel: false,
            activeThreadId: null,
            threads: [],
            threadsLoading: false,
            threadsError: null,
            undoneMemoryEventIds: [],
            messages: [],
            streaming: null,
            inFlightRequest: null,
            turnRecovery: null,
            pendingConfirmations: [],
            deliverables: [],
            computer: null,
            computerStateMode: null,
            computerStateReason: null,
            computerProfile: null,
            computerTurnRecords: [],
            revokedReason: reason,
            lastError: `Bot 访问权限已撤销（${reason}），本地加密缓存已清理`,
          }
        : active;
    const nextPreviews = { ...(this.snapshot.recentPreviews ?? {}) };
    delete nextPreviews[botPrefKey(nodeId, botId)];
    this.publish({
      ...this.snapshot,
      bots: remainingBots,
      cachedBots: this.options.cache.getSnapshot().bots,
      recentPreviews: nextPreviews,
      active: nextActive,
    });
    try {
      this.options.onBotRevoked?.({ nodeId, botId, reason });
    } catch { /* observer */ }
  }

  private handlePushFrame(nodeId: string, botId: string, gen: number, frame: BotPushFrame): void {
    if (gen !== this.sessionGeneration) return;
    const active = this.snapshot.active;
    if (!active || active.nodeId !== nodeId || active.botId !== botId) return;

    switch (frame.t) {
      case "bot/turn/started": {
        this.lastTrackedTurn = { turnId: frame.turnId, lastSeq: frame.seq };
        this.updateActive(a => {
          const currentThread = a.activeThreadId ?? a.context?.threadId;
          if (currentThread && frame.threadId !== currentThread) {
            return {
              ...a,
              inFlightRequest: a.inFlightRequest?.requestId === frame.requestId
                ? { ...a.inFlightRequest, outcome: "dispatched", turnId: frame.turnId }
                : a.inFlightRequest,
            };
          }
          const sameTurn = a.streaming?.turnId === frame.turnId;
          return {
            ...a,
            streaming: {
              turnId: frame.turnId,
              requestId: frame.requestId,
              threadId: frame.threadId,
              model: frame.model,
              startedAt: frame.startedAt,
              lastSeq: Math.max(sameTurn ? a.streaming!.lastSeq : 0, frame.seq),
              text: sameTurn ? a.streaming!.text : "",
              reasoning: sameTurn ? a.streaming!.reasoning : "",
              tools: sameTurn ? a.streaming!.tools : [],
            },
            turnRecovery: a.inFlightRequest?.requestId === frame.requestId && a.inFlightRequest.outcome === "unknown"
              ? { request: { ...a.inFlightRequest, turnId: frame.turnId }, status: "running" }
              : a.turnRecovery,
            inFlightRequest: a.inFlightRequest?.requestId === frame.requestId
              ? { ...a.inFlightRequest, outcome: "dispatched", turnId: frame.turnId }
              : a.inFlightRequest,
          };
        });
        return;
      }

      case "bot/turn/delta": {
        this.updateActive(a => {
          const currentThread = a.activeThreadId ?? a.context?.threadId;
          if (currentThread && frame.threadId !== currentThread) return a;
          const current = a.streaming;
          if (current && current.turnId === frame.turnId && frame.seq <= current.lastSeq) return a;
          this.lastTrackedTurn = { turnId: frame.turnId, lastSeq: frame.seq };
          const base: BotStreamingTurn =
            current && current.turnId === frame.turnId
              ? current
              : {
                  turnId: frame.turnId,
                  requestId: a.inFlightRequest?.requestId ?? frame.turnId,
                  threadId: frame.threadId,
                  model: a.selectedModel ?? a.modelCatalog[0] ?? "",
                  startedAt: frame.at,
                  lastSeq: 0,
                  text: "",
                  reasoning: "",
                  tools: [],
                };
          return {
            ...a,
            streaming: {
              ...base,
              lastSeq: frame.seq,
              text: frame.kind === "text" ? base.text + frame.delta : base.text,
              reasoning: frame.kind === "reasoning" ? base.reasoning + frame.delta : base.reasoning,
            },
          };
        });
        return;
      }

      case "bot/tool/progress": {
        this.updateActive(a => {
          const currentThread = a.activeThreadId ?? a.context?.threadId;
          if (currentThread && frame.threadId !== currentThread) return a;
          const current = a.streaming;
          if (current && current.turnId === frame.turnId && frame.seq <= current.lastSeq) return a;
          this.lastTrackedTurn = { turnId: frame.turnId, lastSeq: frame.seq };
          const base: BotStreamingTurn =
            current && current.turnId === frame.turnId
              ? current
              : {
                  turnId: frame.turnId,
                  requestId: a.inFlightRequest?.requestId ?? frame.turnId,
                  threadId: frame.threadId,
                  model: a.selectedModel ?? "",
                  startedAt: frame.at,
                  lastSeq: 0,
                  text: "",
                  reasoning: "",
                  tools: [],
                };
          const idx = base.tools.findIndex(t => t.toolCallId === frame.toolCallId);
          const existing = idx >= 0 ? base.tools[idx] : undefined;
          const resolvedSummary = frame.summary !== undefined ? frame.summary : existing?.summary;
          const resolvedDeliverableIds = frame.deliverableIds !== undefined ? frame.deliverableIds : existing?.deliverableIds;
          const activity: BotToolActivity = {
            toolCallId: frame.toolCallId,
            toolName: frame.toolName,
            phase: frame.phase,
            ...(resolvedSummary !== undefined ? { summary: resolvedSummary } : {}),
            ...(resolvedDeliverableIds !== undefined ? { deliverableIds: resolvedDeliverableIds } : {}),
            at: frame.at,
          };
          const tools = idx >= 0
            ? base.tools.map((t, i) => (i === idx ? activity : t))
            : [...base.tools, activity];
          return {
            ...a,
            streaming: { ...base, lastSeq: frame.seq, tools },
          };
        });
        return;
      }

      case "bot/confirm/request": {
        this.lastTrackedTurn = { turnId: frame.turnId, lastSeq: Math.max(this.lastTrackedTurn?.lastSeq ?? 0, frame.seq) };
        this.updateActive(a => {
          if (a.pendingConfirmations.some(c => c.confirmation.confirmId === frame.confirmation.confirmId)) {
            return a;
          }
          return {
            ...a,
            pendingConfirmations: [
              ...a.pendingConfirmations,
              { confirmation: frame.confirmation, submitting: false },
            ],
          };
        });
        return;
      }

      case "bot/confirm/closed": {
        if (frame.seq !== undefined) {
          this.lastTrackedTurn = { turnId: frame.turnId, lastSeq: Math.max(this.lastTrackedTurn?.lastSeq ?? 0, frame.seq) };
        }
        this.updateActive(a => ({
          ...a,
          pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.confirmId !== frame.confirmId),
        }));
        try {
          this.options.onConfirmClosed?.({ nodeId, botId, confirmId: frame.confirmId });
        } catch { /* observer */ }
        return;
      }

      case "bot/turn/terminal": {
        this.lastTrackedTurn = { turnId: frame.turnId, lastSeq: frame.seq };
        const currentThreadId = active.activeThreadId ?? active.context?.threadId;
        const isCurrentThread = !currentThreadId || frame.threadId === currentThreadId;
        let completedTurnId = active.completedTurnId;
        if (isCurrentThread && !this.seenTerminalTurnIds.has(frame.turnId)) {
          this.seenTerminalTurnIds.add(frame.turnId);
          if (frame.status === "completed") {
            const replay = this.turnReplay;
            if (replay?.turnId !== frame.turnId || (replay.throughSeq !== null && frame.seq > replay.throughSeq)) {
              completedTurnId = frame.turnId;
            } else if (replay.throughSeq === null) {
              // A push can be delivered in the same batch as the subscribe response.
              replay.pendingCompletion = { seq: frame.seq, previousCompletedTurnId: completedTurnId };
            }
          }
        }
        const pending = active.inFlightRequest?.requestId === frame.requestId ? active.inFlightRequest : null;
        if (pending && frame.status !== "unknown") this.clearPendingTurn(frame.requestId);
        if (!isCurrentThread) {
          this.threadStates.delete(frame.threadId);
          this.updateActive(a => ({
            ...a,
            streaming: a.streaming?.turnId === frame.turnId ? null : a.streaming,
            inFlightRequest: pending
              ? frame.status === "unknown" ? { ...pending, outcome: "unknown", turnId: frame.turnId } : null
              : a.inFlightRequest,
            pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.turnId !== frame.turnId),
          }));
          if (this.connection?.context.negotiatedCaps.includes(BOT_CAP_THREADS)) {
            void this.refreshThreads();
          }
          return;
        }
        let nextMessagesForCache: BotChatMessage[] | null = null;
        this.updateActive(a => {
          const finalText = frame.text ?? (a.streaming?.turnId === frame.turnId ? a.streaming.text : "");
          const messages = [...a.messages];
          const finishedStreaming = a.streaming?.turnId === frame.turnId ? a.streaming : null;
          const computerTools = finishedStreaming
            ? finishedStreaming.tools.filter(t => t.toolName.toLowerCase().startsWith("bot_computer_"))
            : [];
          const usedComputer =
            a.computer?.enabled === true &&
            (computerTools.length > 0 || this.computerActiveTurnId === frame.turnId);
          if (this.computerActiveTurnId === frame.turnId) {
            this.computerActiveTurnId = null;
          }
          let assistantMsgId: string | null = null;
          if (
            finalText.trim() ||
            frame.deliverables?.length ||
            frame.sources?.length ||
            frame.dshDispatches?.length ||
            frame.connectorHints?.length ||
            frame.memoryEvents?.length ||
            frame.threadSuggestion
          ) {
            assistantMsgId = frame.assistantMessageId ?? `turn:${frame.turnId}`;
            const assistantMsg: BotChatMessage = {
              messageId: assistantMsgId,
              role: "assistant",
              text: finalText,
              createdAt: frame.finishedAt,
              ...(frame.deliverables && frame.deliverables.length > 0 ? { deliverables: frame.deliverables } : {}),
              ...(frame.sources?.length ? { sources: frame.sources } : {}),
              ...(frame.dshDispatches?.length ? { dshDispatches: frame.dshDispatches } : {}),
              ...(frame.connectorHints?.length ? { connectorHints: frame.connectorHints } : {}),
              ...(frame.memoryEvents?.length ? { memoryEvents: frame.memoryEvents } : {}),
              ...(frame.threadSuggestion ? { threadSuggestion: frame.threadSuggestion } : {}),
            };
            const existingIdx = messages.findIndex(m => m.messageId === assistantMsgId);
            if (existingIdx >= 0) messages[existingIdx] = assistantMsg;
            else messages.push(assistantMsg);
          }
          let nextComputerTurnRecords = a.computerTurnRecords;
          if (usedComputer && assistantMsgId) {
            const lastTool = computerTools.length > 0 ? computerTools[computerTools.length - 1] : null;
            const summary = lastTool?.summary?.trim()
              || (computerTools.length > 0
                ? `本轮已完成 ${computerTools.length} 步 Mac ${isChromeTool(lastTool?.toolName) ? "专属 Chrome" : "桌面"}操作`
                : "本轮已完成 Mac 桌面操作");
            const retired = a.computerTurnRecords
              .filter(r => r.messageId !== assistantMsgId && r.turnId !== frame.turnId)
              .map(r => (r.live ? { ...r, live: false } : r));
            nextComputerTurnRecords = [
              ...retired,
              {
                messageId: assistantMsgId,
                turnId: frame.turnId,
                live: true,
                ...(isChromeTool(lastTool?.toolName) ? { browser: true } : {}),
                summary,
                toolCount: Math.max(1, computerTools.length),
                finishedAt: frame.finishedAt,
              },
            ].slice(-20);
          }
          const knownDeliverableIds = new Set(a.deliverables.map(d => d.deliverableId));
          const mergedDeliverables = [
            ...a.deliverables,
            ...(frame.deliverables ?? []).filter(d => !knownDeliverableIds.has(d.deliverableId)),
          ];
          nextMessagesForCache = messages;

          const nextInFlight: BotInFlightTurnRequest | null = pending
            ? frame.status === "unknown" ? { ...pending, outcome: "unknown", turnId: frame.turnId } : null
            : a.inFlightRequest;
          const recovered = pending && (pending.outcome === "unknown" || a.turnRecovery?.request.requestId === frame.requestId);
          const turnRecovery: BotTurnRecovery | null = recovered
            ? { request: { ...pending, turnId: frame.turnId }, status: frame.status }
            : a.turnRecovery;

          return {
            ...a,
            messages,
            streaming: a.streaming?.turnId === frame.turnId ? null : a.streaming,
            completedTurnId,
            inFlightRequest: nextInFlight,
            turnRecovery,
            pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.turnId !== frame.turnId),
            deliverables: mergedDeliverables,
            computerTurnRecords: nextComputerTurnRecords,
            lastError:
              frame.status === "failed"
                ? frame.error?.message ?? "回合执行失败"
                : frame.status === "unknown"
                  ? "回合执行结果未知，请检查发送状态"
                  : recovered ? null : a.lastError,
          };
        });
        if (nextMessagesForCache) {
          this.syncRecentPreview(nodeId, botId, nextMessagesForCache);
          const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);
          this.persistActiveHistory(nextMessagesForCache, this.snapshot.active?.hasMoreHistory ?? false, dirEntry);
        }
        if (this.connection?.context.negotiatedCaps.includes(BOT_CAP_THREADS)) {
          void this.refreshThreads();
        }
        return;
      }

      case "bot/computer/state": {
        this.updateActive(a => {
          if (!a.context?.negotiatedCaps.includes(BOT_CAP_COMPUTER) || a.context.computer?.enabled !== true) {
            return a;
          }
          if (
            frame.controlMode === "bot_active" &&
            a.streaming?.turnId &&
            (!frame.activeOwnerBotId || frame.activeOwnerBotId === a.botId)
          ) {
            this.computerActiveTurnId = a.streaming.turnId;
          }
          const nextControlMode = frame.controlMode === "estop" ? "idle" : frame.controlMode;
          return {
            ...a,
            computer: {
              enabled: true,
              daemonOnline: frame.daemonOnline,
              displayReady: frame.displayReady,
              screenLocked: frame.screenLocked,
              tccReady: frame.tccReady,
              execEnabled: frame.execEnabled,
              controlMode: nextControlMode,
              display: frame.display,
              ...(a.computer?.botEnabled !== undefined ? { botEnabled: a.computer.botEnabled } : {}),
              ...(a.computer?.execPolicy !== undefined ? { execPolicy: a.computer.execPolicy } : {}),
              ...(frame.activeOwnerBotId !== undefined ? { activeOwnerBotId: frame.activeOwnerBotId } : {}),
              ...(frame.activeOwnerBotName !== undefined ? { activeOwnerBotName: frame.activeOwnerBotName } : {}),
            },
            computerStateMode: frame.controlMode,
            computerStateReason: frame.reason ?? null,
          };
        });
        return;
      }

      case "bot/access/revoked":
        return; // Handled in onRevoked
    }
  }

  /** Send a turn message. Never auto-replays a previous `unknown` turn. */
  async sendMessage(
    text: string,
    options: { attachments?: readonly BotAttachmentRef[]; modelOverride?: string } = {},
  ): Promise<{ ok: true; turnId?: string; status: string } | { ok: false; code: string; message: string }> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen()) {
      return { ok: false, code: "transport/internal", message: "当前未连接到 Bot 节点" };
    }
    if (active.inFlightRequest?.outcome === "unknown") {
      return {
        ok: false,
        code: "turn/result-unknown",
        message: "请先检查上一条消息的发送状态",
      };
    }
    if (active.streaming !== null || active.inFlightRequest) {
      return { ok: false, code: "turn/busy", message: "当前已有回合正在执行" };
    }
    const trimmed = text.trim();
    const original = conn.context.tasks && conn.context.negotiatedCaps.includes(BOT_CAP_TASKS) ? text : trimmed;
    const attachments = options.attachments ?? [];
    if (!trimmed && attachments.length === 0) {
      return { ok: false, code: "protocol/args-invalid", message: "请输入内容或添加附件" };
    }
    const allowedMimeTypes = active.attachmentMimeTypes;
    if (allowedMimeTypes && attachments.length > 0) {
      if (attachments.some(attachment => !allowedMimeTypes.some(mime => mime === attachment.mimeType))) {
        return { ok: false, code: "attachment/mime-not-allowed", message: "此 Bot 无法读取其中的附件，请移除后重试。" };
      }
      const turnModel = options.modelOverride ?? active.selectedModel ?? conn.context.chatFeatures?.defaultModel;
      if (attachments.some(attachment => isBotChatImageMimeType(attachment.mimeType)) &&
          !active.imageModels.some(model => model === turnModel)) {
        return { ok: false, code: "capability/unavailable", message: "当前模型只支持文字，请选择支持图片的模型。" };
      }
    }

    const requestId = `req_${b64urlEncode(await this.options.crypto.randomBytes(12))}`;
    if (this.connection !== conn || !conn.isOpen()) {
      return { ok: false, code: "transport/internal", message: "连接已变更" };
    }
    if (this.snapshot.active?.inFlightRequest || this.snapshot.active?.streaming) {
      return { ok: false, code: "turn/busy", message: "当前已有回合正在执行" };
    }
    const userMessage: BotChatMessage = {
      messageId: `local:${requestId}`,
      role: "user",
      text: original || `[附件 ${attachments.map(a => a.fileName).join("、")}]`,
      createdAt: this.now(),
    };

    const pending: BotInFlightTurnRequest = { requestId, createdAt: userMessage.createdAt, text, attachments, outcome: "sending" };
    this.computerActiveTurnId = null;
    this.updateActive(a => ({
      ...a,
      messages: [...a.messages, userMessage],
      inFlightRequest: pending,
      turnRecovery: null,
      lastError: null,
      // Starting the next turn immediately retires any previous inline computer preview box
      // so it scrolls up as a locked, grayed-out, non-clickable 16:10 box.
      computerTurnRecords: a.computerTurnRecords.map(r => (r.live ? { ...r, live: false } : r)),
    }));
    const scope = this.activeCacheScope();
    if (scope) {
      this.options.cache.recordPendingTurn(scope, { requestId, createdAt: pending.createdAt });
      await this.options.cache.flush();
    }
    if (this.connection !== conn || !conn.isOpen()) {
      if (scope) this.options.cache.clearPendingTurn(scope, requestId);
      this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : {
        ...a,
        inFlightRequest: null,
        turnRecovery: null,
        messages: a.messages.filter(message => message.messageId !== userMessage.messageId),
      });
      return { ok: false, code: "transport/internal", message: "发送前网络已断开，请重新发送" };
    }

    try {
      const targetThreadId = this.currentThreadId(conn);
      const res = (await conn.rpc("bot/turn/send", {
        requestId,
        text: original,
        threadId: targetThreadId,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(options.modelOverride ? { modelOverride: options.modelOverride } : {}),
      })) as { turnId?: string; status?: string };

      if (this.connection !== conn) return unknownSendResult();
      const status = res?.status ?? "started";
      if (status === "unknown") {
        this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : {
          ...a,
          inFlightRequest: { ...pending, outcome: "unknown", ...(res?.turnId ? { turnId: res.turnId } : {}) },
        });
        return unknownSendResult();
      }

      const running = status === "started" || status === "in_flight";
      if (!running) this.clearPendingTurn(requestId);
      this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : {
        ...a,
        inFlightRequest: running
          ? { ...a.inFlightRequest, outcome: "dispatched", ...(res?.turnId ? { turnId: res.turnId } : {}) }
          : null,
      });
      this.syncRecentPreview(active.nodeId, active.botId, this.snapshot.active?.messages ?? [userMessage]);
      return { ok: true, ...(res?.turnId ? { turnId: res.turnId } : {}), status };
    } catch (error) {
      if (this.connection !== conn) return unknownSendResult();
      const botErr = error instanceof BotError ? error : new BotError("turn/failed", error instanceof Error ? error.message : String(error));
      const isUnknown = botErr.code === "turn/result-unknown" || botErr.code === "transport/idle-timeout" || botErr.code === "transport/internal";
      if (!isUnknown) this.clearPendingTurn(requestId);
      this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : {
        ...a,
        messages: isUnknown ? a.messages : a.messages.filter(message => message.messageId !== userMessage.messageId),
        inFlightRequest: isUnknown ? { ...a.inFlightRequest, outcome: "unknown" } : null,
      });
      return isUnknown
        ? unknownSendResult()
        : { ok: false, code: botErr.code, message: humanizeBotRpcError(botErr.code, botErr.message) };
    }
  }

  /** Reconnect or look up the original request without dispatching anything. */
  async reconcileUnknownTurn(): Promise<void> {
    const active = this.snapshot.active;
    const pending = active?.inFlightRequest;
    if (active?.connectionState === "reconnecting" || pending?.outcome !== "unknown") return;
    const conn = this.connection;
    if (!conn?.isOpen()) {
      await this.reconnectActive();
      // New nodes are checked automatically after reconnect. Older nodes can refresh history.
      const restored = this.connection as BotConnectionHandle | null;
      if (restored && !hasTurnStatus(restored.context)) await this.checkTurnStatus(restored, pending);
      return;
    }
    await this.checkTurnStatus(conn, pending);
  }

  private async checkTurnStatus(conn: BotConnectionHandle, pending: BotInFlightTurnRequest): Promise<void> {
    const { requestId } = pending;
    const threadId = this.currentThreadId(conn);
    const isCurrent = () => this.connection === conn && this.snapshot.active?.inFlightRequest?.requestId === requestId;
    if (!isCurrent() || this.snapshot.active?.turnRecovery?.status === "checking") return;
    const checking: BotTurnRecovery = { request: pending, status: "checking" };
    const stillChecking = () => isCurrent() && this.snapshot.active?.turnRecovery === checking;
    this.updateActive(a => ({ ...a, turnRecovery: checking }));
    if (!hasTurnStatus(conn.context)) {
      const refreshed = await this.refreshRecoveryHistory(conn);
      if (stillChecking()) this.updateActive(a => ({
        ...a,
        turnRecovery: { request: pending, status: refreshed ? "legacy" : "unavailable" },
        ...(refreshed ? { lastError: null } : {}),
      }));
      return;
    }

    try {
      const result = parseBotTurnStatusResponse(await conn.rpc("bot/turn/status", { requestId, threadId }));
      if (!stillChecking()) return;
      if (!result || result.requestId !== requestId) throw new BotError("protocol/args-invalid", "回合状态响应无效");
      const request = { ...pending, ...(result.turnId ? { turnId: result.turnId } : {}) };
      const settled = result.status !== "unknown" && result.status !== "running";
      if (settled) this.clearPendingTurn(requestId);
      this.updateActive(a => ({
        ...a,
        inFlightRequest: settled ? null : request,
        streaming: settled && result.turnId && a.streaming?.turnId === result.turnId ? null : a.streaming,
        turnRecovery: { request, status: result.status },
        lastError: null,
      }));
      if (settled && result.status !== "not_dispatched") {
        await this.refreshRecoveryHistory(conn);
      } else if (result.status === "running" && result.turnId && this.snapshot.active?.streaming?.turnId !== result.turnId) {
        const active = this.snapshot.active;
        const dirEntry = this.snapshot.bots.find(b => b.nodeId === active?.nodeId && b.bot.botId === active?.botId);
        await this.resumeTurn(conn, result.turnId, dirEntry, isCurrent);
      }
    } catch {
      if (stillChecking()) this.updateActive(a => ({ ...a, turnRecovery: { request: pending, status: "unavailable" } }));
    }
  }

  private async refreshRecoveryHistory(conn: BotConnectionHandle): Promise<boolean> {
    const latestMessages = this.snapshot.active?.messages;
    const targetThreadId = this.currentThreadId(conn);
    try {
      const history = (await conn.rpc("bot/history", { threadId: targetThreadId, limit: 40, ...historyOrder(conn.context) })) as BotHistoryPage;
      if (this.connection !== conn) return false;
      const active = this.snapshot.active;
      if (active && active.messages === latestMessages && (active.activeThreadId ?? conn.context.threadId) === targetThreadId) {
        const next = applyLatestHistory(active, history, Boolean(historyOrder(conn.context)));
        this.updateActive(a => ({ ...a, ...next }));
        const dirEntry = this.snapshot.bots.find(b => b.nodeId === active.nodeId && b.bot.botId === active.botId);
        this.persistActiveHistory(next.messages, next.hasMoreHistory, dirEntry);
      }
      return true;
    } catch {
      return false;
    }
  }

  acknowledgeUnconfirmedTurn(): void {
    const active = this.snapshot.active;
    const recovery = active?.turnRecovery;
    if (!recovery || (recovery.status !== "unknown" && recovery.status !== "legacy" && recovery.status !== "unavailable") ||
        active?.inFlightRequest?.requestId !== recovery.request.requestId) return;
    this.clearPendingTurn(recovery.request.requestId);
    this.updateActive(a => ({ ...a, inFlightRequest: null }));
  }

  takeUnsentDraft(): BotInFlightTurnRequest | null {
    const recovery = this.snapshot.active?.turnRecovery;
    if (recovery?.status !== "not_dispatched" || recovery.request.text === undefined) return null;
    this.updateActive(a => ({
      ...a,
      messages: a.messages.filter(m => m.messageId !== `local:${recovery.request.requestId}`),
      turnRecovery: null,
    }));
    return recovery.request;
  }

  async cancelActiveTurn(reason?: string): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    const turnId = active?.streaming?.turnId ?? active?.inFlightRequest?.turnId;
    if (!active || !conn || !conn.isOpen() || !turnId) return false;
    try {
      await conn.rpc("bot/turn/cancel", {
        turnId,
        threadId: active.streaming?.threadId ?? this.currentThreadId(conn),
        ...(reason ? { reason } : {}),
      });
      return true;
    } catch (error) {
      this.updateActive(a => ({
        ...a,
        lastError: error instanceof Error ? error.message : "取消回合失败",
      }));
      return false;
    }
  }

  /** Respond to a pending confirmation card (single-submit guarded, strict 6-tuple fields). */
  async respondConfirmation(confirmId: string, decision: BotConfirmDecision): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen()) return false;
    const entry = active.pendingConfirmations.find(c => c.confirmation.confirmId === confirmId);
    if (!entry || entry.submitting) return false;
    if (isBotDshWriteTool(entry.confirmation.toolName)
      && (!this.isCurrentDshConnection(conn.context)
        || (decision.approved && (decision.grantScope === "turn" || !botDshApprovalTarget(entry.confirmation))))) return false;

    this.updateActive(a => ({
      ...a,
      pendingConfirmations: a.pendingConfirmations.map(c =>
        c.confirmation.confirmId === confirmId ? { ...c, submitting: true, error: undefined } : c,
      ),
    }));

    try {
      await conn.rpc("bot/confirm/respond", {
        confirmId: entry.confirmation.confirmId,
        turnId: entry.confirmation.turnId,
        toolCallId: entry.confirmation.toolCallId,
        argsDigest: entry.confirmation.argsDigest,
        decision,
      });
      if (this.connection !== conn) return false;
      this.updateActive(a => ({
        ...a,
        pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.confirmId !== confirmId),
      }));
      return true;
    } catch (error) {
      const botErr = error instanceof BotError ? error : new BotError("internal/error", String(error));
      const terminal =
        botErr.code === "confirm/already-consumed" ||
        botErr.code === "confirm/expired" ||
        botErr.code === "confirm/closed" ||
        botErr.code === "confirm/not-found";
      this.updateActive(a => ({
        ...a,
        pendingConfirmations: terminal
          ? a.pendingConfirmations.filter(c => c.confirmation.confirmId !== confirmId)
          : a.pendingConfirmations.map(c =>
              c.confirmation.confirmId === confirmId
                ? { ...c, submitting: false, error: botErr.message }
                : c,
            ),
      }));
      return false;
    }
  }

  async refreshModelOptions(): Promise<void> {
    const conn = this.connection;
    if (!conn || !supportsBotModelOptions(conn.context) || !this.isCurrentAuthorizedConnection(conn)
      || this.snapshot.active?.savingModel) return;

    const request = ++this.modelOptionsRequest;
    const isCurrent = () => this.modelOptionsRequest === request && this.isCurrentAuthorizedConnection(conn);
    this.updateActive(a => ({ ...a, loadingModelOptions: true, modelOptionsError: null }));
    try {
      const raw = await conn.rpc("bot/model/options", {});
      if (!isCurrent()) return;
      const options = parseBotModelOptions(raw);
      if (!options) throw new Error("模型设置响应无效，请重试");
      const hasReasoning = conn.context.negotiatedCaps.includes(BOT_CAP_REASONING);
      this.updateActive(a => ({
        ...a,
        ...options,
        modelEfforts: hasReasoning ? options.modelEfforts : {},
        selectedReasoningEffort: hasReasoning ? options.selectedReasoningEffort : null,
        loadingModelOptions: false,
      }));
    } catch (error) {
      if (!isCurrent()) return;
      this.updateActive(a => ({
        ...a,
        loadingModelOptions: false,
        modelOptionsError: error instanceof BotError
          ? humanizeBotRpcError(error.code, error.message)
          : error instanceof Error ? error.message : "读取模型设置失败",
      }));
    }
  }

  async setModel(model: string, reasoningEffort?: string): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !this.isCurrentAuthorizedConnection(conn)
      || active.loadingModelOptions || active.modelOptionsError !== null || active.savingModel) return false;
    if (active.modelCatalog.length > 0 && !active.modelCatalog.includes(model)) {
      this.updateActive(a => ({ ...a, lastError: "所选模型不在该 Bot 的允许白名单内" }));
      return false;
    }
    const negotiated = conn.context.negotiatedCaps.includes(BOT_CAP_REASONING);
    let effort: BotReasoningEffort | undefined;
    if (reasoningEffort !== undefined) {
      if (!negotiated || !isBotReasoningEffort(reasoningEffort) || !active.modelEfforts[model]?.includes(reasoningEffort)) {
        this.updateActive(a => ({ ...a, lastError: "所选模型不支持该思考强度" }));
        return false;
      }
      effort = reasoningEffort;
    }
    this.updateActive(a => ({ ...a, savingModel: true, lastError: null }));
    try {
      const res = (await conn.rpc("bot/model/set", {
        model,
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
      })) as { model?: string; reasoningEffort?: unknown };
      if (!this.isCurrentAuthorizedConnection(conn)) return false;
      const applied = typeof res?.model === "string" && res.model !== "" ? res.model : model;
      this.updateActive(a => ({
        ...a,
        selectedModel: applied,
        selectedReasoningEffort: negotiated && isBotReasoningEffort(res?.reasoningEffort)
          && a.modelEfforts[applied]?.includes(res.reasoningEffort) ? res.reasoningEffort : null,
        savingModel: false,
      }));
      return true;
    } catch (error) {
      if (!this.isCurrentAuthorizedConnection(conn)) return false;
      const botErr = error instanceof BotError ? error : null;
      this.updateActive(a => ({
        ...a,
        savingModel: false,
        lastError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "切换模型失败"),
      }));
      return false;
    }
  }

  async loadMoreHistory(): Promise<void> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen() || active.loadingHistory || !active.hasMoreHistory || !active.historyCursor) {
      return;
    }
    this.updateActive(a => ({ ...a, loadingHistory: true }));
    const targetThreadId = this.currentThreadId(conn);
    try {
      const page = (await conn.rpc("bot/history", {
        threadId: targetThreadId,
        cursor: active.historyCursor,
        limit: 40,
        ...historyOrder(conn.context),
      })) as BotHistoryPage;
      if (this.connection !== conn) return;
      this.updateActive(a => {
        if ((a.activeThreadId ?? conn.context.threadId) !== targetThreadId) return { ...a, loadingHistory: false };
        return {
          ...a,
          messages: mergeHistoryItems(a.messages, page.items, historyOrder(conn.context) ? "prepend" : "append"),
          historyCursor: page.nextCursor,
          hasMoreHistory: page.hasMore,
          loadingHistory: false,
        };
      });
    } catch (error) {
      if (this.connection !== conn) return;
      this.updateActive(a => ({
        ...a,
        loadingHistory: false,
        lastError: error instanceof Error ? error.message : "加载历史记录失败",
      }));
    }
  }

  isCurrentGoogleConnection(context: BotContextV1): boolean {
    const conn = this.connection;
    // Older nodes may echo unknown capabilities, so also require the explicit support marker.
    return conn?.context === context
      && conn.isOpen()
      && this.snapshot.active?.connectionState === "connected"
      && this.snapshot.active.context === context
      && context.googleConnection === true
      && context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION)
      && this.registration?.registrationId === context.registrationId
      && this.registration.epoch === context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  async googleConnection(
    context: BotContextV1,
    request: BotGoogleConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotGoogleConnectionResponse> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentGoogleConnection(context)) {
      throw new BotError("capability/unavailable", "Google settings require the current Bot connection");
    }
    const raw = await conn.rpc("bot/google/connection", request, { signal });
    if (signal?.aborted || !this.isCurrentGoogleConnection(context)) {
      throw new BotError("turn/cancelled", "Google settings connection changed");
    }
    const result = parseBotGoogleConnectionResponse(raw);
    if (!result || result.action !== request.action) throw new Error("Invalid Google connection response");
    return result;
  }

  isCurrentCliConnection(context: BotContextV1): boolean {
    const conn = this.connection;
    return conn?.context === context
      && conn.isOpen()
      && this.snapshot.active?.connectionState === "connected"
      && this.snapshot.active.context === context
      && context.cliConnectors !== undefined
      && context.negotiatedCaps.includes(BOT_CAP_CLI_CONNECTORS)
      && this.registration?.registrationId === context.registrationId
      && this.registration.epoch === context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  async cliConnection(
    context: BotContextV1,
    request: BotCliConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotCliConnectionResponse> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentCliConnection(context)) {
      throw new BotError("capability/unavailable", "CLI connector settings require the current Bot connection");
    }
    const raw = await conn.rpc("bot/cli/connection", request, { signal });
    if (signal?.aborted || !this.isCurrentCliConnection(context)) {
      throw new BotError("turn/cancelled", "CLI connector settings connection changed");
    }
    const result = parseBotCliConnectionResponse(raw);
    if (!result || result.action !== request.action) throw new Error("Invalid CLI connector response");
    return result;
  }

  isCurrentMcpConnection(context: BotContextV1): boolean {
    const conn = this.connection;
    return conn?.context === context
      && conn.isOpen()
      && this.snapshot.active?.connectionState === "connected"
      && this.snapshot.active.context === context
      && context.mcpConnections?.enabled === true
      && context.negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS)
      && this.registration?.registrationId === context.registrationId
      && this.registration.epoch === context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  async mcpConnection(
    context: BotContextV1,
    request: BotMcpConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotMcpConnectionResponse> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentMcpConnection(context)) {
      throw new BotError("capability/unavailable", "MCP connector settings require the current Bot connection");
    }
    const raw = await conn.rpc("bot/mcp/connection", request, { signal });
    if (signal?.aborted || !this.isCurrentMcpConnection(context)) {
      throw new BotError("turn/cancelled", "MCP connector settings connection changed");
    }
    const result = parseBotMcpConnectionResponse(raw);
    if (!result || result.action !== request.action) throw new Error("Invalid MCP connector response");
    return result;
  }

  isCurrentMailConnection(context: BotContextV1): boolean {
    const conn = this.connection;
    return conn?.context === context
      && conn.isOpen()
      && this.snapshot.active?.connectionState === "connected"
      && this.snapshot.active.context === context
      && context.mailConnection !== undefined
      && context.negotiatedCaps.includes(BOT_CAP_MAIL_CONNECTION)
      && this.registration?.registrationId === context.registrationId
      && this.registration.epoch === context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  async mailConnection(
    context: BotContextV1,
    request: BotMailConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotMailConnectionResponse> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentMailConnection(context)) {
      throw new BotError("capability/unavailable", "Mail connector settings require the current Bot connection");
    }
    const raw = await conn.rpc("bot/mail/connection", request, { signal });
    if (signal?.aborted || !this.isCurrentMailConnection(context)) {
      throw new BotError("turn/cancelled", "Mail connector settings connection changed");
    }
    const result = parseBotMailConnectionResponse(raw);
    if (!result || result.action !== request.action) throw new Error("Invalid mail connector response");
    return result;
  }

  async taskRequest(context: BotContextV1, method: TaskRpcMethod, args: Record<string, unknown>, signal?: AbortSignal) {
    const conn = this.connection;
    if (!conn || context.tasks !== true || !this.isCurrentDshConnection(context)
      || !this.isCurrentCapabilityConnection(BOT_CAP_TASKS)) throw new BotError("capability/unavailable");
    const threadId = this.currentThreadId(conn);
    const result = await conn.rpc(method, {...args,threadId}, { signal });
    if (signal?.aborted || !this.isCurrentDshConnection(context) || threadId !== this.currentThreadId(conn)) {
      throw new BotError("turn/cancelled");
    }
    return result;
  }

  isCurrentDshConnection(context: BotContextV1): boolean {
    return this.connection?.context === context && context.dshDispatch === true
      && this.isCurrentCapabilityConnection(BOT_CAP_DSH_DISPATCH);
  }

  async dshConnection(context: BotContextV1, request: BotDshConnectionRequest, signal?: AbortSignal): Promise<BotDshConnectionView> {
    const conn = this.connection;
    const current = () => !signal?.aborted && this.isCurrentDshConnection(context);
    if (!conn || !current()) throw new BotError("capability/unavailable");
    const input = parseBotDshConnectionRequest(request);
    if (!input) throw new BotError("protocol/args-invalid");
    const raw = await conn.rpc("bot/dsh/connection", input, { signal });
    if (!current()) throw new BotError("turn/cancelled");
    const result = parseBotDshConnectionView(raw);
    if (!result || (input.action === "toggle" && result.botEnabled !== input.botEnabled)) {
      throw new Error("Invalid DSH connection response");
    }
    return result;
  }

  isCurrentAppConnection(kind: BotAppConnector, context: BotContextV1): boolean {
    return this.connection?.context === context
      && context[`${kind}Connection`] === true
      && this.isCurrentCapabilityConnection(APP_CONNECTION_CAPS[kind]);
  }

  async gitlabConnection(
    context: BotContextV1,
    request: BotGitLabConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotGitLabConnectionResponse> {
    const result = await this.appConnectionRpc("gitlab", context, "bot/gitlab/connection",
      parseBotGitLabConnectionRequest(request), parseBotGitLabConnectionResponse, signal);
    if ("instanceId" in request && "connection" in result && result.connection
      && result.connection.instanceId !== request.instanceId) {
      throw new Error("Invalid GitLab connection instance");
    }
    return result;
  }

  cteamConnection(context: BotContextV1, request: BotCTeamConnectionRequest, signal?: AbortSignal): Promise<BotCTeamConnectionResponse> {
    return this.appConnectionRpc("cteam", context, "bot/cteam/connection",
      parseBotCTeamConnectionRequest(request), parseBotCTeamConnectionResponse, signal);
  }

  obsidianConnection(context: BotContextV1, request: BotObsidianConnectionRequest, signal?: AbortSignal): Promise<BotObsidianConnectionResponse> {
    // Remote Git operations can run beyond the standard 30-second RPC deadline.
    const timeoutMs = request.action === "connect" || request.action === "sync" || request.action === "test" ? 120_000 : undefined;
    return this.appConnectionRpc("obsidian", context, "bot/obsidian/connection",
      parseBotObsidianConnectionRequest(request), parseBotObsidianConnectionResponse, signal, timeoutMs);
  }

  private async appConnectionRpc<M extends `bot/${BotAppConnector}/connection`, T extends { readonly action: string }>(
    kind: BotAppConnector,
    context: BotContextV1,
    method: M,
    request: BotRpcArgsMap[M] | null,
    parse: (value: unknown) => T | null,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    const conn = this.connection;
    const current = () => this.connection === conn && this.isCurrentAppConnection(kind, context);
    if (!conn || !current()) throw new BotError("capability/unavailable", "Connector requires the current Bot connection");
    if (!request) throw new BotError("protocol/args-invalid", "Invalid connection request");
    const assertCurrent = () => {
      if (signal?.aborted || !current()) throw new BotError("turn/cancelled", "Connector connection changed");
    };
    assertCurrent();
    let raw: unknown;
    try {
      raw = await conn.rpc(method, request, { signal, timeoutMs });
    } catch (error) {
      assertCurrent();
      throw error;
    }
    assertCurrent();
    const result = parse(raw);
    if (!result || result.action !== request.action) throw new Error("Invalid connector response");
    return result;
  }

  async personalSettings(nodeId: string, botId: string, update?: BotPersonalSettingsSetArgs, signal?: AbortSignal) {
    const conn = this.connection;
    const active = this.snapshot.active;
    const scope = this.snapshot.personal.scope;
    const generation = this.options.account.currentGeneration();
    const current = () => this.connection === conn && !signal?.aborted && scope === this.snapshot.personal.scope
      && platformGenerationMatches(generation, this.options.account.currentGeneration())
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && this.findPersonalBot(nodeId, botId)?.state === "ready";
    if (!conn?.isOpen() || active?.nodeId !== nodeId || active.botId !== botId || !current()
      || !conn.context.negotiatedCaps.includes(BOT_CAP_PERSONAL_SETTINGS)) {
      throw new Error("请连接此 Bot 后再检查使用说明");
    }
    const payload = update
      ? conn.context.negotiatedCaps.includes(BOT_CAP_AGENT_PROFILE)
        ? update
        : { expectedRevision: update.expectedRevision, instructions: update.instructions }
      : undefined;
    const raw = payload
      ? await conn.rpc("bot/personal/settings/set", payload, { signal })
      : await conn.rpc("bot/personal/settings/get", {}, { signal });
    if (!current()) throw new Error("连接已更新，请重新读取使用说明");
    const settings = parseBotPersonalSettings(raw);
    if (!settings) throw new Error("无法读取使用说明");
    return settings;
  }

  // ----- Phase 1 Personal Agent: Threads, Memory, Skills -----------------

  private isCurrentAuthorizedConnection(conn: BotConnectionHandle): boolean {
    const active = this.snapshot.active;
    return this.connection === conn
      && conn.isOpen()
      && active?.connectionState === "connected"
      && active.context === conn.context
      && this.registration?.registrationId === conn.context.registrationId
      && this.registration.epoch === conn.context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  private isCurrentCapabilityConnection(cap: string, expected?: BotConnectionHandle): boolean {
    const conn = expected ?? this.connection;
    return conn !== null && conn.context.negotiatedCaps.includes(cap) && this.isCurrentAuthorizedConnection(conn);
  }

  private persistActiveThreads(threads: readonly BotThreadSummary[], activeThreadId?: string): void {
    const scope = this.activeCacheScope();
    if (!scope) return;
    this.options.cache.recordThreads(scope, threads, activeThreadId);
  }

  async refreshThreads(options: { includeArchived?: boolean; signal?: AbortSignal } = {}): Promise<readonly BotThreadSummary[]> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) return [];
    this.updateActive(a => ({ ...a, threadsLoading: true, threadsError: null }));
    try {
      const raw = await conn.rpc(
        "bot/thread/list",
        options.includeArchived !== undefined ? { includeArchived: options.includeArchived } : {},
        { signal: options.signal },
      );
      if (options.signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) return [];
      const parsed = parseBotThreadListResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "话题列表响应无效");
      this.updateActive(a => ({
        ...a,
        threads: parsed.threads,
        threadsLoading: false,
        threadsError: null,
      }));
      this.persistActiveThreads(parsed.threads, this.snapshot.active?.activeThreadId ?? conn.context.threadId);
      return parsed.threads;
    } catch (error) {
      if (this.connection !== conn) return [];
      const botErr = error instanceof BotError ? error : null;
      this.updateActive(a => ({
        ...a,
        threadsLoading: false,
        threadsError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "读取话题列表失败"),
      }));
      return [];
    }
  }

  async selectThread(threadId: string, signal?: AbortSignal): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) return false;
    const currentId = active.activeThreadId ?? conn.context.threadId;
    if (currentId === threadId && active.historyLoaded) return true;

    // Save current thread state in memory before switching.
    this.threadStates.set(currentId, {
      messages: active.messages,
      historyCursor: active.historyCursor,
      hasMoreHistory: active.hasMoreHistory,
      historyLoaded: active.historyLoaded,
    });

    const cached = this.threadStates.get(threadId);
    this.updateActive(a => ({
      ...a,
      activeThreadId: threadId,
      messages: cached?.messages ?? [],
      historyCursor: cached?.historyCursor ?? null,
      hasMoreHistory: cached?.hasMoreHistory ?? false,
      historyLoaded: cached?.historyLoaded ?? false,
      loadingHistory: !cached?.historyLoaded,
      streaming: a.streaming?.threadId === threadId ? a.streaming : null,
      lastError: null,
    }));
    this.persistActiveThreads(active.threads, threadId);

    try {
      const page = (await conn.rpc(
        "bot/history",
        { threadId, limit: 40, ...historyOrder(conn.context) },
        { signal },
      )) as BotHistoryPage;
      if (signal?.aborted || this.connection !== conn) return false;
      this.updateActive(a => {
        if (a.activeThreadId !== threadId) return a;
        return {
          ...a,
          ...applyLatestHistory(a, page, Boolean(historyOrder(conn.context))),
          loadingHistory: false,
        };
      });
      const updated = this.snapshot.active;
      if (updated && updated.activeThreadId === threadId) {
        this.threadStates.set(threadId, {
          messages: updated.messages,
          historyCursor: updated.historyCursor,
          hasMoreHistory: updated.hasMoreHistory,
          historyLoaded: true,
        });
        if (threadId === conn.context.threadId) {
          const dirEntry = this.snapshot.bots.find(b => b.nodeId === updated.nodeId && b.bot.botId === updated.botId);
          this.persistActiveHistory(updated.messages, updated.hasMoreHistory, dirEntry);
        }
      }
      return true;
    } catch (error) {
      if (this.connection !== conn) return false;
      const botErr = error instanceof BotError ? error : null;
      this.updateActive(a => ({
        ...a,
        loadingHistory: false,
        lastError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "切换话题失败"),
      }));
      return false;
    }
  }

  async createThread(title?: string, signal?: AbortSignal): Promise<BotThreadSummary> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用多话题能力");
    }
    try {
      const trimmed = title?.trim();
      const raw = await conn.rpc("bot/thread/create", trimmed ? { title: trimmed } : {}, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadCreateResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "创建话题响应无效");

      const currentActive = this.snapshot.active;
      if (currentActive) {
        const prevId = currentActive.activeThreadId ?? conn.context.threadId;
        this.threadStates.set(prevId, {
          messages: currentActive.messages,
          historyCursor: currentActive.historyCursor,
          hasMoreHistory: currentActive.hasMoreHistory,
          historyLoaded: currentActive.historyLoaded,
        });
      }
      const created = parsed.thread;
      this.threadStates.set(created.threadId, {
        messages: [],
        historyCursor: null,
        hasMoreHistory: false,
        historyLoaded: true,
      });
      this.updateActive(a => {
        const nextThreads = [created, ...a.threads.filter(t => t.threadId !== created.threadId)];
        return {
          ...a,
          activeThreadId: created.threadId,
          threads: nextThreads,
          messages: [],
          historyCursor: null,
          hasMoreHistory: false,
          historyLoaded: true,
          loadingHistory: false,
          streaming: null,
          lastError: null,
        };
      });
      const updated = this.snapshot.active;
      if (updated) this.persistActiveThreads(updated.threads, created.threadId);
      return created;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async updateThread(args: BotThreadUpdateArgs, signal?: AbortSignal): Promise<BotThreadSummary> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用多话题能力");
    }
    try {
      const raw = await conn.rpc("bot/thread/update", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadUpdateResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "更新话题响应无效");
      this.updateActive(a => ({
        ...a,
        threads: a.threads.map(t => (t.threadId === parsed.thread.threadId ? parsed.thread : t)),
      }));
      const updated = this.snapshot.active;
      if (updated) this.persistActiveThreads(updated.threads, updated.activeThreadId ?? conn.context.threadId);
      return parsed.thread;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async clearThread(threadId?: string, signal?: AbortSignal): Promise<BotThreadClearResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用清空话题上下文能力");
    }
    const targetId = threadId ?? this.currentThreadId(conn);
    try {
      const raw = await conn.rpc("bot/thread/clear", { threadId: targetId }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadClearResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "清空上下文响应无效");
      this.threadStates.set(targetId, {
        messages: [],
        historyCursor: null,
        hasMoreHistory: false,
        historyLoaded: true,
      });
      this.updateActive(a => {
        const isTargetActive = (a.activeThreadId ?? conn.context.threadId) === targetId;
        const nextThreads = a.threads.some(t => t.threadId === parsed.thread.threadId)
          ? a.threads.map(t => (t.threadId === parsed.thread.threadId ? parsed.thread : t))
          : a.threads;
        return {
          ...a,
          threads: nextThreads,
          ...(isTargetActive
            ? {
                messages: [],
                historyCursor: null,
                hasMoreHistory: false,
                historyLoaded: true,
                streaming: null,
                computerTurnRecords: [],
              }
            : {}),
        };
      });
      const updated = this.snapshot.active;
      if (updated && targetId === conn.context.threadId) {
        const dirEntry = this.snapshot.bots.find(b => b.nodeId === updated.nodeId && b.bot.botId === updated.botId);
        this.persistActiveHistory([], false, dirEntry);
      }
      if (updated) this.persistActiveThreads(updated.threads, updated.activeThreadId ?? conn.context.threadId);
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async deleteThread(threadId: string, signal?: AbortSignal): Promise<BotThreadDeleteResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用多话题能力");
    }
    try {
      const raw = await conn.rpc("bot/thread/delete", { threadId }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadDeleteResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "删除话题响应无效");
      this.threadStates.delete(threadId);
      const wasActive = this.snapshot.active?.activeThreadId === threadId;
      this.updateActive(a => ({
        ...a,
        threads: a.threads.filter(t => t.threadId !== threadId),
      }));
      const updated = this.snapshot.active;
      if (updated) this.persistActiveThreads(updated.threads, wasActive ? conn.context.threadId : (updated.activeThreadId ?? conn.context.threadId));
      if (wasActive) {
        await this.selectThread(conn.context.threadId, signal);
      }
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async listMemories(args: BotMemoryListArgs, signal?: AbortSignal): Promise<BotMemoryListResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/list", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryListResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "记忆列表响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async searchMemories(args: BotMemorySearchArgs, signal?: AbortSignal): Promise<BotMemorySearchResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆检索能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/search", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemorySearchResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "记忆检索响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async upsertMemory(args: BotMemoryUpsertArgs, signal?: AbortSignal): Promise<BotMemoryUpsertResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/upsert", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryUpsertResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "保存记忆响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async deleteMemory(args: BotMemoryDeleteArgs, signal?: AbortSignal): Promise<BotMemoryDeleteResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/delete", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryDeleteResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "删除记忆响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async clearMemories(args: BotMemoryClearArgs, signal?: AbortSignal): Promise<BotMemoryClearResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/clear", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryClearResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "清空记忆响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  /** Reverts a single turn-level memory update capsule item (`created` -> delete, `updated`/`deleted` -> restore). */
  async undoMemoryEvent(event: BotMemoryChangeEvent, signal?: AbortSignal): Promise<void> {
    const active = this.snapshot.active;
    if (!active || active.undoneMemoryEventIds.includes(event.eventId)) return;
    if (event.action === "created") {
      await this.deleteMemory({ scope: event.scope, memoryId: event.memoryId }, signal);
    } else {
      if (!event.previousContent) {
        throw new BotError("memory/not-found", "缺少变更前的记忆内容，请进入记忆管理页手动编辑");
      }
      await this.upsertMemory(
        {
          scope: event.scope,
          memoryId: event.memoryId,
          content: event.previousContent,
          ...(event.previousCategory ? { category: event.previousCategory } : {}),
          ...(event.previousPinned !== undefined ? { pinned: event.previousPinned } : {}),
          ...(event.previousLocked !== undefined ? { locked: event.previousLocked } : {}),
        },
        signal,
      );
    }
    this.updateActive(a =>
      a.undoneMemoryEventIds.includes(event.eventId)
        ? a
        : { ...a, undoneMemoryEventIds: [...a.undoneMemoryEventIds, event.eventId] },
    );
  }

  isCurrentManagedSkillConnection(context: BotContextV1): boolean {
    return this.connection?.context === context && !!context.managedSkillSpaceId && context.skills?.enabled === true
      && this.findPersonalBot(context.nodeId, context.botId)?.state === "ready"
      && this.snapshot.active?.offlineReadOnly === false && this.isCurrentCapabilityConnection(BOT_CAP_MANAGED_SKILLS);
  }

  async refreshManagedSkills(context: BotContextV1, change?: { skill: BotManagedSkillSummary; enabled: boolean }): Promise<void> {
    const conn = this.connection;
    const state = this.snapshot.active?.managedSkills;
    if (!conn || !this.isCurrentManagedSkillConnection(context) || state?.busy) return;
    // Only the exact row shown on this connection can be submitted, once, with its displayed revision.
    // Dispatch rows (Bot starts, computer runs) are status only and have no switch.
    if (change && (!state?.items.includes(change.skill) || change.skill.enabled === change.enabled || change.skill.mode === "dispatch")) return;
    const pending = { busy: true, items: change ? state!.items : [] };
    this.updateActive(a => ({ ...a, managedSkills: pending }));
    const current = () => this.snapshot.active?.managedSkills === pending && this.isCurrentManagedSkillConnection(context);
    const finish = (items: readonly BotManagedSkillSummary[], message?: string) => {
      if (current()) this.updateActive(a => ({ ...a, managedSkills: { items, busy: false, message } }));
    };
    let notice: string | undefined;
    if (change) {
      const { skill: { skillId, spaceId, revision }, enabled } = change;
      try {
        const raw = await conn.rpc("bot/skill/managed/set", { skillId, spaceId, enabled, expectedRevision: revision });
        const saved = parseBotManagedSkillSetResponse(raw)?.skill;
        if (!saved || saved.skillId !== skillId || saved.spaceId !== spaceId || saved.enabled !== enabled || saved.revision <= revision) {
          notice = "未能确认保存结果，请核对当前开关。";
        }
      } catch (error) {
        const code = error instanceof BotError ? error.code : null;
        if (code === "permission/denied" || code === "capability/unavailable" || code === "auth/expired") {
          return finish([], "授权已变化，请重新连接此 Bot。");
        }
        notice = code === "skill/conflict" ? "开关已在其他位置修改，请核对后再操作。"
          : code === "skill/not-found" ? "此技能已不可用。" : "保存结果未知，请核对当前开关。";
      }
    }
    // Changing one switch can also change dependency availability. Never retry a write.
    if (!current()) return;
    try {
      const result = parseBotManagedSkillListResponse(await conn.rpc("bot/skill/managed/list", {}));
      const dispatch = this.isCurrentCapabilityConnection(BOT_CAP_MANAGED_SKILLS_DISPATCH, conn);
      if (!result || result.skills.some(s => s.spaceId !== context.managedSkillSpaceId || (!dispatch && Object.hasOwn(s, "mode")))) {
        return finish([], "技能列表与当前空间不符或格式无效，请重新读取。");
      }
      finish(result.skills, notice);
    } catch (error) {
      const denied = error instanceof BotError && ["permission/denied", "auth/expired", "capability/unavailable"].includes(error.code);
      finish([], denied ? "授权已变化，请重新连接此 Bot。" : `${notice ?? ""}未能读取技能，请刷新。`);
    }
  }

  async listSkills(includePublic = true, signal?: AbortSignal): Promise<BotSkillListResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/list", { includePublic }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillListResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "Skill 列表响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async getSkill(slug: string, source?: BotSkillSource, signal?: AbortSignal): Promise<BotSkillDetail> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/get", source ? { slug, source } : { slug }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillGetResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "Skill 详情响应无效");
      return parsed.skill;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async upsertSkill(args: BotSkillUpsertArgs, signal?: AbortSignal): Promise<BotSkillUpsertResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/upsert", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillUpsertResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "保存 Skill 响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async deleteSkill(slug: string, signal?: AbortSignal): Promise<BotSkillDeleteResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/delete", { slug }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillDeleteResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "删除 Skill 响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  // ----- Admin Mac Computer Control (`bot/computer/*`) -------------------

  private isCurrentComputerConnection(expected?: BotConnectionHandle): boolean {
    const conn = expected ?? this.connection;
    const active = this.snapshot.active;
    return conn !== null
      && this.connection === conn
      && conn.isOpen()
      && active?.connectionState === "connected"
      && active.context === conn.context
      && conn.context.negotiatedCaps.includes(BOT_CAP_COMPUTER)
      && conn.context.computer?.enabled === true
      && this.registration?.registrationId === conn.context.registrationId
      && this.registration.epoch === conn.context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  async refreshComputerStatus(signal?: AbortSignal): Promise<BotComputerStatusResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制能力仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.computerStatus({ signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        computer: result.context,
        computerStateMode: result.context.controlMode,
        computerProfile: result.profile,
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async openComputerStream(signal?: AbortSignal): Promise<BotComputerStreamOpenResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑屏幕直连仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.openComputerStream({ signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        computerStateMode: result.controlMode,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                display: result.display,
                controlMode: result.controlMode === "estop" ? "idle" : result.controlMode,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async closeComputerStream(sessionId: string, signal?: AbortSignal): Promise<BotComputerStreamCloseResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑屏幕连接已关闭");
    }
    try {
      return await conn.closeComputerStream(sessionId, { signal });
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async controlComputer(action: BotComputerControlAction, signal?: AbortSignal): Promise<BotComputerControlResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制能力仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.controlComputer(action, { signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        computerStateMode: result.controlMode,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                controlMode: result.controlMode === "estop" ? "idle" : result.controlMode,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async getComputerSettings(signal?: AbortSignal): Promise<BotComputerSettings> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制设置仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.getComputerSettings({ signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                botEnabled: result.enabled,
                execPolicy: result.execPolicy,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async setComputerSettings(
    patch: BotComputerSettingsSetArgs,
    signal?: AbortSignal,
  ): Promise<BotComputerSettings> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制设置仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.setComputerSettings(patch, { signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      if (!result.enabled) {
        this.stopComputerStreamsBestEffort();
      }
      this.updateActive(a => ({
        ...a,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                botEnabled: result.enabled,
                execPolicy: result.execPolicy,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  // ----- Personal Schedules CRUD (`bot/schedule/*`) -----------------------

  async refreshSchedules(): Promise<readonly BotSchedule[]> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen()) return [];
    this.updateActive(a => ({ ...a, schedulesLoading: true, schedulesError: null }));
    try {
      const listArgs = conn.context.negotiatedCaps.includes(BOT_CAP_THREADS)
        ? {}
        : { threadId: conn.context.threadId };
      const res = (await conn.rpc("bot/schedule/list", listArgs)) as {
        schedules?: readonly BotSchedule[];
      };
      if (this.connection !== conn) return [];
      const schedules = res?.schedules ?? [];
      this.updateActive(a => ({ ...a, schedules, schedulesLoading: false, schedulesError: null }));
      return schedules;
    } catch (error) {
      const botErr = error instanceof BotError ? error : null;
      this.updateActive(a => ({
        ...a,
        schedulesLoading: false,
        schedulesError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "读取定时任务失败"),
      }));
      return [];
    }
  }

  async createSchedule(args: BotScheduleCreateArgs): Promise<BotSchedule> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    try {
      const payload: BotScheduleCreateArgs =
        !args.threadId && conn.context.negotiatedCaps.includes(BOT_CAP_THREADS) && this.snapshot.active?.activeThreadId
          ? { ...args, threadId: this.snapshot.active.activeThreadId }
          : args;
      const res = (await conn.rpc("bot/schedule/create", payload)) as { schedule: BotSchedule };
      await this.refreshSchedules();
      return res.schedule;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async updateSchedule(args: BotScheduleUpdateArgs): Promise<BotSchedule> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    try {
      const res = (await conn.rpc("bot/schedule/update", args)) as { schedule: BotSchedule };
      await this.refreshSchedules();
      return res.schedule;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async pauseSchedule(scheduleId: string): Promise<void> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    await conn.rpc("bot/schedule/pause", { scheduleId });
    await this.refreshSchedules();
  }

  async resumeSchedule(scheduleId: string): Promise<BotSchedule> {
    return this.updateSchedule({ scheduleId, status: "active" });
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    await conn.rpc("bot/schedule/delete", { scheduleId });
    await this.refreshSchedules();
  }

  // ----- Chunked Attachment Upload (`bot/attachment/*`) -------------------

  async uploadAttachment(input: {
    readonly fileName: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly signal?: AbortSignal;
    readonly onProgress?: (sentBytes: number, totalBytes: number) => void;
  }): Promise<BotAttachmentRef> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) {
      throw new BotError("transport/internal", "未连接到 Bot 节点");
    }
    const allowedMimeTypes = this.snapshot.active?.attachmentMimeTypes ?? BOT_ALLOWED_ATTACHMENT_MIME_TYPES;
    if (!allowedMimeTypes.some(mime => mime === input.mimeType)) {
      throw new BotError("attachment/mime-not-allowed", `不支持的附件类型：${input.mimeType}`);
    }
    const maxBytes = conn.context.limits.maxAttachmentBytes;
    if (input.bytes.byteLength <= 0 || input.bytes.byteLength > maxBytes) {
      throw new BotError("attachment/too-large", `附件大小超出限制（最大 ${Math.floor(maxBytes / (1024 * 1024))} MiB）`);
    }

    const digest = this.sha256Hex(input.bytes);
    const uploadId = `up_${b64urlEncode(await this.options.crypto.randomBytes(12))}`;
    const chunkSize = Math.min(
      conn.context.limits.maxAttachmentChunkBytes,
      BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
    );

    await conn.rpc(
      "bot/attachment/begin",
      {
        uploadId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        totalBytes: input.bytes.byteLength,
        sha256: digest,
      },
      { signal: input.signal },
    );

    try {
      let seq = 0;
      for (let offset = 0; offset < input.bytes.byteLength; offset += chunkSize) {
        if (input.signal?.aborted) throw new BotError("turn/cancelled", "附件上传已取消");
        const slice = input.bytes.subarray(offset, Math.min(offset + chunkSize, input.bytes.byteLength));
        await conn.rpc(
          "bot/attachment/chunk",
          {
            uploadId,
            seq,
            data: encodeBase64(slice),
          },
          { signal: input.signal },
        );
        seq++;
        input.onProgress?.(Math.min(offset + slice.byteLength, input.bytes.byteLength), input.bytes.byteLength);
      }
      const committed = (await conn.rpc(
        "bot/attachment/commit",
        { uploadId, sha256: digest },
        { signal: input.signal },
      )) as { attachment: BotAttachmentRef };
      return committed.attachment;
    } catch (error) {
      if (conn.isOpen()) {
        await conn.rpc("bot/attachment/abort", { uploadId }).catch(() => undefined);
      }
      throw error;
    }
  }

  // ----- Chunked Deliverable Reading (`bot/deliverable/read`) -------------

  async readDeliverable(deliverableId: string, signal?: AbortSignal): Promise<BotLoadedDeliverable> {
    const cached = this.deliverableCache.get(deliverableId);
    if (cached) return cached;

    const conn = this.connection;
    if (!conn || !conn.isOpen()) {
      throw new BotError("transport/internal", "未连接到 Bot 节点");
    }

    const chunkSize = Math.min(
      conn.context.limits.maxDeliverableChunkBytes,
      BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
    );

    const parts: Uint8Array[] = [];
    let offset = 0;
    let totalBytes = 0;
    let fileName = deliverableId;
    let mimeType = "application/octet-stream";
    let expectedSha256 = "";

    while (true) {
      if (signal?.aborted) throw new BotError("turn/cancelled", "读取交付物已取消");
      const chunk = (await conn.rpc(
        "bot/deliverable/read",
        { deliverableId, offset, length: chunkSize },
        { signal },
      )) as BotDeliverableChunk;

      if (offset === 0) {
        totalBytes = chunk.bytes;
        fileName = chunk.fileName;
        mimeType = chunk.mimeType;
        expectedSha256 = chunk.sha256;
      } else if (chunk.sha256 !== expectedSha256 || chunk.bytes !== totalBytes) {
        throw new BotError("deliverable/invalid-range", "交付物分片元数据不一致");
      }

      const decoded = chunk.data.length > 0 ? base64Decode(chunk.data) : new Uint8Array(0);
      parts.push(decoded);
      offset += decoded.byteLength;
      if (chunk.eof || offset >= totalBytes) break;
      if (decoded.byteLength === 0) break;
    }

    const combined = new Uint8Array(offset);
    let cursor = 0;
    for (const part of parts) {
      combined.set(part, cursor);
      cursor += part.byteLength;
    }

    if (combined.byteLength !== totalBytes || this.sha256Hex(combined) !== expectedSha256) {
      throw new BotError("deliverable/invalid-range", "交付物校验和或字节长度不匹配");
    }

    const loaded: BotLoadedDeliverable = {
      deliverableId,
      fileName,
      mimeType,
      bytes: combined,
      byteLength: combined.byteLength,
      sha256: expectedSha256,
    };
    if (this.connection === conn) {
      // Bound in-memory deliverable cache to at most 8 items per open bot session.
      if (this.deliverableCache.size >= 8) {
        const oldest = this.deliverableCache.keys().next().value;
        if (oldest !== undefined) this.deliverableCache.delete(oldest);
      }
      this.deliverableCache.set(deliverableId, loaded);
    }
    return loaded;
  }

  private activeCacheScope(): BotCacheScopeTuple | null {
    const active = this.snapshot.active;
    const owner = this.owner;
    const reg = this.registration;
    if (!active?.context || !owner || owner.platformId === null || !reg ||
        active.context.registrationId !== reg.registrationId || active.context.authEpoch.registration !== reg.epoch) return null;
    return {
      platformId: owner.platformId,
      platformOrigin: owner.platformOrigin,
      accountId: owner.accountId,
      loginSessionId: owner.loginSessionId,
      deviceId: owner.deviceId,
      deviceKeyFingerprint: owner.deviceKeyFingerprint,
      registrationId: reg.registrationId,
      registrationEpoch: reg.epoch,
      nodeId: active.nodeId,
      botId: active.botId,
      botGrantEpoch: active.context.authEpoch.botGrant,
    };
  }

  private clearPendingTurn(requestId: string): void {
    const scope = this.activeCacheScope();
    if (scope) this.options.cache.clearPendingTurn(scope, requestId);
  }

  private syncRecentPreview(nodeId: string, botId: string, messages: readonly BotChatMessage[]): void {
    let latest: BotMessagePreview | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]!;
      if (msg.role !== "user" && msg.role !== "assistant") continue;
      const preview = extractBotPreviewText(msg.text);
      if (preview) {
        latest = { text: preview, at: msg.createdAt };
        break;
      }
    }
    if (!latest) return;
    const key = botPrefKey(nodeId, botId);
    const prev = this.snapshot.recentPreviews?.[key];
    if (prev && prev.text === latest.text && prev.at === latest.at) return;
    this.publish({
      ...this.snapshot,
      recentPreviews: {
        ...(this.snapshot.recentPreviews ?? {}),
        [key]: latest,
      },
    });
  }

  private persistActiveHistory(
    messages: readonly BotChatMessage[],
    partial: boolean,
    dirEntry: AppBotDirectoryItem | undefined,
  ): void {
    const active = this.snapshot.active;
    if (active) {
      this.syncRecentPreview(active.nodeId, active.botId, messages);
    }
    const scope = this.activeCacheScope();
    if (!active?.context || !scope) return;
    // Persist only the main thread's history to the 96 KiB offline Keystore cache.
    if (active.activeThreadId && active.activeThreadId !== active.context.threadId) return;
    const pendingId = active.inFlightRequest ? `local:${active.inFlightRequest.requestId}` : null;
    this.options.cache.recordHistory(scope, toHistoryItemsForCache(messages.filter(m => m.messageId !== pendingId)), partial, {
      nodeDisplayName: dirEntry?.nodeDisplayName ?? active.nodeDisplayName,
      displayName: dirEntry?.bot.displayName ?? active.displayName,
      description: dirEntry?.bot.description ?? active.description,
      avatar: dirEntry?.bot.avatar ?? null,
      role: dirEntry?.role ?? "user",
      capabilityPacks: active.context.capabilityPacks,
      allowedModels: active.context.modelCatalog,
    });
  }

  private stopComputerStreamsBestEffort(): void {
    try {
      this.options.stopComputerStreams?.();
    } catch {
      /* best-effort native teardown */
    }
  }

  private teardownConnection(reason: string): void {
    this.stopComputerStreamsBestEffort();
    this.connectAbort?.abort();
    this.connectAbort = null;
    const conn = this.connection;
    this.connection = null;
    this.turnReplay = null;
    this.deliverableCache.clear();
    if (conn) {
      try { conn.close(1000, reason); } catch { /* ignore */ }
    }
  }
}

export const emptyBotStoreSnapshot: BotStoreSnapshot = {
  directoryStatus: "idle",
  bots: [],
  cachedBots: [],
  recentPreviews: {},
  directoryError: null,
  refreshingDirectory: false,
  checkedAt: null,
  personal: emptyPersonalBots,
  active: null,
};
export const noBotStoreSubscription = () => () => {};
export const getEmptyBotStoreSnapshot = () => emptyBotStoreSnapshot;
