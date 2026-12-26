import { type BotKnowledgeAction, type BotKnowledgeProvider } from "./bot-spaces.ts";
/**
 * P6 knowledge libraries per space (design 08). Optional capability `bot/v1/knowledge`, offered only
 * together with `bot/v1/spaces` and only when the node configuration enables knowledge; the accepted
 * context then carries `knowledge: true`.
 *
 * Every method is owner-only in a private chat. `spaceId` only selects one of the spaces the live
 * signed policy already allows for this account and Bot; it never widens a grant. `libraryId` must be
 * a knowledge-library resource of that space. Upstream locations, tokens and note content never
 * travel to Gateway. Errors: `permission/denied` (`scope/denied`) for scope, ownership, revoke and
 * stale-revision refusals; `capability/unavailable` without negotiation or when the provider is not
 * configured on the node; `protocol/args-invalid` for rejected frames. Provider failures are returned
 * as `permission/denied` with message `knowledge/<reason>` (see {@link BOT_KNOWLEDGE_REASONS}).
 */
export declare const BOT_CAP_KNOWLEDGE: "bot/v1/knowledge";
export declare const BOT_KNOWLEDGE_RPC_METHODS: readonly ["bot/knowledge/list", "bot/knowledge/connection", "bot/knowledge/roots", "bot/knowledge/roots/select", "bot/knowledge/query", "bot/knowledge/sync", "bot/knowledge/template/preview", "bot/knowledge/template/confirm"];
export type BotKnowledgeRpcMethod = (typeof BOT_KNOWLEDGE_RPC_METHODS)[number];
export declare function isBotKnowledgeRpcMethod(method: unknown): method is BotKnowledgeRpcMethod;
/**
 * `unconnected`: no node connection. `awaiting_roots`: Notion authorized but no root selected.
 * `ready`: last verification succeeded. `stale`: offline but authorized, last verified copy only.
 * `conflict`: Git replica refused (local commits, dirty tree, divergence). `revoked`: upstream or
 * policy access lost; nothing is readable. `error`: unknown failure; nothing is readable.
 */
export declare const BOT_KNOWLEDGE_STATES: readonly ["unconnected", "awaiting_roots", "ready", "stale", "conflict", "revoked", "error"];
export type BotKnowledgeState = (typeof BOT_KNOWLEDGE_STATES)[number];
export declare const BOT_KNOWLEDGE_REASONS: readonly ["disconnected", "select-roots", "denied", "rate-limited", "truncated", "unsupported", "conflict", "unavailable", "offline", "callback", "preview", "unknown", "unverified", "busy"];
export type BotKnowledgeReason = (typeof BOT_KNOWLEDGE_REASONS)[number];
export declare const BOT_KNOWLEDGE_TEMPLATES: readonly ["inbox", "ideas", "learning", "plans"];
export type BotKnowledgeTemplate = (typeof BOT_KNOWLEDGE_TEMPLATES)[number];
export declare const BOT_KNOWLEDGE_CONNECTION_ACTIONS: readonly ["view", "connect", "disconnect"];
export type BotKnowledgeConnectionAction = (typeof BOT_KNOWLEDGE_CONNECTION_ACTIONS)[number];
export declare const BOT_KNOWLEDGE_MAX_LIBRARIES = 32;
export declare const BOT_KNOWLEDGE_MAX_ROOTS = 64;
export declare const BOT_KNOWLEDGE_MAX_ITEMS = 100;
export declare const BOT_KNOWLEDGE_TITLE_MAX = 512;
export declare const BOT_KNOWLEDGE_QUERY_MAX = 512;
/** Upper bound of one returned note or page body (UTF-16 code units). */
export declare const BOT_KNOWLEDGE_CONTENT_MAX = 65536;
export declare const BOT_KNOWLEDGE_URL_MAX = 2048;
export interface BotKnowledgeRoot {
    readonly rootId: string;
    readonly title: string;
}
export interface BotKnowledgeLibraryView {
    readonly libraryId: string;
    readonly spaceId: string;
    readonly provider: BotKnowledgeProvider;
    /** Effective actions: signed policy ∩ provider limits ∩ live connection. */
    readonly actions: readonly BotKnowledgeAction[];
    readonly state: BotKnowledgeState;
    /** Selected Notion roots (title as last verified); absent for Obsidian. */
    readonly roots?: readonly BotKnowledgeRoot[];
    readonly lastSyncedAt?: number;
    readonly reason?: BotKnowledgeReason;
    /** Binding revision from the signed policy; changes whenever the grant changes. */
    readonly revision: number;
}
export interface BotKnowledgeListArgs {
    readonly threadId: string;
    readonly spaceId: string;
}
export interface BotKnowledgeListResponse {
    readonly items: readonly BotKnowledgeLibraryView[];
}
interface LibraryArgs {
    readonly threadId: string;
    readonly spaceId: string;
    readonly libraryId: string;
}
export interface BotKnowledgeConnectionArgs extends LibraryArgs {
    readonly action: BotKnowledgeConnectionAction;
}
export interface BotKnowledgeConnectionResponse {
    readonly library: BotKnowledgeLibraryView;
    /** Notion `connect` only: one-time authorization URL whose callback lands on the node. */
    readonly authUrl?: string;
}
export interface BotKnowledgeRootsArgs extends LibraryArgs {
    readonly cursor?: string;
}
export interface BotKnowledgeRootsResponse {
    readonly items: readonly BotKnowledgeRoot[];
    readonly nextCursor?: string;
}
export interface BotKnowledgeSelectRootsArgs extends LibraryArgs {
    readonly rootIds: readonly string[];
    /** `library.revision` the selection was made against. */
    readonly expectedRevision: number;
}
export interface BotKnowledgeSelectRootsResponse {
    readonly library: BotKnowledgeLibraryView;
}
export type BotKnowledgeQueryArgs = LibraryArgs & ({
    readonly query: string;
    readonly ref?: never;
} | {
    readonly ref: string;
    readonly query?: never;
});
export interface BotKnowledgeItem {
    /** Opaque reference: a vault-relative note path or a Notion page ID inside an authorized root. */
    readonly ref: string;
    readonly title: string;
    readonly snippet?: string;
    readonly content?: string;
    readonly truncated?: boolean;
}
export interface BotKnowledgeQueryResponse {
    readonly items: readonly BotKnowledgeItem[];
    readonly freshness: "fresh" | "stale";
    readonly lastSyncedAt?: number;
}
export type BotKnowledgeSyncArgs = LibraryArgs;
export interface BotKnowledgeSyncResponse {
    readonly status: "updated" | "unchanged" | "offline" | "conflict";
    readonly library: BotKnowledgeLibraryView;
}
export interface BotKnowledgeTemplatePreviewArgs extends LibraryArgs {
    /** Authorized page the template is created under. */
    readonly parentId: string;
    readonly template: BotKnowledgeTemplate;
}
export interface BotKnowledgeTemplatePreviewResponse {
    readonly previewId: string;
    readonly parentId: string;
    readonly title: string;
    /** Exactly the text a confirmed write creates. */
    readonly text: string;
}
export interface BotKnowledgeTemplateConfirmArgs extends LibraryArgs {
    readonly previewId: string;
    readonly decision: "approve" | "cancel";
}
export interface BotKnowledgeTemplateConfirmResponse {
    /** `unknown`: the upstream may have committed; the same preview is never offered again. */
    readonly state: "written" | "cancelled" | "unknown";
    /** Present exactly for `written`. */
    readonly pageId?: string;
}
export interface BotKnowledgeRpcArgsMap {
    "bot/knowledge/list": BotKnowledgeListArgs;
    "bot/knowledge/connection": BotKnowledgeConnectionArgs;
    "bot/knowledge/roots": BotKnowledgeRootsArgs;
    "bot/knowledge/roots/select": BotKnowledgeSelectRootsArgs;
    "bot/knowledge/query": BotKnowledgeQueryArgs;
    "bot/knowledge/sync": BotKnowledgeSyncArgs;
    "bot/knowledge/template/preview": BotKnowledgeTemplatePreviewArgs;
    "bot/knowledge/template/confirm": BotKnowledgeTemplateConfirmArgs;
}
/** Note paths and page IDs: printable, no traversal, bounded. */
export declare function isBotKnowledgeRef(value: unknown): value is string;
export declare function checkBotKnowledgeLibraryView(value: unknown): value is BotKnowledgeLibraryView;
export declare function parseBotKnowledgeRpcArgs(method: BotKnowledgeRpcMethod, value: unknown): unknown;
export declare function parseBotKnowledgeListResponse(value: unknown): BotKnowledgeListResponse | null;
export declare function parseBotKnowledgeConnectionResponse(value: unknown): BotKnowledgeConnectionResponse | null;
export declare function parseBotKnowledgeRootsResponse(value: unknown): BotKnowledgeRootsResponse | null;
export declare function parseBotKnowledgeSelectRootsResponse(value: unknown): BotKnowledgeSelectRootsResponse | null;
export declare function parseBotKnowledgeQueryResponse(value: unknown): BotKnowledgeQueryResponse | null;
export declare function parseBotKnowledgeSyncResponse(value: unknown): BotKnowledgeSyncResponse | null;
export declare function parseBotKnowledgeTemplatePreviewResponse(value: unknown): BotKnowledgeTemplatePreviewResponse | null;
export declare function parseBotKnowledgeTemplateConfirmResponse(value: unknown): BotKnowledgeTemplateConfirmResponse | null;
export {};
