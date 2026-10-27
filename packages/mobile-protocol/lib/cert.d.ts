/**
 * Binding certificate: a host-signed statement binding a device key to a host
 * and an authorization epoch. Field order and signing context are frozen by
 * docs/shared/protocol.md §3.2.2 / §3.3.4.
 */
import { PROTOCOL_VERSION } from "./constants.ts";
import { type Ed25519Identity } from "./sign.ts";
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
    sig: {
        alg: "Ed25519";
        sig: string;
    };
}
export declare const CERTIFICATE_FIELD_ORDER: readonly ["v", "kind", "hostId", "hostName", "hostPubKey", "deviceId", "devicePubKey", "bindingId", "role", "authEpoch", "tlsFp", "issuedAt", "expiresAt"];
/** Fixed-order, whitespace-free JSON of the certificate body (signature input). */
export declare function serializeCertificateBody(body: BindingCertificateBody): string;
export declare function signBindingCertificate(hostIdentity: Ed25519Identity, body: BindingCertificateBody): Promise<SignedBindingCertificate>;
export type CertificateFailure = "malformed" | "signature" | "expired" | "not-yet-valid" | "host-mismatch" | "device-mismatch";
export interface CertificateVerification {
    ok: boolean;
    reason?: CertificateFailure;
}
/** Verify the host signature, time window and identity fields of a certificate. */
export declare function verifyBindingCertificate(hostPubKeyRaw: Uint8Array, certificate: SignedBindingCertificate, expectations?: {
    hostId?: string;
    deviceId?: string;
    devicePubKey?: Uint8Array;
    tlsFp?: string;
    now?: number;
}): Promise<CertificateVerification>;
