import { type BotMemoryCategory } from "./bot-memory.ts";
/**
 * P7 spaces (design 09): topic routing, owner labels, confirmed cross-space transfer and owner
 * memory management. Optional capability: when a node does not advertise it the App keeps the
 * legacy single-scope behaviour and never sends these methods.
 *
 * The node offers `bot/v1/spaces` only when its configuration enables spaces and the signed policy
 * of the account carries a `spaces` section; the accepted context then carries `spaces: true`.
 * Wire errors reuse existing codes: `permission/denied` (message `scope/denied`) for every scope,
 * egress, ownership, digest, expiry or replay refusal, `capability/unavailable` when the session
 * did not negotiate the capability, and `protocol/args-invalid` for frames the parsers reject.
 */
export declare const BOT_CAP_SPACES: "bot/v1/spaces";
export declare const BOT_SPACE_RPC_METHODS: readonly ["bot/space/list", "bot/space/configure", "bot/space/resolve", "bot/space/transfer/prepare", "bot/space/transfer/confirm", "bot/space/memory/classify", "bot/space/memory/list", "bot/space/memory/undo", "bot/space/memory/delete"];
export type BotSpaceRpcMethod = (typeof BOT_SPACE_RPC_METHODS)[number];
export declare function isBotSpaceRpcMethod(method: unknown): method is BotSpaceRpcMethod;
export declare const BOT_SPACE_KINDS: readonly ["personal", "technical", "business"];
export type BotSpaceKind = (typeof BOT_SPACE_KINDS)[number];
export declare const BOT_SPACE_RESOLVE_MODES: readonly ["primary", "temporary", "choose", "unassigned", "legacy"];
export type BotSpaceResolveMode = (typeof BOT_SPACE_RESOLVE_MODES)[number];
export declare const BOT_SPACE_TRANSFER_DECISIONS: readonly ["approve", "reject", "cancel"];
export type BotSpaceTransferDecision = (typeof BOT_SPACE_TRANSFER_DECISIONS)[number];
/**
 * `pending` until the owner decides. `approved` carries a single-use `approvedRef`; `written` and
 * `unknown` are the writer's outcomes (unknown is never offered again). `rejected`, `cancelled`,
 * `expired` and `invalidated` (digest, target or revision changed) never yield a usable reference.
 */
export declare const BOT_SPACE_TRANSFER_STATES: readonly ["pending", "approved", "rejected", "cancelled", "expired", "invalidated", "written", "unknown"];
export type BotSpaceTransferState = (typeof BOT_SPACE_TRANSFER_STATES)[number];
export declare const BOT_SPACE_MEMORY_LEVELS: readonly ["global", "space"];
export type BotSpaceMemoryLevel = (typeof BOT_SPACE_MEMORY_LEVELS)[number];
export declare const BOT_SPACE_ID_MAX = 256;
export declare const BOT_SPACE_MAX_ITEMS = 64;
export declare const BOT_SPACE_LABEL_MAX = 80;
export declare const BOT_SPACE_TRANSFER_MAX_REFS = 16;
export declare const BOT_SPACE_TRANSFER_EXCERPT_MAX = 4096;
export declare const BOT_SPACE_TRANSFER_TITLE_MAX = 120;
/** Upper bound of the UTF-8 bytes (title + text) a transfer may move. */
export declare const BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES: number;
/** Matches the node-side batch limit of the memory migration. */
export declare const BOT_SPACE_CLASSIFY_MAX_IDS = 100;
export interface BotSpaceItem {
    readonly spaceId: string;
    readonly kind: BotSpaceKind;
    /** Policy revision of the space (limits, bindings, grant). */
    readonly revision: number;
    readonly egress: boolean;
    /** Owner alias; absent when never set. */
    readonly label?: string;
    /** Revision of the owner alias, `0` when never set. */
    readonly labelRevision: number;
}
export interface BotSpaceListArgs {
    readonly threadId: string;
}
export interface BotSpaceListResponse {
    readonly items: readonly BotSpaceItem[];
}
/** Label/alias only: kind, bindings, egress and enablement come from the trusted policy and cannot be widened here. */
export interface BotSpaceConfigureArgs {
    readonly threadId: string;
    readonly spaceId: string;
    readonly label: string;
    /** Current label revision (`0` when never set). */
    readonly expectedRevision: number;
}
export interface BotSpaceConfigureResponse {
    readonly spaceId: string;
    readonly revision: number;
}
export interface BotSpaceResolveArgs {
    readonly threadId: string;
    /** The user's own message that this turn answers. */
    readonly messageId: string;
    /** A space the user explicitly addressed in that message. Never model output. */
    readonly explicitTarget?: string;
}
export interface BotSpaceChoice {
    readonly spaceId: string;
    readonly kind: BotSpaceKind;
    readonly label?: string;
}
export interface BotSpaceResolveResponse {
    readonly mode: BotSpaceResolveMode;
    /** Present exactly for `primary` and `temporary`. */
    readonly spaceId?: string;
    /** Present exactly for `primary` (the topic) and `temporary` (an independent `ctx_…`). */
    readonly contextId?: string;
    /** Present exactly for `choose`. */
    readonly choices?: readonly BotSpaceChoice[];
}
export interface BotSpaceSourceRef {
    readonly messageId: string;
    /** User-selected fragment; must be an exact substring of that message. */
    readonly excerpt?: string;
}
export interface BotSpaceTargetRef {
    readonly libraryId: string;
    /** Root page of the target library the new page is created under. */
    readonly rootRef: string;
}
export interface BotSpaceTransferPrepareArgs {
    readonly threadId: string;
    readonly sourceRefs: readonly BotSpaceSourceRef[];
    readonly toSpaceId: string;
    readonly targetRef: BotSpaceTargetRef;
    readonly title?: string;
}
export interface BotSpaceTransferPreview {
    readonly fromSpaceId: string;
    readonly toSpaceId: string;
    readonly targetRef: BotSpaceTargetRef;
    readonly title: string;
    /** Exactly the text a confirmed write sends; nothing else leaves the source space. */
    readonly text: string;
    /** UTF-8 bytes of title + text. */
    readonly bytes: number;
}
export interface BotSpaceTransferPrepareResponse {
    readonly transferId: string;
    readonly preview: BotSpaceTransferPreview;
    /** Lower-case hex sha256 binding preview bytes, spaces, target and all authorizing revisions. */
    readonly digest: string;
    readonly expiresAt: number;
}
export interface BotSpaceTransferConfirmArgs {
    readonly threadId: string;
    readonly transferId: string;
    readonly digest: string;
    readonly decision: BotSpaceTransferDecision;
}
export interface BotSpaceTransferConfirmResponse {
    readonly state: BotSpaceTransferState;
    /** Present exactly when `state` is `approved`. */
    readonly approvedRef?: string;
}
export interface BotSpaceMemoryClassifyArgs {
    readonly threadId: string;
    /** Idempotency key of one owner batch. */
    readonly batchId: string;
    readonly memoryIds: readonly string[];
    readonly targetLevel: BotSpaceMemoryLevel;
    /** Required for `space`, forbidden for `global`. */
    readonly spaceId?: string;
    /** Owner evidence (the user message or owner action) required for `global`; forbidden for `space`. */
    readonly explicitSourceId?: string;
}
export interface BotSpaceMemoryClassifyResponse {
    readonly revision: number;
    readonly changed: number;
}
export declare function isBotSpaceId(value: unknown): value is string;
export declare function isBotSpaceLabel(value: unknown): value is string;
export declare function parseBotSpaceListArgs(value: unknown): BotSpaceListArgs | null;
export declare function parseBotSpaceListResponse(value: unknown): BotSpaceListResponse | null;
export declare function parseBotSpaceConfigureArgs(value: unknown): BotSpaceConfigureArgs | null;
export declare function parseBotSpaceConfigureResponse(value: unknown): BotSpaceConfigureResponse | null;
export declare function parseBotSpaceResolveArgs(value: unknown): BotSpaceResolveArgs | null;
export declare function parseBotSpaceResolveResponse(value: unknown): BotSpaceResolveResponse | null;
export declare function parseBotSpaceTransferPrepareArgs(value: unknown): BotSpaceTransferPrepareArgs | null;
export declare function parseBotSpaceTransferPrepareResponse(value: unknown): BotSpaceTransferPrepareResponse | null;
export declare function parseBotSpaceTransferConfirmArgs(value: unknown): BotSpaceTransferConfirmArgs | null;
export declare function parseBotSpaceTransferConfirmResponse(value: unknown): BotSpaceTransferConfirmResponse | null;
export declare function parseBotSpaceMemoryClassifyArgs(value: unknown): BotSpaceMemoryClassifyArgs | null;
export declare function parseBotSpaceMemoryClassifyResponse(value: unknown): BotSpaceMemoryClassifyResponse | null;
/** `unclassified` lists the legacy L1/L2 rows, which are never injected while spaces are routed. */
export declare const BOT_SPACE_MEMORY_LIST_LEVELS: readonly ["global", "space", "unclassified"];
export type BotSpaceMemoryListLevel = (typeof BOT_SPACE_MEMORY_LIST_LEVELS)[number];
export declare const BOT_SPACE_MEMORY_LIST_MAX = 100;
export declare const BOT_SPACE_MEMORY_CONTENT_MAX = 4096;
export interface BotSpaceMemoryListArgs {
    readonly threadId: string;
    readonly level: BotSpaceMemoryListLevel;
    /** Required for `space`, forbidden otherwise. */
    readonly spaceId?: string;
    readonly limit?: number;
    readonly offset?: number;
}
export interface BotSpaceMemoryEntry {
    readonly memoryId: string;
    readonly level: BotSpaceMemoryListLevel;
    /** Present exactly for `space`. */
    readonly spaceId?: string;
    /** Present exactly for `unclassified`: the legacy layer (`account` = L1, `bot` = L2). */
    readonly legacyLevel?: "account" | "bot";
    readonly category: BotMemoryCategory;
    readonly content: string;
    readonly pinned: boolean;
    readonly locked: boolean;
    /** Present exactly for `global`: how the owner evidenced the global scope. */
    readonly evidence?: "user_message" | "owner_classify";
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface BotSpaceMemoryListResponse {
    readonly items: readonly BotSpaceMemoryEntry[];
    readonly total: number;
}
export interface BotSpaceMemoryUndoArgs {
    readonly threadId: string;
    readonly batchId: string;
}
export type BotSpaceMemoryUndoResponse = BotSpaceMemoryClassifyResponse;
export interface BotSpaceMemoryDeleteArgs {
    readonly threadId: string;
    readonly level: BotSpaceMemoryLevel;
    /** Required for `space`, forbidden for `global`. */
    readonly spaceId?: string;
    readonly memoryId: string;
}
export interface BotSpaceMemoryDeleteResponse {
    readonly deleted: boolean;
}
export declare function parseBotSpaceMemoryListArgs(value: unknown): BotSpaceMemoryListArgs | null;
export declare function parseBotSpaceMemoryListResponse(value: unknown): BotSpaceMemoryListResponse | null;
export declare function parseBotSpaceMemoryUndoArgs(value: unknown): BotSpaceMemoryUndoArgs | null;
export declare function parseBotSpaceMemoryDeleteArgs(value: unknown): BotSpaceMemoryDeleteArgs | null;
export declare function parseBotSpaceMemoryDeleteResponse(value: unknown): BotSpaceMemoryDeleteResponse | null;
/** Strict args check for every `bot/space/*` method, used by the shared frame parser. */
export declare function parseBotSpaceRpcArgs(method: BotSpaceRpcMethod, value: unknown): unknown;
export interface BotSpaceRpcArgsMap {
    "bot/space/list": BotSpaceListArgs;
    "bot/space/configure": BotSpaceConfigureArgs;
    "bot/space/resolve": BotSpaceResolveArgs;
    "bot/space/transfer/prepare": BotSpaceTransferPrepareArgs;
    "bot/space/transfer/confirm": BotSpaceTransferConfirmArgs;
    "bot/space/memory/classify": BotSpaceMemoryClassifyArgs;
    "bot/space/memory/list": BotSpaceMemoryListArgs;
    "bot/space/memory/undo": BotSpaceMemoryUndoArgs;
    "bot/space/memory/delete": BotSpaceMemoryDeleteArgs;
}
/** Route of a started turn, echoed only to sessions that negotiated `bot/v1/spaces`. */
export interface BotTurnSpaceRoute {
    readonly mode: "primary" | "temporary";
    readonly spaceId: string;
    readonly contextId: string;
}
export declare function isBotTurnSpaceRoute(value: unknown): value is BotTurnSpaceRoute;
/**
 * Trusted upper bound of one account's spaces on one node. Gateway signs it; the node intersects it
 * with live local state (connections, credentials, topic bindings). Gateway never stores or sends
 * note titles, indexes, bodies or tokens. Absent on nodes that did not report `spaces: true`.
 */
export declare const BOT_SPACE_RESOURCE_TYPES: readonly ["knowledge-library", "dsh-host", "connector"];
export type BotSpaceResourceType = (typeof BOT_SPACE_RESOURCE_TYPES)[number];
export declare const BOT_KNOWLEDGE_PROVIDERS: readonly ["notion", "obsidian"];
export type BotKnowledgeProvider = (typeof BOT_KNOWLEDGE_PROVIDERS)[number];
export declare const BOT_KNOWLEDGE_ACTIONS: readonly ["read", "sync", "write", "manage"];
export type BotKnowledgeAction = (typeof BOT_KNOWLEDGE_ACTIONS)[number];
/** Upper bound only. The Gateway gates expanded Obsidian grants on node support. */
export declare const BOT_KNOWLEDGE_PROVIDER_ACTIONS: Readonly<Record<BotKnowledgeProvider, readonly BotKnowledgeAction[]>>;
/** Account-level connectors a space may additionally bind. Unbound connectors are not mounted in routed turns. */
export declare const BOT_SPACE_CONNECTOR_IDS: readonly ["google", "mail", "cli", "mcp", "gitlab", "cteam"];
export type BotSpaceConnectorId = (typeof BOT_SPACE_CONNECTOR_IDS)[number];
export declare const BOT_SPACE_CONNECTOR_ACTIONS: readonly ["read", "write"];
export declare const BOT_SPACE_POLICY_MAX_SPACES = 64;
export declare const BOT_SPACE_POLICY_MAX_RESOURCES = 32;
export type BotSpacePolicyResource = {
    readonly resourceType: "knowledge-library";
    /** Opaque library ID; upstream location and credentials stay on the node. */
    readonly resourceId: string;
    readonly provider: BotKnowledgeProvider;
    readonly actions: readonly BotKnowledgeAction[];
    /** Strictly increasing per space and resource, including revoke then re-grant. */
    readonly revision: number;
} | {
    readonly resourceType: "dsh-host";
    /** Must be one of the account's signed `dshHosts`. */
    readonly resourceId: string;
    readonly actions: readonly ["dispatch"];
    readonly revision: number;
} | {
    readonly resourceType: "connector";
    readonly resourceId: BotSpaceConnectorId;
    readonly actions: readonly ("read" | "write")[];
    readonly revision: number;
};
export interface BotSpacePolicyGrant {
    readonly botId: string;
    readonly spaceId: string;
    readonly kind: BotSpaceKind;
    /** Bumped whenever this space's limits, resources or grant change, including revoke then re-grant. */
    readonly revision: number;
    readonly enabled: boolean;
    /** Whether minimal content may leave this space through a confirmed transfer. */
    readonly egress: boolean;
    readonly resources: readonly BotSpacePolicyResource[];
}
export interface BotAccountSpacePolicy {
    /** Monotonic per node and account; bumped on every change of any item. */
    readonly revision: number;
    readonly items: readonly BotSpacePolicyGrant[];
}
export declare function checkBotSpacePolicyResource(value: unknown): value is BotSpacePolicyResource;
export declare function checkBotSpacePolicyGrant(value: unknown): value is BotSpacePolicyGrant;
export declare function checkBotAccountSpacePolicy(value: unknown): value is BotAccountSpacePolicy;
export declare function parseBotAccountSpacePolicy(value: unknown): BotAccountSpacePolicy | null;
export declare const PLATFORM_APP_BOT_SPACES_LIST_PATH: "/api/v1/app/bot-spaces/list";
export declare const PLATFORM_APP_BOT_SPACES_POLICY_PATH: "/api/v1/app/bot-spaces/policy";
/** Web console / admin equivalent of design 09's `POST /api/v1/resources/spaces/policy`. */
export declare const PLATFORM_SPACES_POLICY_PATH: "/api/v1/resources/spaces/policy";
/** Resource request without revision: Gateway assigns resource and space revisions. */
export type BotSpacePolicyResourceInput = {
    readonly resourceType: "knowledge-library";
    readonly resourceId: string;
    readonly provider: BotKnowledgeProvider;
    readonly actions: readonly BotKnowledgeAction[];
} | {
    readonly resourceType: "dsh-host";
    readonly resourceId: string;
    readonly actions: readonly ["dispatch"];
} | {
    readonly resourceType: "connector";
    readonly resourceId: BotSpaceConnectorId;
    readonly actions: readonly ("read" | "write")[];
};
export interface PlatformBotSpacePolicyRequest {
    readonly registrationId?: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly kind: BotSpaceKind;
    readonly enabled: boolean;
    readonly egress: boolean;
    readonly resources: readonly BotSpacePolicyResourceInput[];
    /** Current space revision for compare-and-set; `0` creates the space. */
    readonly expectedRevision: number;
}
export interface PlatformBotSpacePolicyResponse {
    readonly spaceId: string;
    readonly revision: number;
    /** The account's `spaces.revision` that the next signed node policy carries. */
    readonly policyRevision: number;
}
export interface PlatformBotSpaceListRequest {
    readonly registrationId?: string;
    readonly nodeId: string;
    readonly botId: string;
}
export interface PlatformBotSpaceListResponse {
    readonly policyRevision: number;
    readonly items: readonly BotSpacePolicyGrant[];
}
export declare function parsePlatformBotSpacePolicyRequest(value: unknown): PlatformBotSpacePolicyRequest | null;
export declare function parsePlatformBotSpacePolicyResponse(value: unknown): PlatformBotSpacePolicyResponse | null;
export declare function parsePlatformBotSpaceListRequest(value: unknown): PlatformBotSpaceListRequest | null;
export declare function parsePlatformBotSpaceListResponse(value: unknown): PlatformBotSpaceListResponse | null;
