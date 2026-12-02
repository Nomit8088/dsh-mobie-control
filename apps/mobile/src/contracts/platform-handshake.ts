import {
  PLATFORM_BUSINESS_PATH,
  PLATFORM_REQUIRED_CAPABILITIES,
  checkPlatformWindow,
  parsePlatformBusinessHandshake,
  platformCanonicalJson,
  platformEpochsEqual,
  platformSigningBytes,
  verifyPlatformProof,
  verifyPlatformSigned,
  type AccountContextV2,
  type BusinessLease,
  type PlatformBusinessHandshake,
  type PlatformChallenge,
  type TrustKeyset,
  type PlatformSigned,
  type PlatformTime,
  type PlatformVerify,
} from "@dsh-mobile/protocol";

type Offer = Extract<PlatformBusinessHandshake, { t: "platform/offer" }>;
type Hello = Extract<PlatformBusinessHandshake, { t: "platform/hello" }>;
export type PlatformHandshakeErrorCode = Extract<PlatformBusinessHandshake, { t: "platform/rejected" }>["code"];

export class PlatformHandshakeClientError extends Error {
  readonly code: PlatformHandshakeErrorCode;
  constructor(code: PlatformHandshakeErrorCode) {
    super(code);
    this.name = "PlatformHandshakeClientError";
    this.code = code;
  }
}

export interface PlatformBusinessHandshakeDeps {
  lease: PlatformSigned<"business-lease">;
  bindingId: string;
  connectionNonce: string;
  deviceId: string;
  deviceKeyFingerprint: string;
  hostId: string;
  /** Pinned keys come from platform bootstrap and independently authenticated host metadata. */
  hostKeyFingerprint: string;
  hostPublicKey: string;
  platformId: string;
  /** Effective trusted keyset (document + revoked kids). */
  keyset: () => TrustKeyset | null;
  origin: string;
  capabilities?: readonly string[];
  sign: (message: Uint8Array) => string | Promise<string>;
  verify: PlatformVerify;
  sha256Hex: (bytes: Uint8Array) => string;
  time: () => PlatformTime;
  /** Capture the account and connection generation at construction. */
  isCurrent: () => boolean;
}

type Rejected = { kind: "rejected"; code: PlatformHandshakeErrorCode };
export type PlatformChallengeOutcome = { kind: "hello"; frame: Hello } | Rejected;
export type PlatformResponseOutcome = { kind: "accepted"; context: AccountContextV2; lease: BusinessLease } | Rejected;

/** One instance per socket. All user-facing state must wait for the final response. */
export class PlatformBusinessHandshakeClient {
  private offerFrame: Offer | undefined;
  private challenge: PlatformChallenge | undefined;
  private stage: "new" | "offered" | "signing" | "hello" | "done" | "failed" = "new";

  private readonly deps: PlatformBusinessHandshakeDeps;

  constructor(deps: PlatformBusinessHandshakeDeps) {
    this.deps = deps;
  }

  get settled(): boolean {
    return this.stage === "done" || this.stage === "failed";
  }

  private fail(code: PlatformHandshakeErrorCode): never {
    this.stage = "failed";
    throw new PlatformHandshakeClientError(code);
  }

  private currentTime(): PlatformTime {
    if (!this.deps.isCurrent()) this.fail("authority/unavailable");
    const time = this.deps.time();
    if (!time.trusted) this.fail("authority/unavailable");
    return time;
  }

  private verifyLease(offer: Offer, time: PlatformTime): BusinessLease {
    const keyset = this.deps.keyset();
    if (!keyset) this.fail("authority/unavailable");
    const verified = verifyPlatformSigned(offer.lease, {
      purpose: "business-lease", issuer: this.deps.platformId,
      audience: { kind: "host", hostId: this.deps.hostId }, keyset, time, verify: this.deps.verify,
    });
    if (!verified.ok) this.fail(verified.error === "auth/expired" ? "auth/expired" : "auth/invalid");
    if (verified.value.purpose !== "business-lease") this.fail("auth/invalid");
    return verified.value.payload;
  }

  offer(): Offer {
    if (this.stage !== "new") this.fail("auth/invalid");
    const offer = parsePlatformBusinessHandshake({
      t: "platform/offer", authorizationSchemaVersion: 1,
      capabilities: [...(this.deps.capabilities ?? PLATFORM_REQUIRED_CAPABILITIES)],
      bindingId: this.deps.bindingId, connectionNonce: this.deps.connectionNonce, lease: this.deps.lease,
    });
    if (offer?.t !== "platform/offer") this.fail("protocol/incompatible");
    const lease = this.verifyLease(offer, this.currentTime());
    if (lease.hostId !== this.deps.hostId || lease.deviceId !== this.deps.deviceId
      || lease.deviceKeyFingerprint !== this.deps.deviceKeyFingerprint) this.fail("auth/invalid");
    this.offerFrame = offer;
    this.stage = "offered";
    return JSON.parse(platformCanonicalJson(offer)) as Offer;
  }

  async handleChallenge(frame: unknown): Promise<PlatformChallengeOutcome> {
    const offer = this.offerFrame;
    if (this.stage !== "offered" || !offer) this.fail("auth/invalid");
    const time = this.currentTime();
    const parsed = parsePlatformBusinessHandshake(frame);
    if (parsed?.t === "platform/rejected") {
      this.stage = "failed";
      return { kind: "rejected", code: parsed.code };
    }
    if (parsed?.t !== "platform/challenge") this.fail("protocol/incompatible");
    const lease = this.verifyLease(offer, time);
    const { proof } = parsed;
    const challenge = proof.payload.challenge;
    const verified = verifyPlatformProof(proof, {
      purpose: "host-proof", issuer: this.deps.hostId, audience: { kind: "device", deviceId: lease.deviceId },
      publicKey: this.deps.hostPublicKey, keyFingerprint: this.deps.hostKeyFingerprint, challenge,
      consumedChallengeIds: [], time, verify: this.deps.verify,
    });
    if (!verified.ok) this.fail(verified.error === "auth/expired" ? "auth/expired" : "auth/invalid");
    const subject = challenge.subject;
    const aud = challenge.audience;
    if (challenge.purpose !== "business-handshake" || challenge.issuer !== lease.hostId
      || aud.kind !== "device" || aud.deviceId !== lease.deviceId
      || subject?.accountId !== lease.accountId || subject.hostId !== lease.hostId
      || subject.registrationId !== lease.registrationId || subject.deviceId !== lease.deviceId
      || challenge.origin !== this.deps.origin || challenge.method !== "POST" || challenge.path !== PLATFORM_BUSINESS_PATH
      || challenge.connectionNonce !== offer.connectionNonce || challenge.leaseId !== lease.leaseId
      || challenge.loginSessionId !== lease.loginSessionId || challenge.bindingId !== offer.bindingId
      || challenge.bodyDigest !== this.deps.sha256Hex(new TextEncoder().encode(platformCanonicalJson(offer)))) {
      this.fail("auth/invalid");
    }
    const audience = { kind: "host" as const, hostId: lease.hostId };
    const unsigned = {
      schemaVersion: 1 as const, purpose: "app-proof" as const, issuer: lease.deviceId, audience,
      kid: lease.deviceKeyFingerprint,
      payload: { schemaVersion: 1 as const, challenge: { ...challenge, audience }, keyFingerprint: lease.deviceKeyFingerprint },
    };
    this.stage = "signing";
    let signature: string;
    try {
      signature = await this.deps.sign(platformSigningBytes(unsigned));
    } catch {
      this.fail("authority/unavailable");
    }
    if (this.stage !== "signing") this.fail("auth/invalid");
    this.checkChallengeTime(challenge, this.currentTime());
    const parsedHello = parsePlatformBusinessHandshake({ t: "platform/hello", proof: { ...unsigned, signature } });
    if (parsedHello?.t !== "platform/hello") this.fail("auth/invalid");
    this.challenge = challenge;
    this.stage = "hello";
    return { kind: "hello", frame: parsedHello };
  }

  handleResponse(frame: unknown): PlatformResponseOutcome {
    const parsed = parsePlatformBusinessHandshake(frame);
    if (parsed?.t === "platform/rejected" && (this.stage === "offered" || this.stage === "hello")) {
      this.stage = "failed";
      return { kind: "rejected", code: parsed.code };
    }
    if (this.stage !== "hello" || !this.offerFrame || !this.challenge) this.fail("auth/invalid");
    if (parsed?.t !== "platform/accepted") this.fail("protocol/incompatible");
    const time = this.currentTime();
    this.checkChallengeTime(this.challenge, time);
    const lease = this.verifyLease(this.offerFrame, time);
    const { context } = parsed;
    const p = context.principal;
    if (context.mode === "exclusive" && context.actions.includes("session.share")) this.fail("permission/denied");
    if (p.accountId !== lease.accountId || p.hostId !== lease.hostId || p.registrationId !== lease.registrationId
      || p.deviceId !== lease.deviceId || p.deviceKeyFingerprint !== lease.deviceKeyFingerprint
      || p.loginSessionId !== lease.loginSessionId || p.leaseId !== lease.leaseId || p.bindingId !== this.offerFrame.bindingId
      || p.policyRevision < lease.policyRevision || !platformEpochsEqual(p.authEpoch, lease.authEpoch)
      || context.leaseExpiresAt !== lease.expiresAt) this.fail("auth/invalid");
    if (context.policyExpiresAt <= time.now) this.fail("auth/expired");
    this.stage = "done";
    return { kind: "accepted", context, lease };
  }

  private checkChallengeTime(challenge: PlatformChallenge, time: PlatformTime): void {
    const window = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, time);
    if (!window.ok) this.fail(window.error === "auth/expired" ? "auth/expired" : "auth/invalid");
  }
}

export function createPlatformBusinessHandshakeClient(deps: PlatformBusinessHandshakeDeps): PlatformBusinessHandshakeClient {
  return new PlatformBusinessHandshakeClient(deps);
}
