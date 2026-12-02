import { type PlatformVerify, type TrustApplyError, type TrustKeyset, type TrustState } from "@dsh-mobile/protocol";
import { type AuthorityDurability } from "./platform-authority.ts";
export declare const TRUST_SCHEMA_VERSION = 2;
export interface TrustTimeAnchor {
    bootId: string;
    monotonicMs: number;
    wallClockMs: number;
    trustedNow: number;
}
export interface TrustSnapshot {
    schemaVersion: typeof TRUST_SCHEMA_VERSION;
    /** The single configured public platform origin this trust is bound to. */
    origin: string;
    platformId: string;
    trust: TrustState | null;
    timeAnchor: TrustTimeAnchor | null;
    lastTrustedNow: number;
    /** Non-null once trust is halted; every subsequent authorization attempt must refuse. */
    halted: string | null;
}
export interface TrustStoreOptions {
    filePath: string;
    origin: string;
    platformId: string;
    now?: () => number;
}
export declare class TrustSchemaError extends Error {
    constructor(message: string);
}
export declare class TrustHaltedError extends Error {
    constructor(message: string);
}
export declare function isTrustedServeOrigin(origin: string): boolean;
export declare class PlatformTrustStore {
    readonly filePath: string;
    readonly origin: string;
    readonly platformId: string;
    durability: AuthorityDurability;
    private readonly now;
    private data;
    private loaded;
    constructor(options: TrustStoreOptions);
    private empty;
    /**
     * Load persisted trust. A future schema is refused before any write; a
     * corrupt body halts (it is never treated as a fresh bootstrap).
     */
    load(): void;
    get state(): TrustSnapshot;
    /** Effective keyset for object verification (document + permanently revoked kids). */
    get keyset(): TrustKeyset | null;
    isHalted(): boolean;
    private current;
    private commit;
    /** Halt new authorization permanently and persist the reason. */
    halt(reason: string): void;
    private assertUsable;
    /**
     * First contact. `bundle` is the body of `GET /api/v1/trust/keys` fetched from the
     * configured origin; the genesis root is pinned from it for the configured platformId.
     */
    bootstrap(bundle: unknown, verify: PlatformVerify): {
        ok: true;
        value: TrustState;
    } | {
        ok: false;
        error: TrustApplyError;
    };
    /**
     * Apply a fetched bundle. Older/identical documents are a no-op. Only a
     * root-signed rewrite of an existing key or a root-chain fork halts.
     */
    updateKeyset(bundle: unknown, context: {
        verify: PlatformVerify;
    }): {
        ok: true;
        value: TrustState;
        changed: boolean;
    } | {
        ok: false;
        error: TrustApplyError;
    };
    /** Persist the trusted-time anchor (survives bridge restart). */
    recordTrustedTime(anchor: TrustTimeAnchor, lastTrustedNow: number): void;
}
