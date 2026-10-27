/**
 * Pending inbox queue wire contract (protocol §5.13).
 *
 * The queue surface adds one method, one capability bit and two error codes. All
 * three are wire contracts, so they are asserted on the exported constants rather
 * than on TypeScript types: a code that is not in `ERROR_DEFINITIONS` reaches the
 * phone as an undefined retryability, and a bit missing from
 * `BRIDGE_CAPABILITIES` can never be gated.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { BRIDGE_CAPABILITIES, CAP_SESSION_QUEUE } from "../src/constants.ts";
import { ERROR_DEFINITIONS, FATAL_CODES } from "../src/errors.ts";

test("the queue capability bit is part of the advertised vocabulary", () => {
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_SESSION_QUEUE));
  assert.equal(CAP_SESSION_QUEUE, "session/queue");
});

test("the queue error codes are wire-defined and never end the connection", () => {
  for (const code of ["session/queue-item-not-found", "session/steer-unavailable"]) {
    const definition = ERROR_DEFINITIONS[code];
    assert.ok(definition !== undefined, code);
    assert.ok(definition.message.length > 0, code);
    // Both mean "the queue moved on", which is a normal reconcile — not a reason
    // to drop a mobile connection.
    assert.equal(definition.retryable, false, code);
    assert.equal(FATAL_CODES.has(code), false, code);
  }
});

test("the queue codes are a deliberate addition to the session namespace", () => {
  // A count assertion keeps a future rename or accidental removal visible, the
  // same way the file/device namespaces are pinned.
  const queueCodes = Object.keys(ERROR_DEFINITIONS).filter((code) => code.startsWith("session/queue-") || code === "session/steer-unavailable");
  assert.deepEqual(queueCodes.sort(), ["session/queue-item-not-found", "session/steer-unavailable"]);
});
