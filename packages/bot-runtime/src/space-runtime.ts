import { createHash } from "node:crypto";
import {
  BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB,
  BOT_CAP_SPACES,
  BOT_KNOWLEDGE_PROVIDER_ACTIONS,
  BOT_SHARED_GROUP_ANCHOR,
  botValueCanonicalJson,
  type BotKnowledgeRpcMethod,
  type BotSpacePolicyResource,
} from "@dsh-mobile/protocol";
import type { BotAdmissionController, BotSessionActor } from "./admission.ts";
import type { BotToolMap } from "./capabilities/registry.ts";
import type { KnowledgeAction, KnowledgeBinding, KnowledgeSession } from "./knowledge-scope.ts";
import type { KnowledgeHosts } from "./knowledge-operations.ts";
import type { BotLedger } from "./ledger.ts";
import type { BotSpaceMigration } from "./space-migration.ts";
import { BotSpaceRouter, type SpaceActor, type SpacePolicy, type SpacePolicyEntry, type SpaceRoute } from "./space-scope.ts";
import { BotSpaceService } from "./space-service.ts";
import { BotSpaceTransfers, type SpaceTransferTarget, type SpaceTransferWriter } from "./space-transfer.ts";

/**
 * P6/P7 node wiring: the trusted space policy source (applied signed policy ∩ node switch ∩ local
 * Bot owner), live session actors, owner knowledge sessions and the `bot/space/*` service.
 *
 * Nothing here reads request fields, tool arguments or model output to decide a space or an
 * identity. Every actor call re-checks the live admission fence; derived policies are cached under a
 * key that contains the signed policy revision, the account's space revision, every space revision
 * and the live knowledge connection revisions, and the cache is cleared on every policy change.
 */

/**
 * Structural view of the P6 knowledge service (`BotKnowledgeService`). The node only needs these
 * entry points; the service validates its own arguments and authorization through `KnowledgeSession`.
 */
export interface SpaceKnowledgePort {
  /** Live node connection of one library; `undefined` or `connected: false` when not connected. Synchronous. */
  connection(accountId: string, botId: string, spaceId: string, libraryId: string):
    { readonly connectionId: string; readonly connectionRevision: number; readonly connected: boolean } | undefined;
  /** Owner management call. `args` were parsed strictly by the shared protocol. */
  handle(method: BotKnowledgeRpcMethod, session: KnowledgeSession, args: unknown, hosts?: KnowledgeHosts): Promise<unknown>;
  /** Read-only tools of a routed turn (`route.spaceId` non-null). Unattended runs get the schedule subset. */
  tools(route: SpaceRoute, options: { readonly unattended: boolean }): BotToolMap;
  transferWriter(): SpaceTransferWriter | undefined;
  transferRoots(target: SpaceTransferTarget): readonly string[] | undefined;
  /** Current derived policies of every account and Bot on this node; missing entries were revoked. */
  applyPolicy(policies: readonly SpacePolicy[]): Promise<void>;
  /** `GET /oauth/notion/start` on the node listener (sets the binding cookie, redirects); headers written as given. */
  handleOAuthStart?(url: URL): Promise<{ readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly html?: string }>;
  /** `GET /oauth/notion/callback` with the request's `Cookie` header; `headers` are written as given. */
  handleOAuthCallback?(url: URL, request: { readonly cookie?: string }):
    Promise<{ readonly status: number; readonly html: string; readonly headers?: Readonly<Record<string, string>> }>;
  /** Deletes the knowledge state of one Bot (`botId`) or every Bot (`null`) of an account. */
  purge?(botId: string | null, accountId: string): Promise<void>;
  close?(): Promise<void>;
}

export interface BotSpaceRuntimeOptions {
  readonly admission: BotAdmissionController;
  readonly ledger: BotLedger;
  /** Present only when node knowledge is enabled; gates `bot/v1/knowledge`. */
  readonly knowledge?: SpaceKnowledgePort;
  /** Router guard for topics whose Mastra rows are not indexed yet (engine `hasThreadMessages`). */
  readonly topicHasMessages?: (botId: string, accountId: string, threadId: string) => boolean;
  /** Called on every {@link BotSpaceRuntime.applyPolicy}, e.g. to abort in-flight turns whose grant no longer holds. */
  readonly onPolicyChange?: () => void;
  readonly now?: () => number;
}

type ConnectionTuple = readonly [string, string, number, boolean];

const KNOWLEDGE_ACTIONS: readonly KnowledgeAction[] = ["read", "sync", "write", "manage"];

function knowledgeActions(resource: Extract<BotSpacePolicyResource, { resourceType: "knowledge-library" }>): KnowledgeAction[] {
  const limit = BOT_KNOWLEDGE_PROVIDER_ACTIONS[resource.provider] ?? [];
  return KNOWLEDGE_ACTIONS.filter(action => resource.actions.includes(action) && limit.includes(action));
}

/** Stable per-login session key; never the lease ID, which changes on every renewal. */
export function spaceSessionId(session: Pick<BotSessionActor, "loginSessionId" | "bindingId" | "deviceKeyFingerprint" | "authEpoch">): string {
  const { account, node, registration, botGrant } = session.authEpoch;
  const digest = createHash("sha256").update(JSON.stringify([
    session.loginSessionId, session.bindingId, session.deviceKeyFingerprint, account, node, registration, botGrant,
  ])).digest("hex");
  return `sess_${digest}`;
}

export class BotSpaceRuntime {
  readonly router: BotSpaceRouter;
  readonly service: BotSpaceService;
  readonly migration: BotSpaceMigration;
  readonly knowledge?: SpaceKnowledgePort;
  readonly #admission: BotAdmissionController;
  readonly #ledger: BotLedger;
  readonly #onPolicyChange?: () => void;
  readonly #cache = new Map<string, { readonly key: string; readonly policy: SpacePolicy }>();
  #closed = false;

  constructor(options: BotSpaceRuntimeOptions) {
    this.#admission = options.admission;
    this.#ledger = options.ledger;
    this.knowledge = options.knowledge;
    this.#onPolicyChange = options.onPolicyChange;
    const policy = this.policy;
    this.router = new BotSpaceRouter({
      store: options.ledger.spaces, threads: options.ledger.threads, policy,
      ...(options.topicHasMessages ? { topicHasMessages: options.topicHasMessages } : {}),
    });
    this.migration = options.ledger.createSpaceMigration({ router: this.router, policy, ...(options.now ? { now: options.now } : {}) });
    const knowledge = options.knowledge;
    const transfers = new BotSpaceTransfers({
      store: options.ledger.spaceTransfers,
      router: this.router,
      threads: options.ledger.threads,
      targetRoots: target => knowledge?.transferRoots(target),
      ...(options.now ? { now: options.now } : {}),
    });
    const writer = knowledge?.transferWriter();
    this.service = new BotSpaceService({
      router: this.router, labels: options.ledger.spaceLabels, transfers, migration: this.migration,
      memory: options.ledger.spaceMemory, ...(writer ? { writer } : {}),
    });
  }

  /** Trusted policy source shared by the router, migration and transfers. */
  readonly policy = (accountId: string, botId: string): SpacePolicy | undefined => {
    if (this.#closed) return undefined;
    const fresh = this.#admission.loadFreshPolicy();
    if (!fresh.ok) return undefined;
    const account = this.#admission.getAccountPolicy(fresh.policy, accountId);
    const owner = this.#admission.getBotConfig(botId)?.ownerAccountId;
    // Current limit: spaces serve only the local Bot owner (Gateway also lets only the owner configure them).
    if (!account || account.status !== "enabled" || !account.spaces || !owner || owner !== accountId
        || botId === BOT_SHARED_GROUP_ANCHOR) return undefined;
    const items = account.spaces.items.filter(item => item.botId === botId);
    const connections: ConnectionTuple[] = [];
    for (const item of items) {
      for (const resource of item.resources) {
        if (resource.resourceType !== "knowledge-library") continue;
        const live = this.knowledge?.connection(accountId, botId, item.spaceId, resource.resourceId);
        connections.push(live && live.connected === true && typeof live.connectionId === "string"
          && Number.isSafeInteger(live.connectionRevision) && live.connectionRevision > 0
          ? [item.spaceId, live.connectionId, live.connectionRevision, true]
          : [item.spaceId, `pending:${resource.resourceId}`, 1, false]);
      }
    }
    // Revisions plus a digest of the exact signed items (kind, egress, resources), so equal revisions
    // with different content never reuse a derived policy.
    const itemsDigest = createHash("sha256").update(botValueCanonicalJson(items)).digest("hex");
    const key = JSON.stringify([fresh.policy.policyRevision, account.policyRevision, account.spaces.revision, owner,
      items.map(item => [item.spaceId, item.revision, item.enabled]), itemsDigest, connections]);
    const slot = `${accountId}\0${botId}`;
    const cached = this.#cache.get(slot);
    if (cached?.key === key) return cached.policy;

    const platformId = this.#admission.platformId;
    const nodeId = this.#admission.nodeId;
    const spaces: SpacePolicyEntry[] = items.map(item => Object.freeze({
      spaceId: item.spaceId, kind: item.kind, revision: item.revision, enabled: item.enabled, egress: item.egress,
      resources: Object.freeze([...item.resources]),
    }));
    const bindings: KnowledgeBinding[] = [];
    let index = 0;
    for (const item of items) {
      for (const resource of item.resources) {
        if (resource.resourceType !== "knowledge-library") continue;
        const [, connectionId, connectionRevision, connected] = connections[index++]!;
        bindings.push(Object.freeze({
          platformId, nodeId, accountId, botId, spaceId: item.spaceId, libraryId: resource.resourceId, provider: resource.provider,
          connectionId, connectionRevision, policyRevision: item.revision, bindingRevision: resource.revision,
          enabled: item.enabled, connected, actions: Object.freeze(knowledgeActions(resource)),
        }));
      }
    }
    const policy: SpacePolicy = Object.freeze({
      platformId, nodeId, accountId, botId, ownerAccountId: owner, revision: account.spaces.revision,
      intranet: account.permissions.intranetConnectors === true,
      spaces: Object.freeze(spaces), bindings: Object.freeze(bindings),
    });
    this.#cache.set(slot, { key, policy });
    return policy;
  };

  /** The session negotiated `bot/v1/spaces` (never for group anchors or shared group sessions). */
  negotiated(session: BotSessionActor): boolean {
    return !this.#closed && !session.groupScope && session.botId !== BOT_SHARED_GROUP_ANCHOR
      && session.context.spaces === true && session.context.negotiatedCaps.includes(BOT_CAP_SPACES);
  }

  /** The session negotiated `bot/v1/knowledge` and the node has a knowledge service. */
  knowledgeNegotiated(session: BotSessionActor): boolean {
    return this.negotiated(session) && this.knowledge !== undefined
      && session.context.knowledge === true && session.context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE);
  }

  hubNegotiated(session: BotSessionActor): boolean {
    return this.knowledgeNegotiated(session) && session.context.knowledgeHub === true
      && session.context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE_HUB);
  }

  /** Catalog bootstrap has no bindings. Content operations always re-resolve a signed space.
   * A conversational write is additionally pinned to the primary topic, never a temporary route. */
  hubSession(session: BotSessionActor, actor: SpaceActor, spaceId: string | undefined, conversation: boolean): KnowledgeSession {
    const bound = conversation ? this.router.route(actor) : undefined;
    const select = spaceId ? this.manageSession(actor, spaceId) : undefined;
    return () => {
      const live = actor();
      if (!this.hubNegotiated(session) || !live?.private || !live.connectors || !live.capability
        || this.#admission.getBotConfig(live.botId)?.ownerAccountId !== live.accountId) return undefined;
      if (!spaceId) return { ...live, owner: true, spaceId: "", bindings: [], scopeRevision: 1, hub: true };
      if (bound && (bound.mode !== "primary" || bound.spaceId !== spaceId)) return undefined;
      const scope = bound ? bound.knowledge() : select?.();
      const entry = this.router.allowedSpace(live, spaceId)?.entry;
      if (!scope?.owner || !entry) return undefined;
      const hostIds = (entry.resources ?? []).filter(r => r.resourceType === "dsh-host").map(r => r.resourceId);
      return { ...scope, hub: true, hostIds };
    };
  }

  /**
   * Live actor of one authenticated session on one topic. Every call re-checks the admission fence
   * (signed policy, epochs, login revocation, lease and login expiry) and the account status; it
   * returns `undefined` after logout, account switch, revoke or expiry.
   */
  actor(session: BotSessionActor, threadId: string): SpaceActor {
    const sessionId = spaceSessionId(session);
    const platformId = this.#admission.platformId;
    return () => {
      if (!this.negotiated(session) || threadId.startsWith("group:")) return undefined;
      const access = this.#admission.checkRuntimeAccess(session);
      if (!access.allowed) return undefined;
      const account = this.#admission.getAccountPolicy(access.policy, session.accountId);
      if (!account || account.status !== "enabled") return undefined;
      const owned = this.#ledger.threads.getThread(session.botId, session.accountId, threadId) !== null;
      return {
        platformId,
        nodeId: session.nodeId,
        accountId: session.accountId,
        botId: session.botId,
        threadId,
        sessionId,
        private: owned,
        capability: this.knowledgeNegotiated(session),
        connectors: session.scope.permissions.connectors === true && account.permissions.connectors === true,
        intranet: session.scope.permissions.intranetConnectors === true && account.permissions.intranetConnectors === true,
      };
    };
  }

  /** Live actor of an unattended run of `scheduleId`, bound to the schedule owner's topic. */
  scheduleActor(owner: { readonly scheduleId: string; readonly botId: string; readonly accountId: string; readonly threadId: string }): SpaceActor {
    const platformId = this.#admission.platformId;
    const nodeId = this.#admission.nodeId;
    return () => {
      if (this.#closed || owner.threadId.startsWith("group:")) return undefined;
      const access = this.#admission.checkScheduleAccess(owner.botId, owner.accountId);
      if (!access.allowed || access.accountPolicy.status !== "enabled") return undefined;
      const connectors = access.accountPolicy.permissions.connectors === true;
      return {
        platformId, nodeId, accountId: owner.accountId, botId: owner.botId, threadId: owner.threadId,
        sessionId: `schedule:${owner.scheduleId}`, private: true, capability: this.knowledge !== undefined && connectors, connectors,
        intranet: access.accountPolicy.permissions.intranetConnectors === true,
      };
    };
  }

  /**
   * Owner management session for `bot/knowledge/*` on one space the live policy already allows.
   * `spaceId` only selects; it never widens a grant. Resolves to `undefined` once anything changes.
   */
  manageSession(actor: SpaceActor, spaceId: string): KnowledgeSession {
    return () => {
      const live = actor();
      if (!live || live.private !== true) return undefined;
      const allowed = this.router.allowedSpace(live, spaceId);
      if (!allowed || live.accountId !== allowed.policy.ownerAccountId) return undefined;
      return {
        threadId: `manage:${spaceId}`,
        sessionId: live.sessionId,
        scopeRevision: allowed.entry.revision,
        platformId: live.platformId,
        nodeId: live.nodeId,
        accountId: live.accountId,
        botId: live.botId,
        spaceId,
        private: true,
        owner: true,
        capability: live.capability,
        connectors: live.connectors,
        intranet: live.intranet === true && allowed.policy.intranet === true,
        bindings: allowed.policy.bindings.filter(binding => binding.spaceId === spaceId),
      };
    };
  }

  /** Knowledge tools of a routed turn; empty without a space or a knowledge service. */
  knowledgeTools(route: SpaceRoute, options: { readonly unattended: boolean }): BotToolMap {
    if (!route.spaceId || !this.knowledge) return {};
    return this.knowledge.tools(route, options);
  }

  /** Every derived policy of this node right now (fresh signed policy only). */
  currentPolicies(): SpacePolicy[] | undefined {
    const fresh = this.#admission.loadFreshPolicy();
    if (!fresh.ok) return undefined;
    const out: SpacePolicy[] = [];
    for (const account of fresh.policy.accountPolicies) {
      for (const botId of new Set((account.spaces?.items ?? []).map(item => item.botId))) {
        const policy = this.policy(account.accountId, botId);
        if (policy) out.push(policy);
      }
    }
    return out;
  }

  /**
   * Call after every applied signed policy, login revocation or connection change: clears derived
   * caches and hands the current policies to the knowledge service, which unloads revoked libraries.
   * With a stale or missing policy nothing is handed over (every route already fails closed).
   */
  async applyPolicy(): Promise<void> {
    this.#cache.clear();
    if (this.#closed) return;
    // In-flight turns re-check their grant against the new policy first; revoked ones stop now.
    this.#onPolicyChange?.();
    const policies = this.currentPolicies();
    if (policies && this.knowledge) await this.knowledge.applyPolicy(policies);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#cache.clear();
    await this.knowledge?.close?.();
  }
}
