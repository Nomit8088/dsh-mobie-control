/**
 * Connection challenge and device authentication (docs/shared/protocol.md §3.3).
 * The bridge is the local authorization authority; the binding record in the
 * store is the source of truth for epoch and revocation.
 */
import { type Ed25519Identity, type HelloFrame, type AccountContext } from "@dsh-mobile/protocol";
import type { StoreData, StoredBinding, StoredDevice } from "./store.ts";
export interface ChallengeState {
    nonce: string;
    issuedAt: number;
    expiresAt: number;
}
export interface ChallengePayload {
    state: ChallengeState;
    hostProof: {
        alg: "Ed25519";
        sig: string;
    };
}
export declare function createChallenge(hostIdentity: Ed25519Identity, hostId: string, transportKind?: "tailnet", now?: number): Promise<ChallengePayload>;
export interface AuthenticatedDevice {
    device: StoredDevice;
    binding: StoredBinding;
    certificateExpiresAt: number;
    accountContext?: AccountContext;
}
export interface HelloVerificationInput {
    data: StoreData;
    hello: HelloFrame;
    challenge: ChallengeState;
    hostId: string;
    now?: number;
    caps: readonly string[];
}
/** Validate a hello frame; throws BridgeError with the protocol's auth code on failure. */
export declare function verifyHello(input: HelloVerificationInput): Promise<AuthenticatedDevice>;
/**
 * Lightweight per-request authorization check (docs/shared/protocol.md §8.3): every
 * request must still see a live, non-revoked binding at the exact authEpoch the
 * connection authenticated with. Runs before any method dispatch.
 */
export type AuthorizationFailureCode = "auth/unknown-binding" | "auth/binding-revoked" | "auth/epoch-mismatch" | "auth/certificate-expired" | "account/not-initialized" | "account/mismatch" | "account/policy-changed";
export type AuthorizationResult = {
    ok: true;
    binding: StoredBinding;
    device: StoredDevice;
} | {
    ok: false;
    code: AuthorizationFailureCode;
};
export declare function checkConnectionAuthorization(data: StoreData, bindingId: string | undefined, currentAuthEpoch: number | undefined, now?: number): AuthorizationResult;
export declare function hostPublicKeyB64(hostIdentity: Ed25519Identity): string;
export declare function decodePublicKey(text: string): Uint8Array;
