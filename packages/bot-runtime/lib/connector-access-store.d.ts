import type { DatabaseSync } from "node:sqlite";
import { type BotConnectorApp, type BotConnectorOperationState, type BotConnectorPolicy, type BotErrorCode } from "@dsh-mobile/protocol";
export interface ConnectorSlotRow {
    readonly slotKey: string;
    readonly ownerKey: string;
    readonly app: BotConnectorApp;
    readonly instance: string;
    readonly generation: string;
    readonly settingsRevision: number;
    readonly updatedAt: number;
}
export interface ConnectorServiceRecord {
    readonly slotKey: string;
    readonly service: string;
    readonly rev: number;
    readonly generation: string;
    readonly policy: BotConnectorPolicy;
    readonly updatedAt: number;
}
export type ConnectorServiceLookup = {
    readonly state: "missing";
} | {
    readonly state: "corrupted";
    readonly rev: number;
} | {
    readonly state: "ok";
    readonly record: ConnectorServiceRecord;
};
export interface ConnectorExceptionRow {
    readonly slotKey: string;
    readonly service: string;
    readonly botId: string;
    readonly rev: number;
    readonly blocked: boolean;
    readonly updatedAt: number;
}
export interface ConnectorChangeRow {
    readonly ownerKey: string;
    readonly operationId: string;
    readonly slotKey: string;
    readonly digest: string;
    readonly state: BotConnectorOperationState;
    readonly revision: number | null;
    readonly code: BotErrorCode | null;
    readonly expiresAt: number | null;
    readonly updatedAt: number;
}
export declare function connectorOwnerKey(platformId: string, platformOrigin: string, nodeId: string, accountId: string): string;
export declare function connectorSlotKey(ownerKey: string, app: BotConnectorApp, instance: string): string;
export declare function connectorChangeDigest(value: unknown): string;
export declare function newConnectorGeneration(): string;
export declare function defaultDisabledPolicy(app: BotConnectorApp, service: string): BotConnectorPolicy;
/**
 * Persists connector slot generations, settings revisions, encrypted service policies,
 * per-Bot exceptions, and idempotent authorization change receipts on `ledger.sqlite`.
 */
export declare class ConnectorAccessStore {
    #private;
    constructor(db: DatabaseSync, atomic: <T>(fn: () => T) => T, encryptionKey?: Uint8Array);
    setEncryptionKey(key: Uint8Array): void;
    private requireKey;
    private aad;
    private sealPolicy;
    private openPolicy;
    getSlot(slotKey: string): ConnectorSlotRow | null;
    currentRevision(slotKey: string): number;
    listSlotsForOwner(ownerKey: string): ConnectorSlotRow[];
    private ensureSlotInTx;
    getService(app: BotConnectorApp, slotKey: string, service: string): ConnectorServiceLookup;
    listServices(app: BotConnectorApp, slotKey: string): Map<string, ConnectorServiceLookup>;
    getException(slotKey: string, service: string, botId: string): ConnectorExceptionRow | null;
    listExceptionsForSlot(slotKey: string): ConnectorExceptionRow[];
    getChange(ownerKey: string, operationId: string): ConnectorChangeRow | null;
    private upsertChangeInTx;
    recordPendingChange(input: {
        ownerKey: string;
        operationId: string;
        slotKey: string;
        digest: string;
        state: "needs_auth" | "pending";
        expiresAt: number;
        now: number;
    }): {
        readonly replayed: boolean;
        readonly row: ConnectorChangeRow;
    };
    /** An explicit cancel can arrive before apply. An empty digest never matches a real preview. */
    cancelIfMissing(ownerKey: string, operationId: string, now: number): ConnectorChangeRow;
    commitServicePolicy(input: {
        ownerKey: string;
        app: BotConnectorApp;
        instance: string;
        operationId: string;
        digest: string;
        expectedRevision: number;
        policy: BotConnectorPolicy;
        newGeneration?: string;
        now: number;
        finalizeInFlight?: boolean;
        extraPolicies?: readonly BotConnectorPolicy[];
    }): {
        readonly replayed: boolean;
        readonly changed: boolean;
        readonly revision: number;
        readonly generation: string;
        readonly row: ConnectorChangeRow;
    };
    commitException(input: {
        ownerKey: string;
        app: BotConnectorApp;
        instance: string;
        operationId: string;
        digest: string;
        expectedRevision: number;
        service: string;
        botId: string;
        blocked: boolean;
        now: number;
    }): {
        readonly replayed: boolean;
        readonly changed: boolean;
        readonly revision: number;
        readonly exceptionRev: number;
        readonly row: ConnectorChangeRow;
    };
    commitDisconnect(input: {
        ownerKey: string;
        app: BotConnectorApp;
        instance: string;
        operationId: string;
        digest: string;
        expectedRevision: number;
        now: number;
    }): {
        readonly replayed: boolean;
        readonly changed: boolean;
        readonly revision: number;
        readonly generation: string;
        readonly row: ConnectorChangeRow;
    };
    /** Shrinks active service policies when upstream revoked/narrowed scopes (e.g. during refresh). */
    shrinkServicePolicies(input: {
        ownerKey: string;
        app: BotConnectorApp;
        instance: string;
        allowedActionsByService: ReadonlyMap<string, ReadonlySet<string>>;
        now: number;
    }): {
        readonly changed: boolean;
        readonly revision: number;
    };
    /** Invalidates an MCP slot's policies & rotates generation when server URL/identity/config changes. */
    rotateSlotOnConfigChange(input: {
        ownerKey: string;
        app: BotConnectorApp;
        instance: string;
        now: number;
    }): {
        readonly revision: number;
        readonly generation: string;
    };
    settleChange(input: {
        ownerKey: string;
        operationId: string;
        state: "cancelled" | "expired" | "failed" | "unknown";
        code?: BotErrorCode;
        now: number;
    }): ConnectorChangeRow | null;
    expireInFlightOnStartup(now: number): number;
    pruneTerminalChanges(now: number, retentionMs?: number): number;
}
