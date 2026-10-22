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
  workspaceFilterOptions,
  workspaceStripOptions,
} from "../src/store/workspaces.ts";

function workspace(workspaceId, title, path = `D:/projects/${title}`, sessionCount = 0) {
  return {
    workspaceId,
    title,
    path,
    sessionCount,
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
