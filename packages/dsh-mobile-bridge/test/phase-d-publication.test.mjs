import assert from "node:assert/strict";
import test from "node:test";
import { BridgeError, CAP_NOTIFICATION_SUBSCRIBE } from "@dsh-mobile/protocol";
import { FileService } from "../src/files.ts";
import { NotificationService } from "../src/notifications.ts";
import { PendingManager } from "../src/pending.ts";
import { hostCreationErrorSessionId, SessionService } from "../src/sessions.ts";
import { WorkspaceService } from "../src/workspaces.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function sink(id) {
  const frames = [];
  return { id, frames, negotiatedCapabilities: [CAP_NOTIFICATION_SUBSCRIBE], send: (frame) => { frames.push(frame); return true; } };
}
const denied = () => new BridgeError("resource/not-found");
const isDenied = (error) => error.code === "resource/not-found";
const ids = (items) => items.map((item) => item.sessionId);
const scope = (key, allowed, authorize = () => {}, authorizationRevision = 1) => ({
  key, connectionId: key, authorizationRevision, authorize, canRead: (id) => allowed.has(id),
});
const summary = (sessionId) => ({ sessionId, cwd: "/workspace", blank: false, running: true });
const scopedProvider = (stream) => () => ({ capabilities: () => ({ enabled: true }), stream });

test("list projection scopes cursors, totals, workspaces, search and title recovery", async () => {
  const batches = [];
  const rows = [summary("mine"), summary("hidden"), { ...summary("shared"), parentSessionId: "hidden" }];
  const service = new SessionService({
    list: async () => ({ items: rows }),
    searchStream: () => assert.fail("global search called"),
  }, {
    scopedSearch: scopedProvider(async function* ({ includeSessionIds }) {
      yield { type: "matches", items: rows.toReversed().filter(({ sessionId }) => includeSessionIds.includes(sessionId)) };
      yield { type: "done", hasMore: false, complete: true };
    }),
    archivedSessionIds: () => ["hidden"],
    pinnedSessionIds: () => ["hidden", "mine"],
    workspaceOwnership: () => new Map(rows.map(({ sessionId }) => [sessionId, "project"])),
    summaryEnricher: { enrich: async (items) => { batches.push(ids(items)); return { items, pending: false }; } },
  });
  const allowed = new Set(["mine", "shared"]);
  const alice = scope("alice", allowed);
  const page = await service.listPage({ archived: "show", limit: 1 }, alice);
  assert.equal(page.total, 2);
  assert.deepEqual(ids(page.items), ["mine"]);
  assert.deepEqual(batches, [["mine"]]);
  const next = { archived: "show", limit: 1, cursor: page.nextCursor };
  const cursorRejected = (error) => error.details?.restart === true;
  await assert.rejects(service.listPage(next, scope("bob", allowed)), cursorRejected);
  await assert.rejects(service.listPage(next, scope("alice", allowed, undefined, 2)), cursorRejected);
  rows[1] = { ...rows[1], cwd: "/moved-hidden" };
  service.invalidateList("hidden");
  const final = await service.listPage(next, alice);
  assert.deepEqual(ids(final.items), ["shared"]);
  assert.equal(final.items[0].parentSessionId, undefined);
  assert.deepEqual(batches, [["mine"], ["shared"]]);
  const search = await service.search({ query: "hit", archived: "show" }, alice);
  assert.deepEqual(ids(search.items), ["shared", "mine"]);
  assert.equal(search.items[0].parentSessionId, undefined);
  assert.equal(search.hasMore, false);
  const workspaces = new WorkspaceService({
    list: () => [{ id: "project", title: "Project", sessionIds: [...allowed], defaultEnvironmentId: "env", createdAt: 1, updatedAt: 1 }],
    get() { return this.list()[0]; }, resolveBySession() { return this.get(); },
    environments: { get: () => ({ id: 'env', resources: [{ kind: 'dir', path: '/workspace' }] }), mainDirectory: () => '/workspace' },
    archivedSessionIds: ["hidden"],
    pinnedSessionIds: ["hidden", "mine"],
  }, undefined);
  const result = workspaces.list(await service.listVisible(alice), alice.canRead);
  assert.deepEqual(result.items.map((item) => [item.sessionCount, item.runningCount]), [[2, 2]]);
  assert.deepEqual(result.archivedSessionIds, []);
  assert.deepEqual(result.pinnedSessionIds, ["mine"]);
  service.retireSession("alice", "shared");
  await assert.rejects(service.listPage(next, alice), cursorRejected);
});

test("scoped search filters before the host cutoff and binds continuation to recipient and query", async () => {
  const rows = ["hidden", "archived", "shared", "mine"].map(summary);
  let ranking = ids(rows);
  const calls = [];
  const service = new SessionService({ list: async () => ({ items: rows }), searchStream: () => assert.fail("global search called") }, {
    archivedSessionIds: () => ["archived"], pinnedSessionIds: () => ["mine"],
    scopedSearch: scopedProvider(async function* ({ query, includeSessionIds: allowed, excludeSessionIds: seen = [] }, { continuation }) {
      calls.push({ query, allowed, seen, continuation });
      const matches = ranking.filter((id) => allowed.includes(id) && !seen.includes(id));
      yield { type: "matches", items: matches.slice(0, 1).map(summary) };
      yield { type: "done", hasMore: matches.length > 1, complete: true };
    }),
  });
  const allowed = new Set(["archived", "shared", "mine"]), alice = scope("alice", allowed);
  const args = { query: "hit" };
  const first = await service.search(args, alice);
  assert.deepEqual(calls[0], { query: "hit", allowed: ["mine", "shared"], seen: [], continuation: false });
  assert.deepEqual(ids(first.items), ["shared"]);
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);
  const next = { ...args, cursor: first.nextCursor };
  const restart = (error) => error.code === "protocol/args-invalid" && error.details?.restart === true;
  await assert.rejects(service.search(next, scope("bob", allowed)), restart);
  await assert.rejects(service.search({ ...next, query: "different" }, alice), restart);
  await assert.rejects(service.search({ ...next, archived: "show" }, alice), restart);
  ranking = ["archived", "shared", "hidden", "mine"];
  const last = await service.search(next, alice);
  assert.deepEqual(calls[1], { query: "hit", allowed: ["mine", "shared"], seen: ["shared"], continuation: true });
  assert.deepEqual(ids(last.items), ["mine"]);
  assert.equal(last.items[0].pinned, true);
  assert.equal(last.hasMore, false);
  assert.equal(last.nextCursor, undefined);
  await assert.rejects(service.search(next, scope("alice", allowed, undefined, 2)), restart);
  await assert.rejects(service.search(next, alice), restart);
  const archived = await service.search({ ...args, archived: "only" }, alice);
  assert.deepEqual(ids(archived.items), ["archived"]);
  assert.equal(archived.hasMore, false);
  const unavailable = new SessionService({ searchStream: () => assert.fail("global search called") });
  assert.equal(unavailable.scopedSearchAvailable, false);
  await assert.rejects(unavailable.search(args, alice), { code: "capability/unavailable" });
});

test("scoped search drains the frame budget before advancing the provider exclusion set", async () => {
  const rows = ["a", "b", "c"].map((id) => ({ ...summary(id), cwd: `/${"abc".repeat(600)}` }));
  const hostExclusions = [];
  const service = new SessionService({ list: async () => ({ items: rows }) }, {
    maxFrameBytes: 3000,
    scopedSearch: scopedProvider(async function* ({ excludeSessionIds }) {
      hostExclusions.push(excludeSessionIds);
      yield { type: "matches", items: excludeSessionIds ? [summary("c")] : [summary("a"), summary("b")] };
      yield { type: "done", hasMore: !excludeSessionIds, complete: true };
    }),
  });
  const alice = scope("alice", new Set(ids(rows)));
  const first = await service.search({ query: "hit" }, alice);
  const second = await service.search({ query: "hit", cursor: first.nextCursor }, alice);
  const last = await service.search({ query: "hit", cursor: second.nextCursor }, alice);
  assert.deepEqual([first, second, last].map((page) => ids(page.items)), [["a"], ["b"], ["c"]]);
  assert.deepEqual([first, second, last].map((page) => page.hasMore), [true, true, false]);
  assert.deepEqual(hostExclusions, [undefined, ["a", "b"]]);
});

test("scoped search rechecks authorization while the host query is in flight", async () => {
  const started = deferred(), finish = deferred();
  let authorized = true;
  const service = new SessionService({ list: async () => ({ items: [summary("session")] }) }, {
    scopedSearch: scopedProvider(async function* () {
      started.resolve();
      await finish.promise;
      yield { type: "matches", items: [summary("session")] };
      yield { type: "done", hasMore: false, complete: true };
    }),
  });
  const searching = service.search({ query: "text" }, scope("alice", new Set(["session"]), () => { if (!authorized) throw denied(); }));
  await started.promise;
  const blocked = assert.rejects(searching, isDenied);
  authorized = false;
  finish.resolve();
  await blocked;
});

test("shared creation preserves only trusted Host attach-failed IDs for internal reconciliation", async () => {
  let failure = Object.assign(new Error("private workspace path"), { code: "session/workspace-attach-failed", details: { sessionId: "candidate", path: "/hidden" } });
  const rejectHost = async () => { throw failure; };
  const service = new SessionService({ create: rejectHost, fork: rejectHost });
  const trusted = (error) => error.code === "workspace/attach-failed" && error.details === undefined
    && error.message !== failure.message && hostCreationErrorSessionId(error) === "candidate";
  await assert.rejects(service.create({ workspaceId: "workspace" }, true), trusted);
  await assert.rejects(service.fork({ sessionId: "source" }, true), trusted);
  await assert.rejects(service.create({ workspaceId: "workspace" }), (error) => error.details.sessionId === "candidate" && hostCreationErrorSessionId(error) === null);
  assert.equal(hostCreationErrorSessionId(failure), null);
  failure = Object.assign(new Error(), { code: "workspace/not-found", details: { sessionId: "injected" } });
  await assert.rejects(service.create({ workspaceId: "workspace" }, true), (error) => hostCreationErrorSessionId(error) === null);
  failure = Object.assign(new Error(), { code: "session/workspace-attach-failed", details: { sessionId: "\u0000" } });
  await assert.rejects(service.fork({ sessionId: "source" }, true), (error) => hostCreationErrorSessionId(error) === null);
});

test("authorization rechecks a page after cold title recovery", async () => {
  const started = deferred(), finish = deferred();
  let authorized = true;
  const service = new SessionService({ list: async () => ({ items: [summary("acl")] }) }, {
    summaryEnricher: { enrich: async (items) => { started.resolve(); await finish.promise; return { items, pending: false }; } },
  });
  const page = service.listPage({}, scope("alice", new Set(["acl"]), () => { if (!authorized) throw denied(); }));
  await started.promise;
  const rejection = assert.rejects(page, isDenied);
  authorized = false;
  finish.resolve();
  await rejection;
});

test("retiring one follow prevents an old opening or late frame after regrant", async () => {
  const opens = new Map();
  const pulls = new Map();
  const service = new SessionService({ follow: ({ address }) => {
    let opened = false;
    return { [Symbol.asyncIterator]() { return this; }, next() {
      const call = deferred();
      (opened ? pulls : opens).set(address.sessionId, call);
      opened = true;
      return call.promise;
    }, return() { return { done: true }; } };
  } });
  const alice = sink("alice");
  const opening = service.subscribe(alice, { sessionId: "opening" }, () => {});
  const openingRejects = assert.rejects(opening, (error) => error.code === "interaction/unavailable");
  service.retireSession(alice.id, "opening");
  const snapshot = { done: false, value: { type: "snapshot", cursor: 1 } };
  opens.get("opening").resolve(snapshot);
  await openingRejects;
  const old = service.subscribe(alice, { sessionId: "lost" }, () => {});
  const other = service.subscribe(alice, { sessionId: "kept" }, () => {});
  opens.get("lost").resolve(snapshot);
  opens.get("kept").resolve(snapshot);
  await Promise.all([old, other]);
  await new Promise(setImmediate);
  service.retireSession(alice.id, "lost");
  for (const id of ["lost", "kept"]) pulls.get(id).resolve({ done: false,
    value: { type: "event", event: { type: "log/info", seq: 2, time: 1, data: { id } } },
  });
  await new Promise(setImmediate);
  assert.deepEqual(alice.frames.map((frame) => frame.sessionId), ["kept"]);
  service.closeConnection(alice.id);
  pulls.get("kept").resolve({ done: true });
});

function pendingHarness(overrides = {}) {
  const recipients = new Map();
  const manager = new PendingManager({
    owner: { respond: async () => ({ ok: true }) },
    userQuestions: { answer: () => true },
    sessions: { page: async () => ({ records: [], hasMore: false }), projections: async () => ({}) },
    broadcast: (frame, id) => { for (const [conn, mayRead] of recipients) manager.sendScoped(conn, frame, id, mayRead); },
    sendTo: (conn, frame) => conn.send(frame), log: () => {}, ...overrides,
  });
  return { manager, recipients };
}
function approval(manager, agentId, eventId, callId) {
  manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId, agentId, request: { toolName: "example", callId } });
}

test("pending snapshots, broadcasts and revisions only describe the recipient projection", () => {
  const { manager, recipients } = pendingHarness();
  const a = sink("a"), b = sink("b"), aRead = new Set(["shared"]), bRead = new Set(["shared", "private"]);
  const canA = (id) => aRead.has(id), canB = (id) => bRead.has(id);
  recipients.set(a, canA); recipients.set(b, canB);
  approval(manager, "shared", "e1", "c1");
  const first = manager.list(a, canA);
  approval(manager, "private", "e2", "c2");
  assert.deepEqual(manager.list(a, canA), first);
  assert.deepEqual(ids(manager.list(b, canB).items), ["shared", "private"]);
  assert.deepEqual(ids(a.frames), ["shared"]);
  assert.deepEqual(ids(b.frames), ["shared", "private"]);
  a.frames.length = 0;
  manager.sendSnapshotTo(a, canA);
  assert.deepEqual(ids(a.frames), ["shared"]);
  aRead.clear();
  manager.retireSession(a.id, "shared");
  assert.equal(a.frames.at(-1).reason, "revoked");
  assert.deepEqual(ids(manager.list(b, canB).items), ["shared", "private"]);
  assert.deepEqual(manager.list(a, canA).items, []);
  manager.dispose();
});

test("pending answer revoke while checking the question projection stops the actual side effect", async () => {
  const resolving = deferred(), resolved = deferred();
  let allowed = true, answers = 0;
  const { manager } = pendingHarness({
    sessions: { projections: async () => { resolving.resolve(); return resolved.promise; } },
    activeAgent: id => ({ id, session: { id } }),
    userQuestions: { answer: () => { answers += 1; return true; } },
  });
  manager.onWaterfall({ type: "waterfall", event: "user-questions/request", eventId: "question", agentId: "acl",
    request: { questions: [{ id: "q", question: "Answer?", options: [{ label: "A" }] }], wait: { callId: "c", timed: true } },
  });
  const { pendingId } = manager.list().items[0];
  const payload = { answers: [{ id: "q", selected: ["A"] }] };
  const answer = manager.respond("d", "binding", pendingId, "question", payload, () => { if (!allowed) throw denied(); });
  await resolving.promise;
  const rejection = assert.rejects(answer, isDenied);
  allowed = false;
  resolved.resolve({ kind: "sequenced", asOfSeq: 1,
    values: { userQuestions: { active: [{ callId: "c", state: "continued" }], settled: [] } } });
  await rejection;
  assert.equal(answers, 0);
  const retry = await manager.respond("other", "other", pendingId, "question", payload, () => {});
  assert.equal(retry.settleState, "queued");
  assert.equal(answers, 1);
  manager.dispose();
});

test("a guarded answer with uncertain effect is not retried or settled by a tool-name guess", async () => {
  let effects = 0;
  const { manager } = pendingHarness({ owner: { respond: async () => { effects += 1; throw new Error("connection lost after send"); } } });
  approval(manager, "acl", "event", "call");
  const { pendingId } = manager.list().items[0];
  const respond = () => manager.respond("device", "binding", pendingId, "approval", { value: "allowed-once" }, () => {});
  const unknown = (error) => error.code === "operation/unknown";
  await assert.rejects(respond(), unknown);
  const evidence = (id, callId) => {
    manager.onSessionEvent("acl", { type: "approval/asked", seq: 1, time: 1, data: { id, callId, toolName: "example" } });
    manager.onSessionEvent("acl", { type: "approval/decided", seq: 2, time: 2, data: { id, outcome: "allowed-once" } });
  };
  evidence("guess", undefined);
  await assert.rejects(respond(), unknown);
  evidence("bound", "call");
  assert.equal((await respond()).settleState, "settled");
  assert.equal(manager.sessionIdFor(pendingId), "acl");
  assert.equal(effects, 1);
  manager.dispose();
});

test("answer evidence requires the originating operation, host acknowledgement and exact durable outcome", async () => {
  const managerFor = (owner) => pendingHarness({ owner }).manager;
  for (const acknowledged of [false, true]) {
    const manager = managerFor({ respond: async () => {
      if (!acknowledged) throw new Error("connection lost after send");
      return { ok: true };
    } });
    approval(manager, "acl", "event", "call");
    const { pendingId } = manager.list().items[0];
    const operationId = "original";
    const payload = { value: "allowed-once" };
    const submit = () => manager.respond("device", "binding", pendingId, "approval", payload, () => {}, operationId);
    const evidence = (device = "device", operation = operationId, verify = (value) => value.value === payload.value) =>
      manager.settledAnswerEvidence(device, "binding", pendingId, "approval", operation, verify);
    if (acknowledged) assert.equal((await submit()).settleState, "submitted");
    else await assert.rejects(submit(), { code: "operation/unknown" });
    assert.equal(evidence(), undefined);
    manager.onSessionEvent("acl", { type: "approval/asked", seq: 1, time: 1, data: { id: "audit", callId: "call" } });
    manager.onSessionEvent("acl", { type: "approval/decided", seq: 2, time: 2, data: { id: "audit", outcome: payload.value } });
    assert.equal(evidence("other"), undefined);
    assert.equal(evidence("device", "different-operation"), undefined);
    assert.equal(evidence("device", operationId, () => false), undefined);
    if (acknowledged) assert.deepEqual(evidence(), { submitted: true, settleState: "settled" });
    else assert.equal(evidence(), undefined);
    await assert.rejects(manager.respond("device", "binding", pendingId, "approval", payload, () => {}, "different-operation"), { code: "operation/unknown" });
    manager.dispose();
  }
});

test("guarded session effects require an explicit host acceptance", async () => {
  const service = new SessionService({ prompt: async () => ({}), cancel: () => ({ accepted: false }), updateQueue: async () => undefined });
  const authorize = () => {};
  await assert.rejects(service.prompt({ sessionId: "s", requestId: "r", mode: "queue", content: [] }, authorize), { code: "operation/unknown" });
  await assert.rejects(service.cancel({ sessionId: "s" }, authorize), { code: "operation/unknown" });
  await assert.rejects(service.updateQueue({ sessionId: "s", itemId: "i", action: "cancel" }, authorize), { code: "operation/unknown" });
});

test("scoped workspace receipts preserve hidden order and recheck before the host reorder", async () => {
  const save = deferred();
  let order = ["hidden", "visible", "anchor"], allowed = true, inserted = 0;
  const registry = {
    list: () => [{ id: "project", title: "Project", defaultEnvironmentId: "env", createdAt: 1, updatedAt: 1, sessionIds: order }],
    get() { return this.list()[0]; }, resolveBySession() { return this.get(); },
    environments: { get: () => ({ id: 'env', resources: [{ kind: 'dir', path: '/private' }] }), mainDirectory: () => '/private' },
    archivedSessionIds: ["hidden"], pinnedSessionIds: ["hidden"],
  };
  const controller = {
    archiveSession: async () => ({ archivedSessionIds: ["hidden", "visible"] }),
    unarchiveSession: async () => ({ archivedSessionIds: ["hidden"] }),
    pinSession: async () => ({ pinnedSessionIds: ["hidden", "visible"] }),
    unpinSession: async () => ({ pinnedSessionIds: ["hidden"] }),
    insertSessionBefore: async () => { inserted++; },
  };
  const workspace = new WorkspaceService(registry, controller, {
    manualOrder: { get: () => order, set: async (_key, next) => { order = next; await save.promise; } },
  });
  const access = scope("recipient", new Set(["visible", "anchor"]), () => { if (!allowed) throw denied(); });
  assert.equal(workspace.list([], access.canRead).items[0].path, "");
  assert.deepEqual(await workspace.archiveSession({ sessionId: "visible" }, access), { archivedSessionIds: ["visible"] });
  assert.deepEqual(await workspace.unarchiveSession({ sessionId: "visible" }, access), { archivedSessionIds: [] });
  assert.deepEqual(await workspace.pinSession({ sessionId: "visible" }, access), { pinnedSessionIds: ["visible"] });
  assert.deepEqual(await workspace.unpinSession({ sessionId: "visible" }, access), { pinnedSessionIds: [] });
  const members = order.map((sessionId) => ({ sessionId, workspaceId: "project" }));
  const pending = workspace.reorderSession({ sessionId: "visible" }, members, access);
  const rejection = assert.rejects(pending, isDenied);
  allowed = false;
  save.resolve();
  await rejection;
  assert.equal(inserted, 0);
  assert.deepEqual(order, ["hidden", "anchor", "visible"]);
  allowed = true;
  assert.deepEqual(await workspace.reorderSession({ sessionId: "visible", beforeSessionId: "anchor" }, members, access),
    { workspaceId: "project", sessionIds: ["visible", "anchor"] });
});

test("scoped notifications never advance for hidden sessions and replay retires precisely", () => {
  const a = sink("a"), b = sink("b");
  const allowed = new Map([[a.id, new Set(["a-only", "shared"])], [b.id, new Set(["shared"])]]);
  const service = new NotificationService({ hostBootId: "legacy", authorize: () => true, authorizeSession: (conn, id) => allowed.get(conn.id).has(id) });
  const notify = (id, seq) => service.onSessionEvent({ id, header: { id } }, { type: "turn/end", seq, time: seq, data: { turn: 1, reason: { kind: "completed" } } });
  const cursors = [service.subscribe(a, {}).cursor, service.subscribe(b, {}).cursor];
  notify("a-only", 1);
  notify("shared", 1);
  assert.deepEqual(a.frames.map(({ event }) => event.cursor.seq), [1, 2]);
  assert.deepEqual(b.frames.map(({ event }) => [event.sessionId, event.cursor.seq]), [["shared", 1]]);
  allowed.get(a.id).delete("a-only");
  service.retireSession(a.id, "a-only");
  notify("a-only", 2);
  allowed.get(a.id).add("a-only");
  assert.deepEqual(ids(service.subscribe(a, { cursor: cursors[0] }).events), ["shared"]);
  assert.equal(service.subscribe(b, { cursor: cursors[0] }).reset, true);
  notify("a-only", 3);
  assert.deepEqual(ids(service.subscribe(a, { cursor: cursors[0] }).events), ["shared", "a-only"]);
  assert.deepEqual(ids(service.subscribe(b, { cursor: cursors[1] }).events), ["shared"]);
});

test("notification reconnect replays only the same recipient and currently authorized grant generations", () => {
  const online = new Set(), grants = new Map();
  const recipient = (socket, key, accountId) => {
    const connection = { ...sink(socket), key, accountId };
    online.add(socket);
    return connection;
  };
  const version = (key, id) => grants.get(key)?.get(id) ?? null;
  const service = new NotificationService({ hostBootId: "legacy", authorize: (conn) => online.has(conn.id),
    authorizeSession: (conn, id) => version(conn.key, id) !== null,
    scopedRecipient: ({ key, accountId }) => ({ key, accountId, sessionVersion: (id) => version(key, id) }),
  });
  const alice = recipient("alice-before", "alice-registration", "alice"), bob = recipient("bob", "bob-registration", "bob");
  grants.set(alice.key, new Map([["shared", "alice-1"], ["kept", "alice-2"], ["retired", "alice-3"]]));
  grants.set(bob.key, new Map([["shared", "bob-1"], ["kept", "bob-2"], ["retired", "bob-3"]]));
  const before = service.subscribe(alice, {}).cursor, bobBefore = service.subscribe(bob, {}).cursor;
  const notify = (id, seq) => service.onSessionEvent({ id, header: { id } }, { type: "turn/end", seq, time: seq, data: { turn: 1, reason: { kind: "completed" } } });
  notify("shared", 1);
  notify("retired", 1);
  online.delete(alice.id);
  service.unsubscribe(alice.id);
  notify("kept", 2);
  grants.get(alice.key).delete("shared");
  grants.get(alice.key).delete("retired");
  service.retireRecipientSession("alice", "shared");
  notify("shared", 3);
  grants.get(alice.key).set("shared", "alice-4");
  grants.get(alice.key).set("retired", "alice-5");
  notify("shared", 4);
  notify("hidden", 5);
  const reconnect = recipient("alice-reconnect", alice.key, alice.accountId);
  const replay = service.subscribe(reconnect, { cursor: before });
  assert.equal(replay.reset, false);
  assert.deepEqual(replay.events.map(({ sessionId, seq }) => [sessionId, seq]), [["kept", 2], ["shared", 4]]);
  assert.equal(replay.cursor.seq, 4);
  assert.equal(alice.frames.length, 2);
  assert.deepEqual(service.subscribe(bob, { cursor: bobBefore }).events.map(({ seq }) => seq), [1, 1, 2, 3, 4]);
  const otherRegistration = recipient("alice-other-registration", "alice-other", "alice");
  assert.equal(service.subscribe(otherRegistration, { cursor: before }).reset, true);
  notify("kept", 6);
  assert.deepEqual(reconnect.frames.map(({ event }) => event.seq), [6]);
  service.unsubscribe(reconnect.id, true);
  notify("kept", 7);
  assert.equal(service.subscribe(recipient("alice-subscribes-again", alice.key, alice.accountId), { cursor: replay.cursor }).reset, true);
});

test("file retirement stops a queued read and prevents release of late bytes for only that session", async () => {
  const reading = deferred(), done = deferred();
  const logReads = [];
  const file = new FileService({
    workspaceRoot: async () => '/workspace',
    sessions: {
      list: async () => ({ items: [summary("lost"), summary("kept")] }),
      page: async ({ sessionId }) => {
        logReads.push(sessionId);
        return { records: [{ event: { type: "deliverables/presented", seq: 1, time: 1,
          data: { callId: "present", turn: 1, files: [{ path: `/workspace/${sessionId}.txt` }] } } }], hasMore: false };
      },
    },
    fs: { resolve: async (p) => p, processPath: (p) => p, contains: () => true,
      stat: async () => ({ type: "file", version: "1", size: 5 }),
      readByteRange: async (target, window) => {
        if (target.endsWith("lost.txt") && window.offset === 1) { reading.resolve(); await done.promise; }
        return Buffer.from("hello").subarray(window.offset, window.offset + window.length);
      },
    },
    limits: { maxInFlight: 1 },
  });
  const fileScope = { deviceId: "d", bindingId: "b", authorize: () => {} };
  const read = (sessionId) => file.read(fileScope, "conn", { sessionId, target: { seq: 1, index: 0 }, offset: 1, length: 2 });
  const first = read("lost");
  await reading.promise;
  const queued = read("lost");
  const kept = read("kept");
  const rejected = Promise.all([first, queued].map((operation) => assert.rejects(operation, (error) => error.code === "file/cancelled")));
  file.retireSession("conn", "lost");
  done.resolve();
  await rejected;
  assert.deepEqual(logReads, ["lost", "kept"]);
  assert.equal(Buffer.from((await kept).data, "base64").toString(), "el");
});
