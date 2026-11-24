/**
 * Inline pending placement, session goals, and activity refresh.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { record, snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { buildChatRows, createChatReducer } from "../src/chat/index.ts";
import { connectShared, fixture, ok } from "./platform-business-harness.mjs";

const CAPS = ["session/list", "session/history", "session/subscribe", "session/goal/get", "session/goal/update", "session/activity", "session/job/kill", "command/list", "skill/list"];
const GOAL = { id: "g1", revision: 1, objective: "做完聊天", phase: "active", maxGoalRounds: 4, roundsStarted: 0, createdAt: 1, updatedAt: 1, activation: "armed" };

test("pending cards stay on the live edge of the managed transcript", () => {
  const reducer = createChatReducer("S");
  reducer.applySnapshot(snapshot({ cursor: 1, hasMore: false, records: [userMessage(1, 100, "你好")] }), "S");
  const rows = buildChatRows(reducer.getState(), [{ pendingId: "q1" }]);
  assert.equal(rows[0]?.kind, "pending");
  assert.equal(rows[0]?.kind === "pending" ? rows[0].card.pendingId : "", "q1");
  assert.equal(rows.at(-1)?.kind, "item");
});

test("goal update sends the current revision and activity refresh replaces the roster", async (t) => {
  const calls = [];
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "活动" }] });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 1, hasMore: false, records: [userMessage(1, 100, "你好")] }) });
      case "session/unsubscribe": return ok({});
      case "session/goal/get": return ok({ goal: GOAL });
      case "session/goal/update": return args.action.kind === "clear"
        ? ok({ goal: null, cleared: { id: GOAL.id, revision: 3 } })
        : ok({ goal: { ...GOAL, revision: 2, objective: args.action.objective } });
      case "session/activity": return ok({
        sessionId: "S", support: { subagents: true, jobs: true, jobOutput: false, jobKill: true }, truncated: false,
        subagents: [{ id: "c1", parentSessionId: "S", depth: 1, mode: "one-shot", label: "检索", activity: "running", hasChildren: false, historyAvailable: false }],
        jobs: [{ id: "j1", owner: "S", kind: "shell", label: "构建", status: "running", startedAt: 1, output: { total: 0, earliest: 0 } }],
      });
      case "session/job/kill": return ok({ sessionId: "S", jobId: args.jobId, status: "requested" });
      case "command/list": return ok({ commands: [{ name: "compact", description: "压缩上下文" }] });
      case "skill/list": return ok({ skills: [{ name: "review", description: "评审", modelInvocable: true }] });
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  await store.loadGoal();
  assert.equal(store.getSnapshot().goal?.goal?.objective, "做完聊天");
  await store.updateGoal({ kind: "edit", objective: "补齐托管聊天" });
  const update = calls.find((call) => call.method === "session/goal/update");
  assert.equal(update?.args.ref.revision, 1);
  assert.equal(update?.args.action.objective, "补齐托管聊天");
  assert.equal(store.getSnapshot().goal?.goal?.revision, 2);
  await assert.rejects(store.updateGoal({ kind: "clear" }, { id: GOAL.id, revision: 1 }), { code: "goal/stale-revision" });
  assert.equal(calls.filter((call) => call.method === "session/goal/update").length, 1);
  await store.updateGoal({ kind: "clear" }, { id: GOAL.id, revision: 2 });
  assert.equal(calls.findLast((call) => call.method === "session/goal/update").args.ref.revision, 2);
  assert.equal(store.getSnapshot().goal?.goal, null);
  const activity = await store.refreshActivity();
  assert.equal(activity.subagents[0]?.label, "检索");
  assert.equal(store.getSnapshot().activity?.jobs[0]?.id, "j1");
  await store.killJob("j1");
  assert.equal(calls.some((call) => call.method === "session/job/kill" && call.args.jobId === "j1"), true);
  await store.listCommands();
  await store.listSkills();
  assert.equal(store.getSnapshot().commands?.[0]?.name, "compact");
  assert.equal(store.getSnapshot().skills?.[0]?.name, "review");
});

test("job output reading and subagent history pagination enforce parameters and session isolation", async (t) => {
  const calls = [];
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info":
        return ok({ caps: [...CAPS, "session/job/output", "session/activity/history"] });
      case "session/list":
        return ok({ items: [{ sessionId: "S", title: "主会话" }, { sessionId: "T", title: "其他会话" }] });
      case "session/subscribe":
        return ok({ subId: `sub-${args.sessionId}`, snapshot: snapshot({ cursor: 1, hasMore: false, records: [userMessage(1, 100, "你好")] }) });
      case "session/unsubscribe":
        return ok({});
      case "session/activity":
        return ok({
          sessionId: "S",
          support: { subagents: true, jobs: true, jobOutput: true, jobKill: true },
          truncated: false,
          subagents: [{ id: "c1", parentSessionId: "S", depth: 1, mode: "one-shot", label: "子代理", activity: "inactive", hasChildren: false, historyAvailable: true }],
          jobs: [{ id: "j1", owner: "S", kind: "shell", label: "测试任务", status: "running", startedAt: 1, output: { total: 5, earliest: 0 } }],
        });
      case "session/job/output":
        return ok({
          sessionId: "S",
          job: { id: "j1", owner: "S", kind: "shell", label: "测试任务", status: "completed", finishedAt: 20, startedAt: 1, output: { total: 11, earliest: 0 } },
          chunks: [{ at: 0, text: "hello ", channel: "stdout" }, { at: 6, text: "world", channel: "stderr", gapBefore: true }],
          next: 11,
          lossy: false,
          truncated: false,
        });
      case "session/activity/history":
        if (args.beforeSeq !== undefined) {
          return ok({
            sessionId: "S",
            childSessionId: "c1",
            cursor: args.throughSeq,
            records: [record(userMessage(1, 50, "更早"))],
            hasMore: false,
            truncated: false,
          });
        }
        return ok({
          sessionId: "S",
          childSessionId: "c1",
          cursor: 5,
          records: [record(userMessage(3, 100, "最近"))],
          hasMore: true,
          truncated: false,
        });
      default:
        throw new Error(method);
    }
  } });
  await store.openHistory("S");
  await store.refreshActivity();

  await assert.rejects(() => store.readJobOutput("j1", { from: -1 }), { code: "authority/unavailable" });
  const jobOutput = await store.readJobOutput("j1", { from: 0 });
  assert.equal(jobOutput.next, 11);
  assert.equal(store.getSnapshot().activity?.jobs[0]?.status, "completed");

  await assert.rejects(() => store.loadSubagentHistory("c1", { beforeSeq: 3 }), { code: "authority/unavailable" });
  const page1 = await store.loadSubagentHistory("c1");
  assert.equal(page1.cursor, 5);
  assert.equal(page1.hasMore, true);
  const page2 = await store.loadSubagentHistory("c1", { throughSeq: page1.cursor, beforeSeq: 3 });
  assert.equal(page2.records[0].event.seq, 1);

  await store.openHistory("T");
  const childCall = calls.find((c) => c.method === "session/activity/history");
  assert.equal(childCall.args.childSessionId, "c1");
});
