import {
  BOT_CAP_DSH_DISPATCH, BOT_CAP_GROUPS, BotError, b64urlEncode, isBotGroupId,
  parseBotGroupRpcArgs, parseBotGroupRpcResult,
  type AppBotDirectoryItem, type BotAccessRevokedReason, type BotConfirmDecision, type BotDshDispatchReceipt,
  type BotGroupCreateArgs, type BotGroupDetail, type BotGroupRpcArgsMap, type BotGroupRpcMethod,
  type BotGroupRpcResultMap, type BotGroupSummary, type BotGroupUpdateArgs, type BotGroupsContext,
  type BotPersonalItem, type BotPushFrame,
} from "@dsh-mobile/protocol";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import { connectBotSession, type BotConnectionHandle } from "../transport/bot-connection.ts";
import { botCacheOwnerKey, type BotCacheRegistration } from "./bot-cache.ts";
import { botDshApprovalTarget, isBotDshWriteTool } from "./bot-dsh-view.ts";
import { groupMemberGrants, sameGroupGrants } from "./bot-group-cache.ts";
import { applyGroupFrame, mergeGroupMessages, type GroupChainFrame, type GroupTranscript } from "./bot-group-transcript.ts";
import type { BotStoreOptions } from "./bot-store.ts";

const GROUP_HISTORY_LIMIT = 30;
const RECONNECT_DELAYS = [1_000, 3_000, 10_000, 30_000] as const;
const GROUP_HOME_REFRESH_MS = 20_000;

export interface BotGroupTarget { readonly nodeId: string; readonly groupId: string }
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

export interface ActiveBotGroup extends BotGroupTarget, GroupTranscript {
  readonly contentGeneration: number;
  readonly state: "connecting" | "online" | "offline" | "unavailable";
  readonly summary: BotGroupSummary | null;
  readonly limits: BotGroupsContext | null;
  readonly nextCursor: string | null;
  readonly loadingHistory: boolean;
  readonly pending: PendingSend | null;
  readonly cancelling: boolean;
  readonly confirming: string | null;
  readonly error: string | null;
  readonly notice: string | null;
}

export interface BotGroupsSnapshot {
  readonly scope: number | null;
  readonly nodes: readonly BotGroupNode[];
  readonly groups: readonly BotGroupSummary[];
  readonly refreshing: boolean;
  readonly directoryError: string | null;
  readonly active: ActiveBotGroup | null;
}

export const EMPTY_BOT_GROUPS: BotGroupsSnapshot = { scope: null, nodes: [], groups: [], refreshing: false, directoryError: null, active: null };

interface GroupRoute extends BotGroupTarget {
  abort: AbortController | null;
  conn: BotConnectionHandle | null;
  anchor: GroupAnchor | null;
  cachedPreview: boolean;
  reload: number;
  revision: number;
  frames: GroupChainFrame[] | null;
  retry: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export function groupErrorMessage(error: unknown): string {
  if (!(error instanceof BotError)) return "暂时无法连接群聊，请重试。";
  switch (error.code) {
    case "capability/unavailable": return "此节点暂未开放 Bot 群聊。";
    case "group/busy": return "群聊正在回复，请等候或停止当前回复。";
    case "group/conflict": return "群聊设置已更新。请读取最新设置后再保存。";
    case "group/limit-exceeded": return "已达到此节点的群聊或成员上限。";
    case "group/member-invalid": return "所选 Bot 已失效或不属于同一节点，请重新选择。";
    case "group/not-found": return "此群聊已删除或无法访问。";
    case "group/forbidden":
    case "permission/denied": return "当前账号无法访问此群聊。";
    case "turn/quota-exceeded": return "今日 Bot 交互额度已用完。";
    case "memory/secret-rejected": return "记忆似乎包含凭据或密钥，请移除后再保存。";
    case "memory/locked": return "请先解锁这条记忆。";
    case "memory/limit-exceeded": return "已达到群聊记忆上限。";
    case "memory/not-found": return "这条记忆已删除。";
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

function sameTarget(a: BotGroupTarget | undefined | null, b: BotGroupTarget): boolean {
  return a?.nodeId === b.nodeId && a.groupId === b.groupId;
}

function groupKey({ nodeId, groupId }: BotGroupTarget): string {
  return `${nodeId}:${groupId}`;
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
  private homeVisible = false;
  private homeTimer: ReturnType<typeof setTimeout> | null = null;
  private discovery: AbortController | null = null;
  private readonly createRequests = new Set<AbortController>();
  private route: GroupRoute | null = null;
  private readonly options: BotStoreOptions;

  constructor(options: BotStoreOptions) {
    this.options = options;
  }

  readonly getSnapshot = (): BotGroupsSnapshot => this.snapshot;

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
    for (const request of this.createRequests) request.abort();
    this.createRequests.clear();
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
  }

  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    if (foreground) {
      void this.refreshDirectory();
      if (this.route && this.snapshot.active?.state !== "unavailable") void this.dialRoute(this.route);
    } else {
      this.stopDiscovery();
      if (this.route && this.snapshot.active?.state !== "unavailable") {
        this.closeRouteSocket(this.route);
        this.markOffline(null);
      }
    }
  }

  setHomeVisible(visible: boolean): void {
    if (this.homeVisible === visible) return;
    this.homeVisible = visible;
    if (visible) void this.refreshDirectory();
    else this.stopDiscovery();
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
    for (const nodeId of this.checkedNodes.keys()) {
      if (anchors.some(anchor => anchor.nodeId === nodeId)) continue;
      this.checkedNodes.delete(nodeId);
      this.options.cache.reconcileNodeGroups(nodeId, new Set());
      for (const [key, summary] of this.summaries) {
        if (summary.group.nodeId === nodeId) this.summaries.delete(key);
      }
    }
    for (const summary of this.summaries.values()) {
      const previous = groupMemberGrants(summary, previousDirectory);
      const current = groupMemberGrants(summary, grants);
      if (previous && !sameGroupGrants(previous, current)) this.invalidateGroup(summary.group, "configuration");
    }
    const route = this.route;
    if (route?.cachedPreview && !this.options.cache.getGroups().some(entry => sameTarget(entry.summary.group, route))) {
      route.cachedPreview = false;
      this.updateActive({ contentGeneration: ++route.revision, summary: null, messages: [] });
    }
    if (route && previousAnchors.some(anchor => anchor.nodeId === route.nodeId) && !anchors.some(anchor => anchor.nodeId === route.nodeId)) {
      this.unavailable(route, new BotError("group/forbidden"));
    } else if (route?.anchor && !currentKeys.has(`${route.anchor.nodeId}:${route.anchor.botId}:${route.anchor.grantEpoch}`)) {
      this.closeRouteSocket(route);
      this.updateActive({ contentGeneration: ++route.revision });
      this.markOffline("Bot 授权已变更，正在核对群聊。");
      if (this.foreground) void this.dialRoute(route);
    } else if (route && !route.conn && !route.abort && this.snapshot.active?.state !== "unavailable" && this.foreground) {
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
    for (const summary of this.summaries.values()) {
      if (summary.group.nodeId === nodeId && summary.members.some(member => member.botId === botId && member.status === "active")) {
        this.invalidateGroup(summary.group, "configuration");
      }
    }
    const nodeHasAnchor = this.anchors().some(anchor => anchor.nodeId === nodeId);
    if (!nodeHasAnchor) {
      this.checkedNodes.delete(nodeId);
      this.options.cache.reconcileNodeGroups(nodeId, new Set());
      for (const [key, summary] of this.summaries) if (summary.group.nodeId === nodeId) this.summaries.delete(key);
    }
    const route = this.route;
    if (route?.nodeId === nodeId && !nodeHasAnchor) {
      this.unavailable(route, new BotError("group/forbidden"));
    } else if (route?.anchor?.nodeId === nodeId && route.anchor.botId === botId) {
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
    const groups = new Map(this.options.cache.getGroups().map(entry => [groupKey(entry.summary.group), entry.summary]));
    for (const [key, summary] of this.summaries) groups.set(key, summary);
    this.publish({ ...patch, nodes, groups: [...groups.values()].sort((a, b) =>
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
    if (!this.homeVisible || !this.foreground || this.discovery || !this.registration) return;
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
    const cached = this.options.cache.getGroups().find(entry => groupKey(entry.summary.group) === key);
    const route: GroupRoute = { ...target, abort: null, conn: null, anchor: null, cachedPreview: Boolean(cached),
      reload: 0, revision: 0, frames: null, retry: 0, timer: null };
    this.route = route;
    this.publish({ active: {
      ...target, contentGeneration: route.revision, state: "connecting", summary: this.summaries.get(key) ?? cached?.summary ?? null, limits: null,
      messages: cached?.history?.messages ?? [], nextCursor: null, loadingHistory: false, cursor: null, chain: null,
      pending: null, cancelling: false, confirming: null, error: null, notice: null,
    } });
    if (this.foreground) void this.dialRoute(route);
  }

  close(target: BotGroupTarget): void {
    if (!this.route || !sameTarget(this.route, target)) return;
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
    void this.dialRoute(route);
  }

  private closeRouteSocket(route: GroupRoute): void {
    route.reload++;
    if (route.timer) clearTimeout(route.timer);
    route.timer = null;
    route.frames = null;
    const { conn, abort } = route;
    route.conn = null;
    route.abort = null;
    route.anchor = null;
    conn?.close(1000, "group-route-released");
    abort?.abort();
  }

  private markOffline(error: string | null): void {
    const pending = this.snapshot.active?.pending;
    this.updateActive({ state: "offline", chain: null, cursor: null, nextCursor: null, loadingHistory: false,
      cancelling: false, confirming: null, pending: pending ? { ...pending, status: "unknown" } : null, error });
  }

  private retryRoute(route: GroupRoute): void {
    if (!this.foreground || this.route !== route || route.timer) return;
    const delay = RECONNECT_DELAYS[Math.min(route.retry++, RECONNECT_DELAYS.length - 1)]!;
    route.timer = setTimeout(() => { route.timer = null; void this.dialRoute(route); }, delay);
  }

  private async dialRoute(route: GroupRoute): Promise<void> {
    if (this.route !== route || route.conn || route.abort || !this.foreground) return;
    const anchor = this.anchors().find(item => item.nodeId === route.nodeId);
    if (!anchor) {
      this.markOffline("暂时没有可连接的同节点 Bot。");
      return;
    }
    if (route.timer) clearTimeout(route.timer);
    route.timer = null;
    const request = new AbortController();
    route.abort = request;
    route.anchor = anchor;
    this.updateActive({ state: "connecting", error: null });
    try {
      const conn = await this.dial(anchor, request.signal, frame => this.onPush(route.nodeId, route, frame), () => {
        if (this.route !== route || route.abort !== request) return;
        this.closeRouteSocket(route);
        this.markOffline("群聊连接已中断。");
        this.retryRoute(route);
      });
      if (this.route !== route || route.abort !== request || !conn.isOpen()) {
        conn.close(1000, "stale-group-route");
        return;
      }
      route.conn = conn;
      this.checkedNodes.set(route.nodeId, conn.context.groups!);
      await this.hydrate(route, conn);
    } catch (error) {
      if (route.abort !== request || this.route !== route) return;
      this.closeRouteSocket(route);
      if (inaccessible(error)) this.unavailable(route, error);
      else { this.markOffline(groupErrorMessage(error)); this.retryRoute(route); }
    }
  }

  private async dial(anchor: GroupAnchor, signal: AbortSignal, onPush: (frame: BotPushFrame) => void, onClosed = () => {}): Promise<BotConnectionHandle> {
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
    if (!time.ok || !current()) throw new BotError("authority/unavailable");
    const result = await account.connectBot({ nodeId: anchor.nodeId, botId: anchor.botId, registrationId: registration.registrationId, signal });
    if (!current()) throw new BotError("authority/unavailable");
    if (!result.ok) {
      if (result.status === 403 || result.code === "permission/denied") {
        this.retireAnchor(anchor.nodeId, anchor.botId);
        throw new BotError("permission/denied");
      }
      throw new BotError("authority/unavailable");
    }
    const conn = await connectBotSession({
      ...result.value, crypto: this.options.crypto, publicTransport: this.options.publicTransport,
      pinnedTransport: this.options.pinnedTransport, verify: this.options.verify, sha256Hex: this.options.sha256Hex,
      heartbeatIntervalMs: this.options.heartbeatIntervalMs, generation, isCurrent: current,
      time: () => account.sampleTrustedTime(), groups: true, signal, onPush,
      onRevoked: frame => this.retireAnchor(frame.nodeId, frame.botId, frame.reason), onClosed,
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

  private checkSummary<T extends BotGroupSummary>(nodeId: string, summary: T, groupId?: string): T {
    const group = summary.group;
    if (group.nodeId !== nodeId || (groupId !== undefined && group.groupId !== groupId)
      || group.ownerAccountId !== this.options.account.getAuthorizedSession()?.accountId || group.status !== "active"
      || group.visibilityMode !== "single_account") {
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
    if (!active?.summary) return;
    const latestMessage = active.messages.at(-1) ?? null;
    const summary = { ...active.summary, latestMessage, running: active.chain !== null };
    this.remember(summary, { items: active.messages, partial: active.nextCursor !== null });
    this.publishHome();
  }

  private async hydrate(route: GroupRoute, conn: BotConnectionHandle): Promise<void> {
    const sequence = ++route.reload;
    const current = () => this.route === route && route.conn === conn && sequence === route.reload;
    const { groupId } = route;
    this.updateActive({ state: "connecting", loadingHistory: false, error: null });
    try {
      const detail = this.checkSummary(route.nodeId, await this.rpc(conn, "bot/group/get", { groupId }), groupId);
      if (!current()) return;
      route.frames = [];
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
      this.updateActive({ summary: summaryFor(detail), limits: conn.context.groups ?? null, chain, cursor,
        messages: page.items, nextCursor: page.nextCursor, pending: chain && pending?.requestId === chain.requestId ? null : pending ?? null });
      for (const frame of frames ?? []) this.applyFrame(frame, false);
      this.updateActive({ state: "online" });
      route.retry = 0;
      route.cachedPreview = false;
      this.rememberTranscript();
    } catch (error) {
      if (!current()) return;
      if (inaccessible(error)) this.unavailable(route, error);
      else {
        this.closeRouteSocket(route);
        this.markOffline(groupErrorMessage(error));
        this.retryRoute(route);
      }
    }
  }

  private unavailable(route: GroupRoute, error: unknown): void {
    this.closeRouteSocket(route);
    this.options.cache.retireGroup(route.nodeId, route.groupId);
    this.summaries.delete(groupKey(route));
    this.updateActive({ contentGeneration: ++route.revision, state: "unavailable", summary: null, limits: null, messages: [], chain: null, cursor: null, nextCursor: null,
      loadingHistory: false, pending: null, cancelling: false, confirming: null, error: groupErrorMessage(error) });
    this.publishHome();
  }

  private onPush(nodeId: string, route: GroupRoute | null, frame: BotPushFrame): void {
    if (frame.t === "bot/group/changed") {
      this.invalidateGroup({ nodeId, groupId: frame.groupId }, frame.change);
      return;
    }
    if (!route || route !== this.route || !route.conn || !("groupId" in frame) || frame.groupId !== route.groupId) return;
    if (route.frames) route.frames.push(frame);
    else this.applyFrame(frame, this.snapshot.active?.state === "online");
  }

  private invalidateGroup(target: BotGroupTarget, change: "configuration" | "cleared" | "deleted"): void {
    const { nodeId, groupId } = target;
    this.nodeRevisions.set(nodeId, (this.nodeRevisions.get(nodeId) ?? 0) + 1);
    this.options.cache.retireGroup(nodeId, groupId);
    const key = groupKey(target);
    this.summaries.delete(key);
    const route = this.route;
    if (route && sameTarget(route, target)) {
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
    const next = applyGroupFrame(active, frame);
    if (next === active) return;
    const pending = frame.t === "bot/group/chain/started" && active.pending?.requestId === frame.requestId ? null : active.pending;
    let notice = active.notice;
    if (frame.t === "bot/group/chain/started") notice = null;
    if (frame.t === "bot/group/chain/terminal") {
      notice = frame.reason === "mention_required" ? "这条消息已保存。请使用 @ 指定要回复的 Bot。"
        : frame.status === "cancelled" ? "已停止本轮回复。"
          : frame.status === "partial" ? "本轮部分 Bot 未能回复。"
            : frame.status === "failed" ? groupErrorMessage(frame.error ? new BotError(frame.error.code) : null) : null;
    }
    this.updateActive({ ...next, pending, notice });
    if (persist && (next.messages !== active.messages || frame.t === "bot/group/chain/terminal")) this.rememberTranscript();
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
    } catch (error) {
      if (current()) this.updateActive({ error: groupErrorMessage(error) });
    } finally {
      if (current()) this.updateActive({ loadingHistory: false });
    }
  }

  async send(target: BotGroupTarget, text: string, mentions: readonly string[]): Promise<boolean> {
    const { active, route, conn } = this.activeConnection(target);
    if (active.pending || active.chain) return false;
    const revision = route.revision;
    const requestId = `gr_${b64urlEncode(await this.options.crypto.randomBytes(16))}`;
    if (this.route !== route || route.conn !== conn || route.revision !== revision || this.snapshot.active?.pending || this.snapshot.active?.chain
      || this.snapshot.active?.state !== "online") return false;
    this.updateActive({ pending: { requestId, status: "sending" }, notice: null, error: null });
    try {
      const result = await this.rpc(conn, "bot/group/turn/send", { groupId: target.groupId, requestId, text, mentions });
      if (this.route !== route || route.conn !== conn) return true;
      if (route.revision !== revision) {
        if (this.snapshot.active?.pending?.requestId === requestId) this.updateActive({ pending: null });
        return true;
      }
      if (result.message && (result.message.groupId !== target.groupId || result.message.chainId !== result.chainId
        || result.message.senderKind !== "account")) throw new BotError("protocol/bad-frame");
      const current = this.snapshot.active;
      if (!current || current.state === "unavailable") return true;
      if (result.message) this.updateActive({ messages: mergeGroupMessages(current.messages, [result.message]) });
      if (current.pending?.requestId === requestId) {
        this.updateActive({ pending: null });
        if (!current.chain && current.cursor?.chainId !== result.chainId) void this.hydrate(route, conn);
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
    if (!active.chain || active.cancelling) return;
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
    const chain = active.chain;
    const turn = chain?.activeTurn;
    const confirmation = turn?.confirmations.find(item => item.confirmId === confirmId);
    if (!chain || !turn || !confirmation || active.confirming || confirmation.expiresAt <= (this.options.now?.() ?? Date.now())) return;
    if (isBotDshWriteTool(confirmation.toolName) && (!this.hasDsh(conn)
      || (decision.approved && (decision.grantScope === "turn" || !botDshApprovalTarget(confirmation))))) throw new BotError("permission/denied");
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
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  dshReceiptContext(target: BotGroupTarget, receipt: BotDshDispatchReceipt): BotConnectionHandle | null {
    const conn = this.route?.conn;
    const active = this.snapshot.active;
    return conn?.isOpen() && active?.state === "online" && sameTarget(active, target) && this.hasDsh(conn)
      && active.messages.some(message => message.metadata?.dshDispatches?.includes(receipt)) ? conn : null;
  }

  async update(target: BotGroupTarget, patch: BotGroupUpdateArgs): Promise<BotGroupDetail> {
    const { route, conn } = this.activeConnection(target);
    try {
      const detail = await this.rpc(conn, "bot/group/update", { ...patch, groupId: target.groupId });
      return this.checkSummary(target.nodeId, detail, target.groupId);
    } finally {
      if (this.route === route && route.conn === conn) void this.hydrate(route, conn);
    }
  }

  async remove(target: BotGroupTarget, method: "bot/group/clear" | "bot/group/delete"): Promise<void> {
    const { route, conn } = this.activeConnection(target);
    await this.rpc(conn, method, { groupId: target.groupId });
    if (this.route === route && route.conn === conn) this.invalidateGroup(target, method === "bot/group/delete" ? "deleted" : "cleared");
  }

  async memory<M extends Extract<BotGroupRpcMethod, `bot/group/memory/${string}`>>(target: BotGroupTarget, method: M,
    args: Omit<BotGroupRpcArgsMap[M], "groupId">, signal?: AbortSignal): Promise<BotGroupRpcResultMap[M]> {
    const { route, conn } = this.activeConnection(target);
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
