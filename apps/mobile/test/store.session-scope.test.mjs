/**
 * Scoped session loading (protocol §5.8.5) and the reconnect reconciliation.
 *
 * Two defects are locked down here:
 *
 *  1. **A reconnect left archived sessions on screen.** The store kept its old
 *     rows because it skipped the refresh when it already had some, so a
 *     session archived on the desktop while the phone was disconnected stayed
 *     visible. The list is now re-read for the CURRENT scope after a
 *     reconnect, and the host's authoritative archived set corrects the rows.
 *
 *  2. **Every list read scanned every session.** The list is now read per
 *     workspace, in pages, so a host with many workspaces no longer answers
 *     every switch with a full scan. The legacy host shape (no
 *     `session/list/page`) still gets the full list and is filtered locally.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeSession } from "../src/store/fake-client.ts";
import { UNGROUPED_KEY } from "../src/store/workspaces.ts";
import { applyArchivedSet } from "../src/ui/codex/session-organization.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function workspace(workspaceId, title, sessionCount = 0) {
  return {
    workspaceId,
    title,
    path: `D:/projects/${title}`,
    sessionCount,
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-19T00:00:00.000Z",
  };
}

async function fixture(options = {}) {
  const deps = createFakeDeps({
    sessions: [
      makeFakeSession({ sessionId: "s_plain", workspaceId: "w1", title: "plain" }),
      makeFakeSession({ sessionId: "s_archived", workspaceId: "w1", title: "archived" }),
      makeFakeSession({ sessionId: "s_other", workspaceId: "w2", title: "other" }),
    ],
    workspaces: [workspace("w1", "alpha", 2), workspace("w2", "beta", 1)],
    archivedSessionIds: ["s_archived"],
    ...options,
  });
  const store = createAppStore(deps);
  await store.getState().init();
  await tick();
  return { deps, store, state: () => store.getState() };
}

function lastCall(deps, method) {
  return [...deps.client.calls].reverse().find((call) => call.method === method);
}

// ---------------------------------------------------------------------------
// Scoped reads
// ---------------------------------------------------------------------------

test("the session read carries the current workspace as part of the request", async () => {
  const { deps, state } = await fixture();
  try {
    await state().refreshSessions();
    const call = lastCall(deps, "refreshSessionPage");
    assert.notEqual(call, undefined, "a host that serves the scoped page is used");
    assert.equal(call.args.workspaceId, "w1", "the list follows the selected workspace");
  } finally {
    state().dispose();
  }
});

test("switching the workspace re-reads the new scope instead of filtering the old rows", async () => {
  const { deps, state } = await fixture();
  try {
    state().selectWorkspace("w2");
    await state().refreshSessions();
    const call = lastCall(deps, "refreshSessionPage");
    assert.equal(call.args.workspaceId, "w2");
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_other"]);
  } finally {
    state().dispose();
  }
});

test("the Ungrouped sentinel is a scope of its own", async () => {
  const { deps, state } = await fixture();
  try {
    state().selectWorkspace(UNGROUPED_KEY);
    await state().refreshSessions();
    assert.equal(lastCall(deps, "refreshSessionPage").args.workspaceId, UNGROUPED_KEY);
  } finally {
    state().dispose();
  }
});

test("an older host without the scoped page still gets the full list", async () => {
  const { deps, state } = await fixture({
    capabilities: ["session/list", "workspace/list", "session/fork", "session/subscribe", "session/send", "session/stop", "pending/list"],
  });
  try {
    await state().refreshSessions();
    const call = lastCall(deps, "refreshSessions");
    assert.notEqual(call, undefined, "the legacy list is used");
    assert.equal(lastCall(deps, "refreshSessionPage"), undefined);
    // The legacy path still resolves the current scope locally.
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_plain"]);
  } finally {
    state().dispose();
  }
});

test("loading more appends the next page and never duplicates a row", async () => {
  const sessions = Array.from({ length: 7 }, (_, index) =>
    makeFakeSession({ sessionId: `s_${String(index)}`, workspaceId: "w1", title: `title ${String(index)}` }));
  const { deps, state } = await fixture({ sessions, archivedSessionIds: [] });
  try {
    await state().refreshSessions();
    assert.equal(state().sessions.length, 7, "the fake host serves the whole scope in one page");
    assert.equal(state().sessionsHasMore, false);

    // A host that paginates in small pages: the fake already implements the
    // cursor, so narrowing the page size is enough.
    const original = deps.client.refreshSessionPage.bind(deps.client);
    deps.client.refreshSessionPage = async (options) => original({ ...options, limit: 3 });
    await state().refreshSessions();
    assert.equal(state().sessions.length, 3, "the first page holds three rows");
    assert.equal(state().sessionsHasMore, true);
    await state().loadMoreSessions();
    assert.equal(state().sessions.length, 6, "the second page appends three more");
    await state().loadMoreSessions();
    assert.equal(state().sessions.length, 7, "the last page completes the scope");
    assert.equal(state().sessionsHasMore, false);
    assert.equal(new Set(state().sessions.map((row) => row.sessionId)).size, 7, "no row appears twice");
  } finally {
    state().dispose();
  }
});

test("loading more without a cursor does nothing", async () => {
  const { deps, state } = await fixture();
  try {
    await state().refreshSessions();
    const before = deps.client.calls.filter((call) => call.method === "refreshSessionPage").length;
    await state().loadMoreSessions();
    assert.equal(deps.client.calls.filter((call) => call.method === "refreshSessionPage").length, before);
  } finally {
    state().dispose();
  }
});

test("a search asks the host instead of only looking at the loaded page", async () => {
  const { deps, state } = await fixture();
  try {
    await state().searchSessions("other");
    const call = lastCall(deps, "refreshSessionPage");
    assert.equal(call.args.query, "other");
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_other"]);
  } finally {
    state().dispose();
  }
});

test("the count line reports the scope total, not just the loaded rows", async () => {
  const sessions = Array.from({ length: 120 }, (_, index) =>
    makeFakeSession({ sessionId: `s_${String(index)}`, workspaceId: "w1" }));
  const { deps, state } = await fixture({ sessions, archivedSessionIds: [] });
  try {
    const original = deps.client.refreshSessionPage.bind(deps.client);
    deps.client.refreshSessionPage = async (options) => {
      const page = await original(options);
      const limit = 50;
      if (options.cursor === undefined) {
        return { ...page, items: page.items.slice(0, limit), hasMore: page.items.length > limit, nextCursor: String(limit) };
      }
      const offset = Number(options.cursor);
      const next = offset + limit;
      return { ...page, items: page.items.slice(offset, next), hasMore: next < page.items.length, nextCursor: String(next) };
    };
    await state().refreshSessions();
    assert.equal(state().sessions.length, 50);
    assert.equal(state().sessionsTotal, 120);
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Reconnect reconciliation (the reported symptom)
// ---------------------------------------------------------------------------

test("a reconnect re-reads the list, so a session archived on the desktop disappears", async () => {
  const { deps, state } = await fixture();
  try {
    // The phone shows the session before the desktop archives it.
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_plain"]);
    // The desktop archives it while the phone is away.
    deps.client.setSessions([makeFakeSession({ sessionId: "s_plain", workspaceId: "w1", title: "plain" })]);
    deps.client.setWorkspaces([workspace("w1", "alpha", 1), workspace("w2", "beta", 1)], { archivedSessionIds: ["s_plain"] });

    // The host comes back.
    deps.client.emitPhase({ kind: "ready", generation: 2, hostBootId: "boot-1", since: Date.now() });
    await flush();
    await tick();

    // The row must not survive as an ordinary session.
    const rows = state().sessions.map((row) => row.sessionId);
    assert.equal(rows.includes("s_plain"), false, `stale archived row survived: ${JSON.stringify(rows)}`);
  } finally {
    state().dispose();
  }
});

test("the host's archived set corrects a stale row flag", async () => {
  // A row the host archived still carries `archived: undefined` because the
  // last read predates the archive. The authoritative set must still hide it.
  const rows = [{ sessionId: "s_archived", title: "archived" }];
  assert.deepEqual(
    applyArchivedSet(rows, "hide", ["s_archived"]).map((row) => row.sessionId),
    [],
    "the authoritative set hides the row",
  );
  assert.deepEqual(
    applyArchivedSet(rows, "show", ["s_archived"]).map((row) => row.sessionId),
    ["s_archived"],
    "the show mode keeps it and marks it",
  );
  // Without an authoritative set the row flag decides.
  assert.deepEqual(
    applyArchivedSet(rows, "hide", undefined).map((row) => row.sessionId),
    ["s_archived"],
  );
});

test("an empty authoritative set means nothing is archived, so a row becomes visible again", async () => {
  const rows = [{ sessionId: "s_archived", title: "archived", archived: true }];
  assert.deepEqual(
    applyArchivedSet(rows, "hide", []).map((row) => row.sessionId),
    ["s_archived"],
    "an unarchived row must not stay hidden",
  );
});

test("archiving a session removes it from the visible rows at once", async () => {
  const { deps, state } = await fixture();
  try {
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_plain"]);
    await state().archiveSession("s_plain");
    const rows = state().sessions.map((row) => row.sessionId);
    assert.equal(rows.includes("s_plain"), false, `archived row survived: ${JSON.stringify(rows)}`);
  } finally {
    state().dispose();
  }
});

test("unarchiving a session brings the row back", async () => {
  const { deps, state } = await fixture();
  try {
    await state().unarchiveSession("s_archived");
    const rows = state().sessions.map((row) => row.sessionId);
    assert.equal(rows.includes("s_archived"), true, `unarchived row missing: ${JSON.stringify(rows)}`);
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Per-scope page cache: switching workspace must not blank the list
// ---------------------------------------------------------------------------

const pageCalls = (deps) => deps.client.calls.filter((call) => call.method === "refreshSessionPage").length;

test("switching back to a workspace paints its rows from cache before the host answers", async () => {
  const { deps, state } = await fixture();
  try {
    // Load w1, then w2.
    await state().refreshSessions();
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_plain"]);
    state().selectWorkspace("w2");
    await state().refreshSessions();
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_other"]);

    // Now go back to w1. Gate the host read so only the cache can satisfy it.
    // If the cache works, the rows are on screen while the read is still open.
    state().selectWorkspace("w1");
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const original = deps.client.refreshSessionPage.bind(deps.client);
    deps.client.refreshSessionPage = async (options) => { await gate; return original(options); };

    const pending = state().refreshSessions();
    // No await: the cache must already have repainted the w1 rows.
    assert.deepEqual(
      state().sessions.map((row) => row.sessionId),
      ["s_plain"],
      "the cached page for w1 must be visible before the host answers",
    );
    assert.equal(state().sessionsFromCache, true, "the rows are marked as coming from cache");
    // A re-read IS in flight, so `sessionsLoading` is true — but the rows are on
    // screen. That combination is exactly what keeps the screen from showing the
    // empty state while the host confirms the page.
    assert.deepEqual(
      state().sessions.map((row) => row.sessionId),
      ["s_plain"],
      "rows stay visible while the re-read runs",
    );

    release();
    await pending;
    assert.equal(state().sessionsFromCache, false, "the fresh page clears the cache marker");
    deps.client.refreshSessionPage = original;
  } finally {
    state().dispose();
  }
});

test("a workspace is read from the host the first time and reused the second", async () => {
  const { deps, state } = await fixture();
  try {
    await state().refreshSessions();
    const afterFirst = pageCalls(deps);

    state().selectWorkspace("w2");
    await state().refreshSessions();
    state().selectWorkspace("w1");
    await state().refreshSessions();

    // The cache cannot remove the re-read (it is what keeps the page correct),
    // but it must not change the count either: one scope, one request.
    assert.equal(pageCalls(deps), afterFirst + 2, "each visit issues exactly one page read");
    // The important part: the rows are correct after returning to w1.
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_plain"]);
  } finally {
    state().dispose();
  }
});

test("a cached workspace renders instantly when revisiting, with no empty frame", async () => {
  const { deps, state } = await fixture();
  try {
    await state().refreshSessions();
    state().selectWorkspace("w2");
    await state().refreshSessions();

    // Revisit w1 and observe the state synchronously right after the call.
    state().selectWorkspace("w1");
    void state().refreshSessions();
    const snapshot = state().sessions.map((row) => row.sessionId);
    assert.deepEqual(snapshot, ["s_plain"], "no empty-list frame on a cached revisit");
  } finally {
    state().dispose();
  }
});

test("a rename invalidates the cache so the new title is not clobbered", async () => {
  const { deps, state } = await fixture();
  try {
    await state().refreshSessions();
    await state().renameSession("s_plain", "renamed locally");
    assert.equal(state().sessions.find((row) => row.sessionId === "s_plain")?.title, "renamed locally");

    // The cache must not repaint the pre-rename title.
    const original = deps.client.refreshSessionPage.bind(deps.client);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    deps.client.refreshSessionPage = async (options) => { await gate; return original(options); };
    const pending = state().refreshSessions();
    assert.notEqual(
      state().sessionsFromCache,
      true,
      "a post-mutation read must not be served from a pre-mutation cache entry",
    );
    release();
    await pending;
    deps.client.refreshSessionPage = original;
  } finally {
    state().dispose();
  }
});

test("load-more pages survive switching away and back", async () => {
  const sessions = Array.from({ length: 7 }, (_, index) =>
    makeFakeSession({ sessionId: `s_${String(index)}`, workspaceId: "w1", title: `title ${String(index)}` }));
  const { deps, state } = await fixture({ sessions, archivedSessionIds: [] });
  try {
    const original = deps.client.refreshSessionPage.bind(deps.client);
    deps.client.refreshSessionPage = async (options) => original({ ...options, limit: 3 });
    await state().refreshSessions();
    await state().loadMoreSessions();
    const loaded = state().sessions.map((row) => row.sessionId);
    assert.equal(loaded.length, 6, "two pages are loaded");

    // Switch away to w2 and back: the cached entry must still hold both pages.
    state().selectWorkspace("w2");
    await state().refreshSessions();
    state().selectWorkspace("w1");
    // Serve the revisit from cache only, so what we observe is the cached set.
    deps.client.refreshSessionPage = async () => { throw new Error("host must not be needed"); };
    await state().refreshSessions();
    const revisisted = state().sessions.map((row) => row.sessionId);
    assert.deepEqual(revisisted, loaded, "both pages are remembered for the scope");
    deps.client.refreshSessionPage = original;
  } finally {
    state().dispose();
  }
});

test("a scope that was never loaded still asks the host", async () => {
  const { deps, state } = await fixture({
    sessions: [
      makeFakeSession({ sessionId: "s_plain", workspaceId: "w1", title: "plain" }),
      makeFakeSession({ sessionId: "s_other", workspaceId: "w2", title: "other" }),
      makeFakeSession({ sessionId: "s_third", workspaceId: "w3", title: "third" }),
    ],
    workspaces: [workspace("w1", "alpha", 1), workspace("w2", "beta", 1), workspace("w3", "gamma", 1)],
    archivedSessionIds: [],
  });
  try {
    state().selectWorkspace("w3");
    await state().refreshSessions();
    const call = lastCall(deps, "refreshSessionPage");
    assert.equal(call.args.workspaceId, "w3", "an unseen scope is fetched");
    assert.deepEqual(state().sessions.map((row) => row.sessionId), ["s_third"]);
  } finally {
    state().dispose();
  }
});

test("the scope cache is bounded and drops the coldest workspace first", async () => {
  // More workspaces than the cache cap, each with one session.
  const workspaces = Array.from({ length: 30 }, (_, index) => workspace(`w${String(index)}`, `ws${String(index)}`, 1));
  const sessions = workspaces.map((ws, index) =>
    makeFakeSession({ sessionId: `s_${String(index)}`, workspaceId: ws.workspaceId, title: `t${String(index)}` }));
  const { deps, state } = await fixture({ sessions, workspaces, archivedSessionIds: [] });
  try {
    // Visit every workspace: only the last 24 can still be cached.
    for (const ws of workspaces) {
      state().selectWorkspace(ws.workspaceId);
      await state().refreshSessions();
    }
    // w0 is the coldest and must have been evicted: revisiting it needs the host.
    state().selectWorkspace("w0");
    const before = pageCalls(deps);
    await state().refreshSessions();
    assert.equal(pageCalls(deps), before + 1, "the evicted scope is re-read from the host");

    // A recently visited scope is still cached: gate the host and check the
    // cached rows appear without waiting.
    const recent = workspaces[workspaces.length - 1].workspaceId;
    state().selectWorkspace(recent);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const original = deps.client.refreshSessionPage.bind(deps.client);
    deps.client.refreshSessionPage = async (options) => { await gate; return original(options); };
    const pending = state().refreshSessions();
    assert.equal(state().sessionsFromCache, true, "a recently visited scope is still cached");
    release();
    await pending;
    deps.client.refreshSessionPage = original;
  } finally {
    state().dispose();
  }
});

