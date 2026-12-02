import { type AppConnectionRequest, type AppConnectionResponse, type BotConnectionSearchResponse, type BotLease } from '@dsh-mobile/protocol';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformBots } from './platform-bots.ts';
import type { PlatformStore } from './platform-store.ts';
import { type GitHubConnector } from './github-connector.ts';
export type ConnectionAppIdentity = {
    readonly accountId: string;
    readonly loginId: string;
    readonly deviceId: string;
    readonly keyFingerprint: string;
    readonly registrationId: string;
};
export type GitHubConnectionOptions = {
    readonly provider: Pick<GitHubConnector, 'authorizeUrl' | 'exchangeCode' | 'refreshToken' | 'getUser' | 'listRepositories' | 'listRepositoryItems'>;
    readonly encryptionKey: Uint8Array;
};
export declare class PlatformConnections {
    #private;
    private readonly store;
    private readonly control;
    private readonly bots;
    constructor(store: PlatformStore, control: Pick<PlatformControl, 'overlayPhone'>, bots: Pick<PlatformBots, 'appBots'>, options?: GitHubConnectionOptions);
    get enabled(): boolean;
    private provider;
    private associatedData;
    private encrypt;
    private decrypt;
    private connection;
    private getConnection;
    private visibleBots;
    private view;
    private liveIdentity;
    private recheck;
    private start;
    private status;
    handle(identity: ConnectionAppIdentity, request: AppConnectionRequest): Promise<AppConnectionResponse>;
    private saveGrant;
    private resourcesOrGrant;
    private assertRevision;
    private reauthorize;
    private accessToken;
    private repositories;
    private withinAttempt;
    complete(state: string, code: string | null): Promise<boolean>;
    private failAttempt;
    search(lease: BotLease, query: string, authorize: (now: number) => void): Promise<BotConnectionSearchResponse>;
    private withProvider;
}
