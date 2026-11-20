import { type PlatformKeyset, type PlatformResult, type PlatformSigned, type PlatformTime, type PlatformTrustState, type PlatformVerify } from "@dsh-mobile/protocol";
import { type AuthorityDurability } from "./platform-authority.ts";
export declare const TRUST_SCHEMA_VERSION = 1;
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
    trust: PlatformTrustState | null;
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
    get keyset(): PlatformKeyset | null;
    isHalted(): boolean;
    private current;
    private commit;
    /** Halt new authorization permanently and persist the reason. */
    halt(reason: string): void;
    private assertUsable;
    /**
     * First-key bootstrap. `keysetEnvelope` is the signed keyset returned by
     * `GET /api/v1/trust/keys`; trust is only the TOFU of *that* payload over the
     * configured origin. It must not already be bootstrapped (rotation must go
     * through `updateKeyset`), and the envelope must be a self-consistent
     * `keyset` statement for this platform.
     */
    bootstrap(keysetEnvelope: unknown): PlatformResult<PlatformTrustState>;
    /**
     * Routine keyset update. The current keyset must verify the new envelope and
     * the version must advance; the new set + high-water are persisted **before**
     * it is published. Any verify/monotonicity failure stops (halts) trust.
     */
    updateKeyset(keysetEnvelope: unknown, context: {
        time: PlatformTime;
        verify: PlatformVerify;
    }): PlatformResult<PlatformTrustState>;
    /**
     * Fold a verified-or-issued object's expiry into the per-key high-water. Must
     * be called (and persisted) before the object is used/published.
     */
    recordSignedLifetime(signed: PlatformSigned): void;
    /** Persist the trusted-time anchor (survives bridge restart). */
    recordTrustedTime(anchor: TrustTimeAnchor, lastTrustedNow: number): void;
    /** Earliest moment a still-referenced historical key may be dropped. */
    keyRetirementAt(kid: string): number;
}
