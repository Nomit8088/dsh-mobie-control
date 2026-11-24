import assert from "node:assert/strict";
import test from "node:test";
import { cachedHomeRows, recentTurnLabels } from "../src/ui/codex/home-sessions.ts";

const cachedHost = {
  workspaces: [{ workspaceId: "a", title: "Alpha" }, { workspaceId: "b", title: "Beta" }],
  sessionList: [{ sessionId: "one", workspaceId: "a" }, { sessionId: "two", workspaceId: "b" }, { sessionId: "three" }],
  sessions: [{ sessionId: "one", title: "Older duplicate", workspaceId: "b" }, { sessionId: "four", workspaceId: "a" },
    { sessionId: "five", workspaceId: "workspace-outside-cache" }],
};

test("all cached workspaces start collapsed and conversations without a cached workspace stay reachable", () => {
  const view = cachedHomeRows(cachedHost, false);
  assert.equal(view.total, 5);
  assert.deepEqual(view.rows.map(row => [row.workspaceId, row.count]), [["a", 2], ["b", 1], [null, 2]]);
  assert.deepEqual(cachedHomeRows(cachedHost, true).rows.slice(3).map(row => row.session.sessionId), ["three", "five"]);
});

test("cached workspace selection shows only that workspace in directory order and legacy rows stay accessible", () => {
  const selected = cachedHomeRows({ ...cachedHost, preferredWorkspaceId: "a" }, false);
  assert.equal(selected.workspace.title, "Alpha");
  assert.equal(selected.total, 2);
  assert.deepEqual(selected.rows.map(row => row.session.sessionId), ["one", "four"]);
  assert.equal(cachedHomeRows({ ...cachedHost, preferredWorkspaceId: "missing" }, false).rows[0].kind, "group");
  const legacy = cachedHomeRows({ workspaces: null, sessionList: null, sessions: [{ sessionId: "old" }] }, false);
  assert.equal(legacy.rows[0].session.sessionId, "old");
});

const now = 1_800_000_000_000;
const windowMs = 15 * 60 * 1_000;

function turn(sessionId, age, outcome) {
  return { sessionId, at: now - age, outcome };
}

test("recent turn labels stay within the visible sessions and expire at 15 minutes", () => {
  const result = recentTurnLabels([
    turn("outside-workspace", 1, "succeeded"),
    turn("too-old", windowMs, "succeeded"),
    turn("future", -1, "succeeded"),
    turn("almost-expired", windowMs - 1, "unknown"),
  ], new Set(["too-old", "future", "almost-expired"]), now);

  assert.deepEqual([...result.labels], [["almost-expired", "本轮已结束，结果未知"]]);
  assert.equal(result.expiresAt, now + 1);
  assert.equal(recentTurnLabels([turn("almost-expired", windowMs - 1, "unknown")], new Set(["almost-expired"]), now + 1).labels.size, 0);
});

test("only the latest outcome across up to three distinct sessions is labeled", () => {
  const events = [
    turn("one", 1_000, "succeeded"),
    turn("four", 400, "cancelled"),
    turn("two", 200, "error"),
    turn("one", 100, "failed"),
    turn("three", 300, "interrupted"),
  ];
  const result = recentTurnLabels(events, new Set(["three", "four", "one", "two"]), now);
  assert.deepEqual([...result.labels], [["one", "本轮失败"], ["two", "本轮出错"], ["three", "本轮已中断"]]);
  assert.equal(result.expiresAt, now + windowMs - 300);
  assert.equal(events[0].at, now - 1_000);
});
