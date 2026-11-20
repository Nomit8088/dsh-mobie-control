/**
 * Managed schedule catalog actions, plugin interaction cards, and conversation export.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { renderConversationMarkdown } from "../src/chat/conversation-export.ts";
import { connectShared, fixture, ok } from "./platform-business-harness.mjs";

const CAPS = ["session/list", "session/history", "session/subscribe", "schedule/read", "schedule/pause", "schedule/run", "plugin/interactions/v1"];
const ENTRY = {
  id: "sch-1", sessionId: "S", title: "晨报", prompt: "汇总", scheduledAt: "2026-11-21T01:00:00.000Z",
  kind: "daily", time: "09:00", timeZone: "Asia/Shanghai", status: "active",
};
const VIEW = {
  viewId: "v1", token: "tok", expiresAt: 1_900_000_000_000, pluginId: "plugin", title: "确认",
  actions: [{ actionId: "ok", label: "确认" }],
};

test("schedule pause sends the catalog snapshot and an unknown run is not retried", async (t) => {
  const calls = [];
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    if (method === "host/info") return ok({ caps: CAPS });
    if (method === "session/list") return ok({ items: [{ sessionId: "S", title: "计划" }] });
    if (method === "schedule/catalog") return ok({ schedules: [ENTRY] });
    if (method === "schedule/pause") return ok({ id: ENTRY.id, changed: true, record: args.expected, status: "paused" });
    if (method === "schedule/run") return ok({ id: ENTRY.id, requestId: args.requestId, outcome: "unknown" });
    return ok({});
  } });
  const rows = await store.loadSchedules();
  assert.equal(rows.length, 1);
  await store.pauseSchedule(rows[0]);
  await store.runSchedule({ ...rows[0], status: "paused" });
  const pause = calls.find((call) => call.method === "schedule/pause");
  assert.equal(pause.args.expectedStatus, "active");
  assert.equal(pause.args.expected.prompt, "汇总");
  assert.equal("operationId" in pause.args, false);
  assert.equal("status" in pause.args.expected, false);
  assert.equal(calls.filter((call) => call.method === "schedule/run").length, 1);
  assert.equal(store.getSnapshot().schedules[0].status, "paused");
});

test("plugin invoke keeps the view token and drops a completed card", async (t) => {
  const calls = [];
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "插件" }] });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 1, hasMore: false, records: [userMessage(1, 100, "你好")] }) });
      case "session/unsubscribe": return ok({});
      case "plugin/interactions/list": return ok({ views: [VIEW] });
      case "plugin/interactions/invoke": return ok({ status: "completed", effects: [{ type: "insert", text: "已确认" }] });
      case "plugin/interactions/cancel": return ok({ cancelled: true });
      default: return ok({});
    }
  } });
  await store.openHistory("S");
  const views = await store.listPluginInteractions();
  const value = await store.invokePluginInteraction(views[0], "ok");
  assert.equal(value.effects[0].text, "已确认");
  assert.equal(store.getSnapshot().pluginViews.length, 0);
  await store.listPluginInteractions();
  await store.cancelPluginInteraction(store.getSnapshot().pluginViews[0]);
  const invoke = calls.find((call) => call.method === "plugin/interactions/invoke");
  assert.equal(invoke.args.token, "tok");
  assert.equal(invoke.args.actionId, "ok");
  assert.equal("operationId" in invoke.args, false);
  assert.equal(calls.some((call) => call.method === "plugin/interactions/cancel"), true);
  assert.equal(store.getSnapshot().pluginViews.length, 0);
});

test("conversation export orders user and assistant text and skips other items", () => {
  const ready = renderConversationMarkdown({
    hasMore: false,
    items: [
      { kind: "assistant", id: "a", seq: 2, time: 2, text: "好" },
      { kind: "user", id: "u", seq: 1, time: 1, text: "你好" },
      { kind: "notice", id: "n", seq: 3, time: 3, text: "忽略" },
    ],
  });
  assert.equal(ready.status, "ready");
  assert.match(ready.status === "ready" ? ready.markdown : "", /## 你\n\n你好\n\n## 助手\n\n好/);
  assert.equal(renderConversationMarkdown({ hasMore: false, items: [] }).status, "empty");
});
