import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  BOT_CAP_ATTACHMENTS, BOT_CAP_CHAT_FEATURES, BOT_CAP_DSH_DISPATCH, BOT_CAP_GROUPS, BOT_CAP_MEMORY, BOT_DEFAULT_LIMITS,
  BOT_ERROR_CODES, BOT_GROUP_MAX_ATTACHMENTS, BOT_GROUP_MAX_CHAIN_REPLIES, BotError, b64urlEncode, checkBotGroupAttachmentRef, isBotGroupId,
  isBotSharedGroupBotIds, isBotSharedGroupInviteToken, isBotSharedGroupTitle, makeBotGroupPushEventId, sameBotSharedGroupScope, BOT_SHARED_GROUP_ANCHOR,
  type BotSharedGroupInvitesResponse, type BotSharedGroupScope, type BotSharedGroupView,
  parseBotDshConnectionView, parseBotGroupRpcArgs, parseBotGroupRpcResult, parseBotMemoryDeleteResponse, parseBotMemoryUpsertResponse,
  type AppBotDirectoryItem, type BotAccessRevokedReason, type BotAttachmentRef, type BotConfirmDecision, type BotDshDispatchReceipt,
  type BotGroupCreateArgs, type BotGroupDetail, type BotGroupMessage, type BotGroupRoutingMode, type BotGroupRpcArgsMap, type BotGroupRpcMethod,
  type BotGroupRpcResultMap, type BotGroupSummary, type BotGroupUpdateArgs, type BotGroupsContext,
  type BotMemoryChangeEvent, type BotPersonalItem, type BotPushFrame,
} from "@dsh-mobile/protocol";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import { platformElapsedMs, platformMonotonicNow } from "../contracts/platform-diagnostics.ts";
import { encodeBase64 } from "../preview/model.ts";
import { BotNetworkError, connectBotSession, supportsGroupSenderName, type BotConnectSessionOptions, type BotConnectionHandle } from "../transport/bot-connection.ts";
import type { DefaultNetworkState } from "../native/default-network.ts";
import { BOT_RECONNECT_DELAYS_MS, BOT_STABLE_CONNECTION_MS, botCloseReason, botDialError,
  emitBotConnectionEvent, observeBotDial } from "./bot-reconnect.ts";
import { botCacheOwnerKey, type BotCacheRegistration } from "./bot-cache.ts";
import { botDshApprovalTarget, isBotDshTool, isBotDshWriteTool } from "./bot-dsh-view.ts";
import { groupMemberGrants, sameGroupGrants } from "./bot-group-cache.ts";
import { applyGroupFrame, mergeGroupMessages, type GroupChainFrame, type GroupTranscript } from "./bot-group-transcript.ts";
export type { GroupActiveChain, GroupActiveTurn, GroupToolActivity } from "./bot-group-transcript.ts";
import type { SharedBotGroupInviteAction, SharedBotGroupWrite } from "../agent/platform-account.ts";
import type { PlatformAccountFailure } from "../agent/platform-account-wire.ts";
import type { BotGroupNotificationSignalEvent, BotStoreOptions } from "./bot-store.ts";

const GROUP_HISTORY_LIMIT = 30;
const GROUP_HOME_REFRESH_MS = 20_000;

export interface BotGroupTarget { readonly nodeId: string; readonly groupId: string; readonly shared?: true }
export interface BotSharedGroupNode {
  readonly nodeId: string;
  readonly label: string;
  readonly candidates: readonly BotPersonalItem[];
}
export interface BotGroupNode {
  readonly nodeId: string;
  readonly label: string;
  readonly candidates: readonly BotPersonalItem[];
  readonly limits: BotGroupsContext;
}

interface GroupAnchor {
  readonly nodeId: string;
  readonly botId: string;
  readonly label: string;
  readonly grantEpoch: number;
  readonly online: boolean;
}

interface PendingSend { readonly requestId: string; readonly status: "sending" | "unknown" }

/** Personal-group uploads go through the anchor Bot connection, which then owns the files for the chain. */
export interface GroupAttachmentPolicy {
  readonly mimeTypes: readonly string[];
  readonly maxBytes: number;
  readonly chunkBytes: number;
}

export interface GroupReplySettings {
  readonly routingMode: BotGroupRoutingMode;
  readonly maxChainReplies: number;
}

interface PendingReplySettings extends GroupReplySettings {
  readonly scope: number;
  readonly target: BotGroupTarget;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly settle: (applied: boolean) => void;
}

/** Waits for the new collaboration group's connection before applying creation-time reply settings. */
const REPLY_SETTINGS_TIMEOUT_MS = 60_000;

export interface ActiveBotGroup extends BotGroupTarget, GroupTranscript {
  readonly contentGeneration: number;
  readonly state: "connecting" | "online" | "offline" | "unavailable";
  readonly summary: BotGroupSummary | null;
  readonly sharedView?: BotSharedGroupView | null;
  readonly sharedRole?: "owner" | "member" | null;
  readonly accountId?: string;
  readonly retired?: true;
  readonly limits: BotGroupsContext | null;
  readonly nextCursor: string | null;
  readonly loadingHistory: boolean;
  readonly pending: PendingSend | null;
  readonly cancelling: boolean;
  readonly confirming: string | null;
  readonly error: string | null;
  readonly notice: string | null;
  /** Personal groups only: the Bot whose connection carries this route, its uploads and memory RPCs. */
  readonly anchorBot?: { readonly botId: string; readonly displayName: string } | null;
  readonly attachmentPolicy?: GroupAttachmentPolicy | null;
  readonly memoryEnabled?: boolean;
  readonly undoneMemoryEventIds?: readonly string[];
  readonly dshAccess?: ReadonlyMap<string, { grantEpoch: number; expires: number; hosts: ReadonlySet<string> }>;
}

export interface BotGroupsSnapshot {
  readonly scope: number | null;
  readonly nodes: readonly BotGroupNode[];
  readonly groups: readonly BotGroupSummary[];
  readonly sharedGroups: readonly BotSharedGroupView[];
  readonly sharedNodes: readonly BotSharedGroupNode[];
  readonly canCreateShared: boolean;
  readonly canJoinShared: boolean;
  readonly refreshingShared: boolean;
  readonly sharedError: string | null;
  readonly refreshing: boolean;
  readonly directoryError: string | null;
  readonly active: ActiveBotGroup | null;
}

export const EMPTY_BOT_GROUPS: BotGroupsSnapshot = {
  scope: null, nodes: [], groups: [], refreshing: false, directoryError: null, active: null,
  sharedGroups: [], sharedNodes: [], canCreateShared: false, canJoinShared: false, refreshingShared: false, sharedError: null,
};

type GroupSocketHooks = Pick<BotConnectSessionOptions, "onClosed" | "onRoute" | "onProbe">;

interface GroupRoute extends BotGroupTarget {
  abort: AbortController | null;
  conn: BotConnectionHandle | null;
  anchor: GroupAnchor | null;
  cachedPreview: boolean;
  reload: number;
  revision: number;
  frames: GroupChainFrame[] | null;
  retry: number | null;
  retryKind?: BotNetworkError["kind"];
  timer: ReturnType<typeof setTimeout> | null;
  /** Attachment refs committed on the current anchor connection; reset with the socket. */
  uploads: Map<string, BotAttachmentRef>;
  dshReads: Map<string, AbortController>;
}

export function groupErrorMessage(error: unknown): string {
  if (!(error instanceof BotError)) return "暂时无法连接群聊，请重试。";
  switch (error.code) {
    case "capability/unavailable": return "此节点暂未开放 Bot 群聊。";
    case "group/busy": return "群聊正在回复，请等候或停止当前回复。";
    case "group/conflict": return "群聊设置已更新。请读取最新设置后再保存。";
    case "group/invite-invalid": return "邀请码无效、已过期或已用完。";
    case "group/owner-must-dissolve": return "群主可以解散协作群。";
    case "group/limit-exceeded": return "已达到此节点的群聊或成员上限。";
    case "group/member-invalid": return "所选 Bot 已失效或不属于同一节点，请重新选择。";
    case "group/not-found": return "此群聊已删除或无法访问。";
    case "group/forbidden":
    case "permission/denied": return "当前账号无法访问此群聊。";
    case "turn/quota-exceeded": return "今日 Bot 交互额度已用完。";
    case "turn/model-not-allowed": return "当前 Bot 无法使用所选模型，请在 Bot 会话里检查模型设置。";
    case "memory/secret-rejected": return "记忆似乎包含凭据或密钥，请移除后再保存。";
    case "memory/locked": return "请先解锁这条记忆。";
    case "memory/limit-exceeded": return "已达到群聊记忆上限。";
    case "memory/not-found": return "这条记忆已删除。";
    case "attachment/expired":
    case "attachment/not-found": return "附件已失效，请移除后重新添加。";
    case "attachment/too-large": return "附件超出大小限制。";
    case "attachment/mime-not-allowed": return "当前 Bot 无法读取此附件格式。";
    case "attachment/quota-exceeded": return "附件存储空间已满。";
    case "turn/cancelled": return "已取消。";
    case "confirm/expired": return "这张确认卡片已过期。";
    case "protocol/args-invalid": return "请检查输入内容后重试。";
    default: return "暂时无法完成群聊操作，请重试。";
  }
}

function inaccessible(error: unknown): boolean {
  return error instanceof BotError && ["group/not-found", "group/forbidden", "permission/denied", "capability/unavailable"].includes(error.code);
}

function anchorWasRevoked(reason: BotAccessRevokedReason): boolean {
  return reason !== "lease_expired" && reason !== "policy_expired" && reason !== "time_untrusted";
}

function nodeWideRevocation(reason: BotAccessRevokedReason | undefined): boolean {
  return reason === "account_disabled" || reason === "registration_revoked" || reason === "login_revoked" || reason === "node_revoked";
}

const NO_ANCHOR_OFFLINE_MESSAGE = "暂无可连接的同节点 Bot，原群聊历史仍保留在节点上。添加或启用同节点 Bot 后可重新连接查看（新 Bot 不会自动加入该群）。";

function sameTarget(a: BotGroupTarget | undefined | null, b: BotGroupTarget): boolean {
  return a?.nodeId === b.nodeId && a.groupId === b.groupId && a.shared === b.shared;
}

function groupKey({ nodeId, groupId }: BotGroupTarget): string {
  return `${nodeId}:${groupId}`;
}

function gatewayGroupError(failure: PlatformAccountFailure): BotError {
  const code = BOT_ERROR_CODES.find(code => code === failure.code);
  if (code) return new BotError(code);
  if (failure.status === 409) return new BotError("group/conflict");
  if (failure.status === 404) return new BotError("group/not-found");
  if (failure.status === 403) return new BotError("permission/denied");
  if (failure.status === 400) return new BotError("protocol/args-invalid");
  return new BotError("transport/internal");
}

export function canCancelGroupChain(group: ActiveBotGroup): boolean {
  return Boolean(group.chain && (!group.shared || group.sharedRole === "owner"
    || (group.accountId && group.chain.triggerAccountId === group.accountId)));
}

/**
 * Undo goes through the route anchor's personal connection, so only account-wide memory or the anchor Bot's own
 * memory can be reverted from a group. Other speakers' memory stays with their own chats.
 */
export function canUndoGroupMemoryEvent(group: ActiveBotGroup, message: BotGroupMessage, event: BotMemoryChangeEvent): boolean {
  return !group.shared && group.state === "online" && group.memoryEnabled === true && Boolean(group.anchorBot)
    && message.senderKind === "bot" && message.groupId === group.groupId
    && Boolean(message.metadata?.memoryEvents?.some(item => item.eventId === event.eventId))
    && (event.scope === "account" || message.senderId === group.anchorBot!.botId);
}

/** Keeps the first reference per attachment and rejects collaboration sends and overflow. */
export function groupSendAttachments(group: Pick<ActiveBotGroup, "shared">, attachments: readonly BotAttachmentRef[]): readonly BotAttachmentRef[] {
  if (!attachments.length) return [];
  if (group.shared) throw new BotError("permission/denied");
  const unique = [...new Map(attachments.map(ref => [ref.attachmentId, ref])).values()];
  if (unique.length > BOT_GROUP_MAX_ATTACHMENTS) throw new BotError("protocol/args-invalid");
  return unique;
}

function summaryFor(detail: BotGroupDetail): BotGroupSummary {
  const { activeChain: _chain, ...summary } = detail;
  return summary;
}

export class BotGroupStore {
  private snapshot = EMPTY_BOT_GROUPS;
  private readonly listeners = new Set<() => void>();
  private readonly summaries = new Map<string, BotGroupSummary>();
  private readonly checkedNodes = new Map<string, BotGroupsContext>();
  private readonly blockedAnchors = new Map<string, number>();
  private readonly nodeRevisions = new Map<string, number>();
  private directory: readonly AppBotDirectoryItem[] = [];
  private personal: readonly BotPersonalItem[] = [];
  private registration: BotCacheRegistration | null = null;
  private scope = 0;
  private ownerKey: string | null = null;
  private foreground = false;
  private offline = false;
  private homeVisible = false;
  private homeTimer: ReturnType<typeof setTimeout> | null = null;
  private discovery: AbortController | null = null;
  private readonly createRequests = new Set<AbortController>();
  private route: GroupRoute | null = null;
  private pendingReply: PendingReplySettings | null = null;
  private readonly sharedGroups = new Map<string, BotSharedGroupView>();
  private readonly retiredSharedMembers = new Map<string, BotSharedGroupScope & { accountEpoch: number }>();
  private sharedDirectoryRequest: AbortController | null = null;
  private sharedWriteRequest: AbortController | null = null;
  private sharedDirectoryVersion = 0;
  private sharedTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly options: BotStoreOptions;

  constructor(options: BotStoreOptions) {
    this.options = options;
  }

  readonly getSnapshot = (): BotGroupsSnapshot => this.snapshot;

  readonly getTailnetProbe = () => {
    const active = this.snapshot.active;
    // Only the visible, hydrated route owns a probe. The handle rechecks its login, grant and lease.
    return this.foreground && !this.offline && active?.state === "online" && sameTarget(this.route, active)
      ? this.route?.conn?.probeTailnetPath : undefined;
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(patch: Partial<BotGroupsSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  private updateActive(patch: Partial<ActiveBotGroup>): void {
    if (this.snapshot.active) this.publish({ active: { ...this.snapshot.active, ...patch } });
  }

  reset(registration: BotCacheRegistration | null): void {
    this.scope++;
    this.stopDiscovery();
    this.stopSharedDirectory();
    this.sharedWriteRequest?.abort();
    this.sharedWriteRequest = null;
    this.sharedGroups.clear();
    this.retiredSharedMembers.clear();
    for (const request of this.createRequests) request.abort();
    this.createRequests.clear();
    this.dropPendingReply();
    if (this.route) this.closeRouteSocket(this.route);
    this.route = null;
    this.registration = registration;
    const owner = this.options.account.getAuthorizedSession();
    this.ownerKey = registration && owner ? botCacheOwnerKey(owner) : null;
    this.directory = [];
    this.personal = [];
    this.summaries.clear();
    this.checkedNodes.clear();
    this.blockedAnchors.clear();
    this.nodeRevisions.clear();
    this.publish({ ...EMPTY_BOT_GROUPS, scope: this.ownerKey ? this.scope : null });
    this.publishHome();
    void this.refreshSharedDirectory();
  }

  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    if (foreground) {
      void this.refreshDirectory();
      void this.refreshSharedDirectory();
      if (this.route && this.snapshot.active?.state !== "unavailable") void this.dialRoute(this.route);
    } else {
      this.stopDiscovery();
      this.stopSharedDirectory();
      this.sharedWriteRequest?.abort();
      this.sharedWriteRequest = null;
      if (this.route && this.snapshot.active?.state !== "unavailable") {
        this.closeRouteSocket(this.route);
        this.markOffline(null);
      }
    }
  }

  setNetworkState(state: DefaultNetworkState): void {
    const offline = state === "offline";
    if (offline === this.offline) {
      if (state === "online" && this.foreground) this.route?.conn?.probeIfIdle(true);
      return;
    }
    this.offline = offline;
    if (offline) {
      this.stopDiscovery();
      this.stopSharedDirectory();
    } else if (this.foreground) {
      void this.refreshDirectory();
      void this.refreshSharedDirectory();
    }
    const route = this.route;
    if (!route || this.snapshot.active?.state === "unavailable") return;
    route.conn?.setHeartbeatEnabled(!offline);
    if (offline) {
      if (route.timer) clearTimeout(route.timer);
      route.timer = null;
      if (!route.conn && route.abort) {
        this.closeRouteSocket(route);
        route.retryKind ??= "network";
        this.markOffline("手机网络不可用，等待恢复连接");
      }
    } else if (route.conn) route.conn.probeIfIdle(true);
    else if (route.retry !== null && this.foreground) {
      if (route.retryKind && route.retryKind !== "unavailable") {
        route.retry = 0;
        this.scheduleRetry(route, 0, 0);
      } else void this.dialRoute(route);
    }
  }

  setHomeVisible(visible: boolean): void {
    if (this.homeVisible === visible) return;
    this.homeVisible = visible;
    if (visible) { void this.refreshDirectory(); void this.refreshSharedDirectory(); }
    else this.stopDiscovery();
  }

  private hasDeletedPersonalBot(nodeId: string): boolean {
    return this.personal.some(bot => bot.nodeId === nodeId
      && (bot.state === "deleting" || bot.state === "deleted" || bot.state === "disabled"));
  }

  private markRetainedSummary(nodeId: string, summary: BotGroupSummary): BotGroupSummary {
    const members = summary.members.map(member => {
      const personal = this.personal.find(bot => bot.nodeId === nodeId && bot.botId === member.botId);
      if (!personal || personal.state === "deleting" || personal.state === "deleted") {
        return { ...member, status: "removed" as const, ready: false };
      }
      return { ...member, ready: personal.state === "ready" && member.status === "active" };
    });
    return { ...summary, running: false, members };
  }

  syncDirectory(directory: readonly AppBotDirectoryItem[], personal: readonly BotPersonalItem[]): void {
    if (!this.registration || !this.ownerKey || (this.directory === directory && this.personal === personal)) return;
    const previousDirectory = this.grantDirectory();
    const previousAnchors = this.anchors();
    this.directory = directory;
    this.personal = personal;
    const grants = this.grantDirectory();
    const anchors = this.anchors();
    const currentKeys = new Set(anchors.map(item => `${item.nodeId}:${item.botId}:${item.grantEpoch}`));
    const retainedNodes = new Set<string>();
    for (const nodeId of [...this.checkedNodes.keys()]) {
      if (anchors.some(anchor => anchor.nodeId === nodeId)) continue;
      this.checkedNodes.delete(nodeId);
      this.options.cache.reconcileNodeGroups(nodeId, new Set());
      const keepInMemory = this.hasDeletedPersonalBot(nodeId);
      if (keepInMemory) retainedNodes.add(nodeId);
      for (const [key, summary] of this.summaries) {
        if (summary.group.nodeId !== nodeId) continue;
        if (keepInMemory) this.summaries.set(key, this.markRetainedSummary(nodeId, summary));
        else this.summaries.delete(key);
      }
    }
    for (const summary of [...this.summaries.values()]) {
      if (retainedNodes.has(summary.group.nodeId)) continue;
      const nodeHasAnchor = anchors.some(anchor => anchor.nodeId === summary.group.nodeId);
      if (!nodeHasAnchor && this.hasDeletedPersonalBot(summary.group.nodeId)) {
        retainedNodes.add(summary.group.nodeId);
        this.summaries.set(groupKey(summary.group), this.markRetainedSummary(summary.group.nodeId, summary));
        continue;
      }
      const previous = groupMemberGrants(summary, previousDirectory);
      const current = groupMemberGrants(summary, grants);
      if (previous && !sameGroupGrants(previous, current)) this.invalidateGroup(summary.group, "configuration");
    }
    const route = this.route;
    if (route && !route.shared && retainedNodes.has(route.nodeId)) {
      const retainedSummary = this.summaries.get(groupKey(route)) ?? this.snapshot.active?.summary ?? null;
      this.closeRouteSocket(route);
      this.updateActive({ ...(retainedSummary ? { summary: retainedSummary } : {}) });
      this.markOffline(NO_ANCHOR_OFFLINE_MESSAGE);
    } else if (route?.cachedPreview && !this.options.cache.getGroups().some(entry => sameTarget(entry.summary.group, route))) {
      route.cachedPreview = false;
      this.updateActive({ contentGeneration: ++route.revision, summary: null, messages: [] });
    }
    if (route && !route.shared && !retainedNodes.has(route.nodeId)
      && previousAnchors.some(anchor => anchor.nodeId === route.nodeId)
      && !anchors.some(anchor => anchor.nodeId === route.nodeId)) {
      this.unavailable(route, new BotError("group/forbidden"));
    } else if (route?.anchor && !route.shared && !retainedNodes.has(route.nodeId)
      && !currentKeys.has(`${route.anchor.nodeId}:${route.anchor.botId}:${route.anchor.grantEpoch}`)) {
      this.closeRouteSocket(route);
      this.updateActive({ contentGeneration: ++route.revision });
      this.markOffline("Bot 授权已变更，正在核对群聊。");
      if (this.foreground) void this.dialRoute(route);
    } else if (route && !route.conn && !route.abort && this.snapshot.active?.state !== "unavailable" && this.foreground && !retainedNodes.has(route.nodeId)) {
      void this.dialRoute(route);
    }
    this.publishHome();
    const anchorSetChanged = previousAnchors.length !== currentKeys.size
      || previousAnchors.some(item => !currentKeys.has(`${item.nodeId}:${item.botId}:${item.grantEpoch}`));
    if (anchorSetChanged) {
      this.stopDiscovery();
      void this.refreshDirectory();
    }
  }

  retireAnchor(nodeId: string, botId: string, reason?: BotAccessRevokedReason): void {
    if (reason && !anchorWasRevoked(reason)) return;
    const item = this.directory.find(entry => entry.nodeId === nodeId && entry.bot.botId === botId);
    if (item) this.blockedAnchors.set(`${nodeId}:${botId}`, item.grantEpoch);
    this.options.cache.retireBot(nodeId, botId);
    const hardRevoke = nodeWideRevocation(reason);
    const nodeHasAnchor = this.anchors().some(anchor => anchor.nodeId === nodeId);
    const retainOnEmpty = !hardRevoke && !nodeHasAnchor && this.hasDeletedPersonalBot(nodeId);
    if (nodeHasAnchor) {
      for (const summary of this.summaries.values()) {
        if (summary.group.nodeId === nodeId && summary.members.some(member => member.botId === botId && member.status === "active")) {
          this.invalidateGroup(summary.group, "configuration");
        }
      }
    } else {
      this.checkedNodes.delete(nodeId);
      this.options.cache.reconcileNodeGroups(nodeId, new Set());
      for (const [key, summary] of this.summaries) {
        if (summary.group.nodeId !== nodeId) continue;
        if (retainOnEmpty) this.summaries.set(key, this.markRetainedSummary(nodeId, summary));
        else this.summaries.delete(key);
      }
    }
    const route = this.route;
    if (route?.nodeId === nodeId && !route.shared && !nodeHasAnchor) {
      if (retainOnEmpty) {
        this.closeRouteSocket(route);
        const retainedSummary = this.summaries.get(groupKey(route)) ?? this.snapshot.active?.summary ?? null;
        this.updateActive({ ...(retainedSummary ? { summary: retainedSummary } : {}) });
        this.markOffline(NO_ANCHOR_OFFLINE_MESSAGE);
      } else {
        this.unavailable(route, new BotError("group/forbidden"));
      }
    } else if (!route?.shared && route?.anchor?.nodeId === nodeId && route.anchor.botId === botId) {
      this.closeRouteSocket(route);
      this.updateActive({ contentGeneration: ++route.revision });
      this.markOffline("当前连接的 Bot 授权已变更。");
      if (this.foreground) void this.dialRoute(route);
    }
    this.publishHome();
  }

  private grantDirectory(): readonly AppBotDirectoryItem[] {
    return this.directory.filter(item => this.blockedAnchors.get(`${item.nodeId}:${item.bot.botId}`) !== item.grantEpoch
      && !this.personal.some(bot => bot.nodeId === item.nodeId && bot.botId === item.bot.botId && bot.state !== "ready"));
  }

  private anchors(): readonly GroupAnchor[] {
    const result: GroupAnchor[] = [];
    for (const item of this.directory) {
      const { nodeId, grantEpoch } = item;
      const botId = item.bot.botId;
      if (this.blockedAnchors.get(`${nodeId}:${botId}`) === grantEpoch ||
        !this.personal.some(bot => bot.nodeId === nodeId && bot.botId === botId && bot.state === "ready")) continue;
      result.push({ nodeId, botId, grantEpoch, label: item.nodeDisplayName, online: item.presence === "online" });
    }
    return result.sort((a, b) => Number(b.online) - Number(a.online) || a.botId.localeCompare(b.botId));
  }

  private publishHome(patch: Partial<BotGroupsSnapshot> = {}): void {
    const anchors = this.anchors();
    const nodes = [...this.checkedNodes].flatMap(([nodeId, limits]) => {
      const node = anchors.filter(anchor => anchor.nodeId === nodeId);
      if (!node.length) return [];
      const candidates = this.personal.filter(bot => bot.nodeId === nodeId && node.some(anchor => anchor.botId === bot.botId));
      return [{ nodeId, label: node[0]!.label, candidates, limits }];
    });
    const sharedNodes = [...new Map(anchors.map(anchor => [anchor.nodeId, anchor])).values()].map(anchor => ({
      nodeId: anchor.nodeId, label: anchor.label,
      candidates: this.personal.filter(bot => bot.nodeId === anchor.nodeId && anchors.some(item => item.nodeId === bot.nodeId && item.botId === bot.botId)),
    }));
    const groups = new Map(this.options.cache.getGroups().map(entry => [groupKey(entry.summary.group), entry.summary]));
    for (const [key, summary] of this.summaries) groups.set(key, summary);
    this.publish({ ...patch, nodes, sharedNodes, sharedGroups: [...this.sharedGroups.values()], groups: [...groups.values()].sort((a, b) =>
      (b.latestMessage?.createdAt ?? b.group.updatedAt) - (a.latestMessage?.createdAt ?? a.group.updatedAt)) });
  }

  private stopDiscovery(): void {
    this.discovery?.abort();
    this.discovery = null;
    if (this.homeTimer) clearTimeout(this.homeTimer);
    this.homeTimer = null;
    if (this.snapshot.refreshing) this.publish({ refreshing: false });
  }

  async refreshDirectory(): Promise<void> {
    if (!this.homeVisible || !this.foreground || this.offline || this.discovery || !this.registration) return;
    if (this.homeTimer) clearTimeout(this.homeTimer);
    this.homeTimer = null;
    const anchors = [...new Map([...this.anchors()].reverse().map(anchor => [anchor.nodeId, anchor])).values()];
    if (!anchors.length) return;
    const request = new AbortController();
    this.discovery = request;
    this.publish({ refreshing: true, directoryError: null });
    let failed = false;
    for (const anchor of anchors) {
      if (request.signal.aborted) break;
      const { nodeId } = anchor;
      const revision = this.nodeRevisions.get(nodeId);
      let conn: BotConnectionHandle | undefined;
      try {
        conn = await this.dial(anchor, request.signal, frame => this.onPush(nodeId, null, frame));
        const response = await this.rpc(conn, "bot/group/list", {}, request.signal);
        if (revision !== this.nodeRevisions.get(nodeId)) continue;
        const rows = response.items.map(summary => this.checkSummary(nodeId, summary));
        if (new Set(rows.map(row => row.group.groupId)).size !== rows.length) throw new BotError("protocol/bad-frame");
        this.checkedNodes.set(nodeId, conn.context.groups!);
        this.options.cache.reconcileNodeGroups(nodeId, new Set(rows.map(row => row.group.groupId)));
        for (const [key, summary] of this.summaries) if (summary.group.nodeId === nodeId) this.summaries.delete(key);
        for (const summary of rows) this.remember(summary);
        this.publishHome();
      } catch (error) {
        if (request.signal.aborted) break;
        if (error instanceof BotError && error.code === "capability/unavailable") {
          this.checkedNodes.delete(nodeId);
          this.options.cache.reconcileNodeGroups(nodeId, new Set());
          for (const [key, summary] of this.summaries) if (summary.group.nodeId === nodeId) this.summaries.delete(key);
        } else failed = true;
      } finally {
        conn?.close(1000, "group-directory-done");
      }
    }
    if (this.discovery !== request) return;
    this.discovery = null;
    this.publishHome({ refreshing: false, directoryError: failed ? "部分节点暂时无法更新群聊。" : null });
    if (this.homeVisible && this.foreground) this.homeTimer = setTimeout(() => { void this.refreshDirectory(); }, GROUP_HOME_REFRESH_MS);
  }

  private stopSharedDirectory(): void {
    this.sharedDirectoryRequest?.abort();
    this.sharedDirectoryRequest = null;
    if (this.sharedTimer) clearTimeout(this.sharedTimer);
    this.sharedTimer = null;
    if (this.snapshot.refreshingShared) this.publish({ refreshingShared: false });
  }

  private sharedMember(view: BotSharedGroupView) {
    const accountId = this.options.account.getAuthorizedSession()?.accountId;
    return view.members.find(member => member.accountId === accountId);
  }

  private groupScope(view: BotSharedGroupView | undefined): BotSharedGroupScope | undefined {
    const member = view && this.sharedMember(view);
    return view && member ? { groupId: view.groupId, groupEpoch: view.groupEpoch, memberEpoch: member.memberEpoch } : undefined;
  }

  private rememberShared(view: BotSharedGroupView): boolean {
    const member = this.sharedMember(view);
    if (!member) return false;
    const groupScope = { groupId: view.groupId, groupEpoch: view.groupEpoch, memberEpoch: member.memberEpoch };
    const retired = this.retiredSharedMembers.get(view.groupId);
    if (retired && (view.groupEpoch < retired.groupEpoch || (view.groupEpoch === retired.groupEpoch && (
      member.memberEpoch < retired.memberEpoch || (member.memberEpoch === retired.memberEpoch && member.accountEpoch <= retired.accountEpoch))))) return false;
    const previous = this.sharedGroups.get(view.groupId);
    if (previous && (view.nodeId !== previous.nodeId || view.ownerAccountId !== previous.ownerAccountId
      || view.groupEpoch < previous.groupEpoch || view.membershipRevision < previous.membershipRevision || view.revision < previous.revision)) return false;
    this.sharedGroups.set(view.groupId, view);
    const route = this.route;
    if (route?.shared && route.groupId === view.groupId && route.nodeId === view.nodeId && !this.snapshot.active?.retired) {
      const scopeChanged = previous && (!sameBotSharedGroupScope(groupScope, this.groupScope(previous))
        || this.sharedMember(previous)?.accountEpoch !== this.sharedMember(view)?.accountEpoch);
      if (scopeChanged) {
        this.closeRouteSocket(route);
        route.retry = 0;
        route.retryKind = undefined;
        this.markOffline(null);
      }
      this.updateActive({ sharedView: view, sharedRole: member.role });
      if (scopeChanged) void this.dialRoute(route);
    }
    return true;
  }

  private retireShared(view: BotSharedGroupView, definitive = true): void {
    const groupScope = this.groupScope(view);
    const member = this.sharedMember(view);
    if (definitive && groupScope && member) this.retiredSharedMembers.set(view.groupId, { ...groupScope, accountEpoch: member.accountEpoch });
    this.sharedDirectoryVersion++;
    this.sharedGroups.delete(view.groupId);
    if (this.pendingReply?.target.groupId === view.groupId) this.dropPendingReply();
    this.options.cache.retireGroup(view.nodeId, view.groupId);
    const route = this.route;
    if (route?.shared && route.groupId === view.groupId && route.nodeId === view.nodeId) {
      this.closeRouteSocket(route);
      this.updateActive({ contentGeneration: ++route.revision, state: "unavailable", retired: true,
        sharedView: null, sharedRole: null, summary: null, limits: null, messages: [], chain: null, cursor: null, nextCursor: null,
        loadingHistory: false, pending: null, cancelling: false, confirming: null, error: "已无法访问此协作群。", notice: null });
    }
    this.publishHome();
  }

  async refreshSharedDirectory(): Promise<void> {
    const { account } = this.options;
    const { registration } = this;
    if (!this.foreground || this.offline || !registration || !account.listSharedBotGroups || this.sharedDirectoryRequest || this.sharedWriteRequest) return;
    if (this.sharedTimer) clearTimeout(this.sharedTimer);
    this.sharedTimer = null;
    const request = new AbortController();
    const version = this.sharedDirectoryVersion;
    const currentLogin = this.sharedSessionFence(request.signal);
    this.sharedDirectoryRequest = request;
    this.publish({ refreshingShared: true });
    try {
      const result = await account.listSharedBotGroups(registration.registrationId, request.signal);
      if (!currentLogin() || version !== this.sharedDirectoryVersion) return;
      if (!result.ok) throw gatewayGroupError(result);
      const incoming = result.value?.groups ?? [];
      if (incoming.some(view => !this.sharedMember(view))) throw new BotError("protocol/bad-frame");
      for (const view of [...this.sharedGroups.values()]) {
        if (!incoming.some(group => group.groupId === view.groupId)) this.retireShared(view, false);
      }
      for (const view of incoming) this.rememberShared(view);
      this.publishHome({ canCreateShared: result.value?.canCreate ?? false, canJoinShared: result.value?.canJoin ?? false, sharedError: null });
    } catch (error) {
      if (currentLogin()) this.publish({ canCreateShared: false, canJoinShared: false, sharedError: this.sharedGroups.size ? groupErrorMessage(error) : null });
    } finally {
      if (this.sharedDirectoryRequest === request) {
        this.sharedDirectoryRequest = null;
        this.publish({ refreshingShared: false });
        if (this.foreground) this.sharedTimer = setTimeout(() => { void this.refreshSharedDirectory(); },
          version === this.sharedDirectoryVersion || !currentLogin() ? GROUP_HOME_REFRESH_MS : 0);
      }
    }
  }

  private sharedSessionFence(signal: AbortSignal): () => boolean {
    const { account } = this.options;
    const generation = account.currentGeneration();
    const scope = this.scope;
    return () => {
      const owner = account.getAuthorizedSession();
      return !signal.aborted && this.foreground && scope === this.scope && Boolean(owner && botCacheOwnerKey(owner) === this.ownerKey)
        && platformGenerationMatches(generation, account.currentGeneration());
    };
  }

  private async sharedOperation<T>(scope: number, run: (registrationId: string, signal: AbortSignal, current: () => boolean) => Promise<T>): Promise<T> {
    const { registration } = this;
    if (!registration || this.snapshot.scope !== scope || this.sharedWriteRequest) throw new BotError("authority/unavailable");
    const request = new AbortController();
    const current = this.sharedSessionFence(request.signal);
    if (!current()) throw new BotError("authority/unavailable");
    this.stopSharedDirectory();
    this.sharedWriteRequest = request;
    try {
      const result = await run(registration.registrationId, request.signal, current);
      if (!current()) throw new BotError("authority/unavailable");
      return result;
    } finally {
      if (this.sharedWriteRequest === request) {
        this.sharedWriteRequest = null;
        if (this.foreground) this.sharedTimer = setTimeout(() => { void this.refreshSharedDirectory(); }, GROUP_HOME_REFRESH_MS);
      }
    }
  }

  private requireSharedMember(groupId: string, owner: boolean, expectedRevision?: number): BotSharedGroupView {
    const view = this.sharedGroups.get(groupId);
    const member = view && this.sharedMember(view);
    if (!view || !member || (owner && member.role !== "owner")) throw new BotError("permission/denied");
    if (expectedRevision !== undefined && expectedRevision !== view.revision) throw new BotError("group/conflict");
    return view;
  }

  async saveShared(input: SharedBotGroupWrite, scope: number): Promise<BotSharedGroupView> {
    const { account } = this.options;
    if (!account.saveSharedBotGroup) throw new BotError("capability/unavailable");
    const previous = "groupId" in input ? this.requireSharedMember(input.groupId, true, input.expectedRevision) : undefined;
    if ((input.action === "create" && !this.snapshot.canCreateShared) || (input.action === "join" && !this.snapshot.canJoinShared)) {
      throw new BotError("permission/denied");
    }
    if (("title" in input && input.title !== undefined && !isBotSharedGroupTitle(input.title))
      || ("botIds" in input && input.botIds !== undefined && (!isBotSharedGroupBotIds(input.botIds) || !input.botIds.length))
      || (input.action === "join" && !isBotSharedGroupInviteToken(input.token))) throw new BotError("protocol/args-invalid");
    try {
      return await this.sharedOperation(scope, async (registrationId, signal, current) => {
        const result = await account.saveSharedBotGroup!(registrationId, input, signal);
        if (!current()) throw new BotError("authority/unavailable");
        if (!result.ok) throw gatewayGroupError(result);
        const view = result.value;
        if ((previous && (previous.groupId !== view.groupId || previous.nodeId !== view.nodeId || previous.revision > view.revision))
          || (input.action === "create" && (view.nodeId !== input.nodeId || this.sharedMember(view)?.role !== "owner"))
          || !this.rememberShared(view)) throw new BotError("protocol/bad-frame");
        this.publishHome();
        return view;
      });
    } catch (error) {
      if (this.snapshot.scope === scope) void this.refreshSharedDirectory();
      throw error;
    }
  }

  async leaveShared(groupId: string, action: "leave" | "dissolve", expectedRevision: number, scope: number): Promise<void> {
    const { account } = this.options;
    const view = this.requireSharedMember(groupId, action === "dissolve", expectedRevision);
    if (action === "leave" && this.sharedMember(view)?.role === "owner") throw new BotError("group/owner-must-dissolve");
    if (!account.retireSharedBotGroup) throw new BotError("capability/unavailable");
    try {
      await this.sharedOperation(scope, async (registrationId, signal, current) => {
        const result = await account.retireSharedBotGroup!(registrationId, action, { groupId, expectedRevision }, signal);
        if (!current()) throw new BotError("authority/unavailable");
        if (!result.ok) throw gatewayGroupError(result);
        if (result.value.groupId !== groupId) throw new BotError("protocol/bad-frame");
        this.retireShared(view);
      });
    } catch (error) {
      if (this.snapshot.scope === scope) void this.refreshSharedDirectory();
      throw error;
    }
  }

  async invites(input: SharedBotGroupInviteAction, scope: number): Promise<BotSharedGroupInvitesResponse> {
    const { account } = this.options;
    const view = this.requireSharedMember(input.groupId, true, "expectedRevision" in input ? input.expectedRevision : undefined);
    const route = this.route;
    if (!account.sharedBotGroupInvites || !route?.shared || route.groupId !== view.groupId || route.nodeId !== view.nodeId) {
      throw new BotError("permission/denied");
    }
    try {
      return await this.sharedOperation(scope, async (registrationId, signal, current) => {
        const result = await account.sharedBotGroupInvites!(registrationId, input, signal);
        if (!current() || this.route !== route || this.snapshot.active?.retired) throw new BotError("authority/unavailable");
        const latest = this.requireSharedMember(view.groupId, true);
        if (!sameBotSharedGroupScope(this.groupScope(latest), this.groupScope(view))
          || this.sharedMember(latest)?.accountEpoch !== this.sharedMember(view)?.accountEpoch) throw new BotError("authority/unavailable");
        if (!result.ok) throw gatewayGroupError(result);
        if (result.value.revision < latest.revision || Boolean(result.value.token) !== (input.action === "create")) throw new BotError("protocol/bad-frame");
        this.rememberShared({ ...latest, revision: result.value.revision });
        this.publishHome();
        return result.value;
      });
    } catch (error) {
      if (this.snapshot.scope === scope) void this.refreshSharedDirectory();
      throw error;
    }
  }

  async create(nodeId: string, fields: BotGroupCreateArgs, scope: number): Promise<BotGroupDetail> {
    const anchor = this.anchors().find(item => item.nodeId === nodeId);
    const node = this.snapshot.nodes.find(item => item.nodeId === nodeId);
    if (!anchor || !node || this.snapshot.scope !== scope || !fields.botIds.every(id => node.candidates.some(bot => bot.botId === id))) {
      throw new BotError("group/member-invalid");
    }
    const request = new AbortController();
    this.createRequests.add(request);
    let conn: BotConnectionHandle | undefined;
    try {
      conn = await this.dial(anchor, request.signal, frame => this.onPush(nodeId, null, frame));
      const result = await this.rpc(conn, "bot/group/create", fields, request.signal);
      const summary = this.checkSummary(nodeId, summaryFor(result));
      this.remember(summary);
      this.publishHome();
      return result;
    } finally {
      this.createRequests.delete(request);
      conn?.close(1000, "group-create-done");
    }
  }

  open(target: BotGroupTarget, scope: number): void {
    if (this.snapshot.scope !== scope || !isBotGroupId(target.groupId) || sameTarget(this.route, target)) return;
    if (this.route) this.closeRouteSocket(this.route);
    const key = groupKey(target);
    const sharedView = target.shared ? this.sharedGroups.get(target.groupId) : undefined;
    if (target.shared && (sharedView?.nodeId !== target.nodeId || !this.groupScope(sharedView))) return;
    this.dropPendingReply(undefined, target);
    const cached = target.shared ? undefined : this.options.cache.getGroups().find(entry => groupKey(entry.summary.group) === key);
    const route: GroupRoute = { ...target, abort: null, conn: null, anchor: null, cachedPreview: Boolean(cached),
      reload: 0, revision: 0, frames: null, retry: 0, timer: null, uploads: new Map(), dshReads: new Map() };
    this.route = route;
    this.publish({ active: {
      ...target, contentGeneration: route.revision, state: "connecting",
      summary: target.shared ? null : this.summaries.get(key) ?? cached?.summary ?? null, limits: null,
      ...(sharedView ? { sharedView, sharedRole: this.sharedMember(sharedView)!.role, accountId: this.sharedMember(sharedView)!.accountId } : {}),
      messages: cached?.history?.messages ?? [], nextCursor: null, loadingHistory: false, cursor: null, chain: null,
      pending: null, cancelling: false, confirming: null, error: null, notice: null,
      anchorBot: null, attachmentPolicy: null, memoryEnabled: false, undoneMemoryEventIds: [],
    } });
    if (this.foreground) void this.dialRoute(route);
  }

  close(target: BotGroupTarget): void {
    if (!this.route || !sameTarget(this.route, target)) return;
    this.dropPendingReply();
    this.closeRouteSocket(this.route);
    this.route = null;
    this.publish({ active: null });
  }

  reconnect(): void {
    const route = this.route;
    if (!route || !this.foreground) return;
    if (route.conn?.isOpen()) {
      void this.hydrate(route, route.conn);
      return;
    }
    this.closeRouteSocket(route);
    route.retry = 0;
    route.retryKind = undefined;
    void this.dialRoute(route);
  }

  private closeRouteSocket(route: GroupRoute): void {
    route.reload++;
    for (const read of route.dshReads.values()) read.abort();
    route.dshReads.clear();
    if (route.timer) clearTimeout(route.timer);
    route.timer = null;
    route.frames = null;
    route.uploads = new Map();
    const { conn, abort } = route;
    route.conn = null;
    route.abort = null;
    route.anchor = null;
    conn?.close(1000, "group-route-released");
    abort?.abort();
  }

  private markOffline(error: string | null): void {
    const pending = this.snapshot.active?.pending;
    const route = this.route;
    this.updateActive({ state: "offline", chain: null, cursor: null, nextCursor: null, loadingHistory: false,
      anchorBot: null, attachmentPolicy: null, memoryEnabled: false, cancelling: false, confirming: null, pending: pending ? { ...pending, status: "unknown" } : null, error,
      ...(route?.shared ? { messages: [], summary: null, limits: null, notice: null, contentGeneration: ++route.revision } : {}) });
  }

  private retryRoute(route: GroupRoute, error: unknown): void {
    emitBotConnectionEvent(this.options.onConnectionEvent, { kind: "closed", reason: botCloseReason(error) });
    if (!(error instanceof BotNetworkError)) {
      route.retry = null;
      return;
    }
    route.retryKind = error.kind;
    if (!this.offline) void this.dialRoute(route);
  }

  private scheduleRetry(route: GroupRoute, attempt: number, delay: number | undefined = BOT_RECONNECT_DELAYS_MS[attempt]): void {
    if (delay === undefined) return;
    const generation = this.options.account.currentGeneration();
    route.timer = setTimeout(() => {
      route.timer = null;
      if (!platformGenerationMatches(generation, this.options.account.currentGeneration())) {
        route.retry = null;
        return;
      }
      route.retry = attempt + 1;
      void this.dialRoute(route, true);
    }, delay);
    route.timer.unref?.();
    emitBotConnectionEvent(this.options.onConnectionEvent, { kind: "retry", attempt: attempt + 1, delayMs: delay });
  }

  private async dialRoute(route: GroupRoute, retryNow = false): Promise<void> {
    if (this.route !== route || route.conn || route.abort || route.timer || route.retry === null
      || !this.foreground || (route.shared && this.snapshot.active?.retired)) return;
    if (this.offline) return this.markOffline("手机网络不可用，等待恢复连接");
    if (route.retryKind && !retryNow) return this.scheduleRetry(route, route.retry);
    const anchor = route.shared ? null : this.anchors().find(item => item.nodeId === route.nodeId);
    const shared = route.shared ? this.sharedGroups.get(route.groupId) : undefined;
    if (!anchor && !shared) {
      this.markOffline(route.shared ? "暂时没有可连接的同节点 Bot。" : NO_ANCHOR_OFFLINE_MESSAGE);
      return;
    }
    const request = new AbortController();
    route.abort = request;
    route.anchor = anchor ?? null;
    let connectedAt: number | undefined;
    const generation = this.options.account.currentGeneration();
    const diagnostics = observeBotDial(this.options.onConnectionEvent, () => this.route === route && route.abort === request
      && platformGenerationMatches(generation, this.options.account.currentGeneration()));
    this.updateActive({ state: "connecting", error: null });
    const push = (frame: BotPushFrame) => {
      if (this.route === route && route.abort === request) this.onPush(route.nodeId, route, frame);
    };
    const closed: GroupSocketHooks["onClosed"] = info => {
      if (this.route !== route || route.abort !== request) return;
      if (connectedAt !== undefined && platformElapsedMs(connectedAt) >= BOT_STABLE_CONNECTION_MS) route.retry = 0;
      this.closeRouteSocket(route);
      if (platformGenerationMatches(generation, this.options.account.currentGeneration())) this.retryRoute(route, info.error);
      else route.retry = null;
      this.markOffline("群聊连接已中断。");
      if (route.shared) void this.refreshSharedDirectory();
    };
    try {
      const hooks = { ...diagnostics.hooks, onClosed: closed };
      const conn = shared ? await this.dialShared(shared, request.signal, push, hooks)
        : await this.dial(anchor!, request.signal, push, hooks);
      if (this.route !== route || route.abort !== request || !conn.isOpen()) {
        conn.close(1000, "stale-group-route");
        return;
      }
      route.conn = conn;
      connectedAt = platformMonotonicNow();
      diagnostics.connected();
      if (!route.shared) this.checkedNodes.set(route.nodeId, conn.context.groups!);
      await this.hydrate(route, conn);
    } catch (error) {
      if (route.abort !== request || this.route !== route) return;
      if (inaccessible(error) && !route.shared) return this.unavailable(route, error);
      this.closeRouteSocket(route);
      if (platformGenerationMatches(generation, this.options.account.currentGeneration())) this.retryRoute(route, error);
      else route.retry = null;
      this.markOffline(groupErrorMessage(error));
      if (route.shared) void this.refreshSharedDirectory();
    }
  }

  private async dialShared(view: BotSharedGroupView, signal: AbortSignal, onPush: (frame: BotPushFrame) => void,
    hooks: GroupSocketHooks): Promise<BotConnectionHandle> {
    const { account } = this.options;
    const { registration } = this;
    const groupScope = this.groupScope(view);
    const member = this.sharedMember(view);
    if (!registration || !groupScope || !member || !account.connectSharedBotGroup) throw new BotError("authority/unavailable");
    const generation = account.currentGeneration();
    const currentLogin = this.sharedSessionFence(signal);
    const current = () => {
      const latest = this.sharedGroups.get(view.groupId);
      return currentLogin() && Boolean(latest && latest.nodeId === view.nodeId && latest.ownerAccountId === view.ownerAccountId
        && sameBotSharedGroupScope(groupScope, this.groupScope(latest)) && this.sharedMember(latest)?.accountEpoch === member.accountEpoch);
    };
    if (!current()) throw new BotError("authority/unavailable");
    const time = await account.ensureBusinessTime({ signal });
    if (!current()) throw new BotError("authority/unavailable");
    if (!time.ok) throw botDialError(time, "time");
    const result = await account.connectSharedBotGroup({ nodeId: view.nodeId, groupScope, registrationId: registration.registrationId, signal });
    if (!current()) throw new BotError("authority/unavailable");
    if (!result.ok) throw botDialError(result, "lease");
    if (result.value.lease.payload.authEpoch.account !== member.accountEpoch || result.value.lease.payload.authEpoch.registration !== registration.epoch) {
      throw new BotError("auth/invalid");
    }
    return connectBotSession({
      ...result.value, groupScope, crypto: this.options.crypto, publicTransport: this.options.publicTransport,
      pinnedTransport: this.options.pinnedTransport, verify: this.options.verify, sha256Hex: this.options.sha256Hex,
      heartbeatIntervalMs: this.options.heartbeatIntervalMs, generation, isCurrent: current,
      time: () => account.sampleTrustedTime(), signal, onPush, ...hooks,
    });
  }

  private async dial(anchor: GroupAnchor, signal: AbortSignal, onPush: (frame: BotPushFrame) => void,
    hooks: GroupSocketHooks = { onClosed() {} }): Promise<BotConnectionHandle> {
    const { account } = this.options;
    const registration = this.registration;
    const scope = this.scope;
    const generation = account.currentGeneration();
    const current = () => {
      const owner = account.getAuthorizedSession();
      return !signal.aborted && scope === this.scope && Boolean(owner && botCacheOwnerKey(owner) === this.ownerKey)
        && platformGenerationMatches(generation, account.currentGeneration())
        && this.anchors().some(item => item.nodeId === anchor.nodeId && item.botId === anchor.botId && item.grantEpoch === anchor.grantEpoch);
    };
    if (!registration || !current()) throw new BotError("authority/unavailable");
    const time = await account.ensureBusinessTime({ signal });
    if (!current()) throw new BotError("authority/unavailable");
    if (!time.ok) throw botDialError(time, "time");
    const result = await account.connectBot({ nodeId: anchor.nodeId, botId: anchor.botId, registrationId: registration.registrationId, signal });
    if (!current()) throw new BotError("authority/unavailable");
    if (!result.ok) {
      if (result.status === 403 || result.code === "permission/denied") {
        this.retireAnchor(anchor.nodeId, anchor.botId);
        throw new BotError("permission/denied");
      }
      throw botDialError(result, "lease");
    }
    if (result.value.lease.payload.authEpoch.registration !== registration.epoch) throw new BotError("auth/invalid");
    const conn = await connectBotSession({
      ...result.value, crypto: this.options.crypto, publicTransport: this.options.publicTransport,
      pinnedTransport: this.options.pinnedTransport, verify: this.options.verify, sha256Hex: this.options.sha256Hex,
      heartbeatIntervalMs: this.options.heartbeatIntervalMs, generation, isCurrent: current,
      time: () => account.sampleTrustedTime(), groups: true, signal, onPush,
      onRevoked: frame => this.retireAnchor(frame.nodeId, frame.botId, frame.reason), ...hooks,
    });
    if (!current() || conn.context.authEpoch.botGrant !== anchor.grantEpoch) {
      conn.close(1000, "stale-group-anchor");
      throw new BotError("authority/unavailable");
    }
    if (!conn.context.groups?.enabled || !conn.context.negotiatedCaps.includes(BOT_CAP_GROUPS)) {
      conn.close(1000, "groups-unsupported");
      throw new BotError("capability/unavailable");
    }
    return conn;
  }

  private async rpc<M extends BotGroupRpcMethod>(conn: BotConnectionHandle, method: M, args: BotGroupRpcArgsMap[M], signal?: AbortSignal): Promise<BotGroupRpcResultMap[M]> {
    const input = parseBotGroupRpcArgs(method, args);
    if (!input) throw new BotError("protocol/args-invalid");
    const raw = await conn.rpc<BotGroupRpcMethod>(method, input, { signal });
    if (signal?.aborted || !conn.isOpen() || !platformGenerationMatches(conn.generation, this.options.account.currentGeneration())) {
      throw new BotError("transport/internal");
    }
    const result = parseBotGroupRpcResult(method, raw);
    if (!result) throw new BotError("protocol/bad-frame", `Invalid ${method} response`);
    return result;
  }

  private checkSummary<T extends BotGroupSummary>(nodeId: string, summary: T, groupId?: string, shared?: true): T {
    const group = summary.group;
    const ownerAccountId = shared && groupId ? this.sharedGroups.get(groupId)?.ownerAccountId : this.options.account.getAuthorizedSession()?.accountId;
    if (group.nodeId !== nodeId || (groupId !== undefined && group.groupId !== groupId)
      || group.ownerAccountId !== ownerAccountId || group.status !== "active"
      || group.visibilityMode !== (shared ? "multi_account" : "single_account")) {
      throw new BotError("protocol/bad-frame", "Invalid group response scope");
    }
    return summary;
  }

  private remember(summary: BotGroupSummary, history?: Parameters<BotStoreOptions["cache"]["recordGroup"]>[2]): void {
    this.summaries.set(groupKey(summary.group), summary);
    this.options.cache.recordGroup(summary, this.grantDirectory(), history);
  }

  private rememberTranscript(): void {
    const active = this.snapshot.active;
    if (!active?.summary || active.shared) return;
    const latestMessage = active.messages.at(-1) ?? null;
    const summary = { ...active.summary, latestMessage, running: active.chain !== null };
    this.remember(summary, { items: active.messages, partial: active.nextCursor !== null });
    this.publishHome();
  }

  private async hydrate(route: GroupRoute, conn: BotConnectionHandle): Promise<void> {
    const sequence = ++route.reload;
    for (const read of route.dshReads.values()) read.abort();
    route.dshReads.clear();
    const current = () => this.route === route && route.conn === conn && sequence === route.reload;
    const { groupId } = route;
    if (route.shared) route.frames = [];
    this.updateActive({ state: "connecting", loadingHistory: false, error: null, dshAccess: new Map(),
      ...(route.shared ? { messages: [], chain: null, cursor: null, nextCursor: null, summary: null, notice: null } : {}) });
    try {
      const detail = this.checkSummary(route.nodeId, await this.rpc(conn, "bot/group/get", { groupId }), groupId, route.shared);
      if (!current()) return;
      route.frames ??= [];
      const subscribed = await this.rpc(conn, "bot/group/turn/subscribe", { groupId });
      if (!current()) return;
      const page = await this.rpc(conn, "bot/group/history", { groupId, order: "recent", limit: GROUP_HISTORY_LIMIT });
      if (!current()) return;
      if (page.groupId !== groupId) throw new BotError("protocol/bad-frame");
      const chain = subscribed.activeChain;
      const frames = route.frames;
      route.frames = null;
      // The socket can deliver pushes while the snapshot and history are in flight.
      const cursor = chain ? { chainId: chain.chainId, seq: chain.seq } : null;
      const pending = this.snapshot.active?.pending;
      this.updateActive({ summary: summaryFor(detail), limits: conn.context.groups ?? null, chain, cursor, ...this.anchorFeatures(route, conn),
        messages: page.items, nextCursor: page.nextCursor, pending: chain && pending?.requestId === chain.requestId ? null : pending ?? null });
      for (const frame of frames ?? []) this.applyFrame(frame, false);
      this.updateActive({ state: "online" });
      this.refreshDshSpeakers();
      route.retryKind = undefined;
      route.cachedPreview = false;
      this.rememberTranscript();
      if (route.shared) void this.applyPendingReply(route);
    } catch (error) {
      if (!current()) return;
      if (inaccessible(error) && !route.shared) this.unavailable(route, error);
      else {
        this.closeRouteSocket(route);
        this.retryRoute(route, error);
        this.markOffline(groupErrorMessage(error));
        if (route.shared) void this.refreshSharedDirectory();
      }
    }
  }

  private anchorFeatures(route: GroupRoute, conn: BotConnectionHandle): Pick<ActiveBotGroup, "anchorBot" | "attachmentPolicy" | "memoryEnabled"> {
    const anchor = route.anchor;
    const context = conn.context;
    if (route.shared || !anchor || context.botId !== anchor.botId) return { anchorBot: null, attachmentPolicy: null, memoryEnabled: false };
    const caps = context.negotiatedCaps;
    const displayName = this.personal.find(bot => bot.nodeId === anchor.nodeId && bot.botId === anchor.botId)?.displayName
      || this.directory.find(item => item.nodeId === anchor.nodeId && item.bot.botId === anchor.botId)?.bot.displayName
      || "当前 Bot";
    const mimeTypes = caps.includes(BOT_CAP_ATTACHMENTS) && caps.includes(BOT_CAP_CHAT_FEATURES) ? context.chatFeatures?.attachmentMimeTypes ?? [] : [];
    return {
      anchorBot: { botId: anchor.botId, displayName },
      attachmentPolicy: mimeTypes.length ? {
        mimeTypes,
        maxBytes: context.limits.maxAttachmentBytes || BOT_DEFAULT_LIMITS.maxAttachmentBytes,
        chunkBytes: Math.min(context.limits.maxAttachmentChunkBytes || BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes, BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes),
      } : null,
      memoryEnabled: context.memory?.enabled === true && caps.includes(BOT_CAP_MEMORY),
    };
  }

  private unavailable(route: GroupRoute, error: unknown): void {
    if (route.conn || route.abort) emitBotConnectionEvent(this.options.onConnectionEvent, { kind: "closed", reason: botCloseReason(error) });
    this.closeRouteSocket(route);
    this.options.cache.retireGroup(route.nodeId, route.groupId);
    this.summaries.delete(groupKey(route));
    this.updateActive({ contentGeneration: ++route.revision, state: "unavailable", summary: null, limits: null, messages: [], chain: null, cursor: null, nextCursor: null,
      loadingHistory: false, pending: null, cancelling: false, confirming: null, error: groupErrorMessage(error),
      anchorBot: null, attachmentPolicy: null, memoryEnabled: false });
    this.publishHome();
  }

  private onPush(nodeId: string, route: GroupRoute | null, frame: BotPushFrame): void {
    if (route?.shared && frame.t === "bot/access/revoked") {
      const view = this.sharedGroups.get(route.groupId);
      if (!view || frame.nodeId !== route.nodeId || frame.botId !== BOT_SHARED_GROUP_ANCHOR || frame.accountId !== this.snapshot.active?.accountId) return;
      if (frame.reason === "account_disabled" || frame.reason === "registration_revoked" || frame.reason === "login_revoked") {
        this.retireShared(view);
        void this.refreshSharedDirectory();
      }
      return;
    }
    if (frame.t === "bot/group/changed") {
      if (route?.shared) {
        const view = this.sharedGroups.get(route.groupId);
        if (!view || route !== this.route || frame.groupId !== route.groupId) return;
        if (frame.change === "deleted") this.retireShared(view);
        else {
          this.sharedDirectoryVersion++;
          if (route.conn) void this.hydrate(route, route.conn);
        }
        void this.refreshSharedDirectory();
      } else this.invalidateGroup({ nodeId, groupId: frame.groupId }, frame.change);
      return;
    }
    if (!route || route !== this.route || !route.conn || !("groupId" in frame) || frame.groupId !== route.groupId) return;
    if (route.frames) route.frames.push(frame);
    else this.applyFrame(frame, this.snapshot.active?.state === "online");
  }

  private invalidateGroup(target: BotGroupTarget, change: "configuration" | "cleared" | "deleted"): void {
    if (target.shared) {
      // Collaboration content is never cached; only the open route needs fresh history.
      const route = this.route;
      if (change !== "deleted" && route?.shared && sameTarget(route, target) && !this.snapshot.active?.retired) {
        this.updateActive({ messages: [], chain: null, cursor: null, nextCursor: null, loadingHistory: false });
        if (route.conn) void this.hydrate(route, route.conn);
      }
      return;
    }
    const { nodeId, groupId } = target;
    this.nodeRevisions.set(nodeId, (this.nodeRevisions.get(nodeId) ?? 0) + 1);
    this.options.cache.retireGroup(nodeId, groupId);
    const key = groupKey(target);
    this.summaries.delete(key);
    const route = this.route;
    if (route && !route.shared && sameTarget(route, target)) {
      route.revision++;
      if (change === "deleted") {
        // Keep the socket until the delete response has settled for the initiating route.
        ++route.reload;
        route.frames = null;
        this.updateActive({ contentGeneration: route.revision, state: "unavailable", summary: null, limits: null, messages: [], chain: null, cursor: null, nextCursor: null,
          loadingHistory: false, pending: null, cancelling: false, confirming: null, error: groupErrorMessage(new BotError("group/not-found")) });
      } else {
        this.updateActive({ contentGeneration: route.revision, messages: [], chain: null, cursor: null, nextCursor: null, loadingHistory: false });
        if (route.conn) void this.hydrate(route, route.conn);
      }
    }
    this.publishHome();
  }

  private applyFrame(frame: GroupChainFrame, persist: boolean): void {
    const active = this.snapshot.active;
    if (!active || active.state === "unavailable") return;
    if ("message" in frame && frame.message?.groupId !== undefined && frame.message.groupId !== active.groupId) return;
    const next = applyGroupFrame(active, frame);
    if (next === active) return;
    const pending = frame.t === "bot/group/chain/started" && active.pending?.requestId === frame.requestId ? null : active.pending;
    let notice = active.notice;
    if (frame.t === "bot/group/chain/started") notice = null;
    if (frame.t === "bot/group/chain/terminal") {
      if (frame.reason === "mention_required") {
        notice = "这条消息已保存。请使用 @ 指定要回复的 Bot。";
      } else if (frame.status === "failed") {
        notice = frame.error && frame.error.code !== "turn/failed" ? groupErrorMessage(new BotError(frame.error.code))
          : "消息已保存，但 Bot 未能完成回复。";
      } else {
        notice = frame.status === "cancelled" ? "已停止本轮回复。"
          : frame.status === "partial" ? "本轮部分 Bot 未能回复。" : null;
      }
    }
    this.updateActive({ ...next, pending, notice });
    if (frame.t === "bot/group/confirm/request" && isBotDshWriteTool(frame.confirmation.toolName)) {
      this.invalidateDshSpeaker(active.nodeId, frame.speakerBotId);
    }
    if (persist && (next.messages !== active.messages || frame.t === "bot/group/confirm/request"
      || (frame.t === "bot/group/tool/progress" && isBotDshTool(frame.toolName)))) {
      this.refreshDshSpeakers();
    }
    if (persist && (next.messages !== active.messages || frame.t === "bot/group/chain/terminal")) this.rememberTranscript();
    if (persist) this.emitGroupNotificationSignal(active, frame);
  }

  private emitGroupNotificationSignal(active: ActiveBotGroup, frame: GroupChainFrame): void {
    const sink = this.options.onGroupNotificationSignal;
    if (!sink) return;
    const shaHex = (bytes: Uint8Array) => (this.options.sha256Hex ?? ((d: Uint8Array) => bytesToHex(sha256(d))))(bytes);
    const shared = active.shared === true;
    const emit = (event: BotGroupNotificationSignalEvent) => {
      try { sink(event); } catch { /* observer failure must not break group state */ }
    };
    if (!shared) {
      if (
        frame.t === "bot/group/chain/terminal"
        && (frame.status === "completed" || frame.status === "failed" || frame.status === "partial")
      ) {
        const eventId = frame.pushEventId
          ?? makeBotGroupPushEventId(active.nodeId, active.groupId, "bot/group-message", `chain:${frame.chainId}`, shaHex);
        emit({
          action: "signal",
          eventId,
          nodeId: active.nodeId,
          groupId: active.groupId,
          shared: false,
          kind: "bot/group-message",
          urgent: false,
          occurredAt: frame.finishedAt,
        });
      } else if (frame.t === "bot/group/confirm/request") {
        const eventId = frame.pushEventId
          ?? makeBotGroupPushEventId(active.nodeId, active.groupId, "bot/group-confirm-request", `confirm:${frame.confirmation.confirmId}`, shaHex);
        emit({
          action: "signal",
          eventId,
          nodeId: active.nodeId,
          groupId: active.groupId,
          shared: false,
          kind: "bot/group-confirm-request",
          confirmId: frame.confirmation.confirmId,
          urgent: true,
          occurredAt: frame.confirmation.createdAt,
          expiresAt: frame.confirmation.expiresAt,
        });
      } else if (frame.t === "bot/group/confirm/closed") {
        emit({
          action: "revoke",
          eventId: makeBotGroupPushEventId(active.nodeId, active.groupId, "bot/group-confirm-request", `confirm:${frame.confirmId}`, shaHex),
          nodeId: active.nodeId,
          groupId: active.groupId,
          shared: false,
          confirmId: frame.confirmId,
        });
      }
      return;
    }
    // D1: in shared collaboration groups, ONLY human messages or @me notify; Bot replies NEVER notify.
    if (
      (frame.t === "bot/group/message/created" || frame.t === "bot/group/chain/started")
      && frame.message.senderKind === "account"
      && active.accountId
      && frame.message.senderId !== active.accountId
    ) {
      const mentioned = Boolean(frame.message.mentions?.includes(active.accountId));
      const kind = mentioned ? "bot/group-mention" : "bot/group-message";
      const eventId = (frame.t === "bot/group/message/created" && frame.pushEventId)
        ? frame.pushEventId
        : makeBotGroupPushEventId(active.nodeId, active.groupId, kind, `msg:${frame.message.messageId}`, shaHex);
      emit({
        action: "signal",
        eventId,
        nodeId: active.nodeId,
        groupId: active.groupId,
        shared: true,
        kind,
        mentioned,
        urgent: mentioned,
        occurredAt: frame.message.createdAt,
      });
    }
  }

  private activeConnection(target: BotGroupTarget): { route: GroupRoute; conn: BotConnectionHandle; active: ActiveBotGroup } {
    const { route } = this;
    const active = this.snapshot.active;
    if (!route?.conn?.isOpen() || !active || active.state !== "online" || !sameTarget(route, target)) throw new BotError("authority/unavailable");
    return { route, conn: route.conn, active };
  }

  async loadOlder(target: BotGroupTarget): Promise<void> {
    let current = () => false;
    try {
      const { route, conn, active } = this.activeConnection(target);
      if (!active.nextCursor || active.loadingHistory) return;
      const revision = route.reload;
      current = () => this.route === route && route.conn === conn && revision === route.reload;
      this.updateActive({ loadingHistory: true, error: null });
      const page = await this.rpc(conn, "bot/group/history", { groupId: target.groupId, order: "recent", cursor: active.nextCursor, limit: GROUP_HISTORY_LIMIT });
      if (!current()) return;
      if (page.groupId !== target.groupId) throw new BotError("protocol/bad-frame");
      this.updateActive({ messages: mergeGroupMessages(page.items, this.snapshot.active!.messages), nextCursor: page.nextCursor });
      this.refreshDshSpeakers();
    } catch (error) {
      if (current()) this.updateActive({ error: groupErrorMessage(error) });
    } finally {
      if (current()) this.updateActive({ loadingHistory: false });
    }
  }

  async send(target: BotGroupTarget, text: string, mentions: readonly string[], attachments: readonly BotAttachmentRef[] = []): Promise<boolean> {
    const { active, route, conn } = this.activeConnection(target);
    const refs = groupSendAttachments(route, attachments);
    // Refs must come from this anchor connection; a reconnect may have switched the owning Bot.
    if (refs.some(ref => route.uploads.get(ref.attachmentId)?.sha256 !== ref.sha256)) throw new BotError("attachment/expired");
    if (!text.trim() && !refs.length) return false;
    const plainChat = target.shared && active.summary?.group.routingMode === "mention_only" && mentions.length === 0;
    if (active.pending || (active.chain && !plainChat)) return false;
    const revision = route.revision;
    const requestId = `gr_${b64urlEncode(await this.options.crypto.randomBytes(16))}`;
    if (this.route !== route || route.conn !== conn || route.revision !== revision || this.snapshot.active?.pending
      || (this.snapshot.active?.chain && !plainChat) || this.snapshot.active?.state !== "online") return false;
    this.updateActive({ pending: { requestId, status: "sending" }, notice: null, error: null });
    try {
      const senderName = !target.shared && supportsGroupSenderName(conn.context) ? this.options.account.getAccountProfile?.()?.displayName : undefined;
      const result = await this.rpc(conn, "bot/group/turn/send", { groupId: target.groupId, requestId, text, mentions,
        ...(refs.length ? { attachments: refs } : {}), ...(senderName ? { senderName } : {}) });
      if (this.route !== route || route.conn !== conn) return true;
      if (route.revision !== revision) {
        if (this.snapshot.active?.pending?.requestId === requestId) this.updateActive({ pending: null });
        return true;
      }
      if (result.message && (result.message.groupId !== target.groupId || result.message.senderKind !== "account"
        || (plainChat ? result.message.chainId !== undefined : result.message.chainId !== result.chainId)
        || (target.shared && result.message.senderId !== active.accountId))) throw new BotError("protocol/bad-frame");
      const current = this.snapshot.active;
      if (!current || current.state === "unavailable") return true;
      if (result.message) this.updateActive({ messages: mergeGroupMessages(current.messages, [result.message]) });
      if (current.pending?.requestId === requestId) {
        this.updateActive({ pending: null });
        if (!plainChat && !current.chain && current.cursor?.chainId !== result.chainId) void this.hydrate(route, conn);
      }
      this.rememberTranscript();
      return true;
    } catch (error) {
      if (this.route !== route) return false;
      if (this.snapshot.active?.pending?.requestId !== requestId) return true;
      const unknown = !(error instanceof BotError) || /^(?:transport\/|auth\/|authority\/|internal\/|protocol\/bad-frame)/.test(error.code);
      this.updateActive({ pending: unknown ? { requestId, status: "unknown" } : null, error: unknown ? null : groupErrorMessage(error) });
      return false;
    }
  }

  acknowledgeUnknown(target: BotGroupTarget): void {
    if (sameTarget(this.route, target) && this.snapshot.active?.pending?.status === "unknown") this.updateActive({ pending: null });
  }

  async cancel(target: BotGroupTarget): Promise<void> {
    const { route, conn, active } = this.activeConnection(target);
    if (!active.chain || active.cancelling || !canCancelGroupChain(active)) return;
    this.updateActive({ cancelling: true, error: null });
    try {
      const result = await this.rpc(conn, "bot/group/turn/cancel", { groupId: target.groupId, chainId: active.chain.chainId });
      if (!result.cancelled && this.route === route && route.conn === conn) void this.hydrate(route, conn);
    } finally {
      if (this.route === route && route.conn === conn) this.updateActive({ cancelling: false });
    }
  }

  async confirm(target: BotGroupTarget, confirmId: string, decision: BotConfirmDecision): Promise<void> {
    const { route, conn, active } = this.activeConnection(target);
    if (route.shared) throw new BotError("permission/denied");
    const chain = active.chain;
    const turn = chain?.activeTurn;
    const confirmation = turn?.confirmations.find(item => item.confirmId === confirmId);
    if (!chain || !turn || !confirmation || active.confirming || confirmation.expiresAt <= (this.options.now?.() ?? Date.now())) return;
    if (confirmation.toolName === "bot_dsh_personal") throw new BotError("permission/denied");
    if (isBotDshWriteTool(confirmation.toolName) && (!this.canShowDshActivity(target, botDshApprovalTarget(confirmation)?.hostId ?? "")
      || (decision.approved && decision.grantScope === "turn"))) throw new BotError("permission/denied");
    this.updateActive({ confirming: confirmId, error: null });
    try {
      await this.rpc(conn, "bot/group/confirm/respond", { groupId: target.groupId, chainId: chain.chainId, speakerBotId: turn.speakerBotId,
        turnId: turn.turnId, confirmId, toolCallId: confirmation.toolCallId, argsDigest: confirmation.argsDigest, decision });
      const latest = this.snapshot.active?.chain;
      if (this.route === route && route.conn === conn && latest?.activeTurn?.turnId === turn.turnId) {
        this.updateActive({ chain: { ...latest, activeTurn: { ...latest.activeTurn, confirmations: latest.activeTurn.confirmations.filter(item => item.confirmId !== confirmId) } } });
      }
    } finally {
      if (this.route === route && route.conn === conn) this.updateActive({ confirming: null });
    }
  }

  private hasDsh(conn: BotConnectionHandle): boolean {
    return conn.context.dshDispatch === true && conn.context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH)
      && Math.min(conn.context.policyExpiresAt, conn.context.leaseExpiresAt) > (this.options.now?.() ?? Date.now())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  invalidateDshSpeaker(nodeId: string, botId: string): void {
    if (!this.route || this.route.shared || this.route.nodeId !== nodeId) return;
    this.route.dshReads.get(botId)?.abort();
    this.route.dshReads.delete(botId);
    const dshAccess = new Map(this.snapshot.active?.dshAccess);
    if (dshAccess.delete(botId)) this.updateActive({ dshAccess });
  }

  private refreshDshSpeakers(): void {
    const route = this.route;
    const active = this.snapshot.active;
    if (!route?.conn || route.shared || active?.state !== "online" || !this.hasDsh(route.conn)) return;
    const turn = active.chain?.activeTurn;
    const speakers = new Set(active.messages.filter(m => m.senderKind === "bot" && m.metadata?.dshDispatches?.length).map(m => m.senderId));
    if (turn?.confirmations.some(c => isBotDshTool(c.toolName)) || turn?.tools?.some(t => isBotDshTool(t.toolName))) speakers.add(turn.speakerBotId);
    for (const botId of speakers) {
      if (route.dshReads.has(botId) || this.speakerHosts(route, botId)) continue;
      const speaker = this.anchors().find(a => a.nodeId === route.nodeId && a.botId === botId);
      if (speaker && active.summary?.members.some(m => m.botId === botId && m.ready && m.status === "active")) {
        void this.readDshSpeaker(route, route.conn, speaker);
      }
    }
  }

  // The group socket belongs to the anchor. Its Bot switch cannot authorize a different speaker.
  private async readDshSpeaker(route: GroupRoute, anchor: BotConnectionHandle, speaker: GroupAnchor): Promise<void> {
    const read = new AbortController();
    const reload = route.reload;
    const { botId, grantEpoch } = speaker;
    route.dshReads.set(botId, read);
    let conn: BotConnectionHandle | undefined;
    try {
      conn = anchor.context.botId === botId ? anchor : await this.dial(speaker, read.signal, () => {});
      if (!this.hasDsh(conn) || conn.context.botId !== botId) return;
      const result = parseBotDshConnectionView(await conn.rpc("bot/dsh/connection", { action: "list" }, { signal: read.signal }));
      if (!result || !conn.isOpen() || !this.hasDsh(conn) || read.signal.aborted || this.route !== route || route.conn !== anchor || route.reload !== reload) return;
      const dshAccess = new Map(this.snapshot.active?.dshAccess);
      dshAccess.set(botId, { grantEpoch, expires: Math.min(conn.context.leaseExpiresAt, conn.context.policyExpiresAt),
        hosts: new Set(result.botEnabled ? result.hosts.map(h => h.hostId) : []) });
      this.updateActive({ dshAccess });
    } catch { /* Keep the original approval in the transcript, with no action until verified. */ }
    finally {
      if (conn && conn !== anchor) conn.close(1000, "speaker-view-complete");
      if (route.dshReads.get(botId) === read) route.dshReads.delete(botId);
    }
  }

  private speakerHosts(target: BotGroupTarget, botId: string) {
    const conn = this.route?.conn;
    const active = this.snapshot.active;
    const access = active?.dshAccess?.get(botId);
    if (!conn?.isOpen() || !active || active.state !== "online" || active.shared || !sameTarget(active, target) || !this.hasDsh(conn)
      || !access || access.expires <= (this.options.now?.() ?? Date.now())
      || !this.anchors().some(a => a.botId === botId && a.nodeId === target.nodeId && a.grantEpoch === access.grantEpoch)) return null;
    return access.hosts;
  }

  canShowDshActivity(target: BotGroupTarget, hostId?: string): boolean {
    const turn = this.snapshot.active?.chain?.activeTurn;
    const hosts = turn && this.speakerHosts(target, turn.speakerBotId);
    return hostId === undefined ? !!hosts?.size : hosts?.has(hostId) === true;
  }

  dshReceiptContext(target: BotGroupTarget, receipt: BotDshDispatchReceipt): BotConnectionHandle | null {
    const conn = this.route?.conn;
    const active = this.snapshot.active;
    const message = active?.messages.find(m => m.senderKind === "bot" && m.metadata?.dshDispatches?.includes(receipt));
    return conn && message && this.speakerHosts(target, message.senderId)?.has(receipt.hostId) ? conn : null;
  }

  async update(target: BotGroupTarget, patch: BotGroupUpdateArgs): Promise<BotGroupDetail> {
    const { route, conn, active } = this.activeConnection(target);
    if (route.shared && (active.sharedRole !== "owner" || patch.title !== undefined || patch.botIds !== undefined)) throw new BotError("permission/denied");
    try {
      const detail = await this.rpc(conn, "bot/group/update", { ...patch, groupId: target.groupId });
      if (this.route !== route || route.conn !== conn || this.snapshot.active?.retired) throw new BotError("authority/unavailable");
      return this.checkSummary(target.nodeId, detail, target.groupId, route.shared);
    } finally {
      if (this.route === route && route.conn === conn) void this.hydrate(route, conn);
    }
  }

  async remove(target: BotGroupTarget, method: "bot/group/clear" | "bot/group/delete"): Promise<void> {
    const { route, conn, active } = this.activeConnection(target);
    // Collaboration owners may clear history on the group connection; dissolving stays on Gateway.
    if (route.shared && (method !== "bot/group/clear" || active.sharedRole !== "owner")) throw new BotError("permission/denied");
    await this.rpc(conn, method, { groupId: target.groupId });
    if (this.route === route && route.conn === conn) this.invalidateGroup(route, method === "bot/group/delete" ? "deleted" : "cleared");
  }

  /** Uploads one personal-group attachment through the anchor connection (`bot/attachment/*`). */
  async uploadAttachment(target: BotGroupTarget, input: {
    readonly fileName: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly signal?: AbortSignal;
    readonly onProgress?: (sentBytes: number, totalBytes: number) => void;
  }): Promise<BotAttachmentRef> {
    const { route, conn, active } = this.activeConnection(target);
    if (route.shared || target.shared) throw new BotError("permission/denied");
    const policy = active.attachmentPolicy;
    if (!policy || !route.anchor) throw new BotError("capability/unavailable");
    if (!policy.mimeTypes.includes(input.mimeType)) throw new BotError("attachment/mime-not-allowed");
    if (input.bytes.byteLength <= 0 || input.bytes.byteLength > policy.maxBytes) throw new BotError("attachment/too-large");
    const current = () => this.route === route && route.conn === conn && conn.isOpen();
    const checkCurrent = () => {
      if (input.signal?.aborted) throw new BotError("turn/cancelled");
      if (!current()) throw new BotError("authority/unavailable");
    };
    const options = { signal: input.signal };
    const sha256Hex = this.options.sha256Hex ?? (bytes => bytesToHex(sha256(bytes)));
    const digest = sha256Hex(input.bytes);
    const uploadId = `up_${b64urlEncode(await this.options.crypto.randomBytes(12))}`;
    checkCurrent();
    await conn.rpc("bot/attachment/begin", { uploadId, fileName: input.fileName, mimeType: input.mimeType,
      totalBytes: input.bytes.byteLength, sha256: digest }, options);
    try {
      let seq = 0;
      for (let offset = 0; offset < input.bytes.byteLength; offset += policy.chunkBytes) {
        checkCurrent();
        const slice = input.bytes.subarray(offset, Math.min(offset + policy.chunkBytes, input.bytes.byteLength));
        await conn.rpc("bot/attachment/chunk", { uploadId, seq: seq++, data: encodeBase64(slice) }, options);
        input.onProgress?.(offset + slice.byteLength, input.bytes.byteLength);
      }
      checkCurrent();
      const committed = await conn.rpc("bot/attachment/commit", { uploadId, sha256: digest }, options) as { attachment?: unknown };
      checkCurrent();
      const ref = committed?.attachment;
      if (!checkBotGroupAttachmentRef(ref)) throw new BotError("protocol/bad-frame");
      const attachment = ref as BotAttachmentRef;
      if (attachment.sha256 !== digest || attachment.bytes !== input.bytes.byteLength || attachment.mimeType !== input.mimeType) {
        throw new BotError("protocol/bad-frame");
      }
      route.uploads.set(attachment.attachmentId, attachment);
      return attachment;
    } catch (error) {
      if (conn.isOpen()) await conn.rpc("bot/attachment/abort", { uploadId }).catch(() => undefined);
      if (input.signal?.aborted) throw new BotError("turn/cancelled");
      throw error;
    }
  }

  /** Reverts one memory capsule item on the route anchor's personal connection. */
  async undoMemoryEvent(target: BotGroupTarget, messageId: string, eventId: string): Promise<void> {
    const { route, conn, active } = this.activeConnection(target);
    const message = active.messages.find(item => item.messageId === messageId);
    const event = message?.metadata?.memoryEvents?.find(item => item.eventId === eventId);
    if (route.shared || !message || !event || !route.anchor || conn.context.botId !== route.anchor.botId
      || !canUndoGroupMemoryEvent(active, message, event)) throw new BotError("permission/denied");
    if (active.undoneMemoryEventIds?.includes(eventId)) return;
    const revision = route.revision;
    let valid: boolean;
    if (event.action === "created") {
      const raw = await conn.rpc("bot/memory/delete", { scope: event.scope, memoryId: event.memoryId });
      const parsed = parseBotMemoryDeleteResponse(raw);
      valid = Boolean(parsed && parsed.memoryId === event.memoryId && parsed.scope === event.scope);
    } else {
      if (!event.previousContent) throw new BotError("memory/not-found");
      const raw = await conn.rpc("bot/memory/upsert", {
        scope: event.scope, memoryId: event.memoryId, content: event.previousContent,
        ...(event.previousCategory ? { category: event.previousCategory } : {}),
        ...(event.previousPinned !== undefined ? { pinned: event.previousPinned } : {}),
        ...(event.previousLocked !== undefined ? { locked: event.previousLocked } : {}),
      });
      const parsed = parseBotMemoryUpsertResponse(raw);
      valid = Boolean(parsed && parsed.item.memoryId === event.memoryId && parsed.item.scope === event.scope);
    }
    if (this.route !== route || route.conn !== conn || route.revision !== revision) throw new BotError("authority/unavailable");
    if (!valid) throw new BotError("protocol/bad-frame");
    const undone = this.snapshot.active?.undoneMemoryEventIds ?? [];
    if (!undone.includes(eventId)) this.updateActive({ undoneMemoryEventIds: [...undone, eventId] });
  }

  /**
   * Gateway creates collaboration groups with the runtime defaults. The chosen reply settings are applied once
   * the new group's own connection is online, using its runtime revision. Resolves `false` when not saved.
   */
  queueSharedReplySettings(target: BotGroupTarget, settings: GroupReplySettings, scope: number): Promise<boolean> {
    if (!target.shared || this.snapshot.scope !== scope || this.sharedGroups.get(target.groupId)?.nodeId !== target.nodeId) {
      return Promise.resolve(false);
    }
    this.dropPendingReply();
    return new Promise(resolve => {
      let settled = false;
      const pending: PendingReplySettings = {
        ...settings, scope, target: { nodeId: target.nodeId, groupId: target.groupId, shared: true },
        timer: setTimeout(() => this.dropPendingReply(pending), REPLY_SETTINGS_TIMEOUT_MS),
        settle: applied => {
          if (settled) return;
          settled = true;
          clearTimeout(pending.timer);
          if (this.pendingReply === pending) this.pendingReply = null;
          resolve(applied);
        },
      };
      this.pendingReply = pending;
      const route = this.route;
      if (route?.shared && sameTarget(route, pending.target) && this.snapshot.active?.state === "online") void this.applyPendingReply(route);
    });
  }

  private dropPendingReply(only?: PendingReplySettings, keep?: BotGroupTarget): void {
    const pending = this.pendingReply;
    if (!pending || (only && pending !== only) || (keep && sameTarget(pending.target, keep))) return;
    pending.settle(false);
  }

  private async applyPendingReply(route: GroupRoute): Promise<void> {
    const pending = this.pendingReply;
    const active = this.snapshot.active;
    if (!pending || !sameTarget(route, pending.target) || this.route !== route) return;
    if (this.snapshot.scope !== pending.scope) return pending.settle(false);
    const record = active?.summary?.group;
    if (!record || active.state !== "online" || active.sharedRole !== "owner") return;
    // Take ownership so the hydrate after `update` does not apply it again.
    this.pendingReply = null;
    const maxChainReplies = Math.min(pending.maxChainReplies, active.limits?.maxChainReplies ?? BOT_GROUP_MAX_CHAIN_REPLIES);
    if (record.routingMode === pending.routingMode && record.maxChainReplies === maxChainReplies) return pending.settle(true);
    try {
      await this.update(pending.target, { groupId: record.groupId, expectedRevision: record.revision,
        routingMode: pending.routingMode, maxChainReplies });
      pending.settle(this.snapshot.scope === pending.scope);
    } catch {
      pending.settle(false);
    }
  }

  async memory<M extends Extract<BotGroupRpcMethod, `bot/group/memory/${string}`>>(target: BotGroupTarget, method: M,
    args: Omit<BotGroupRpcArgsMap[M], "groupId">, signal?: AbortSignal): Promise<BotGroupRpcResultMap[M]> {
    const { route, conn, active } = this.activeConnection(target);
    if (route.shared && active.sharedRole !== "owner"
      && (method === "bot/group/memory/clear" || "locked" in args)) throw new BotError("permission/denied");
    const revision = route.revision;
    const result = await this.rpc(conn, method, { ...args, groupId: target.groupId } as BotGroupRpcArgsMap[M], signal);
    if (this.route !== route || route.conn !== conn || route.revision !== revision || this.snapshot.active?.state !== "online") {
      throw new BotError("authority/unavailable");
    }
    if (("items" in result && result.items.some(item => item.groupId !== target.groupId)) || ("item" in result && result.item.groupId !== target.groupId)) {
      throw new BotError("protocol/bad-frame");
    }
    return result;
  }
}
