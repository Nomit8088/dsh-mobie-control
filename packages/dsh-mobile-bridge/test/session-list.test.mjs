import test from "node:test";
import assert from "node:assert/strict";
import {
  SessionService,
  RAW_LIST_TTL_MS,
  MAX_RAW_LIST_CACHE_ROWS,
  LIST_SNAPSHOT_TTL_MS,
  MAX_LIST_SNAPSHOTS,
} from "../src/sessions.ts";
import { WorkspaceService } from "../src/workspaces.ts";

const row = (id, title = id) => ({ sessionId: id, cwd: "D:/project", projections: { kind: "cached", asOfSeq: 0, values: { title } } });
const ids = (value) => value.items.map((item) => item.sessionId);
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const restart = (error) => error.code === "protocol/args-invalid" && error.retryable === true && error.details?.restart === true;

function workspacesFor({ ownership, archived }) {
  const workspaces = [...new Set(ownership.values())].map((id) => ({ id, title: id, defaultEnvironmentId: id,
    sessionIds: [...ownership].filter(([, owner]) => owner === id).map(([sessionId]) => sessionId), createdAt: "1", updatedAt: "2" }));
  const get = (id) => workspaces.find((workspace) => workspace.id === id);
  return new WorkspaceService({
    list: () => workspaces, get, resolveBySession: (id) => get(ownership.get(id)), archivedSessionIds: archived,
    environments: { mainDirectory: (id) => `D:/${id}`, get: (id) => ({ id, resources: [{ kind: "dir", path: `D:/${id}` }] }) },
  }, undefined);
}

function searchResults(rows, hasMore = false) {
  return async function* () {
    yield { type: "matches", items: rows.map(({ sessionId }) => ({ sessionId, snippet: "hit" })) };
    yield { type: "done", available: true, complete: true, hasMore };
  };
}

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
    searchStream: searchResults([]),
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

test("confirmed blank visibility agrees across archive modes, pages, search and workspace counts", async () => {
  const rows = [
    { ...row("blank-untitled", null), blank: true, running: true },
    { ...row("blank-titled", "manually named draft"), blank: true },
    { ...row("nonblank-untitled", null), blank: false, running: true },
    row("unknown-untitled", null),
    { ...row("archived-blank", "archived draft"), blank: true },
    { ...row("archived-nonblank", null), blank: false },
    row("archived-unknown", null),
    { ...row("child", null), origin: "subagent", blank: false },
    { ...row("other-workspace", null), blank: false },
  ];
  const f = fixture({}, rows);
  f.organization.archived = ["archived-blank", "archived-nonblank", "archived-unknown"];
  f.organization.pinned = ["blank-titled"];
  f.organization.ownership = new Map(rows.map((item) => [item.sessionId, item.sessionId === "other-workspace" ? "w2" : "w1"]));
  f.controller.searchStream = searchResults(rows.toReversed(), true);
  const expectedByMode = {
    hide: ["nonblank-untitled", "unknown-untitled", "other-workspace"],
    show: ["nonblank-untitled", "unknown-untitled", "archived-nonblank", "archived-unknown", "other-workspace"],
    only: ["archived-nonblank", "archived-unknown"],
  };
  for (const [archived, expected] of Object.entries(expectedByMode)) {
    assert.deepEqual(ids(await f.service.list({ archived })), expected, archived);
    const seen = [];
    let cursor;
    do {
      const page = await f.service.listPage({ archived, limit: 1, ...(cursor === undefined ? {} : { cursor }) });
      assert.equal(page.total, expected.length, "hidden blanks cannot inflate the snapshot total");
      assert.equal(page.items.length, 1, "hidden blanks must not leave holes in a page");
      seen.push(...ids(page));
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    assert.deepEqual(seen, expected);
    const search = await f.service.search({ query: "hit", archived });
    assert.deepEqual(ids(search), expected.toReversed(), "filtering must preserve upstream relevance");
    assert.equal(search.hasMore, true, "upstream search continuation is preserved");
  }
  const visible = await f.service.listVisible();
  assert.deepEqual(ids({ items: visible }), expectedByMode.hide);
  assert.equal(visible[0].blank, false);
  assert.equal(Object.hasOwn(visible[1], "blank"), false, "missing metadata remains unknown");
  const workspaces = workspacesFor(f.organization);
  assert.deepEqual(workspaces.list(visible).items.map((item) => [item.workspaceId, item.sessionCount, item.runningCount]), [["w1", 2, 1], ["w2", 1, 0]]);
  const scoped = await f.service.listPage({ workspaceId: "w1" });
  assert.deepEqual(ids(scoped), ["nonblank-untitled", "unknown-untitled"]);
  assert.equal(scoped.total, 2);
  assert.equal(f.scans, 1, "every surface reuses the same upstream scan");
});

test("page-only recovery cannot reclassify false or unknown blank metadata or expand cold scanning", async () => {
  const batches = [];
  const rows = [
    { ...row("hidden", null), blank: true },
    { ...row("false", null), blank: false },
    row("unknown", null),
    ...Array.from({ length: 100 }, (_, i) => row(`cold-${i}`, null)),
  ];
  const f = fixture({ summaryEnricher: { enrich: async (items) => {
    batches.push(ids({ items }));
    return { items: items.map((item) => ({ ...item, title: "recovered", blank: true })), pending: false };
  } } }, rows);
  f.controller.searchStream = searchResults(rows);
  assert.equal((await f.service.list()).items.length, 102);
  assert.equal((await f.service.listVisible()).length, 102);
  assert.equal((await f.service.search({ query: "hit" })).items.length, 102);
  assert.deepEqual(batches, [], "counts, legacy lists and search do not scan cold logs");
  const page = await f.service.listPage({ limit: 2 });
  assert.deepEqual(batches, [["false", "unknown"]], "only the requested visible page can recover titles");
  assert.deepEqual(ids(page), ["false", "unknown"]);
  assert.deepEqual(page.items.map((item) => item.title), ["recovered", "recovered"]);
  assert.equal(page.items[0].blank, false);
  assert.equal(Object.hasOwn(page.items[1], "blank"), false);
  assert.equal(page.total, 102);
  assert.equal(page.hasMore, true);
  assert.equal((await f.service.listVisible()).length, page.total, "recovery cannot change workspace counts");
  assert.equal(rows[1].projections.values.title, null, "recovery cannot mutate cached upstream rows");
});

test("workspace counts, legacy list and first page share a concurrent scan and short TTL", async () => {
  let enrichCalls = 0;
  const f = fixture({ summaryEnricher: { enrich: async (items) => { enrichCalls += 1; return { items: [...items], pending: false }; } } });
  const [visible, legacy, page] = await Promise.all([f.service.listVisible(), f.service.list(), f.service.listPage()]);
  const workspaces = workspacesFor(f.organization);
  assert.deepEqual(workspaces.list(visible).items, []);
  assert.equal(f.scans, 1);
  assert.equal(legacy.items.length, 123);
  assert.equal(page.items.length, 50);
  assert.equal(enrichCalls, 1, "counts and full legacy rows must never recover titles");
  await f.service.list();
  assert.equal(f.scans, 1);
  f.advance(RAW_LIST_TTL_MS);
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
  f.advance(RAW_LIST_TTL_MS);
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
  f.advance(LIST_SNAPSHOT_TTL_MS);
  await assert.rejects(f.service.listPage({ cursor: first.nextCursor }), restart);
  const evicted = await f.service.listPage({ limit: 1 });
  for (let i = 0; i < MAX_LIST_SNAPSHOTS; i += 1) await f.service.listPage({ limit: 1 });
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
  f.controller.searchStream = searchResults([row("s1"), row("child"), row("s0")], true);
  const value = await f.service.search({ query: "hit" });
  assert.deepEqual(ids(value), ["s1", "s0"]);
  assert.deepEqual(value.items.map((item) => item.title), ["one", "zero"]);
  assert.equal(value.hasMore, true);
});

/**
 * Rows spread over `workspaces` hosts containers of `perWorkspace` sessions, plus
 * the ownership map that puts each session in its workspace. The list scan is one
 * upstream call regardless of how many containers it feeds, which is exactly the
 * situation on a real host (~32 workspaces behind a single `controller.list()`).
 */
function workspaceRows(workspaces, perWorkspace = 4) {
  const rows = [];
  const ownership = new Map();
  for (let w = 0; w < workspaces; w += 1) {
    for (let i = 0; i < perWorkspace; i += 1) {
      const id = `w${w}s${i}`;
      rows.push(row(id));
      ownership.set(id, `w${w}`);
    }
  }
  return { rows, ownership };
}

/**
 * Pin the cache policy's INTENT, not just its current value. The behavioural
 * tests below are written against the exported constants so they track whatever
 * the policy is; these bounds are what stop a future edit from quietly sliding
 * the policy back to the values this change existed to fix (1 s scan cache,
 * 8 snapshots). 1 s was measured to never survive a workspace switch; 8 was
 * measured to be below this host's ~32 workspaces.
 */
test("cache policy constants keep the lifetime and capacity the host needs", () => {
  assert.ok(RAW_LIST_TTL_MS >= 30_000, "the scan cache must outlive a human workspace switch");
  assert.ok(RAW_LIST_TTL_MS <= 120_000, "and must stay short enough that outside changes converge");
  assert.ok(LIST_SNAPSHOT_TTL_MS >= RAW_LIST_TTL_MS, "a snapshot must never expire before the scan that fed it");
  assert.ok(MAX_LIST_SNAPSHOTS > 8, "8 snapshots cannot cover the workspaces a user pages through");
  assert.ok(MAX_LIST_SNAPSHOTS >= 32, "capacity must cover this host's ~32 workspaces");
  assert.ok(MAX_RAW_LIST_CACHE_ROWS >= 2_000, "a real 1028-session host must still be cacheable");
});

test("workspace/list counts and two different workspace pages share one cached scan", async () => {
  const { rows, ownership } = workspaceRows(3);
  const f = fixture({}, rows);
  f.organization.ownership = ownership;
  const workspaces = workspacesFor(f.organization);

  // `workspace/list` reads counts from the scan, then a page reads rows from it.
  const visible = await f.service.listVisible();
  assert.equal(f.scans, 1);
  assert.equal(workspaces.list(visible).items[0].sessionCount, 4);

  // Switching workspace is the case the old 1 s cache failed at. Two seconds is
  // longer than that TTL and ordinary for "user taps another workspace", yet it
  // must still cost a single upstream scan for BOTH workspaces.
  f.advance(2000);
  const a = await f.service.listPage({ workspaceId: "w0", limit: 3 });
  const b = await f.service.listPage({ workspaceId: "w1", limit: 3 });
  assert.equal(f.scans, 1, "a workspace switch inside the TTL must reuse the scan");
  assert.deepEqual(ids(a), ["w0s0", "w0s1", "w0s2"]);
  assert.deepEqual(ids(b), ["w1s0", "w1s1", "w1s2"]);
  assert.equal(a.total, 4);
  assert.equal(b.total, 4);
});

test("the scan cache expires exactly at RAW_LIST_TTL_MS on the injected clock", async () => {
  const f = fixture();
  await f.service.listPage({ limit: 1 });
  assert.equal(f.scans, 1);
  f.advance(RAW_LIST_TTL_MS - 1);
  await f.service.listPage({ limit: 1 });
  assert.equal(f.scans, 1, "inside the TTL the scan is reused");
  f.advance(1);
  await f.service.listPage({ limit: 1 });
  assert.equal(f.scans, 2, "at the TTL boundary the next read rescans");
});

test("a bridge mutation retires the cached scan and every live cursor before the next page", async () => {
  const f = fixture();
  const first = await f.service.listPage({ limit: 5 });
  assert.equal(f.scans, 1);
  await f.service.rename({ sessionId: "s0", title: "renamed" });
  await assert.rejects(f.service.listPage({ limit: 5, cursor: first.nextCursor }), restart);
  const next = await f.service.listPage({ limit: 5 });
  assert.equal(f.scans, 2, "bridge-originated changes may never be served stale");
  assert.deepEqual(ids(next), ["s0", "s1", "s2", "s3", "s4"]);
});

test("a snapshot for one workspace survives while another pages, and cursors never cross", async () => {
  const { rows, ownership } = workspaceRows(2, 5);
  const f = fixture({}, rows);
  f.organization.ownership = ownership;
  const a = await f.service.listPage({ workspaceId: "w0", limit: 2 });
  const b = await f.service.listPage({ workspaceId: "w1", limit: 2 });
  assert.deepEqual(ids(a), ["w0s0", "w0s1"]);
  assert.deepEqual(ids(b), ["w1s0", "w1s1"]);
  assert.equal(f.scans, 1, "both workspaces read the same cached scan");

  // Age past the scan TTL before continuing: a snapshot owns its own copy of the
  // rows, so the pending cursors must keep working (without rescanning for rows)
  // even though the scan cache itself has just expired.
  f.advance(RAW_LIST_TTL_MS + 1);
  assert.deepEqual(ids(await f.service.listPage({ workspaceId: "w0", limit: 2, cursor: a.nextCursor })), ["w0s2", "w0s3"]);
  assert.deepEqual(ids(await f.service.listPage({ workspaceId: "w1", limit: 2, cursor: b.nextCursor })), ["w1s2", "w1s3"]);
  assert.equal(f.scans, 1, "continuations never rescan");

  // A cursor belongs to its own scope: crossing them is a restart, never bad rows.
  await assert.rejects(f.service.listPage({ workspaceId: "w1", limit: 2, cursor: a.nextCursor }), restart);
  await assert.rejects(f.service.listPage({ workspaceId: "w0", limit: 2, cursor: b.nextCursor }), restart);
});

test("more than eight workspace snapshots stay live and never evict the workspace still paging", async () => {
  // Deliberately a hard-coded count, not the constant: the point of this test is
  // that a user paging ~a dozen workspaces must not lose one. Writing it against
  // MAX_LIST_SNAPSHOTS would let a regression to 8 pass by shrinking the loop.
  const PLAUSIBLE_WORKSPACES = 12;
  assert.ok(PLAUSIBLE_WORKSPACES > 8, "the scenario must exceed the previous cap");
  const { rows, ownership } = workspaceRows(PLAUSIBLE_WORKSPACES + 1, 3);
  const f = fixture({}, rows);
  f.organization.ownership = ownership;
  const kept = await f.service.listPage({ workspaceId: "w0", limit: 1 });
  // Every other workspace opens its own snapshot. With a cap of 8 the very next
  // workspace would have evicted w0 and forced a spurious restart.
  for (let w = 1; w < PLAUSIBLE_WORKSPACES; w += 1) await f.service.listPage({ workspaceId: `w${w}`, limit: 1 });
  assert.deepEqual(ids(await f.service.listPage({ workspaceId: "w0", limit: 1, cursor: kept.nextCursor })), ["w0s1"]);
  assert.equal(f.scans, 1, "all of those scopes came from one scan");

  // FIFO still holds at the real boundary: one snapshot past the cap retires the
  // oldest, so the cache can never grow without bound.
  for (let w = PLAUSIBLE_WORKSPACES; w < MAX_LIST_SNAPSHOTS; w += 1) await f.service.listPage({ workspaceId: `w${w}`, limit: 1 });
  await f.service.listPage({ workspaceId: "overflow", limit: 1 });
  await assert.rejects(f.service.listPage({ workspaceId: "w0", limit: 1, cursor: kept.nextCursor }), restart);
});

test("a scan over MAX_RAW_LIST_CACHE_ROWS is served in full but never cached", async () => {
  const over = MAX_RAW_LIST_CACHE_ROWS + 1;
  const f = fixture({}, Array.from({ length: over }, (_, i) => row(`s${i}`)));
  assert.equal((await f.service.listPage({ limit: 1 })).total, over);
  assert.equal(f.scans, 1);
  assert.equal((await f.service.listPage({ limit: 1 })).total, over);
  assert.equal(f.scans, 2, "an over-cap scan falls back to per-call scans instead of pinning memory");

  // The bound must never cost rows. Page the whole over-cap scan to EOF and check
  // it yields every row exactly once, in order: correctness is unaffected, only
  // the caching optimisation is skipped.
  const seen = [];
  let cursor;
  do {
    const page = await f.service.listPage({ limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    seen.push(...ids(page));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  assert.equal(seen.length, over, "an over-cap scan is never truncated");
  assert.deepEqual(seen, Array.from({ length: over }, (_, i) => `s${i}`), "and stays complete and ordered");
});
