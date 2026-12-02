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
import {
  decidePlatformHandshake,
  decidePlatformNegotiation,
  parseBusinessLease,
  parsePlatformBusinessHandshake,
  platformCanonicalJson,
  platformSigningBytes,
  verifyPlatformProof,
  verifyPlatformSigned,
  type AccountContextV2,
  type BusinessLease,
  type HostPolicySnapshot,
  type PlatformBusinessHandshake,
  type PlatformChallenge,
  type PlatformErrorCode,
  type PlatformProof,
  type PlatformSigned,
  type PlatformTime,
  type PlatformVerify,
  type Principal,
} from "@dsh-mobile/protocol";
import type { AuthorityStore } from "./platform-authority.ts";
import type { PlatformTrustStore } from "./platform-trust.ts";
import type { PlatformConnectionAuthorization } from "./platform-admission.ts";
import { sha256Hex, type Ed25519Signer } from "./platform-http.ts";

export type HandshakeRejectCode =
  | "protocol/incompatible"
  | "auth/invalid"
  | "auth/expired"
  | "permission/denied"
  | "authority/unavailable";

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

export type HandshakeStep =
  | { ok: true; frame: PlatformBusinessHandshake; state: "awaiting-hello" }
  | { ok: true; frame: PlatformBusinessHandshake; state: "accepted"; principal: Principal; context: AccountContextV2; authorization: PlatformConnectionAuthorization }
  | { ok: false; code: HandshakeRejectCode };

function reject(code: HandshakeRejectCode): HandshakeStep {
  return { ok: false, code };
}

function mapDecisionError(error: PlatformErrorCode): HandshakeRejectCode {
  switch (error) {
    case "auth/expired":
    case "auth/time-untrusted":
      return "auth/expired";
    case "permission/denied":
    case "instance/mode-blocked":
    case "device/not-approved":
      return "permission/denied";
    case "auth/invalid":
    case "auth/purpose":
    case "auth/audience":
    case "auth/issuer":
    case "auth/unknown-kid":
    case "auth/key-revoked":
    case "auth/replay":
    case "request/invalid":
      return "auth/invalid";
    default:
      return "authority/unavailable";
  }
}

function cryptoRandom(bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export class PlatformHandshakeSession {
  private readonly deps: PlatformHandshakeDeps;
  private stage: "offer" | "hello" | "done" | "failed" = "offer";
  private expectedChallenge: PlatformChallenge | undefined;
  private lease: BusinessLease | undefined;
  private signedLease: PlatformSigned<"business-lease"> | undefined;
  private binding: LocalBinding | undefined;
  private readonly origin: string;

  constructor(deps: PlatformHandshakeDeps, origin?: string) {
    this.deps = deps;
    this.origin = origin ?? deps.origin;
  }

  get settled(): boolean {
    return this.stage === "done" || this.stage === "failed";
  }

  /** Step 1–4: consume a `platform/offer`, return a `platform/challenge`. */
  async offer(rawOffer: unknown, connectionContext: { origin: string; method: "POST"; path: string }): Promise<HandshakeStep> {
    if (this.stage !== "offer") return reject("auth/invalid");
    const offer = parsePlatformBusinessHandshake(rawOffer);
    if (!offer || offer.t !== "platform/offer") {
      this.stage = "failed";
      return reject("protocol/incompatible");
    }
    // (1) schema + required capabilities.
    if (offer.authorizationSchemaVersion !== 1) {
      this.stage = "failed";
      return reject("protocol/incompatible");
    }
    const negotiation = decidePlatformNegotiation(offer.capabilities, offer.authorizationSchemaVersion);
    if (!negotiation.ok) {
      this.stage = "failed";
      return reject(mapDecisionError(negotiation.error));
    }
    // (2) verify the signed lease against the trusted keyset.
    const keyset = this.deps.trust.keyset;
    if (!keyset) {
      this.stage = "failed";
      return reject("authority/unavailable");
    }
    const time = this.deps.time();
    const leaseCheck = verifyPlatformSigned(offer.lease, {
      purpose: "business-lease",
      issuer: keyset.issuer,
      audience: { kind: "host", hostId: this.deps.hostId },
      keyset,
      time,
      verify: this.deps.verify ?? (() => false),
    });
    if (!leaseCheck.ok) {
      if (leaseCheck.error === "auth/unknown-kid") this.deps.onUnknownKid?.();
      this.stage = "failed";
      return reject(mapDecisionError(leaseCheck.error));
    }
    const lease = parseBusinessLease(leaseCheck.value.payload);
    if (!lease || lease.hostId !== this.deps.hostId) {
      this.stage = "failed";
      return reject("auth/invalid");
    }
    // (3) the persisted policy must exist; it was signature-verified before persistence.
    // A not-yet-loaded authority (e.g. plane failed to start) must fail closed with a
    // clean reject rather than throwing out of the handshake. A failed durable
    // commit fences authorization too — never authorize from stale authority.
    if (this.deps.authority.unavailable !== undefined) {
      this.stage = "failed";
      return reject("authority/unavailable");
    }
    let policy: HostPolicySnapshot | null;
    try {
      policy = this.deps.authority.effectivePolicy();
    } catch {
      this.stage = "failed";
      return reject("authority/unavailable");
    }
    if (!policy) {
      this.stage = "failed";
      return reject("authority/unavailable");
    }
    if (policy.mode === "shared" && this.deps.sharedVerified?.() !== true) {
      this.stage = "failed";
      return reject("permission/denied");
    }
    // (3b) resolve the local binding and cross-check the claimed device.
    const binding = this.deps.resolveBinding(offer.bindingId);
    if (!binding || binding.revoked === true || binding.bindingId !== offer.bindingId
      || binding.deviceId !== lease.deviceId
      || binding.deviceKeyFingerprint !== lease.deviceKeyFingerprint
      || ((policy.mode === "shared" || binding.accountId !== undefined || binding.registrationId !== undefined)
        && (binding.accountId !== lease.accountId || binding.registrationId !== lease.registrationId))) {
      this.stage = "failed";
      return reject("auth/invalid");
    }
    // (4) build the two challenge variants (differing ONLY in `audience`) and
    // sign the host-proof. The app-audience (host) variant is what we verify the
    // app-proof against; the device-audience variant is what the app verifies.
    const now = this.deps.now?.() ?? Date.now();
    const challengeId = "ch_" + Buffer.from(cryptoRandom(16)).toString("base64url");
    const nonce = Buffer.from(cryptoRandom(32)).toString("base64url");
    const bodyDigest = sha256Hex(platformCanonicalJson(rawOffer));
    const base = {
      schemaVersion: 1 as const,
      challengeId,
      nonce,
      purpose: "business-handshake" as const,
      issuer: this.deps.hostId,
      subject: { accountId: lease.accountId, hostId: lease.hostId, registrationId: lease.registrationId, deviceId: lease.deviceId },
      origin: connectionContext.origin,
      method: connectionContext.method,
      path: connectionContext.path,
      bodyDigest,
      connectionNonce: offer.connectionNonce,
      loginSessionId: lease.loginSessionId,
      leaseId: lease.leaseId,
      bindingId: offer.bindingId,
      issuedAt: now,
      expiresAt: now + 60_000,
    };
    const hostChallenge: PlatformChallenge = { ...base, audience: { kind: "device", deviceId: lease.deviceId } };
    const appChallenge: PlatformChallenge = { ...base, audience: { kind: "host", hostId: this.deps.hostId } };
    const hostProof = this.signHostProof(hostChallenge);
    this.expectedChallenge = appChallenge;
    this.lease = lease;
    if (leaseCheck.value.purpose !== "business-lease") return reject("auth/invalid");
    this.signedLease = leaseCheck.value;
    this.binding = { ...binding };
    this.stage = "hello";
    const frame: PlatformBusinessHandshake = { t: "platform/challenge", proof: hostProof };
    return { ok: true, frame, state: "awaiting-hello" };
  }

  /** Step 5–6: consume a `platform/hello`, return `platform/accepted` + Principal. */
  hello(rawHello: unknown): HandshakeStep {
    if (this.stage !== "hello" || !this.expectedChallenge || !this.lease || !this.signedLease || !this.binding) {
      this.stage = "failed";
      return reject("auth/invalid");
    }
    const hello = parsePlatformBusinessHandshake(rawHello);
    if (!hello || hello.t !== "platform/hello") {
      this.stage = "failed";
      return reject("auth/invalid");
    }
    const time = this.deps.time();
    // Verify the app-proof against the PRE-SAVED host-audience challenge and the
    // trusted binding device key — never against app-self-reported values.
    const proofCheck = verifyPlatformProof(hello.proof, {
      purpose: "app-proof",
      issuer: this.binding.deviceId,
      audience: { kind: "host", hostId: this.deps.hostId },
      publicKey: this.binding.devicePublicKey,
      keyFingerprint: this.binding.deviceKeyFingerprint,
      challenge: this.expectedChallenge,
      consumedChallengeIds: [],
      time,
      verify: this.deps.verify ?? (() => false),
    });
    if (!proofCheck.ok) {
      this.stage = "failed";
      return reject(mapDecisionError(proofCheck.error));
    }
    if (this.deps.authority.unavailable !== undefined) {
      this.stage = "failed";
      return reject("authority/unavailable");
    }
    let policy: HostPolicySnapshot;
    try {
      const current = this.deps.authority.effectivePolicy();
      if (!current) {
        this.stage = "failed";
        return reject("authority/unavailable");
      }
      policy = current;
    } catch {
      this.stage = "failed";
      return reject("authority/unavailable");
    }
    // Re-resolve the CURRENT binding at hello time. The binding matched at offer
    // may have been revoked/rebound/re-keyed between offer and hello; the accept
    // must be based on the binding as it is now, not a cached offer-time copy.
    if (policy.mode === "shared" && this.deps.sharedVerified?.() !== true) {
      this.stage = "failed";
      return reject("permission/denied");
    }
    const bindingNow = this.deps.resolveBinding(this.binding.bindingId);
    if (!bindingNow || bindingNow.revoked === true || bindingNow.bindingId !== this.binding.bindingId
      || bindingNow.deviceId !== this.binding.deviceId
      || bindingNow.deviceKeyFingerprint !== this.binding.deviceKeyFingerprint
      || bindingNow.devicePublicKey !== this.binding.devicePublicKey
      || bindingNow.accountId !== this.binding.accountId || bindingNow.registrationId !== this.binding.registrationId) {
      this.stage = "failed";
      return reject("auth/invalid");
    }
    // Zero-grace certificate deadline: an expired binding certificate cannot be
    // accepted, and the accepted connection will re-check it on every request.
    if (!(time.now < bindingNow.certificateExpiresAt)) {
      this.stage = "failed";
      return reject("auth/expired");
    }
    const decision = decidePlatformHandshake({
      lease: this.lease,
      policy,
      proofChallenge: this.expectedChallenge,
      leaseSignatureVerified: true,
      policySignatureVerified: true,
      proofVerifiedAndConsumed: true,
      bindingId: this.binding.bindingId,
      boundDeviceId: this.binding.deviceId,
      boundDeviceKeyFingerprint: this.binding.deviceKeyFingerprint,
      time,
    });
    if (!decision.ok) {
      this.stage = "failed";
      return reject(mapDecisionError(decision.error));
    }
    const principal = decision.value;
    const context = buildAccountContextV2(principal, policy, this.lease.expiresAt);
    this.stage = "done";
    const authorization: PlatformConnectionAuthorization = {
      principal,
      bindingId: this.binding.bindingId,
      deviceId: this.binding.deviceId,
      deviceKeyFingerprint: this.binding.deviceKeyFingerprint,
      authEpoch: principal.authEpoch,
      policyRevision: policy.policyRevision,
      leaseExpiresAt: this.lease.expiresAt,
      loginAbsoluteExpiresAt: this.lease.loginAbsoluteExpiresAt,
      certificateExpiresAt: bindingNow.certificateExpiresAt,
      mode: policy.mode,
      signedLease: this.signedLease,
    };
    const frame: PlatformBusinessHandshake = { t: "platform/accepted", context };
    return { ok: true, frame, state: "accepted", principal, context, authorization };
  }

  private signHostProof(challenge: PlatformChallenge): PlatformSigned<"host-proof"> {
    const signer = this.deps.hostSigner;
    const proof: PlatformProof = { schemaVersion: 1, challenge, keyFingerprint: signer.fingerprint };
    const unsigned = {
      schemaVersion: 1 as const,
      purpose: "host-proof" as const,
      issuer: this.deps.hostId,
      audience: { kind: "device" as const, deviceId: challenge.subject!.deviceId },
      kid: signer.fingerprint,
      payload: proof,
    };
    const signature = Buffer.from(signer.sign(platformSigningBytes(unsigned))).toString("base64url");
    return { ...unsigned, signature };
  }
}

export function buildAccountContextV2(principal: Principal, policy: HostPolicySnapshot, leaseExpiresAt: number): AccountContextV2 {
  const actions: AccountContextV2["actions"] = policy.mode === "shared"
    ? ["session.read", "session.create", "session.fork", "session.share"]
    : principal.accountId === policy.exclusiveOwnerAccountId
      ? ["session.read", "session.create", "session.fork"]
      : ["session.read"];
  return {
    schemaVersion: 1,
    version: 2,
    capability: "account/context/v2",
    principal,
    account: { accountId: principal.accountId, displayName: principal.accountId },
    scope: {
      accountId: principal.accountId,
      hostId: principal.hostId,
      registrationId: principal.registrationId,
      bindingId: principal.bindingId,
    },
    mode: policy.mode,
    actions,
    leaseExpiresAt,
    policyExpiresAt: policy.expiresAt,
  };
}
