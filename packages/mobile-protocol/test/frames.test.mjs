/**
 * Device tool channel frames (§5.12) and the error-code namespaces they use.
 *
 * These tests exist because the whole `file/*` + `device/*` surface shipped
 * with ZERO protocol-level coverage: the frames and the 20-odd error codes were
 * added by hand and only exercised indirectly through bridge/app tests, which
 * is exactly how a frame whose inbound parser disagrees with its outbound
 * constructor reaches a release. Everything here is a wire contract, so it is
 * asserted on the encoded JSON, not on the TypeScript types.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BRIDGE_CAPABILITIES,
  CAP_DEVICE,
  CAP_FILE,
  DEVICE_TOOL_RESULT_MAX_BYTES,
  MAX_INBOUND_FRAME_BYTES,
} from '../src/constants.ts';
import { ERROR_DEFINITIONS, FATAL_CODES } from '../src/errors.ts';
import {
  encodeFrame,
  frameByteLength,
  makeDeviceToolCall,
  makeDeviceToolCancel,
  parseInboundFrame,
} from '../src/frames.ts';

test('device/tool/call round-trips through the wire', () => {
  const frame = makeDeviceToolCall({
    id: 'h_abc123',
    args: { callId: 'dc_1', tool: 'fs.read', scope: 'fs.read:/DCIM', args: { path: '/DCIM/a.jpg', offset: 0 }, deadlineMs: 30_000 },
  });
  assert.equal(frame.t, 'req');
  assert.equal(frame.method, 'device/tool/call');
  const parsed = parseInboundFrame(encodeFrame(frame));
  assert.deepEqual(parsed, frame);
});

test('device/tool/cancel round-trips through the wire', () => {
  const frame = makeDeviceToolCancel({ id: 'h_cancel1', args: { callId: 'dc_1', reason: 'deadline' } });
  assert.equal(frame.method, 'device/tool/cancel');
  assert.deepEqual(parseInboundFrame(encodeFrame(frame)), frame);
});

test('the phone reply to a reverse request parses in both outcomes', () => {
  assert.deepEqual(parseInboundFrame(JSON.stringify({ t: 'res', id: 'h_1', ok: true })), { t: 'res', id: 'h_1', ok: true });
  const failure = parseInboundFrame(
    JSON.stringify({ t: 'res', id: 'h_1', ok: false, error: { code: 'device/scope-not-granted', message: 'nope', retryable: false } }),
  );
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, 'device/scope-not-granted');
});

test('a res frame without a boolean ok is rejected', () => {
  assert.throws(() => parseInboundFrame(JSON.stringify({ t: 'res', id: 'h_1' })), /res\.ok must be a boolean/);
  assert.throws(() => parseInboundFrame(JSON.stringify({ t: 'res', id: 'h_1', ok: 'yes' })), /res\.ok must be a boolean/);
});

test('request ids must match the shared id pattern', () => {
  for (const bad of ['', 'has space', 'x'.repeat(65), 'semi;colon']) {
    assert.throws(() => parseInboundFrame(JSON.stringify({ t: 'res', id: bad, ok: true })), /invalid request id|non-empty string/, bad);
  }
});

test('device/tool/result carries a value on success and an error on failure', () => {
  const ok = parseInboundFrame(JSON.stringify({ t: 'device/tool/result', callId: 'dc_1', ok: true, value: { ok: true, bytes: 3 }, durationMs: 12 }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, { ok: true, bytes: 3 });
  assert.equal(ok.durationMs, 12);

  const failed = parseInboundFrame(
    JSON.stringify({ t: 'device/tool/result', callId: 'dc_1', ok: false, error: { code: 'device/user-rejected', message: 'no', retryable: false } }),
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'device/user-rejected');
});

test('a failed device/tool/result must explain itself', () => {
  assert.throws(
    () => parseInboundFrame(JSON.stringify({ t: 'device/tool/result', callId: 'dc_1', ok: false })),
    /failed result must carry error/,
  );
});

test('device/tool/result rejects a non-integer duration', () => {
  assert.throws(
    () => parseInboundFrame(JSON.stringify({ t: 'device/tool/result', callId: 'dc_1', ok: true, durationMs: 1.5 })),
    /durationMs must be a safe integer/,
  );
});

test('device/tool/progress parses and requires an integer seq', () => {
  const frame = parseInboundFrame(JSON.stringify({ t: 'device/tool/progress', callId: 'dc_1', seq: 3, phase: 'read', done: 10, total: 40 }));
  assert.deepEqual(frame, { t: 'device/tool/progress', callId: 'dc_1', seq: 3, phase: 'read', done: 10, total: 40 });
  assert.throws(() => parseInboundFrame(JSON.stringify({ t: 'device/tool/progress', callId: 'dc_1', seq: '3' })), /seq must be a safe integer/);
});

test('an oversized inbound frame is refused before parsing', () => {
  const padding = 'x'.repeat(MAX_INBOUND_FRAME_BYTES + 1);
  assert.throws(() => parseInboundFrame(JSON.stringify({ t: 'ping', at: 1, padding })), /frame exceeds limit/);
});

test('every file/* and device/* code is wire-defined and never fatal', () => {
  const fileCodes = Object.keys(ERROR_DEFINITIONS).filter((code) => code.startsWith('file/'));
  const deviceCodes = Object.keys(ERROR_DEFINITIONS).filter((code) => code.startsWith('device/'));
  // Exact counts on purpose: adding or removing a code is a wire-contract change
  // and must be a deliberate edit to this test.
  assert.equal(fileCodes.length, 10, fileCodes.join(', '));
  // Legacy device tools (14) plus the 15 task/permission/observation errors
  // introduced by device-control/v2; their behavior is covered in device-control.test.mjs.
  assert.equal(deviceCodes.length, 29, deviceCodes.join(', '));
  for (const code of [...fileCodes, ...deviceCodes]) {
    assert.ok(ERROR_DEFINITIONS[code].message.length > 0, code);
    // A phone disconnection must never be caused by a phone-side operation.
    assert.equal(FATAL_CODES.has(code), false, `${code} must not end the connection`);
  }
});

test('codes with no emitter stay deleted', () => {
  // `file/outside-workspace` is unreachable (D5 addresses deliverables by
  // {seq,index}; no method takes a path) and `file/revoked` was never emitted
  // (an in-flight read is not interrupted by revocation). Removing them from the
  // contract is the fix; this keeps them from creeping back without an emitter.
  assert.equal(ERROR_DEFINITIONS['file/outside-workspace'], undefined);
  assert.equal(ERROR_DEFINITIONS['file/revoked'], undefined);
});

test('the file and device capabilities are advertised', () => {
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_FILE));
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_DEVICE));
});

test('the device payload budget fits one inbound frame after base64', () => {
  // The budget is RAW bytes, but the wire carries them base64-expanded inside a
  // device/tool/result frame. Assert the real encoded frame rather than an
  // estimate: 180 KiB raw expands to 245,760 characters, and the remaining
  // ~16 KiB must absorb the JSON envelope.
  const raw = Buffer.alloc(DEVICE_TOOL_RESULT_MAX_BYTES, 7);
  const frame = {
    t: 'device/tool/result',
    callId: 'dc_1bcdef2x9z',
    ok: true,
    durationMs: 1234,
    value: { ok: true, path: '/DCIM/photo.jpg', data: raw.toString('base64'), bytes: raw.length, eof: true, kind: 'binary' },
  };
  const bytes = frameByteLength(encodeFrame(frame));
  assert.ok(bytes < MAX_INBOUND_FRAME_BYTES, `${bytes} must stay under ${MAX_INBOUND_FRAME_BYTES}`);
  assert.ok(MAX_INBOUND_FRAME_BYTES - bytes >= 8 * 1024, `envelope headroom after ${bytes} bytes`);
});
