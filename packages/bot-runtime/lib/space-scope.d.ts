import type { DatabaseSync } from "node:sqlite";
import { BotError, type BotSpacePolicyResource } from "@dsh-mobile/protocol";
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
export declare function scopeDenied(detail?: string): BotError;
/** Topic primary-space bindings and temporary contexts, stored in `ledger.sqlite`. */
export declare class BotSpaceStore {
    #private;
    constructor(db: DatabaseSync, now?: () => number);
    threadScope(botId: string, accountId: string, threadId: string): {
        spaceId: string;
        revision: number;
        boundAt: number;
    } | null;
    /** Binds an empty, unbound topic once. A bound primary space never changes in place. */
    bindThread(botId: string, accountId: string, threadId: string, spaceId: string): {
        spaceId: string;
        revision: number;
    };
    /** Same thread + message + space returns the same context; a different space for that message is denied. */
    temporaryContext(botId: string, accountId: string, threadId: string, messageId: string, spaceId: string): string;
    context(botId: string, accountId: string, contextId: string): {
        displayThreadId: string;
        messageId: string;
        spaceId: string;
    } | null;
    /** Deletes the temporary contexts of one display topic and returns their IDs (caller clears their history). */
    forgetContexts(botId: string, accountId: string, threadId: string): string[];
    forgetThread(botId: string, accountId: string, threadId: string): void;
    purge(botId: string | null, accountId: string): void;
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
/**
 * Computes the effective space for a turn: account grant ∩ Bot policy ∩ topic binding ∩ live state.
 * Group threads and missing actors never resolve to a space.
 */
export declare class BotSpaceRouter {
    #private;
    constructor(options: BotSpaceRouterOptions);
    get store(): BotSpaceStore;
    /** Live policy entry for `spaceId`, or `undefined` when the actor may not use it now. */
    allowedSpace(actor: LiveActor, spaceId: string): {
        policy: SpacePolicy;
        entry: SpacePolicyEntry;
    } | undefined;
    /** Spaces this actor may route to right now, for selection UI only. */
    listAllowed(actor: LiveActor): readonly SpacePolicyEntry[];
    /** Owner-initiated binding of an empty topic. Non-empty unbound topics stay legacy. */
    bindThread(current: SpaceActor, spaceId: string): {
        spaceId: string;
        revision: number;
    };
    /** True when the actor's topic is unbound and empty, so an explicit target may become its primary space. */
    bindable(current: SpaceActor): boolean;
    /**
     * Resolves the route for one turn. An explicit target different from the primary space opens a
     * temporary context; the topic's primary space is unchanged. An explicit target on an empty
     * unbound topic is not applied here: bind the topic first with {@link bindThread}.
     */
    route(current: SpaceActor, explicit?: SpaceExplicitTarget): SpaceRoute;
}
export {};
