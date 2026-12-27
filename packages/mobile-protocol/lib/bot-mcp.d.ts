import { type ConnectionAttemptState } from "./bot-fields.ts";
export declare const BOT_CAP_MCP_CONNECTIONS: "bot/v1/mcp-connections";
export declare const BOT_MCP_OAUTH_CALLBACK_PATH: "/oauth/mcp/callback";
export declare const BOT_MCP_CLIENT_METADATA_PATH: "/oauth/mcp/client-metadata.json";
export declare const BOT_MCP_MAX_SERVERS = 16;
export declare const BOT_MCP_MAX_HEADERS = 16;
export declare const BOT_MCP_MAX_TOOL_NAMES = 64;
export declare const BOT_MCP_AUTH_MODES: readonly ["none", "bearer", "headers", "oauth"];
export type BotMcpAuthMode = (typeof BOT_MCP_AUTH_MODES)[number];
export type BotMcpConnectionState = "ready" | "needs_auth" | "reauthorize" | "error";
export type BotMcpAttemptState = ConnectionAttemptState;
export interface BotMcpConnectionsContext {
    readonly enabled: true;
    readonly oauthEnabled: boolean;
    readonly maxServers: number;
}
export interface BotMcpHeaderEntry {
    readonly name: string;
    readonly value: string;
}
export interface BotMcpServer {
    readonly serverId: string;
    readonly name: string;
    readonly url: string;
    readonly authMode: BotMcpAuthMode;
    readonly revision: number;
    readonly state: BotMcpConnectionState;
    readonly enabledForBot: boolean;
    readonly toolCount: number | null;
    readonly toolNames?: readonly string[];
    readonly lastError?: string;
    readonly hasOAuthClientConfig?: boolean;
    readonly headerNames?: readonly string[];
}
export interface BotMcpServerMutationFields {
    readonly name: string;
    readonly url: string;
    readonly authMode: BotMcpAuthMode;
    readonly bearerToken?: string;
    readonly headers?: readonly BotMcpHeaderEntry[];
    readonly oauthClientId?: string;
    readonly oauthClientSecret?: string;
    readonly oauthScope?: string;
}
export type BotMcpConnectionRequest = {
    readonly action: "list";
} | ({
    readonly action: "create";
} & BotMcpServerMutationFields) | ({
    readonly action: "update";
    readonly serverId: string;
    readonly revision: number;
} & Partial<BotMcpServerMutationFields>) | {
    readonly action: "oauth_start";
    readonly serverId: string;
    readonly revision: number;
} | {
    readonly action: "oauth_status" | "oauth_cancel";
    readonly attemptId: string;
} | {
    readonly action: "test";
    readonly serverId: string;
} | {
    readonly action: "toggle";
    readonly serverId: string;
    readonly revision: number;
    readonly enabled: boolean;
} | {
    readonly action: "delete";
    readonly serverId: string;
    readonly revision: number;
};
export type BotMcpConnectionResponse = {
    readonly action: "list";
    readonly servers: readonly BotMcpServer[];
} | {
    readonly action: "create" | "update" | "test" | "toggle";
    readonly server: BotMcpServer;
} | {
    readonly action: "delete";
    readonly serverId: string;
} | {
    readonly action: "oauth_start";
    readonly serverId: string;
    readonly attemptId: string;
    readonly authorizationUrl: string;
    readonly expiresAt: number;
} | {
    readonly action: "oauth_status" | "oauth_cancel";
    readonly state: BotMcpAttemptState;
};
export declare function isBotMcpServerId(value: unknown): value is string;
export declare function isBotMcpAuthMode(value: unknown): value is BotMcpAuthMode;
export declare function isBotMcpServerUrl(value: unknown): value is string;
export declare function isBotMcpAuthorizationUrl(value: unknown): value is string;
export declare function isBotMcpConnectionsContext(value: unknown): value is BotMcpConnectionsContext;
export declare function parseBotMcpConnectionRequest(value: unknown): BotMcpConnectionRequest | null;
export declare function parseBotMcpConnectionResponse(value: unknown): BotMcpConnectionResponse | null;
