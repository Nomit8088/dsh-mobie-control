import assert from "node:assert/strict";
import test from "node:test";
import { CAP_PENDING_INTERACTION_KEY, CAP_SESSION_TIMELINE_OVERVIEW } from "@dsh-mobile/protocol";
import { activeHostOverview, pendingKey } from "../src/store/platform-business.ts";
import { connectExclusive, connectShared, fakeTransport, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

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
  assert.deepEqual(activeHostOverview(store.getSnapshot()).recentTurns.map(row => row.id), ["result-3"]);
  store.disconnect();
  assert.deepEqual(store.getSnapshot().recentTurns, []);
  assert.equal(activeHostOverview(store.getSnapshot()), undefined);
});

test("CET-031: cursor restart discards old pages, all 51 decisions and 21 runs survive, a shared host never reads Timeline", async t => {
  const sessions = Array.from({ length: 101 }, (_, i) => ({ sessionId: `s${i}`, running: i >= 80 }));
  const pending = Array.from({ length: 51 }, (_, i) => approval(`p${i}`, `s${i + 50}`, { interactionKey: `k${i}` }));
  const calls = [];
  let moved = false;
  const { store, options } = await setup(t, ({ method, args }) => {
    calls.push(method);
    if (method === "host/info") return ok({ caps: [...caps, "session/list/page", CAP_PENDING_INTERACTION_KEY, "session/timeline/get", CAP_SESSION_TIMELINE_OVERVIEW] });
    if (method === "pending/list") return ok({ items: [...pending, pending[0], approval("hidden", "old")] });
    assert.equal(method, "session/list/page");
    assert.equal(args.limit, 100);
    if (!moved && !args.cursor) return ok({ items: [{ sessionId: "old", running: true }], hasMore: true, total: 2, nextCursor: "stale" });
    if (args.cursor === "stale") {
      moved = true;
      return { ok: false, error: { code: "protocol/args-invalid", details: { restart: true } } };
    }
    if (!args.cursor) return ok({ items: sessions.slice(0, 100), hasMore: true, total: 101, nextCursor: "next" });
    assert.equal(args.cursor, "next");
    return ok({ items: sessions.slice(100), hasMore: false, total: 101 });
  });
  const request = { ...options, signal: new AbortController().signal };
  const result = await store.readHostOverview(request);
  assert.equal(result.running, 21);
  assert.equal(result.runningSessions.length, 21);
  assert.equal(result.pending, 51);
  assert.equal(result.pendingItems.length, 51);
  assert.equal(result.pendingItems.at(-1).interactionKey, "k50");
  assert.equal(result.pendingItems.some(row => row.sessionId === "old"), false);
  assert.equal(result.partial, true);
  assert.equal(await store.readHostTaskDetail({ ...request, sessionId: "s100" }), undefined);
  assert.equal(calls.filter(method => method === "session/list/page").length, 4);
  assert.equal(calls.some(method => method.startsWith("session/timeline")), false);
});

test("CET-031: a denied continuation never falls back to session/list or publishes the first page", async t => {
  const calls = [];
  const { store, options } = await setup(t, ({ method, args }) => {
    calls.push(method);
    if (method === "host/info") return ok({ caps: ["session/list", "session/list/page"] });
    if (method === "session/list/page" && !args.cursor) return ok({ items: [{ sessionId: "visible", running: true }], total: 2, hasMore: true, nextCursor: "next" });
    return { ok: false, error: { code: "permission/denied" } };
  });
  await assert.rejects(store.readHostOverview({ ...options, signal: new AbortController().signal }), { code: "permission/denied" });
  assert.deepEqual(calls, ["host/info", "session/list/page", "session/list/page"]);
});

test("CET-031: a changed account generation discards late results even on a still-live authenticated socket", async t => {
  const { store, options, account } = await setup(t, ({ method }) => {
    if (method === "host/info") return ok({ caps: ["session/list"] });
    account.bumpConnection();
    return ok({ items: [{ sessionId: "stale", running: true }] });
  });
  await assert.rejects(store.readHostOverview({ ...options, signal: new AbortController().signal }));
});

test("CET-031: exclusive summaries are bounded, original details verify the tree and ignore a retired leaf", async t => {
  const f = fixture({ shared: false });
  const request = { hostId: f.verifiedBinding.hostId, registrationId: f.registrationId, signal: new AbortController().signal };
  const sessions = Array.from({ length: 26 }, (_, i) => ({ sessionId: `s${i}`, running: i < 2 }));
  const tasks = [20, 20, 24, 16, 20, 900].map((timeShare, i) => ({ id: `task-${i}`, title: `步骤${i}`,
    description: "", done: [0, 1], timeShare, note: "", details: "", priority: null, parent: null,
    status: i === 5 ? "retired" : i < 3 ? "done" : "active", createdAt: 1, updatedAt: 2 }));
  const measurement = { sessionId: "s0", treeId: "tree", step: "步骤3", completed: 3, total: 5, status: "active", progressBps: 6400 };
  const calls = [];
  let enabled = true;
  let broken = false;
  const { store } = await connectExclusive(t, f, { rpc: ({ method, args }) => {
    calls.push(method);
    if (method === "host/info") return ok({ caps: [...caps, "session/timeline/get", CAP_SESSION_TIMELINE_OVERVIEW] });
    if (method === "session/list") return ok({ items: sessions });
    if (method === "pending/list") return ok({ items: [] });
    if (method === CAP_SESSION_TIMELINE_OVERVIEW) {
      assert.deepEqual(args.sessionIds, sessions.slice(0, 20).map(row => row.sessionId));
      return ok({ items: [measurement, { ...measurement, sessionId: broken ? "unexpected" : "s2", status: "paused" },
        { ...measurement, sessionId: "s3", status: "blocked" }] });
    }
    assert.equal(method, "session/timeline/get");
    return ok({ sessionId: "s0", enabled, activeTreeId: "tree", trees: [{ id: "tree", title: "目标", description: "", createdAt: 1, tasks }],
      annotations: [], reports: [], error: null });
  } });
  const result = await store.readHostOverview(request);
  assert.equal(calls.includes("session/timeline/get"), false);
  assert.equal(result.bindingId, f.bindingId);
  assert.equal(result.policyRevision, f.leasePayload.policyRevision);
  assert.equal(result.runningSessions[0].progressBps, 6400);
  assert.equal(result.runningSessions[1].progressBps, undefined);
  assert.equal(result.pausedSessions[0].sessionId, "s2");
  assert.equal(result.waitingSessions[0].status, "blocked");
  const target = { ...request, sessionId: "s0", expectedBindingId: result.bindingId, policyRevision: result.policyRevision };
  assert.deepEqual(await store.readHostTaskDetail(target), { ...measurement, hostId: request.hostId });
  assert.equal(await store.readHostTaskDetail({ ...target, treeId: "previous" }), undefined);
  await assert.rejects(store.readHostTaskDetail({ ...target, policyRevision: 1 }), { code: "authority/unavailable" });
  enabled = false;
  assert.equal(await store.readHostTaskDetail(target), undefined);
  broken = true;
  const invalid = await store.readHostOverview(request);
  assert.equal(invalid.runningSessions[0].progressBps, undefined);
  assert.equal(invalid.pausedSessions.length, 0);
});

test("CET-031: same pendingId in two sessions cannot cross focus, replay, or settle another decision", async t => {
  const f = fixture({ shared: true });
  const rows = [approval("p", "S", { interactionKey: "first", commandText: "private command" }), approval("p", "T", { interactionKey: "second" })];
  let writes = 0;
  const { store, transport } = await connectShared(t, f, { rpc: ({ method }) => {
    if (method === "host/info") return ok({ caps: [...caps, CAP_PENDING_INTERACTION_KEY] });
    if (method === "session/list") return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
    if (method === "session/history") return ok(HISTORY);
    if (method === "pending/list") return ok({ items: rows });
    if (method === "approval/respond") { writes++; return { ok: false, error: { code: "transport/request-timeout" } }; }
    throw Error(method);
  } });
  const request = { hostId: f.verifiedBinding.hostId, registrationId: f.registrationId, expectedBindingId: f.bindingId, policyRevision: f.leasePayload.policyRevision };
  const open = (sessionId, interactionKey, credentials) => store.openHostSession({ ...request, ...credentials, sessionId,
    pending: { kind: "approval", pendingId: "p", interactionKey } }, () => true);
  assert.deepEqual(await open("S", "first", { expectedBindingId: "stale" }), { ok: false });
  assert.deepEqual(await open("S", "first", { policyRevision: 4 }), { ok: false });
  assert.deepEqual(await open("S", "second"), { ok: true, pendingStatus: "unknown" });
  assert.equal(store.getSnapshot().pendingFocus, null);
  const before = activeHostOverview(store.getSnapshot());
  assert.equal(before.pending, 2);
  assert.doesNotMatch(JSON.stringify(before), /private command/);
  const push = transport.sockets[0].push;
  const close = { t: "interaction/closed", kind: "approval", pendingId: "p", reason: "settled", at: f.now };
  push(close);
  push({ ...close, sessionId: "S", interactionKey: "second" });
  assert.equal(store.getSnapshot().pending.length, 2);
  push({ ...close, sessionId: "S", interactionKey: "first" });
  assert.deepEqual(store.getSnapshot().pending.map(row => row.sessionId), ["T"]);
  assert.deepEqual(await open("S", "first"), { ok: true, pendingSettled: true });
  assert.deepEqual(await open("T", "second"), { ok: true });
  assert.equal(store.getSnapshot().pendingFocus.sessionId, "T");
  const answer = () => store.respondPending("T", "p", { kind: "approval", value: "allowed-once" });
  await assert.rejects(answer(), { code: "transport/request-timeout" });
  assert.equal(store.getSnapshot().pendingSettlements[pendingKey(rows[1])].status, "closed-unconfirmed");
  assert.equal(activeHostOverview(store.getSnapshot()).pendingItems[0].status, "check");
  store.disconnect();
  assert.deepEqual(await open("T", "second"), { ok: true, pendingStatus: "unknown" });
  await assert.rejects(answer(), { code: "interaction/unavailable" });
  assert.equal(writes, 1);
  transport.sockets.at(-1).push({ t: "session/access/revoked", sessionId: "T" });
  assert.equal(activeHostOverview(store.getSnapshot()).pendingItems.length, 0);
});

test("CET-031: unavailable, expired and read-only decisions never report success or reuse a failed refresh", async t => {
  const f = fixture({ shared: true });
  let decisions = ok({ items: [approval("a", "S", { expiresAt: f.now })] });
  let currentCaps = [...caps];
  let runningCount = 2;
  const { store } = await connectShared(t, f, { rpc: ({ method }) => {
    if (method === "host/info") return ok({ caps: [...currentCaps, "workspace/list"] });
    if (method === "workspace/list") return ok({ items: [{ workspaceId: "w", title: "工作区", sessionCount: 2, runningCount }] });
    if (method === "session/list") return ok({ items: [{ sessionId: "S" }] });
    if (method === "session/history") return ok(HISTORY);
    if (method === "pending/list") return decisions;
    throw Error(method);
  } });
  const open = () => store.openHostSession({ hostId: f.verifiedBinding.hostId, registrationId: f.registrationId,
    sessionId: "S", pending: { kind: "approval", pendingId: "a" } }, () => true);
  assert.equal(store.getSnapshot().workspaces[0].runningCount, 2);
  runningCount = undefined;
  assert.deepEqual(await open(), { ok: true, pendingStatus: "expired" });
  assert.equal(store.getSnapshot().workspaces[0].runningCount, undefined);
  decisions = ok({ items: [approval("a", "S", { answerable: false })] });
  assert.deepEqual(await open(), { ok: true, pendingStatus: "readonly" });
  decisions = ok({ items: [approval("a", "S")] });
  await store.refreshPending();
  decisions = { ok: false, error: { code: "permission/denied" } };
  assert.deepEqual(await open(), { ok: false });
  assert.equal(store.getSnapshot().pendingFocus, null);
  currentCaps = ["session/list", "session/history"];
  await store.loadCapabilities();
  assert.deepEqual(await open(), { ok: true, pendingStatus: "unavailable" });
  runningCount = -1;
  await assert.rejects(store.listSessions(), { code: "protocol/bad-frame" });
});
