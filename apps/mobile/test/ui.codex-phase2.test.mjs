/** Phase 2 Codex UI helpers: todo/goal progress summary, relative timestamps, byte formatting, and session reorder/archive helpers. */
import test from "node:test";
import assert from "node:assert/strict";

import { formatRelativeTime, recentTurnLabels, recentTurnTone } from "../src/ui/codex/home-sessions.ts";
import { applyArchivedSet, sessionReorderTargets } from "../src/ui/codex/session-organization.ts";
import { formatByteSize, summarizeSessionProgress } from "../src/ui/codex/session-progress.ts";

test("summarizeSessionProgress returns null when todos and goal are absent or empty", () => {
  assert.equal(summarizeSessionProgress(null, null), null);
  assert.equal(summarizeSessionProgress([], { objective: "   " }), null);
  assert.equal(summarizeSessionProgress([{ content: "   ", status: "pending" }], null), null);
});

test("summarizeSessionProgress summarizes todos, goal phases, and combined projections", () => {
  const todosOnly = summarizeSessionProgress(
    [
      { content: "阅读代码", status: "completed" },
      { content: "修改列表筛选", status: "in_progress" },
      { content: "补充测试", status: "pending" },
    ],
    null,
  );
  assert.deepEqual(todosOnly, {
    todoTotal: 3,
    todoCompleted: 1,
    todoPercent: 33,
    activeTodo: "修改列表筛选",
    allTodosDone: false,
    goalTone: "idle",
    headline: "修改列表筛选",
  });

  const allDone = summarizeSessionProgress(
    [
      { content: "步骤一", status: "completed" },
      { content: "步骤二", status: "completed" },
    ],
    null,
  );
  assert.equal(allDone?.allTodosDone, true);
  assert.equal(allDone?.todoPercent, 100);
  assert.equal(allDone?.headline, "全部任务已完成");

  const goalBlocked = summarizeSessionProgress(null, {
    objective: "完成二阶段验证",
    phase: "blocked",
    roundsStarted: 2,
    maxGoalRounds: 5,
    blockedReason: { code: "wait", message: "等待用户审批" },
  });
  assert.deepEqual(goalBlocked, {
    todoTotal: 0,
    todoCompleted: 0,
    todoPercent: 0,
    allTodosDone: false,
    goalObjective: "完成二阶段验证",
    goalPhaseLabel: "已阻塞",
    goalTone: "warn",
    goalRoundsLabel: "2/5 轮",
    goalBlockedMessage: "等待用户审批",
    headline: "完成二阶段验证",
  });

  const combined = summarizeSessionProgress(
    [{ content: "执行 typecheck", status: "pending" }],
    { objective: "发布前检查", phase: "active", roundsStarted: 1, maxGoalRounds: 3 },
  );
  assert.equal(combined?.headline, "执行 typecheck");
  assert.equal(combined?.goalPhaseLabel, "进行中");
  assert.equal(combined?.goalTone, "running");
});

test("formatByteSize formats B, KB, MB and guards invalid values", () => {
  assert.equal(formatByteSize(0), "0 B");
  assert.equal(formatByteSize(-12), "0 B");
  assert.equal(formatByteSize(Number.NaN), "0 B");
  assert.equal(formatByteSize(512), "512 B");
  assert.equal(formatByteSize(1536), "1.5 KB");
  assert.equal(formatByteSize(2 * 1024 * 1024 + 512 * 1024), "2.5 MB");
});

test("formatRelativeTime and recentTurnLabels produce compact labels and semantic tones", () => {
  const now = new Date(2026, 10, 24, 15, 30, 0).getTime(); // 2026-11-24 15:30 local
  assert.equal(formatRelativeTime(undefined, now), undefined);
  assert.equal(formatRelativeTime(Number.NaN, now), undefined);
  assert.equal(formatRelativeTime(now + 5_000, now), "刚刚");
  assert.equal(formatRelativeTime(now - 30_000, now), "刚刚");
  assert.equal(formatRelativeTime(now - 12 * 60_000, now), "12 分钟前");

  const earlierToday = new Date(2026, 10, 24, 9, 5, 0).getTime();
  assert.equal(formatRelativeTime(earlierToday, now), "09:05");

  const yesterday = new Date(2026, 10, 23, 21, 8, 0).getTime();
  assert.equal(formatRelativeTime(yesterday, now), "昨天 21:08");

  const sameYear = new Date(2026, 8, 3, 10, 0, 0).getTime();
  assert.equal(formatRelativeTime(sameYear, now), "9/3");

  const prevYear = new Date(2025, 11, 31, 23, 59, 0).getTime();
  assert.equal(formatRelativeTime(prevYear, now), "2025/12/31");

  assert.equal(recentTurnTone("succeeded"), "success");
  assert.equal(recentTurnTone("failed"), "danger");
  assert.equal(recentTurnTone("error"), "danger");
  assert.equal(recentTurnTone("cancelled"), "muted");

  const { labels, tones } = recentTurnLabels(
    [
      { sessionId: "s1", outcome: "succeeded", at: now - 10_000 },
      { sessionId: "s2", outcome: "failed", at: now - 20_000 },
      { sessionId: "s3", outcome: "interrupted", at: now - 30_000 },
    ],
    new Set(["s1", "s2", "s3"]),
    now,
  );
  assert.equal(labels.get("s1"), "本轮已结束");
  assert.equal(tones.get("s1"), "success");
  assert.equal(labels.get("s2"), "本轮失败");
  assert.equal(tones.get("s2"), "danger");
  assert.equal(labels.get("s3"), "本轮已中断");
  assert.equal(tones.get("s3"), "muted");
});

test("sessionReorderTargets isolates workspace/pin/archive peer groups and computes beforeSessionId", () => {
  const rows = [
    { sessionId: "pin-1", workspaceId: "ws-a", pinned: true },
    { sessionId: "a-1", workspaceId: "ws-a", running: true, updatedAt: 10 },
    { sessionId: "a-2", workspaceId: "ws-a" },
    { sessionId: "a-3", workspaceId: "ws-a" },
    { sessionId: "b-1", workspaceId: "ws-b" },
    { sessionId: "arch-1", workspaceId: "ws-a", archived: true },
  ];

  // Single item in pinned/ws-b/archived buckets cannot reorder.
  assert.deepEqual(sessionReorderTargets(rows, "pin-1"), {
    moveUp: null,
    moveDown: null,
    moveToTop: null,
    moveToBottom: null,
  });
  assert.deepEqual(sessionReorderTargets(rows, "b-1").moveDown, null);

  // First normal item in ws-a: can move down / to bottom, cannot move up / to top.
  assert.deepEqual(sessionReorderTargets(rows, "a-1"), {
    moveUp: null,
    moveDown: { beforeSessionId: "a-3" },
    moveToTop: null,
    moveToBottom: { beforeSessionId: undefined },
  });

  // Middle normal item in ws-a.
  assert.deepEqual(sessionReorderTargets(rows, "a-2"), {
    moveUp: { beforeSessionId: "a-1" },
    moveDown: { beforeSessionId: undefined },
    moveToTop: { beforeSessionId: "a-1" },
    moveToBottom: { beforeSessionId: undefined },
  });

  // Bottom normal item in ws-a.
  assert.deepEqual(sessionReorderTargets(rows, "a-3"), {
    moveUp: { beforeSessionId: "a-2" },
    moveDown: null,
    moveToTop: { beforeSessionId: "a-1" },
    moveToBottom: null,
  });
});

test("applyArchivedSet preserves rich row metadata while enforcing authoritative archive flags", () => {
  const rows = [
    { sessionId: "s1", title: "Alpha", running: true, pinned: true, workspaceId: "ws-1", updatedAt: 100 },
    { sessionId: "s2", title: "Beta", archived: true, workspaceId: "ws-1", updatedAt: 90 },
  ];
  const shown = applyArchivedSet(rows, "show", ["s1"]);
  assert.deepEqual(shown, [
    { sessionId: "s1", title: "Alpha", running: true, pinned: true, workspaceId: "ws-1", updatedAt: 100, archived: true },
    { sessionId: "s2", title: "Beta", workspaceId: "ws-1", updatedAt: 90 },
  ]);
  const only = applyArchivedSet(rows, "only", ["s1"]);
  assert.deepEqual(only.map((row) => row.sessionId), ["s1"]);
});
