import test from "node:test";
import assert from "node:assert/strict";
import { SessionService } from "../src/sessions.ts";
import { WorkspaceService } from "../src/workspaces.ts";

const row = (id, title = id) => ({ sessionId: id, cwd: "D:/project", projections: { kind: "cached", asOfSeq: 0, values: { title } } });
const ids = (value) => value.items.map((item) => item.sessionId);
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const restart = (error) => error.code === "protocol/args-invalid" && error.retryable === true && error.details?.restart === true;

function fixture(options = {}, input = Array.from({ length: 123 }, (_, i) => row(`s${i}`))) {
  let now = 1000;
  let scans = 0;
  let rows = input;
  const organization = { archived: [], pinned: [], ownership: new Map() };
  const controller = {
    list: async () => { scans += 1; return { items: rows }; },
    create: async () => ({ sessionId: "created" }),
    fork: async () => ({ sessionId: "forked" }),
    rename: async () => ({ title: "renamed", seq: 1 }),
    prompt: async () => ({ accepted: true }),
    search: async () => ({ items: [], hasMore: false }),
  };
  const service = new SessionService(controller, {
    now: () => now,
    archivedSessionIds: () => organization.archived,
    pinnedSessionIds: () => organization.pinned,
    workspaceOwnership: () => new Map(organization.ownership),
    ...options,
  });
  return { service, controller, organization, get scans() { return scans; }, setRows: (value) => { rows = value; }, advance: (ms) => { now += ms; } };
}

test("workspace counts, legacy list and first page share a concurrent scan and short TTL", async () => {
  let enrichCalls = 0;
  const f = fixture({ summaryEnricher: { enrich: async (items) => { enrichCalls += 1; return { items: [...items], pending: false }; } } });
  const [visible, legacy, page] = await Promise.all([f.service.listVisible(), f.service.list(), f.service.listPage()]);
  const workspaces = new WorkspaceService({ list: () => [], archivedSessionIds: [] }, undefined);
  assert.deepEqual(workspaces.list(visible).items, []);
  assert.equal(f.scans, 1);
  assert.equal(legacy.items.length, 123);
  assert.equal(page.items.length, 50);
  assert.equal(enrichCalls, 1, "counts and full legacy rows must never recover titles");
  await f.service.list();
  assert.equal(f.scans, 1);
  f.advance(1001);
  await f.service.list();
  assert.equal(f.scans, 2);
});

test("a mutation epoch cannot resurrect an older in-flight scan", async () => {
  const f = fixture({}, []);
  const old = deferred();
  let calls = 0;
  f.controller.list = async () => ++calls === 1 ? old.promise : { items: [row("new")] };
  const waiting = f.service.list();
  await f.service.rename({ sessionId: "old", title: "renamed" });
  assert.deepEqual(ids(await f.service.list()), ["new"]);
  old.resolve({ items: [row("old")] });
  assert.deepEqual(ids(await waiting), ["new"]);
  assert.deepEqual(ids(await f.service.list()), ["new"]);
  assert.equal(calls, 2);
});

test("snapshot page order survives upstream TTL refresh and cursor retries", async () => {
  const f = fixture();
  const first = await f.service.listPage({ limit: 20 });
  f.advance(1001);
  f.setRows([row("brand-new")]);
  const second = await f.service.listPage({ limit: 20, cursor: first.nextCursor });
  assert.deepEqual(ids(second), Array.from({ length: 20 }, (_, i) => `s${i + 20}`));
  assert.equal(second.total, 123);
  assert.deepEqual(await f.service.listPage({ limit: 20, cursor: first.nextCursor }), second);
  assert.equal(f.scans, 1, "continuation must not rescan or shift offsets");
  assert.deepEqual(ids(await f.service.listPage()), ["brand-new"]);
});

test("workspace, ungrouped, query and archive filters bind cursors", async () => {
  const f = fixture({}, [row("s0", "Alpha"), row("s1", "ALPHA two"), row("s2", "other"), row("s3", "Alpha archive")]);
  f.organization.ownership = new Map([["s0", "w1"], ["s1", "w1"]]);
  f.organization.archived = ["s3"];
  const first = await f.service.listPage({ workspaceId: "w1", query: "alpha", limit: 1 });
  assert.deepEqual(ids(first), ["s0"]);
  assert.equal(first.total, 2);
  await assert.rejects(f.service.listPage({ workspaceId: "w1", query: "different", cursor: first.nextCursor }), restart);
  await assert.rejects(f.service.listPage({ workspaceId: "w2", query: "alpha", cursor: first.nextCursor }), restart);
  await assert.rejects(f.service.listPage({ workspaceId: "w1", archived: "show", query: "alpha", cursor: first.nextCursor }), restart);
  assert.deepEqual(ids(await f.service.listPage({ workspaceId: "__ungrouped__" })), ["s2"]);
  assert.deepEqual(ids(await f.service.listPage({ archived: "only" })), ["s3"]);
});

test("current organization changes invalidate continuation before archived rows can leak", async () => {
  for (const mutate of [
    (state) => { state.archived = ["s1"]; },
    (state) => { state.pinned = ["s1"]; },
    (state) => { state.ownership.set("s1", "moved"); },
  ]) {
    const f = fixture();
    const first = await f.service.listPage({ limit: 1 });
    mutate(f.organization);
    await assert.rejects(f.service.listPage({ limit: 1, cursor: first.nextCursor }), restart);
  }
});

test("organization is checked again after asynchronous title enrichment", async () => {
  const gate = deferred();
  const f = fixture({ summaryEnricher: { enrich: async (items) => { await gate.promise; return { items: [...items], pending: false }; } } });
  const page = f.service.listPage({ limit: 1 });
  await new Promise(setImmediate);
  f.organization.archived = ["s0"];
  gate.resolve();
  await assert.rejects(page, restart);
});

test("cursor expiry, capacity eviction and malformed cursor request a fresh first page", async () => {
  const f = fixture();
  const first = await f.service.listPage({ limit: 1 });
  f.advance(60_000);
  await assert.rejects(f.service.listPage({ cursor: first.nextCursor }), restart);
  const evicted = await f.service.listPage({ limit: 1 });
  for (let i = 0; i < 8; i += 1) await f.service.listPage({ limit: 1 });
  await assert.rejects(f.service.listPage({ cursor: evicted.nextCursor }), restart);
  await assert.rejects(f.service.listPage({ cursor: "tampered" }), restart);
  await assert.rejects(f.service.listPage({ cursor: "" }), restart);
});

test("only this page enriches titles, keeps upstream titles and forwards pending", async () => {
  const batches = [];
  const f = fixture({ summaryEnricher: { enrich: async (items) => {
    batches.push(ids({ items }));
    return { items: items.map((item) => ({ ...item, title: "recovered", archived: false, workspaceId: "forged" })), pending: true };
  } } }, [row("s0", "upstream"), row("s1", null), row("s2", null)]);
  f.organization.archived = ["s0"];
  const first = await f.service.listPage({ archived: "show", limit: 2 });
  assert.deepEqual(batches, [["s0", "s1"]]);
  assert.deepEqual(first.items.map((item) => item.title), ["upstream", "recovered"]);
  assert.equal(first.items[0].archived, true);
  assert.equal(first.items[0].workspaceId, undefined);
  assert.equal(first.titlesPending, true);
  const second = await f.service.listPage({ archived: "show", limit: 2, cursor: first.nextCursor });
  assert.deepEqual(ids(second), ["s2"]);
  assert.equal(second.hasMore, false);
});

test("page frame budget never loses rows when long titles force a shorter page", async () => {
  const f = fixture({ maxFrameBytes: 20 * 1024 }, Array.from({ length: 35 }, (_, i) => row(`s${i}`, "文".repeat(10000))));
  let cursor;
  const seen = [];
  do {
    const page = await f.service.listPage({ limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    assert.ok(Buffer.byteLength(JSON.stringify({ t: "res", id: "c_1_0123456789ab", ok: true, value: page })) < 20 * 1024);
    assert.ok(page.items.length > 0);
    seen.push(...ids(page));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  assert.deepEqual(seen, Array.from({ length: 35 }, (_, i) => `s${i}`));
});

test("limit is bounded and every successful content mutation expires cached rows and cursors", async () => {
  const f = fixture();
  assert.equal((await f.service.listPage({ limit: 1000 })).items.length, 100);
  await assert.rejects(f.service.listPage({ limit: -1 }), (error) => error.code === "protocol/args-invalid" && !error.retryable);
  for (const mutate of [
    () => f.service.create({}),
    () => f.service.fork({ sessionId: "s0" }),
    () => f.service.rename({ sessionId: "s0", title: "renamed" }),
    () => f.service.prompt({ sessionId: "s0", requestId: "request", mode: "queue", content: [{ type: "text", text: "hello" }] }),
  ]) {
    const first = await f.service.listPage({ limit: 1 });
    const scans = f.scans;
    await mutate();
    await assert.rejects(f.service.listPage({ cursor: first.nextCursor }), restart);
    await f.service.list();
    assert.equal(f.scans, scans + 1);
  }
});

test("search joins snippets with summaries and preserves relevance and subagent filtering", async () => {
  const f = fixture({}, [row("s0", "zero"), row("s1", "one"), { ...row("child"), origin: "subagent" }]);
  f.controller.search = async () => ({ items: [{ sessionId: "s1", snippet: "hit" }, { sessionId: "child", snippet: "hit" }, { sessionId: "s0", snippet: "hit" }], hasMore: true });
  const value = await f.service.search({ query: "hit" });
  assert.deepEqual(ids(value), ["s1", "s0"]);
  assert.deepEqual(value.items.map((item) => item.title), ["one", "zero"]);
  assert.equal(value.hasMore, true);
});
