import test from "node:test";
import assert from "node:assert/strict";
import { changeModelRoute, needsLegacyConfirmation, stopLocalAssistant } from "../src/screens/local-assistant-control.ts";

const route = { source: "custom", protocol: "openai-chat", baseUrl: "https://models.example/v1", model: "vision-a", inputModalities: ["text", "image"] };

test("image declaration only persists for the exact selected route", () => {
  assert.deepEqual(changeModelRoute(route, { model: "vision-a" }).inputModalities, ["text", "image"]);
  for (const patch of [{ model: "other" }, { baseUrl: "https://other.example/v1" }, { protocol: "anthropic" }, { source: "account" }]) {
    assert.deepEqual(changeModelRoute(route, patch).inputModalities, ["text"]);
  }
  assert.deepEqual(route.inputModalities, ["text", "image"], "changing a draft must not mutate the persisted route");
});

test("policy-managed actions do not receive a second generic write confirmation", () => {
  assert.equal(needsLegacyConfirmation({ risk: "write", policyManaged: true }), false);
  assert.equal(needsLegacyConfirmation({ risk: "write" }), true);
  assert.equal(needsLegacyConfirmation({ risk: "read" }), false);
});

test("stop cancels a waiting logical task even after the model controller is gone", async () => {
  const calls = [];
  await stopLocalAssistant({ cancel: async (reason) => calls.push(reason) }, null);
  assert.deepEqual(calls, ["user_cancelled"]);
});

test("clear uses an explicit task cancellation reason and aborts any active model", async () => {
  const controller = new AbortController();
  const calls = [];
  await stopLocalAssistant({ cancel: async (reason) => calls.push(reason) }, controller, "conversation_cleared");
  assert.equal(controller.signal.aborted, true);
  assert.deepEqual(calls, ["conversation_cleared"]);
});

test("native/task stop failure is visible and does not imply rollback", async () => {
  const controller = new AbortController();
  await assert.rejects(() => stopLocalAssistant({ cancel: async () => { throw new Error("cannot settle native effect"); } }, controller), /cannot settle/);
  assert.equal(controller.signal.aborted, true);
});
