/**
 * Close-code decision table (docs/shared/protocol.md §2.8/§8.6), client error model and
 * reconnect backoff bounds.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { computeBackoffDelay } from "../src/protocol/app-client.ts";
import {
  ClientProtocolError,
  isFatalClose,
  isRepairRequiredClose,
  isRetryableCloseCode,
  isRevokedClose,
} from "../src/protocol/errors.ts";

function close(code, wireError) {
  return { code, reason: "test", source: "server", ...(wireError === undefined ? {} : { wireError }) };
}

test("close codes: §2.8 reconnect decision table", () => {
  const retryable = [4004, 4006, 4008, 4009, 4010, 4011, 1006, 1011];
  const nonRetryable = [1000, 4001, 4002, 4003, 4005, 4007, 4013];
  for (const code of retryable) assert.equal(isRetryableCloseCode(code), true, "code " + String(code) + " should retry");
  for (const code of nonRetryable) assert.equal(isRetryableCloseCode(code), false, "code " + String(code) + " must not retry");
});

test("close codes: revoked/fatal/repair classification", () => {
  assert.equal(isRevokedClose(close(4001)), true);
  assert.equal(isRevokedClose(close(4003, { code: "auth/binding-revoked", message: "", retryable: false })), true);
  assert.equal(isRevokedClose(close(4009)), false);

  for (const code of [4002, 4005, 4007, 4013]) assert.equal(isFatalClose(close(code)), true, "fatal close " + String(code));
  assert.equal(isFatalClose(close(4009)), false);
  assert.equal(
    isFatalClose(close(4003, { code: "protocol/version-unsupported", message: "", retryable: false })),
    true,
  );

  for (const code of ["auth/bad-proof", "auth/unknown-binding", "auth/epoch-mismatch", "auth/certificate-expired", "auth/role-forbidden"]) {
    assert.equal(isRepairRequiredClose(close(4003, { code, message: "", retryable: false })), true, code);
  }
  assert.equal(isRepairRequiredClose(close(4009)), false);
});

test("errors: ClientProtocolError.fromWire keeps code/retryable/wire envelope", () => {
  const wire = { code: "session/agent-busy", message: "busy", retryable: false, traceId: "tr_1" };
  const error = ClientProtocolError.fromWire(wire);
  assert.equal(error.name, "ClientProtocolError");
  assert.equal(error.code, "session/agent-busy");
  assert.equal(error.retryable, false);
  assert.equal(error.wire, wire);
  assert.deepEqual(error.toWire(), wire);
});

test("backoff: exponential growth 500ms -> 10s with ±25% jitter and hard cap", () => {
  const min = 500;
  const max = 10_000;
  const lowRandom = () => 0;
  const highRandom = () => 1;
  // attempt 1 -> base 500 -> [375, 625]
  assert.equal(computeBackoffDelay(1, min, max, lowRandom), 375);
  assert.equal(computeBackoffDelay(1, min, max, highRandom), 625);
  // attempt 2 -> base 1000 -> [750, 1250]
  assert.equal(computeBackoffDelay(2, min, max, lowRandom), 750);
  // attempt 5 -> base 8000 -> [6000, 10000]
  assert.equal(computeBackoffDelay(5, min, max, highRandom), 10_000);
  // attempt 20 -> capped at 10000
  assert.equal(computeBackoffDelay(20, min, max, highRandom), 10_000);
  assert.ok(computeBackoffDelay(20, min, max, lowRandom) <= max);
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    const delay = computeBackoffDelay(attempt, min, max);
    assert.ok(delay >= 1 && delay <= max, "delay within bounds at attempt " + String(attempt));
  }
});
