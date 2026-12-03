import { type Tool } from "@mastra/core/tools";
import type { BotSendTurnInput, BotTurnGitHubSearch } from "../engine/types.ts";
import { type PublicMcpServerConfig } from "../config.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
import { type PublicUrlReader } from "./public-url.ts";
export interface SearchResultItem {
    readonly title: string;
    readonly url: string;
    readonly snippet: string;
}
export type SearchBackend = (input: {
    readonly query: string;
    readonly maxResults: number;
    readonly signal: AbortSignal;
}) => Promise<readonly SearchResultItem[]>;
export interface BotSearchCapabilityOptions {
    readonly backend?: SearchBackend;
    readonly fetchReader?: PublicUrlReader;
    readonly maxResultBytes?: number;
    readonly timeoutMs?: number;
    readonly defaultMaxResults?: number;
    readonly maxDailySearches?: number;
    readonly publicMcpServers?: readonly PublicMcpServerConfig[];
    readonly now?: () => number;
}
export declare function resolveBotSearchOptions(botId: string | undefined, searchByBot: Readonly<Record<string, BotSearchCapabilityOptions>> | undefined, defaultSearch: BotSearchCapabilityOptions | undefined): BotSearchCapabilityOptions | undefined;
export declare const DEFAULT_SEARCH_MAX_RESULT_BYTES: number;
export declare const DEFAULT_SEARCH_TIMEOUT_MS = 10000;
export declare const DEFAULT_SEARCH_MAX_RESULTS = 5;
/**
 * Validates that a mounted MCP server is strictly a public, read-only HTTP(S) endpoint
 * with NO injected private credentials, cookies, OAuth providers, or stdio shell commands.
 */
export declare function validatePublicReadOnlyMcpServer(server: PublicMcpServerConfig): URL;
interface PublicSearchToolOptions {
    readonly structuredErrors?: boolean;
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly maxResultBytes?: number;
    readonly timeoutMs?: number;
    readonly maxDailySearches?: number;
    readonly signal?: AbortSignal;
    readonly now?: () => number;
}
export declare function createWebSearchTool(params: PublicSearchToolOptions & {
    readonly backend: SearchBackend;
    readonly defaultMaxResults?: number;
}): Tool<{
    query: string;
    maxResults?: number | undefined;
}, {
    error: true;
    code: "protocol/args-invalid" | "capability/forbidden" | "search/quota-exceeded" | "search/timeout" | "search/failed";
    message: string;
} | {
    results: {
        title: string;
        url: string;
        snippet: string;
    }[];
    truncated: boolean;
    bytes: number;
}, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_web_search", unknown>;
export declare function createReadPublicUrlTool(params: PublicSearchToolOptions & {
    readonly fetchReader: PublicUrlReader;
}): Tool<{
    url: string;
}, {
    error: true;
    code: "protocol/args-invalid" | "capability/forbidden" | "search/quota-exceeded" | "search/timeout" | "search/failed";
    message: string;
} | {
    title: string;
    url: string;
    text: string;
    truncated: boolean;
}, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_read_public_url", unknown>;
export declare function createGitHubConnectionSearchTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly search: BotTurnGitHubSearch;
    readonly options?: BotSearchCapabilityOptions;
    readonly signal: AbortSignal;
    readonly now: () => number;
}): Tool<{
    query: string;
}, {
    status: "ok" | "unavailable";
    items: {
        title: string;
        url: string;
        excerpt: string;
    }[];
    truncated: boolean;
}, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_github_connection_search", unknown>;
export declare function createGoogleConnectionTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly google: NonNullable<BotSendTurnInput["google"]>;
    readonly options?: BotSearchCapabilityOptions;
    readonly signal: AbortSignal;
    readonly now: () => number;
}): Tool<{
    action: "search" | "read";
    service: "gmail" | "calendar" | "drive";
    query?: string | undefined;
    id?: string | undefined;
}, {
    status: "ok" | "unavailable";
    items: {
        title: string;
        excerpt: string;
        id?: string | undefined;
        url?: string | undefined;
    }[];
    truncated: boolean;
}, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_google_workspace", unknown>;
export interface LoadedPublicMcpTools {
    readonly tools: Record<string, Tool<any, any, any, any, any, any>>;
    disconnect(): Promise<void>;
}
/**
 * Mounts public read-only MCP servers via `@mastra/mcp` (`registerProcessHooks: false`),
 * enforcing zero private credential injection, read-only tool filtering, daily search quota,
 * per-call timeout, and response byte bounds.
 */
export declare function loadPublicReadOnlyMcpTools(servers: readonly PublicMcpServerConfig[], params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly maxResultBytes?: number;
    readonly timeoutMs?: number;
    readonly maxDailySearches?: number;
    readonly signal?: AbortSignal;
    readonly now?: () => number;
}): Promise<LoadedPublicMcpTools>;
export {};
