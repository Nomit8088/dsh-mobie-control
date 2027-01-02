/**
 * 1-RTT channel-bound `cetus/mobile/v4` handshake & in-band lease renewal
 * over iroh QUIC connections.
 *
 * Security invariants preserved identically to mobile/v3:
 *  1. Client Ed25519 signature (`clientProof`) is bound to the live QUIC
 *     TLS 1.3 RFC 5705 channel binding (`tlsBinding`), preventing replay
 *     across connections without an extra challenge RTT.
 *  2. Signed BusinessLease is verified against PlatformTrustStore + live
 *     AuthorityStore policy before any hostInfo or bootstrap data is sent.
 *  3. Host Ed25519 signature (`hostProof`) binds policyRevision + tlsBinding
 *     so the App cryptographically verifies the host before accepting state.
 *  4. In-band `v4/renew` verifies a fresh signed lease + clientProof bound to
 *     the same bindingId/subject/tlsBinding and updates authorization in-place
 *     with ZERO socket disconnect.
 */
import {
  IROH_IDLE_TIMEOUT_MS,
  decidePlatformHandshake,
  decidePlatformNegotiation,
  irohV4ClientProofInput,
  irohV4HostProofInput,
  irohV4RenewProofInput,
  parseBusinessLease,
  parseIrohV4ControlFrame,
  verifyPlatformSigned,
  type AccountContextV2,
  type BusinessLease,
  type HostPolicySnapshot,
  type IrohV4BootstrapRequest,
  type IrohV4ControlFrame,
  type IrohV4HostInfo,
  type IrohV4RejectCode,
  type PlatformErrorCode,
  type Principal,
} from "@dsh-mobile/protocol";
import type { PlatformConnectionAuthorization } from "./platform-admission.ts";
import { buildAccountContextV2, type LocalBinding, type PlatformHandshakeDeps } from "./platform-handshake.ts";
import { sha256Hex } from "./platform-http.ts";
import { platformCanonicalJson, type PlatformChallenge, type PlatformSigned } from "@dsh-mobile/protocol";

export type IrohV4HelloOutcome =
  | {
      readonly ok: true;
      readonly acceptedFrame: Extract<IrohV4ControlFrame, { t: "v4/accepted" }>;
      readonly principal: Principal;
      readonly context: AccountContextV2;
      readonly authorization: PlatformConnectionAuthorization;
      readonly binding: LocalBinding;
      readonly negotiatedCapabilities: readonly string[];
      readonly bootstrap?: IrohV4BootstrapRequest;
    }
  | {
      readonly ok: false;
      readonly code: IrohV4RejectCode;
      readonly rejectedFrame: Extract<IrohV4ControlFrame, { t: "v4/rejected" }>;
    };

export type IrohV4RenewOutcome =
  | {
      readonly ok: true;
      readonly renewedFrame: Extract<IrohV4ControlFrame, { t: "v4/renewed" }>;
      readonly principal: Principal;
      readonly context: AccountContextV2;
      readonly authorization: PlatformConnectionAuthorization;
    }
  | {
      readonly ok: false;
      readonly code: IrohV4RejectCode;
      readonly rejectedFrame: Extract<IrohV4ControlFrame, { t: "v4/rejected" }>;
    };

function mapError(error: PlatformErrorCode): IrohV4RejectCode {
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

function failHello(code: IrohV4RejectCode): IrohV4HelloOutcome {
  return { ok: false, code, rejectedFrame: { t: "v4/rejected", code } };
}

function failRenew(code: IrohV4RejectCode): IrohV4RenewOutcome {
  return { ok: false, code, rejectedFrame: { t: "v4/rejected", code } };
}

function makeSyntheticV4Challenge(
  deps: PlatformHandshakeDeps,
  lease: BusinessLease,
  bindingId: string,
  tlsBinding: string,
  rawFrame: unknown,
  now: number,
): PlatformChallenge {
  return {
    schemaVersion: 1,
    challengeId: `ch_${Buffer.from(sha256Hex(tlsBinding).slice(0, 32), "hex").toString("base64url")}`,
    nonce: tlsBinding,
    purpose: "business-handshake",
    issuer: deps.hostId,
    audience: { kind: "host", hostId: deps.hostId },
    subject: {
      accountId: lease.accountId,
      hostId: lease.hostId,
      registrationId: lease.registrationId,
      deviceId: lease.deviceId,
    },
    origin: deps.origin,
    method: "POST",
    path: "/mobile/v4",
    bodyDigest: sha256Hex(platformCanonicalJson(rawFrame)),
    connectionNonce: tlsBinding,
    loginSessionId: lease.loginSessionId,
    leaseId: lease.leaseId,
    bindingId,
    issuedAt: now,
    expiresAt: now + 60_000,
  };
}

function verifyLeaseAndPolicy(
  deps: PlatformHandshakeDeps,
  rawLease: Extract<IrohV4ControlFrame, { t: "v4/hello" }>["lease"],
):
  | { ok: true; lease: BusinessLease; signedLease: PlatformSigned<"business-lease">; policy: HostPolicySnapshot; platformId: string }
  | { ok: false; code: IrohV4RejectCode } {
  const keyset = deps.trust.keyset;
  if (!keyset) return { ok: false, code: "authority/unavailable" };
  const time = deps.time();
  const leaseCheck = verifyPlatformSigned(rawLease, {
    purpose: "business-lease",
    issuer: keyset.issuer,
    audience: { kind: "host", hostId: deps.hostId },
    keyset,
    time,
    verify: deps.verify ?? (() => false),
  });
  if (!leaseCheck.ok) {
    if (leaseCheck.error === "auth/unknown-kid") deps.onUnknownKid?.();
    return { ok: false, code: mapError(leaseCheck.error) };
  }
  const lease = parseBusinessLease(leaseCheck.value.payload);
  if (!lease || lease.hostId !== deps.hostId) return { ok: false, code: "auth/invalid" };

  if (deps.authority.unavailable !== undefined) return { ok: false, code: "authority/unavailable" };
  let policy: HostPolicySnapshot | null;
  try {
    policy = deps.authority.effectivePolicy();
  } catch {
    return { ok: false, code: "authority/unavailable" };
  }
  if (!policy) return { ok: false, code: "authority/unavailable" };
  if (policy.mode === "shared" && deps.sharedVerified?.() !== true) {
    return { ok: false, code: "permission/denied" };
  }
  if (leaseCheck.value.purpose !== "business-lease") return { ok: false, code: "auth/invalid" };
  return { ok: true, lease, signedLease: leaseCheck.value, policy, platformId: keyset.issuer };
}

export function authenticateIrohV4Hello(
  deps: PlatformHandshakeDeps,
  rawFrame: unknown,
  tlsBinding: string,
  buildHostInfo: (context: AccountContextV2) => IrohV4HostInfo,
): IrohV4HelloOutcome {
  const frame = parseIrohV4ControlFrame(rawFrame);
  if (!frame || frame.t !== "v4/hello") return failHello("protocol/incompatible");

  const negotiation = decidePlatformNegotiation(frame.capabilities, frame.authorizationSchemaVersion);
  if (!negotiation.ok) return failHello(mapError(negotiation.error));

  const checked = verifyLeaseAndPolicy(deps, frame.lease);
  if (!checked.ok) return failHello(checked.code);
  const { lease, signedLease, policy, platformId } = checked;

  const binding = deps.resolveBinding(frame.bindingId);
  if (
    !binding ||
    binding.revoked === true ||
    binding.bindingId !== frame.bindingId ||
    binding.deviceId !== lease.deviceId ||
    binding.deviceKeyFingerprint !== lease.deviceKeyFingerprint ||
    ((policy.mode === "shared" || binding.accountId !== undefined || binding.registrationId !== undefined) &&
      (binding.accountId !== lease.accountId || binding.registrationId !== lease.registrationId))
  ) {
    return failHello("auth/invalid");
  }

  // Verify channel-bound client Ed25519 proof (binds device key + leaseId + live QUIC tlsBinding).
  const verify = deps.verify ?? (() => false);
  const clientInput = irohV4ClientProofInput({
    platformId,
    origin: deps.origin,
    hostId: deps.hostId,
    deviceId: binding.deviceId,
    bindingId: binding.bindingId,
    leaseId: lease.leaseId,
    tlsBinding,
    capabilities: frame.capabilities,
  });
  const sigBytes = Buffer.from(frame.clientProof, "base64url");
  const pubBytes = Buffer.from(binding.devicePublicKey, "base64url");
  if (!verify(pubBytes, Buffer.from(clientInput, "utf8"), sigBytes)) {
    return failHello("auth/invalid");
  }

  const time = deps.time();
  if (!(time.now < binding.certificateExpiresAt)) return failHello("auth/expired");
  const decision = decidePlatformHandshake({
    lease,
    policy,
    proofChallenge: makeSyntheticV4Challenge(deps, lease, binding.bindingId, tlsBinding, rawFrame, time.now),
    leaseSignatureVerified: true,
    policySignatureVerified: true,
    proofVerifiedAndConsumed: true,
    bindingId: binding.bindingId,
    boundDeviceId: binding.deviceId,
    boundDeviceKeyFingerprint: binding.deviceKeyFingerprint,
    time,
  });
  if (!decision.ok) return failHello(mapError(decision.error));

  const principal = decision.value;
  const context = buildAccountContextV2(principal, policy, lease.expiresAt);
  const hostInput = irohV4HostProofInput({
    platformId,
    origin: deps.origin,
    hostId: deps.hostId,
    deviceId: binding.deviceId,
    bindingId: binding.bindingId,
    leaseId: lease.leaseId,
    tlsBinding,
    policyRevision: policy.policyRevision,
  });
  const hostProof = Buffer.from(deps.hostSigner.sign(Buffer.from(hostInput, "utf8"))).toString("base64url");
  const hostInfo = buildHostInfo(context);
  const expiresAt = Math.min(lease.expiresAt, policy.expiresAt, binding.certificateExpiresAt);

  const authorization: PlatformConnectionAuthorization = {
    principal,
    bindingId: binding.bindingId,
    deviceId: binding.deviceId,
    deviceKeyFingerprint: binding.deviceKeyFingerprint,
    authEpoch: principal.authEpoch,
    leaseExpiresAt: lease.expiresAt,
    certificateExpiresAt: binding.certificateExpiresAt,
    loginAbsoluteExpiresAt: lease.loginAbsoluteExpiresAt,
    policyRevision: policy.policyRevision,
    mode: policy.mode,
    signedLease,
  };

  return {
    ok: true,
    acceptedFrame: {
      t: "v4/accepted",
      context,
      hostProof,
      hostInfo,
      expiresAt,
      idleTimeoutMs: IROH_IDLE_TIMEOUT_MS,
    },
    principal,
    context,
    authorization,
    binding: { ...binding },
    negotiatedCapabilities: [...frame.capabilities],
    ...(frame.bootstrap !== undefined && { bootstrap: frame.bootstrap }),
  };
}

export function renewIrohV4Session(
  deps: PlatformHandshakeDeps,
  rawFrame: unknown,
  current: {
    readonly binding: LocalBinding;
    readonly principal: Principal;
    readonly tlsBinding: string;
  },
): IrohV4RenewOutcome {
  const frame = parseIrohV4ControlFrame(rawFrame);
  if (!frame || frame.t !== "v4/renew") return failRenew("protocol/incompatible");

  const checked = verifyLeaseAndPolicy(deps, frame.lease);
  if (!checked.ok) return failRenew(checked.code);
  const { lease, signedLease, policy, platformId } = checked;

  // Must remain the exact same authenticated principal/subject on this live connection.
  if (
    lease.accountId !== current.principal.accountId ||
    lease.hostId !== current.principal.hostId ||
    lease.registrationId !== current.principal.registrationId ||
    lease.deviceId !== current.principal.deviceId ||
    lease.deviceKeyFingerprint !== current.binding.deviceKeyFingerprint ||
    lease.loginSessionId !== current.principal.loginSessionId
  ) {
    return failRenew("auth/invalid");
  }

  const freshBinding = deps.resolveBinding(current.binding.bindingId);
  if (!freshBinding || freshBinding.revoked === true || freshBinding.devicePublicKey !== current.binding.devicePublicKey) {
    return failRenew("permission/denied");
  }

  const verify = deps.verify ?? (() => false);
  const renewInput = irohV4RenewProofInput({
    platformId,
    origin: deps.origin,
    hostId: deps.hostId,
    deviceId: freshBinding.deviceId,
    bindingId: freshBinding.bindingId,
    leaseId: lease.leaseId,
    tlsBinding: current.tlsBinding,
  });
  const sigBytes = Buffer.from(frame.clientProof, "base64url");
  const pubBytes = Buffer.from(freshBinding.devicePublicKey, "base64url");
  if (!verify(pubBytes, Buffer.from(renewInput, "utf8"), sigBytes)) {
    return failRenew("auth/invalid");
  }

  const time = deps.time();
  if (!(time.now < freshBinding.certificateExpiresAt)) return failRenew("auth/expired");
  const decision = decidePlatformHandshake({
    lease,
    policy,
    proofChallenge: makeSyntheticV4Challenge(deps, lease, freshBinding.bindingId, current.tlsBinding, rawFrame, time.now),
    leaseSignatureVerified: true,
    policySignatureVerified: true,
    proofVerifiedAndConsumed: true,
    bindingId: freshBinding.bindingId,
    boundDeviceId: freshBinding.deviceId,
    boundDeviceKeyFingerprint: freshBinding.deviceKeyFingerprint,
    time,
  });
  if (!decision.ok) return failRenew(mapError(decision.error));

  const principal = decision.value;
  const context = buildAccountContextV2(principal, policy, lease.expiresAt);
  const expiresAt = Math.min(lease.expiresAt, policy.expiresAt, freshBinding.certificateExpiresAt);
  const authorization: PlatformConnectionAuthorization = {
    principal,
    bindingId: freshBinding.bindingId,
    deviceId: freshBinding.deviceId,
    deviceKeyFingerprint: freshBinding.deviceKeyFingerprint,
    authEpoch: principal.authEpoch,
    leaseExpiresAt: lease.expiresAt,
    certificateExpiresAt: freshBinding.certificateExpiresAt,
    loginAbsoluteExpiresAt: lease.loginAbsoluteExpiresAt,
    policyRevision: policy.policyRevision,
    mode: policy.mode,
    signedLease,
  };

  return {
    ok: true,
    renewedFrame: {
      t: "v4/renewed",
      context,
      expiresAt,
    },
    principal,
    context,
    authorization,
  };
}
