import { type PlatformVerify } from './platform-sign.ts';
import { type TrustKey, type TrustKeyset, type TrustRoot } from './trust-keys.ts';
export declare const PLATFORM_TRUST_KEYS_PATH: "/api/v1/trust/keys";
export declare const TRUST_MAX_ROOT_CHAIN = 64;
export declare const TRUST_STATE_SCHEMA_VERSION: 2;
export interface TrustRootRotation {
    schemaVersion: 1;
    issuer: string;
    sequence: number;
    previous: TrustRoot;
    next: TrustRoot;
    issuedAt: number;
}
export interface TrustPayloads {
    'trust-keyset': TrustKeyset;
    'trust-root-rotation': TrustRootRotation;
}
export type TrustPurpose = keyof TrustPayloads;
export type TrustSigned<P extends TrustPurpose = TrustPurpose> = P extends TrustPurpose ? {
    schemaVersion: 1;
    purpose: P;
    issuer: string;
    kid: string;
    payload: TrustPayloads[P];
    signature: string;
} : never;
export type TrustUnsigned<P extends TrustPurpose = TrustPurpose> = P extends TrustPurpose ? Omit<TrustSigned<P>, 'signature'> : never;
/** Response of GET /api/v1/trust/keys. `rootChain` runs from the genesis root to `keyset.payload.root`. */
export interface TrustBundle {
    keyset: TrustSigned<'trust-keyset'>;
    rootChain: TrustSigned<'trust-root-rotation'>[];
}
export declare const parseTrustSigned: (v: unknown) => {
    schemaVersion: 1;
    purpose: "trust-keyset";
    issuer: string;
    kid: string;
    payload: TrustKeyset;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "trust-root-rotation";
    issuer: string;
    kid: string;
    payload: TrustRootRotation;
    signature: string;
} | null;
export declare const parseTrustBundle: (v: unknown) => TrustBundle | null;
/** Domain-separated: UTF8("dsh-mobile/trust/v1\n" + canonical(envelope without signature)). */
export declare function trustSigningBytes(value: TrustUnsigned | TrustSigned): Uint8Array;
export interface TrustState {
    schemaVersion: typeof TRUST_STATE_SCHEMA_VERSION;
    issuer: string;
    genesisRoot: TrustRoot;
    root: TrustRoot;
    rootSequence: number;
    keyset: TrustKeyset;
    /** Every kid ever seen as revoked; never pruned. */
    revokedKeys: string[];
    /** Immutable key records seen so far, pruned once they can no longer verify anything. */
    seenKeys: TrustKey[];
}
export declare function parseTrustState(value: unknown): TrustState | null;
export type TrustApplyError = 'request/invalid' | 'auth/issuer' | 'trust/signature' | 'trust/rollback' | 'trust/key-conflict';
export type TrustApplyResult = {
    ok: true;
    value: TrustState;
    changed: boolean;
} | {
    ok: false;
    error: TrustApplyError;
};
export interface TrustApplyContext {
    issuer: string;
    verify: PlatformVerify;
}
/**
 * First contact. The caller must have fetched `value` from the configured,
 * hostname-verified platform origin; the genesis root is pinned from it.
 */
export declare function bootstrapTrust(value: unknown, context: TrustApplyContext): TrustApplyResult;
/**
 * Apply a fetched bundle. Older or identical documents are a no-op
 * (`changed: false`); a root-signed document that rewrites an existing key or
 * forks the root chain is `trust/key-conflict` (the only state that needs an
 * operator). Freshness is deliberately not required here.
 */
export declare function applyTrustBundle(current: TrustState, value: unknown, context: Pick<TrustApplyContext, 'verify'>): TrustApplyResult;
/**
 * The keyset to authorize objects against: the signed document plus every kid
 * this consumer has ever seen revoked (a later document cannot un-revoke).
 */
export declare function trustEffectiveKeyset(state: TrustState): TrustKeyset;
/** Root rotation statement signed by the old root (issuer side). */
export declare function trustRootRotationPayload(issuer: string, sequence: number, previous: TrustRoot, next: TrustRoot, issuedAt: number): TrustRootRotation;
