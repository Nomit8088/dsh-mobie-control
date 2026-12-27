import { type BotKnowledgeRpcMethod } from "@dsh-mobile/protocol";
import type { BotAdmissionController, BotSessionActor } from "./admission.ts";
import type { BotToolMap } from "./capabilities/registry.ts";
import type { KnowledgeSession } from "./knowledge-scope.ts";
import type { KnowledgeHosts } from "./knowledge-operations.ts";
import type { BotLedger } from "./ledger.ts";
import type { BotSpaceMigration } from "./space-migration.ts";
import { BotSpaceRouter, type SpaceActor, type SpacePolicy, type SpaceRoute } from "./space-scope.ts";
import { BotSpaceService } from "./space-service.ts";
import { type SpaceTransferTarget, type SpaceTransferWriter } from "./space-transfer.ts";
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
    connection(accountId: string, botId: string, spaceId: string, libraryId: string): {
        readonly connectionId: string;
        readonly connectionRevision: number;
        readonly connected: boolean;
    } | undefined;
    /** Owner management call. `args` were parsed strictly by the shared protocol. */
    handle(method: BotKnowledgeRpcMethod, session: KnowledgeSession, args: unknown, hosts?: KnowledgeHosts): Promise<unknown>;
    /** Read-only tools of a routed turn (`route.spaceId` non-null). Unattended runs get the schedule subset. */
    tools(route: SpaceRoute, options: {
        readonly unattended: boolean;
    }): BotToolMap;
    transferWriter(): SpaceTransferWriter | undefined;
    transferRoots(target: SpaceTransferTarget): readonly string[] | undefined;
    /** Current derived policies of every account and Bot on this node; missing entries were revoked. */
    applyPolicy(policies: readonly SpacePolicy[]): Promise<void>;
    /** `GET /oauth/notion/start` on the node listener (sets the binding cookie, redirects); headers written as given. */
    handleOAuthStart?(url: URL): Promise<{
        readonly status: number;
        readonly headers: Readonly<Record<string, string>>;
        readonly html?: string;
    }>;
    /** `GET /oauth/notion/callback` with the request's `Cookie` header; `headers` are written as given. */
    handleOAuthCallback?(url: URL, request: {
        readonly cookie?: string;
    }): Promise<{
        readonly status: number;
        readonly html: string;
        readonly headers?: Readonly<Record<string, string>>;
    }>;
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
/** Stable per-login session key; never the lease ID, which changes on every renewal. */
export declare function spaceSessionId(session: Pick<BotSessionActor, "loginSessionId" | "bindingId" | "deviceKeyFingerprint" | "authEpoch">): string;
export declare class BotSpaceRuntime {
    #private;
    readonly router: BotSpaceRouter;
    readonly service: BotSpaceService;
    readonly migration: BotSpaceMigration;
    readonly knowledge?: SpaceKnowledgePort;
    constructor(options: BotSpaceRuntimeOptions);
    /** Trusted policy source shared by the router, migration and transfers. */
    readonly policy: (accountId: string, botId: string) => SpacePolicy | undefined;
    /** The session negotiated `bot/v1/spaces` (never for group anchors or shared group sessions). */
    negotiated(session: BotSessionActor): boolean;
    /** The session negotiated `bot/v1/knowledge` and the node has a knowledge service. */
    knowledgeNegotiated(session: BotSessionActor): boolean;
    hubNegotiated(session: BotSessionActor): boolean;
    /** Catalog bootstrap has no bindings. Content operations always re-resolve a signed space.
     * A conversational write is additionally pinned to the primary topic, never a temporary route. */
    hubSession(session: BotSessionActor, actor: SpaceActor, spaceId: string | undefined, conversation: boolean): KnowledgeSession;
    /**
     * Live actor of one authenticated session on one topic. Every call re-checks the admission fence
     * (signed policy, epochs, login revocation, lease and login expiry) and the account status; it
     * returns `undefined` after logout, account switch, revoke or expiry.
     */
    actor(session: BotSessionActor, threadId: string): SpaceActor;
    /** Live actor of an unattended run of `scheduleId`, bound to the schedule owner's topic. */
    scheduleActor(owner: {
        readonly scheduleId: string;
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
    }): SpaceActor;
    /**
     * Owner management session for `bot/knowledge/*` on one space the live policy already allows.
     * `spaceId` only selects; it never widens a grant. Resolves to `undefined` once anything changes.
     */
    manageSession(actor: SpaceActor, spaceId: string): KnowledgeSession;
    /** Knowledge tools of a routed turn; empty without a space or a knowledge service. */
    knowledgeTools(route: SpaceRoute, options: {
        readonly unattended: boolean;
    }): BotToolMap;
    /** Every derived policy of this node right now (fresh signed policy only). */
    currentPolicies(): SpacePolicy[] | undefined;
    /**
     * Call after every applied signed policy, login revocation or connection change: clears derived
     * caches and hands the current policies to the knowledge service, which unloads revoked libraries.
     * With a stale or missing policy nothing is handed over (every route already fails closed).
     */
    applyPolicy(): Promise<void>;
    close(): Promise<void>;
}
