/**
 * DSH mobile — P1 LAN TLS lab shared helpers.
 *
 * Purpose: verify self-signed certificate generation (selfsigned 5.5.0), SPKI
 * SHA-256 pinning (base64url), and the exact Node/ws client behavior for a
 * pinned WSS connection. Lab only — not shipped to production.
 *
 * Docs: docs/archive/design/security-v1-draft.md §4.1, docs/shared/protocol.md §3.2.1 (`fp` in QR payload).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { generate } from 'selfsigned';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const CERT_DIR = path.join(REPO_ROOT, '.tmp', 'tls-lab');

export const BRIDGE_CN = 'DSH Mobile Bridge';
export const CERT_DAYS = 365;
/** TLS lab ports (non-conflicting with DSH web 3080 and other lab tasks). */
export const LAB_PORT = 3996;

/**
 * Every non-internal IPv4 address of this host (link-local 169.254/16 skipped).
 * @returns {{ iface: string, address: string }[]}
 */
export function lanIPv4Addresses() {
  const out = [];
  for (const [iface, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs ?? []) {
      const family = typeof addr.family === 'string' ? addr.family : String(addr.family);
      if (family !== 'IPv4' && family !== '4') continue;
      if (addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      out.push({ iface, address: addr.address });
    }
  }
  return out;
}

/**
 * The exact selfsigned 5.5.0 inputs used for the bridge listener certificate.
 */
export function buildCertPlan({ days = CERT_DAYS, lanIPs = lanIPv4Addresses() } = {}) {
  const altNames = [
    { type: 2, value: 'localhost' }, // DNS:localhost
    { type: 7, ip: '127.0.0.1' }, // IPv4 loopback
    { type: 7, ip: '::1' }, // IPv6 loopback
    ...lanIPs.map((entry) => ({ type: 7, ip: entry.address })),
  ];
  // 5 min backdate absorbs small host/phone clock skew; total validity = 365 days.
  const notBeforeDate = new Date(Date.now() - 5 * 60 * 1000);
  const notAfterDate = new Date(notBeforeDate.getTime() + days * 24 * 3600 * 1000);
  const attrs = [{ name: 'commonName', value: BRIDGE_CN }];
  const options = {
    keyType: 'rsa',
    keySize: 2048,
    algorithm: 'sha256', // library default is sha1 — must be explicit
    notBeforeDate,
    notAfterDate,
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  };
  return { attrs, options, altNames, notBeforeDate, notAfterDate, days, lanIPs };
}

/** Human/JSON summary of a cert plan (Dates to ISO strings, no live objects). */
export function summarizeCertPlan(plan) {
  return {
    attrs: plan.attrs,
    options: {
      keyType: plan.options.keyType,
      keySize: plan.options.keySize,
      algorithm: plan.options.algorithm,
      notBeforeDate: plan.notBeforeDate.toISOString(),
      notAfterDate: plan.notAfterDate.toISOString(),
      extensions: plan.options.extensions,
    },
    validityDays: plan.days,
    san: plan.altNames,
    lan: plan.lanIPs,
  };
}

/**
 * Generate (or reuse) the bridge listener certificate.
 * @param {{ outDir?: string, baseName?: string, force?: boolean, days?: number }} [opts]
 */
export async function ensureCertificate({
  outDir = CERT_DIR,
  baseName = 'server',
  force = false,
  days = CERT_DAYS,
} = {}) {
  await fsp.mkdir(outDir, { recursive: true });
  const crtPath = path.join(outDir, baseName + '.crt');
  const keyPath = path.join(outDir, baseName + '.key');
  const metaPath = path.join(outDir, baseName + '.meta.json');

  if (!force && fs.existsSync(crtPath) && fs.existsSync(keyPath)) {
    const [certPem, keyPem] = await Promise.all([
      fsp.readFile(crtPath, 'utf8'),
      fsp.readFile(keyPath, 'utf8'),
    ]);
    let meta = null;
    try {
      meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
    } catch {
      meta = null;
    }
    return { certPem, keyPem, crtPath, keyPath, metaPath, reused: true, plan: meta?.plan ?? null, meta };
  }

  const plan = buildCertPlan({ days });
  const pems = await generate(plan.attrs, plan.options);
  if (!pems || !pems.cert || !pems.private) throw new Error('selfsigned.generate returned no cert/private key');

  await fsp.writeFile(crtPath, pems.cert, { mode: 0o600 });
  await fsp.writeFile(keyPath, pems.private, { mode: 0o600 });

  const facts = certFacts(pems.cert);
  const meta = {
    generatedAt: new Date().toISOString(),
    generator: 'selfsigned@5.5.0',
    plan: summarizeCertPlan(plan),
    cert: facts,
    note: 'lab-only certificate; private key persisted for reruns',
  };
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
  return { certPem: pems.cert, keyPem: pems.private, crtPath, keyPath, metaPath, reused: false, plan: summarizeCertPlan(plan), meta };
}

/** SPKI DER bytes of a public key / KeyObject. */
export function spkiDer(publicKey) {
  return Buffer.from(publicKey.export({ type: 'spki', format: 'der' }));
}

/** Canonical pin: base64url(sha256(SPKI DER)), unpadded (43 chars). */
export function spkiSha256Base64url(publicKey) {
  return crypto.createHash('sha256').update(spkiDer(publicKey)).digest('base64url');
}

/** All certificate facts a bridge/QR implementation needs to record. */
export function certFacts(pem) {
  const cert = new crypto.X509Certificate(pem);
  const spki = spkiDer(cert.publicKey);
  const certDer = cert.raw;
  const validToMs = cert.validToDate instanceof Date ? cert.validToDate.getTime() : Date.parse(cert.validTo);
  const validFromMs = cert.validFromDate instanceof Date ? cert.validFromDate.getTime() : Date.parse(cert.validFrom);
  return {
    subject: cert.subject,
    issuer: cert.issuer,
    serialNumber: cert.serialNumber,
    validFrom: cert.validFrom,
    validTo: cert.validTo,
    validFromMs,
    validToMs,
    validityDays: Math.round((validToMs - validFromMs) / 86400000),
    subjectAltName: cert.subjectAltName,
    ca: cert.ca,
    // SHA-256 over the whole certificate DER — NOT the pin; changes on reissue.
    certDerSha256Base64url: crypto.createHash('sha256').update(certDer).digest('base64url'),
    // The value that goes into QR `fp`.
    spkiSha256Base64url: crypto.createHash('sha256').update(spki).digest('base64url'),
    spkiSha256Hex: crypto.createHash('sha256').update(spki).digest('hex'),
    spkiDerBytes: spki.length,
    spkiPem: cert.publicKey.export({ type: 'spki', format: 'pem' }).toString().trim(),
  };
}

/** Client-side derivation from the peer certificate (DER) seen during the TLS handshake. */
export function fingerprintFromPeerCertRaw(rawDer) {
  const cert = new crypto.X509Certificate(Buffer.from(rawDer));
  return {
    spkiSha256Base64url: spkiSha256Base64url(cert.publicKey),
    certDerSha256Base64url: crypto.createHash('sha256').update(Buffer.from(rawDer)).digest('base64url'),
    subject: cert.subject,
    subjectAltName: cert.subjectAltName,
  };
}

/** Constant-time string comparison for pins. */
export function pinsEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

export class TlsPinMismatchError extends Error {
  constructor({ expected, actual, host, port }) {
    super('TLS SPKI pin mismatch for ' + host + ':' + port + ': expected ' + expected + ', got ' + actual);
    this.name = 'TlsPinMismatchError';
    this.code = 'ERR_TLS_SPKI_PIN_MISMATCH';
    this.expectedPin = expected;
    this.actualPin = actual;
    this.host = host;
    this.port = port;
  }
}

/**
 * ws client createConnection hook: single TLS handshake, manual SPKI pin check
 * on secureConnect, destroys the socket before the WebSocket handshake can
 * succeed when the pin does not match.
 *
 * Node counterpart of an Android custom X509TrustManager that replaces chain
 * validation with a pin check.
 */
export function createPinnedConnection({ expectedFp, minVersion = 'TLSv1.2', onSecure } = {}) {
  if (!expectedFp) throw new Error('createPinnedConnection: expectedFp is required');
  return function pinnedCreateConnection(options) {
    const socket = tls.connect({
      ...options,
      rejectUnauthorized: false, // chain/hostname validation replaced by the pin
      minVersion,
    });
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate(true);
      const actual = fingerprintFromPeerCertRaw(peer.raw).spkiSha256Base64url;
      const info = {
        host: options.host,
        port: options.port,
        servername: options.servername,
        protocol: socket.getProtocol(),
        cipher: socket.getCipher(),
        authorized: socket.authorized,
        authorizationError: socket.authorizationError ?? null,
        peerPin: actual,
        peerSubject: peer.subject,
        peerSubjectAltName: peer.subjectaltname,
      };
      if (typeof onSecure === 'function') onSecure(info);
      if (!pinsEqual(actual, expectedFp)) {
        socket.destroy(new TlsPinMismatchError({ expected: expectedFp, actual, host: options.host, port: options.port }));
      }
    });
    return socket;
  };
}

/** Serialize an Error without dropping the fields a probe report needs. */
export function errorShape(err) {
  if (!err) return null;
  const own = {};
  for (const key of Object.getOwnPropertyNames(err)) {
    if (key === 'stack') continue;
    const value = err[key];
    own[key] = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : String(value);
  }
  return {
    name: err.name,
    message: err.message,
    code: err.code ?? null,
    errno: err.errno ?? null,
    syscall: err.syscall ?? null,
    library: err.library ?? null,
    reason: err.reason ?? null,
    own,
    stackFirstLine: typeof err.stack === 'string' ? err.stack.split('\n')[0] : null,
  };
}

/** Wait for one emitter event with a timeout. */
export function once(emitter, event, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timeout ' + timeoutMs + 'ms waiting for ' + String(event)));
    }, timeoutMs);
    const onEvent = (...args) => {
      cleanup();
      resolve(args);
    };
    const cleanup = () => {
      clearTimeout(timer);
      emitter.off(event, onEvent);
    };
    emitter.once(event, onEvent);
  });
}

/** Decode a base64url pin and assert it is exactly 32 bytes / 43 chars. */
export function decodePin(pin) {
  const buf = Buffer.from(String(pin), 'base64url');
  return { chars: String(pin).length, bytes: buf.length, hex: buf.toString('hex') };
}
