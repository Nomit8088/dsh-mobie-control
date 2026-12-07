/**
 * Tailscale IPv4 validation and persistent self-signed TLS material
 * aligned with packages/dsh-mobile-bridge/src/tls.ts and PinnedTls.kt.
 *
 * SPKI representations:
 *  - spkiFingerprint: 43-char base64url(SHA-256(SPKI DER)) (matches bridge/src/tls.ts & PinnedTls.kt)
 *  - tlsSpkiSha256B64: 44-char standard base64(SHA-256(SPKI DER)) (matches protocol/platform.ts & bridge.ts)
 */
import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { hostname, networkInterfaces } from "node:os";
import { dirname } from "node:path";
import type { TlsMaterial } from "./types.ts";

const require = createRequire(import.meta.url);
const selfsignedModule = require("selfsigned") as {
  generate?: (attrs: unknown, opts: unknown) => Promise<{ cert: string; private: string }> | { cert: string; private: string };
  default?: { generate?: (attrs: unknown, opts: unknown) => Promise<{ cert: string; private: string }> | { cert: string; private: string } };
};
const generateSelfSigned = selfsignedModule.generate ?? selfsignedModule.default?.generate;

/** Strict Tailscale CGNAT IPv4 check (100.64.0.0/10). Rejects 0.0.0.0, loopback, LAN, and hostnames. */
export function isTailnetIpv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
  }
  const first = Number(parts[0]);
  const second = Number(parts[1]);
  return first === 100 && second >= 64 && second <= 127;
}

/** Enumerate all local non-internal Tailscale IPv4 addresses on this host. */
export function localTailnetIpv4Addresses(): string[] {
  const out: string[] = [];
  const interfaces = networkInterfaces();
  for (const name of Object.keys(interfaces).sort()) {
    for (const entry of interfaces[name] ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue;
      if (!isTailnetIpv4(entry.address)) continue;
      if (!out.includes(entry.address)) {
        out.push(entry.address);
      }
    }
  }
  return out;
}

/**
 * Pick and strictly verify a local Tailscale IPv4 bind address.
 * Never falls back to 0.0.0.0, ::, or LAN interfaces.
 */
export function pickTailnetIpv4(
  configured?: string,
  addresses: readonly string[] = localTailnetIpv4Addresses(),
): string {
  if (configured !== undefined && configured.trim().length > 0) {
    const trimmed = configured.trim();
    if (!isTailnetIpv4(trimmed)) {
      throw new Error(`stream bind host must be a Tailscale IPv4 (100.64.0.0/10), got "${trimmed}"`);
    }
    if (!addresses.includes(trimmed)) {
      throw new Error(`configured Tailscale IPv4 "${trimmed}" is not assigned to any local interface`);
    }
    return trimmed;
  }
  const address = addresses.find((value) => isTailnetIpv4(value));
  if (!address) {
    throw new Error("no local Tailscale IPv4 address found; connect Tailscale before starting mac-computer-daemon");
  }
  return address;
}

/** 43-char base64url(SHA-256(SubjectPublicKeyInfo DER)) matching packages/dsh-mobile-bridge/src/tls.ts. */
export function spkiFingerprint(certPem: string): string {
  const certificate = new X509Certificate(certPem);
  const spki = certificate.publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest().toString("base64url");
}

/** 44-char canonical standard base64(SHA-256(SubjectPublicKeyInfo DER)) for protocol tlsSpkiSha256B64. */
export function spkiSha256Base64(certPem: string): string {
  return Buffer.from(spkiFingerprint(certPem), "base64url").toString("base64");
}

export function spkiB64UrlToStandard(spkiB64Url: string): string {
  return Buffer.from(spkiB64Url, "base64url").toString("base64");
}

export function spkiStandardToB64Url(spkiStandard: string): string {
  return Buffer.from(spkiStandard, "base64").toString("base64url");
}

export interface GeneratedTls {
  readonly material: TlsMaterial;
  readonly certificate: X509Certificate;
}

/** Generate a fresh 10-year self-signed TLS certificate with SANs for the host's Tailscale IPv4 addresses. */
export async function generateTlsMaterial(
  hostName: string,
  tailnetAddresses: readonly string[],
): Promise<GeneratedTls> {
  if (!generateSelfSigned) {
    throw new Error("selfsigned.generate is unavailable");
  }
  const sanIps: string[] = [];
  const altNames: Array<{ type: 2; value: string } | { type: 7; ip: string }> = [
    { type: 2, value: "localhost" },
    { type: 7, ip: "127.0.0.1" },
  ];
  for (const address of tailnetAddresses) {
    if (!address || address === "127.0.0.1") continue;
    if (!sanIps.includes(address)) {
      sanIps.push(address);
      altNames.push({ type: 7, ip: address });
    }
  }
  const now = Date.now();
  const pems = await generateSelfSigned([{ name: "commonName", value: "Cetus Mac Computer Stream" }], {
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
  const fp = spkiFingerprint(pems.cert);
  const material: TlsMaterial = {
    certPem: pems.cert,
    keyPem: pems.private,
    spkiFingerprint: fp,
    tlsSpkiSha256B64: spkiB64UrlToStandard(fp),
    createdAt: now,
    hostName,
    sanIps,
  };
  return { material, certificate: new X509Certificate(pems.cert) };
}

export interface TlsValidation {
  readonly ok: boolean;
  readonly reason?: "expired" | "fingerprint-mismatch" | "san-missing" | "malformed";
}

export function validateTlsMaterial(
  material: TlsMaterial,
  requiredIps: readonly string[] = [],
  now = Date.now(),
): TlsValidation {
  try {
    const certificate = new X509Certificate(material.certPem);
    const validTo = Date.parse(certificate.validTo);
    if (Number.isFinite(validTo) && validTo <= now) {
      return { ok: false, reason: "expired" };
    }
    const fingerprint = spkiFingerprint(material.certPem);
    if (fingerprint !== material.spkiFingerprint) {
      return { ok: false, reason: "fingerprint-mismatch" };
    }
    if (spkiB64UrlToStandard(fingerprint) !== material.tlsSpkiSha256B64) {
      return { ok: false, reason: "fingerprint-mismatch" };
    }
    const san = certificate.subjectAltName ?? "";
    for (const ip of requiredIps) {
      if (!san.includes(`IP Address:${ip}`)) {
        return { ok: false, reason: "san-missing" };
      }
    }
    // Verify private key parses cleanly and matches cert public key.
    const pubFromCert = certificate.publicKey.export({ type: "spki", format: "der" });
    const pubFromKey = createPublicKey(material.keyPem).export({ type: "spki", format: "der" });
    if (!pubFromCert.equals(pubFromKey)) {
      return { ok: false, reason: "malformed" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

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
export async function loadOrGenerateTlsMaterial(options: PersistentTlsOptions): Promise<TlsMaterial> {
  const hostName = options.hostName ?? hostname();
  try {
    const [certPem, keyPem, metaRaw] = await Promise.all([
      readFile(options.certPath, "utf8"),
      readFile(options.keyPath, "utf8"),
      readFile(options.metaPath, "utf8"),
    ]);
    const meta = JSON.parse(metaRaw) as Partial<TlsMaterial>;
    if (
      typeof meta.spkiFingerprint === "string"
      && typeof meta.tlsSpkiSha256B64 === "string"
      && typeof meta.createdAt === "number"
    ) {
      const candidate: TlsMaterial = {
        certPem,
        keyPem,
        spkiFingerprint: meta.spkiFingerprint,
        tlsSpkiSha256B64: meta.tlsSpkiSha256B64,
        createdAt: meta.createdAt,
        hostName: typeof meta.hostName === "string" ? meta.hostName : hostName,
        sanIps: Array.isArray(meta.sanIps) ? meta.sanIps.filter((v): v is string => typeof v === "string") : [],
      };
      if (validateTlsMaterial(candidate, options.tailnetAddresses).ok) {
        return candidate;
      }
    }
  } catch {
    // Missing or unreadable persisted material; generate below.
  }

  const { material } = await generateTlsMaterial(hostName, options.tailnetAddresses);
  await mkdir(dirname(options.certPath), { recursive: true, mode: 0o700 });
  await mkdir(dirname(options.keyPath), { recursive: true, mode: 0o700 });
  await mkdir(dirname(options.metaPath), { recursive: true, mode: 0o700 });

  await writeFile(options.certPath, material.certPem, { encoding: "utf8", mode: 0o644 });
  await writeFile(options.keyPath, material.keyPem, { encoding: "utf8", mode: 0o600 });
  await writeFile(
    options.metaPath,
    JSON.stringify(
      {
        spkiFingerprint: material.spkiFingerprint,
        tlsSpkiSha256B64: material.tlsSpkiSha256B64,
        createdAt: material.createdAt,
        hostName: material.hostName,
        sanIps: material.sanIps,
      },
      null,
      2,
    ) + "\n",
    { encoding: "utf8", mode: 0o600 },
  );
  try {
    await chmod(options.keyPath, 0o600);
    await chmod(options.metaPath, 0o600);
  } catch {
    // Ignore on filesystems that do not enforce POSIX owners.
  }
  return material;
}

export function describeCertificate(certPem: string): Record<string, unknown> {
  const certificate = new X509Certificate(certPem);
  return {
    subject: certificate.subject,
    issuer: certificate.issuer,
    validFrom: certificate.validFrom,
    validTo: certificate.validTo,
    subjectAltName: certificate.subjectAltName,
    fingerprint256: certificate.fingerprint256,
    spkiFingerprint: spkiFingerprint(certPem),
    tlsSpkiSha256B64: spkiSha256Base64(certPem),
  };
}
