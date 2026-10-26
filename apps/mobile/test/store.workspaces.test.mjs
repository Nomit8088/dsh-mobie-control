import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createWorkspaceLabel,
  filterSessionsByWorkspace,
  groupPendingByWorkspace,
  groupSessionsByWorkspace,
  groupStartsCollapsed,
  resolveCurrentWorkspace,
  pendingCreateWorkspace,
  shortWorkspacePath,
  UNGROUPED_KEY,
  workspaceActivity,
  workspaceFilterOptions,
  workspaceStripOptions,
} from "../src/store/workspaces.ts";

function workspace(workspaceId, title, path = `D:/projects/${title}`, sessionCount = 0, runningCount) {
  return {
    workspaceId,
    title,
    path,
    sessionCount,
    ...(runningCount === undefined ? {} : { runningCount }),
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-19T00:00:00.000Z",
  };
}

function list(items, options = {}) {
  return {
    items,
    archivedSessionIds: options.archivedSessionIds ?? [],
    ...(options.defaultWorkspaceId === undefined ? {} : { defaultWorkspaceId: options.defaultWorkspaceId }),
  };
}

function session(sessionId, workspaceId) {
  return { sessionId, title: sessionId, ...(workspaceId === undefined ? {} : { workspaceId }) };
}

test("groups follow registry order with Ungrouped last", () => {
  const workspaces = list([workspace("w1", "alpha"), workspace("w2", "beta")]);
  const groups = groupSessionsByWorkspace(
    [session("s3", "w2"), session("s1", "w1"), session("s9")],
    workspaces,
  );
  assert.deepEqual(groups.map((group) => group.key), ["w1", "w2", UNGROUPED_KEY]);
  assert.deepEqual(groups[0].sessions.map((row) => row.sessionId), ["s1"]);
  assert.deepEqual(groups[2].sessions.map((row) => row.sessionId), ["s9"]);
});

test("a stale workspaceId still renders under Ungrouped instead of vanishing", () => {
  const workspaces = list([workspace("w1", "alpha")]);
  const groups = groupSessionsByWorkspace([session("s1", "deleted-workspace")], workspaces);
  // The known-but-empty workspace is still listed (it has a real header), and
  // the stale member lands in Ungrouped rather than being dropped.
  assert.deepEqual(groups.map((group) => group.key), ["w1", UNGROUPED_KEY]);
  const ungrouped = groups.find((group) => group.key === UNGROUPED_KEY);
  assert.deepEqual(ungrouped.sessions.map((row) => row.sessionId), ["s1"], "a session must never disappear from the UI");
});

test("empty Workspaces stay in the group list so their header is honest", () => {
  const workspaces = list([workspace("w1", "alpha"), workspace("w2", "empty")]);
  const groups = groupSessionsByWorkspace([session("s1", "w1")], workspaces);
  assert.deepEqual(groups.map((group) => group.key), ["w1", "w2"]);
  assert.equal(groups[1].sessions.length, 0);
});

test("no Ungrouped bucket is emitted when nothing is ungrouped", () => {
  const workspaces = list([workspace("w1", "alpha")]);
  const groups = groupSessionsByWorkspace([session("s1", "w1")], workspaces);
  assert.equal(groups.some((group) => group.key === UNGROUPED_KEY), false);
});

test("a host without workspace support yields one flat bucket", () => {
  const groups = groupSessionsByWorkspace([session("s1"), session("s2")], null);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, UNGROUPED_KEY);
  assert.equal(groups[0].sessions.length, 2);
});

test("empty filter means everything", () => {
  const workspaces = list([workspace("w1", "alpha")]);
  const sessions = [session("s1", "w1"), session("s2")];
  assert.equal(filterSessionsByWorkspace(sessions, [], workspaces).length, 2);
});

test("filter keeps only selected workspaces and can select Ungrouped alone", () => {
  const workspaces = list([workspace("w1", "alpha"), workspace("w2", "beta")]);
  const sessions = [session("s1", "w1"), session("s2", "w2"), session("s9")];
  assert.deepEqual(filterSessionsByWorkspace(sessions, ["w1"], workspaces).map((row) => row.sessionId), ["s1"]);
  assert.deepEqual(
    filterSessionsByWorkspace(sessions, [UNGROUPED_KEY], workspaces).map((row) => row.sessionId),
    ["s9"],
  );
  assert.deepEqual(
    filterSessionsByWorkspace(sessions, ["w2", UNGROUPED_KEY], workspaces).map((row) => row.sessionId),
    ["s2", "s9"],
  );
});

test("a filter matching nothing returns nothing rather than falling back to everything", () => {
  const workspaces = list([workspace("w1", "alpha")]);
  assert.deepEqual(filterSessionsByWorkspace([session("s1", "w1")], ["w-missing"], workspaces), []);
});

test("filter options count exactly what is on screen and always include Ungrouped", () => {
  const workspaces = list([workspace("w1", "alpha"), workspace("w2", "beta")]);
  const options = workspaceFilterOptions([session("s1", "w1"), session("s9")], workspaces);
  assert.deepEqual(options.map((option) => [option.key, option.sessionCount]), [
    ["w1", 1],
    ["w2", 0],
    [UNGROUPED_KEY, 1],
  ]);
});

test("sheet rows list every registered workspace, empty ones included", () => {
  const workspaces = list([workspace("w1", "alpha"), workspace("w2", "beta"), workspace("w3", "empty")]);
  const options = workspaceStripOptions([session("s1", "w1"), session("s2", "w1")], workspaces, "w1");
  assert.deepEqual(options.map((option) => [option.key, option.sessionCount]), [
    ["w1", 2],
    ["w2", 0],
    ["w3", 0],
  ]);
  // Selecting an empty workspace is how its first session gets created, so it
  // must never be pruned from the picker.
  assert.ok(options.some((option) => option.key === "w3"));
});

test("sheet rows only add Ungrouped when it holds sessions or is current", () => {
  const workspaces = list([workspace("w1", "alpha")]);
  assert.deepEqual(
    workspaceStripOptions([session("s1", "w1")], workspaces, "w1").map((option) => option.key),
    ["w1"],
    "a zero-count Ungrouped row is noise",
  );
  assert.deepEqual(
    workspaceStripOptions([session("s1", "w1"), session("s9")], workspaces, "w1").map((option) => [option.key, option.sessionCount]),
    [["w1", 1], [UNGROUPED_KEY, 1]],
  );
  // Selected while still empty: the row has to exist to show the selection.
  assert.deepEqual(
    workspaceStripOptions([], workspaces, UNGROUPED_KEY).map((option) => option.key),
    ["w1", UNGROUPED_KEY],
  );
  // A host without a workspace registry has no picker rows at all.
  assert.deepEqual(workspaceStripOptions([session("s1")], null, undefined), []);
});

test("the Ungrouped bucket starts collapsed only when it grows past the threshold", () => {
  const small = { key: UNGROUPED_KEY, title: "未分组", sessions: new Array(30).fill(session("s")) };
  const large = { key: UNGROUPED_KEY, title: "未分组", sessions: new Array(31).fill(session("s")) };
  assert.equal(groupStartsCollapsed(small), false);
  assert.equal(groupStartsCollapsed(large), true);
  const named = { key: "w1", title: "alpha", sessions: new Array(100).fill(session("s")) };
  assert.equal(groupStartsCollapsed(named), false, "only the unbounded Ungrouped bucket auto-collapses");
});

test("the create target prefers the remembered choice over the host default", () => {
  const workspaces = list([workspace("w1", "alpha"), workspace("w2", "beta")], { defaultWorkspaceId: "w1" });
  assert.equal(pendingCreateWorkspace(undefined, workspaces)?.workspaceId, "w1");
  assert.equal(pendingCreateWorkspace("w2", workspaces)?.workspaceId, "w2");
  assert.equal(pendingCreateWorkspace(undefined, list([])), undefined);
});

test("the create label explains where a new session will land", () => {
  const workspaces = list([workspace("w1", "alpha")], { defaultWorkspaceId: "w1" });
  assert.equal(createWorkspaceLabel(undefined, workspaces), "alpha");
  assert.equal(createWorkspaceLabel("w-unknown", workspaces), "alpha");
  assert.equal(createWorkspaceLabel(UNGROUPED_KEY, workspaces), "未分组");
  assert.equal(createWorkspaceLabel(undefined, null), "电脑默认");
  assert.equal(createWorkspaceLabel(undefined, list([])), "电脑默认");
});

test("current workspace resolves selected, host default, first registered, and legacy fallback in order", () => {
  const rows = [workspace("w1", "alpha"), workspace("w2", "beta")];
  assert.equal(resolveCurrentWorkspace("w2", list(rows, { defaultWorkspaceId: "w1" })), "w2");
  assert.equal(resolveCurrentWorkspace(undefined, list(rows, { defaultWorkspaceId: "w2" })), "w2");
  assert.equal(resolveCurrentWorkspace("gone", list(rows, { defaultWorkspaceId: "missing" })), "w1");
  assert.equal(resolveCurrentWorkspace(undefined, list([])), UNGROUPED_KEY);
  assert.equal(resolveCurrentWorkspace(undefined, null), undefined);
  assert.equal(resolveCurrentWorkspace(UNGROUPED_KEY, list(rows)), UNGROUPED_KEY);
});

test("pending cards group by their session's workspace", () => {
  const workspaces = list([workspace("w1", "alpha")]);
  const groups = groupPendingByWorkspace(
    [{ workspaceId: "w1" }, { workspaceId: "w1" }, {}],
    workspaces,
  );
  assert.deepEqual(groups.map((group) => [group.key, group.cards.length]), [
    ["w1", 2],
    [UNGROUPED_KEY, 1],
  ]);
});

test("pending grouping degrades to one bucket when the host has no workspaces", () => {
  const groups = groupPendingByWorkspace([{}, {}], null);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].cards.length, 2);
});

test("pending groups omit workspaces with no pending cards", () => {
  const workspaces = list([workspace("w1", "alpha"), workspace("w2", "empty")]);
  const groups = groupPendingByWorkspace([{ workspaceId: "w1" }], workspaces);
  assert.deepEqual(groups.map((group) => group.key), ["w1"]);
});

test("shortWorkspacePath keeps the last two segments", () => {
  assert.equal(shortWorkspacePath("D:\\dev\\agentPrograms\\dsh_mobie"), "…/agentPrograms/dsh_mobie");
  assert.equal(shortWorkspacePath("D:/a"), "D:/a");
});

// ---------------------------------------------------------------------------
// Per-workspace activity (requirement: other workspaces must show 运行中/待审批)
// ---------------------------------------------------------------------------

function pendingCard(sessionId, workspaceId) {
  return { sessionId, ...(workspaceId === undefined ? {} : { workspaceId }) };
}

test("running counts come from the host so unopened workspaces are not reported idle", () => {
  // The phone only holds the CURRENT workspace's page, so `sessions` can say
  // nothing about w2. Without the host count, w2 would look idle.
  const workspaces = list([
    workspace("w1", "alpha", undefined, 3, 1),
    workspace("w2", "beta", undefined, 5, 2),
  ]);
  const activity = workspaceActivity([session("s1", "w1")], [], workspaces, "w1");
  assert.equal(activity.byKey.get("w1").running, 1);
  assert.equal(activity.byKey.get("w2").running, 2, "a workspace with no loaded rows must still report its running sessions");
  assert.equal(activity.total.running, 3);
});

test("pending counts are exact for every workspace and come from the approval cards", () => {
  const workspaces = list([workspace("w1", "alpha", undefined, 1, 0), workspace("w2", "beta", undefined, 1, 0)]);
  const activity = workspaceActivity(
    [],
    [pendingCard("s1", "w1"), pendingCard("s2", "w2"), pendingCard("s3", "w2")],
    workspaces,
    "w1",
  );
  assert.equal(activity.byKey.get("w1").pending, 1);
  assert.equal(activity.byKey.get("w2").pending, 2, "approvals in a workspace the user is not viewing are still counted");
  assert.equal(activity.total.pending, 3);
});

test("a host that publishes no running count stays silent instead of inventing a zero", () => {
  // `runningCount` absent = older bridge. The whole-computer total must be
  // unknown rather than a smaller, confidently-wrong number.
  const workspaces = list([workspace("w1", "alpha", undefined, 2), workspace("w2", "beta", undefined, 2)]);
  const activity = workspaceActivity([session("s1", "w1")], [], workspaces, "w1");
  assert.equal(activity.byKey.get("w1").running, undefined);
  assert.equal(activity.byKey.get("w2").running, undefined);
  assert.equal(activity.total.running, undefined, "a partial sum must never be presented as the total");
});

test("one uncounted workspace makes the whole-computer running total unknown", () => {
  // Mixed host (a workspace row missing the field) must not produce a total that
  // silently omits it.
  const workspaces = list([workspace("w1", "alpha", undefined, 1, 2), workspace("w2", "beta", undefined, 1)]);
  const activity = workspaceActivity([], [], workspaces, "w1");
  assert.equal(activity.byKey.get("w1").running, 2);
  assert.equal(activity.byKey.get("w2").running, undefined);
  assert.equal(activity.total.running, undefined);
});

test("the loaded page is the fallback for the current workspace only", () => {
  const workspaces = list([workspace("w1", "alpha", undefined, 2), workspace("w2", "beta", undefined, 2)]);
  const running = [{ sessionId: "s1", workspaceId: "w1", running: true }];
  const activity = workspaceActivity(running, [], workspaces, "w1");
  assert.equal(activity.byKey.get("w1").running, 1, "the current workspace's own rows are authoritative enough to use");
  assert.equal(activity.byKey.get("w2").running, undefined, "another workspace's rows were never loaded");
});

test("a running session whose workspace is unknown lands in Ungrouped", () => {
  const workspaces = list([workspace("w1", "alpha", undefined, 1, 0)]);
  const activity = workspaceActivity(
    [{ sessionId: "s9", running: true }],
    [pendingCard("s9")],
    workspaces,
    UNGROUPED_KEY,
  );
  assert.equal(activity.byKey.get(UNGROUPED_KEY).running, 1);
  assert.equal(activity.byKey.get(UNGROUPED_KEY).pending, 1);
  assert.equal(activity.total.running, 1);
  assert.equal(activity.total.pending, 1);
});

test("Ungrouped activity is omitted while another workspace is current", () => {
  // Matches `workspaceStripOptions`: Ungrouped only appears when it is selected,
  // because otherwise its count would describe rows the list is not showing.
  const workspaces = list([workspace("w1", "alpha", undefined, 1, 0)]);
  const activity = workspaceActivity([{ sessionId: "s9", running: true }], [], workspaces, "w1");
  assert.equal(activity.byKey.has(UNGROUPED_KEY), false);
  assert.equal(activity.total.running, 0);
});

test("a host without workspaces reports nothing at all", () => {
  const activity = workspaceActivity([session("s1")], [], null, undefined);
  assert.equal(activity.byKey.size, 0);
  assert.equal(activity.total.running, undefined);
  assert.equal(activity.total.pending, 0);
});

test("a malformed host count is treated as unknown, never rendered", () => {
  // `workspace/list` items are not field-validated by the client, so a bad
  // runningCount must degrade to "silent" rather than reach a badge or the total.
  const bad = [
    { ...workspace("w1", "alpha", undefined, 1), runningCount: "3" },
    { ...workspace("w2", "beta", undefined, 1), runningCount: -1 },
    { ...workspace("w3", "gamma", undefined, 1), runningCount: 1.5 },
  ];
  const activity = workspaceActivity([], [], list(bad), "w1");
  for (const key of ["w1", "w2", "w3"]) {
    assert.equal(activity.byKey.get(key).running, undefined, `${key} must not surface a malformed count`);
  }
  assert.equal(activity.total.running, undefined);
});
