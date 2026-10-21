/**
 * Standard-base64 helpers used by the attachment chunk protocol (§5.10).
 * They must round-trip every residual length and reject malformed text instead
 * of silently decoding garbage on the bridge.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { base64Decode, base64Encode } from '../src/util.ts';
import { DEFAULT_LIMITS, BRIDGE_CAPABILITIES, CAP_ATTACHMENT } from '../src/constants.ts';
import { ERROR_DEFINITIONS } from '../src/errors.ts';

test('base64 round-trips every residual length', () => {
  for (let length = 0; length <= 64; length += 1) {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) & 0xff);
    const encoded = base64Encode(bytes);
    assert.equal(encoded.length % 4, 0, `length ${length} must be padded`);
    assert.deepEqual([...base64Decode(encoded)], [...bytes], `length ${length}`);
  }
});

test('base64 matches Node Buffer for a large binary payload', () => {
  const bytes = Buffer.alloc(96 * 1024);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 131 + 7) & 0xff;
  const encoded = base64Encode(new Uint8Array(bytes));
  assert.equal(encoded, bytes.toString('base64'));
  assert.deepEqual(Buffer.from(base64Decode(encoded)), bytes);
});

test('base64Decode rejects malformed input', () => {
  for (const bad of ['A', 'AAA', '!!!!', 'AA=A', 'AA==AA', 'A A==', 'AB=C']) {
    assert.throws(() => base64Decode(bad), TypeError, bad);
  }
});

test('attachment limits and capability are exported consistently', () => {
  assert.ok(DEFAULT_LIMITS.attachmentChunkBytes > 0);
  assert.ok(DEFAULT_LIMITS.attachmentChunkBytes * 2 < 256 * 1024, 'base64 chunk must fit inbound frame');
  assert.ok(DEFAULT_LIMITS.attachmentMaxBytes > 0);
  assert.ok(DEFAULT_LIMITS.attachmentMaxCount > 0);
  assert.ok(DEFAULT_LIMITS.attachmentTtlMs > 0);
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_ATTACHMENT));
});

test('attachment error codes are wire-defined and non-retryable', () => {
  for (const code of [
    'attachment/not-found',
    'attachment/expired',
    'attachment/too-large',
    'attachment/conflict',
    'attachment/invalid-chunk',
    'attachment/unavailable',
  ]) {
    assert.ok(ERROR_DEFINITIONS[code], code);
    assert.equal(ERROR_DEFINITIONS[code].retryable, false, code);
  }
});
