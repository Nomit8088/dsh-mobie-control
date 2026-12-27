/**
 * Pending inbox queue mutation (protocol §5.13).
 *
 * Two contracts are asserted here, and both are about not promising the phone
 * something the Host cannot do:
 *  1. the `session/queue` capability appears ONLY when the Host's
 *     `sessionController` actually exposes `updateQueue`, and
 *  2. the bridge forwards exactly the validated action and maps the Host's own
 *     refusal codes through unchanged (with `itemId` details) instead of
 *     flattening them into a generic upstream error.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Bridge } from "../src/bridge.ts";
import { SessionService, mapUpstreamError } from "../src/sessions.ts";

const CAP = "session/queue";

/** Minimal controller that satisfies SessionService's structural contract. */
function controller(overrides = {}) {
  return {
    list: async () => ({ items: [] }),
    create: async () => ({ sessionId: "s1" }),
    rename: async () => ({ title: "t", seq: 1 }),
    fork: async () => ({ sessionId: "s2" }),
    prompt: async () => ({ accepted: true }),
    cancel: () => ({ accepted: true }),
    events: async () => ({ cursor: 0, records: [], hasMore: false }),
    follow: () => (async function* generate() {})(),
    projections: async () => null,
    resolveAgent: async () => ({ agent: {} }),
    ...overrides,
  };
}

// ------------------------------------------------------------ error mapping

test("host queue refusals keep their own codes and structured itemId", () => {
  for (const code of ["session/queue-item-not-found", "session/steer-unavailable"]) {
    const mapped = mapUpstreamError(Object.assign(new Error("host says no"), { code, details: { itemId: "m1" } }));
    assert.equal(mapped.code, code);
    assert.equal(mapped.retryable, false);
    // `itemId` is what lets the phone reconcile the exact optimistic row.
    assert.deepEqual(mapped.details, { itemId: "m1" });
  }
});

test("an unmapped session error still degrades to internal/upstream-error", () => {
  const mapped = mapUpstreamError(Object.assign(new Error("boom"), { code: "session/something-new" }));
  assert.equal(mapped.code, "internal/upstream-error");
  assert.match(mapped.message, /session\/something-new/);
});

// --------------------------------------------------------- service adapter

test("RC1 requires an explicit receipt for every inbox mutation and rechecks cancellation access", async () => {
  const service = new SessionService(controller({
    prompt: async () => ({}), cancel: () => ({ accepted: false }), updateQueue: async () => undefined,
  }), {});
  const input = { sessionId: "s1", requestId: "r1", mode: "queue", content: [{ type: "text", text: "once" }] };
  const missing = { code: "operation/unknown" };
  await Promise.all([
    assert.rejects(service.prompt(input), missing), assert.rejects(service.prompt(input), missing),
    assert.rejects(service.cancel(input), missing),
    assert.rejects(service.updateQueue({ sessionId: "s1", itemId: "m1", action: { kind: "remove" } }), missing),
  ]);
  let authorized = true;
  const revoked = new SessionService(controller({ cancel() { authorized = false; return { accepted: true }; } }), {});
  await assert.rejects(revoked.cancel(input, () => { if (!authorized) throw new Error("revoked"); }), /revoked/);
});

test("stopping preserves the queued send and subscription recovery never replays or resumes it", async () => {
  const calls = [];
  const service = new SessionService(controller({
    prompt: async ({ requestId }) => { calls.push(requestId); return { accepted: true }; },
    cancel() { calls.push("stop"); return { accepted: true }; },
    resumeQueue() { calls.push("resume"); },
    resolveAgent() { calls.push("activate"); },
    async *follow() {
      yield { type: "snapshot", header: { id: "s1" }, cursor: 0, records: [], projections: {}, hasMore: false };
    },
  }), {});
  const input = { sessionId: "s1", requestId: "r1", mode: "queue", content: [{ type: "text", text: "once" }] };
  const first = service.prompt(input);
  const duplicate = service.prompt(input);
  await assert.rejects(service.prompt({ ...input, content: [{ type: "text", text: "twice" }] }), { code: "session/request-id-conflict" });
  assert.deepEqual(await first, { accepted: true });
  assert.deepEqual(await duplicate, { accepted: true, duplicate: true });
  await service.cancel({ sessionId: "s1" });
  for (const id of ["first", "reconnected"]) {
    const result = await service.subscribe({ id, send: () => true }, { sessionId: "s1" });
    assert.equal(result.snapshot.projections.inbox, undefined);
    service.closeConnection(id);
  }
  assert.deepEqual(await service.prompt(input), { accepted: true, duplicate: true });
  assert.deepEqual(calls, ["r1", "stop"]);
});

test("the service delegates to the host verb and reports its receipt", async () => {
  const seen = [];
  const service = new SessionService(controller({
    updateQueue: async (request) => {
      seen.push(request);
      return { accepted: true };
    },
  }), {});
  assert.deepEqual(await service.updateQueue({ sessionId: "s1", itemId: "m1", action: { kind: "remove" } }), { accepted: true });
  assert.deepEqual(seen, [{ sessionId: "s1", itemId: "m1", action: { kind: "remove" } }]);
});

test("a host without updateQueue fails honestly instead of silently succeeding", async () => {
  const service = new SessionService(controller(), {});
  await assert.rejects(
    service.updateQueue({ sessionId: "s1", itemId: "m1", action: { kind: "remove" } }),
    (error) => error.code === "protocol/unknown-method",
  );
});

test("host refusals reach the caller as BridgeErrors, not raw throws", async () => {
  const service = new SessionService(controller({
    updateQueue: async () => {
      throw Object.assign(new Error("no longer pending"), { code: "session/queue-item-not-found", details: { itemId: "m9" } });
    },
  }), {});
  await assert.rejects(
    service.updateQueue({ sessionId: "s1", itemId: "m9", action: { kind: "steer" } }),
    (error) => error.code === "session/queue-item-not-found" && error.details?.itemId === "m9",
  );
});

// ------------------------------------------------------------- rpc dispatch

function rpcFixture({ updateQueue = true, negotiated = true } = {}) {
  const bridge = new Bridge({ get: () => undefined, sessionController: { ...(updateQueue ? { updateQueue: async () => ({ accepted: true }) } : {}) } }, {
    dataDir: ".tmp/unused-session-queue",
  });
  bridge.store = { current: { version: 3 } };
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) } };
  bridge.workspaces = { available: true, captureSessionEnvironment: async id => ({ identity: id }),
    environmentCurrent: (id, expected) => expected.identity === id };
  const calls = [];
  bridge.sessions = {
    updateQueue: async (args, authorize) => {
      authorize();
      calls.push(args);
      return { accepted: true };
    },
  };
  const connection = {
    negotiatedCapabilities: negotiated ? [CAP] : [],
    platformPrincipal: { accountId: "acc_1" }, platformAuthorization: { mode: "exclusive" },
    bindingId: "b1", deviceId: "d1", authEpoch: 1, capturePublicationGuard: () => () => {}, close: () => undefined,
  };
  const rpc = (method, args) => bridge.handleRequest(connection, { t: "req", id: "r1", method, args });
  return { bridge, calls, rpc };
}

test("session/queue/update is dispatched with the validated action", async () => {
  const { calls, rpc } = rpcFixture();
  assert.deepEqual((await rpc("session/queue/update", { sessionId: "s1", itemId: "m1", action: { kind: "remove" } })).value, { accepted: true });
  assert.deepEqual((await rpc("session/queue/update", { sessionId: "s1", itemId: "m1", action: { kind: "steer" } })).ok, true);
  assert.deepEqual(
    (await rpc("session/queue/update", { sessionId: "s1", itemId: "m1", action: { kind: "edit", content: [{ type: "text", text: "改一下" }] } })).ok,
    true,
  );
  assert.deepEqual(calls, [
    { sessionId: "s1", itemId: "m1", action: { kind: "remove" } },
    { sessionId: "s1", itemId: "m1", action: { kind: "steer" } },
    { sessionId: "s1", itemId: "m1", action: { kind: "edit", content: [{ type: "text", text: "改一下" }] } },
  ]);
});

test("a changed execution environment blocks queue mutation before the host call", async () => {
  const { bridge, calls, rpc } = rpcFixture();
  bridge.workspaces.environmentCurrent = () => false;
  const result = await rpc("session/queue/update", { sessionId: "s1", itemId: "m1", action: { kind: "steer" } });
  assert.equal(result.error.code, "permission/denied");
  assert.deepEqual(calls, []);
});

test("queue mutation requires both negotiation and a still-available controller", async () => {
  for (const options of [{ negotiated: false }, { updateQueue: false }]) {
    const { rpc, calls } = rpcFixture(options);
    const result = await rpc("session/queue/update", { sessionId: "s1", itemId: "m1", action: { kind: "remove" } });
    assert.equal(result.error?.code, "protocol/unsupported-capability");
    assert.deepEqual(calls, []);
  }
});

test("malformed queue actions are refused before the host sees them", async () => {
  const { calls, rpc } = rpcFixture();
  const bad = [
    // Missing identity.
    { itemId: "m1", action: { kind: "remove" } },
    { sessionId: "s1", action: { kind: "remove" } },
    { sessionId: "s1", itemId: "", action: { kind: "remove" } },
    // Unknown / absent action.
    { sessionId: "s1", itemId: "m1" },
    { sessionId: "s1", itemId: "m1", action: {} },
    { sessionId: "s1", itemId: "m1", action: { kind: "clear-all" } },
    { sessionId: "s1", itemId: "m1", action: "remove" },
    // Edits must be non-empty text only.
    { sessionId: "s1", itemId: "m1", action: { kind: "edit" } },
    { sessionId: "s1", itemId: "m1", action: { kind: "edit", content: [] } },
    { sessionId: "s1", itemId: "m1", action: { kind: "edit", content: [{ type: "image", attachmentId: "att_aaaaaaaa" }] } },
    { sessionId: "s1", itemId: "m1", action: { kind: "edit", content: [{ type: "text", text: "   " }] } },
    { sessionId: "s1", itemId: "m1", action: { kind: "edit", content: [{ type: "text", text: "ok" }, { type: "file" }] } },
  ];
  for (const args of bad) {
    const response = await rpc("session/queue/update", args);
    assert.equal(response.ok, false, JSON.stringify(args));
    assert.equal(response.error.code, "protocol/args-invalid", JSON.stringify(args));
  }
  assert.deepEqual(calls, []);
});

test("the capability is advertised only when the host exposes the verb", () => {
  assert.equal(rpcFixture({ updateQueue: true }).bridge.capabilities().includes(CAP), true);
  // No `updateQueue` on the controller, so no bit and no dead button.
  assert.equal(rpcFixture({ updateQueue: false }).bridge.capabilities().includes(CAP), false);
  // A bridge built with no controller at all must not crash the capability scan.
  const bare = new Bridge({ get: () => undefined }, { dataDir: ".tmp/unused-session-queue-bare" });
  assert.equal(bare.capabilities().includes(CAP), false);
});
