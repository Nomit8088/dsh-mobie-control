import assert from "node:assert/strict";
import test from "node:test";
import { connectShared, fakeTransport, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

const caps = ["session/list", "session/history", "pending/list", "notification/subscribe"];
const approval = (pendingId, sessionId, extra = {}) => ({ kind: "approval", pendingId, sessionId, agentId: "agent",
  toolName: "read", answerable: true, createdAt: 100, ...extra });
const ended = (sessionId, seq, at) => ({ id: `result-${seq}`, kind: "session/turn-ended", sessionId,
  cursor: { hostBootId: "boot-host", seq }, seq, turn: 1, at, outcome: "succeeded", reason: "completed" });

async function setup(t, secondaryRpc) {
  const foreground = fixture({ shared: true });
  const secondary = fixture({ shared: true, identity: foreground.identity,
    hostId: `h_${"3".repeat(32)}`, socketUrl: "wss://second.fixture.ts.net/mobile/v3" });
  const foregroundTransport = fakeTransport(foreground, ({ method }) => {
    switch (method) {
      case "host/info": return ok({ caps });
      case "session/list": return ok({ items: [{ sessionId: "foreground", running: true }] });
      case "session/history": return ok(HISTORY);
      case "pending/list": return ok({ items: [] });
      case "notification/subscribe": return ok({ events: [], cursor: { hostBootId: "boot-host", seq: 0 }, reset: true });
      default: throw Error(method);
    }
  });
  const secondaryTransport = fakeTransport(secondary, secondaryRpc);
  const transport = { ...foregroundTransport, openSocket(url, pin, callbacks) {
    return (url === secondary.verifiedBinding.socketUrl ? secondaryTransport : foregroundTransport).openSocket(url, pin, callbacks);
  } };
  const findHost = ({ hostId }) => hostId === secondary.verifiedBinding.hostId ? secondary : foreground;
  const { store, account } = await connectShared(t, foreground, { transport, accountOptions: {
    binding: (input) => ok(findHost(input).verifiedBinding),
    activation: (input) => { const host = findHost(input); return ok({ signedLease: host.leaseEnvelope, lease: host.leasePayload }); },
  } });
  const options = { hostId: secondary.verifiedBinding.hostId, registrationId: foreground.registrationId };
  return { store, account, options, foregroundTransport, secondaryTransport, foreground };
}

test("overview uses a second authenticated host without adopting its scope or changing the open conversation", async (t) => {
  const methods = [];
  const { store, account, options, foregroundTransport, secondaryTransport, foreground } = await setup(t, ({ method }) => {
    methods.push(method);
    if (method === "host/info") return ok({ caps });
    if (method === "session/list") return ok({ items: [{ sessionId: "visible", running: true }, { sessionId: "idle", running: false }] });
    assert.equal(method, "pending/list");
    const allowed = approval("p1", "visible");
    return ok({ items: [allowed, allowed, approval("p2", "hidden"), approval("p3", "idle", { answerable: false }),
      approval("p4", "visible", { expiresAt: 101 })] });
  });
  await store.openHistory("foreground");
  const view = store.getSnapshot();
  const generation = account.currentGeneration();
  const scope = account.getScope();
  const result = await store.readHostOverview({ ...options, signal: new AbortController().signal });
  assert.equal(result.running, 1);
  assert.equal(result.pending, 1);
  assert.ok(result.checkedAt > 0);
  assert.deepEqual(methods, ["host/info", "session/list", "pending/list"]);
  assert.equal(account.getScope(), scope);
  assert.equal(account.currentGeneration(), generation);
  assert.equal(account.calls.filter((method) => method === "acceptScope").length, 1);
  assert.equal(store.getSnapshot(), view);
  assert.equal(foregroundTransport.sockets[0].closed, false);
  assert.equal(secondaryTransport.sockets[0].closed, true);

  const current = await store.readHostOverview({ hostId: foreground.verifiedBinding.hostId, registrationId: foreground.registrationId,
    signal: new AbortController().signal });
  assert.equal(current.running, 1);
  assert.equal(foregroundTransport.sockets.length, 1);
});

test("overview cancellation closes only the auxiliary connection and drops its late results", async (t) => {
  let listRequested;
  const start = new Promise((resolve) => { listRequested = resolve; });
  let finishList;
  const list = new Promise((resolve) => { finishList = resolve; });
  const { store, options, foregroundTransport, secondaryTransport } = await setup(t, ({ method }) => {
    if (method === "host/info") return ok({ caps });
    if (method === "session/list") { listRequested(); return list; }
    return ok({ items: [] });
  });
  const controller = new AbortController();
  const pending = store.readHostOverview({ ...options, signal: controller.signal });
  await start;
  controller.abort();
  await assert.rejects(pending, { code: "authority/unavailable" });
  finishList(ok({ items: [{ sessionId: "stale", running: true }] }));
  assert.equal(secondaryTransport.sockets[0].closed, true);
  assert.equal(foregroundTransport.sockets[0].closed, false);
  assert.deepEqual(store.getSnapshot().sessions.map(({ sessionId }) => sessionId), ["foreground"]);
});

test("observed turn ends reach the current home even without a native notification runtime", async (t) => {
  const { store, foregroundTransport, foreground } = await setup(t, () => { throw Error("unexpected secondary RPC"); });
  await store.subscribeNotifications();
  const push = foregroundTransport.sockets[0].push;
  push({ t: "notification/event", event: ended("hidden", 1, foreground.now) });
  push({ t: "notification/event", event: ended("foreground", 2, foreground.now) });
  push({ t: "notification/event", event: ended("foreground", 3, foreground.now + 1) });
  assert.deepEqual(store.getSnapshot().recentTurns.map(({ id }) => id), ["result-3"]);
  store.disconnect();
  assert.deepEqual(store.getSnapshot().recentTurns, []);
});
