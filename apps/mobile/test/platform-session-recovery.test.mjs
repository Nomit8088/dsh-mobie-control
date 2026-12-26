import assert from "node:assert/strict";
import test from "node:test";
import { restoreCachedSelection } from "../src/store/platform-session-recovery.ts";

function fixture() {
  const state = { sessions: null, sessionId: null };
  const calls = [];
  const business = {
    getSnapshot: () => state,
    async loadCapabilities() { calls.push("capabilities"); },
    async listSessions() { calls.push("list"); state.sessions = [{ sessionId: "one" }]; },
    async refreshPending() { calls.push("pending"); },
    async subscribeNotifications() { calls.push("reminders"); },
    async openHistory(id, current) { state.sessionId = id; assert.equal(current(), true); calls.push(id); },
  };
  return { state, calls, business };
}

test("reopens the same cached session after the live directory is loaded", async () => {
  const { state, calls, business } = fixture();
  await restoreCachedSelection(business, "one", () => true);
  assert.deepEqual(calls, ["capabilities", "list", "pending", "reminders", "one"]);
  assert.equal(state.sessionId, "one");
});

test("closing a cached route while authorization is being refreshed prevents late session opens", async () => {
  const { calls, business } = fixture();
  let current = true;
  const pending = restoreCachedSelection(business, "one", () => current);
  current = false;
  await pending;
  assert.deepEqual(calls, ["capabilities"]);
});

test("a newer live selection wins when the old cached target finishes loading", async () => {
  const { state, calls, business } = fixture();
  const pending = restoreCachedSelection(business, "one", () => true);
  state.sessionId = "two";
  await pending;
  assert.deepEqual(calls, ["capabilities"]);
  assert.equal(state.sessionId, "two");
});

test("failed pending recovery and a slow notification subscription do not delay the transcript", async () => {
  const { business, calls } = fixture();
  const pending = Promise.withResolvers();
  business.refreshPending = async () => { throw new Error("temporarily offline"); };
  business.subscribeNotifications = () => pending.promise;
  await restoreCachedSelection(business, "one", () => true);
  assert.deepEqual(calls, ["capabilities", "list", "one"]);
  pending.resolve();
});
