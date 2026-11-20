/**
 * Inline pending placement, session goals, and activity refresh.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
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
      case "session/goal/update": return ok({ goal: { ...GOAL, revision: 2, objective: args.action.objective, phase: args.action.kind === "pause" ? "paused" : GOAL.phase } });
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
