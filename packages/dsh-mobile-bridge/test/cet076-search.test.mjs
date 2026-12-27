import assert from "node:assert/strict";
import test from "node:test";
import { BridgeError } from "@dsh-mobile/protocol";
import { SessionService, LIST_SNAPSHOT_TTL_MS, MAX_LIST_SNAPSHOTS } from "../src/sessions.ts";

const args = { query: "日报" };
const row = (sessionId) => ({ sessionId, cwd: "/project", projections: { kind: "cached", asOfSeq: 4, values: { title: `row-${sessionId}` } } });
const ids = (page) => page.items.map((item) => item.sessionId);
const scope = (allowed, fullAccess = false) => ({
  key: "alice", connectionId: "conn1", authorizationRevision: 1, fullAccess,
  authorize() {}, canRead: (id) => allowed.includes(id),
});
const matches = (...ids) => ({ type: "matches", items: ids.map((sessionId) => ({
  sessionId, title: "raw title", snippet: "raw text", match: { field: "thinking", snippet: "raw thinking" },
})) });
const done = (hasMore = false) => ({ type: "done", complete: true, hasMore });
const available = (hasMore = false) => ({ ...done(hasMore), available: true });
const provider = (stream) => ({ capabilities: () => ({ enabled: true, maxLimit: 20 }), stream });
const restart = (error) => error.code === "protocol/args-invalid" && error.retryable && error.details?.restart === true;
const list = async () => ({ items: [row("a"), row("b"), { ...row("child"), origin: "subagent" }, { ...row("blank"), blank: true }] });

test("RC1 searchStream joins ordered, unique matches to visible summaries only", async () => {
  const requests = [];
  const service = new SessionService({ list, async *searchStream(request, signal) {
    requests.push(request);
    assert.ok(signal instanceof AbortSignal);
    yield matches("child", "b", "blank");
    yield matches("b", "missing", "a");
    yield available();
  } }, { archivedSessionIds: () => ["b"], pinnedSessionIds: () => ["a"] });
  for (const [archived, expected] of [["hide", ["a"]], ["show", ["b", "a"]], ["only", ["b"]]]) {
    const page = await service.search({ ...args, archived }, scope(["a", "b", "blank", "child"], true));
    assert.deepEqual(ids(page), expected);
    assert.equal(page.hasMore, false);
    assert.doesNotMatch(JSON.stringify(page), /raw|snippet|thinking/);
    assert.deepEqual(page.items.map((item) => item.title), expected.map((id) => `row-${id}`));
  }
  assert.deepEqual(requests.map((r) => r.archived), ["exclude", "include", "only"]);
});

test("RC1 shared queries restrict the index before ranking, including archive and empty intersections", async () => {
  const requests = [];
  const service = new SessionService({ list, searchStream: () => assert.fail("unrestricted search") }, {
    archivedSessionIds: () => ["b"],
    scopedSearch: () => provider(async function* (request, { signal }) {
      requests.push(request.includeSessionIds);
      assert.ok(signal instanceof AbortSignal);
      yield matches(...request.includeSessionIds);
      yield done();
    }),
  });
  for (const allowed of [["a"], ["b"], [], ["a", "b"]]) {
    const result = await service.search({ ...args, archived: "show" }, scope([...allowed, "blank", "child"]));
    assert.deepEqual(ids(result), allowed);
    assert.equal(result.hasMore, false);
    assert.doesNotMatch(JSON.stringify(result), /raw|snippet|thinking/);
  }
  await service.search({ ...args, archived: "only" }, scope(["a", "b"]));
  await service.search(args, scope(["a", "b"]));
  assert.deepEqual(requests, [["a"], ["b"], ["a", "b"], ["b"], ["a"]]);
});

test("RC1 search capabilities reflect the mounted, enabled service and never fall back to a global query", async () => {
  let mounted;
  const service = new SessionService({ list, async *searchStream() { yield available(); } }, { scopedSearch: () => mounted });
  for (mounted of [undefined, { capabilities: () => ({ enabled: false }), stream() {} }, { capabilities() { throw Error("private"); } }]) {
    assert.equal(service.searchAvailable, false);
    assert.equal(service.scopedSearchAvailable, false);
    await assert.rejects(service.search(args), { code: "capability/unavailable" });
    await assert.rejects(service.search(args, scope(["a"])), { code: "capability/unavailable" });
  }
  mounted = provider(async function* () { yield done(); });
  assert.equal(service.searchAvailable, true);
  assert.equal(service.scopedSearchAvailable, true);
  assert.deepEqual(await service.search(args), { items: [], hasMore: false });
  const missing = new SessionService({ list });
  assert.equal(missing.searchAvailable, false);
  await assert.rejects(missing.search(args), { code: "capability/unavailable" });
});

test("RC1 missing, unavailable, incomplete and malformed streams cannot publish partial hits or provider errors", async () => {
  for (const [frames, code] of [
    [[], "internal/upstream-error"], [[matches("a")], "internal/upstream-error"],
    [[available(), available()], "internal/upstream-error"], [[available(), matches("a")], "internal/upstream-error"],
    [[matches("a"), { ...available(), complete: false }], "internal/upstream-error"],
    [[{ ...available(), available: false }], "capability/unavailable"], [[done()], "internal/upstream-error"],
    [[{ type: "bad" }, available()], "internal/upstream-error"], [[available(true)], "internal/upstream-error"],
  ]) {
    const service = new SessionService({ list, async *searchStream() { yield* frames; } });
    await assert.rejects(service.search(args), { code });
  }
  for (const stream of [
    async function* () { yield matches("a", "b"); yield done(); },
    async function* () { yield matches("a"); yield { ...done(), complete: false }; },
    async function* () { yield matches("a"); throw Error("private upstream detail"); },
  ]) {
    const service = new SessionService({ list }, { scopedSearch: () => provider(stream) });
    await assert.rejects(service.search(args, scope(["a"])), (error) => error.code === "internal/upstream-error" && !error.message.includes("private"));
  }
});

test("RC1 rejects incomplete visibility data and redacts host failures including structured messages", async () => {
  const service = new SessionService({ list: async () => ({}), async *searchStream() { yield available(); } }, {
    scopedSearch: () => provider(async function* () { yield done(); }),
  });
  await assert.rejects(service.search(args, scope(["a"])), { code: "internal/upstream-error" });
  const failed = new SessionService({ list, async *searchStream() {
    throw new BridgeError("internal/upstream-error", "private upstream text", { title: "private title" });
  } });
  await assert.rejects(failed.search(args), (error) => error.code === "internal/upstream-error" && !/private/.test(JSON.stringify(error.toWire())));
  for (const query of ["  ", "bad\0query", "a".repeat(501)]) await assert.rejects(failed.search({ query }), { code: "protocol/args-invalid" });
});

test("RC1 restricted search closes a timed-out iterator even when its next() ignores cancellation", async () => {
  let released = 0;
  const service = new SessionService({ list }, {
    scopedSearch: () => provider(() => ({
      [Symbol.asyncIterator]() { return this; }, next: () => new Promise(() => {}),
      return() { released++; return { done: true }; },
    })),
    requestTimeoutMs: 30,
  });
  await assert.rejects(service.search(args, scope(["a"])), { code: "internal/upstream-timeout" });
  assert.equal(released, 1);
});

test("RC1 search times out and aborts an uncooperative stream", async () => {
  let signal;
  const service = new SessionService({ list, async *searchStream(_query, observed) {
    signal = observed;
    yield matches("a");
    await new Promise(() => {});
  } }, { requestTimeoutMs: 30 });
  await assert.rejects(service.search(args), { code: "internal/upstream-timeout" });
  assert.equal(signal.aborted, true);
});

test("RC1 ordinary continuation retains unsent matches under the frame limit and forwards seen IDs once", async () => {
  const requests = [];
  const rows = ["a", "b", "c"].map((id) => ({ ...row(id), cwd: "x".repeat(1800) }));
  const service = new SessionService({ list: async () => ({ items: rows }), async *searchStream(request) {
    requests.push(request);
    yield request.continuation ? matches("b", "c") : matches("a", "b");
    yield available(!request.continuation);
  } }, { maxFrameBytes: 3000 });
  const full = scope(["a", "b", "c"], true);
  const first = await service.search(args, full);
  const second = await service.search({ ...args, cursor: first.nextCursor }, full);
  assert.equal(requests.length, 1);
  const third = await service.search({ ...args, cursor: second.nextCursor }, full);
  assert.deepEqual([first, second, third].map(ids), [["a"], ["b"], ["c"]]);
  assert.equal(third.hasMore, false);
  assert.deepEqual(requests[1].seen, ["a", "b"]);
  assert.equal(requests[1].continuation, true);
  const tiny = new SessionService({ list: async () => ({ items: rows }), async *searchStream() { yield matches("a"); yield available(); } }, { maxFrameBytes: 1024 });
  await assert.rejects(tiny.search(args, full), { code: "transport/frame-too-large" });
});

test("RC1 search cursors reject expiry, eviction, revocation, no progress and cross-connection reuse", async () => {
  let now = 0;
  const service = new SessionService({ list, async *searchStream() { yield matches("a"); yield available(true); } }, { now: () => now });
  const full = scope(["a", "b"], true);
  const next = async () => ({ ...args, cursor: (await service.search(args, full)).nextCursor });
  const stale = await next();
  await assert.rejects(service.search(stale, { ...full, connectionId: "conn2" }), restart);
  await assert.rejects(service.search(stale, full), { code: "internal/upstream-error" });
  await assert.rejects(service.search(stale, full), restart);
  const expired = await next();
  now += LIST_SNAPSHOT_TTL_MS;
  await assert.rejects(service.search(expired, full), restart);
  const evicted = await next();
  for (let i = 0; i < MAX_LIST_SNAPSHOTS; i++) await next();
  await assert.rejects(service.search(evicted, full), restart);
  const revoked = await next();
  await assert.rejects(service.search(revoked, scope(["a"], true)), restart);
  await assert.rejects(service.search(revoked, full), restart);
  const deleted = await next();
  service.retireDeletedSession("b");
  await assert.rejects(service.search(deleted, full), restart);
  const closed = await next();
  service.closeConnection("conn1");
  await assert.rejects(service.search(closed, full), restart);
});

test("RC1 in-flight searches recheck permissions and stop on disconnect before publishing", async () => {
  for (const fullAccess of [true, false]) {
    const recipient = scope(["a", "b"], fullAccess);
    let authorized = true;
    recipient.authorize = () => { if (!authorized) throw new BridgeError("session/not-found"); };
    async function* stream() {
      yield matches("a");
      authorized = false;
      yield fullAccess ? available() : done();
    }
    const service = new SessionService({ list, searchStream: stream }, { scopedSearch: () => provider(stream) });
    await assert.rejects(service.search(args, recipient), { code: "session/not-found" });
  }
  const started = Promise.withResolvers();
  const service = new SessionService({ list, async *searchStream(_, signal) {
    started.resolve(signal);
    await new Promise(() => {});
  } });
  const pending = service.search(args, scope(["a", "b"], true));
  const signal = await started.promise;
  service.closeConnection("conn1");
  await assert.rejects(pending, { code: "session/not-found" });
  assert.equal(signal.aborted, true);
});

test("RC1 checks provider availability and the full visible set again on publication", async () => {
  let mounted = true;
  const allowed = ["a", "b"];
  const service = new SessionService({ list }, { scopedSearch: () => mounted ? provider(async function* () {
    yield matches("a");
    if (allowed.length === 2) allowed.pop(); else mounted = false;
    yield done();
  }) : undefined });
  await assert.rejects(service.search(args, scope(allowed)), restart);
  await assert.rejects(service.search(args, scope(allowed)), { code: "capability/unavailable" });
});

test("an authorization failure discards a previously issued token even if the same recipient returns", async () => {
  const full = scope(["a", "b"], true);
  const service = new SessionService({ list, async *searchStream(request) {
    yield matches(request.continuation ? "b" : "a");
    yield available(!request.continuation);
  } });
  const next = { ...args, cursor: (await service.search(args, full)).nextCursor };
  await assert.rejects(service.search(next, { ...full, authorize() { throw new BridgeError("session/not-found"); } }), { code: "session/not-found" });
  await assert.rejects(service.search(next, full), restart);
});

test("RC1 stop cancels outstanding reads, but a failed deletion keeps existing authorized pages usable", async () => {
  const entered = Promise.withResolvers();
  const full = scope(["a", "b"], true);
  let blocked = false, historySignal;
  const service = new SessionService({
    list,
    events(_, signal) { historySignal = signal; return new Promise(() => {}); },
    async *searchStream(request, signal) {
      if (blocked) { entered.resolve(signal); await new Promise(() => {}); }
      yield matches(request.continuation ? "b" : "a");
      yield available(!request.continuation);
    },
  }, { requestTimeoutMs: 500 });
  const next = { ...args, cursor: (await service.search(args, full)).nextCursor };
  blocked = true;
  const search = service.search(next, full);
  const history = service.page({ sessionId: "a" });
  const signal = await entered.promise;
  const cancelled = Promise.all([assert.rejects(search, { code: "session/not-found" }), assert.rejects(history, { code: "session/not-found" })]);
  service.stopSessionWork("a");
  await cancelled;
  assert.ok(signal.aborted && historySignal.aborted);
  blocked = false;
  assert.deepEqual(ids(await service.search(next, full)), ["b"]);
});

test("RC1 history pins the native cut, including empty logs and real coordinates", async () => {
  const requests = [];
  const service = new SessionService({ async events(request, signal) {
    assert.ok(signal instanceof AbortSignal);
    requests.push(request);
    const cursor = request.throughSeq ?? 2;
    const seq = (request.beforeSeq ?? cursor + 1) - 1;
    return { cursor, records: seq < 0 ? [] : [{ type: "event", event: { seq } }], hasMore: seq > 0 };
  } });
  const first = await service.page({ sessionId: "s", maxMessages: 1 });
  assert.deepEqual(requests[0], { address: { kind: "session", sessionId: "s" }, maxMessages: 1 });
  assert.equal(first.cursor, 2);
  const second = await service.page({ sessionId: "s", throughSeq: first.cursor, beforeSeq: first.records[0].event.seq });
  assert.equal(second.records[0].event.seq, 1);
  assert.equal(requests[1].throughSeq, 2);
  assert.deepEqual(await service.page({ sessionId: "s", throughSeq: -1 }), { cursor: -1, records: [], hasMore: false });
  await service.page({ sessionId: "s", throughSeq: Number.MAX_SAFE_INTEGER, beforeSeq: 2 });
  assert.equal(requests.at(-1).throughSeq, Number.MAX_SAFE_INTEGER);
});

test("RC1 history rejects invalid cuts, non-progress, malformed windows and ambiguous turnWindow", async () => {
  const service = new SessionService({ events: () => assert.fail("invalid request reached host"), follow: () => assert.fail("invalid follow") });
  for (const window of [{ throughSeq: -2 }, { throughSeq: 0.5 }, { throughSeq: -0 }, { beforeSeq: -1 },
    { throughSeq: 1, beforeSeq: 3 }, { maxMessages: 0 }, { maxMessages: 1.5 }, { turnWindow: 2 }]) {
    await assert.rejects(service.page({ sessionId: "s", ...window }), { code: "protocol/args-invalid" });
  }
  for (const window of [{ maxMessages: 0 }, { turnWindow: 1 }]) {
    await assert.rejects(service.subscribe({ id: "conn1" }, { sessionId: "s", ...window }), { code: "protocol/args-invalid" });
  }
  for (const [cursor, seqs, hasMore] of [[3, [0, 1], false], [2, [], true], [2, [1, 2], true], [2, [0, 1], true], [2, [1], false]]) {
    const bad = new SessionService({ events: async () => ({ cursor, records: seqs.map((seq) => ({ type: "event", event: { seq } })), hasMore }) });
    await assert.rejects(bad.page({ sessionId: "s", throughSeq: 2, beforeSeq: 2 }), { code: "internal/upstream-error" });
  }
  const over = new SessionService({ async events() { throw Object.assign(Error("cut too high"), { code: "gateway/bad-request" }); } });
  await assert.rejects(over.page({ sessionId: "s", throughSeq: 200 }), { code: "protocol/args-invalid" });
});

test("a passive follow must supply a real cut before history can be resumed", async () => {
  for (const cursor of [undefined, "1", -2, 1.5]) {
    const service = new SessionService({ async *follow() { yield { type: "snapshot", cursor, records: [] }; } });
    await assert.rejects(service.subscribe({ id: "conn1", send: () => true }, { sessionId: "a" }), { code: "internal/upstream-error" });
    assert.deepEqual(service.activeSubscriptionIds(), []);
  }
});
