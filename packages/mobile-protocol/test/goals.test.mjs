import test from "node:test";
import assert from "node:assert/strict";
import { parseSessionGoalUpdateArgs, GOAL_MAX_OBJECTIVE_CHARS } from "../src/goals.ts";
import { BRIDGE_CAPABILITIES, CAP_SESSION_GOAL_GET, CAP_SESSION_GOAL_UPDATE } from "../src/constants.ts";
import { ERROR_DEFINITIONS, FATAL_CODES } from "../src/errors.ts";
const request = action => ({ sessionId: "s1", ref: { id: "g1", revision: 1 }, action });

test("Goal read and management have separate optional capabilities", () => {
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_SESSION_GOAL_GET));
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_SESSION_GOAL_UPDATE));
  assert.equal(CAP_SESSION_GOAL_GET, "session/goal/get");
  assert.equal(CAP_SESSION_GOAL_UPDATE, "session/goal/update");
});

test("Goal mutations retain explicit CAS and accept only the human management verbs", () => {
  for (const action of [{ kind: "edit", objective: "新目标" }, { kind: "edit", maxGoalRounds: Number.MAX_SAFE_INTEGER }, { kind: "pause" }, { kind: "resume" }, { kind: "clear" }]) {
    assert.deepEqual(parseSessionGoalUpdateArgs(request(action)), request(action));
  }
  for (const action of [{ kind: "create", objective: "new" }, { kind: "complete" }, { kind: "block" }, { kind: "pause", objective: "ignored" }, { kind: "edit" }, { kind: "edit", objective: " " }, { kind: "edit", objective: "x".repeat(GOAL_MAX_OBJECTIVE_CHARS + 1) }, { kind: "edit", maxGoalRounds: 0 }, { kind: "edit", maxGoalRounds: 1.5 }, { kind: "edit", maxGoalRounds: Number.MAX_SAFE_INTEGER + 1 }, { kind: "edit", maxGoalRounds: "8" }]) {
    assert.throws(() => parseSessionGoalUpdateArgs(request(action)), error => error.code === "goal/invalid-params");
  }
  for (const bad of [null, {}, { ...request({ kind: "clear" }), ref: { id: "g1", revision: 0 } }, { ...request({ kind: "clear" }), ref: { id: "g1" } }, { ...request({ kind: "clear" }), sessionId: "" }, { ...request({ kind: "clear" }), ref: { id: "g1", revision: 1, unknown: true } }]) {
    assert.throws(() => parseSessionGoalUpdateArgs(bad), error => error.code === "goal/invalid-params");
  }
});

test("Goal domain refusals are wire-defined nonfatal and never automatically replayed", () => {
  for (const code of ["goal/unavailable", "goal/not-found", "goal/stale-revision", "goal/invalid-transition", "goal/invalid-params", "goal/operation-failed"]) {
    assert.ok(ERROR_DEFINITIONS[code]);
    assert.equal(ERROR_DEFINITIONS[code].retryable, false);
    assert.equal(FATAL_CODES.has(code), false);
  }
});
