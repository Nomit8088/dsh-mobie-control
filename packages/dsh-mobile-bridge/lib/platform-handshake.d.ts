/**
 * Bridge side of the mobile/v3 platform business handshake (work item 14,
 * design §5/§9a, phase-a-contracts §1/§4).
 *
 *   App  → bridge : platform/offer   (authorizationSchemaVersion, capabilities,
 *                                     bindingId, connectionNonce, signed lease)
 *   bridge→ App  : platform/challenge (bridge host-proof, audience=device)
 *   App  → bridge : platform/hello    (app-proof, audience=host)
 *   bridge→ App  : platform/accepted  (AccountContextV2) | platform/rejected
 *
 * The session is deliberately transport-agnostic: it consumes/produces
 * `PlatformBusinessHandshake` frames and never touches a socket. All *decisions*
 * are delegated to the protocol (`decidePlatformNegotiation`,
 * `verifyPlatformSigned`, `verifyPlatformProof`, `decidePlatformHandshake`); the
 * session only performs the ordered bookkeeping phase-a-contracts §1 requires:
 *   1. schema + capabilities negotiation,
 *   2. verify the lease signature and the (already-persisted) policy,
 *   3. resolve the local binding / device key,
 *   4. only then sign the host challenge,
 *   5. verify the app-proof against the *pre-saved* host-audience challenge,
 *   6. admit only after full verification — a failure never evicts a legal
 *      existing connection and never leaks the session list.
 */
import { type AccountContextV2, type HostPolicySnapshot, type PlatformBusinessHandshake, type PlatformTime, type PlatformVerify, type Principal } from "@dsh-mobile/protocol";
import type { AuthorityStore } from "./platform-authority.ts";
import type { PlatformTrustStore } from "./platform-trust.ts";
import type { PlatformConnectionAuthorization } from "./platform-admission.ts";
import { type Ed25519Signer } from "./platform-http.ts";
export type HandshakeRejectCode = "protocol/incompatible" | "auth/invalid" | "auth/expired" | "permission/denied" | "authority/unavailable";
/** What the bridge knows about the local binding a platform connection claims. */
export interface LocalBinding {
    bindingId: string;
    deviceId: string;
    /** raw device public key, base64url (32 bytes). */
    devicePublicKey: string;
    /** lowercase hex SHA-256 of the raw device public key. */
    deviceKeyFingerprint: string;
    certificateExpiresAt: number;
    accountId?: string;
    registrationId?: string;
    revoked?: boolean;
}
export type BindingResolver = (bindingId: string) => LocalBinding | undefined;
export interface PlatformHandshakeDeps {
    hostId: string;
    hostSigner: Ed25519Signer;
    trust: PlatformTrustStore;
    authority: AuthorityStore;
    resolveBinding: BindingResolver;
    time: () => PlatformTime;
    verify?: PlatformVerify;
    /** Platform HTTPS origin the offer is bound to (must equal the challenge origin). */
    origin: string;
    now?: () => number;
    sharedVerified?: () => boolean;
    /** Fire-and-forget trust refresh when a lease names a key this bridge has not seen (emergency rotation). */
    onUnknownKid?: () => void;
}
export type HandshakeStep = {
    ok: true;
    frame: PlatformBusinessHandshake;
    state: "awaiting-hello";
} | {
    ok: true;
    frame: PlatformBusinessHandshake;
    state: "accepted";
    principal: Principal;
    context: AccountContextV2;
    authorization: PlatformConnectionAuthorization;
} | {
    ok: false;
    code: HandshakeRejectCode;
};
export declare class PlatformHandshakeSession {
    private readonly deps;
    private stage;
    private expectedChallenge;
    private lease;
    private signedLease;
    private binding;
    private readonly origin;
    constructor(deps: PlatformHandshakeDeps, origin?: string);
    get settled(): boolean;
    /** Step 1–4: consume a `platform/offer`, return a `platform/challenge`. */
    offer(rawOffer: unknown, connectionContext: {
        origin: string;
        method: "POST";
        path: string;
    }): Promise<HandshakeStep>;
    /** Step 5–6: consume a `platform/hello`, return `platform/accepted` + Principal. */
    hello(rawHello: unknown): HandshakeStep;
    private signHostProof;
}
export declare function buildAccountContextV2(principal: Principal, policy: HostPolicySnapshot, leaseExpiresAt: number): AccountContextV2;
