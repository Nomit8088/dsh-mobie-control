/**
 * Binding certificate: a host-signed statement binding a device key to a host
 * and an authorization epoch. Field order and signing context are frozen by
 * docs/shared/protocol.md §3.2.2 / §3.3.4.
 */
import { PROTOCOL_VERSION } from "./constants.ts";
import { certificateContext, signBytes, verifyBytes, type Ed25519Identity } from "./sign.ts";
import { b64urlDecode, b64urlEncode } from "./util.ts";

export type BindingRole = "operator";

export interface BindingCertificateBody {
  v: typeof PROTOCOL_VERSION;
  kind: "binding-certificate";
  hostId: string;
  hostName: string;
  hostPubKey: string;
  deviceId: string;
  devicePubKey: string;
  bindingId: string;
  role: BindingRole;
  authEpoch: number;
  tlsFp: string;
  issuedAt: number;
  expiresAt: number;
}

export interface SignedBindingCertificate extends BindingCertificateBody {
  sig: { alg: "Ed25519"; sig: string };
}

export const CERTIFICATE_FIELD_ORDER = [
  "v",
  "kind",
  "hostId",
  "hostName",
  "hostPubKey",
  "deviceId",
  "devicePubKey",
  "bindingId",
  "role",
  "authEpoch",
  "tlsFp",
  "issuedAt",
  "expiresAt",
] as const;

/** Fixed-order, whitespace-free JSON of the certificate body (signature input). */
export function serializeCertificateBody(body: BindingCertificateBody): string {
  const ordered: Record<string, unknown> = {};
  for (const field of CERTIFICATE_FIELD_ORDER) ordered[field] = body[field];
  return JSON.stringify(ordered);
}

export async function signBindingCertificate(
  hostIdentity: Ed25519Identity,
  body: BindingCertificateBody,
): Promise<SignedBindingCertificate> {
  const message = certificateContext(serializeCertificateBody(body));
  const signature = await signBytes(hostIdentity.privateKey, message);
  return { ...body, sig: { alg: "Ed25519", sig: b64urlEncode(signature) } };
}

export type CertificateFailure =
  | "malformed"
  | "signature"
  | "expired"
  | "not-yet-valid"
  | "host-mismatch"
  | "device-mismatch";

export interface CertificateVerification {
  ok: boolean;
  reason?: CertificateFailure;
}

/** Verify the host signature, time window and identity fields of a certificate. */
export async function verifyBindingCertificate(
  hostPubKeyRaw: Uint8Array,
  certificate: SignedBindingCertificate,
  expectations: { hostId?: string; deviceId?: string; devicePubKey?: Uint8Array; tlsFp?: string; now?: number } = {},
): Promise<CertificateVerification> {
  if (certificate.v !== PROTOCOL_VERSION || certificate.kind !== "binding-certificate") return { ok: false, reason: "malformed" };
  if (!Number.isSafeInteger(certificate.authEpoch) || certificate.authEpoch <= 0) return { ok: false, reason: "malformed" };
  if (typeof certificate.sig?.sig !== "string" || certificate.sig.alg !== "Ed25519") return { ok: false, reason: "malformed" };
  const body: BindingCertificateBody = {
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
  };
  let signature: Uint8Array;
  try {
    signature = b64urlDecode(certificate.sig.sig);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const verified = await verifyBytes(hostPubKeyRaw, certificateContext(serializeCertificateBody(body)), signature);
  if (!verified) return { ok: false, reason: "signature" };
  const now = expectations.now ?? Date.now();
  if (!Number.isSafeInteger(body.issuedAt) || !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= body.issuedAt) return { ok: false, reason: "malformed" };
  if (now < body.issuedAt - 5 * 60 * 1000) return { ok: false, reason: "not-yet-valid" };
  if (now >= body.expiresAt) return { ok: false, reason: "expired" };
  if (expectations.hostId !== undefined && body.hostId !== expectations.hostId) return { ok: false, reason: "host-mismatch" };
  if (expectations.deviceId !== undefined && body.deviceId !== expectations.deviceId) return { ok: false, reason: "device-mismatch" };
  if (expectations.devicePubKey !== undefined) {
    let certKey: Uint8Array;
    try {
      certKey = b64urlDecode(body.devicePubKey);
    } catch {
      return { ok: false, reason: "malformed" };
    }
    if (certKey.length !== expectations.devicePubKey.length) return { ok: false, reason: "device-mismatch" };
    for (let index = 0; index < certKey.length; index += 1) {
      if (certKey[index] !== expectations.devicePubKey[index]) return { ok: false, reason: "device-mismatch" };
    }
  }
  if (expectations.tlsFp !== undefined && body.tlsFp !== expectations.tlsFp) return { ok: false, reason: "malformed" };
  return { ok: true };
}
