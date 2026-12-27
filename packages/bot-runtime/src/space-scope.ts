import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { BotError, botMainThreadId, type BotSpacePolicyResource } from "@dsh-mobile/protocol";
import type { KnowledgeBinding, KnowledgeSession } from "./knowledge-scope.ts";
import type { BotThreadStore } from "./thread-store.ts";

/**
 * P7 space routing. Every space decision is computed on the node from the live turn actor, the
 * stored topic binding and a trusted policy source. Nothing here is read from tool arguments or
 * model output; callers pass an explicit target only when it comes from the user's own request.
 */
export type SpaceKind = "personal" | "technical" | "business";
export type SpaceRouteMode = "primary" | "temporary" | "unassigned" | "legacy";

export interface SpacePolicyEntry {
  readonly spaceId: string;
  readonly kind: SpaceKind;
  /** Bumped whenever this space's limits, bindings or grant change, including revoke then re-grant. */
  readonly revision: number;
  readonly enabled: boolean;
  /** Whether minimal content may leave this space through a confirmed transfer. */
  readonly egress: boolean;
  /** Signed resources of this space (connectors, DSH hosts, knowledge libraries); covered by `revision`. */
  readonly resources?: readonly BotSpacePolicyResource[];
}

/** Trusted upper bound for one account + Bot, e.g. derived from the applied signed policy. */
export interface SpacePolicy {
  readonly platformId: string;
  readonly nodeId: string;
  readonly accountId: string;
  readonly botId: string;
  /** Bot owner. Every space is currently usable only by the owner in a private chat. */
  readonly ownerAccountId: string;
  readonly intranet?: boolean;
  readonly revision: number;
  readonly spaces: readonly SpacePolicyEntry[];
  /** P6 knowledge bindings; only those of the routed space reach {@link SpaceRoute.knowledge}. */
  readonly bindings: readonly KnowledgeBinding[];
}

export type SpacePolicySource = (accountId: string, botId: string) => SpacePolicy | undefined;

/** Node-owned live view of the original turn. Returns `undefined` after logout, account switch or revoke. */
export type SpaceActor = () => {
  readonly platformId: string;
  readonly nodeId: string;
  readonly accountId: string;
  readonly botId: string;
  readonly threadId: string;
  readonly sessionId: string;
  readonly private: boolean;
  readonly capability: boolean;
  readonly connectors: boolean;
  readonly intranet?: boolean;
} | undefined;

export interface SpaceGrant {
  /** Stable key for derived caches. Contains space, context and every authorizing revision. */
  readonly key: string;
  /** Re-validates the route against the live actor, policy and topic binding; throws `scope/denied`. */
  check(): void;
}

export interface SpaceRoute {
  readonly mode: SpaceRouteMode;
  readonly spaceId: string | null;
  readonly kind: SpaceKind | null;
  /** Context that owns the turn's messages: the thread itself, or a temporary context ID. */
  readonly contextId: string;
  readonly displayThreadId: string;
  /** Binding time of a primary topic. Stored messages older than this predate the binding. */
  readonly boundAt: number | null;
  readonly grant: SpaceGrant;
  /** P6 session restricted to this route's space, or always `undefined` when the route has no space. */
  readonly knowledge: KnowledgeSession;
  /**
   * Signed resources of the routed space when the route was computed (empty without a space). Any
   * change bumps the space revision, so {@link SpaceGrant.check} fails before stale resources are used.
   */
  readonly resources: readonly BotSpacePolicyResource[];
}

export interface SpaceExplicitTarget {
  readonly spaceId: string;
  /** User message that asked for the target; temporary contexts are keyed by it. */
  readonly messageId: string;
}

export function scopeDenied(detail = "scope/denied"): BotError {
  return new BotError("permission/denied", detail);
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value &&
    !/[\p{Cc}\p{Cf}]/u.test(value);
}

function revision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

const KINDS: readonly SpaceKind[] = ["personal", "technical", "business"];

/** The Bot's main topic stays general: it is never bound to a space and never opens a temporary context. */
function isMainTopic(actor: { readonly botId: string; readonly accountId: string; readonly threadId: string }): boolean {
  return actor.threadId === botMainThreadId(actor.botId, actor.accountId);
}

function resourcesOf(entry: SpacePolicyEntry): readonly BotSpacePolicyResource[] {
  return Array.isArray(entry.resources) ? Object.freeze([...entry.resources]) : [];
}

interface ThreadScopeRow { primary_space_id: string; revision: number; bound_at: number }
interface ContextRow { context_id: string; space_id: string; display_thread_id: string; message_id: string }

/** Topic primary-space bindings and temporary contexts, stored in `ledger.sqlite`. */
export class BotSpaceStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS space_thread_scopes (
        thread_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        primary_space_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision > 0),
        bound_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS space_contexts (
        context_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        display_thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (bot_id, account_id, display_thread_id, message_id)
      ) STRICT;
    `);
  }

  threadScope(botId: string, accountId: string, threadId: string): { spaceId: string; revision: number; boundAt: number } | null {
    const row = this.#db.prepare(
      "SELECT primary_space_id, revision, bound_at FROM space_thread_scopes WHERE thread_id = ? AND bot_id = ? AND account_id = ?",
    ).get(threadId, botId, accountId) as ThreadScopeRow | undefined;
    return row ? { spaceId: row.primary_space_id, revision: row.revision, boundAt: row.bound_at } : null;
  }

  /** Binds an empty, unbound topic once. A bound primary space never changes in place. */
  bindThread(botId: string, accountId: string, threadId: string, spaceId: string): { spaceId: string; revision: number } {
    const existing = this.threadScope(botId, accountId, threadId);
    if (existing) {
      if (existing.spaceId === spaceId) return { spaceId: existing.spaceId, revision: existing.revision };
      throw scopeDenied("scope/denied: topic already bound to another space");
    }
    this.#db.prepare(`
      INSERT INTO space_thread_scopes (thread_id, bot_id, account_id, primary_space_id, revision, bound_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `).run(threadId, botId, accountId, spaceId, this.#now());
    return { spaceId, revision: 1 };
  }

  /** Same thread + message + space returns the same context; a different space for that message is denied. */
  temporaryContext(botId: string, accountId: string, threadId: string, messageId: string, spaceId: string): string {
    const row = this.#db.prepare(`
      SELECT context_id, space_id, display_thread_id, message_id FROM space_contexts
      WHERE bot_id = ? AND account_id = ? AND display_thread_id = ? AND message_id = ?
    `).get(botId, accountId, threadId, messageId) as ContextRow | undefined;
    if (row) {
      if (row.space_id !== spaceId) throw scopeDenied("scope/denied: message already routed to another space");
      return row.context_id;
    }
    const contextId = `ctx_${randomBytes(12).toString("base64url")}`;
    this.#db.prepare(`
      INSERT INTO space_contexts (context_id, bot_id, account_id, display_thread_id, message_id, space_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(contextId, botId, accountId, threadId, messageId, spaceId, this.#now());
    return contextId;
  }

  context(botId: string, accountId: string, contextId: string): { displayThreadId: string; messageId: string; spaceId: string } | null {
    const row = this.#db.prepare(
      "SELECT context_id, space_id, display_thread_id, message_id FROM space_contexts WHERE context_id = ? AND bot_id = ? AND account_id = ?",
    ).get(contextId, botId, accountId) as ContextRow | undefined;
    return row ? { displayThreadId: row.display_thread_id, messageId: row.message_id, spaceId: row.space_id } : null;
  }

  /** Deletes the temporary contexts of one display topic and returns their IDs (caller clears their history). */
  forgetContexts(botId: string, accountId: string, threadId: string): string[] {
    const rows = this.#db.prepare("SELECT context_id FROM space_contexts WHERE display_thread_id = ? AND bot_id = ? AND account_id = ?")
      .all(threadId, botId, accountId) as Array<{ context_id: string }>;
    this.#db.prepare("DELETE FROM space_contexts WHERE display_thread_id = ? AND bot_id = ? AND account_id = ?").run(threadId, botId, accountId);
    return rows.map(row => row.context_id);
  }

  forgetThread(botId: string, accountId: string, threadId: string): void {
    this.#db.prepare("DELETE FROM space_thread_scopes WHERE thread_id = ? AND bot_id = ? AND account_id = ?").run(threadId, botId, accountId);
    this.#db.prepare("DELETE FROM space_contexts WHERE display_thread_id = ? AND bot_id = ? AND account_id = ?").run(threadId, botId, accountId);
  }

  purge(botId: string | null, accountId: string): void {
    if (botId === null) {
      this.#db.prepare("DELETE FROM space_thread_scopes WHERE account_id = ?").run(accountId);
      this.#db.prepare("DELETE FROM space_contexts WHERE account_id = ?").run(accountId);
      return;
    }
    this.#db.prepare("DELETE FROM space_thread_scopes WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
    this.#db.prepare("DELETE FROM space_contexts WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
  }
}

export interface BotSpaceRouterOptions {
  readonly store: BotSpaceStore;
  readonly threads: BotThreadStore;
  readonly policy: SpacePolicySource;
  /**
   * Whether the topic holds stored chat messages that the history index may not know about yet
   * (e.g. Mastra rows of a scheduled run). Binding requires both sources to be empty.
   */
  readonly topicHasMessages?: (botId: string, accountId: string, threadId: string) => boolean;
}

type LiveActor = NonNullable<ReturnType<SpaceActor>>;

interface SpacePlan {
  readonly mode: SpaceRouteMode;
  readonly spaceId: string | null;
  readonly kind: SpaceKind | null;
  readonly contextId: string;
  readonly scopeRevision: number;
  readonly policyRevision: number;
  readonly spaceRevision: number;
  readonly resources: readonly BotSpacePolicyResource[];
}

/**
 * Computes the effective space for a turn: account grant ∩ Bot policy ∩ topic binding ∩ live state.
 * Group threads and missing actors never resolve to a space.
 */
export class BotSpaceRouter {
  readonly #store: BotSpaceStore;
  readonly #threads: BotThreadStore;
  readonly #policy: SpacePolicySource;
  readonly #topicHasMessages?: BotSpaceRouterOptions["topicHasMessages"];

  constructor(options: BotSpaceRouterOptions) {
    this.#store = options.store;
    this.#threads = options.threads;
    this.#policy = options.policy;
    this.#topicHasMessages = options.topicHasMessages;
  }

  get store(): BotSpaceStore {
    return this.#store;
  }

  /** Live policy entry for `spaceId`, or `undefined` when the actor may not use it now. */
  allowedSpace(actor: LiveActor, spaceId: string): { policy: SpacePolicy; entry: SpacePolicyEntry } | undefined {
    if (!id(spaceId) || actor.threadId.startsWith("group:")) return undefined;
    const policy = this.#policy(actor.accountId, actor.botId);
    if (!policy || !revision(policy.revision) || !Array.isArray(policy.spaces) ||
        policy.platformId !== actor.platformId || policy.nodeId !== actor.nodeId ||
        policy.accountId !== actor.accountId || policy.botId !== actor.botId || !id(policy.ownerAccountId)) return undefined;
    const matches = policy.spaces.filter(entry => entry.spaceId === spaceId);
    const entry = matches[0];
    if (!entry || matches.length !== 1 || entry.enabled !== true || !revision(entry.revision) || !KINDS.includes(entry.kind)) return undefined;
    // Current limit: every space (personal, technical, business) serves only the Bot owner in a private chat.
    if (actor.private !== true || actor.accountId !== policy.ownerAccountId) return undefined;
    return { policy, entry };
  }

  /** Spaces this actor may route to right now, for selection UI only. */
  listAllowed(actor: LiveActor): readonly SpacePolicyEntry[] {
    const policy = this.#policy(actor.accountId, actor.botId);
    if (!policy || !Array.isArray(policy.spaces)) return [];
    return policy.spaces.filter(entry => this.allowedSpace(actor, entry.spaceId)?.entry.spaceId === entry.spaceId);
  }

  /** Owner-initiated binding of an empty topic. Non-empty unbound topics stay legacy. */
  bindThread(current: SpaceActor, spaceId: string): { spaceId: string; revision: number } {
    const actor = this.#live(current);
    if (isMainTopic(actor)) throw scopeDenied("scope/denied: the main topic stays general");
    if (!this.allowedSpace(actor, spaceId)) throw scopeDenied();
    const thread = this.#threads.getThread(actor.botId, actor.accountId, actor.threadId);
    if (!thread) throw scopeDenied();
    const existing = this.#store.threadScope(actor.botId, actor.accountId, actor.threadId);
    if (!existing && !this.#empty(actor)) throw scopeDenied("scope/denied: topic has unclassified history");
    return this.#store.bindThread(actor.botId, actor.accountId, actor.threadId, spaceId);
  }

  /** True when the actor's topic is unbound and empty, so an explicit target may become its primary space. */
  bindable(current: SpaceActor): boolean {
    const actor = current();
    if (!actor || actor.threadId.startsWith("group:") || isMainTopic(actor)) return false;
    if (this.#store.threadScope(actor.botId, actor.accountId, actor.threadId)) return false;
    return this.#empty(actor);
  }

  #empty(actor: LiveActor): boolean {
    const thread = this.#threads.getThread(actor.botId, actor.accountId, actor.threadId);
    if (!thread || thread.messageCount !== 0) return false;
    return this.#topicHasMessages?.(actor.botId, actor.accountId, actor.threadId) !== true;
  }

  /**
   * Resolves the route for one turn. An explicit target different from the primary space opens a
   * temporary context; the topic's primary space is unchanged. An explicit target on an empty
   * unbound topic is not applied here: bind the topic first with {@link bindThread}.
   */
  route(current: SpaceActor, explicit?: SpaceExplicitTarget): SpaceRoute {
    const actor = this.#live(current);
    const plan = this.#plan(actor, explicit);
    const key = this.#key(actor, plan);
    const grant: SpaceGrant = {
      key,
      check: () => {
        const live = current();
        if (!live || live.platformId !== actor.platformId || live.nodeId !== actor.nodeId ||
            live.accountId !== actor.accountId || live.botId !== actor.botId ||
            live.threadId !== actor.threadId || live.sessionId !== actor.sessionId) throw scopeDenied();
        let next: SpacePlan;
        try {
          next = this.#plan(live, explicit);
        } catch {
          throw scopeDenied();
        }
        if (this.#key(live, next) !== key) throw scopeDenied();
      },
    };
    const spaceId = plan.spaceId;
    const knowledge: KnowledgeSession = () => {
      if (!spaceId) return undefined;
      const live = current();
      if (!live) return undefined;
      try {
        grant.check();
      } catch {
        return undefined;
      }
      const allowed = this.allowedSpace(live, spaceId);
      if (!allowed) return undefined;
      return {
        threadId: plan.contextId,
        sessionId: live.sessionId,
        scopeRevision: plan.scopeRevision,
        platformId: live.platformId,
        nodeId: live.nodeId,
        accountId: live.accountId,
        botId: live.botId,
        spaceId,
        private: live.private,
        owner: live.accountId === allowed.policy.ownerAccountId,
        capability: live.capability,
        connectors: live.connectors,
        intranet: live.intranet === true && allowed.policy.intranet === true,
        bindings: allowed.policy.bindings.filter(binding => binding.spaceId === spaceId),
      };
    };
    return {
      mode: plan.mode,
      spaceId,
      kind: plan.kind,
      contextId: plan.contextId,
      displayThreadId: actor.threadId,
      boundAt: plan.mode === "primary" ? this.#store.threadScope(actor.botId, actor.accountId, actor.threadId)?.boundAt ?? null : null,
      grant,
      knowledge,
      resources: plan.resources,
    };
  }

  #live(current: SpaceActor): LiveActor {
    const actor = current();
    if (!actor || ![actor.platformId, actor.nodeId, actor.accountId, actor.botId, actor.threadId, actor.sessionId].every(id)) {
      throw scopeDenied();
    }
    return actor;
  }

  #plan(actor: LiveActor, explicit?: SpaceExplicitTarget): SpacePlan {
    if (actor.threadId.startsWith("group:")) throw scopeDenied("scope/denied: group topics have no space");
    const bound = this.#store.threadScope(actor.botId, actor.accountId, actor.threadId);
    if (explicit && (!id(explicit.spaceId) || !id(explicit.messageId))) throw scopeDenied();
    if (explicit && isMainTopic(actor)) throw scopeDenied("scope/denied: the main topic stays general");
    if (explicit && explicit.spaceId !== bound?.spaceId) {
      const allowed = this.allowedSpace(actor, explicit.spaceId);
      if (!allowed) throw scopeDenied();
      const contextId = this.#store.temporaryContext(actor.botId, actor.accountId, actor.threadId, explicit.messageId, explicit.spaceId);
      return { mode: "temporary", spaceId: explicit.spaceId, kind: allowed.entry.kind, contextId, scopeRevision: 1,
        policyRevision: allowed.policy.revision, spaceRevision: allowed.entry.revision, resources: resourcesOf(allowed.entry) };
    }
    if (bound) {
      const allowed = this.allowedSpace(actor, bound.spaceId);
      if (!allowed) throw scopeDenied();
      return { mode: "primary", spaceId: bound.spaceId, kind: allowed.entry.kind, contextId: actor.threadId,
        scopeRevision: bound.revision, policyRevision: allowed.policy.revision, spaceRevision: allowed.entry.revision,
        resources: resourcesOf(allowed.entry) };
    }
    const thread = this.#threads.getThread(actor.botId, actor.accountId, actor.threadId);
    if (!thread) throw scopeDenied();
    return { mode: thread.messageCount === 0 ? "unassigned" : "legacy", spaceId: null, kind: null,
      contextId: actor.threadId, scopeRevision: 1, policyRevision: 0, spaceRevision: 0, resources: [] };
  }

  #key(actor: LiveActor, plan: SpacePlan): string {
    // Unassigned turns become legacy once their first message is indexed; both expose no space data.
    const mode = plan.mode === "unassigned" ? "legacy" : plan.mode;
    return JSON.stringify([actor.platformId, actor.nodeId, actor.accountId, actor.botId, actor.threadId, actor.sessionId,
      mode, plan.spaceId, plan.contextId, plan.scopeRevision, plan.policyRevision, plan.spaceRevision]);
  }
}
