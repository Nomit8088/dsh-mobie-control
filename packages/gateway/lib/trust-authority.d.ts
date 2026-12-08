/**
 * Gateway signing trust authority.
 *
 * - The operator-supplied Ed25519 key (`--signing-key-file`) is the ROOT: it
 *   only signs keyset documents and root rotation statements.
 * - Leaf keys (one active per domain, `dsh` and `bot`) are generated here,
 *   encrypted at rest with a key derived from the root, and rotated by the
 *   planner with no operator involvement.
 * - The keyset document is re-signed at least hourly and is "fresh" for 72h.
 *
 * Every state change runs inside a PlatformStore transaction and is audited.
 */
import { type KeyObject } from 'node:crypto';
import { type TrustBundle, type TrustDomain, type TrustHealthLevel, type TrustImpactReason, type TrustKeyset, type TrustRoot } from '@dsh-mobile/protocol';
import { PlatformHttpError } from './platform-common.ts';
import type { PlatformStore } from './platform-store.ts';
export declare const TRUST_SCHEMA = "\n  CREATE TABLE trust_root (\n    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), kid TEXT NOT NULL, public_key TEXT NOT NULL,\n    sequence INTEGER NOT NULL CHECK (sequence >= 0), chain TEXT NOT NULL\n  ) STRICT;\n  CREATE TABLE trust_keys (\n    kid TEXT PRIMARY KEY, domain TEXT NOT NULL, public_key TEXT NOT NULL, purposes TEXT NOT NULL,\n    published_at INTEGER NOT NULL, not_before INTEGER NOT NULL, sign_until INTEGER NOT NULL, verify_until INTEGER NOT NULL,\n    private_key TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('published', 'retired')),\n    max_signed_expires_at INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER, revoke_reason TEXT\n  ) STRICT;\n  CREATE TABLE trust_keysets (\n    version INTEGER PRIMARY KEY, issued_at INTEGER NOT NULL, envelope TEXT NOT NULL\n  ) STRICT;\n  CREATE TABLE trust_planner (\n    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), last_run_at INTEGER, last_ok_at INTEGER, last_error TEXT,\n    alert_level TEXT NOT NULL DEFAULT 'green', alert_changed_at INTEGER\n  ) STRICT;\n";
export declare const TRUST_TABLES: readonly ["trust_root", "trust_keys", "trust_keysets", "trust_planner"];
export type TrustSigningReason = 'no-active-key' | 'keystore' | 'root-unavailable';
/** 503 with a machine-readable reason and Retry-After; never conflated with generic authority/unavailable. */
export declare class SigningUnavailableError extends PlatformHttpError {
    readonly reason: TrustSigningReason;
    constructor(reason: TrustSigningReason);
}
export type TrustKeyState = 'pending' | 'active' | 'standby' | 'retiring' | 'revoked';
export interface TrustKeyStatus {
    kid: string;
    domain: string;
    state: TrustKeyState;
    publishedAt: number;
    notBefore: number;
    signUntil: number;
    verifyUntil: number;
    maxSignedExpiresAt: number;
    revokedAt: number | null;
    revokeReason: string | null;
}
export interface TrustStatus {
    now: number;
    level: TrustHealthLevel;
    impactAt: number;
    impactReason: TrustImpactReason;
    issuer: string;
    root: {
        kid: string;
        sequence: number;
    };
    keyset: {
        version: number;
        issuedAt: number;
        expiresAt: number;
        nextResignAt: number;
    } | null;
    keys: TrustKeyStatus[];
    planner: {
        lastRunAt: number | null;
        lastOkAt: number | null;
        lastError: string | null;
    };
    nextActions: {
        kind: 'generate';
        domain: TrustDomain;
        at: number;
    }[];
}
export interface TrustRunResult {
    status: TrustStatus;
    previousLevel: TrustHealthLevel;
    changed: boolean;
}
export declare function loadRootKey(pem: string | Buffer): {
    privateKey: KeyObject;
    root: TrustRoot;
};
export declare class TrustAuthority {
    private readonly store;
    private rootKey;
    private rootValue;
    private kek;
    private readonly leafCache;
    constructor(store: PlatformStore, rootPem: string | Buffer);
    get root(): TrustRoot;
    private deriveKek;
    private seal;
    private open;
    private rootRow;
    /** The configured root must be the authority's current root; a stale or foreign key file never signs. */
    private requireRoot;
    private rows;
    private plannerKeys;
    private latestEnvelope;
    private documentKeys;
    private signTrust;
    private publishDocument;
    private generate;
    private planner;
    private documentStale;
    /** Idempotent: creates the genesis root on first use and executes one planner step. */
    run(actor?: string): TrustRunResult;
    private recordFailure;
    status(): TrustStatus;
    private statusAt;
    /** Response of GET /api/v1/trust/keys. */
    bundle(): TrustBundle;
    /** The keyset document consumers currently see (for self-verification and Gateway-side verification). */
    currentKeyset(): TrustKeyset;
    /**
     * Active leaf for a domain, inside the caller's transaction. Records the
     * signed-object high-water for status display.
     */
    signingKey(domain: TrustDomain, now: number, lifetime: {
        issuedAt: number;
        expiresAt: number;
    }, purpose: string, backdated?: boolean): {
        kid: string;
        privateKey: KeyObject;
        verifyUntil: number;
    };
    /** Latest instant until which the active key of a domain can authorize objects. */
    signingDeadline(domain: TrustDomain): number;
    resignNow(actor: string): TrustRunResult;
    /** Generate the next key of a domain now; it still observes the routine pre-publication window. */
    rotateNow(domain: TrustDomain, actor: string): TrustRunResult;
    /** Explicit revocation; the planner immediately activates a replacement. */
    revoke(kid: string, reason: string, actor: string): TrustRunResult;
    /**
     * Root rotation (host CLI only). The old root signs the link; leaf keys are
     * re-sealed under the new root's KEK; a new document is signed by the new root.
     */
    rotateRoot(newRootPem: string | Buffer, actor: string): TrustRoot;
}
