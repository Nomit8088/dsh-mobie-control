import { type BotMcpConnectionRequest, type BotMcpConnectionResponse, type BotMcpConnectionsContext } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { ConnectorAccessAdapter, ConnectorAccessService, ConnectorScene } from "./connector-access.ts";
import { type EgressDnsResolver } from "./capabilities/egress-proxy.ts";
import type { BotToolMap } from "./capabilities/registry.ts";
import type { McpActionPolicy } from "./config.ts";
import type { BotLedger } from "./ledger.ts";
import type { BotMcpStore } from "./mcp-store.ts";
export interface BotMcpOptions extends McpActionPolicy {
    readonly encryptionKey: Uint8Array;
    readonly publicOrigin?: string;
    readonly maxServers?: number;
    readonly allowPrivateHosts?: boolean;
    readonly resolve?: EgressDnsResolver;
    readonly fetch?: typeof fetch;
}
export interface UserMcpServerSummary {
    readonly readable?: boolean;
    readonly writeCommands?: readonly string[];
    readonly serverId: string;
    readonly revision: number;
    readonly authorizationVersion: string;
    readonly name: string;
    readonly requirement: string;
}
export interface LoadedUserMcpTools {
    readonly tools: BotToolMap;
    readonly actions?: Readonly<Record<string, {
        readonly serverId: string;
        readonly kind: "read" | "write";
        readonly command?: string;
    }>>;
    readonly serverIds?: readonly string[];
    readonly toolServerIds?: Readonly<Record<string, string>>;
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
    get hasActiveWork(): boolean;
    constructor(options: BotMcpOptions, store: BotMcpStore, platformId: string, platformOrigin: string, assertAccess: (session: BotSessionActor) => void, now: () => number, access?: ConnectorAccessService);
    bindAccess(access: ConnectorAccessService): void;
    private accountKeyForActor;
    private ruleVersionFor;
    createAccessAdapter(): ConnectorAccessAdapter;
    close(): void;
    advertised(): BotMcpConnectionsContext;
    clientMetadataDocument(): Record<string, unknown> | null;
    request(session: BotSessionActor, request: BotMcpConnectionRequest): Promise<BotMcpConnectionResponse>;
    oauthCallback(params: URLSearchParams): Promise<boolean>;
    /** Local index only. No credentials, URLs or remote discovery. */
    listServersForTurn(session: BotSessionActor, scene?: ConnectorScene): readonly UserMcpServerSummary[];
    isSkillDependencyAvailable(session: BotSessionActor, id: string, scene?: ConnectorScene): boolean;
    loadToolsForTurn(session: BotSessionActor, ledger: BotLedger, signal: AbortSignal, serverIds?: readonly string[], scene?: ConnectorScene): Promise<LoadedUserMcpTools>;
    private createServer;
    private updateServer;
    private startOAuth;
    private testServer;
    private probeAndPersistTools;
    private deleteServerInternal;
    private discoverOAuth;
    private resolveOAuthClient;
    private resolveAuthHeaders;
    private getRefresh;
    private refreshOAuthToken;
    private markReauthorize;
    private makeServerFetch;
    private safeFetch;
    private assertSafeMcpUrl;
    private serverAccess;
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
