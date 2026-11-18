import { type PlatformChallenge, type PlatformAudience, type PlatformKey, type PlatformKeyset, type PlatformPurpose, type PlatformResult, type PlatformSigned } from './platform.ts';
/** Cross-runtime injection: publicKey is Ed25519 raw32, signature raw64; no PKCS8/SPKI ambiguity. */
export type PlatformVerify = (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array) => boolean;
/** Deliberately smaller than JSON/JCS: ASCII member names, integer numbers, no lossy values or hooks. */
export declare function platformCanonicalJson(value: unknown): string;
export type PlatformUnsigned = PlatformSigned extends infer S ? S extends PlatformSigned ? Omit<S, 'signature'> : never : never;
/** Exactly UTF8(sorted JSON(envelope without signature)); no newline, BOM or Unicode normalization. */
export declare function platformSigningBytes(value: PlatformUnsigned | PlatformSigned): Uint8Array;
export interface PlatformTime {
    now: number;
    lastTrustedNow: number;
    trusted: boolean;
}
export declare function checkPlatformTime(time: PlatformTime): PlatformResult<number>;
export declare function checkPlatformWindow(issuedAt: number, expiresAt: number, time: PlatformTime): PlatformResult<number>;
export interface PlatformVerifyContext {
    purpose: PlatformPurpose;
    issuer: string;
    audience: PlatformAudience;
    keyset: PlatformKeyset;
    time: PlatformTime;
    verify: PlatformVerify;
}
export declare function verifyPlatformSigned(value: unknown, context: PlatformVerifyContext): PlatformResult<PlatformSigned>;
/** Authorization end, not just issuance time. Revocations remain authoritative through retention. */
export declare function platformSignedLifetime(signed: PlatformSigned): {
    issuedAt: number;
    expiresAt: number;
};
/** Signing guard: a retiring key cannot manufacture shortened product leases. */
export declare function canIssuePlatformLease(key: PlatformKey, keyset: PlatformKeyset, issuedAt: number): boolean;
/** Persist atomically with issuance/acceptance and retain tombstones after key removal. Never restore lower watermarks. */
export interface PlatformKeyHistory {
    kid: string;
    publicKey: string;
    purposes: PlatformPurpose[];
    notBefore: number;
    expiresAt: number;
    maxSignedExpiresAt: number;
}
export interface PlatformTrustState {
    keyset: PlatformKeyset;
    keyHistory: PlatformKeyHistory[];
}
/** Storage corruption/missing lifetime high-water is not an implicit fresh bootstrap. */
export declare function parsePlatformTrustState(value: unknown): PlatformTrustState | null;
export declare function recordPlatformSignedLifetime(state: PlatformTrustState, verifiedOrIssued: PlatformSigned): PlatformTrustState | null;
export declare function bootstrapPlatformTrust(value: unknown): PlatformTrustState | null;
export declare function rotatePlatformKeyset(state: PlatformTrustState, signed: unknown, context: Omit<PlatformVerifyContext, 'purpose' | 'keyset'>): PlatformResult<PlatformTrustState>;
/** Schedule checks consume persisted publication/high-water evidence; they never manufacture it. */
export declare function canActivatePlatformKey(firstPublishedAt: number, notBefore: number, time: PlatformTime): boolean;
export declare function platformKeyRetirementAt(maxSignedExpiresAt: number): number;
export declare function canRetirePlatformKey(maxSignedExpiresAt: number, time: PlatformTime): boolean;
export interface PlatformProofVerifyContext {
    purpose: 'app-proof' | 'host-proof';
    issuer: string;
    audience: PlatformAudience;
    /** Trusted binding/registration key, never taken from the unverified proof. */
    publicKey: string;
    keyFingerprint: string;
    challenge: PlatformChallenge;
    consumedChallengeIds: readonly string[];
    time: PlatformTime;
    verify: PlatformVerify;
}
/** Verifies an identity proof independently of the platform authority signing keyset. */
export declare function verifyPlatformProof(value: unknown, context: PlatformProofVerifyContext): PlatformResult<PlatformSigned<'app-proof' | 'host-proof'>>;
