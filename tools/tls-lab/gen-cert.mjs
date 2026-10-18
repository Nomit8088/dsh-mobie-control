#!/usr/bin/env node
/**
 * DSH mobile — P1 LAN TLS lab: certificate generation / inspection.
 *
 * Generates the bridge listener certificate with selfsigned@5.5.0
 * (CN=DSH Mobile Bridge, SAN = localhost + 127.0.0.1 + ::1 + every LAN IPv4)
 * and persists it as PEM under .tmp/tls-lab/ (git-ignored, lab only).
 *
 * Usage:
 *   node tools/tls-lab/gen-cert.mjs                 # reuse .tmp/tls-lab/server.{crt,key}
 *   node tools/tls-lab/gen-cert.mjs --force         # regenerate (cert rotation)
 *   node tools/tls-lab/gen-cert.mjs --days 365 --out .tmp/tls-lab
 *   node tools/tls-lab/gen-cert.mjs --out .tmp/tls-lab/rotated --force
 *
 * Exit code 0 = certificate written/loaded and inspected.
 */
import path from 'node:path';
import {
  CERT_DAYS,
  CERT_DIR,
  REPO_ROOT,
  certFacts,
  decodePin,
  ensureCertificate,
  lanIPv4Addresses,
} from './lib.mjs';

function parseArgs(argv) {
  const args = { force: false, days: CERT_DAYS, outDir: CERT_DIR, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--force') args.force = true;
    else if (token === '--json') args.json = true;
    else if (token === '--days') args.days = Number(argv[++i]);
    else if (token === '--out') args.outDir = path.resolve(argv[++i]);
    else throw new Error('unknown argument: ' + token);
  }
  if (!Number.isFinite(args.days) || args.days <= 0) throw new Error('--days must be a positive number');
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const lan = lanIPv4Addresses();
  if (lan.length === 0) {
    console.warn('[gen-cert] WARNING: no non-internal LAN IPv4 found; SAN will only carry loopback/localhost');
  }

  const cert = await ensureCertificate({ outDir: args.outDir, force: args.force, days: args.days });
  const facts = certFacts(cert.certPem);
  const pin = decodePin(facts.spkiSha256Base64url);
  const report = {
    repoRoot: REPO_ROOT,
    files: { crt: cert.crtPath, key: cert.keyPath, meta: cert.metaPath },
    reused: cert.reused,
    lanAddresses: lan,
    selfsignedOptions: cert.plan ?? cert.meta?.plan ?? null,
    certificate: {
      subject: facts.subject,
      issuer: facts.issuer,
      serialNumber: facts.serialNumber,
      validFrom: facts.validFrom,
      validTo: facts.validTo,
      validityDays: facts.validityDays,
      subjectAltName: facts.subjectAltName,
      basicConstraintsCA: facts.ca,
      certDerSha256Base64url: facts.certDerSha256Base64url,
    },
    qrFp: {
      value: facts.spkiSha256Base64url,
      chars: pin.chars,
      bytes: pin.bytes,
      algorithm: 'sha256(SPKI DER), base64url, no padding',
      spkiDerBytes: facts.spkiDerBytes,
    },
    spkiSha256Hex: facts.spkiSha256Hex,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log('[gen-cert] certificate: ' + (cert.reused ? 'REUSED existing PEM' : 'GENERATED new key+cert'));
  console.log('[gen-cert] crt     : ' + report.files.crt);
  console.log('[gen-cert] key     : ' + report.files.key + '  (lab-only; never ship/commit)');
  console.log('[gen-cert] meta    : ' + report.files.meta);
  console.log('[gen-cert] LAN IPv4: ' + (lan.map((entry) => entry.iface + '=' + entry.address).join(', ') || '(none)'));
  console.log('[gen-cert] subject : ' + facts.subject.replace(/\n/g, ', '));
  console.log('[gen-cert] issuer  : ' + facts.issuer.replace(/\n/g, ', '));
  console.log('[gen-cert] serial  : ' + facts.serialNumber);
  console.log('[gen-cert] validity: ' + facts.validFrom + '  ->  ' + facts.validTo + '  (' + facts.validityDays + ' days)');
  console.log('[gen-cert] SAN     : ' + facts.subjectAltName);
  console.log('[gen-cert] certDER sha256 (NOT the pin): ' + facts.certDerSha256Base64url);
  console.log('[gen-cert] SPKI    : ' + facts.spkiDerBytes + ' bytes DER; sha256 hex = ' + facts.spkiSha256Hex);
  console.log('[gen-cert] QR fp   : ' + facts.spkiSha256Base64url + '  (' + pin.chars + ' chars, ' + pin.bytes + ' bytes)');
}

main().catch((error) => {
  console.error('[gen-cert] FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
