import assert from "node:assert/strict";
import test from "node:test";
import { homePending, homeSessionOrder } from "../src/ui/codex/home-priority.ts";
import { buildWorkspaceGroups } from "../src/ui/codex/home-workspace-tree.ts";

const approval = { pendingId: "approval", kind: "approval", answerable: true };
const urgent = { pendingId: "urgent", kind: "question", answerable: true, expiresAt: 20 };
const readonly = { pendingId: "read", kind: "approval", answerable: false, expiresAt: 10 };
const tied = { ...urgent, pendingId: "second" };

test("large pending sections surface the first actionable deadline and preserve every action on expansion", () => {
  const items = Object.freeze([approval, readonly, urgent, tied]);
  const collapsed = homePending(items, false);
  assert.equal(collapsed.collapsible, true);
  assert.equal(collapsed.summary, "2 项审批 · 2 个问题");
  assert.deepEqual(collapsed.visible, [urgent]);
  assert.deepEqual(homePending(items, true).visible, [urgent, tied, approval, readonly]);
});

test("three or fewer items require no expansion, including read-only and undated records", () => {
  const items = [approval, { ...approval, pendingId: "next" }, readonly];
  assert.deepEqual(homePending(items, false), { collapsible: false, summary: "3 项审批", visible: items });
  assert.equal(homePending([urgent], false).summary, "1 个问题");
  assert.deepEqual(homePending([], false).visible, []);
});

test("recent view keeps host pin order, stable ties and undated sessions, without mutating manual order", () => {
  const rows = Object.freeze([
    { sessionId: "pin1", pinned: true }, { sessionId: "pin2", pinned: true, updatedAt: 500 },
    { sessionId: "legacy" }, { sessionId: "bad", updatedAt: "unknown" },
    { sessionId: "older", updatedAt: 100 }, { sessionId: "new", updatedAt: 200 },
    { sessionId: "same", updatedAt: new Date(200).toISOString() },
  ]);
  assert.deepEqual(homeSessionOrder(rows, true).map(row => row.sessionId), ["pin1", "pin2", "new", "same", "older", "legacy", "bad"]);
  assert.equal(homeSessionOrder(rows, false), rows);
  assert.equal(homeSessionOrder(null, true), null);
});

test("recent view respects workspace boundaries and server workspace order", () => {
  const sessions = homeSessionOrder([
    { sessionId: "a1", workspaceId: "a", updatedAt: 50 },
    { sessionId: "b1", workspaceId: "b", updatedAt: 200 },
    { sessionId: "a2", workspaceId: "a", updatedAt: 100 },
  ], true);
  const groups = buildWorkspaceGroups({ sessions, workspaces: [{ workspaceId: "a" }, { workspaceId: "b" }] });
  assert.deepEqual(groups.map(group => group.sessions.map(row => row.sessionId)), [["a2", "a1"], ["b1"]]);
});
