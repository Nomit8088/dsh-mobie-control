import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { parsePlatformCanonicalWire, parsePlatformSignedWire, platformCanonicalJson, platformSigningBytes, PLATFORM_MAX_SIGNED_BYTES } from '../src/index.ts';
const bytes = text => new TextEncoder().encode(text);
test('published public vector verifies independently and matches the built signing and wire interfaces', () => {
  const vector = JSON.parse(readFileSync(new URL('./platform-vector.json', import.meta.url), 'utf8'));
  const message = Buffer.from(vector.signingBytesBase64url, 'base64url');
  assert.equal(message.toString('utf8'), vector.canonicalUtf8);
  assert.equal(createHash('sha256').update(message).digest('hex'), '6f5ef113198f3d69dbf5802893c9577acd562cdc41dfff3bd4bceac555522e07');
  assert.equal(vector.signingBytesSha256, createHash('sha256').update(message).digest('hex'));
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(vector.publicKeyRawBase64url, 'base64url')]), format: 'der', type: 'spki' });
  assert.equal(verify(null, message, publicKey, Buffer.from(vector.signatureBase64url, 'base64url')), true);
  assert.equal(vector.signed.signature, vector.signatureBase64url);
  assert.deepEqual(Buffer.from(platformSigningBytes(vector.signed)), message);
  assert.deepEqual(parsePlatformSignedWire(bytes(platformCanonicalJson(vector.signed))), { ok: true, value: vector.signed });
});
test('wire decoder rejects duplicate members before any signature or authority decision', () => {
  assert.deepEqual(parsePlatformCanonicalWire(bytes('{"account":1,"host":2}')), { ok: true, value: { account: 1, host: 2 } });
  for (const source of ['{"account":1,"account":2}', '{"outer":{"a":1,"a":1}}', '{"a":1,"\\u0061":1}',
    '{"host":2,"account":1}', '{"account":1} ', '\ufeff{"account":1}', '{"account":1.0}', '{"account":-0}',
    '{"__proto__":{}}', '{"name":"\\ud800"}']) {
    assert.equal(parsePlatformCanonicalWire(bytes(source)).ok, false, source);
  }
  assert.equal(parsePlatformCanonicalWire(Uint8Array.from([0x22, 0xff, 0x22])).ok, false);
});
test('signed wire parsing stays bounded and does not accept an arbitrary canonical record as an envelope', () => {
  assert.deepEqual(parsePlatformCanonicalWire(new Uint8Array(PLATFORM_MAX_SIGNED_BYTES + 1)), { ok: false, error: 'request/too-large' });
  assert.equal(parsePlatformSignedWire(bytes('{"signature":"fake"}')).ok, false);
  assert.deepEqual(parsePlatformCanonicalWire(bytes('{"name":"手机 😀"}')), { ok: true, value: { name: '手机 😀' } });
});
