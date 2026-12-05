import { type BotMcpConnectionRequest, type BotMcpConnectionResponse, type BotMcpConnectionsContext } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession } from "./admission.ts";
import { type EgressDnsResolver } from "./capabilities/egress-proxy.ts";
import type { BotToolMap } from "./capabilities/registry.ts";
import type { BotLedger } from "./ledger.ts";
import type { BotMcpStore } from "./mcp-store.ts";
export interface BotMcpOptions {
    readonly encryptionKey: Uint8Array;
    readonly publicOrigin?: string;
    readonly maxServers?: number;
    readonly allowPrivateHosts?: boolean;
    readonly resolve?: EgressDnsResolver;
    readonly fetch?: typeof fetch;
}
export interface LoadedUserMcpTools {
    readonly tools: BotToolMap;
    disconnect(): Promise<void>;
}
export declare class BotMcpConnections {
    #private;
    private readonly options;
    private readonly store;
    private readonly platformId;
    private readonly platformOrigin;
    private readonly assertAccess;
    private readonly now;
    constructor(options: BotMcpOptions, store: BotMcpStore, platformId: string, platformOrigin: string, assertAccess: (session: BotAuthenticatedSession) => void, now: () => number);
    close(): void;
    advertised(): BotMcpConnectionsContext;
    clientMetadataDocument(): Record<string, unknown> | null;
    request(session: BotAuthenticatedSession, request: BotMcpConnectionRequest): Promise<BotMcpConnectionResponse>;
    oauthCallback(params: URLSearchParams): Promise<boolean>;
    loadToolsForTurn(session: BotAuthenticatedSession, ledger: BotLedger, signal: AbortSignal): Promise<LoadedUserMcpTools>;
    private createServer;
    private updateServer;
    private startOAuth;
    private testServer;
    private probeAndPersistTools;
    private toggleServer;
    private deleteServer;
    private discoverOAuth;
    private resolveOAuthClient;
    private resolveAuthHeaders;
    private getRefresh;
    private refreshOAuthToken;
    private markReauthorize;
    private makeServerFetch;
    private safeFetch;
    private assertSafeMcpUrl;
    private isServerEnabledForTurn;
    private toView;
    private callbackUrl;
    private endAttempt;
    private checkAttempt;
    private accountKey;
    private owner;
    private aad;
    private loadServers;
    private saveServers;
}
