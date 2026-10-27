/**
 * Binding-certificate verification for the App client.
 *
 * The App runs on Hermes, which has no `crypto.subtle`; therefore we cannot use
 * `verifyBindingCertificate` from @dsh-mobile/protocol (it calls WebCrypto
 * directly). The signing context is still frozen by docs/shared/protocol.md §3.2.2 /
 * §3.3.4 and §14.1: `"DSHMOBILE-CERT-V1\n" + fixed-order JSON`, verified through
 * the injected `DeviceCrypto.verifyText` (native Ed25519).
 */
import {
  PROTOCOL_VERSION,
  b64urlDecode,
  certificateContext,
  fromUtf8,
  serializeCertificateBody,
  type SignedBindingCertificate,
} from "@dsh-mobile/protocol";
import type { DeviceCrypto } from "../contracts/crypto.ts";

export type CertificateFailure =
  | "malformed"
  | "signature"
  | "expired"
  | "not-yet-valid"
  | "host-mismatch"
  | "device-mismatch"
  | "tls-fp-mismatch"
  | "epoch-mismatch";

export interface CertificateVerification {
  ok: boolean;
  reason?: CertificateFailure;
}

export interface CertificateExpectations {
  hostId?: string;
  deviceId?: string;
  devicePubKey?: string;
  tlsFp?: string;
  now?: number;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/**
 * Verify a host-signed binding certificate with the device's Ed25519 verifier.
 *
 * Checks (in order): shape/version, signature over the fixed-order body, time
 * window, then the identity expectations. `hostPubKeyB64url` is the TOFU trust
 * anchor from the pairing QR; the certificate's own `hostPubKey` field must
 * equal it (a valid signature by the anchored key over a body claiming another
 * host key is treated as a host mismatch).
 */
export async function verifyBindingCertificate(
  crypto: DeviceCrypto,
  hostPubKeyB64url: string,
  certificate: SignedBindingCertificate,
  expectations: CertificateExpectations = {},
): Promise<CertificateVerification> {
  if (certificate === null || typeof certificate !== "object") return { ok: false, reason: "malformed" };
  if (certificate.v !== PROTOCOL_VERSION || certificate.kind !== "binding-certificate") {
    return { ok: false, reason: "malformed" };
  }
  if (!isNonEmptyString(certificate.hostId) || !isNonEmptyString(certificate.hostName)) return { ok: false, reason: "malformed" };
  if (!isNonEmptyString(certificate.hostPubKey) || !isNonEmptyString(certificate.deviceId)) return { ok: false, reason: "malformed" };
  if (!isNonEmptyString(certificate.devicePubKey) || !isNonEmptyString(certificate.bindingId)) return { ok: false, reason: "malformed" };
  if (!isNonEmptyString(certificate.tlsFp)) return { ok: false, reason: "malformed" };
  if (certificate.role !== "operator") return { ok: false, reason: "malformed" };
  if (!isSafeInteger(certificate.authEpoch) || certificate.authEpoch <= 0) return { ok: false, reason: "malformed" };
  if (!isSafeInteger(certificate.issuedAt) || !isSafeInteger(certificate.expiresAt)) return { ok: false, reason: "malformed" };
  if (certificate.expiresAt <= certificate.issuedAt) return { ok: false, reason: "malformed" };
  const signature = certificate.sig;
  if (signature === null || typeof signature !== "object") return { ok: false, reason: "malformed" };
  if (signature.alg !== "Ed25519" || !isNonEmptyString(signature.sig)) return { ok: false, reason: "malformed" };

  // The certificate body must be byte-identical to the frozen field order; the
  // signature context reuse below keeps protocol.md §3.3.4 as the only source.
  const bodyJson = serializeCertificateBody({
    v: certificate.v,
    kind: certificate.kind,
    hostId: certificate.hostId,
    hostName: certificate.hostName,
    hostPubKey: certificate.hostPubKey,
    deviceId: certificate.deviceId,
    devicePubKey: certificate.devicePubKey,
    bindingId: certificate.bindingId,
    role: certificate.role,
    authEpoch: certificate.authEpoch,
    tlsFp: certificate.tlsFp,
    issuedAt: certificate.issuedAt,
    expiresAt: certificate.expiresAt,
  });
  const context = fromUtf8(certificateContext(bodyJson));
  let verified: boolean;
  try {
    verified = await crypto.verifyText(hostPubKeyB64url, context, signature.sig);
  } catch {
    return { ok: false, reason: "signature" };
  }
  if (!verified) return { ok: false, reason: "signature" };

  const now = expectations.now ?? Date.now();
  if (now < certificate.issuedAt - 5 * 60 * 1000) return { ok: false, reason: "not-yet-valid" };
  if (now >= certificate.expiresAt) return { ok: false, reason: "expired" };

  if (expectations.hostId !== undefined && certificate.hostId !== expectations.hostId) return { ok: false, reason: "host-mismatch" };
  if (certificate.hostPubKey !== hostPubKeyB64url) return { ok: false, reason: "host-mismatch" };
  if (expectations.deviceId !== undefined && certificate.deviceId !== expectations.deviceId) return { ok: false, reason: "device-mismatch" };
  if (expectations.devicePubKey !== undefined && certificate.devicePubKey !== expectations.devicePubKey) {
    return { ok: false, reason: "device-mismatch" };
  }
  if (expectations.tlsFp !== undefined && certificate.tlsFp !== expectations.tlsFp) return { ok: false, reason: "tls-fp-mismatch" };
  return { ok: true };
}

/**
 * Human-readable host identity fingerprint for the pairing confirm screen.
 * Derived from the 32-byte host Ed25519 key (base64url, uppercase, grouped by 4).
 * This is presentation only; verification always uses the raw key.
 */
export function formatHostFingerprint(hostPubKeyB64url: string): string {
  const compact = hostPubKeyB64url.replaceAll("=", "").toUpperCase();
  const groups: string[] = [];
  for (let index = 0; index < Math.min(compact.length, 16); index += 4) {
    groups.push(compact.slice(index, index + 4));
  }
  return groups.join("-");
}

/** Validate the raw 32-byte base64url form of a host/device public key or TLS pin. */
export function isPublicKeyB64url(value: string): boolean {
  try {
    return b64urlDecode(value).length === 32;
  } catch {
    return false;
  }
}
