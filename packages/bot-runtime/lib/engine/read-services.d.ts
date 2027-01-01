export declare const reads: readonly ["read", "search"];
export type ReadAction = typeof reads[number];
export type ServiceGrant = {
    serverId: string;
    revision: number;
    authorizationVersion: string;
    actions: readonly string[];
    /** Local, reviewed names. A change to the action contract must bump the definition revision. */
    label: string;
    qualifier: string;
    service?: string;
    definitionRevision?: number;
    aliases?: readonly string[];
    usage?: string;
};
type Connection = Pick<ServiceGrant, "serverId" | "revision" | "authorizationVersion"> & {
    read(action: ReadAction, query: string, signal: AbortSignal, service?: string, prior?: readonly import('../read-provider.ts').ReadEvidence[]): Promise<unknown>;
    disconnect(): Promise<void>;
};
export type ConnectService = (serverId: string, signal: AbortSignal) => Promise<Connection>;
export declare class ReadPreferences {
    #private;
    open(accountId: string, botId: string, device: string, scope: string, now: number): Map<string, number>;
    clear(accountId: string, botId: string): void;
}
/** A service connection lives only in this turn. Share the opening promise, never the read or its result. */
export declare class ReadConnections {
    #private;
    private readonly connect;
    private readonly signal;
    private readonly counts?;
    constructor(connect: ConnectService, signal: AbortSignal, counts?: {
        serviceOpened: number;
        serviceClosed: number;
    } | undefined);
    use(grant: ServiceGrant, request: AbortSignal, read: (connection: Connection, signal: AbortSignal) => Promise<unknown>): Promise<unknown>;
    release(id: string, revoke: boolean): void;
    close(): Promise<void>;
}
export {};
