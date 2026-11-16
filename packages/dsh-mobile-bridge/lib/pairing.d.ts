/**
 * Tailnet pairing: one-time code state machine (available -> claiming -> claimed)
 * with idempotent retries (docs/shared/protocol.md §3.2.3).
 */
import { type SignedBindingCertificate, type Ed25519Identity } from "@dsh-mobile/protocol";
import type { BridgeStore } from "./store.ts";
export interface PairingClaimInput {
    code: string;
    device: {
        deviceId: string;
        pubKey: string;
        platform?: string;
        appVersion?: string;
    };
    claimProof: {
        alg: string;
        sig: string;
    };
    push?: {
        provider: string;
        regId: string;
    };
}
export interface PairingHostInfo {
    hostId: string;
    name: string;
    platform: string;
    dshVersion: string;
    bridgeVersion: string;
}
export interface PairingClaimResult {
    host: PairingHostInfo;
    binding: {
        bindingId: string;
        role: "operator";
        authEpoch: number;
    };
    certificate: SignedBindingCertificate;
    duplicate: boolean;
}
export interface PairingIssueResult {
    code: string;
    normalizedCode: string;
    codeHash: string;
    expiresAt: number;
}
export interface PairingManagerOptions {
    hostId: string;
    hostName: string;
    hostIdentity: Ed25519Identity;
    tlsFp: string;
    dshVersion: string;
    platform: string;
    bridgeVersion: string;
    pairTtlMs?: number;
    now?: () => number;
}
/** Canonical display form: XXXX-XXXX. */
export declare function formatPairCode(normalizedCode: string): string;
export declare class PairingManager {
    private readonly store;
    private readonly options;
    private readonly failures;
    private readonly now;
    constructor(store: BridgeStore, options: PairingManagerOptions);
    /** Issue a fresh one-time code and persist its hash. */
    issue(): Promise<PairingIssueResult>;
    private claimChain;
    /**
     * Claim one code. Throws BridgeError for every protocol failure.
     *
     * Claims are serialized per manager instance (single bridge process) AND each
     * store transition re-validates the record, so concurrent claims can never
     * create more than one binding:
     *   - same device: first caller transitions available -> claiming (reserving a
     *     bindingId), signs, finalizes; later callers see claiming/claimed and get
     *     the same certificate (duplicate:true);
     *   - different device: only the first can transition; others get invalid/used.
     * A crash after claiming but before signing is resumable with the same
     * bindingId (signing failure leaves the record in claiming).
     */
    claim(input: PairingClaimInput, sourceIp: string): Promise<PairingClaimResult>;
    private claimSerialized;
    private resultFromRecord;
    private markExpired;
    private allowAttempt;
    private recordFailure;
    private clearFailures;
    /** Expire stale claiming records; called periodically by the bridge. */
    maintain(now?: number): Promise<void>;
}
