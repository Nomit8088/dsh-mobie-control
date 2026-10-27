/**
 * P1 LAN TLS material: a persistent self-signed certificate whose SPKI
 * SHA-256 fingerprint is the pairing trust anchor (docs/archive/design/security-v1-draft.md §4.1,
 * docs/shared/protocol.md §2.1).
 */
import { X509Certificate } from "node:crypto";
import { sha256 } from "@dsh-mobile/protocol";
import type { TlsMaterial } from "./types.ts";
/** All non-internal IPv4 addresses of this host, stable order. */
export declare function localLanAddresses(): string[];
/** Choose the LAN address to advertise; explicit config wins, ignored addresses fall back to loopback. */
export declare function pickLanAddress(configured?: string): string;
/** base64url(SHA-256(SubjectPublicKeyInfo DER)) of a PEM certificate. */
export declare function spkiFingerprint(certPem: string): string;
export interface GeneratedTls {
    material: TlsMaterial;
    certificate: X509Certificate;
}
/** Generate a fresh 10-year self-signed certificate with SANs for loopback and LAN addresses. */
export declare function generateTlsMaterial(hostName: string, lanAddresses: string[]): Promise<GeneratedTls>;
export interface TlsValidation {
    ok: boolean;
    reason?: "expired" | "fingerprint-mismatch" | "malformed";
}
/** Validate persisted material and that the stored fingerprint still matches the certificate. */
export declare function validateTlsMaterial(material: TlsMaterial, now?: number): TlsValidation;
/** Derive an X.509 object for diagnostics (subject, SANs, validity). */
export declare function describeCertificate(certPem: string): Record<string, unknown>;
/** Public key (PEM) derivation helper used by tests/diagnostics. */
export declare function certificatePublicKeyPem(certPem: string): string;
export { sha256 };
