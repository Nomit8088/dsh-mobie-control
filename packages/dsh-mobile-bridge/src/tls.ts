/**
 * Tailnet TLS material: a persistent self-signed certificate whose SPKI
 * SHA-256 fingerprint pins the business connection (docs/shared/security.md).
 */
import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import { realpathSync } from 'node:fs';
import { networkInterfaces } from "node:os";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
// Windows can preserve a sandbox junction in require.resolve. Resolve the package at its own dependency tree.
const selfsignedModule = require(realpathSync.native(require.resolve('selfsigned')));
const generate = selfsignedModule.generate ?? selfsignedModule.default?.generate ?? selfsignedModule;
import { b64urlEncode, sha256, isTailnetHost } from "@dsh-mobile/protocol";
import type { TlsMaterial } from "./types.ts";

/** All concrete Tailscale IP addresses on this host, stable order. */
export function localTailnetAddresses(): string[] {
  const out: string[] = [];
  const interfaces = networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const entry of interfaces[name] ?? []) {
      if (entry.internal || !isTailnetHost(entry.address)) continue;
      out.push(entry.address);
    }
  }
  return out;
}

/** Bind only a local Tailscale IP; an offline tailnet never falls back to LAN. */
export function pickTailnetAddress(configured?: string, addresses = localTailnetAddresses()): string {
  if (configured !== undefined && configured.length > 0) {
    if (!isTailnetHost(configured) || !addresses.includes(configured)) {
      throw new Error("bridge host must be a local Tailscale IP address");
    }
    return configured;
  }
  const address = addresses.find((value) => isTailnetHost(value));
  if (!address) throw new Error("no local Tailscale IP address; connect Tailscale before starting the bridge");
  return address;
}

/** base64url(SHA-256(SubjectPublicKeyInfo DER)) of a PEM certificate. */
export function spkiFingerprint(certPem: string): string {
  const certificate = new X509Certificate(certPem);
  const spki = certificate.publicKey.export({ type: "spki", format: "der" });
  const digest = createHash("sha256").update(spki).digest();
  return b64urlEncode(new Uint8Array(digest));
}

export interface GeneratedTls {
  material: TlsMaterial;
  certificate: X509Certificate;
}

/** Generate a fresh 10-year self-signed certificate with SANs for the host’s Tailscale addresses. */
export async function generateTlsMaterial(hostName: string, tailnetAddresses: string[]): Promise<GeneratedTls> {
  const altNames: Array<{ type: 2; value: string } | { type: 7; ip: string }> = [
    { type: 2, value: "localhost" },
    { type: 7, ip: "127.0.0.1" },
  ];
  for (const address of tailnetAddresses) {
    if (address === "127.0.0.1") continue;
    if (!altNames.some((entry) => "ip" in entry && entry.ip === address)) altNames.push({ type: 7, ip: address });
  }
  const now = Date.now();
  const pems = await generate([{ name: "commonName", value: "DSH Mobile Bridge" }], {
    keySize: 2048,
    algorithm: "sha256",
    notBeforeDate: new Date(now - 24 * 60 * 60 * 1000),
    notAfterDate: new Date(now + 10 * 365 * 24 * 60 * 60 * 1000),
    extensions: [
      { name: "basicConstraints", cA: false },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
      { name: "extKeyUsage", serverAuth: true },
      { name: "subjectAltName", altNames },
    ],
  });
  const material: TlsMaterial = {
    certPem: pems.cert,
    keyPem: pems.private,
    spkiFingerprint: spkiFingerprint(pems.cert),
    createdAt: now,
    hostName,
  };
  return { material, certificate: new X509Certificate(pems.cert) };
}

export interface TlsValidation {
  ok: boolean;
  reason?: "expired" | "fingerprint-mismatch" | "malformed";
}

/** Validate persisted material and that the stored fingerprint still matches the certificate. */
export function validateTlsMaterial(material: TlsMaterial, now = Date.now()): TlsValidation {
  try {
    const certificate = new X509Certificate(material.certPem);
    const validTo = Date.parse(certificate.validTo);
    if (Number.isFinite(validTo) && validTo <= now) return { ok: false, reason: "expired" };
    const fingerprint = spkiFingerprint(material.certPem);
    if (fingerprint !== material.spkiFingerprint) return { ok: false, reason: "fingerprint-mismatch" };
    return { ok: true };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

/** Derive an X.509 object for diagnostics (subject, SANs, validity). */
export function describeCertificate(certPem: string): Record<string, unknown> {
  const certificate = new X509Certificate(certPem);
  return {
    subject: certificate.subject,
    issuer: certificate.issuer,
    validFrom: certificate.validFrom,
    validTo: certificate.validTo,
    subjectAltName: certificate.subjectAltName,
    fingerprint256: certificate.fingerprint256,
  };
}

/** Public key (PEM) derivation helper used by tests/diagnostics. */
export function certificatePublicKeyPem(certPem: string): string {
  return createPublicKey(certPem).export({ type: "spki", format: "pem" }).toString();
}

export { sha256 };
