export declare const TRUST_KEYSET_SCHEMA_VERSION: 2;
/** A keyset document is "fresh" for at most this long after issuance. */
export declare const PLATFORM_KEYSET_FRESHNESS_MS = 259200000;
/** The issuer re-signs the document at least this often. */
export declare const PLATFORM_KEYSET_RESIGN_INTERVAL_MS = 3600000;
/** Routine signing period of one leaf key. */
export declare const PLATFORM_KEY_SIGNING_PERIOD_MS = 1209600000;
/** Overlap between consecutive leaf keys; also the planner failure repair budget. */
export declare const PLATFORM_KEY_ROTATION_BUFFER_MS = 259200000;
/** Upper bound accepted on the wire for one key's signing period. */
export declare const PLATFORM_KEY_MAX_SIGNING_PERIOD_MS = 2678400000;
/** verifyUntil - signUntil: every object signed in the signing period stays verifiable through retention. */
export declare const PLATFORM_KEY_VERIFY_GRACE_MS: number;
export declare const TRUST_MAX_KEYS = 64;
export declare const TRUST_MAX_REVOKED_KEYS = 1024;
export declare const TRUST_DOMAIN_PURPOSES: {
    readonly dsh: readonly ["business-lease", "host-policy", "login-revocation", "platform-time", "session-share-receipt", "bot-dsh-lease", "bot-dsh-config-lease", "skill-release", "host-skill-delivery", "host-environment-config", "host-environment-setup", "bot-task-directory", "bot-task-lease"];
    readonly bot: readonly ["bot-lease", "bot-policy", "bot-login-revocation", "bot-personal-command", "bot-skill-delivery", "bot-upgrade-intent"];
};
export type TrustDomain = keyof typeof TRUST_DOMAIN_PURPOSES;
export declare const TRUST_DOMAINS: TrustDomain[];
export type TrustObjectPurpose = typeof TRUST_DOMAIN_PURPOSES[TrustDomain][number];
export declare function trustDomainOf(purpose: string): TrustDomain | null;
export interface TrustRoot {
    kid: string;
    publicKey: string;
}
/**
 * `algorithm`, `domain` and `purposes` are open strings on the wire so a newer
 * issuer can add keys that older consumers simply never select.
 */
export interface TrustKey {
    kid: string;
    algorithm: string;
    publicKey: string;
    domain: string;
    purposes: string[];
    notBefore: number;
    signUntil: number;
    verifyUntil: number;
}
export interface TrustKeyset {
    schemaVersion: typeof TRUST_KEYSET_SCHEMA_VERSION;
    issuer: string;
    version: number;
    issuedAt: number;
    expiresAt: number;
    root: TrustRoot;
    keys: TrustKey[];
    revokedKeys: string[];
}
export declare function trustSha256Hex(data: Uint8Array): string;
/** kid = lowercase hex SHA-256 of the raw 32-byte Ed25519 public key (same as the Gateway's historical kid). */
export declare function trustKeyFingerprint(publicKey: string): string;
type Check = (value: unknown) => boolean;
export declare const trustRootCheck: Check;
export declare const parseTrustKey: (v: unknown) => TrustKey | null;
export declare const parseTrustRoot: (v: unknown) => TrustRoot | null;
export declare const parseTrustKeyset: (v: unknown) => TrustKeyset | null;
export interface TrustKeyWindows {
    notBefore: number;
    signUntil: number;
    verifyUntil: number;
}
export declare function trustKeyWindows(notBefore: number, signingPeriodMs?: number): TrustKeyWindows;
export interface TrustTime {
    now: number;
    lastTrustedNow: number;
    trusted: boolean;
}
export type TrustKeyError = 'auth/time-untrusted' | 'trust/stale' | 'auth/unknown-kid' | 'auth/key-revoked' | 'auth/purpose' | 'auth/expired';
export type TrustKeyResult = {
    ok: true;
    key: TrustKey;
} | {
    ok: false;
    error: TrustKeyError;
};
/**
 * The single key rule for every signed object. `lifetime` is the object's own
 * authorization window; the caller still checks it against `now` and verifies
 * the signature with `key.publicKey`.
 */
export declare function authorizeTrustKey(keyset: TrustKeyset, kid: string, purpose: string, lifetime: {
    issuedAt: number;
    expiresAt: number;
}, time: TrustTime): TrustKeyResult;
export interface TrustPlannerKey {
    kid: string;
    domain: TrustDomain;
    publishedAt: number;
    notBefore: number;
    signUntil: number;
    verifyUntil: number;
    revoked: boolean;
}
export interface TrustPlannerInput {
    now: number;
    keys: readonly TrustPlannerKey[];
    keysetIssuedAt: number | null;
    keysetExpiresAt: number | null;
    /** Published key list or revocations differ from the current document. */
    documentStale: boolean;
}
export interface TrustPlannerGenerate {
    domain: TrustDomain;
    notBefore: number;
    signUntil: number;
    verifyUntil: number;
}
export type TrustImpactReason = `${TrustDomain}-signing` | 'keyset-freshness';
export interface TrustPlan {
    generate: TrustPlannerGenerate[];
    /** No object signed by these keys can still be valid; drop them from the document. */
    retire: string[];
    resign: boolean;
    impactAt: number;
    impactReason: TrustImpactReason;
}
export declare function selectTrustSigningKey<T extends Omit<TrustPlannerKey, 'publishedAt'>>(keys: readonly T[], domain: TrustDomain, now: number): T | null;
export declare function planTrustRotation(input: TrustPlannerInput): TrustPlan;
export type TrustHealthLevel = 'green' | 'yellow' | 'red';
export declare const TRUST_HEALTH_YELLOW_MS = 172800000;
export declare const TRUST_HEALTH_RED_MS = 86400000;
/**
 * `impactAt` is measured BEFORE executing the plan, so a healthy planner that
 * just generated a successor still reports the successor's horizon on the next run.
 */
export declare function trustHealth(impactAt: number, now: number, plannerFailing: boolean): TrustHealthLevel;
export {};
