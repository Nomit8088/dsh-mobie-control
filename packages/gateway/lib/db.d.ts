import { DatabaseSync } from "node:sqlite";
import type { HostRecord, DeviceRecord, BindingRecord, DeviceSessionRecord, AuditRecord, UpdateReleaseRecord } from "./types.ts";
export declare function hashToken(token: string): string;
export declare class GatewayDb {
    readonly db: DatabaseSync;
    private isOpen;
    constructor(dbPath: string);
    private init;
    getGatewayId(): string;
    recordAudit(kind: string, actor?: string | null, subject?: string | null, detail?: string | null): void;
    listAudit(input?: {
        since?: number;
        kind?: string;
        limit?: number;
    }): AuditRecord[];
    pruneAudit(olderThanMs: number): number;
    registerHost(host: {
        hostId: string;
        name: string;
        platform: string;
        hostPubKey: string;
        dshVersion?: string | null;
        bridgeVersion?: string | null;
    }): HostRecord;
    getHost(hostId: string): HostRecord | null;
    updateHostLastSeen(hostId: string, at?: number): void;
    revokeHost(hostId: string, at?: number): boolean;
    registerDevice(device: {
        deviceId: string;
        name?: string | null;
        platform?: string | null;
        devicePubKey: string;
    }): DeviceRecord;
    getDevice(deviceId: string): DeviceRecord | null;
    revokeDevice(deviceId: string, at?: number): boolean;
    upsertBinding(binding: {
        bindingId: string;
        hostId: string;
        deviceId: string;
        role?: string;
        authEpoch?: number;
        revokedAt?: number | null;
    }): BindingRecord;
    getBinding(bindingId: string): BindingRecord | null;
    revokeBinding(bindingId: string, at?: number): boolean;
    listHostsForDevice(deviceId: string): Array<{
        hostId: string;
        name: string;
        platform: string;
        dshVersion: string | null;
        bridgeVersion: string | null;
        lastSeenAt: number | null;
        bindingId: string;
        authEpoch: number;
    }>;
    createDeviceSession(deviceId: string, ttlMs?: number): {
        token: string;
        expiresAt: number;
    };
    verifyDeviceSession(token: string): {
        valid: boolean;
        deviceId?: string;
        session?: DeviceSessionRecord;
    };
    revokeDeviceSessions(deviceId: string, at?: number): void;
    createJoinCode(purpose: "host-enroll" | "device-enroll", ttlMs?: number): string;
    claimJoinCode(code: string, claimedBy: string): {
        ok: boolean;
        purpose?: "host-enroll" | "device-enroll";
        reason?: string;
    };
    /**
     * Append one activation to the ledger; returns its id.
     *
     * The previously live row is closed first, so `deactivated_at IS NULL` always
     * means "this is the build the feed currently offers" and at most one row can
     * satisfy it. Without that, every past activation would still look active and
     * "what is live?" would be unanswerable from the ledger alone.
     */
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
    /**
     * Close the newest still-live activation. Returns false when there is no such
     * row (e.g. the manifest was placed by hand): the ledger records what this API
     * did, and it never invents rows for out-of-band changes.
     */
    markLatestUpdateReleaseDeactivated(at?: number): boolean;
    close(): void;
}
