/**
 * `/bot/v1` WebSocket client connector (M4).
 *
 * Implements the 4-step mutual Ed25519 handshake:
 *   1) App -> Node: `bot/offer` (with `BotBinding`, `connectionNonce`, signed `BotLease`)
 *   2) Node -> App: `bot/challenge` (`node-proof`) verified strictly against Gateway-attested
 *      `BotBinding.nodePublicKey`, `nodeKeyFingerprint`, `offerDigest`, and `connectionNonce`
 *   3) App -> Node: `bot/hello` (`app-proof` signed by `DeviceCrypto`, audience `bot-node`)
 *   4) Node -> App: `bot/accepted` (`BotContextV1`, `limits`, `activeTurn`, `pendingConfirmations`, `modelCatalog`)
 *
 * Supports RPC request/response, heartbeat ping/pong, generation fencing, and immediate
 * disconnect + callback on `bot/access/revoked`. Zero React Native imports.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_ATTACHMENTS,
  BOT_CAP_AUTO_REVIEW,
  BOT_CAP_REVIEW_ROUTING,
  BOT_CAP_BROWSER,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_COMPUTER,
  BOT_CAP_CONFIRMATIONS,
  BOT_CAP_CORE,
  BOT_CAP_WORK_LOOKUP, acceptsBotWork, parseBotWorkLookupArgs, parseBotWorkLookupResult, parseBotRpcArgs,
  BOT_CAP_WORK_ENTRY, BOT_CAP_GITLAB_PROJECT_READ, parseBotWorkEntryArgs, parseBotWorkEntryResult,
  type BotWorkLookupArgs, type BotWorkViewFrame,
  BOT_CAP_CTEAM_CONNECTION,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_ROUTE_OPTIONS,
  BOT_CAP_CHAT_FOLLOW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_PLAN, BOT_CAP_TASK_PUSH, isBotCoordMethod, parseBotCoordRpcArgs,
  BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_CAP_REPLY_ACTIONS,
  BOT_CAP_TOOL_TRACE, acceptsBotToolTrace, parseBotToolTraceArgs, parseBotToolTraceResult, isOwnedBotThreadId,
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DISPATCH_RECEIPTS, BOT_CAP_DISPATCH_PLAN, BOT_CAP_PRIVATE_REVISE,
  BOT_DISPATCH_LOOKUP_NAMESPACES,
  isBotDispatchConfigMethod, isBotDispatchPlanMethod,
  parseBotDispatchConfigRpcArgs,
  parseBotDispatchConfigResult,
  parseBotDispatchLookupArgs,
  parseBotDispatchLookupResult,
  parseDispatchRecordsTasks,
  type BotDispatchConfigMethod,
  type BotDispatchConfigRpcArgsMap,
  isBotPrivateMethod, parseBotPrivateRpcArgs, parseBotPrivateResult,
  type BotPrivateMethod, type BotPrivateRpcArgsMap, type BotPrivateSource,
  isBotRouteRpcMethod,
  parseBotRouteRpcArgs,
  BOT_CAP_PERSONAL,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_INTERACTIONS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASK_FILES,
  BOT_CAP_TASK_QUEUE,
  BOT_CAP_TASK_REFUSAL,
  BOT_CAP_TASK_BIND_REFUSAL,
  BOT_CAP_TASK_ANCHORS,
  BOT_CAP_TASK_COMMAND_READ,
  BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_ACCOUNT_CONNECTORS,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_GROUPS,
  BOT_CAP_MULTI_USER_GROUPS,
  BOT_CAP_GROUP_SENDER_NAME,
  BOT_SHARED_GROUP_ANCHOR,
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_MCP_TOOL_DIRECTORY,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_MEMORY,
  BOT_CAP_MODEL_OPTIONS,
  BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_REASONING,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SEARCH,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MANAGED_SKILLS_DISPATCH,
  BOT_CAP_KNOWLEDGE,
  BOT_CAP_KNOWLEDGE_HUB,
  isBotKnowledgeHubRpcMethod,
  parseBotKnowledgeRpcArgs,
  BOT_CAP_SPACES,
  BOT_CAP_THREADS,
  BOT_CAP_THREAD_SUGGEST,
  BOT_CAP_TURN_STATUS,
  BOT_CAP_TURN_SOURCES,
  BOT_DEFAULT_LIMITS,
  BotError,
  b64urlEncode,
  botAuthEpochsEqual,
  botSigningBytes,
  checkPlatformTime,
  encodeBotFrame,
  fromUtf8,
  utf8,
  isBotComputerControlAction,
  isBotComputerSessionId,
  parseBotBinding,
  parseBotComputerControlResult,
  parseBotComputerSettings,
  parseBotComputerSettingsSetArgs,
  parseBotComputerStatusResult,
  parseBotComputerStreamCloseResult,
  parseBotComputerStreamOpenResult,
  parseBotServerFrame,
  parseBotSigned,
  verifyBotNodeProof,
  sameBotSharedGroupScope,
  type BotSharedGroupScope,
  type BotAccessRevokedFrame,
  type BotBinding,
  type BotConnectResponse,
  type BotTransportKind,
  type BotComputerControlAction,
  type BotComputerControlResult,
  type BotComputerSettings,
  type BotComputerSettingsSetArgs,
  type BotComputerStatusResult,
  type BotComputerStreamCloseResult,
  type BotComputerStreamOpenResult,
  type BotContextV1,
  type BotHelloFrame,
  type BotOfferFrame,
  type BotPushFrame,
  type BotReqFrame,
  type BotRpcArgsMap,
  type BotRpcMethod,
  type BotSha256Hex,
  type BotSigned,
  type BotVerify,
  type PlatformTime,
} from "@dsh-mobile/protocol";
import { platformEd25519Verify } from "../agent/platform-verify.ts";
import { PRIVATE_CHAT_V2, REPLY_ACTIONS, DISPATCH_CONFIG } from "../chat/private-chat-variant.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import { platformElapsedMs, platformMonotonicNow } from "../contracts/platform-diagnostics.ts";
import type { PlatformTransportGeneration } from "../contracts/platform-transport.ts";
import { isBotNetworkError, openBotSocket } from "./bot-route.ts";
import type {
  PinnedSocket,
  PinnedTransport,
  PublicWssTransport,
} from "../contracts/transport.ts";

const botClientCaps = () => [
  BOT_CAP_CORE,
  BOT_CAP_SEARCH,
  BOT_CAP_BROWSER,
  BOT_CAP_SCHEDULES,
  BOT_CAP_ATTACHMENTS,
  BOT_CAP_CONFIRMATIONS,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_REASONING,
  BOT_CAP_MODEL_OPTIONS,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_ACCOUNT_CONNECTORS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_MCP_TOOL_DIRECTORY,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_CTEAM_CONNECTION,
  BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_ROUTE_OPTIONS,
  BOT_CAP_CHAT_FOLLOW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_PLAN, BOT_CAP_TASK_PUSH,
  BOT_CAP_PERSONAL,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_INTERACTIONS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASK_FILES,
  BOT_CAP_TASK_QUEUE,
  BOT_CAP_TASK_REFUSAL,
  BOT_CAP_TASK_BIND_REFUSAL,
  BOT_CAP_TASK_ANCHORS,
  BOT_CAP_TASK_COMMAND_READ,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_TURN_STATUS,
  BOT_CAP_TURN_SOURCES,
  BOT_CAP_COMPUTER,
  BOT_CAP_MEMORY,
  BOT_CAP_THREADS,
  BOT_CAP_THREAD_SUGGEST,
  ...(PRIVATE_CHAT_V2 ? [BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_CAP_PRIVATE_REVISE, BOT_CAP_AUTO_REVIEW, BOT_CAP_REVIEW_ROUTING] : []),
  ...(REPLY_ACTIONS ? [BOT_CAP_REPLY_ACTIONS] : []),
  ...(DISPATCH_CONFIG ? [BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_RECEIPTS, BOT_CAP_DISPATCH_PLAN] : []),
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MANAGED_SKILLS_DISPATCH,
  BOT_CAP_SPACES,
  BOT_CAP_KNOWLEDGE,
  BOT_CAP_KNOWLEDGE_HUB,
] as const;

/** Build defaults for capability inventory. Offers use the preferences loaded during bootstrap. */
export const BOT_CLIENT_CAPS = botClientCaps();

/** Older nodes echo unknown capability names, so the handshake marker is checked as well. */
export function supportsGroupSenderName(context: BotContextV1 | null | undefined): boolean {
  return context?.groupSenderName === true && context.negotiatedCaps.includes(BOT_CAP_GROUP_SENDER_NAME);
}

export function supportsBotModelOptions(context: BotContextV1 | null | undefined): boolean {
  return context?.modelOptions === true && context.negotiatedCaps.includes(BOT_CAP_MODEL_OPTIONS);
}

export function supportsBotPrivateRecords(context: BotContextV1 | null | undefined): boolean {
  return PRIVATE_CHAT_V2 && context?.privateRecords === true && !!context.threadsSummary
    && context.botId !== BOT_SHARED_GROUP_ANCHOR && !context.threadId.startsWith("group:")
    && context.negotiatedCaps.includes(BOT_CAP_THREADS) && context.negotiatedCaps.includes(BOT_CAP_PRIVATE_RECORDS);
}

export function supportsBotPrivateApproval(context: BotContextV1 | null | undefined): boolean {
  return supportsBotPrivateRecords(context) && context?.privateApproval === true && context.negotiatedCaps.includes(BOT_CAP_PRIVATE_APPROVAL);
}

export function supportsBotPrivateRevise(context: BotContextV1 | null | undefined): boolean {
  return context?.privateRevise === true && supportsBotPrivateApproval(context) && context.negotiatedCaps.includes(BOT_CAP_PRIVATE_REVISE);
}

export function supportsBotAutoReview(context: BotContextV1 | null | undefined): boolean {
  return supportsBotPrivateApproval(context) && (context?.autoReview === "shadow" || context?.autoReview === "enforce")
    && context.computer?.enabled === true
    && context.negotiatedCaps.includes(BOT_CAP_COMPUTER) && context.negotiatedCaps.includes(BOT_CAP_AUTO_REVIEW);
}

export function supportsBotReviewRouting(context: BotContextV1 | null | undefined): boolean {
  return supportsBotAutoReview(context) && context?.reviewRouting === true && context.negotiatedCaps.includes(BOT_CAP_REVIEW_ROUTING);
}

export function supportsBotReplyActions(context: BotContextV1 | null | undefined): boolean {
  return REPLY_ACTIONS && supportsBotPrivateRecords(context) && context?.replyActions === true
    && context.negotiatedCaps.includes(BOT_CAP_REPLY_ACTIONS);
}

export function supportsBotDispatchConfig(context: BotContextV1 | null | undefined): boolean {
  return DISPATCH_CONFIG && supportsBotPrivateApproval(context) && context?.dispatchConfig === true
    && context.dshDispatch === true && context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH)
    && context.negotiatedCaps.includes(BOT_CAP_DISPATCH_CONFIG);
}

export function supportsBotDispatchPlan(context: BotContextV1 | null | undefined): boolean {
  return context?.dispatchPlan === true && supportsBotDispatchConfig(context) && context.negotiatedCaps.includes(BOT_CAP_DISPATCH_PLAN);
}

function privateResponse(method: BotPrivateMethod, args: BotPrivateRpcArgsMap[BotPrivateMethod], value: unknown,
  acceptsCards: boolean, acceptsDispatchConfig: boolean, acceptsReviewRouting: boolean, acceptsRevise: boolean) {
  let effectiveValue = value;
  let dispatchTasks: unknown[] | undefined;
  if (method === "bot/private/records" && acceptsDispatchConfig && value && typeof value === "object" && !Array.isArray(value) && "tasks" in value) {
    const parsedTasks = parseDispatchRecordsTasks((value as { tasks?: unknown }).tasks);
    if (!parsedTasks) return null;
    dispatchTasks = parsedTasks;
    effectiveValue = { ...(value as Record<string, unknown>), tasks: [] };
  }
  const result = parseBotPrivateResult(method, effectiveValue);
  if (!result) return null;
  if (!acceptsReviewRouting && (("card" in result && result.card.review?.route)
    || ("cards" in result && result.cards.some(card => card.review?.route)))) return null;
  if (method === "bot/private/trust") {
    if (!("turnId" in args) || !("turnId" in result) || args.turnId !== result.turnId) return null;
    if ("action" in args && args.action === "grant" && (!("trust" in result) || !result.trust?.active
      || result.trust.scopeId !== args.scopeId)) return null;
    if ("action" in args && args.action === "revoke" && "trust" in result && result.trust?.active) return null;
  }
  const matches = (source: BotPrivateSource) => source.threadId === args.threadId
    && (args.spaceId === undefined || args.spaceId === source.spaceId)
    && (args.contextId === undefined || args.contextId === source.contextId);
  if ("operations" in result) {
    if (!("filter" in args) || (!acceptsCards && result.cards.length)) return null;
    const pending = args.filter === "pending";
    if ((pending && result.operations.length) || !result.operations.every(row => matches(row.source))
      || !result.cards.every(row => matches(row.source) && (!pending || row.decision === "pending"))) return null;
  }
  if ("card" in result && (!("confirmId" in args) || args.confirmId !== result.card.confirmId || !matches(result.card.source))) return null;
  if ("editable" in result && !acceptsRevise) return null;
  if (method === "bot/private/revise" && (!("expectedRevision" in args) || !("turnId" in args) || !("card" in result)
    || result.card.turnId !== args.turnId || result.card.toolCallId !== args.toolCallId
    || result.card.revision !== args.expectedRevision + 1 || result.card.decision !== "pending")) return null;
  if ("items" in result && (!("displayGeneration" in args) || !result.items.every(({ source }) => matches(source)
    && (!args.sourceMessageId || args.sourceMessageId === source.sourceMessageId)))) return null;
  if ("state" in result && result.state === "recorded" && (!("namespace" in args) || (result.ref.kind === "action"
    ? args.namespace !== "action" || args.requestId !== result.ref.value.requestId : args.namespace !== "decide"))) return null;
  if ("kind" in result && ((result.kind === "dispatch" && !acceptsDispatchConfig) || (result.kind === "approval" && !acceptsCards))) return null;
  if ("operationId" in result && "card" in result && (!("decision" in args) || args.operationId !== result.operationId
    || args.toolCallId !== result.card.toolCallId || args.argsDigest !== result.card.argsDigest || args.turnId !== result.card.turnId)) return null;
  if ("requestId" in result && (!("requestId" in args) || args.requestId !== result.requestId)) return null;
  if (dispatchTasks !== undefined && "operations" in result) {
    return { ...result, tasks: dispatchTasks };
  }
  return result;
}

export function supportsBotRouteOptions(context: BotContextV1 | null | undefined): boolean {
  return context?.routeOptions === true && context.negotiatedCaps.includes(BOT_CAP_ROUTE_OPTIONS)
    && context.dshDispatch === true && context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH);
}

export function supportsBotTasks(context: BotContextV1 | null | undefined): boolean {
  return context?.tasks === true
    && context.negotiatedCaps.includes(BOT_CAP_TASKS)
    && context.dshDispatch === true
    && context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH)
    && typeof context.managedSkillSpaceId === "string"
    && context.managedSkillSpaceId.length > 0;
}

export function supportsBotTasksView(context: BotContextV1 | null | undefined): boolean {
  return supportsBotTasks(context)
    && context?.tasksView === true
    && context.negotiatedCaps.includes(BOT_CAP_TASKS_VIEW);
}

export function supportsBotTaskInteractions(context: BotContextV1 | null | undefined): boolean {
  return supportsBotTasksView(context)
    && context?.taskInteractions === true
    && context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS);
}

/** P4-D deliverable snapshots: negotiated cap AND the `taskFiles` marker on top of the read-only task view. */
export function supportsBotTaskFiles(context: BotContextV1 | null | undefined): boolean {
  return supportsBotTasksView(context)
    && context?.taskFiles === true
    && context.negotiatedCaps.includes(BOT_CAP_TASK_FILES);
}

export function supportsBotTasksExecute(context: BotContextV1 | null | undefined): boolean {
  return supportsBotTasks(context)
    && context?.tasksExecute === true
    && context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE);
}

/** Optional pre-create bind refusal projection on task views and status receipts. */
export function supportsBotTaskBindRefusal(context: BotContextV1 | null | undefined): boolean {
  return supportsBotTasksView(context) && context?.negotiatedCaps.includes(BOT_CAP_TASK_BIND_REFUSAL) === true;
}

/** P5 node queue (`bot/task/queue/*`): negotiated cap AND the `taskQueue` marker on top of the read-only task view. */
export function supportsBotTaskQueue(context: BotContextV1 | null | undefined): boolean {
  return supportsBotTasksView(context)
    && context?.taskQueue === true
    && context.negotiatedCaps.includes(BOT_CAP_TASK_QUEUE);
}

/** `bot/task/queue/submit` additionally needs the existing execute path. */
export function supportsBotTaskQueueSubmit(context: BotContextV1 | null | undefined): boolean {
  return supportsBotTaskQueue(context) && supportsBotTasksExecute(context);
}

/**
 * P7 spaces (`bot/space/*`, `bot/turn/send.spaceTarget`, `bot/turn/started.space`): negotiated cap AND the
 * `spaces: true` context marker. Older nodes echo unknown caps, so without the marker every space entry stays
 * hidden and no space method or `spaceTarget` is ever sent.
 */
export function supportsBotSpaces(context: BotContextV1 | null | undefined): boolean {
  return context?.spaces === true && context.negotiatedCaps.includes(BOT_CAP_SPACES);
}

/** P6 knowledge libraries (`bot/knowledge/*`): requires spaces plus the `knowledge: true` marker and cap. */
export function supportsBotKnowledge(context: BotContextV1 | null | undefined): boolean {
  return supportsBotSpaces(context) && context?.knowledge === true && context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE);
}

export function supportsBotKnowledgeHub(context: BotContextV1 | null | undefined): boolean {
  return supportsBotKnowledge(context) && context?.knowledgeHub === true && context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE_HUB)
    && !context.threadId?.startsWith("group:");
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 20_000;
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;

function defaultSha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** Only classified link failures can trigger automatic reconnect. RPC errors never opt in. */
export class BotNetworkError extends BotError {
  readonly kind: "network" | "timeout" | "unavailable";
  constructor(kind: BotNetworkError["kind"], message: string) {
    super(kind === "timeout" ? "transport/idle-timeout" : "transport/internal", message);
    this.kind = kind;
  }
}

function peerCloseError(code: number, reason: string): BotError {
  // 1012 from Bot Runtime signals a connector permission change.
  if (code === 1006 || code === 1001 || code === 1011 || code === 1013) {
    return new BotNetworkError(code === 1013 ? "unavailable" : "network", reason || `socket closed (${code})`);
  }
  return new BotError("transport/internal", reason || `socket closed (${code})`);
}

function sendFailure(error: unknown): BotError {
  if (error instanceof BotError) return error;
  const message = error instanceof Error ? error.message : "bot send failed";
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return isBotNetworkError(message, typeof code === "string" ? code : "network")
    ? new BotNetworkError("network", message) : new BotError("transport/internal", message);
}

export interface BotConnectionCloseInfo {
  readonly code: number;
  readonly reason: string;
  readonly revoked?: BotAccessRevokedFrame;
  readonly error?: BotError;
}

export interface BotConnectionHandle {
  readonly context: BotContextV1;
  readonly offeredCaps?: readonly string[];
  readonly binding: BotBinding;
  readonly generation: PlatformTransportGeneration;
  readonly isOpen: () => boolean;
  readonly probeTailnetPath?: PinnedSocket["probeTailnetPath"];
  setHeartbeatEnabled(enabled: boolean): void;
  probeIfIdle(force?: boolean): void;
  rpc<M extends BotRpcMethod>(
    method: M,
    args: BotRpcArgsMap[M],
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<unknown>;
  computerStatus(options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<BotComputerStatusResult>;
  openComputerStream(options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<BotComputerStreamOpenResult>;
  closeComputerStream(
    sessionId: string,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<BotComputerStreamCloseResult>;
  controlComputer(
    action: BotComputerControlAction,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<BotComputerControlResult>;
  getComputerSettings(options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<BotComputerSettings>;
  setComputerSettings(
    patch: BotComputerSettingsSetArgs,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<BotComputerSettings>;
  ping(timeoutMs?: number): Promise<number>;
  close(code?: number, reason?: string): void;
}

export interface BotConnectSessionOptions {
  readonly binding: BotBinding;
  readonly lease: BotSigned<"bot-lease">;
  readonly tailnetRoute?: BotConnectResponse["tailnetRoute"];
  readonly onRoute?: (route: BotTransportKind, fallback?: boolean) => void;
  readonly onProbe?: (outcome: "pong" | "rpc" | "timeout" | "cancelled", durationMs: number) => void;
  readonly publicTransport: PublicWssTransport;
  readonly pinnedTransport?: Pick<PinnedTransport, "openSocket">;
  readonly crypto: DeviceCrypto;
  readonly generation: PlatformTransportGeneration;
  readonly isCurrent: () => boolean;
  readonly time: () => PlatformTime;
  readonly sha256Hex?: BotSha256Hex;
  readonly verify?: BotVerify;
  readonly signal?: AbortSignal;
  readonly handshakeTimeoutMs?: number;
  readonly rpcTimeoutMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly groups?: boolean;
  readonly groupScope?: BotSharedGroupScope;
  readonly toolTrace?: boolean;
  readonly onPush: (frame: BotPushFrame) => void;
  /** Transient, socket-local receiver for private chat. Never use the chat push sink. */
  readonly onWorkView?: (frame: BotWorkViewFrame) => void;
  readonly onRevoked?: (frame: BotAccessRevokedFrame) => void;
  readonly onClosed: (info: BotConnectionCloseInfo) => void;
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanupAbort?: () => void;
}

const SHARED_GROUP_RPCS: ReadonlySet<BotRpcMethod> = new Set([
  "bot/group/get", "bot/group/update", "bot/group/history", "bot/group/turn/send", "bot/group/turn/cancel",
  "bot/group/turn/subscribe", "bot/group/memory/list", "bot/group/memory/search", "bot/group/memory/upsert",
  "bot/group/memory/delete", "bot/group/memory/clear",
]);

const submittedLookups = new WeakMap<BotConnectionHandle, Set<string>>();
/** A single draft generation. Never retry a send, including after reconnect or an unknown response. */
export function workDraft(connection: BotConnectionHandle, args: BotWorkLookupArgs, text: string,
  pending: () => boolean, route: 'current' | 'other-bot' | 'store') {
  const query = parseBotWorkLookupArgs(args);
  if (!query) throw new BotError('protocol/args-invalid');
  const { threadId, timeZone, viewRef, ordinal } = query;
  return async (requestId?: string) => {
    if (!pending() || !connection.isOpen()) throw new BotError('turn/cancelled');
    const used = submittedLookups.get(connection) ?? new Set<string>();
    if (used.has(query.requestId)) throw new BotError('turn/cancelled');
    if (used.size >= 512) throw new BotError('turn/busy');
    used.add(query.requestId);
    submittedLookups.set(connection, used);
    const first = parseBotWorkLookupResult(await connection.rpc('bot/work/lookup', query));
    if (!first || first.requestId !== query.requestId || first.outcome !== 'needs_context' && first.threadId !== threadId) {
      throw new BotError('protocol/bad-frame');
    }
    if (!pending() || !connection.isOpen()) throw new BotError('turn/cancelled');
    if (first.outcome !== 'needs_context' || route !== 'current') return first;
    if (!requestId || requestId === query.requestId) throw new BotError('turn/request-id-conflict');
    const send = parseBotRpcArgs('bot/turn/send', { threadId, requestId, text,
      workContext: { timeZone, ...(viewRef && { viewRef }), ...(ordinal && { ordinal }) } });
    try { return await connection.rpc('bot/turn/send', send); }
    catch (error) {
      if (!connection.isOpen() || !connection.context.turnStatus || !connection.context.negotiatedCaps.includes(BOT_CAP_TURN_STATUS)
        || !(error instanceof BotError) || !['transport/idle-timeout', 'turn/result-unknown'].includes(error.code)) throw error;
      return connection.rpc('bot/turn/status', { threadId, requestId });
    }
  };
}

export async function connectBotSession(options: BotConnectSessionOptions): Promise<BotConnectionHandle> {
  const binding = parseBotBinding(options.binding);
  const signedLease = parseBotSigned(options.lease);
  if (!binding || !signedLease || signedLease.purpose !== "bot-lease") {
    throw new BotError("auth/invalid", "invalid bot binding or signed lease");
  }
  const lease = signedLease;
  const shared = options.groupScope;
  if ((binding.botId === BOT_SHARED_GROUP_ANCHOR) !== Boolean(shared)
    || lease.payload.botId !== binding.botId
    || !sameBotSharedGroupScope(binding.groupScope, shared)
    || !sameBotSharedGroupScope(lease.payload.groupScope, shared)) {
    throw new BotError("auth/invalid", "bot binding and lease scope mismatch");
  }
  if (options.signal?.aborted || !options.isCurrent()) {
    throw new BotError("authority/unavailable", "bot connection cancelled or stale");
  }

  const initialTime = options.time();
  if (!checkPlatformTime(initialTime).ok) {
    throw new BotError("authority/unavailable", "trusted clock unavailable for bot handshake");
  }
  if (initialTime.now >= binding.expiresAt || initialTime.now >= lease.payload.expiresAt) {
    throw new BotError("auth/expired", "bot binding or lease has expired");
  }

  const sha256Hex = options.sha256Hex ?? defaultSha256Hex;
  const verify = options.verify ?? platformEd25519Verify;
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const defaultRpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? BOT_DEFAULT_LIMITS.heartbeatIntervalMs;

  const connectionNonce = b64urlEncode(await options.crypto.randomBytes(32));
  if (options.signal?.aborted || !options.isCurrent()) {
    throw new BotError("authority/unavailable", "bot connection cancelled before dial");
  }

  const offer: BotOfferFrame = {
    t: "bot/offer",
    schemaVersion: 1,
    caps: shared ? [BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_MULTI_USER_GROUPS]
      : [...botClientCaps(), ...(options.groups ? [BOT_CAP_GROUPS, BOT_CAP_GROUP_SENDER_NAME] : []),
        ...(options.toolTrace && PRIVATE_CHAT_V2 && !options.groups ? [BOT_CAP_TOOL_TRACE] : []),
        ...(options.onWorkView && !options.groups ? [BOT_CAP_WORK_LOOKUP, BOT_CAP_WORK_ENTRY, BOT_CAP_GITLAB_PROJECT_READ] : [])],
    binding,
    connectionNonce,
    lease,
  };

  return new Promise<BotConnectionHandle>((resolve, reject) => {
    let raw: PinnedSocket | undefined;
    let state: "connecting" | "offered" | "signing" | "hello" | "ready" | "closed" = "connecting";
    let validUntil = Math.min(binding.expiresAt, lease.payload.expiresAt);
    let maxFrameBytes: number = BOT_DEFAULT_LIMITS.maxFrameBytes;
    let reqCounter = 0;
    const pendingRpcs = new Map<string, PendingRpc>();
    let heartbeatEnabled = heartbeatIntervalMs > 0;
    let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
    let lastRoundTrip = Date.now();
    let pendingPing: { promise: Promise<number>; resolve: (at: number) => void; reject: (err: unknown) => void;
      started: number; probe: boolean } | undefined;
    let acceptsGroupPushes = false;
    let acceptsCoordChanges = false;
    const workRequests = new Map<string, { threadId: string; seq: number; ref?: string; final?: boolean }>();
    let workThread: string | undefined, workGeneration = 0;
    let acceptsPrivateRecords = false;
    let acceptsPrivateApproval = false;
    let acceptsActions = false;
    let acceptsDispatchConfig = false;
    let acceptsConnectorAccess = false;
    let acceptsProjectRead = false;

    const failAllPending = (error: unknown) => {
      for (const [id, entry] of pendingRpcs.entries()) {
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        pendingRpcs.delete(id);
        entry.reject(error);
      }
      finishPing("cancelled")?.reject(error);
    };

    const finishPing = (outcome: "pong" | "rpc" | "timeout" | "cancelled") => {
      clearTimeout(heartbeatTimer);
      const ping = pendingPing;
      pendingPing = undefined;
      if (ping?.probe) {
        try { options.onProbe?.(outcome, platformElapsedMs(ping.started)); } catch { /* diagnostics */ }
      }
      return ping;
    };

    const stop = (info: { code: number; reason: string; error?: BotError; revoked?: BotAccessRevokedFrame; closePeer?: boolean }) => {
      if (state === "closed") return;
      const wasReady = state === "ready";
      state = "closed";
      clearTimeout(hsTimer);
      options.signal?.removeEventListener("abort", onAbort);
      const err = info.error ?? new BotError("transport/internal", info.reason || "bot connection closed");
      failAllPending(err);
      if (info.closePeer !== false && raw) {
        try {
          if (wasReady && info.code === 1000) {
            raw.send(encodeBotFrame({ t: "bye", code: info.code, reason: info.reason }));
          }
        } catch { /* best-effort bye */ }
        try { raw.close(info.code, info.reason); } catch { /* ignore */ }
      }
      if (wasReady) {
        options.onClosed({
          code: info.code,
          reason: info.reason,
          ...(info.revoked ? { revoked: info.revoked } : {}),
          ...(info.error ? { error: info.error } : {}),
        });
      } else {
        reject(err);
      }
    };

    const onAbort = () => {
      stop({
        code: 1000,
        reason: "aborted",
        error: new BotError("authority/unavailable", "bot connection aborted"),
      });
    };

    const hsTimer = setTimeout(() => {
      stop({
        code: 1008,
        reason: "handshake-timeout",
        error: checkLiveAccess() ?? new BotNetworkError("timeout", "bot handshake timed out"),
      });
    }, handshakeTimeoutMs);

    const isCurrent = () => !options.signal?.aborted && options.isCurrent();

    const checkLiveAccess = (): BotError | null => {
      if (!isCurrent()) return new BotError("authority/unavailable", "bot connection generation stale");
      const sample = options.time();
      if (!checkPlatformTime(sample).ok) return new BotError("authority/unavailable", "trusted clock unavailable");
      if (sample.now >= validUntil) return new BotError("auth/expired", "bot lease or policy expired");
      return null;
    };

    const scheduleHeartbeat = () => {
      if (heartbeatEnabled && state === "ready") {
        heartbeatTimer = setTimeout(() => { void sendPing().catch(() => {}); }, heartbeatIntervalMs);
      }
    };

    const noteRoundTrip = (outcome: "pong" | "rpc", at: number) => {
      lastRoundTrip = Date.now();
      finishPing(outcome)?.resolve(at);
      scheduleHeartbeat();
    };

    // Bot nodes timestamp pong themselves. Keep a single ping in flight and allow one missed reply.
    const sendPing = (timeoutMs = 10_000, probe = false): Promise<number> => {
      if (state !== "ready" || !raw) {
        return Promise.reject(new BotError("transport/internal", "bot connection is not ready"));
      }
      if (pendingPing) {
        pendingPing.probe ||= probe;
        return pendingPing.promise;
      }
      clearTimeout(heartbeatTimer);
      let resolvePing!: (at: number) => void, rejectPing!: (error: unknown) => void;
      const promise = new Promise<number>((res, rej) => { resolvePing = res; rejectPing = rej; });
      const ping = { promise, resolve: resolvePing, reject: rejectPing, started: platformMonotonicNow(), probe };
      pendingPing = ping;
      const send = (second: boolean) => {
        if (pendingPing !== ping) return;
        const accessErr = checkLiveAccess();
        if (accessErr) return stop({ code: 1008, reason: accessErr.code, error: accessErr });
        heartbeatTimer = setTimeout(() => {
          if (pendingPing !== ping) return;
          if (!second) return send(true);
          const expired = checkLiveAccess();
          if (expired) return stop({ code: 1008, reason: expired.code, error: expired });
          const error = new BotNetworkError("timeout", "bot heartbeat ping timed out");
          finishPing("timeout")?.reject(error);
          stop({ code: 1006, reason: "ping-timeout", error });
        }, timeoutMs);
        try {
          raw!.send(encodeBotFrame({ t: "ping", at: options.time().now }));
        } catch (sendErr) {
          stop({ code: 1006, reason: "ping-send-failed", error: sendFailure(sendErr) });
        }
      };
      send(false);
      return promise;
    };

    const handleText = async (rawText: string) => {
      if (state === "closed") return;
      if (!isCurrent()) {
        stop({ code: 1000, reason: "generation-stale", error: new BotError("authority/unavailable", "generation stale") });
        return;
      }

      let frame: ReturnType<typeof parseBotServerFrame>;
      try {
        frame = parseBotServerFrame(rawText, maxFrameBytes);
      } catch (err) {
        const botErr = err instanceof BotError ? err : new BotError("protocol/bad-frame", "invalid bot server frame");
        stop({ code: 1008, reason: botErr.code, error: botErr });
        return;
      }

      if (state === "offered") {
        if (frame.t === "bot/rejected") {
          stop({ code: 1008, reason: frame.code, error: new BotError(frame.code, frame.message) });
          return;
        }
        if (frame.t !== "bot/challenge") {
          stop({ code: 1008, reason: "protocol/incompatible", error: new BotError("protocol/incompatible", "expected bot/challenge") });
          return;
        }
        state = "signing";
        const verified = verifyBotNodeProof(frame.proof, {
          binding,
          offer,
          time: options.time(),
          verify,
          sha256Hex,
        });
        if (!verified.ok) {
          stop({ code: 1008, reason: verified.error, error: new BotError(verified.error, "node proof verification failed") });
          return;
        }

        const appChallenge = {
          ...verified.value.payload.challenge,
          audience: { kind: "bot-node" as const, nodeId: binding.nodeId },
        };
        const unsignedAppProof = {
          schemaVersion: 1 as const,
          purpose: "app-proof" as const,
          issuer: binding.deviceId,
          audience: { kind: "bot-node" as const, nodeId: binding.nodeId },
          kid: binding.deviceKeyFingerprint,
          payload: {
            schemaVersion: 1 as const,
            challenge: appChallenge,
            keyFingerprint: binding.deviceKeyFingerprint,
          },
        };
        let signature: string;
        try {
          signature = await options.crypto.signText(fromUtf8(botSigningBytes(unsignedAppProof)));
        } catch {
          stop({ code: 1008, reason: "auth/invalid", error: new BotError("auth/invalid", "device signing failed") });
          return;
        }
        if (state !== "signing" || !isCurrent()) {
          stop({ code: 1000, reason: "generation-stale", error: new BotError("authority/unavailable", "stale during signing") });
          return;
        }
        const accessErr = checkLiveAccess();
        if (accessErr) return stop({ code: 1008, reason: accessErr.code, error: accessErr });
        const hello: BotHelloFrame = {
          t: "bot/hello",
          proof: { ...unsignedAppProof, signature },
        };
        state = "hello";
        try {
          raw?.send(encodeBotFrame(hello));
        } catch (err) {
          stop({
            code: 1006,
            reason: "send-hello-failed",
            error: sendFailure(err),
          });
        }
        return;
      }

      if (state === "hello") {
        if (frame.t === "bot/rejected") {
          stop({ code: 1008, reason: frame.code, error: new BotError(frame.code, frame.message) });
          return;
        }
        if (frame.t !== "bot/accepted") {
          stop({ code: 1008, reason: "protocol/incompatible", error: new BotError("protocol/incompatible", "expected bot/accepted") });
          return;
        }
        const ctx = frame.context;
        if (
          ctx.nodeId !== binding.nodeId ||
          ctx.botId !== binding.botId ||
          ctx.accountId !== binding.accountId ||
          ctx.registrationId !== binding.registrationId ||
          ctx.deviceId !== binding.deviceId ||
          ctx.leaseId !== binding.leaseId ||
          ctx.bindingId !== binding.bindingId ||
          (shared && ctx.threadId !== `group:${shared.groupId}`) ||
          !botAuthEpochsEqual(ctx.authEpoch, lease.payload.authEpoch)
        ) {
          stop({ code: 1008, reason: "auth/invalid", error: new BotError("auth/invalid", "accepted context scope mismatch") });
          return;
        }
        validUntil = Math.min(validUntil, ctx.leaseExpiresAt, ctx.policyExpiresAt);
        maxFrameBytes = Math.min(BOT_DEFAULT_LIMITS.maxFrameBytes, ctx.limits.maxFrameBytes);
        const accessErr = checkLiveAccess();
        if (accessErr) {
          stop({ code: 1008, reason: accessErr.code, error: accessErr });
          return;
        }
        acceptsGroupPushes = (options.groups === true || Boolean(shared)) && ctx.groups?.enabled === true && ctx.negotiatedCaps.includes(BOT_CAP_GROUPS);
        acceptsCoordChanges = !shared && ctx.coordView === true && ctx.negotiatedCaps.includes(BOT_CAP_COORD_VIEW);
        const acceptsKnowledgeHub = !shared && offer.caps.includes(BOT_CAP_KNOWLEDGE_HUB) && supportsBotKnowledgeHub(ctx);
        acceptsPrivateRecords = !shared && offer.caps.includes(BOT_CAP_PRIVATE_RECORDS) && supportsBotPrivateRecords(ctx);
        const acceptsTrace = acceptsPrivateRecords && acceptsBotToolTrace(offer.caps, ctx);
        acceptsPrivateApproval = acceptsPrivateRecords && offer.caps.includes(BOT_CAP_PRIVATE_APPROVAL) && supportsBotPrivateApproval(ctx);
        const acceptsRevise = acceptsPrivateApproval && offer.caps.includes(BOT_CAP_PRIVATE_REVISE) && supportsBotPrivateRevise(ctx);
        const acceptsAutoReview = acceptsPrivateApproval && offer.caps.includes(BOT_CAP_AUTO_REVIEW) && supportsBotAutoReview(ctx);
        const acceptsReviewRouting = acceptsAutoReview && offer.caps.includes(BOT_CAP_REVIEW_ROUTING) && supportsBotReviewRouting(ctx);
        acceptsActions = acceptsPrivateRecords && offer.caps.includes(BOT_CAP_REPLY_ACTIONS) && supportsBotReplyActions(ctx);
        acceptsDispatchConfig = acceptsPrivateApproval && offer.caps.includes(BOT_CAP_DISPATCH_CONFIG) && supportsBotDispatchConfig(ctx);
        const acceptsWork = !!options.onWorkView && !ctx.managedSkillSpaceId && acceptsBotWork(offer.caps, ctx);
        const acceptsWorkViews = acceptsWork && acceptsCoordChanges && ctx.dshDispatch === true
          && ctx.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH);
        acceptsProjectRead = acceptsWork && !!ctx.gitlabConnection
          && offer.caps.includes(BOT_CAP_GITLAB_PROJECT_READ) && ctx.negotiatedCaps.includes(BOT_CAP_GITLAB_PROJECT_READ);
        acceptsConnectorAccess = !shared && offer.caps.includes(BOT_CAP_CONNECTOR_ACCESS)
          && ctx.connectorAccess === true && ctx.negotiatedCaps.includes(BOT_CAP_CONNECTOR_ACCESS);
        if (shared && (!acceptsGroupPushes || ctx.multiUserGroups !== true || !ctx.negotiatedCaps.includes(BOT_CAP_MULTI_USER_GROUPS))) {
          stop({ code: 1008, reason: "groups-unsupported", error: new BotError("capability/unavailable") });
          return;
        }
        state = "ready";
        clearTimeout(hsTimer);
        lastRoundTrip = Date.now();
        scheduleHeartbeat();

        const invokeRpc = <M extends BotRpcMethod>(
          method: M,
          args: BotRpcArgsMap[M],
          rpcOptions?: { signal?: AbortSignal; timeoutMs?: number },
        ): Promise<unknown> => {
          if (state !== "ready" || !raw) {
            return Promise.reject(new BotError("transport/internal", "bot connection is closed"));
          }
          const err = checkLiveAccess();
          if (err) {
            stop({ code: 1008, reason: err.code, error: err });
            return Promise.reject(err);
          }
          if (rpcOptions?.signal?.aborted) {
            return Promise.reject(new BotError("turn/cancelled", "rpc aborted"));
          }
          const work = method === 'bot/work/lookup' ? parseBotWorkLookupArgs(args) : undefined;
          const entry = method === 'bot/work/entry' ? parseBotWorkEntryArgs(args) : undefined;
          if (method === 'bot/gitlab/connection' && 'action' in args && (args.action === 'get_project_scope' || args.action === 'set_project_scope')) {
            if (!acceptsProjectRead) return Promise.reject(new BotError('capability/unavailable'));
            try { parseBotRpcArgs(method, args); } catch (error) { return Promise.reject(error); }
          }
          if (method === 'bot/work/entry') {
            if (!acceptsWorkViews || !offer.caps.includes(BOT_CAP_WORK_ENTRY)
              || !ctx.negotiatedCaps.includes(BOT_CAP_WORK_ENTRY)) return Promise.reject(new BotError('capability/unavailable'));
            if (!entry || !isOwnedBotThreadId(entry.threadId, ctx.botId, ctx.accountId)) return Promise.reject(new BotError('protocol/args-invalid'));
            if (entry.threadId !== workThread || ![...workRequests.values()].some(r => r.threadId === entry.threadId && r.ref === entry.viewRef)) {
              return Promise.reject(new BotError('turn/cancelled'));
            }
          }
          const workTurn = method === 'bot/turn/send' && Object.hasOwn(args, 'workContext');
          if (method === 'bot/work/lookup' || workTurn) {
            if (!acceptsWork || (method === 'bot/work/lookup' && (!acceptsWorkViews || !acceptsBotWork(offer.caps, ctx, work?.query.scope)))) {
              return Promise.reject(new BotError('capability/unavailable'));
            }
            if (work === null) return Promise.reject(new BotError('protocol/args-invalid'));
            try { parseBotRpcArgs(method, args); } catch (error) { return Promise.reject(error); }
            if (!('threadId' in args) || !args.threadId || !isOwnedBotThreadId(args.threadId, ctx.botId, ctx.accountId)) {
              return Promise.reject(new BotError('permission/denied'));
            }
            if (!acceptsWorkViews && 'workContext' in args && args.workContext && Object.hasOwn(args.workContext, 'viewRef')) {
              return Promise.reject(new BotError('capability/unavailable'));
            }
          }
          if (options.onWorkView && (work || method === 'bot/history' || method === 'bot/turn/send') && 'threadId' in args
            && typeof args.threadId === 'string' && args.threadId !== workThread) {
            workThread = args.threadId; workGeneration++; workRequests.clear();
          }
          const generation = workGeneration;
          if (workTurn && acceptsWorkViews
            && 'requestId' in args && typeof args.requestId === 'string' && 'threadId' in args && typeof args.threadId === 'string') {
            if (workRequests.size >= 32) workRequests.delete(workRequests.keys().next().value!);
            workRequests.set(args.requestId, { threadId: args.threadId, seq: 0 });
          }
          let privateRequest: { method: BotPrivateMethod; args: BotPrivateRpcArgsMap[BotPrivateMethod] } | undefined;
          let dispatchConfigRequest: { method: BotDispatchConfigMethod; args: BotDispatchConfigRpcArgsMap[BotDispatchConfigMethod] } | undefined;
          let dispatchLookupRequest = false;
          let settingsPatch: BotComputerSettingsSetArgs | null = null;
          if (method === "bot/computer/settings/set") {
            settingsPatch = parseBotComputerSettingsSetArgs(args);
            if (!settingsPatch) return Promise.reject(new BotError("protocol/args-invalid"));
            const { autoReview } = settingsPatch;
            if (autoReview && (!acceptsAutoReview || (autoReview.route && !acceptsReviewRouting))) {
              return Promise.reject(new BotError("capability/unavailable"));
            }
            if (acceptsReviewRouting && autoReview?.mode === "smart" && !autoReview.route) {
              return Promise.reject(new BotError("protocol/args-invalid"));
            }
          }
          const trace = method === "bot/private/toolTrace" ? parseBotToolTraceArgs(args) : undefined;
          if (method === "bot/private/toolTrace") {
            if (!acceptsTrace) return Promise.reject(new BotError("capability/unavailable"));
            if (!trace) return Promise.reject(new BotError("protocol/args-invalid"));
            if (!isOwnedBotThreadId(trace.threadId, ctx.botId, ctx.accountId)) return Promise.reject(new BotError("permission/denied"));
          } else if (isBotDispatchConfigMethod(method)) {
            if (!acceptsDispatchConfig || shared) return Promise.reject(new BotError("capability/unavailable"));
            const parsed = parseBotDispatchConfigRpcArgs(method, args);
            if (!parsed) return Promise.reject(new BotError("protocol/args-invalid"));
            if ((isBotDispatchPlanMethod(method) || (method === "bot/dispatch/revise" && "instruction" in parsed))
              && (!offer.caps.includes(BOT_CAP_DISPATCH_PLAN) || !supportsBotDispatchPlan(ctx))) return Promise.reject(new BotError("capability/unavailable"));
            dispatchConfigRequest = { method, args: parsed };
          } else if (method === "bot/private/lookup" && args && typeof args === "object" && "namespace" in args
            && (BOT_DISPATCH_LOOKUP_NAMESPACES as readonly string[]).includes(String(args.namespace))) {
            if (!acceptsDispatchConfig || shared) return Promise.reject(new BotError("capability/unavailable"));
            if (!parseBotDispatchLookupArgs(args)) return Promise.reject(new BotError("protocol/args-invalid"));
            dispatchLookupRequest = true;
          } else if (isBotPrivateMethod(method)) {
            if (method === "bot/private/revise" && !acceptsRevise) {
              return Promise.reject(new BotError("capability/unavailable"));
            }
            if (method === "bot/private/trust" && (!acceptsAutoReview || ("action" in args && args.action === "grant" && ctx.autoReview !== "enforce"))) {
              return Promise.reject(new BotError("capability/unavailable"));
            }
            const read = method === "bot/private/records" || method === "bot/private/retryRead";
            const action = method === "bot/action/list" || method === "bot/action/invoke"
              || (method === "bot/private/lookup" && "namespace" in args && args.namespace === "action");
            if (!(action ? acceptsActions : read ? acceptsPrivateRecords : acceptsPrivateApproval)) return Promise.reject(new BotError("capability/unavailable"));
            const parsed = parseBotPrivateRpcArgs(method, args);
            if (!parsed) return Promise.reject(new BotError("protocol/args-invalid"));
            if ("filter" in parsed && parsed.filter === "pending" && !acceptsPrivateApproval) {
              return Promise.reject(new BotError("capability/unavailable"));
            }
            privateRequest = { method, args: parsed };
          }
          if (!dispatchConfigRequest && isBotCoordMethod(method)) {
            if (method === "bot/coord/follow" && (!ctx.chatFollow || !offer.caps.includes(BOT_CAP_CHAT_FOLLOW)
              || !ctx.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW))) return Promise.reject(new BotError("capability/unavailable"));
            const supported = method.startsWith("bot/dispatch/") ? ctx.pendingDispatch && ctx.negotiatedCaps.includes(BOT_CAP_PENDING_DISPATCH)
              : (method === "bot/coord/plan" || method === "bot/coord/hold" || method === "bot/coord/cancel")
                ? ctx.coordPlan === true && ctx.negotiatedCaps.includes(BOT_CAP_COORD_PLAN) && acceptsCoordChanges
                : acceptsCoordChanges;
            if (!supported || shared || !ctx.dshDispatch) return Promise.reject(new BotError("capability/unavailable"));
            const parsed = parseBotCoordRpcArgs(method,args);
            if (!parsed) return Promise.reject(new BotError("protocol/args-invalid"));
            if ((method === "bot/coord/topic" || "across" in parsed)
              && (!ctx.coordTopics || !ctx.threadsSummary || !ctx.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS))) {
              return Promise.reject(new BotError("capability/unavailable"));
            }
          }
          if (isBotRouteRpcMethod(method)) {
            if (!supportsBotRouteOptions(ctx)) return Promise.reject(new BotError("capability/unavailable"));
            if (!parseBotRouteRpcArgs(method, args)) return Promise.reject(new BotError("protocol/args-invalid"));
          }
          if (isBotKnowledgeHubRpcMethod(method)) {
            if (!acceptsKnowledgeHub) return Promise.reject(new BotError("capability/unavailable"));
            if (!parseBotKnowledgeRpcArgs(method, args)) return Promise.reject(new BotError("protocol/args-invalid"));
          }
          if (shared && (!SHARED_GROUP_RPCS.has(method) || !("groupId" in args) || args.groupId !== shared.groupId
            || (method === "bot/group/update" && ("title" in args || "botIds" in args)))) {
            return Promise.reject(new BotError("permission/denied"));
          }
          const id = `r_${++reqCounter}`;
          const reqFrame: BotReqFrame<M> = { t: "req", id, method, args: trace ?? dispatchConfigRequest?.args ?? privateRequest?.args ?? settingsPatch ?? args } as BotReqFrame<M>;
          const encoded = encodeBotFrame(reqFrame);
          if ((trace || privateRequest || isBotKnowledgeHubRpcMethod(method)) && utf8(encoded).length > maxFrameBytes) return Promise.reject(new BotError("transport/frame-too-large"));
          return new Promise((resRpc, rejRpc) => {
            const timeoutMs = rpcOptions?.timeoutMs ?? defaultRpcTimeoutMs;
            const onRpcAbort = () => {
              const pending = pendingRpcs.get(id);
              if (!pending) return;
              clearTimeout(pending.timer);
              pendingRpcs.delete(id);
              rejRpc(new BotError("turn/cancelled", "rpc aborted"));
            };
            const timer = setTimeout(() => {
              const pending = pendingRpcs.get(id);
              if (!pending) return;
              pending.cleanupAbort?.();
              pendingRpcs.delete(id);
              rejRpc(new BotError("transport/idle-timeout", `bot rpc ${method} timed out`));
            }, timeoutMs);
            rpcOptions?.signal?.addEventListener("abort", onRpcAbort, { once: true });
            pendingRpcs.set(id, {
              resolve: trace ? value => {
                const result = parseBotToolTraceResult(value);
                if (result) resRpc(result);
                else rejRpc(new BotError("protocol/bad-frame"));
              } : entry ? value => {
                if (generation !== workGeneration) { rejRpc(new BotError('turn/cancelled')); return; }
                const result = parseBotWorkEntryResult(value);
                if (result) resRpc(result);
                else rejRpc(new BotError('protocol/bad-frame'));
              } : work ? value => {
                if (generation !== workGeneration) { rejRpc(new BotError('turn/cancelled')); return; }
                const result = parseBotWorkLookupResult(value);
                if (!result || result.requestId !== work.requestId || result.outcome !== 'needs_context' && result.threadId !== work.threadId) {
                  rejRpc(new BotError('protocol/bad-frame')); return;
                }
                if (workRequests.size >= 32) workRequests.delete(workRequests.keys().next().value!);
                if (result.outcome !== 'needs_context') workRequests.set(result.requestId,
                  { threadId: result.threadId, seq: 1, ref: result.viewRef, final: result.phase === 'final' });
                resRpc(result);
              } : method === "bot/computer/settings/get" || method === "bot/computer/settings/set" ? value => {
                const result = parseBotComputerSettings(value);
                if (!result || (result.localReviewState !== undefined) !== acceptsReviewRouting
                  || (result.autoReview?.route && !acceptsReviewRouting) || (result.autoReview && !acceptsAutoReview)) {
                  rejRpc(new BotError("protocol/bad-frame", "invalid computer settings response"));
                } else resRpc(result);
              } : dispatchConfigRequest ? value => {
                const result = parseBotDispatchConfigResult(dispatchConfigRequest.method, value);
                const request = dispatchConfigRequest.args;
                if (result && (("turnId" in result && ("turnId" in request ? request.turnId !== result.turnId
                  : !("previewId" in request) || result.items.length > 0 && !result.items.some(item => item.previewId === request.previewId)))
                  || ("preview" in result && "previewId" in request && request.previewId !== result.preview.previewId))) {
                  rejRpc(new BotError("protocol/bad-frame", "dispatch response does not match the request"));
                  return;
                }
                if (result) resRpc(result);
                else rejRpc(new BotError("protocol/bad-frame", "invalid dispatch config response"));
              } : dispatchLookupRequest ? value => {
                const result = parseBotDispatchLookupResult(value);
                if (result) resRpc(result);
                else rejRpc(new BotError("protocol/bad-frame", "invalid dispatch lookup response"));
              } : privateRequest ? value => {
                const result = privateResponse(privateRequest.method, privateRequest.args, value, acceptsPrivateApproval, acceptsDispatchConfig, acceptsReviewRouting, acceptsRevise);
                if (result) resRpc(result);
                else rejRpc(new BotError("protocol/bad-frame", "invalid private response"));
              } : resRpc,
              reject: rejRpc,
              timer,
              cleanupAbort: rpcOptions?.signal
                ? () => rpcOptions.signal?.removeEventListener("abort", onRpcAbort)
                : undefined,
            });
            try {
              raw!.send(encoded);
            } catch (sendErr) {
              const pending = pendingRpcs.get(id);
              if (pending) {
                clearTimeout(pending.timer);
                pending.cleanupAbort?.();
                pendingRpcs.delete(id);
              }
              const botErr = sendFailure(sendErr);
              rejRpc(botErr);
              stop({ code: 1006, reason: "send-failed", error: botErr });
            }
          });
        };

        const handle: BotConnectionHandle = {
          context: ctx,
          offeredCaps: [...offer.caps],
          binding,
          generation: options.generation,
          isOpen: () => state === "ready",
          get probeTailnetPath() { return state === "ready" && !checkLiveAccess() ? raw?.probeTailnetPath : undefined; },
          setHeartbeatEnabled(enabled) {
            if (state !== "ready" || heartbeatIntervalMs <= 0 || heartbeatEnabled === enabled) return;
            heartbeatEnabled = enabled;
            if (enabled) scheduleHeartbeat();
            else finishPing("cancelled")?.reject(new BotError("authority/unavailable", "heartbeat paused"));
          },
          probeIfIdle(force = false) {
            const idle = Date.now() - lastRoundTrip;
            if (!heartbeatEnabled || (!force && idle >= 0 && idle < PROBE_TIMEOUT_MS)) return;
            void sendPing(PROBE_TIMEOUT_MS, true).catch(() => {});
          },
          rpc: invokeRpc,
          async computerStatus(rpcOptions) {
            const rawRes = await invokeRpc("bot/computer/status", {}, rpcOptions);
            const parsed = parseBotComputerStatusResult(rawRes);
            if (!parsed) throw new BotError("protocol/bad-frame", "invalid bot/computer/status response");
            return parsed;
          },
          async openComputerStream(rpcOptions) {
            const rawRes = await invokeRpc("bot/computer/stream/open", {}, rpcOptions);
            const parsed = parseBotComputerStreamOpenResult(rawRes);
            if (!parsed) throw new BotError("protocol/bad-frame", "invalid bot/computer/stream/open response");
            return parsed;
          },
          async closeComputerStream(sessionId, rpcOptions) {
            if (!isBotComputerSessionId(sessionId)) {
              throw new BotError("protocol/args-invalid", "invalid computer stream sessionId");
            }
            const rawRes = await invokeRpc("bot/computer/stream/close", { sessionId }, rpcOptions);
            const parsed = parseBotComputerStreamCloseResult(rawRes);
            if (!parsed) throw new BotError("protocol/bad-frame", "invalid bot/computer/stream/close response");
            return parsed;
          },
          async controlComputer(action, rpcOptions) {
            if (!isBotComputerControlAction(action)) {
              throw new BotError("protocol/args-invalid", "invalid computer control action");
            }
            const rawRes = await invokeRpc("bot/computer/control", { action }, rpcOptions);
            const parsed = parseBotComputerControlResult(rawRes);
            if (!parsed) throw new BotError("protocol/bad-frame", "invalid bot/computer/control response");
            return parsed;
          },
          getComputerSettings: rpcOptions => invokeRpc("bot/computer/settings/get", {}, rpcOptions) as Promise<BotComputerSettings>,
          setComputerSettings: (patch, rpcOptions) => invokeRpc("bot/computer/settings/set", patch, rpcOptions) as Promise<BotComputerSettings>,
          ping: sendPing,
          close(code = 1000, reason = "client-close") {
            stop({ code, reason });
          },
        };
        resolve(handle);
        return;
      }

      if (state !== "ready") return;

      // Active authenticated frames
      const accessErr = checkLiveAccess();
      if (accessErr) {
        stop({ code: 1008, reason: accessErr.code, error: accessErr });
        return;
      }

      switch (frame.t) {
        case "res": {
          const entry = pendingRpcs.get(frame.id);
          if (!entry) return;
          noteRoundTrip("rpc", options.time().now);
          clearTimeout(entry.timer);
          entry.cleanupAbort?.();
          pendingRpcs.delete(frame.id);
          if (frame.ok) entry.resolve(frame.value);
          else entry.reject(new BotError(frame.error.code, frame.error.message, frame.error.details));
          return;
        }
        case "pong": {
          if (pendingPing) noteRoundTrip("pong", frame.at);
          return;
        }
        case "bye": {
          stop({ code: frame.code, reason: frame.reason ?? "peer-bye", error: peerCloseError(frame.code, frame.reason ?? "") });
          return;
        }
        case "error": {
          if (!frame.error.retryable || frame.error.code === "transport/idle-timeout") {
            const error = frame.error.code === "transport/idle-timeout" ? new BotNetworkError("timeout", frame.error.message)
              : new BotError(frame.error.code, frame.error.message, frame.error.details);
            stop({ code: 1008, reason: frame.error.code, error });
          }
          return;
        }
        case "bot/access/revoked": {
          try { options.onRevoked?.(frame); } catch { /* observer */ }
          try { options.onPush(frame); } catch { /* observer */ }
          stop({
            code: 1008,
            reason: `revoked:${frame.reason}`,
            revoked: frame,
            error: new BotError("permission/denied", `bot access revoked: ${frame.reason}`),
          });
          return;
        }
        case "bot/group/message/created":
        case "bot/group/chain/started":
        case "bot/group/chain/terminal":
        case "bot/group/turn/started":
        case "bot/group/turn/delta":
        case "bot/group/turn/terminal":
        case "bot/group/tool/progress":
        case "bot/group/confirm/request":
        case "bot/group/confirm/closed":
        case "bot/group/changed": {
          if (acceptsGroupPushes && (!shared || (frame.groupId === shared.groupId
            && frame.t !== "bot/group/confirm/request" && frame.t !== "bot/group/confirm/closed"))) options.onPush(frame);
          return;
        }
        case 'bot/gitlab/project-changed':
          if (acceptsProjectRead) options.onPush(frame);
          return;
        case "bot/connector/changed":
          if (acceptsConnectorAccess) options.onPush(frame);
          return;
        case 'bot/work/view': {
          const owner = workRequests.get(frame.requestId);
          if (!owner || owner.threadId !== frame.threadId || owner.seq + 1 !== frame.seq) return;
          if (frame.phase === 'clear') workRequests.delete(frame.requestId);
          else {
            if (owner.final || owner.ref && owner.ref !== frame.viewRef) return;
            owner.seq = frame.seq; owner.ref = frame.viewRef; owner.final = frame.phase === 'final';
          }
          try { options.onWorkView?.(frame); } catch { /* Dedicated observer only. */ }
          return;
        }
        case "bot/coord/changed":
          if (acceptsCoordChanges) options.onPush(frame);
          return;
        case "bot/private/changed":
          if (frame.kind === "task" || frame.kind === "preview" ? acceptsDispatchConfig : frame.kind === "action" ? acceptsActions : frame.kind === "operation" ? acceptsPrivateRecords : acceptsPrivateApproval) options.onPush(frame);
          return;
        case "bot/turn/started":
        case "bot/turn/delta":
        case "bot/tool/progress":
        case "bot/confirm/request":
        case "bot/confirm/closed":
        case "bot/turn/terminal":
        case "bot/computer/state": {
          if (!shared) options.onPush(frame);
          return;
        }
        default:
          return;
      }
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (!isCurrent()) {
      onAbort();
      return;
    }

    const socketHandlers = {
      onOpen: () => queueMicrotask(() => {
        if (state !== "connecting") return;
        const accessErr = checkLiveAccess();
        if (accessErr) return stop({ code: 1008, reason: accessErr.code, error: accessErr });
        try {
          state = "offered";
          raw?.send(encodeBotFrame(offer));
        } catch (err) {
          stop({
            code: 1006,
            reason: "send-offer-failed",
            error: sendFailure(err),
          });
        }
      }),
      onText: (text: string) => {
        void handleText(text).catch(err => {
          stop({
            code: 1006,
            reason: "frame-handler-error",
            error: err instanceof BotError ? err : new BotError("transport/internal", String(err)),
          });
        });
      },
      onError: (message: string, nativeCode?: string, upgrade?: { httpStatus?: number }) => {
        if (nativeCode === "generation-stale" || nativeCode === "ERR_REQUEST_CANCELLED") return onAbort();
        const error = nativeCode === "ERR_BOT_UNAVAILABLE" ? new BotNetworkError("unavailable", "Bot 节点暂时不可用")
          : isBotNetworkError(message, nativeCode, upgrade) ? new BotNetworkError("network", message)
          : new BotError(nativeCode === "frame-too-large" ? "transport/frame-too-large" : "protocol/incompatible", message);
        stop({
          code: 1006,
          reason: nativeCode ?? "socket-error",
          error,
        });
      },
      onClose: (code: number, reason: string) => {
        stop({
          code,
          reason: reason || "socket-closed",
          closePeer: false,
          error: peerCloseError(code, reason),
        });
      },
    };

    try {
      raw = openBotSocket({ ...options, binding, isCurrent }, socketHandlers);
      if (!isCurrent()) onAbort();
    } catch (err) {
      stop({
        code: 1006,
        reason: "open-failed",
        error: err instanceof BotError ? err : new BotError("transport/internal", err instanceof Error ? err.message : String(err)),
      });
    }
  });
}
