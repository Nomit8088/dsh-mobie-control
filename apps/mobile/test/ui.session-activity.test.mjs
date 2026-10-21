import test from "node:test";
import assert from "node:assert/strict";
import { subagentEntry, jobEntry, jobOutputNote } from "../src/ui/codex/activity-view-model.ts";

const agent = { id: "a1", parentSessionId: "parent", depth: 1, mode: "one-shot", activity: "inactive", hasChildren: false, historyAvailable: true };
const job = { id: "j1", owner: "parent", kind: "shell", label: "构建应用", status: "running", startedAt: 1000, output: { total: 0, earliest: 0 } };

test("inactive subagents never display as successfully completed", () => {
  const view = subagentEntry(agent);
  assert.equal(view.status, "当前空闲");
  assert.equal(view.running, false);
  assert.doesNotMatch(view.status, /完成|成功/);
  assert.equal(subagentEntry({ ...agent, activity: "unknown" }).status, "状态未知");
});

test("nested and external delegates explain the observed availability", () => {
  const view = subagentEntry({ ...agent, label: "外部审查", mode: "external", depth: 3, historyAvailable: false });
  assert.equal(view.title, "外部审查");
  assert.match(view.meta, /3 级委派/);
  assert.match(view.unavailable, /外部服务/);
  assert.equal(subagentEntry({ ...agent, activity: "running" }).running, true);
});

test("job terminal and cancellation statuses stay distinct", () => {
  assert.equal(jobEntry(job).status, "运行中");
  assert.equal(jobEntry({ ...job, status: "stopping" }).status, "停止中");
  assert.equal(jobEntry({ ...job, status: "stopping" }).running, true);
  assert.equal(jobEntry({ ...job, status: "completed" }).status, "已完成");
  assert.equal(jobEntry({ ...job, status: "killed" }).status, "已停止");
  assert.equal(jobEntry({ ...job, status: "failed" }).failed, true);
});

test("incomplete output is visibly distinguished from complete output", () => {
  assert.equal(jobOutputNote({ lossy: false, truncated: false }, true), undefined);
  assert.match(jobOutputNote({ lossy: true, truncated: true }, true), /早期输出.*后续输出/);
  assert.match(jobOutputNote(null, false), /不支持/);
});
