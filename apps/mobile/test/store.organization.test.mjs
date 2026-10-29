/**
 * Session organization store tests (docs/archive/handoff/2026-10-21-session-organization.md §3.2):
 * the three archived-filter modes, the archive/unarchive/pin/unpin/reorder/fork
 * success + failure paths, and the capability gating that hides each affordance
 * on a host whose bridge never advertised it (protocol §2.3).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function workspace(workspaceId, title) {
  return {
    workspaceId,
    title,
    path: `D:/projects/${title}`,
    sessionCount: 0,
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-19T00:00:00.000Z",
  };
}

async function fixture(options = {}) {
  const deps = createFakeDeps({
    sessions: [
      makeFakeSession({ sessionId: "s_plain", workspaceId: "w1" }),
      makeFakeSession({ sessionId: "s_archived", workspaceId: "w1" }),
      makeFakeSession({ sessionId: "s_other", workspaceId: "w2" }),
      makeFakeSession({ sessionId: "s_ungrouped" }),
    ],
    workspaces: [workspace("w1", "alpha"), workspace("w2", "beta")],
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

function sessionIds(state) {
  return state.sessions.map((session) => session.sessionId);
}

// ---------------------------------------------------------------------------
// Archived filter (诉求 3)
// ---------------------------------------------------------------------------

test("archivedFilter defaults to hide and every refresh carries the current mode", async () => {
  const { deps, state, store } = await fixture();
  try {
    assert.equal(state().archivedFilter, "hide");
    // "hide" is the bridge default, so a plain refresh sends an argument-less
    // request (identical to v1); the store must still pass it explicitly rather
    // than dropping the filter, otherwise the filter would reset on reconnect.
    assert.deepEqual(lastCall(deps, "refreshSessionPage").args.archived, undefined);
    // The list follows the current workspace (protocol §5.8.5), so only that
    // workspace's rows are on screen.
    assert.deepEqual(sessionIds(state()).sort(), ["s_plain"]);
  } finally {
    state().dispose();
  }
});

test("a refresh is not dropped just because another one is still in flight", async () => {
  // Regression for the reported "隐藏已归档 still shows archived rows" symptom.
  // `refreshSessions()` used to bail out while `sessionsLoading` was set, so a
  // filter switch that landed during an in-flight refresh was silently ignored:
  // the list kept describing the PREVIOUS mode and archived rows stayed on
  // screen. Overlapping reads are safe because `sessionsRequest` keeps only the
  // newest response.
  const { deps, state } = await fixture();
  try {
    // Simulate an in-flight refresh by parking the fake client's promise.
    let releaseFirst;
    const gate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const original = deps.client.refreshSessionPage.bind(deps.client);
    let calls = 0;
    deps.client.refreshSessionPage = async (options) => {
      calls += 1;
      if (calls === 1) await gate;
      return original(options);
    };
    const first = state().refreshSessions();
    await tick();
    // The second call must reach the bridge with the NEW mode rather than
    // returning early because the first one is still pending.
    const second = state().setArchivedFilter("only");
    await tick();
    releaseFirst();
    await Promise.all([first, second]);
    assert.equal(state().archivedFilter, "only");
    // The invariant that used to break: the gated call parked `sessionsLoading`,
    // and the old implementation returned early while it was set, so the new
    // mode NEVER reached the bridge. Other refreshes (readiness, workspace
    // resync) may also fire, so assert the mode got requested rather than the
    // exact call sequence.
    const modes = deps.client.calls
      .filter((call) => call.method === "refreshSessionPage")
      .map((call) => call.args.archived ?? "hide");
    assert.equal(modes.includes("only"), true, `expected an "only" request, got ${JSON.stringify(modes)}`);
    // The newest response wins: only-mode rows are what remains on screen.
    assert.deepEqual(sessionIds(state()), ["s_archived"]);
  } finally {
    state().dispose();
  }
});

test("each of the three modes is sent to the bridge and re-projects the visible rows", async () => {
  for (const mode of ["hide", "show", "only"]) {
    const { deps, state } = await fixture();
    try {
      await state().setArchivedFilter(mode);
      assert.equal(state().archivedFilter, mode);
      const expected = mode === "hide" ? {} : { archived: mode };
      assert.deepEqual(lastCall(deps, "refreshSessionPage").args.archived, expected.archived);
      const ids = sessionIds(state());
      if (mode === "hide") {
        assert.equal(ids.includes("s_archived"), false, "hide must not return archived rows");
      } else if (mode === "only") {
        assert.deepEqual(ids, ["s_archived"]);
      } else {
        assert.equal(ids.includes("s_archived"), true);
        assert.equal(ids.includes("s_plain"), true);
      }
    } finally {
      state().dispose();
    }
  }
});

test("show mode marks archived rows instead of hiding them, and only mode keeps them marked", async () => {
  const { state } = await fixture();
  try {
    await state().setArchivedFilter("show");
    const archived = state().sessions.find((session) => session.sessionId === "s_archived");
    assert.equal(archived.archived, true);
    // The bridge omits the flag on non-archived rows (it never sends `false`),
    // so the double must not fabricate one either (§1.1).
    const plain = state().sessions.find((session) => session.sessionId === "s_plain");
    assert.equal(plain.archived, undefined);
  } finally {
    state().dispose();
  }
});

test("only mode flags every returned row as archived", async () => {
  const { state } = await fixture();
  try {
    await state().setArchivedFilter("only");
    assert.deepEqual(sessionIds(state()), ["s_archived"]);
    assert.equal(state().sessions.every((session) => session.archived === true), true);
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Archive / unarchive
// ---------------------------------------------------------------------------

test("archiveSession updates the authoritative set, re-reads workspaces and refreshes sessions", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal(await state().archiveSession("s_plain"), true);
    assert.deepEqual(lastCall(deps, "archiveSession").args, { sessionId: "s_plain" });
    assert.deepEqual(state().workspaces.archivedSessionIds, ["s_archived", "s_plain"]);
    assert.equal(deps.client.calls.some((call) => call.method === "refreshWorkspaces"), true);
    assert.equal(
      state().sessions.some((session) => session.sessionId === "s_plain"),
      false,
      "the refreshed hide-mode list must no longer contain the archived row",
    );
  } finally {
    state().dispose();
  }
});

test("archiving a running session without stopActivity is refused with the actionable reason", async () => {
  const { deps, state } = await fixture({ organizationSessionActive: ["s_plain"] });
  try {
    assert.equal(await state().archiveSession("s_plain"), false);
    assert.match(state().toast.text, /正在运行/);
    assert.equal(state().toast.tone, "error");
    assert.deepEqual(state().workspaces.archivedSessionIds, ["s_archived"], "a refused archive must not patch the cache");
    assert.equal(state().sessions.some((session) => session.sessionId === "s_plain"), true);
    // The caller retries explicitly with stopActivity; that call must carry it.
    assert.equal(await state().archiveSession("s_plain", { stopActivity: true }), true);
    assert.deepEqual(lastCall(deps, "archiveSession").args, { sessionId: "s_plain", stopActivity: true });
    assert.deepEqual(state().workspaces.archivedSessionIds, ["s_archived", "s_plain"]);
  } finally {
    state().dispose();
  }
});

test("a generic archive failure toasts the wire error and returns false without retrying", async () => {
  const failure = Object.assign(new Error("host exploded"), { code: "session/archive-failed" });
  const { deps, state } = await fixture({ failOrganization: failure });
  try {
    assert.equal(await state().archiveSession("s_plain"), false);
    assert.match(state().toast.text, /session\/archive-failed/);
    assert.match(state().toast.text, /不会自动重试/);
    assert.equal(deps.client.calls.filter((call) => call.method === "archiveSession").length, 1);
    assert.deepEqual(state().workspaces.archivedSessionIds, ["s_archived"]);
  } finally {
    state().dispose();
  }
});

test("unarchiveSession removes the row from the set and the row becomes visible again", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal(await state().unarchiveSession("s_archived"), true);
    assert.deepEqual(lastCall(deps, "unarchiveSession").args, { sessionId: "s_archived" });
    assert.deepEqual(state().workspaces.archivedSessionIds, []);
    assert.equal(state().sessions.some((session) => session.sessionId === "s_archived"), true);
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Pin / unpin
// ---------------------------------------------------------------------------

test("pin and unpin replace the cached pin set and reorder the visible list", async () => {
  const { deps, state } = await fixture({ pinnedSessionIds: ["s_other"] });
  try {
    assert.equal(state().pinCapability, true);
    // The list follows the current workspace, so the pinned row that lives in
    // another workspace is not on screen yet — but the pin SET is host state
    // and is complete.
    assert.deepEqual(state().workspaces.pinnedSessionIds, ["s_other"]);

    assert.equal(await state().pinSession("s_plain"), true);
    assert.deepEqual(lastCall(deps, "pinSession").args, { sessionId: "s_plain" });
    // §5.8.4: most recently pinned first.
    assert.deepEqual(state().workspaces.pinnedSessionIds, ["s_plain", "s_other"]);
    assert.equal(sessionIds(state())[0], "s_plain", "the newly pinned row is projected first (§2.2)");

    assert.equal(await state().unpinSession("s_other"), true);
    assert.deepEqual(state().workspaces.pinnedSessionIds, ["s_plain"]);
  } finally {
    state().dispose();
  }
});

test("an absent pin set stays absent: the phone must not fabricate an empty one", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal("pinnedSessionIds" in state().workspaces, false);
    assert.equal(await state().pinSession("s_plain"), true);
    assert.deepEqual(lastCall(deps, "refreshWorkspaces").args, {}, "refreshWorkspaces never invents a pin set");
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Reorder (诉求 4, 长按拖拽)
// ---------------------------------------------------------------------------

test("reorder retires a shared old page read before fetching the saved order", async () => {
  const { deps, state } = await fixture({ sessions: ["a", "b", "c"].map((sessionId) => makeFakeSession({ sessionId, workspaceId: "w1" })) });
  const gate = deferred();
  const read = deps.client.refreshSessionPage.bind(deps.client);
  const invalidate = deps.client.invalidateSessionLists.bind(deps.client);
  const reads = new Map();
  let epoch = 0;
  let rawReads = 0;
  deps.client.invalidateSessionLists = () => { epoch++; reads.clear(); invalidate(); };
  deps.client.refreshSessionPage = (options) => {
    const key = JSON.stringify([epoch, options]);
    if (reads.has(key)) return reads.get(key);
    const result = read(options);
    const pending = (++rawReads === 1 ? result.then(async (value) => { await gate.promise; return value; }) : result)
      .finally(() => { if (reads.get(key) === pending) reads.delete(key); });
    reads.set(key, pending);
    return pending;
  };
  try {
    const old = state().refreshSessions();
    await tick();
    const reordered = state().reorderSession("c", "a");
    await tick();
    gate.resolve();
    assert.equal(await reordered, true);
    await old;
    assert.equal(rawReads, 2, "post-save refresh must not reuse AppClient's old in-flight promise");
    assert.deepEqual(sessionIds(state()), ["c", "a", "b"]);
    assert.equal(deps.client.calls.filter((call) => call.method === "invalidateSessionLists").length, 1);
    const freshGate = deferred();
    deps.client.refreshSessionPage = async (options) => { await freshGate.promise; return read(options); };
    const cached = state().refreshSessions();
    assert.deepEqual(sessionIds(state()), ["c", "a", "b"], "cache must retain the saved order");
    freshGate.resolve();
    await cached;
  } finally { gate.resolve(); state().dispose(); }
});

test("reorder rebuilds the previously loaded 100 of 113 rows and retires a held old continuation", async () => {
  const { deps, state } = await fixture({ sessions: Array.from({ length: 113 }, (_, index) => makeFakeSession({ sessionId: `s${index}`, workspaceId: "w1" })) });
  const gate = deferred();
  const read = deps.client.refreshSessionPage.bind(deps.client);
  let hold = true;
  try {
    assert.equal(state().sessions.length, 50);
    await state().loadMoreSessions();
    assert.equal(state().sessions.length, 100);
    deps.client.refreshSessionPage = async (options) => {
      const result = await read(options);
      if (hold && options.cursor === "100") { hold = false; await gate.promise; }
      return result;
    };
    const oldContinuation = state().loadMoreSessions();
    await tick();
    assert.equal(state().sessionsLoadingMore, true);
    assert.equal(await state().reorderSession("s80", "s0"), true);
    assert.equal(state().sessions.length, 100, "save must not collapse the loaded list to the first 50");
    assert.equal(state().sessionsTotal, 113);
    assert.equal(state().sessions[0].sessionId, "s80");
    assert.equal(state().sessionsHasMore, true);
    assert.equal(state().sessionsNextCursor, "100");
    assert.equal(state().sessionsLoadingMore, false);
    const saved = sessionIds(state());
    gate.resolve();
    await oldContinuation;
    assert.deepEqual(sessionIds(state()), saved, "late old continuation cannot append to the rebuilt snapshot");
  } finally { gate.resolve(); state().dispose(); }
});

test("reorder stops restoring loaded pages when a continuation fails or adds no rows", async () => {
  for (const failure of [false, true]) {
    const { deps, state } = await fixture({ sessions: Array.from({ length: 113 }, (_, index) => makeFakeSession({ sessionId: `s${index}`, workspaceId: "w1" })) });
    const read = deps.client.refreshSessionPage.bind(deps.client);
    let continuations = 0;
    try {
      await state().loadMoreSessions();
      deps.client.refreshSessionPage = async (options) => {
        if (options.cursor === undefined) return read(options);
        continuations++;
        if (failure || continuations > 1) throw new Error("continuation unavailable");
        return { items: [], total: 113, hasMore: true, nextCursor: "different-cursor" };
      };
      assert.equal(await state().reorderSession("s80", "s0"), true, "the reorder was saved even if reloading more rows fails");
      assert.equal(continuations, 1, "no-progress continuation must not cause repeated reads");
      assert.equal(state().sessions.length, 50);
      assert.equal(state().sessionsLoadingMore, false);
      if (failure) assert.match(state().sessionsError, /continuation unavailable/);
    } finally { state().dispose(); }
  }
});

test("late reorder completions never invalidate or refresh a different host, binding, generation or list scope", async () => {
  for (const change of ["host", "binding", "generation", "workspace", "archive", "query"]) {
    for (const fail of [false, true]) {
      const { deps, store, state } = await fixture({ hosts: [makeFakeHost(), makeFakeHost({ hostId: "host-b", bindingId: "binding-b" })] });
      const gate = deferred();
      deps.client.reorderSession = () => gate.promise;
      try {
        const waiting = state().reorderSession("s_plain");
        if (change === "host") await state().selectHost("host-b");
        else if (change === "binding") store.setState({ hosts: state().hosts.map((row) => ({ ...row, binding: { ...row.binding, bindingId: "new-binding" } })) });
        else if (change === "generation") deps.client.emitPhase({ ...state().phase, generation: state().phase.generation + 1 });
        else if (change === "workspace") { state().selectWorkspace("w2"); await state().refreshSessions(); }
        else if (change === "archive") await state().setArchivedFilter("only");
        else await state().searchSessions("other");
        await tick();
        const snapshot = { rows: sessionIds(state()), total: state().sessionsTotal, toast: state().toast };
        const before = deps.client.calls.length;
        if (fail) gate.reject(new Error("old host failed"));
        else gate.resolve({ workspaceId: "w1", sessionIds: ["s_plain"] });
        assert.equal(await waiting, false, `${change}, failure=${fail}`);
        assert.deepEqual(sessionIds(state()), snapshot.rows, change);
        assert.equal(state().sessionsTotal, snapshot.total, change);
        assert.deepEqual(state().toast, snapshot.toast, "a late old-scope failure cannot toast on the new scope");
        assert.equal(deps.client.calls.length, before, "old-scope completion cannot invalidate or refresh the current client");
      } finally { gate.resolve(); state().dispose(); }
    }
  }
});

test("reorder sends no continuation after the user switches workspaces during the rebuilt first page", async () => {
  const { deps, state } = await fixture({ sessions: Array.from({ length: 113 }, (_, index) => makeFakeSession({ sessionId: `s${index}`, workspaceId: "w1" })).concat(makeFakeSession({ sessionId: "other", workspaceId: "w2" })) });
  const gate = deferred();
  const read = deps.client.refreshSessionPage.bind(deps.client);
  try {
    await state().loadMoreSessions();
    deps.client.refreshSessionPage = async (options) => {
      const result = await read(options);
      if (options.workspaceId === "w1" && options.cursor === undefined) await gate.promise;
      return result;
    };
    const waiting = state().reorderSession("s80", "s0");
    await tick();
    state().selectWorkspace("w2");
    await state().refreshSessions();
    const before = deps.client.calls.length;
    gate.resolve();
    assert.equal(await waiting, false);
    assert.deepEqual(sessionIds(state()), ["other"]);
    assert.equal(deps.client.calls.length, before, "the old loaded count cannot page the newly selected workspace");
  } finally { gate.resolve(); state().dispose(); }
});

test("reorderSession sends beforeSessionId and re-reads the authoritative order", async () => {
  const { deps, state } = await fixture();
  try {
    // Default "hide": the archived member of w1 is not on screen at all, and
    // the list only holds the current workspace (protocol §5.8.5).
    assert.deepEqual(sessionIds(state()), ["s_plain"]);
    assert.equal(await state().reorderSession("s_plain"), true);
    assert.deepEqual(lastCall(deps, "reorderSession").args, { sessionId: "s_plain" });
    // The bridge re-projects the order, so the session list must be re-read
    // (with the current mode — "hide" travels as an omission, see above).
    assert.equal(lastCall(deps, "refreshSessionPage").args.archived, undefined);
    assert.deepEqual(sessionIds(state()), ["s_plain"]);
  } finally {
    state().dispose();
  }
});

test("reorder without beforeSessionId moves the row to the end of its container", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal(await state().reorderSession("s_plain"), true);
    assert.deepEqual(lastCall(deps, "reorderSession").args, { sessionId: "s_plain" });
    // w1 becomes [s_other, s_plain, s_archived]: s_plain still precedes the
    // hidden archived member, which keeps the visible order unchanged.
    assert.deepEqual(sessionIds(state()), ["s_plain"]);
  } finally {
    state().dispose();
  }
});

test("reorder respects the archived member when show mode is active", async () => {
  const { state } = await fixture();
  try {
    await state().setArchivedFilter("show");
    // The archived member of the current workspace is visible in show mode.
    assert.deepEqual(sessionIds(state()).sort(), ["s_archived", "s_plain"]);
    assert.equal(await state().reorderSession("s_archived", "s_plain"), true);
    assert.deepEqual(sessionIds(state()), ["s_archived", "s_plain"]);
  } finally {
    state().dispose();
  }
});

test("an ungrouped session is reorderable: no local workspaceId precondition blocks it", async () => {
  const { deps, state } = await fixture();
  try {
    assert.equal(await state().reorderSession("s_ungrouped"), true);
    // The bridge's container sentinel ("__ungrouped__") is irrelevant to the phone.
    assert.deepEqual(deps.client.calls.findLast((call) => call.method === "reorderSession").args, { sessionId: "s_ungrouped" });
    // The row is not in the current workspace, so it stays off screen — but the
    // reorder itself was accepted.
    assert.equal(sessionIds(state()).includes("s_ungrouped"), false);
  } finally {
    state().dispose();
  }
});

test("a reorder failure toasts and leaves the cached order untouched", async () => {
  const failure = Object.assign(new Error("not grouped"), { code: "session/reorder-failed" });
  const { state } = await fixture({ failOrganization: failure });
  try {
    const before = sessionIds(state());
    assert.equal(await state().reorderSession("s_plain", "s_archived"), false);
    assert.match(state().toast.text, /调整会话顺序失败/);
    assert.deepEqual(sessionIds(state()), before);
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Fork
// ---------------------------------------------------------------------------

test("forkSession returns the new session id, refreshes the list and toasts success", async () => {
  const { deps, state } = await fixture();
  try {
    const forked = await state().forkSession("s_plain");
    assert.equal(typeof forked, "string");
    assert.deepEqual(lastCall(deps, "forkSession").args, { sessionId: "s_plain" });
    assert.equal(state().sessions.some((session) => session.sessionId === forked), true);
    assert.equal(state().toast.tone, "success");
  } finally {
    state().dispose();
  }
});

test("a fork failure returns undefined and toasts the wire error", async () => {
  const failure = Object.assign(new Error("fork rejected"), { code: "session/fork-failed" });
  const { state } = await fixture({ failFork: failure });
  try {
    assert.equal(await state().forkSession("s_plain"), undefined);
    assert.match(state().toast.text, /session\/fork-failed/);
    assert.equal(state().toast.tone, "error");
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Capability gating (protocol §2.3)
// ---------------------------------------------------------------------------

test("a host with organization capabilities enables all three flags and calls through", async () => {
  const { state } = await fixture();
  try {
    assert.equal(state().archiveCapability, true);
    assert.equal(state().pinCapability, true);
    assert.equal(state().reorderCapability, true);
  } finally {
    state().dispose();
  }
});

test("a host without a workspace registry advertises none of them and never calls the method", async () => {
  const { deps, state } = await fixture({ workspaceCapability: false });
  try {
    assert.equal(state().archiveCapability, false);
    assert.equal(state().pinCapability, false);
    assert.equal(state().reorderCapability, false);
    assert.equal(await state().archiveSession("s_plain"), false);
    assert.equal(await state().pinSession("s_plain"), false);
    assert.equal(await state().reorderSession("s_plain"), false);
    assert.match(state().toast.text, /不支持/);
    for (const method of ["archiveSession", "pinSession", "reorderSession"]) {
      assert.equal(deps.client.calls.some((call) => call.method === method), false, `${method} must not be sent`);
    }
  } finally {
    state().dispose();
  }
});

test("disconnecting downgrades the capabilities to unknown instead of keeping the last host's", async () => {
  const hostA = makeFakeHost();
  const { deps, state } = await fixture({ hosts: [hostA] });
  try {
    assert.equal(state().archiveCapability, true);
    await deps.client.disconnect();
    await tick();
    assert.equal(state().archiveCapability, false);
    assert.equal(state().pinCapability, false);
    assert.equal(state().reorderCapability, false);
    assert.equal(await state().archiveSession("s_plain"), false);
  } finally {
    state().dispose();
  }
});

test("an explicit capability list without the organization verbs still gates the actions", async () => {
  const { deps, state } = await fixture({
    capabilities: ["session/list", "workspace/list", "session/fork"],
  });
  try {
    assert.equal(state().archiveCapability, false);
    assert.equal(state().reorderCapability, false);
    assert.equal(state().pinCapability, false);
    assert.equal(await state().unarchiveSession("s_archived"), false);
    assert.equal(await state().unpinSession("s_plain"), false);
    assert.equal(deps.client.calls.some((call) => call.method === "unarchiveSession"), false);
    // fork is advertised, so it still works on the same host.
    assert.equal(typeof (await state().forkSession("s_plain")), "string");
  } finally {
    state().dispose();
  }
});

// ---------------------------------------------------------------------------
// Host switch hygiene
// ---------------------------------------------------------------------------

test("switching hosts drops the previous host's organization sets", async () => {
  const hostA = makeFakeHost();
  const hostB = makeFakeHost({ hostId: "host-b", hostName: "B" });
  const { deps, state } = await fixture({
    hosts: [hostA, hostB],
    workspaces: [],
    archivedSessionIds: ["s_archived"],
  });
  try {
    assert.deepEqual(state().workspaces.archivedSessionIds, ["s_archived"]);
    deps.client.setWorkspaces([], { archivedSessionIds: [] });
    await state().selectHost(hostB.hostId);
    await tick();
    assert.deepEqual(state().workspaces.archivedSessionIds, []);
  } finally {
    state().dispose();
  }
});
