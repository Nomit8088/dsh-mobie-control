/**
 * Managed-session drafts, reading anchors, and search pages.
 * The handshake fixture is real; the business RPC is the fake.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { page, snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { composerPrompt, parseDraft } from "../src/chat/draft.ts";
import { parseReadingPosition } from "../src/chat/reading-position.ts";
import { connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

function memoryStore() {
  const values = new Map();
  return {
    async get(key) { return values.has(key) ? values.get(key) : null; },
    async set(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
    async keys(prefix = "") { return [...values.keys()].filter((key) => key.startsWith(prefix)); },
  };
}

const CAPS = ["session/list", "session/history", "session/subscribe", "session/send", "session/search", "session/rename", "session/archive", "session/pin", "session/reorder"];

test("drafts persist across a reconnect and a successful send deletes them", async (t) => {
  const settings = memoryStore();
  const calls = [];
  const rpc = ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "旧标题" }] });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 1, hasMore: false, records: [userMessage(1, 100, "hello")] }) });
      case "session/send": return ok({ accepted: true });
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  };
  const f = fixture({ shared: true });
  const first = await connectShared(t, f, { settings, rpc });
  await first.store.openHistory("S");
  await first.store.saveDraft("S", "还没发出去", [{ localId: "up-1", kind: "image", name: "a.png", byteLength: 4, attachmentId: "att-1" }]);
  const saved = await first.store.loadDraft("S");
  assert.equal(saved?.text, "还没发出去");
  assert.equal(saved?.attachments[0]?.attachmentId, "att-1");
  assert.equal("uri" in (saved?.attachments[0] ?? {}), false);
  first.store.disconnect();

  const second = await connectShared(t, f, { settings, rpc });
  await second.store.openHistory("S");
  assert.equal((await second.store.loadDraft("S"))?.text, "还没发出去");
  await second.store.saveDraft("S", "", [], undefined, "review-code");
  const skillDraft = await second.store.loadDraft("S");
  assert.deepEqual(skillDraft, { text: "", attachments: [], skill: "review-code" });
  assert.equal(composerPrompt(skillDraft.text, skillDraft.skill), "/review-code");
  await second.store.sendMessage(composerPrompt("发出去了", skillDraft.skill));
  assert.deepEqual(calls.findLast((call) => call.method === "session/send").args.content, [
    { type: "text", text: "/review-code\n发出去了" },
  ]);
  assert.equal(await second.store.loadDraft("S"), null);
  assert.equal(parseDraft("{"), null);
});

test("closing chat flushes the current draft and rejects a retired connection or different account", async (t) => {
  const settings = memoryStore();
  const rpc = ({ method }) => {
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "同标识会话" }] });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 2, hasMore: false, records: [userMessage(2, 100, "hello")] }) });
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  };
  const identity = fixture({ shared: true });
  const first = await connectShared(t, identity, { settings, rpc });
  await first.store.openHistory("S");
  const owner = first.store.getSnapshot().active;
  assert.ok(owner);
  await first.store.noteReadingPosition(0);
  first.store.closeSelection();
  await first.store.saveDraft("S", "退出时的草稿", [], owner);
  first.store.disconnect();

  const other = await connectShared(t, fixture({ shared: true }), { settings, rpc });
  await other.store.openHistory("S");
  assert.equal(await other.store.loadDraft("S"), null);
  other.store.disconnect();

  const next = await connectShared(t, identity, { settings, rpc: ({ method, args }) => method === "session/history"
    ? (assert.equal(args.throughSeq, 0), ok(page([userMessage(0, 90, "更早")], false))) : rpc({ method }) });
  await next.store.openHistory("S");
  await next.store.saveDraft("S", "过期窗口的草稿", [], owner);
  assert.equal((await next.store.loadDraft("S"))?.text, "退出时的草稿");
  assert.equal(next.store.getSnapshot().chat.items.some(item => item.kind === "user" && item.text === "更早"), true);
});

test("opening a session reports loading and failed history until a retry succeeds", async (t) => {
  let historyRequests = 0;
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history"] });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "会话" }] });
      case "session/history": return ++historyRequests === 1
        ? { ok: false, error: { code: "authority/unavailable" } } : ok(HISTORY);
      default: throw new Error(method);
    }
  } });
  const opening = store.openHistory("S");
  assert.equal(store.getSnapshot().sessionId, "S");
  assert.equal(store.getSnapshot().historyStatus, "loading");
  await assert.rejects(opening, { code: "authority/unavailable" });
  assert.equal(store.getSnapshot().historyStatus, "failed");
  await store.refreshHistory();
  assert.equal(store.getSnapshot().historyStatus, null);
  assert.deepEqual(store.getSnapshot().history, HISTORY);
});

test("opening a session pages history through the saved reading seq", async (t) => {
  const settings = memoryStore();
  const calls = [];
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { settings, rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "阅读" }] });
      case "session/history": return ok(page([userMessage(0, 90, "更早")], false));
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 2, hasMore: true, records: [userMessage(2, 100, "现在")] }) });
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  assert.equal(calls.some((call) => call.method === "session/history"), false);
  await store.noteReadingPosition(0);
  store.closeSelection();
  await store.openHistory("S");
  const history = calls.filter((call) => call.method === "session/history");
  assert.equal(history.at(-1)?.args.throughSeq, 0);
  assert.equal(history.at(-1)?.args.beforeSeq, undefined);
  assert.equal(store.getSnapshot().chat?.items.some((item) => item.kind === "user" && item.text === "更早"), true);
  const raw = (await settings.keys("reading/"))[0];
  assert.equal(parseReadingPosition(await settings.get(raw), "S")?.seq, 0);
});

test("session search keeps the cursor and rename updates the visible title", async (t) => {
  const calls = [];
  let search = 0;
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "旧标题" }] });
      case "session/search": {
        search += 1;
        return search === 1
          ? ok({ items: [{ sessionId: "S", title: "旧标题" }], hasMore: true, nextCursor: "page-2" })
          : ok({ items: [{ sessionId: "Q", title: "另一段" }], hasMore: false });
      }
      case "session/rename": return ok({ title: args.title, seq: 3 });
      case "session/archive": return ok({ archivedSessionIds: [args.sessionId] });
      default: throw new Error(method);
    }
  } });
  const first = await store.searchSessions("标题");
  assert.equal(first.hasMore, true);
  assert.equal(first.nextCursor, "page-2");
  const second = await store.searchSessions("标题", first.nextCursor);
  assert.equal(second.hasMore, false);
  assert.equal(second.items[0]?.sessionId, "Q");
  assert.equal(calls.filter((call) => call.method === "session/search").map((call) => call.args.cursor).join(","), ",page-2");
  assert.equal(store.getSnapshot().sessions?.some((row) => row.sessionId === "Q"), true);
  await store.renameSession("S", "新标题");
  assert.equal(store.getSnapshot().sessions?.find((row) => row.sessionId === "S")?.title, "新标题");
  await store.archiveSession("S");
  assert.equal(calls.some((call) => call.method === "session/archive" && call.args.sessionId === "S"), true);
  assert.equal(HISTORY.records.length, 0);
});
