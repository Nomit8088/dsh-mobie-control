/**
 * P2 spike — Ed25519 under the real Hermes JS engine (no Node/Web APIs).
 *
 * This file is the bundle entry that tools/mobile-spikes/hermes/run-hermes-spike.mjs
 * esbuild-bundles and executes with the official facebook/hermes Windows CLI
 * (`hermes.exe`, no `--jit` needed). It uses ONLY:
 *   - ES2017 syntax + BigInt/Uint8Array/Promise (what Hermes provides),
 *   - @noble/ed25519 (sync API) + @noble/hashes SHA-512/SHA-256 (pure JS),
 *   - `print()` / `JSON.stringify()` for reporting.
 * It purposely does NOT use Node APIs (Buffer/process/fs), WebCrypto, TextEncoder
 * or any polyfill, so a PASS proves the handshake/reducer-facing crypto works in
 * the same class of JS runtime the Expo app ships (Hermes), not under V8/Node.
 *
 * It checks (docs/shared/protocol.md §3.1/§3.3.4, docs/archive/reports/p2-spikes.md §2):
 *   1. Hermes has no crypto.getRandomValues / crypto.subtle.
 *   2. @noble/ed25519's default async path throws without SHA-512 wiring.
 *   3. RFC 8032 test vector 1 sign/verify (deterministic Ed25519).
 *   4. deviceId/hostId derivation (`d_`/`h_` + sha256(pubKey)[0:32]).
 *   5. PAIR-CLAIM and AUTH signature contexts match Node/OpenSSL byte-for-byte.
 *   6. HOST-PROOF and binding-certificate verification (host signatures from
 *      Node/OpenSSL) pass, and tampered messages fail.
 */
import * as ed from '@noble/ed25519';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { fixture } from './fixtures.generated.mjs';

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64URL_ALPHABET.length; i += 1) table[B64URL_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

function bytesToB64url(bytes) {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63] + B64URL_ALPHABET[(n >>> 6) & 63] + B64URL_ALPHABET[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63] + B64URL_ALPHABET[(n >>> 6) & 63];
  }
  return out;
}

function b64urlToBytes(text) {
  const clean = text.replace(/=+$/, '');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let outIndex = 0;
  let accumulator = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    const value = code < 128 ? B64URL_LOOKUP[code] : -1;
    if (value < 0) throw new Error('invalid base64url character at ' + i);
    accumulator = (accumulator << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[outIndex++] = (accumulator >>> bits) & 0xff;
    }
  }
  return bytes.subarray(0, outIndex);
}

/** Strict UTF-8 encoder (no TextEncoder dependency). */
function utf8(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (code <= 0x7f) bytes.push(code);
    else if (code <= 0x7ff) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code <= 0xffff) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return new Uint8Array(bytes);
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const value = bytes[i];
    out += (value < 16 ? '0' : '') + value.toString(16);
  }
  return out;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function sha256Hex(bytes) {
  return bytesToHex(sha256(bytes));
}

const RFC8032_TEST1 = {
  secretKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
  publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
  message: '',
  signature:
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
};

async function main() {
  const startedAt = Date.now();
  const engine = {
    globalThis: typeof globalThis,
    crypto: typeof globalThis.crypto,
    cryptoSubtle: typeof (globalThis.crypto ? globalThis.crypto.subtle : undefined),
    textEncoder: typeof TextEncoder,
    textDecoder: typeof TextDecoder,
    bigint: typeof BigInt,
    promise: typeof Promise,
    queueMicrotask: typeof queueMicrotask,
  };
  const results = { engine, checks: {} };
  const check = (id, passed, detail) => {
    results.checks[id] = { passed: Boolean(passed), detail };
    print((passed ? '[PASS] ' : '[FAIL] ') + id + (detail === undefined ? '' : ' — ' + JSON.stringify(detail)));
  };

  // 1) Hermes default environment has no WebCrypto.
  check('engine.noWebCrypto', engine.crypto === 'undefined', {
    crypto: engine.crypto,
    note: 'Hermes is a JS engine only; RN/Expo 58 expose no crypto.getRandomValues/crypto.subtle global (see static evidence report).',
  });

  // 2) Without SHA-512 wiring, @noble async path fails.
  let asyncHashError = null;
  try {
    await ed.signAsync(utf8('probe'), hexToBytes(RFC8032_TEST1.secretKey));
  } catch (error) {
    asyncHashError = String(error && error.message);
  }
  check('ed25519.asyncPathNeedsSubtleWiring', asyncHashError !== null && /crypto\.subtle|getRandomValues/i.test(asyncHashError), {
    error: asyncHashError,
  });

  // 3) Wire pure-JS SHA-512 (the @noble/hashes path) and use the sync API.
  ed.hashes.sha512 = sha512;
  ed.hashes.sha512Async = (message) => Promise.resolve(sha512(message));

  let rngError = null;
  try {
    ed.utils.randomSecretKey();
  } catch (error) {
    rngError = String(error && error.message);
  }
  check('ed25519.randomSecretKeyRequiresNativeEntropy', rngError !== null && /getRandomValues/.test(rngError), {
    error: rngError,
    note: 'Key generation entropy must come from a native source (Keystore AAR/native module or expo-crypto); signing itself is deterministic.',
  });

  const rfcSeed = hexToBytes(RFC8032_TEST1.secretKey);
  const rfcPub = ed.getPublicKey(rfcSeed);
  const rfcSig = ed.sign(utf8(RFC8032_TEST1.message), rfcSeed);
  check('rfc8032.test1.publicKey', bytesToHex(rfcPub) === RFC8032_TEST1.publicKey, { publicKey: bytesToHex(rfcPub) });
  check('rfc8032.test1.signature', bytesToHex(rfcSig) === RFC8032_TEST1.signature, { signature: bytesToHex(rfcSig) });
  check('rfc8032.test1.verify', ed.verify(rfcSig, utf8(RFC8032_TEST1.message), rfcPub) === true);
  check(
    'rfc8032.test1.tamperedVerifyFalse',
    ed.verify(rfcSig, utf8('tampered'), rfcPub) === false
  );

  // 4) Protocol identities derived from public keys (protocol §3.1).
  const deviceSeed = hexToBytes(fixture.seeds.device);
  const devicePub = ed.getPublicKey(deviceSeed);
  const devicePubB64 = bytesToB64url(devicePub);
  const deviceId = 'd_' + sha256Hex(devicePub).slice(0, 32);
  const hostPub = b64urlToBytes(fixture.hostPubKeyB64url);
  const hostId = 'h_' + sha256Hex(hostPub).slice(0, 32);
  check('identity.devicePub', devicePubB64 === fixture.devicePubKeyB64url, { devicePub: devicePubB64 });
  check('identity.deviceId', deviceId === fixture.deviceId, { deviceId, expected: fixture.deviceId });
  check('identity.hostId', hostId === fixture.hostId, { hostId, expected: fixture.hostId });

  // 5) §3.3.4 signature contexts — byte-for-byte agreement with Node/OpenSSL.
  const pairClaimContext =
    'DSHMOBILE-PAIR-CLAIM-V2\n' + fixture.pairCode + '\n' + hostId + '\n' + deviceId;
  const authContext =
    'DSHMOBILE-AUTH-V2\n' +
    fixture.nonceB64url +
    '\n' +
    hostId +
    '\n' +
    deviceId +
    '\n' +
    fixture.bindingId +
    '\n' +
    String(fixture.authEpoch);
  const pairClaimSig = bytesToB64url(ed.sign(utf8(pairClaimContext), deviceSeed));
  const authSig = bytesToB64url(ed.sign(utf8(authContext), deviceSeed));
  check('protocol.pairClaim.signatureMatchesNode', pairClaimSig === fixture.expected.pairClaimSig, {
    signature: pairClaimSig,
  });
  check('protocol.pairClaim.verify', ed.verify(b64urlToBytes(pairClaimSig), utf8(pairClaimContext), devicePub) === true);
  check('protocol.helloAuth.signatureMatchesNode', authSig === fixture.expected.helloAuthSig, {
    signature: authSig,
  });
  check('protocol.helloAuth.verify', ed.verify(b64urlToBytes(authSig), utf8(authContext), devicePub) === true);

  // 6) Host signatures (generated by Node/OpenSSL) must verify in Hermes.
  const hostProofContext =
    'DSHMOBILE-HOST-PROOF-V2\n' + fixture.nonceB64url + '\n' + hostId + '\n' + fixture.transportKind;
  const hostProofOk = ed.verify(
    b64urlToBytes(fixture.hostProofSigB64url),
    utf8(hostProofContext),
    hostPub
  );
  const hostProofTampered = ed.verify(
    b64urlToBytes(fixture.hostProofSigB64url),
    utf8(hostProofContext.replace(fixture.nonceB64url, fixture.nonceB64url + 'X')),
    hostPub
  );
  check('protocol.hostProof.verify', hostProofOk === true);
  check('protocol.hostProof.tamperedFalse', hostProofTampered === false);

  const certContext = 'DSHMOBILE-CERT-V2\n' + fixture.certBodyJson;
  const certOk = ed.verify(b64urlToBytes(fixture.certificateSigB64url), utf8(certContext), hostPub);
  const certTampered = ed.verify(
    b64urlToBytes(fixture.certificateSigB64url),
    utf8(certContext.replace(fixture.deviceId, fixture.deviceId.slice(0, -1) + 'X')),
    hostPub
  );
  check('protocol.bindingCertificate.verify', certOk === true);
  check('protocol.bindingCertificate.tamperedFalse', certTampered === false);

  results.meta = {
    engineLabel: fixture.engineLabel,
    elapsedMs: Date.now() - startedAt,
    contexts: {
      pairClaimContext,
      authContext,
      hostProofContext,
      certBodyJson: fixture.certBodyJson,
    },
    outputs: { devicePubB64, deviceId, hostId, pairClaimSig, helloAuthSig: authSig },
  };

  const failed = Object.keys(results.checks).filter((id) => !results.checks[id].passed);
  results.verdict = failed.length === 0 ? 'PASS' : 'FAIL';
  results.failedChecks = failed;
  print('__SPIKE_JSON__' + JSON.stringify(results) + '__END__');
}

main().then(
  () => {
    // Give the synchronous work above a chance to flush through print().
    if (typeof globalThis.setTimeout === 'function') setTimeout(() => {}, 0);
  },
  (error) => {
    print('__SPIKE_ERROR__' + (error && (error.stack || error.message || String(error))) + '__END__');
  }
);
