/**
 * APK update manifest trust core (docs/shared/protocol.md §15).
 *
 * These are the cases that must NEVER regress on a remote-code-execution channel:
 * a wrong signature, a body edited after signing, a manifest for an older build,
 * an expired or not-yet-valid one, and an artifact path that would escape the
 * pinned gateway origin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  APK_UPDATE_FIELD_ORDER,
  UPDATE_MANIFEST_VERSION,
  UPDATE_SIGNING_PUBLIC_KEY,
  apkUpdateContext,
  serializeApkUpdateBody,
  signApkUpdate,
  verifyApkUpdate,
} from '../src/update.ts';
import { generateEd25519Identity } from '../src/sign.ts';
import { b64urlDecode } from '../src/util.ts';

function body(overrides = {}) {
  return {
    v: UPDATE_MANIFEST_VERSION,
    kind: 'apk-update',
    versionCode: 2,
    versionName: '0.2.0',
    fileUrl: '/v1/updates/apk/dsh-mobile-2.apk',
    sha256: 'a'.repeat(64),
    sizeBytes: 92_000_000,
    issuedAt: 1_760_000_000_000,
    expiresAt: 1_760_604_800_000,
    notes: 'fix',
    ...overrides,
  };
}

const identity = await generateEd25519Identity();
const pubKey = identity.publicKey;

async function signed(overrides = {}) {
  return signApkUpdate(identity, body(overrides));
}

const now = 1_760_300_000_000;
const current = { currentVersionCode: 1, now };

test('a valid, newer, unexpired manifest passes', async () => {
  const result = await verifyApkUpdate(pubKey, await signed(), current);
  assert.deepEqual(result, { ok: true });
});

test('canonical serialization is fixed-order and whitespace-free', () => {
  const text = serializeApkUpdateBody(body());
  assert.equal(text, JSON.stringify(Object.fromEntries(APK_UPDATE_FIELD_ORDER.map((f) => [f, body()[f]]))));
  // the signature input must be byte-stable: no insignificant whitespace anywhere
  assert.equal(text.includes('\n'), false);
  assert.equal(text.includes('  '), false);
  assert.equal(JSON.stringify(JSON.parse(text)), text, 'round-trips without change');
  // every protocol field, and only those, in order
  assert.deepEqual([...APK_UPDATE_FIELD_ORDER], Object.keys(JSON.parse(text)));
});

test('the signature context is prefixed and binds the canonical body', () => {
  const context = Buffer.from(apkUpdateContext(body())).toString('utf8');
  assert.ok(context.startsWith('DSHMOBILE-APK-UPDATE-V1\n'));
  assert.equal(context.slice('DSHMOBILE-APK-UPDATE-V1\n'.length), serializeApkUpdateBody(body()));
});

test('a body edited after signing fails the signature check', async () => {
  const manifest = await signed();
  // The classic attack: keep the signature, swap in a different artifact.
  const tampered = { ...manifest, fileUrl: '/v1/updates/apk/evil.apk' };
  const result = await verifyApkUpdate(pubKey, tampered, current);
  assert.deepEqual(result, { ok: false, reason: 'signature' });

  const biggerSize = { ...manifest, sizeBytes: manifest.sizeBytes + 1 };
  assert.equal((await verifyApkUpdate(pubKey, biggerSize, current)).reason, 'signature');
});

test('a manifest signed by a different key fails', async () => {
  const other = await generateEd25519Identity();
  const foreign = await signApkUpdate(other, body());
  assert.equal((await verifyApkUpdate(pubKey, foreign, current)).reason, 'signature');
});

test('a not-newer manifest is refused', async () => {
  // equal versionCode is "already up to date", lower is a downgrade attempt
  assert.equal((await verifyApkUpdate(pubKey, await signed({ versionCode: 1 }), current)).reason, 'not-newer');
  assert.equal((await verifyApkUpdate(pubKey, await signed({ versionCode: 0 }), current)).reason, 'not-newer');
  assert.equal((await verifyApkUpdate(pubKey, await signed({ versionCode: 2 }), current)).ok, true);
});

test('an expired manifest is refused', async () => {
  const manifest = await signed({ expiresAt: now - 1 });
  assert.equal((await verifyApkUpdate(pubKey, manifest, current)).reason, 'expired');
});

test('a not-yet-valid manifest is refused, with the same clock-skew grace as certs', async () => {
  const issuedAt = now + 10 * 60 * 1000;
  const manifest = await signed({ issuedAt, expiresAt: issuedAt + 60 * 60 * 1000 });
  assert.equal((await verifyApkUpdate(pubKey, manifest, current)).reason, 'not-yet-valid');

  // within the 5 minute grace the phone tolerates a fast clock
  const almost = now + 4 * 60 * 1000;
  const tolerated = await signed({ issuedAt: almost, expiresAt: almost + 60 * 60 * 1000 });
  assert.equal((await verifyApkUpdate(pubKey, tolerated, current)).ok, true);
});

test('malformed manifests are refused before anything is trusted', async () => {
  // Field-shape checks run BEFORE the signature check, so these are applied to an
  // already-signed manifest: that also proves a tampered feed is reported as
  // "malformed" rather than leaking a partial trust decision.
  const base = await signed();
  const bad = [
    { v: 'dshmobile/update-apk/v2' },                       // unknown version
    { kind: 'js-update' },                                  // wrong kind
    { sha256: 'nothex' },                                   // bad digest
    { sha256: 'A'.repeat(64) },                             // uppercase is not canonical lowercase hex
    { fileUrl: 'https://evil.example/apk' },                // absolute URL escapes the pinned origin
    { fileUrl: '//evil.example/apk' },                      // protocol-relative
    { fileUrl: 'v1/updates/apk/a.apk' },                    // not rooted
    { versionCode: 1.5 },                                   // not an integer
    { versionCode: -1 },                                    // negative
    { sizeBytes: Number.MAX_SAFE_INTEGER + 1 },             // unsafe integer
    { versionName: 42 },                                    // display field must still be a string
    { notes: null },                                        // notes is always present as a string
    { sig: { alg: 'Ed25519', sig: 'not base64url!!' } },    // undecodable signature
    { sig: { alg: 'ES256', sig: 'AAAA' } },                 // wrong algorithm
    { sig: 'AAAA' },                                        // signature envelope must be an object
  ];
  for (const override of bad) {
    const result = await verifyApkUpdate(pubKey, { ...base, ...override }, current);
    assert.equal(result.ok, false, `must refuse ${JSON.stringify(override)}`);
    assert.equal(result.reason, 'malformed', `expected malformed, got ${result.reason} for ${JSON.stringify(override)}`);
  }

  // expiresAt <= issuedAt is a SEMANTIC check that runs after the signature, so the
  // manifest must be signed that way to reach it.
  const degenerate = await signed({ issuedAt: 1_760_000_000_000, expiresAt: 1_760_000_000_000 });
  assert.equal((await verifyApkUpdate(pubKey, degenerate, current)).reason, 'malformed');
});

test('the pinned release key is a 32-byte base64url Ed25519 public key', () => {
  assert.match(UPDATE_SIGNING_PUBLIC_KEY, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(b64urlDecode(UPDATE_SIGNING_PUBLIC_KEY).length, 32);
});
