import type { DatabaseSync } from "node:sqlite";
declare const tables: {
    readonly gitlab: "gitlab_connections";
    readonly cteam: "cteam_connections";
    readonly obsidian: "obsidian_connections";
};
export type BotAppConnector = keyof typeof tables;
export type ConnectorCleanupTarget = "all" | "enterprise" | "intranet" | "vault";
interface ConnectorCleanup {
    readonly account_id: string;
    readonly target: ConnectorCleanupTarget;
}
export interface ConnectionRecord<T> {
    readonly revision: number;
    readonly value: T | null;
}
export declare class BotAppConnectionStore {
    private readonly db;
    constructor(db: DatabaseSync);
    protectRepository(repository: string): void;
    protectedRepository(repository: string): boolean;
    hasProtectedRepositories(): boolean;
    isArchivedObsidian(accountId: string): boolean;
    obsidianAccounts(): string[];
    archiveObsidian(accountId: string, scope: string, key: Uint8Array, revision: number, metadata: object): void;
    queueCleanup(accountId: string, target: ConnectorCleanupTarget): void;
    pendingCleanups(accountId?: string): readonly ConnectorCleanup[];
    finishCleanup(accountId: string, target: ConnectorCleanupTarget): void;
    disconnectObsidian(accountId: string, expected: number): void;
    private row;
    private aad;
    read<T>(kind: BotAppConnector, accountId: string, scope: string, key: Uint8Array): ConnectionRecord<T>;
    write<T>(kind: BotAppConnector, accountId: string, scope: string, key: Uint8Array, expected: number, value: T | null): number;
    clear(kind: BotAppConnector, accountId: string): void;
}
export {};
