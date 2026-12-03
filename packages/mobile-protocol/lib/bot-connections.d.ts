import type { BotSigned } from './bot.ts';
export declare const PLATFORM_APP_CONNECTIONS_PATH: "/api/v1/app/connections";
export declare const PLATFORM_GITHUB_CONNECT_CALLBACK_PATH: "/api/v1/connectors/github/callback";
export declare const PLATFORM_BOT_NODE_CONNECTIONS_PATH: "/api/v1/bot-nodes/connections/search";
export declare const CONNECTION_RESOURCE_LIMIT = 250;
export declare const CONNECTION_GRANT_RESOURCE_LIMIT = 50;
export declare const CONNECTION_GRANT_LIMIT = 64;
export declare const CONNECTION_BOT_LIMIT = 250;
export declare const CONNECTION_SEARCH_LIMIT = 10;
export type ConnectorId = 'github';
export interface ConnectionBot {
    readonly nodeId: string;
    readonly botId: string;
}
export interface AppConnectionBot extends ConnectionBot {
    readonly displayName: string;
}
export interface AppConnectionResource {
    readonly id: string;
    readonly label: string;
}
export interface AppConnectionGrant extends ConnectionBot {
    readonly resourceIds: readonly string[];
}
export interface AppConnection {
    readonly connectionId: string;
    readonly connectorId: ConnectorId;
    readonly label: string;
    readonly revision: number;
    readonly state: 'connected' | 'reauthorize';
    readonly grants: readonly AppConnectionGrant[];
}
export type AppConnectionRequest = {
    readonly action: 'list';
} | {
    readonly action: 'start';
    readonly connectorId: ConnectorId;
} | {
    readonly action: 'installation';
    readonly connectorId: ConnectorId;
} | {
    readonly action: 'status';
    readonly attemptId: string;
} | {
    readonly action: 'resources';
    readonly connectionId: string;
} | ({
    readonly action: 'grant';
    readonly connectionId: string;
    readonly revision: number;
} & AppConnectionGrant) | {
    readonly action: 'disconnect';
    readonly connectionId: string;
    readonly revision: number;
};
export type AppConnectionResponse = {
    readonly action: 'list';
    readonly enabledConnectors: readonly ConnectorId[];
    readonly connections: readonly AppConnection[];
    readonly bots: readonly AppConnectionBot[];
} | {
    readonly action: 'start';
    readonly attemptId: string;
    readonly authorizationUrl: string;
    readonly expiresAt: number;
} | {
    readonly action: 'installation';
    readonly installationUrl: string | null;
} | {
    readonly action: 'status';
    readonly state: 'pending' | 'connected' | 'failed' | 'expired';
    readonly connectionId: string | null;
} | {
    readonly action: 'resources';
    readonly connectionId: string;
    readonly revision: number;
    readonly resources: readonly AppConnectionResource[];
} | {
    readonly action: 'grant';
    readonly connection: AppConnection;
} | {
    readonly action: 'disconnect';
    readonly connectionId: string;
};
export interface BotConnectionSearchRequest {
    readonly lease: BotSigned<'bot-lease'>;
    readonly query: string;
}
export interface BotConnectionSearchItem {
    readonly title: string;
    readonly url: string;
    readonly excerpt: string;
}
export interface BotConnectionSearchResponse {
    readonly items: readonly BotConnectionSearchItem[];
}
export declare function isGitHubAppInstallationUrl(value: unknown): value is string;
export declare function parseAppConnectionRequest(v: unknown): AppConnectionRequest | null;
export declare function parseAppConnectionResponse(v: unknown): AppConnectionResponse | null;
export declare const isConnectionSearchQuery: (v: unknown) => v is string;
export declare function parseBotConnectionSearchRequest(v: unknown): BotConnectionSearchRequest | null;
export declare function parseBotConnectionSearchResponse(v: unknown): BotConnectionSearchResponse | null;
