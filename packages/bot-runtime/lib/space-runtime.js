import { createHash } from "node:crypto";
import { BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB, BOT_CAP_SPACES, BOT_KNOWLEDGE_PROVIDER_ACTIONS, BOT_SHARED_GROUP_ANCHOR, botValueCanonicalJson, } from "@dsh-mobile/protocol";
import { BotSpaceRouter } from "./space-scope.js";
import { BotSpaceService } from "./space-service.js";
import { BotSpaceTransfers } from "./space-transfer.js";
const KNOWLEDGE_ACTIONS = ["read", "sync", "write", "manage"];
function knowledgeActions(resource) {
    const limit = BOT_KNOWLEDGE_PROVIDER_ACTIONS[resource.provider] ?? [];
    return KNOWLEDGE_ACTIONS.filter(action => resource.actions.includes(action) && limit.includes(action));
}
/** Stable per-login session key; never the lease ID, which changes on every renewal. */
export function spaceSessionId(session) {
    const { account, node, registration, botGrant } = session.authEpoch;
    const digest = createHash("sha256").update(JSON.stringify([
        session.loginSessionId, session.bindingId, session.deviceKeyFingerprint, account, node, registration, botGrant,
    ])).digest("hex");
    return `sess_${digest}`;
}
export class BotSpaceRuntime {
    router;
    service;
    migration;
    knowledge;
    #admission;
    #ledger;
    #onPolicyChange;
    #cache = new Map();
    #closed = false;
    constructor(options) {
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
    policy = (accountId, botId) => {
        if (this.#closed)
            return undefined;
        const fresh = this.#admission.loadFreshPolicy();
        if (!fresh.ok)
            return undefined;
        const account = this.#admission.getAccountPolicy(fresh.policy, accountId);
        const owner = this.#admission.getBotConfig(botId)?.ownerAccountId;
        // Current limit: spaces serve only the local Bot owner (Gateway also lets only the owner configure them).
        if (!account || account.status !== "enabled" || !account.spaces || !owner || owner !== accountId
            || botId === BOT_SHARED_GROUP_ANCHOR)
            return undefined;
        const items = account.spaces.items.filter(item => item.botId === botId);
        const connections = [];
        for (const item of items) {
            for (const resource of item.resources) {
                if (resource.resourceType !== "knowledge-library")
                    continue;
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
        if (cached?.key === key)
            return cached.policy;
        const platformId = this.#admission.platformId;
        const nodeId = this.#admission.nodeId;
        const spaces = items.map(item => Object.freeze({
            spaceId: item.spaceId, kind: item.kind, revision: item.revision, enabled: item.enabled, egress: item.egress,
            resources: Object.freeze([...item.resources]),
        }));
        const bindings = [];
        let index = 0;
        for (const item of items) {
            for (const resource of item.resources) {
                if (resource.resourceType !== "knowledge-library")
                    continue;
                const [, connectionId, connectionRevision, connected] = connections[index++];
                bindings.push(Object.freeze({
                    platformId, nodeId, accountId, botId, spaceId: item.spaceId, libraryId: resource.resourceId, provider: resource.provider,
                    connectionId, connectionRevision, policyRevision: item.revision, bindingRevision: resource.revision,
                    enabled: item.enabled, connected, actions: Object.freeze(knowledgeActions(resource)),
                }));
            }
        }
        const policy = Object.freeze({
            platformId, nodeId, accountId, botId, ownerAccountId: owner, revision: account.spaces.revision,
            intranet: account.permissions.intranetConnectors === true,
            spaces: Object.freeze(spaces), bindings: Object.freeze(bindings),
        });
        this.#cache.set(slot, { key, policy });
        return policy;
    };
    /** The session negotiated `bot/v1/spaces` (never for group anchors or shared group sessions). */
    negotiated(session) {
        return !this.#closed && !session.groupScope && session.botId !== BOT_SHARED_GROUP_ANCHOR
            && session.context.spaces === true && session.context.negotiatedCaps.includes(BOT_CAP_SPACES);
    }
    /** The session negotiated `bot/v1/knowledge` and the node has a knowledge service. */
    knowledgeNegotiated(session) {
        return this.negotiated(session) && this.knowledge !== undefined
            && session.context.knowledge === true && session.context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE);
    }
    hubNegotiated(session) {
        return this.knowledgeNegotiated(session) && session.context.knowledgeHub === true
            && session.context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE_HUB);
    }
    /** Catalog bootstrap has no bindings. Content operations always re-resolve a signed space.
     * A conversational write is additionally pinned to the primary topic, never a temporary route. */
    hubSession(session, actor, spaceId, conversation) {
        const bound = conversation ? this.router.route(actor) : undefined;
        const select = spaceId ? this.manageSession(actor, spaceId) : undefined;
        return () => {
            const live = actor();
            if (!this.hubNegotiated(session) || !live?.private || !live.connectors || !live.capability
                || this.#admission.getBotConfig(live.botId)?.ownerAccountId !== live.accountId)
                return undefined;
            if (!spaceId)
                return { ...live, owner: true, spaceId: "", bindings: [], scopeRevision: 1, hub: true };
            if (bound && (bound.mode !== "primary" || bound.spaceId !== spaceId))
                return undefined;
            const scope = bound ? bound.knowledge() : select?.();
            const entry = this.router.allowedSpace(live, spaceId)?.entry;
            if (!scope?.owner || !entry)
                return undefined;
            const hostIds = (entry.resources ?? []).filter(r => r.resourceType === "dsh-host").map(r => r.resourceId);
            return { ...scope, hub: true, hostIds };
        };
    }
    /**
     * Live actor of one authenticated session on one topic. Every call re-checks the admission fence
     * (signed policy, epochs, login revocation, lease and login expiry) and the account status; it
     * returns `undefined` after logout, account switch, revoke or expiry.
     */
    actor(session, threadId) {
        const sessionId = spaceSessionId(session);
        const platformId = this.#admission.platformId;
        return () => {
            if (!this.negotiated(session) || threadId.startsWith("group:"))
                return undefined;
            const access = this.#admission.checkRuntimeAccess(session);
            if (!access.allowed)
                return undefined;
            const account = this.#admission.getAccountPolicy(access.policy, session.accountId);
            if (!account || account.status !== "enabled")
                return undefined;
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
    scheduleActor(owner) {
        const platformId = this.#admission.platformId;
        const nodeId = this.#admission.nodeId;
        return () => {
            if (this.#closed || owner.threadId.startsWith("group:"))
                return undefined;
            const access = this.#admission.checkScheduleAccess(owner.botId, owner.accountId);
            if (!access.allowed || access.accountPolicy.status !== "enabled")
                return undefined;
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
    manageSession(actor, spaceId) {
        return () => {
            const live = actor();
            if (!live || live.private !== true)
                return undefined;
            const allowed = this.router.allowedSpace(live, spaceId);
            if (!allowed || live.accountId !== allowed.policy.ownerAccountId)
                return undefined;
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
    knowledgeTools(route, options) {
        if (!route.spaceId || !this.knowledge)
            return {};
        return this.knowledge.tools(route, options);
    }
    /** Every derived policy of this node right now (fresh signed policy only). */
    currentPolicies() {
        const fresh = this.#admission.loadFreshPolicy();
        if (!fresh.ok)
            return undefined;
        const out = [];
        for (const account of fresh.policy.accountPolicies) {
            for (const botId of new Set((account.spaces?.items ?? []).map(item => item.botId))) {
                const policy = this.policy(account.accountId, botId);
                if (policy)
                    out.push(policy);
            }
        }
        return out;
    }
    /**
     * Call after every applied signed policy, login revocation or connection change: clears derived
     * caches and hands the current policies to the knowledge service, which unloads revoked libraries.
     * With a stale or missing policy nothing is handed over (every route already fails closed).
     */
    async applyPolicy() {
        this.#cache.clear();
        if (this.#closed)
            return;
        // In-flight turns re-check their grant against the new policy first; revoked ones stop now.
        this.#onPolicyChange?.();
        const policies = this.currentPolicies();
        if (policies && this.knowledge)
            await this.knowledge.applyPolicy(policies);
    }
    async close() {
        if (this.#closed)
            return;
        this.#closed = true;
        this.#cache.clear();
        await this.knowledge?.close?.();
    }
}
