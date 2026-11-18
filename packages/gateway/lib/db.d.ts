import { DatabaseSync } from "node:sqlite";
import type { AuditRecord, UpdateReleaseRecord } from "./types.ts";
export declare class GatewayDb {
    readonly db: DatabaseSync;
    private readonly readOnly;
    constructor(dbPath: string, readOnly?: boolean);
    private init;
    findGatewayId(): string | null;
    getGatewayId(): string;
    recordAudit(kind: string, actor?: string | null, subject?: string | null, detail?: string | null): void;
    listAudit(input?: {
        since?: number;
        kind?: string;
        limit?: number;
    }): AuditRecord[];
    pruneAudit(olderThanMs: number): number;
    /** Append an activation, closing the previously live release first. */
    recordUpdateRelease(input: {
        versionCode: number;
        versionName: string;
        artifact: string;
        sha256: string;
        sizeBytes: number;
        manifestSha256: string;
        manifestText: string;
        fileUrl: string;
        expiresAt: number;
        actor?: string | null;
    }): number;
    listUpdateReleases(limit?: number): UpdateReleaseRecord[];
    markLatestUpdateReleaseDeactivated(at?: number): boolean;
    close(): void;
}
