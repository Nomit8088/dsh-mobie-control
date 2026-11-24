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

test("schedule get, update CAS without operationId, conflict non-retry, and history paging", async (t) => {
  const calls = [];
  const f = fixture({ shared: true });
  let entry = {
    id: "sch-2",
    sessionId: "S",
    title: "每日播报",
    prompt: "生成日报",
    scheduledAt: "2026-11-24T01:00:00.000Z",
    kind: "daily",
    time: "09:00:00",
    timeZone: "Asia/Shanghai",
    status: "active",
  };
  let atEntry = {
    id: "sch-at",
    sessionId: "S",
    title: "单次检查",
    prompt: "检查构建",
    scheduledAt: "2026-12-01T01:00:00.000Z",
    kind: "at",
    status: "active",
  };
  let triggerConflict = false;
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    if (method === "host/info") return ok({ caps: [...CAPS, "schedule/update", "schedule/history"] });
    if (method === "session/list") return ok({ items: [{ sessionId: "S", title: "计划会话" }] });
    if (method === "schedule/catalog") return ok({ schedules: [entry, atEntry] });
    if (method === "schedule/get") return ok({ schedule: args.id === atEntry.id ? atEntry : entry });
    if (method === "schedule/update") {
      if (triggerConflict) return { ok: false, error: { code: "schedule/conflict" } };
      if (args.id === atEntry.id) {
        atEntry = {
          ...atEntry,
          ...(args.title ? { title: args.title } : {}),
          ...(args.prompt ? { prompt: args.prompt } : {}),
          ...(args.change?.kind === "at" && typeof args.change.at === "string" ? { scheduledAt: args.change.at } : {}),
        };
        return ok({ schedule: atEntry });
      }
      entry = {
        ...entry,
        ...(args.title ? { title: args.title } : {}),
        ...(args.prompt ? { prompt: args.prompt } : {}),
      };
      return ok({ schedule: entry });
    }
    if (method === "schedule/history") {
      if (args.before === "m-2") {
        return ok({
          id: entry.id,
          records: [{ scheduledAt: "2026-11-22T01:00:00.000Z", deliveredAt: "2026-11-22T01:00:02.000Z", messageId: "m-1" }],
          earlierRecordsUnavailable: true,
          earlierRecordsPruned: true,
          retention: { days: 30, records: 100 },
        });
      }
      return ok({
        id: entry.id,
        records: [{ scheduledAt: "2026-11-23T01:00:00.000Z", deliveredAt: "2026-11-23T01:00:01.000Z", messageId: "m-2", prompt: "生成日报" }],
        earlierRecordsUnavailable: false,
        earlierRecordsPruned: false,
        retention: { days: 30, records: 100 },
        nextBefore: "m-2",
      });
    }
    return ok({});
  } });
  await store.loadSchedules();
  const refreshed = await store.getSchedule("S", "sch-2");
  assert.equal(refreshed.title, "每日播报");

  await assert.rejects(() => store.updateSchedule(refreshed, {}), { code: "schedule/invalid-params" });
  await assert.rejects(() => store.updateSchedule(refreshed, { change: { kind: "every", every_seconds: 1800 } }), { code: "schedule/unsupported" });

  const updated = await store.updateSchedule(refreshed, { title: "新版播报" });
  assert.equal(updated.title, "新版播报");
  assert.equal(updated.kind, "daily");
  assert.equal(updated.time, "09:00:00");
  assert.equal(updated.timeZone, "Asia/Shanghai");
  assert.equal(store.getSnapshot().schedules[0].title, "新版播报");
  const updateCall = calls.find((call) => call.method === "schedule/update");
  assert.equal("operationId" in updateCall.args, false);
  assert.equal(updateCall.args.expectedStatus, "active");

  const updatedAt = await store.updateSchedule(atEntry, {
    title: "单次提醒",
    change: { kind: "at", at: "2026-12-01T09:30:00+08:00" },
  });
  assert.equal(updatedAt.title, "单次提醒");
  assert.equal(updatedAt.scheduledAt, "2026-12-01T09:30:00+08:00");

  triggerConflict = true;
  const beforeUpdateCount = calls.filter((call) => call.method === "schedule/update").length;
  await assert.rejects(() => store.updateSchedule(updated, { prompt: "新内容" }), { code: "schedule/conflict" });
  assert.equal(calls.filter((call) => call.method === "schedule/update").length, beforeUpdateCount + 1);

  const page1 = await store.loadScheduleHistory("S", "sch-2", { limit: 20 });
  assert.equal(page1.records.length, 1);
  assert.equal(page1.nextBefore, "m-2");
  const page2 = await store.loadScheduleHistory("S", "sch-2", { before: page1.nextBefore });
  assert.equal(page2.records[0].messageId, "m-1");
  assert.equal(page2.earlierRecordsPruned, true);
});
