import { type PlatformChallenge, type PlatformAudience, type PlatformPurpose, type PlatformResult, type PlatformSigned } from './platform.ts';
import { type TrustKeyset } from './trust-keys.ts';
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
    /** Effective trusted keyset (see `trustEffectiveKeyset`). */
    keyset: TrustKeyset;
    time: PlatformTime;
    verify: PlatformVerify;
}
export declare function verifyPlatformSigned(value: unknown, context: PlatformVerifyContext): PlatformResult<PlatformSigned>;
/** Authorization end, not just issuance time. Revocations remain authoritative through retention. */
export declare function platformSignedLifetime(signed: PlatformSigned): {
    issuedAt: number;
    expiresAt: number;
};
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
