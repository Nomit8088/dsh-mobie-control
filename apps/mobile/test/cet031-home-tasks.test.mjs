import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { HomeHostReads, hostTaskSource, homeTaskSnapshot, mergeActiveOverview, taskProgress } from "../src/store/home-tasks.ts";
import { executeNotificationNavigation, pendingOpenMessages } from "../src/store/notification-navigation.ts";

const host = (hostId, revision = "v1") => ({ hostId, label: "同名电脑", revision, offline: false });
const approval = { kind: "approval", sessionId: "s", pendingId: "p", summary: "同名任务", createdAt: 2, expiresAt: 5 };
const run = { sessionId: "s", sessionTitle: "同名任务", hostId: "a", updatedAt: 2 };

test("CET-031 只按绑定、会话和请求去重，独立决定、过期、未知和已证实结果分开", () => {
  const view = hostTaskSource(host("a"), { checkedAt: 1, bindingId: "ba", policyRevision: 9,
    pendingItems: [approval, approval, { ...approval, sessionId: "s2" }, { ...approval, kind: "question", createdAt: 3 },
      { ...approval, pendingId: "x", status: "check" }, { ...approval, pendingId: "old", expiresAt: 2 }].map(row => ({ ...row, hostId: "a" })),
    runningSessions: [run, { ...run, sessionId: "s2", progressBps: 6400, completed: 3, total: 5 }],
    waitingSessions: [{ ...run, sessionId: "w", status: "blocked" }], pausedSessions: [{ ...run, sessionId: "p", status: "paused" }],
    recentTurns: ["succeeded", "interrupted", "unknown", "failed", "cancelled"].map((outcome, seq) => ({ sessionId: "s", at: 2, outcome, seq })),
  }, 2);
  const other = hostTaskSource(host("b"), { bindingId: "bb", policyRevision: 1, pendingItems: [{ ...approval, hostId: "b" }] }, 2);
  const items = homeTaskSnapshot([view, other, { key: "dead", status: "unavailable", items: [{ ...run, title: "不可见" }] }], 2).items;
  assert.deepEqual(items.slice(0, 4).map(item => item.todoKind), ["approval", "approval", "approval", "question"]);
  assert.equal(items.filter(item => item.todoKind === "check").length, 5);
  assert.equal(items.filter(item => item.bucket === "done").length, 1);
  assert.equal(items.filter(item => item.bucket === "paused").length, 1);
  assert.equal(items.find(item => item.bucket === "waiting").state, "受阻");
  assert.deepEqual(items.filter(item => item.bucket === "running").map(item => item.progressBps).sort(), [6400, undefined]);
  assert.equal(items.filter(item => item.title === "不可见").length, 0);
  assert.equal(homeTaskSnapshot([view, other], 5).items.filter(item => item.todoKind === "approval").length, 0);
  assert.equal(taskProgress({ progressBps: 10000 }).progressBps, 9999);
  assert.equal(taskProgress({ progressBps: 10001 }).progressBps, undefined);
});

test("CET-031 授权变化或成员已移除时丢弃旧进度，相同修订保留非运行中的暂停", () => {
  const current = { bindingId: "a", policyRevision: 2, checkedAt: 11, runningSessions: [run] };
  const paused = { ...run, status: "paused", sessionId: "paused" };
  const fetched = { ...current, checkedAt: 10, runningSessions: [{ ...run, progressBps: 3600 }], pausedSessions: [paused] };
  assert.equal(mergeActiveOverview(current, fetched, [paused]).pausedSessions.length, 1);
  assert.equal(mergeActiveOverview(current, fetched, []).pausedSessions.length, 0);
  assert.equal(mergeActiveOverview(current, fetched).runningSessions[0].progressBps, 3600);
  for (const diff of [{ bindingId: "b" }, { policyRevision: 3 }, { updatedAt: 9, runningSessions: [{ ...run, updatedAt: 9 }] }]) {
    assert.equal(mergeActiveOverview({ ...current, ...diff }, fetched).runningSessions[0].progressBps, undefined);
  }
});

test("W0 S065 两台电脑在模拟 1 秒和 8 秒分别返回结果及超时，部分覆盖不转成离线", async () => {
  const calls = new Map(), pages = [];
  let ms = 0;
  const reader = new HomeHostReads(id => new Promise((resolve, reject) => calls.set(id, { resolve, reject })),
    (rows, busy) => pages.push({ ms, busy, rows }));
  reader.sync([host("mac"), host("win")]);
  ms = 1000;
  calls.get("mac").resolve({ checkedAt: ms, recentTurns: ["a", "b"].map(sessionId => ({ sessionId, at: 1, seq: 2, outcome: "succeeded" })) });
  await setImmediate();
  assert.equal(pages.at(-1).busy, true);
  assert.equal(pages.at(-1).rows.get("win"), "loading");
  ms = 8000;
  calls.get("win").reject(new Error("timeout"));
  await setImmediate();
  assert.deepEqual(pages.map(p => p.ms), [0, 1000, 8000]);
  assert.equal(pages.at(-1).busy, false);
  assert.equal(pages.at(-1).rows.get("win"), "unavailable");
  assert.equal(pages.at(-1).rows.get("mac").recentTurns.length, 2);
  reader.stop();
});

test("CET-031 有界并发、刷新合并、单机失败、撤权及退后台拒收迟到包", async () => {
  const requests = [], pages = [];
  const reader = new HomeHostReads((id, signal) => new Promise((resolve, reject) => requests.push({ id, signal, resolve, reject })),
    value => pages.push(value));
  const hosts = [host("a"), host("b"), host("c")];
  reader.sync(hosts);
  reader.sync(hosts, true);
  assert.deepEqual(requests.map(r => r.id), ["a", "b"]);
  reader.sync([host("a", "v2"), host("b"), host("c")]);
  assert.equal(requests[0].signal.aborted, true);
  requests[0].resolve({ pending: 999 });
  requests[1].reject(new Error("offline"));
  await setImmediate();
  assert.equal(pages.at(-1).get("b"), "unavailable");
  assert.equal(pages.some(page => page.get("a")?.pending === 999), false);
  assert.deepEqual(requests.slice(2).map(r => r.id), ["c", "a"]);
  requests[2].resolve({ pending: 51, running: 21 });
  await setImmediate();
  assert.deepEqual(pages.at(-1).get("c"), { pending: 51, running: 21 });
  reader.sync([host("a", "v2"), host("c")]);
  assert.equal(pages.at(-1).has("b"), false);
  const count = pages.length;
  reader.stop();
  requests[3].resolve({ running: 999 });
  await setImmediate();
  assert.equal(requests[3].signal.aborted, true);
  assert.equal(pages.length, count);
});

test("CET-031 通知原卡暂缺不提示已经处理", async () => {
  for (const [status, message] of Object.entries(pendingOpenMessages)) {
    const result = await executeNotificationNavigation({ kind: "dsh-pending", hostId: "a", sessionId: "s", pendingId: "p", pendingKind: "approval" },
      { isScopeCurrent: () => true, openDshPending: async () => `pending-${status}` });
    assert.deepEqual(result, { status: "opened", toast: { text: message, tone: "warn" } });
  }
});

test("CET-031 一千个会话和一百个 Bot 的同名任务保持唯一，进度变化不抢占原行", () => {
  const sessions = Array.from({ length: 1000 }, (_, i) => ({ ...run, sessionId: `s${i}`, updatedAt: i }));
  const computer = hostTaskSource(host("a"), { bindingId: "ba", policyRevision: 1, runningSessions: sessions }, 1);
  const bots = Array.from({ length: 100 }, (_, i) => {
    const key = `bot:${i}`;
    const item = { sourceKey: key, key: `${key}/s1`, bucket: "running", title: run.sessionTitle, updatedAt: 1 };
    return { key, label: "同名", status: "partial", items: [item, item] };
  });
  const initial = homeTaskSnapshot([computer, ...bots], 1);
  assert.equal(initial.items.length, 1100);
  const order = new Map(initial.items.map((item, i) => [item.key, i]));
  const updated = { ...computer.items[2], updatedAt: 5000, progressBps: 6400 };
  const refresh = homeTaskSnapshot([...bots, { ...computer, items: [...computer.items, updated] }], 2, order);
  assert.deepEqual(refresh.items.map(item => item.key), [...order.keys()]);
  assert.equal(refresh.items[order.get(updated.key)].progressBps, 6400);
  assert.deepEqual(homeTaskSnapshot([], 3, order).items, []);
});
