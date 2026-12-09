/**
 * Per-node account library (L1 account memory + account Skills) reached from the home drawer.
 *
 * L1 memories and private Skills live in each Bot node's own SQLite, so they are only
 * reachable over an authenticated `/bot/v1` connection to some personal Bot on that node.
 * This store borrows one ready personal Bot per node as the connection anchor, reusing the
 * existing `POST /api/v1/bot-connect` lease + `connectBotSession` handshake (no new protocol).
 *
 * Isolation: every connection is fenced by login owner, platform transport generation, phone
 * registration (id + epoch), personal Bot directory scope and the anchor's `grantEpoch`.
 * Disconnects, account switches, registration changes and anchor loss/revocation retire the
 * connection and bump `active.generation`, so request adapters handed to the UI fail closed.
 */
import {
  BOT_CAP_MEMORY,
  BOT_CAP_SKILLS,
  BotError,
  parseBotMemoryClearResponse,
  parseBotMemoryDeleteResponse,
  parseBotMemoryListResponse,
  parseBotMemorySearchResponse,
  parseBotMemoryUpsertResponse,
  parseBotSkillDeleteResponse,
  parseBotSkillGetResponse,
  parseBotSkillListResponse,
  parseBotSkillUpsertResponse,
  type BotAccessRevokedFrame,
  type BotAccessRevokedReason,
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
  type BotRpcArgsMap,
  type BotRpcMethod,
  type BotSkillDeleteResponse,
  type BotSkillDetail,
  type BotSkillListResponse,
  type BotSkillSource,
  type BotSkillUpsertArgs,
  type BotSkillUpsertResponse,
} from "@dsh-mobile/protocol";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import {
  connectBotSession,
  type BotConnectionCloseInfo,
  type BotConnectionHandle,
  type BotConnectSessionOptions,
} from "../transport/bot-connection.ts";
import { botCacheOwnerKey, type BotCacheRegistration } from "./bot-cache.ts";
import { humanizeBotRpcError, type BotStore, type BotStoreOptions, type BotStoreSnapshot } from "./bot-store.ts";

export interface BotAccountLibraryOptions extends Pick<BotStoreOptions,
  "crypto" | "publicTransport" | "pinnedTransport" | "sha256Hex" | "verify" | "heartbeatIntervalMs"> {
  readonly account: Pick<BotStoreOptions["account"],
    "getAuthorizedSession" | "connectBot" | "ensureBusinessTime" | "sampleTrustedTime" | "currentGeneration">;
  /** Source of the Bot directory and personal Bot directory (and its authorization scope). */
  readonly bots: Pick<BotStore, "getSnapshot" | "subscribe">;
  /** Test seam; defaults to the App's `/bot/v1` handshake. */
  readonly connect?: (options: BotConnectSessionOptions) => Promise<BotConnectionHandle>;
}

export interface BotAccountLibraryNode {
  readonly nodeId: string;
  readonly label: string;
  readonly online: boolean;
  /** Number of ready personal Bots on this node that can serve as the connection anchor. */
  readonly anchors: number;
}

export type BotAccountLibraryState = "connecting" | "online" | "offline" | "unavailable";

export interface BotAccountLibraryActive {
  readonly nodeId: string;
  readonly label: string;
  /** Personal Bot directory scope this node page was opened under. */
  readonly scope: number;
  /** Bumped on every dial and retirement; UI keys request adapters and pages by it. */
  readonly generation: number;
  readonly state: BotAccountLibraryState;
  readonly botId: string | null;
  readonly botName: string | null;
  /** Present only when `bot/v1/memory` was negotiated and the node enabled memory. */
  readonly memory: { readonly maxPerScope: number } | null;
  /** True only when `bot/v1/skills` was negotiated and the node enabled Skills. */
  readonly skills: boolean;
  readonly error: string | null;
}

export interface BotAccountLibrarySnapshot {
  readonly scope: number | null;
  readonly nodes: readonly BotAccountLibraryNode[];
  readonly active: BotAccountLibraryActive | null;
}

export const EMPTY_BOT_ACCOUNT_LIBRARY: BotAccountLibrarySnapshot = { scope: null, nodes: [], active: null };

interface Anchor {
  readonly nodeId: string;
  readonly botId: string;
  readonly grantEpoch: number;
  readonly label: string;
  readonly botName: string;
  readonly online: boolean;
}

interface Attempt {
  readonly request: AbortController;
  readonly anchor: Anchor;
  readonly ownerKey: string;
  readonly scope: number;
  readonly registration: BotCacheRegistration;
  conn: BotConnectionHandle | null;
}

type LibrarySource = Pick<BotStoreSnapshot, "directoryStatus" | "bots" | "personal">;

/** Drawer entry: a current personal Bot directory scope with at least one ready personal Bot. */
export function showsAccountLibraryEntry(snapshot: LibrarySource | null | undefined): boolean {
  return Boolean(snapshot && snapshot.personal.scope !== null && snapshot.directoryStatus !== "unsupported"
    && snapshot.personal.directory?.bots.some(bot => bot.state === "ready"));
}

function anchorKey(anchor: Pick<Anchor, "nodeId" | "botId">): string {
  return `${anchor.nodeId}:${anchor.botId}`;
}

function sameAnchor(a: Anchor, b: Anchor): boolean {
  return a.nodeId === b.nodeId && a.botId === b.botId && a.grantEpoch === b.grantEpoch;
}

function anchorWasRevoked(reason: BotAccessRevokedReason): boolean {
  return reason !== "lease_expired" && reason !== "policy_expired" && reason !== "time_untrusted";
}

function stale(): BotError {
  return new BotError("authority/unavailable", "连接已变更，请重新进入此节点。");
}

export class BotAccountLibraryStore {
  private snapshot: BotAccountLibrarySnapshot = EMPTY_BOT_ACCOUNT_LIBRARY;
  private readonly listeners = new Set<() => void>();
  private readonly options: BotAccountLibraryOptions;
  private readonly blocked = new Map<string, number>();
  private registration: BotCacheRegistration | null = null;
  private attempt: Attempt | null = null;
  private generation = 0;
  private foreground = true;
  private paused = false;
  private nodesKey = "";

  constructor(options: BotAccountLibraryOptions) {
    this.options = options;
    options.bots.subscribe(() => this.sync());
    this.sync();
  }

  readonly getSnapshot = (): BotAccountLibrarySnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(patch: Partial<BotAccountLibrarySnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  private updateActive(patch: Partial<BotAccountLibraryActive>): void {
    const active = this.snapshot.active;
    if (active) this.publish({ active: { ...active, ...patch } });
  }

  /** Mirrors `BotStore.confirmRegistration`: a changed registration retires the open node. */
  confirmRegistration(registration: BotCacheRegistration | null): void {
    if (this.registration?.registrationId === registration?.registrationId && this.registration?.epoch === registration?.epoch) return;
    this.registration = registration;
    this.blocked.clear();
    this.retire("unavailable", "手机登记已更新，请重新进入。");
    this.sync();
  }

  /** Synchronous fence on logout, account switch or session expiry. */
  invalidate(): void {
    this.registration = null;
    this.blocked.clear();
    this.retire("unavailable", "登录已变更，请重新进入。");
    this.sync();
  }

  private anchors(source: LibrarySource = this.options.bots.getSnapshot()): readonly Anchor[] {
    if (source.personal.scope === null) return [];
    const personal = source.personal.directory?.bots ?? [];
    const result: Anchor[] = [];
    for (const item of source.bots) {
      const botId = item.bot.botId;
      const ready = personal.find(bot => bot.nodeId === item.nodeId && bot.botId === botId && bot.state === "ready");
      if (!ready || this.blocked.get(anchorKey({ nodeId: item.nodeId, botId })) === item.grantEpoch) continue;
      result.push({ nodeId: item.nodeId, botId, grantEpoch: item.grantEpoch, label: item.nodeDisplayName || item.nodeId,
        botName: ready.displayName || item.bot.displayName || botId, online: item.presence === "online" });
    }
    return result.sort((a, b) => Number(b.online) - Number(a.online) || a.botId.localeCompare(b.botId));
  }

  private sync(): void {
    const source = this.options.bots.getSnapshot();
    const scope = source.personal.scope;
    const anchors = this.anchors(source);
    if (scope !== this.snapshot.scope) this.blocked.clear();
    const active = this.snapshot.active;
    if (active && (active.state !== "unavailable" || this.attempt)) {
      const current = this.attempt?.anchor;
      if (active.scope !== scope) this.retire("unavailable", "账号或手机登记已变更，请重新进入。");
      else if (!anchors.some(anchor => anchor.nodeId === active.nodeId)) this.retire("unavailable", "此节点暂时没有可用的个人 Bot。");
      else if (current && !anchors.some(anchor => sameAnchor(anchor, current))) {
        this.retire("unavailable", "当前借用的个人 Bot 已失效或授权已变更，请重新连接。");
      }
    }
    const byNode = new Map<string, BotAccountLibraryNode>();
    for (const anchor of anchors) {
      const node = byNode.get(anchor.nodeId);
      byNode.set(anchor.nodeId, node
        ? { ...node, online: node.online || anchor.online, anchors: node.anchors + 1 }
        : { nodeId: anchor.nodeId, label: anchor.label, online: anchor.online, anchors: 1 });
    }
    const nodes = [...byNode.values()];
    const nodesKey = JSON.stringify(nodes);
    if (scope === this.snapshot.scope && nodesKey === this.nodesKey) return;
    this.nodesKey = nodesKey;
    this.publish({ scope, nodes });
  }

  /** Opens the page for one node and dials an anchor Bot on it. */
  open(nodeId: string, scope: number): void {
    const source = this.options.bots.getSnapshot();
    if (source.personal.scope === null || source.personal.scope !== scope) return;
    const active = this.snapshot.active;
    if (active?.nodeId === nodeId && active.scope === scope && (active.state === "connecting" || active.state === "online")) return;
    const node = this.snapshot.nodes.find(item => item.nodeId === nodeId);
    if (!node) return;
    this.dropAttempt();
    this.paused = false;
    this.publish({ active: { nodeId, label: node.label, scope, generation: ++this.generation, state: "connecting",
      botId: null, botName: null, memory: null, skills: false, error: null } });
    void this.dial();
  }

  /** Retries the current node with whichever ready anchor is currently authorized. */
  reconnect(): void {
    const active = this.snapshot.active;
    if (!active || this.attempt || active.scope !== this.options.bots.getSnapshot().personal.scope) return;
    if (!this.snapshot.nodes.some(node => node.nodeId === active.nodeId)) return;
    this.paused = false;
    void this.dial();
  }

  /** Leaves the node page: closes the connection and forgets the node. */
  close(): void {
    this.dropAttempt();
    this.paused = false;
    if (this.snapshot.active) {
      this.generation++;
      this.publish({ active: null });
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    const active = this.snapshot.active;
    if (!foreground) {
      if (active && this.attempt) {
        this.retire("offline", null);
        this.paused = true;
      }
    } else if (active && this.paused && active.state === "offline") {
      this.paused = false;
      void this.dial();
    }
  }

  private dropAttempt(): void {
    const attempt = this.attempt;
    this.attempt = null;
    if (!attempt) return;
    attempt.request.abort();
    attempt.conn?.close(1000, "account-library-released");
  }

  private retire(state: "offline" | "unavailable", error: string | null): void {
    this.dropAttempt();
    if (!this.snapshot.active) return;
    this.updateActive({ state, error, generation: ++this.generation, memory: null, skills: false,
      ...(state === "unavailable" ? { botId: null, botName: null } : {}) });
  }

  private block(anchor: Anchor): void {
    this.blocked.set(anchorKey(anchor), anchor.grantEpoch);
  }

  private isCurrent(attempt: Attempt): boolean {
    const { account, bots } = this.options;
    const owner = account.getAuthorizedSession();
    const conn = attempt.conn;
    return this.attempt === attempt && !attempt.request.signal.aborted
      && owner !== null && botCacheOwnerKey(owner) === attempt.ownerKey
      && this.registration?.registrationId === attempt.registration.registrationId
      && this.registration.epoch === attempt.registration.epoch
      && bots.getSnapshot().personal.scope === attempt.scope
      && this.anchors().some(anchor => sameAnchor(anchor, attempt.anchor))
      && (!conn || (conn.isOpen() && platformGenerationMatches(conn.generation, account.currentGeneration())));
  }

  private async dial(): Promise<void> {
    const active = this.snapshot.active;
    if (!active || this.attempt) return;
    if (!this.foreground) {
      this.paused = true;
      this.updateActive({ state: "offline", error: null });
      return;
    }
    const { account } = this.options;
    const anchor = this.anchors().find(item => item.nodeId === active.nodeId);
    const registration = this.registration;
    const owner = account.getAuthorizedSession();
    if (!anchor) {
      this.retire("unavailable", "此节点暂时没有可用的个人 Bot。");
      return;
    }
    if (!registration || !owner) {
      this.retire("unavailable", "手机登记尚未确认，请稍后重试。");
      return;
    }
    const attempt: Attempt = { request: new AbortController(), anchor, ownerKey: botCacheOwnerKey(owner), scope: active.scope,
      registration, conn: null };
    this.attempt = attempt;
    const generation = ++this.generation;
    this.updateActive({ state: "connecting", error: null, generation, botId: anchor.botId, botName: anchor.botName,
      memory: null, skills: false });
    const { signal } = attempt.request;
    const current = () => this.isCurrent(attempt);
    const platformGeneration = account.currentGeneration();
    try {
      const time = await account.ensureBusinessTime({ signal });
      if (!current()) return;
      if (!time.ok) throw new BotError("authority/unavailable", "暂时无法核对可信时间，请稍后重试。");
      const result = await account.connectBot({ nodeId: anchor.nodeId, botId: anchor.botId, registrationId: registration.registrationId, signal });
      if (!current()) return;
      if (!result.ok) {
        if (result.status === 403 || result.code === "permission/denied" || result.code === "device/not-approved") {
          this.block(anchor);
          this.retire("unavailable", result.code === "device/not-approved" ? "手机登记已失效。" : "借用的个人 Bot 授权已撤销。");
          this.sync();
          return;
        }
        throw new BotError("authority/unavailable", "暂时无法连接此节点，请稍后重试。");
      }
      const conn = await (this.options.connect ?? connectBotSession)({
        ...result.value,
        crypto: this.options.crypto,
        publicTransport: this.options.publicTransport,
        pinnedTransport: this.options.pinnedTransport,
        verify: this.options.verify,
        sha256Hex: this.options.sha256Hex,
        heartbeatIntervalMs: this.options.heartbeatIntervalMs,
        generation: platformGeneration,
        isCurrent: current,
        time: () => account.sampleTrustedTime(),
        signal,
        onPush: () => { /* The library only issues request/response RPCs. */ },
        onRevoked: frame => this.onRevoked(attempt, frame),
        onClosed: info => this.onClosed(attempt, info),
      });
      if (!current()) {
        conn.close(1000, "stale-account-library");
        return;
      }
      const ctx = conn.context;
      if (ctx.authEpoch.botGrant !== anchor.grantEpoch || ctx.registrationId !== registration.registrationId
        || ctx.authEpoch.registration !== registration.epoch) {
        conn.close(1000, "stale-account-library");
        throw new BotError("authority/unavailable", "Bot 授权已变更，请重新连接。");
      }
      attempt.conn = conn;
      const memory = ctx.negotiatedCaps.includes(BOT_CAP_MEMORY) && ctx.memory?.enabled === true
        ? { maxPerScope: ctx.memory.maxPerScope } : null;
      const skills = ctx.negotiatedCaps.includes(BOT_CAP_SKILLS) && ctx.skills?.enabled === true;
      this.updateActive({ state: "online", memory, skills, error: null });
    } catch (error) {
      if (!current()) return;
      const code = error instanceof BotError ? error.code : "transport/internal";
      if (code === "permission/denied") {
        this.block(anchor);
        this.retire("unavailable", "借用的个人 Bot 授权已撤销。");
        this.sync();
        return;
      }
      this.retire("offline", code === "auth/node-key-mismatch" ? "节点身份公钥校验失败，已拒绝连接。"
        : error instanceof Error && error.message ? error.message : "暂时无法连接此节点，请稍后重试。");
    }
  }

  private onClosed(attempt: Attempt, info: BotConnectionCloseInfo): void {
    if (this.attempt !== attempt) return;
    if (info.revoked) {
      this.onRevoked(attempt, info.revoked);
      return;
    }
    this.retire("offline", info.error?.message ?? "与此节点的连接已断开。");
  }

  private onRevoked(attempt: Attempt, frame: BotAccessRevokedFrame): void {
    if (this.attempt !== attempt) return;
    if (anchorWasRevoked(frame.reason)) {
      this.block(attempt.anchor);
      this.retire("unavailable", "借用的个人 Bot 访问权限已撤销。");
      this.sync();
    } else {
      this.retire("offline", "连接授权已到期，请重新连接。");
    }
  }

  private bound(generation: number, capability: "memory" | "skills") {
    const attempt = this.attempt;
    const check = (signal?: AbortSignal): BotConnectionHandle => {
      const active = this.snapshot.active;
      const conn = attempt?.conn;
      if (signal?.aborted || !attempt || !conn || active?.generation !== generation || active.state !== "online"
        || (capability === "memory" ? !active.memory : !active.skills) || !this.isCurrent(attempt)) throw stale();
      return conn;
    };
    return async <M extends BotRpcMethod, T>(method: M, args: BotRpcArgsMap[M], parse: (value: unknown) => T | null,
      invalid: string, signal?: AbortSignal): Promise<T> => {
      const conn = check(signal);
      try {
        const raw = await conn.rpc(method, args, { signal });
        check(signal);
        const parsed = parse(raw);
        if (!parsed) throw new BotError("protocol/args-invalid", invalid);
        return parsed;
      } catch (error) {
        if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
        throw error;
      }
    };
  }

  /**
   * L1-only memory requests for the current connection generation. Every request is pinned to
   * `scope: "account"`; responses drop anything that is not an account-scope item.
   */
  memoryRequests(generation: number) {
    const active = this.snapshot.active;
    if (!active || active.generation !== generation || active.state !== "online" || !active.memory) return null;
    const rpc = this.bound(generation, "memory");
    return {
      listMemories: async ({ scope: _scope, ...args }: BotMemoryListArgs, signal?: AbortSignal): Promise<BotMemoryListResponse> => {
        const result = await rpc("bot/memory/list", { ...args, scope: "account" }, parseBotMemoryListResponse, "记忆列表响应无效", signal);
        return { ...result, items: result.items.filter(item => item.scope === "account") };
      },
      searchMemories: async ({ scope: _scope, ...args }: BotMemorySearchArgs, signal?: AbortSignal): Promise<BotMemorySearchResponse> => {
        const result = await rpc("bot/memory/search", { ...args, scope: "account" }, parseBotMemorySearchResponse, "记忆检索响应无效", signal);
        return { items: result.items.filter(item => item.scope === "account") };
      },
      upsertMemory: ({ scope: _scope, ...args }: BotMemoryUpsertArgs, signal?: AbortSignal): Promise<BotMemoryUpsertResponse> =>
        rpc("bot/memory/upsert", { ...args, scope: "account" }, parseBotMemoryUpsertResponse, "保存记忆响应无效", signal),
      deleteMemory: ({ scope: _scope, ...args }: BotMemoryDeleteArgs, signal?: AbortSignal): Promise<BotMemoryDeleteResponse> =>
        rpc("bot/memory/delete", { ...args, scope: "account" }, parseBotMemoryDeleteResponse, "删除记忆响应无效", signal),
      clearMemories: ({ scope: _scope, ...args }: BotMemoryClearArgs, signal?: AbortSignal): Promise<BotMemoryClearResponse> =>
        rpc("bot/memory/clear", { ...args, scope: "account" }, parseBotMemoryClearResponse, "清空记忆响应无效", signal),
    };
  }

  /** Account Skill library requests for the current connection generation (no per-Bot toggles). */
  skillRequests(generation: number) {
    const active = this.snapshot.active;
    if (!active || active.generation !== generation || active.state !== "online" || !active.skills) return null;
    const rpc = this.bound(generation, "skills");
    return {
      listSkills: (includePublic = true, signal?: AbortSignal): Promise<BotSkillListResponse> =>
        rpc("bot/skill/list", { includePublic }, parseBotSkillListResponse, "Skill 列表响应无效", signal),
      getSkill: async (slug: string, source?: BotSkillSource, signal?: AbortSignal): Promise<BotSkillDetail> =>
        (await rpc("bot/skill/get", source ? { slug, source } : { slug }, parseBotSkillGetResponse, "Skill 详情响应无效", signal)).skill,
      upsertSkill: (args: BotSkillUpsertArgs, signal?: AbortSignal): Promise<BotSkillUpsertResponse> =>
        rpc("bot/skill/upsert", args, parseBotSkillUpsertResponse, "保存 Skill 响应无效", signal),
      deleteSkill: (slug: string, signal?: AbortSignal): Promise<BotSkillDeleteResponse> =>
        rpc("bot/skill/delete", { slug }, parseBotSkillDeleteResponse, "删除 Skill 响应无效", signal),
    };
  }
}
