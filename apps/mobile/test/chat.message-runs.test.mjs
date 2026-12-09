import assert from "node:assert/strict";
import test from "node:test";

import { messageRunEdges } from "../src/chat/message-runs.ts";

test("assistant replies separated only by tools share one sender line and one action row", () => {
  // Chronological: user, assistant, tool, assistant, user, assistant
  const roles = ["user", "assistant", "inside", "assistant", "user", "assistant"];
  const edges = roles.map((_, index) => messageRunEdges(roles, index, false));
  assert.deepEqual(edges[1], { first: true, last: false });
  assert.deepEqual(edges[3], { first: false, last: true });
  assert.deepEqual(edges[5], { first: true, last: true });
});

test("inverted lists read the newest row first", () => {
  const roles = ["assistant", "inside", "assistant", "user"];
  assert.deepEqual(messageRunEdges(roles, 0, true), { first: false, last: true });
  assert.deepEqual(messageRunEdges(roles, 2, true), { first: true, last: false });
});

test("date separators and non-assistant rows always break or stay neutral", () => {
  const roles = ["assistant", "break", "assistant"];
  assert.deepEqual(messageRunEdges(roles, 0, false), { first: true, last: true });
  assert.deepEqual(messageRunEdges(roles, 2, false), { first: true, last: true });
  assert.deepEqual(messageRunEdges(["user", "inside"], 0, false), { first: true, last: true });
});
