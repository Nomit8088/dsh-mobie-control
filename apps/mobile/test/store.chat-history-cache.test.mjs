import test from "node:test";
import assert from "node:assert/strict";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";
import { createChatReducer } from "../src/chat/reducer.ts";
import { ChatHistoryCache } from "../src/store/chat-history-cache.ts";

const record = (seq, text = `message ${seq}`) => ({ type: "event", event: { type: "user/message", seq, time: seq, data: { content: [{ type: "text", text }], source: { kind: "user" } } } });
const snapshot = (from, to, extra = {}) => ({ cursor: to, records: Array.from({ length: to - from + 1 }, (_, i) => record(from + i)), hasMore: from > 1, projections: {}, ...extra });
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
async function fixture(options = {}) {
  const deps = createFakeDeps({ hosts: [makeFakeHost()], sessions: [makeFakeSession({ sessionId: "s_1" }), makeFakeSession({ sessionId: "s_2" })], snapshots: { s_1: snapshot(5, 6), s_2: snapshot(1, 2) }, ...options });
  deps.createChatReducer = createChatReducer;
  const store = createAppStore(deps);
  await store.getState().init();
  await flush();
  return { deps, store };
}
function hold(client, method) {
  const original = client[method].bind(client);
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  client[method] = async (...args) => { await waiting; return original(...args); };
  return release;
}
const texts = (store) => store.getState().chat?.items.filter((item) => item.kind === "user").map((item) => item.text);

test("reopening paints the loaded historical window before the host answers, then retains it after sync", async () => {
  const { deps, store } = await fixture();
  await store.getState().openSession("s_1");
  deps.client.loadHistory = async () => ({ records: [record(3), record(4)], hasMore: true });
  await store.getState().loadOlderHistory();
  store.getState().leaveChat();
  const release = hold(deps.client, "openSession");
  const opening = store.getState().openSession("s_1");
  assert.equal(store.getState().routes.at(-1).name, "chat");
  assert.equal(store.getState().chatSubId, null, "preview is not a live subscription");
  assert.deepEqual(texts(store), ["message 3", "message 4", "message 5", "message 6"]);
  release();
  await opening;
  assert.deepEqual(texts(store), ["message 3", "message 4", "message 5", "message 6"]);
  assert.ok(store.getState().chatSubId);
  store.getState().dispose();
});

test("late history from the old session cannot populate or unlock the newly selected session", async () => {
  const { deps, store } = await fixture();
  await store.getState().openSession("s_1");
  deps.client.loadHistory = async () => ({ records: [record(3, "old secret"), record(4)], hasMore: false });
  const release = hold(deps.client, "loadHistory");
  const page = store.getState().loadOlderHistory();
  await store.getState().openSession("s_2");
  release();
  await page;
  assert.deepEqual(texts(store), ["message 1", "message 2"]);
  await store.getState().openSession("s_1");
  assert.deepEqual(texts(store), ["message 5", "message 6"], "late page was not cached either");
  store.getState().dispose();
});

test("a binding change fences a pending history page even before connection generation changes", async () => {
  const { deps, store } = await fixture();
  await store.getState().openSession("s_1");
  deps.client.loadHistory = async () => ({ records: [record(3, "previous binding"), record(4)], hasMore: false });
  const release = hold(deps.client, "loadHistory");
  const page = store.getState().loadOlderHistory();
  store.setState({ hosts: store.getState().hosts.map((row) => ({ ...row, binding: { ...row.binding, bindingId: "repaired-binding" } })) });
  release();
  await page;
  assert.deepEqual(texts(store), ["message 5", "message 6"]);
  store.getState().dispose();
});

test("obsolete subscription frames cannot contaminate the current session or its cache", async () => {
  const { deps, store } = await fixture();
  await store.getState().openSession("s_1");
  const oldSubId = store.getState().chatSubId;
  await store.getState().openSession("s_1");
  deps.client.emitEventFrame({ t: "event", subId: oldSubId, sessionId: "s_1", seq: 7, event: record(7, "obsolete").event });
  deps.client.emitAssistantFrame({ t: "assistant", subId: oldSubId, sessionId: "s_1", frame: { type: "start", attemptId: "old", revision: 1, startedAfterSeq: 6, turn: 1, step: 1 } });
  assert.deepEqual(texts(store), ["message 5", "message 6"]);
  assert.equal(store.getState().chat.streaming, undefined);
  store.getState().dispose();
});

test("host restart and a different binding cannot reuse a cached chat preview", async () => {
  for (const change of ["boot", "binding"]) {
    const { deps, store } = await fixture();
    await store.getState().openSession("s_1");
    store.getState().leaveChat();
    if (change === "boot") {
      deps.client.emitPhase({ ...store.getState().phase, hostBootId: "other-boot", generation: 2 });
    } else {
      store.setState({ hosts: store.getState().hosts.map((row) => ({ ...row, binding: { ...row.binding, bindingId: "other-binding" } })) });
    }
    const release = hold(deps.client, "openSession");
    const opening = store.getState().openSession("s_1");
    assert.equal(store.getState().chat, null, change);
    release();
    await opening;
    store.getState().dispose();
  }
});

test("raw paging advances across invisible pages even when the full cache evicts them", async () => {
  const metadata = (seq) => ({ type: "event", event: { type: "user/message", seq, time: seq,
    data: { content: [{ type: "text", text: "system context" }], source: { kind: "runtime-context" } } } });
  const initial = { ...snapshot(100, 1123), records: Array.from({ length: 1024 }, (_, i) => i === 1023 ? record(1123) : metadata(100 + i)) };
  const { deps, store } = await fixture({ snapshots: { s_1: initial } });
  await store.getState().openSession("s_1");
  const requests = [];
  deps.client.loadHistory = async (_id, beforeSeq) => {
    requests.push(beforeSeq);
    return beforeSeq === 100
      ? { records: Array.from({ length: 50 }, (_, i) => metadata(50 + i)), hasMore: true }
      : { records: [record(49)], hasMore: false };
  };
  await store.getState().loadOlderHistory();
  assert.deepEqual(texts(store), ["message 1123"], "first older page contains no human rows");
  await store.getState().loadOlderHistory();
  assert.deepEqual(requests, [100, 50], "cursor advances independently of cached and rendered rows");
  assert.deepEqual(texts(store), ["message 49", "message 1123"]);
  store.getState().dispose();
});

test("fresh snapshot replaces recent records, projections and stream baseline while preserving only an overlapping prefix", () => {
  const cache = new ChatHistoryCache();
  cache.acceptSnapshot("k", snapshot(1, 6));
  const fresh = snapshot(5, 8, { projections: { inbox: [] }, assistantStream: { revision: 8 } });
  fresh.records[0] = record(5, "updated");
  const merged = cache.acceptSnapshot("k", fresh);
  assert.equal(merged.records.length, 8);
  assert.equal(merged.records[4].event.data.content[0].text, "updated");
  assert.deepEqual(merged.assistantStream, { revision: 8 });
  assert.equal(merged.hasMore, false);
  assert.equal(cache.read("k").assistantStream, undefined, "never replay a cached live stream");
});

test("a gap, cursor rewind, or authoritative complete snapshot drops the old prefix", () => {
  for (const fresh of [snapshot(10, 12), snapshot(3, 4), snapshot(5, 7, { hasMore: false })]) {
    const cache = new ChatHistoryCache();
    cache.acceptSnapshot("k", snapshot(1, 6));
    const merged = cache.acceptSnapshot("k", fresh);
    assert.deepEqual(merged.records, fresh.records);
    assert.equal(merged.hasMore, fresh.hasMore);
  }
});

test("cache bounds records, evicts least recently used sessions, and marks clipped history as incomplete", () => {
  const cache = new ChatHistoryCache();
  cache.acceptSnapshot("large", snapshot(1, 1_200));
  assert.equal(cache.read("large").records.length, 1_024);
  assert.equal(cache.read("large").hasMore, true);
  for (let i = 0; i < 7; i++) cache.acceptSnapshot(String(i), snapshot(1, 2));
  cache.read("large");
  cache.acceptSnapshot("new", snapshot(1, 2));
  assert.equal(cache.read("0"), undefined);
  assert.ok(cache.read("large"));
  cache.acceptSnapshot("huge", snapshot(1, 2, { header: "x".repeat(2 * 1024 * 1024) }));
  assert.equal(cache.read("huge"), undefined);
});

test("durable cache retires on gaps and preserves record clipping metadata", () => {
  const cache = new ChatHistoryCache();
  cache.acceptSnapshot("k", snapshot(1, 2));
  cache.append("k", { seq: 3, event: record(3).event, truncated: true, originalBytes: 50_000 });
  assert.equal(cache.read("k").records.at(-1).truncated, true);
  assert.equal(cache.read("k").records.at(-1).originalBytes, 50_000);
  cache.append("k", { seq: 5, event: record(5).event });
  assert.equal(cache.read("k"), undefined);
});
