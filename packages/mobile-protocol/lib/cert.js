/**
 * Binding certificate: a host-signed statement binding a device key to a host
 * and an authorization epoch. Field order and signing context are frozen by
 * docs/shared/protocol.md §3.2.2 / §3.3.4.
 */
import { PROTOCOL_VERSION } from "./constants.js";
import { certificateContext, signBytes, verifyBytes } from "./sign.js";
import { b64urlDecode, b64urlEncode } from "./util.js";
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
];
/** Fixed-order, whitespace-free JSON of the certificate body (signature input). */
export function serializeCertificateBody(body) {
    const ordered = {};
    for (const field of CERTIFICATE_FIELD_ORDER)
        ordered[field] = body[field];
    return JSON.stringify(ordered);
}
export async function signBindingCertificate(hostIdentity, body) {
    const message = certificateContext(serializeCertificateBody(body));
    const signature = await signBytes(hostIdentity.privateKey, message);
    return { ...body, sig: { alg: "Ed25519", sig: b64urlEncode(signature) } };
}
/** Verify the host signature, time window and identity fields of a certificate. */
export async function verifyBindingCertificate(hostPubKeyRaw, certificate, expectations = {}) {
    if (certificate.v !== PROTOCOL_VERSION || certificate.kind !== "binding-certificate")
        return { ok: false, reason: "malformed" };
    if (!Number.isSafeInteger(certificate.authEpoch) || certificate.authEpoch <= 0)
        return { ok: false, reason: "malformed" };
    if (typeof certificate.sig?.sig !== "string" || certificate.sig.alg !== "Ed25519")
        return { ok: false, reason: "malformed" };
    const body = {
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
    let signature;
    try {
        signature = b64urlDecode(certificate.sig.sig);
    }
    catch {
        return { ok: false, reason: "malformed" };
    }
    const verified = await verifyBytes(hostPubKeyRaw, certificateContext(serializeCertificateBody(body)), signature);
    if (!verified)
        return { ok: false, reason: "signature" };
    const now = expectations.now ?? Date.now();
    if (!Number.isSafeInteger(body.issuedAt) || !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= body.issuedAt)
        return { ok: false, reason: "malformed" };
    if (now < body.issuedAt - 5 * 60 * 1000)
        return { ok: false, reason: "not-yet-valid" };
    if (now >= body.expiresAt)
        return { ok: false, reason: "expired" };
    if (expectations.hostId !== undefined && body.hostId !== expectations.hostId)
        return { ok: false, reason: "host-mismatch" };
    if (expectations.deviceId !== undefined && body.deviceId !== expectations.deviceId)
        return { ok: false, reason: "device-mismatch" };
    if (expectations.devicePubKey !== undefined) {
        let certKey;
        try {
            certKey = b64urlDecode(body.devicePubKey);
        }
        catch {
            return { ok: false, reason: "malformed" };
        }
        if (certKey.length !== expectations.devicePubKey.length)
            return { ok: false, reason: "device-mismatch" };
        for (let index = 0; index < certKey.length; index += 1) {
            if (certKey[index] !== expectations.devicePubKey[index])
                return { ok: false, reason: "device-mismatch" };
        }
    }
    if (expectations.tlsFp !== undefined && body.tlsFp !== expectations.tlsFp)
        return { ok: false, reason: "malformed" };
    return { ok: true };
}
