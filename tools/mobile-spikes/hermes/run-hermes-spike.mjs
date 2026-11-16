/**
 * P2 spike — orchestrate the real-Hermes Ed25519 proof.
 *
 * Steps:
 *  1. Generate fixture keys/signatures with Node 24 / OpenSSL Ed25519
 *     (independent implementation: RFC 8032 deterministic signatures).
 *  2. esbuild-bundle tools/mobile-spikes/hermes/hermes-ed25519-entry.mjs
 *     (plus @noble/ed25519 + @noble/hashes) into one IIFE, target es2017.
 *  3. Execute the bundle with the official facebook/hermes `hermes.exe`
 *     (no Node/Web APIs available inside) and parse its JSON report.
 *  4. Compile the same bundle with the exact Hermes compiler that Expo SDK 58 /
 *     RN 0.88 uses (`hermes-compiler@260318099.0.4` win64 `hermesc.exe`), which
 *     proves the source is accepted by the build toolchain's Hermes front-end.
 *  5. Cross-check Hermes output against the Node reference and write
 *     tools/mobile-spikes/out/hermes-ed25519-report.json.
 *
 * Bootstrap (git-ignored temp workspace, never touches the repo package.json):
 *   cd .tmp/mobile-spikes
 *   npm install @noble/ed25519@3 @noble/hashes@2 esbuild@0.25
 *   node node_modules/esbuild/install.js
 *   mkdir hermes && curl -L -o hermes/hermes-cli-windows.tar.gz \
 *     https://github.com/facebook/hermes/releases/download/v0.13.0/hermes-cli-windows.tar.gz
 *   tar -xzf hermes/hermes-cli-windows.tar.gz -C hermes
 *   npm pack hermes-compiler@260318099.0.4 && mkdir hermes-compiler-extract && \
 *     tar -xzf hermes-compiler-260318099.0.4.tgz -C hermes-compiler-extract
 *
 * Run from repo root:
 *   node tools/mobile-spikes/hermes/run-hermes-spike.mjs
 * Exit 0 = all checks PASS.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const TMP = process.env.SPIKES_TMP || path.join(REPO_ROOT, '.tmp', 'mobile-spikes');
const OUT_DIR = path.join(REPO_ROOT, 'tools', 'mobile-spikes', 'out');
const OUT_FILE = path.join(OUT_DIR, 'hermes-ed25519-report.json');
const BUILD_DIR = path.join(TMP, 'hermes-build');

const HERMES = process.env.HERMES_BIN || path.join(TMP, 'hermes', 'hermes.exe');
const HERMESC =
  process.env.HERMESC_BIN ||
  path.join(TMP, 'hermes-compiler-extract', 'package', 'hermesc', 'win64-bin', 'hermesc.exe');
const ENTRY_SOURCE = path.join(HERE, 'hermes-ed25519-entry.mjs');

function fail(message) {
  console.error('[FAIL] ' + message);
  process.exit(2);
}

// ---------------------------------------------------------------- inputs
if (!fs.existsSync(HERMES)) fail('missing Hermes CLI: ' + HERMES + '\n  see bootstrap in the file header');
if (!fs.existsSync(HERMESC)) fail('missing RN 0.88 hermesc: ' + HERMESC + '\n  see bootstrap in the file header');
if (!fs.existsSync(path.join(TMP, 'node_modules', '@noble', 'ed25519'))) {
  fail('missing @noble/ed25519 in ' + TMP + ' (npm install @noble/ed25519@3 there)');
}
if (!fs.existsSync(path.join(TMP, 'node_modules', 'esbuild'))) {
  fail('missing esbuild in ' + TMP + ' (npm install esbuild@0.25 there)');
}
const requireFromTmp = createRequire(path.join(TMP, 'package.json'));

// ------------------------------------------------------------ Node fixture
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const b64url = (buffer) => Buffer.from(buffer).toString('base64url');

function ed25519FromRawSeed(seedHex) {
  const seed = Buffer.from(seedHex, 'hex');
  if (seed.length !== 32) throw new Error('seed must be 32 bytes');
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = crypto.createPublicKey(privateKey);
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const rawPublic = spki.subarray(spki.length - 32);
  const sign = (text) => crypto.sign(null, Buffer.from(text, 'utf8'), privateKey);
  return { privateKey, publicKey, rawPublic, sign };
}

const seeds = {
  device: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
  host: 'f0e0d0c0b0a090807060504030201000ffeeddccbbaa99887766554433221100',
};
const device = ed25519FromRawSeed(seeds.device);
const host = ed25519FromRawSeed(seeds.host);
const devicePubKeyB64url = b64url(device.rawPublic);
const hostPubKeyB64url = b64url(host.rawPublic);
const sha256Hex = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const deviceId = 'd_' + sha256Hex(device.rawPublic).slice(0, 32);
const hostId = 'h_' + sha256Hex(host.rawPublic).slice(0, 32);

const nonceB64url = b64url(Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex'));
const pairCode = 'K7Q2-M4XZ';
const bindingId = 'b_' + '0123456789abcdef0123456789abcdef';
const authEpoch = 1;
const transportKind = 'tailnet';
const tlsFp = b64url(crypto.createHash('sha256').update('lab-tls-spki').digest());

const pairClaimContext = 'DSHMOBILE-PAIR-CLAIM-V2\n' + pairCode + '\n' + hostId + '\n' + deviceId;
const authContext =
  'DSHMOBILE-AUTH-V2\n' + nonceB64url + '\n' + hostId + '\n' + deviceId + '\n' + bindingId + '\n' + String(authEpoch);
const hostProofContext = 'DSHMOBILE-HOST-PROOF-V2\n' + nonceB64url + '\n' + hostId + '\n' + transportKind;
const certBody = {
  v: 'mobile/v2',
  kind: 'binding-certificate',
  hostId,
  hostName: '书房 PC',
  hostPubKey: hostPubKeyB64url,
  deviceId,
  devicePubKey: devicePubKeyB64url,
  bindingId,
  role: 'operator',
  authEpoch,
  tlsFp,
  issuedAt: 1760000000000,
  expiresAt: 1775520000000,
};
const certBodyJson = JSON.stringify(certBody); // fixed insertion order, no whitespace (protocol §3.2.2)
const certContext = 'DSHMOBILE-CERT-V2\n' + certBodyJson;

const fixture = {
  seeds,
  devicePubKeyB64url,
  deviceId,
  hostPubKeyB64url,
  hostId,
  nonceB64url,
  pairCode,
  bindingId,
  authEpoch,
  transportKind,
  hostProofSigB64url: b64url(host.sign(hostProofContext)),
  certificateSigB64url: b64url(host.sign(certContext)),
  certBodyJson,
  engineLabel: 'facebook/hermes hermes.exe (CLI, source execution)',
  expected: {
    pairClaimSig: b64url(device.sign(pairClaimContext)),
    helloAuthSig: b64url(device.sign(authContext)),
  },
};

// --------------------------------------------------------- bundle + execute
fs.mkdirSync(BUILD_DIR, { recursive: true });
fs.writeFileSync(
  path.join(BUILD_DIR, 'fixtures.generated.mjs'),
  '// generated by run-hermes-spike.mjs — do not edit\n' +
    'export const fixture = ' +
    JSON.stringify(fixture, null, 2) +
    ';\n'
);
const entryCopy = path.join(BUILD_DIR, 'entry.mjs');
fs.copyFileSync(ENTRY_SOURCE, entryCopy);
const bundlePath = path.join(BUILD_DIR, 'ed25519-hermes.bundle.js');
const esbuild = requireFromTmp('esbuild');
// es2016 bundle: this older Hermes CLI accepts ES6 classes only with
// -Xes6-class=true and has no async-arrow parser, so async/await is lowered to
// generators (Hermes supports generators); the same bundle is compiled by the
// exact RN 0.88 / Expo SDK 58 hermesc below.
esbuild.buildSync({
  entryPoints: [entryCopy],
  outfile: bundlePath,
  bundle: true,
  format: 'iife',
  platform: 'neutral',
  target: 'es2016',
  absWorkingDir: TMP,
  logLevel: 'silent',
});
const bundleBytes = fs.statSync(bundlePath).size;
const bundleSha256 = crypto.createHash('sha256').update(fs.readFileSync(bundlePath)).digest('hex');

function runVersion(binary, args) {
  const result = spawnSync(binary, args, { encoding: 'utf8', timeout: 60000 });
  return { status: result.status, stdout: (result.stdout || '').trim(), stderr: (result.stderr || '').trim() };
}

const hermesVersion = runVersion(HERMES, ['-version']);
const hermescVersion = runVersion(HERMESC, ['-version']);
const run = spawnSync(HERMES, ['-Xes6-class=true', bundlePath], { encoding: 'utf8', timeout: 180000 });
const stdout = run.stdout || '';
const stderr = run.stderr || '';
const marker = /__SPIKE_JSON__([\s\S]*?)__END__/.exec(stdout);
if (!marker) {
  console.error('[FAIL] Hermes produced no report marker');
  console.error('stdout:\n' + stdout.slice(0, 4000));
  console.error('stderr:\n' + stderr.slice(0, 4000));
  process.exit(1);
}
let hermesReport;
try {
  hermesReport = JSON.parse(marker[1]);
} catch (error) {
  fail('cannot parse Hermes report JSON: ' + error.message);
}

// -------------------------------------------------- RN 0.88 hermesc compile
const hbcPath = path.join(BUILD_DIR, 'ed25519-hermes.hbc');
const compile = spawnSync(HERMESC, ['-emit-binary', '-out', hbcPath, bundlePath], { encoding: 'utf8', timeout: 180000 });
const compileOk = compile.status === 0 && fs.existsSync(hbcPath);
const hbc = compileOk
  ? { bytes: fs.statSync(hbcPath).size, sha256: crypto.createHash('sha256').update(fs.readFileSync(hbcPath)).digest('hex') }
  : null;

// -------------------------------------------------------------- cross-check
const verifications = [];
const expect = (id, passed, detail) => {
  verifications.push({ id, passed: Boolean(passed), detail });
  console.log((passed ? '[PASS] ' : '[FAIL] ') + id + (detail === undefined ? '' : ' — ' + JSON.stringify(detail).slice(0, 280)));
};

const outputs = hermesReport.meta?.outputs || {};
expect('hermes.exit0', run.status === 0, { status: run.status });
expect('hermes.reportVerdict', hermesReport.verdict === 'PASS', { failed: hermesReport.failedChecks || [] });
expect(
  'hermes.engineHasNoWebCrypto',
  hermesReport.checks?.['engine.noWebCrypto']?.passed === true,
  hermesReport.checks?.['engine.noWebCrypto']
);
expect(
  'hermes.pairClaimMatchesNode',
  outputs.pairClaimSig === fixture.expected.pairClaimSig && hermesReport.checks?.['protocol.pairClaim.verify']?.passed === true,
  { hermes: outputs.pairClaimSig, node: fixture.expected.pairClaimSig }
);
expect(
  'hermes.helloAuthMatchesNode',
  outputs.helloAuthSig === fixture.expected.helloAuthSig && hermesReport.checks?.['protocol.helloAuth.verify']?.passed === true,
  { hermes: outputs.helloAuthSig, node: fixture.expected.helloAuthSig }
);
expect(
  'hermes.hostProofAndCertificateVerify',
  hermesReport.checks?.['protocol.hostProof.verify']?.passed === true &&
    hermesReport.checks?.['protocol.bindingCertificate.verify']?.passed === true,
  {
    hostProof: hermesReport.checks?.['protocol.hostProof.verify'],
    certificate: hermesReport.checks?.['protocol.bindingCertificate.verify'],
  }
);
expect(
  'hermes.rfc8032Vector',
  ['rfc8032.test1.publicKey', 'rfc8032.test1.signature', 'rfc8032.test1.verify'].every(
    (id) => hermesReport.checks?.[id]?.passed === true
  ),
  { signature: hermesReport.checks?.['rfc8032.test1.signature'] }
);
expect(
  'hermes.entropyAndSubtleAbsentAsExpected',
  hermesReport.checks?.['ed25519.randomSecretKeyRequiresNativeEntropy']?.passed === true &&
    hermesReport.checks?.['ed25519.asyncPathNeedsSubtleWiring']?.passed === true,
  {
    rng: hermesReport.checks?.['ed25519.randomSecretKeyRequiresNativeEntropy'],
    subtle: hermesReport.checks?.['ed25519.asyncPathNeedsSubtleWiring'],
  }
);
expect('hermesc.rn088.compile', compileOk, {
  status: compile.status,
  stderr: (compile.stderr || '').slice(0, 600),
  hbc,
});

const failed = verifications.filter((entry) => !entry.passed);
const report = {
  name: 'mobile-spikes/hermes/run-hermes-spike',
  startedAt: new Date().toISOString(),
  node: process.version,
  engines: {
    hermesRuntime: {
      path: path.relative(REPO_ROOT, HERMES),
      versionOutput: hermesVersion.stdout.split('\n').slice(0, 8),
      sourceUrl: 'https://github.com/facebook/hermes/releases/download/v0.13.0/hermes-cli-windows.tar.gz',
      note: 'official facebook/hermes Windows CLI. It is an older Hermes release than RN 0.88 Hermes v1; this spike proves the @noble JS surface works on a real Hermes runtime (no WebCrypto, no Node APIs), while the RN 0.88 hermesc compile below proves the same source passes the exact build compiler of Expo SDK 58.',
    },
    hermesCompiler: {
      path: path.relative(REPO_ROOT, HERMESC),
      versionOutput: hermescVersion.stdout.split('\n').slice(0, 8),
      npmPackage: 'hermes-compiler@260318099.0.4 (dependency of react-native@0.88.0, used by expo prebuild hermesCommand)',
    },
  },
  bundle: {
    path: path.relative(REPO_ROOT, bundlePath),
    bytes: bundleBytes,
    sha256: bundleSha256,
    target: 'es2016 (async lowered to generators for the old CLI; classes kept, RN 0.88 hermesc compiles it as well)',
  },
  fixture: {
    seeds: fixture.seeds,
    deviceId,
    hostId,
    nonceB64url,
    pairCode,
    bindingId,
    authEpoch,
    note: 'Fixed test-only seeds; Node/OpenSSL generated the reference/host signatures, Hermes/noble reproduced the device signatures byte-for-byte.',
  },
  hermesReport,
  verifications,
  verdict: failed.length === 0 ? 'PASS' : 'FAIL',
  failedVerifications: failed.map((entry) => entry.id),
  caveats: [
    'Runtime semantics were proven on the official Hermes CLI (older 0.12/0.13 release line) because RN 0.88 ships Hermes v1 only as an Android/iOS binary; that CLI also needs -Xes6-class=true and cannot parse async arrow functions, so the runtime bundle is es2016 (async lowered to generators). The RN 0.88 hermesc compiles the same bundle with no flags. The Hermes v1 runtime itself must still be exercised on-device (⏳ P2 emulator run).',
    'Bundle target is es2016 only: no optional chaining / no top-level await, matching conservative Hermes targets.',
    'Pinning/identity bytes work without WebCrypto; device-key generation entropy must come from a native module (or expo-crypto Crypto.getRandomValues), never from pure JS.',
  ],
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2) + '\n');
console.log(
  '=== SUMMARY === ' +
    JSON.stringify({
      verdict: report.verdict,
      pass: verifications.length - failed.length,
      fail: failed.length,
      hermesRuntime: hermesVersion.stdout.split('\n').find((line) => /Hermes release version/.test(line)) || null,
      hermesc: hermescVersion.stdout.split('\n').find((line) => /Hermes release version/.test(line)) || null,
      bundleBytes,
      report: path.relative(REPO_ROOT, OUT_FILE),
    })
);
process.exitCode = failed.length === 0 ? 0 : 1;
