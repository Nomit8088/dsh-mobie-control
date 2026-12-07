/**
 * Tailscale IPv4 validation and persistent self-signed TLS material
 * aligned with packages/dsh-mobile-bridge/src/tls.ts and PinnedTls.kt.
 *
 * SPKI representations:
 *  - spkiFingerprint: 43-char base64url(SHA-256(SPKI DER)) (matches bridge/src/tls.ts & PinnedTls.kt)
 *  - tlsSpkiSha256B64: 44-char standard base64(SHA-256(SPKI DER)) (matches protocol/platform.ts & bridge.ts)
 */
import { X509Certificate } from "node:crypto";
import type { TlsMaterial } from "./types.ts";
/** Strict Tailscale CGNAT IPv4 check (100.64.0.0/10). Rejects 0.0.0.0, loopback, LAN, and hostnames. */
export declare function isTailnetIpv4(value: string): boolean;
/** Enumerate all local non-internal Tailscale IPv4 addresses on this host. */
export declare function localTailnetIpv4Addresses(): string[];
/**
 * Pick and strictly verify a local Tailscale IPv4 bind address.
 * Never falls back to 0.0.0.0, ::, or LAN interfaces.
 */
export declare function pickTailnetIpv4(configured?: string, addresses?: readonly string[]): string;
/** 43-char base64url(SHA-256(SubjectPublicKeyInfo DER)) matching packages/dsh-mobile-bridge/src/tls.ts. */
export declare function spkiFingerprint(certPem: string): string;
/** 44-char canonical standard base64(SHA-256(SubjectPublicKeyInfo DER)) for protocol tlsSpkiSha256B64. */
export declare function spkiSha256Base64(certPem: string): string;
export declare function spkiB64UrlToStandard(spkiB64Url: string): string;
export declare function spkiStandardToB64Url(spkiStandard: string): string;
export interface GeneratedTls {
    readonly material: TlsMaterial;
    readonly certificate: X509Certificate;
}
/** Generate a fresh 10-year self-signed TLS certificate with SANs for the host's Tailscale IPv4 addresses. */
export declare function generateTlsMaterial(hostName: string, tailnetAddresses: readonly string[]): Promise<GeneratedTls>;
export interface TlsValidation {
    readonly ok: boolean;
    readonly reason?: "expired" | "fingerprint-mismatch" | "san-missing" | "malformed";
}
export declare function validateTlsMaterial(material: TlsMaterial, requiredIps?: readonly string[], now?: number): TlsValidation;
export interface PersistentTlsOptions {
    readonly certPath: string;
    readonly keyPath: string;
    readonly metaPath: string;
    readonly tailnetAddresses: readonly string[];
    readonly hostName?: string;
}
/**
 * Load persisted TLS material if valid and covering all required Tailnet IPs;
 * otherwise generate and persist a fresh 10-year self-signed certificate (key mode 0600).
 */
export declare function loadOrGenerateTlsMaterial(options: PersistentTlsOptions): Promise<TlsMaterial>;
export declare function describeCertificate(certPem: string): Record<string, unknown>;
