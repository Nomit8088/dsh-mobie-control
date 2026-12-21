/**
 * Shared transport + proof primitives for the bridge's *consumer* side of the
 * Phase-B platform control plane (work items 14/15).
 *
 * This file deliberately contains **no** policy decisions, no trust decisions
 * and no durable state. It only knows how to:
 *   - build the special single-origin HTTP client the gateway demands,
 *   - hash/sign/verify with Ed25519 the way the protocol wire expects,
 *   - turn a JSON target request into the two proof headers
 *     (`X-Platform-Identity` / `X-Platform-Proof`) plus the challenge call.
 *
 * All decisions about *whether* a proof is acceptable live in the protocol
 * package (`verifyPlatformProof`, `verifyPlatformSigned`, decisions) which this
 * layer is not allowed to fork.
 */
import { createPrivateKey, createPublicKey } from "node:crypto";
import { type PlatformTime, type PlatformVerify } from "@dsh-mobile/protocol";
/** Raw Ed25519 SubjectPublicKeyInfo prefix (everything before the 32 raw bytes). */
export declare const ED25519_SPKI_PREFIX: Buffer<ArrayBuffer>;
/** Raw Ed25519 PKCS#8 prefix (everything before the 32-byte seed). */
export declare const ED25519_PKCS8_PREFIX: Buffer<ArrayBuffer>;
export declare function sha256Hex(value: string | Uint8Array): string;
/** `kid` for a platform identity key: SHA-256 of the raw 32-byte public key. */
export declare function ed25519Fingerprint(publicKeyBase64url: string): string;
/** Build a Node KeyObject from a raw 32-byte Ed25519 public key (base64url). */
export declare function ed25519PublicKeyObject(publicKeyBase64url: string): ReturnType<typeof createPublicKey>;
/** Build a Node KeyObject from a raw 32-byte Ed25519 private seed (base64url). */
export declare function ed25519PrivateKeyObject(privateKeyBase64url: string): ReturnType<typeof createPrivateKey>;
/** The protocol-shaped verifier: raw (publicKey32, message, signature64) → boolean. */
export declare const verifyEd25519: PlatformVerify;
export interface Ed25519Signer {
    /** lowercase hex SHA-256 fingerprint of the raw public key — the `kid`. */
    readonly fingerprint: string;
    /** raw 32-byte public key, base64url. */
    readonly publicKey: string;
    /** sign `message`, returning the raw 64-byte signature. */
    sign(message: Uint8Array): Uint8Array;
}
/** Build a signer from the bridge's stored host identity (raw base64url keys). */
export declare function ed25519Signer(publicKeyBase64url: string, privateKeyBase64url: string): Ed25519Signer;
/**
 * Build a signer from a raw `Ed25519Identity` (raw 32-byte public key + PKCS#8
 * DER private key), e.g. the bridge's stored host instance identity used to
 * sign the host-proof of the platform business handshake.
 */
export declare function ed25519SignerFromIdentity(identity: {
    publicKey: Uint8Array;
    privateKey: Uint8Array;
}): Ed25519Signer;
export interface PlatformHttpRequest {
    method: "GET" | "POST";
    path: string;
    headers?: Record<string, string>;
    body?: string;
    /** Total deadline, including agent queueing and response body. */
    timeoutMs?: number;
    signal?: AbortSignal;
    control?: boolean;
}
export interface PlatformHttpResponse {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    text: string;
    json<T = unknown>(): T;
}
export interface PlatformHttpTransport {
    /** The configured public HTTPS origin this transport is bound to (used to Host-check). */
    readonly origin: string;
    readonly baseUrl?: string;
    send(request: PlatformHttpRequest): Promise<PlatformHttpResponse>;
    close?(): void;
}
export declare function platformRetryAfterMs(value: string | string[] | undefined): number | undefined;
/**
 * Node HTTP(S) transport bound to a single public HTTPS origin.
 *
 * Production passes `baseUrl === origin` (an `https://platform.example.com`
 * URL) so the system CA + hostname verification applies and no redirects are
 * followed (node does not follow redirects for `http.request`). The integration
 * test passes a loopback `http://127.0.0.1:<port>` base URL while still sending
 * `Host: <origin host>` — the gateway's own loopback guard then re-checks the
 * Host header. A non-HTTPS, non-loopback base URL is refused so the "trusted
 * HTTPS origin" rule cannot be silently downgraded.
 */
export declare function createNodePlatformTransport(options: {
    baseUrl: string;
    origin: string;
    timeoutMs?: number;
}): PlatformHttpTransport;
/** Four identity fields, exactly the way `POST /api/v1/auth/challenges` wants them. */
export interface PlatformIdentityFields {
    deviceId: string | null;
    publicKey: string | null;
    hostId: string | null;
    registrationId: string | null;
}
export interface PlatformProofKey {
    readonly fingerprint: string;
    readonly publicKey: string;
    sign(message: Uint8Array): Uint8Array;
}
/**
 * Prove a target request (mirrors the gateway's `prepareProof` in its HTTP test):
 *   1. compute the body digest over the canonical target payload,
 *   2. POST it to `/api/v1/auth/challenges` with the identity fields,
 *   3. sign the challenge envelope with the held identity key,
 *   4. return the `X-Platform-Identity` / `X-Platform-Proof` headers.
 *
 * For GET requests (the control poll) the payload travels in the
 * `X-Platform-Poll` header and the request has no body; for POST the payload is
 * the canonical JSON body. The caller still has to send the result — this
 * helper only computes it, so a single call can be retried against a fresh
 * challenge when a proof is rejected.
 */
export declare function signPlatformRequest(transport: PlatformHttpTransport, key: PlatformProofKey, input: Pick<PlatformHttpRequest, "method" | "path" | "timeoutMs" | "signal" | "control"> & {
    payload: unknown;
    identity: PlatformIdentityFields;
    bearer?: string;
    resources?: {
        platformId: string;
        time(): PlatformTime;
    };
    hostControl?: {
        platformId: string;
        time(): PlatformTime;
    };
}): Promise<{
    headers: Record<string, string>;
    body?: string;
}>;
/** Guard the raw HTTP body size the same way the Serve face does. */
export declare function assertPlatformBodySize(text: string): void;
