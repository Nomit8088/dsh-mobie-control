/**
 * Managed-session drafts, reading anchors, and search pages.
 * The handshake fixture is real; the business RPC is the fake.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assistantMessage, page, snapshot, stepEnd, turnEnd, turnStart, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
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
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 2, hasMore: true, records: [userMessage(2, 100, "hello")] }) });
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
    ? (assert.equal(args.beforeSeq, 2), ok(page([userMessage(0, 90, "更早"), turnStart(1, 95, 1)], false))) : rpc({ method }) });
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

test("reopening a clipped chat restores both turns without jumping past the intervening history", async (t) => {
  const settings = memoryStore();
  const historyRequests = [];
  const events = [
    turnStart(0, 90, 1), userMessage(1, 91, "第一轮提问"), assistantMessage(2, 92, "第一轮回复"), turnEnd(3, 93, 1),
    turnStart(4, 94, 2), userMessage(5, 95, "第二轮提问"), assistantMessage(6, 96, "第二轮回复", { turn: 2 }), turnEnd(7, 97, 2),
  ];
  const { store } = await connectShared(t, fixture({ shared: true }), { settings, rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S", title: "阅读" }] });
      case "session/history": {
        historyRequests.push(args);
        const end = Math.min(args.beforeSeq ?? Infinity, args.throughSeq + 1);
        const start = Math.max(0, end - 3);
        return ok(page(events.slice(start, end), start > 0));
      }
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 7, hasMore: true, records: events.slice(6) }) });
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  assert.equal(historyRequests.length, 0);
  await store.noteReadingPosition(1);
  store.closeSelection();
  await store.openHistory("S");
  assert.deepEqual(store.getSnapshot().chat?.items.map(({ text }) => text), ["第一轮提问", "第一轮回复", "第二轮提问", "第二轮回复"]);
  assert.deepEqual(historyRequests, [
    { sessionId: "S", beforeSeq: 6, throughSeq: 7, maxMessages: 40 },
    { sessionId: "S", beforeSeq: 3, throughSeq: 7, maxMessages: 40 },
  ]);
  assert.equal(store.getSnapshot().chat.hasMore, false);
  const raw = (await settings.keys("reading/"))[0];
  assert.equal(parseReadingPosition(await settings.get(raw), "S")?.seq, 1);
});

test("a broken restore page leaves the live window and can be retried from the raw event boundary", async (t) => {
  const settings = memoryStore();
  const historyRequests = [];
  const { store } = await connectShared(t, fixture({ shared: true }), { settings, rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({ cursor: 3, hasMore: true }) });
      case "session/history":
        historyRequests.push(args.beforeSeq);
        if (args.beforeSeq === 4) return ok(page([turnEnd(3, 103, 1)], true));
        if (historyRequests.length === 2) return ok(page([userMessage(0, 100, "隔开的旧消息")], false));
        return ok(page([userMessage(0, 100, "提问"), assistantMessage(1, 101, "回复"), stepEnd(2, 102, 1, 1)], false));
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  await store.noteReadingPosition(0);
  store.closeSelection();
  await store.openHistory("S");
  assert.deepEqual(historyRequests, [4, 3]);
  assert.equal(store.getSnapshot().following, true);
  assert.deepEqual(store.getSnapshot().chat.items, []);
  assert.equal(store.getSnapshot().chat.hasMore, true);
  await store.loadOlderHistory();
  assert.deepEqual(historyRequests, [4, 3, 3]);
  assert.deepEqual(store.getSnapshot().chat.items.map(({ text }) => text), ["提问", "回复"]);
  assert.equal(store.getSnapshot().chat.hasMore, false);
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

test("incomplete RC1 searches reject without replacing the previous results with an empty page", async t => {
  let failure;
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    if (method === "host/info") return ok({ caps: CAPS });
    if (method === "session/list") return ok({ items: [] });
    assert.equal(method, "session/search");
    if (args.query === "none") return ok({ items: [], hasMore: false });
    if (!args.cursor) return ok({ items: [{ sessionId: "A" }], hasMore: true, nextCursor: "next" });
    return { ok: false, error: failure };
  } });
  for (failure of [{ code: "internal/upstream-error" }, { code: "internal/upstream-timeout" }, { code: "capability/unavailable" },
    { code: "protocol/args-invalid", details: { restart: true } }]) {
    const first = await store.searchSessions("word");
    const sessions = store.getSnapshot().sessions;
    await assert.rejects(store.searchSessions("word", first.nextCursor), failure);
    assert.equal(store.getSnapshot().sessions, sessions);
  }
  assert.deepEqual(await store.searchSessions("none"), { items: [], hasMore: false });
});

test("a late search continuation cannot restore a revoked session or publish a partial page", async t => {
  const { store, transport } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    if (method === "host/info") return ok({ caps: CAPS });
    if (method === "session/list") return ok({ items: [{ sessionId: "A" }, { sessionId: "B" }] });
    if (!args.cursor) return ok({ items: [{ sessionId: "A" }], hasMore: true, nextCursor: "next" });
    transport.sockets[0].push({ t: "session/access/revoked", sessionId: "B" });
    return ok({ items: [{ sessionId: "C" }, { sessionId: "B", title: "revoked" }], hasMore: false });
  } });
  const first = await store.searchSessions("word");
  await assert.rejects(store.searchSessions("word", first.nextCursor), { code: "resource/not-found" });
  assert.deepEqual(store.getSnapshot().sessions.map(row => row.sessionId), ["A"]);
});

test("pin and unpin refresh authoritative host ordering, including host-side changes", async (t) => {
  let pinned = ["B"];
  const writes = [];
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/pin", "session/unpin"] });
      case "session/list": return ok({ items: [...pinned.map(sessionId => ({ sessionId, pinned: true })),
        ...["A", "B"].filter(id => !pinned.includes(id)).map(sessionId => ({ sessionId }))] });
      case "session/pin":
        writes.push(args);
        pinned = [args.sessionId, ...pinned.filter(id => id !== args.sessionId)];
        return ok({ pinnedSessionIds: pinned });
      case "session/unpin":
        writes.push(args);
        pinned = pinned.filter(id => id !== args.sessionId);
        return ok({ pinnedSessionIds: pinned });
      default: throw new Error(method);
    }
  } });
  const rows = () => store.getSnapshot().sessions.map(row => [row.sessionId, !!row.pinned]);
  assert.deepEqual(rows(), [["B", true], ["A", false]]);
  await store.pinSession("A");
  assert.deepEqual(rows(), [["A", true], ["B", true]]);
  await store.unpinSession("B");
  assert.deepEqual(rows(), [["A", true], ["B", false]]);
  pinned = ["B"];
  await store.listSessions();
  assert.deepEqual(rows(), [["B", true], ["A", false]]);
  assert.deepEqual(writes.map(({ sessionId }) => sessionId), ["A", "B"]);
});

test("home can fork a listed session without opening it and still fences unlisted or retired sessions", async (t) => {
  const writes = [];
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/fork"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/fork": writes.push(args); return ok({ sessionId: "F" });
      default: throw new Error(method);
    }
  } });
  await assert.rejects(store.forkSession("S"), { code: "resource/not-found" });
  await assert.rejects(store.forkSession("X", "list"), { code: "resource/not-found" });
  assert.equal(await store.forkSession("S", "list"), "F");
  assert.equal(store.getSnapshot().sessionId, null);
  store.disconnect();
  await assert.rejects(store.forkSession("S", "list"));
  assert.deepEqual(writes.map(({ sessionId }) => sessionId), ["S"]);
  assert.match(writes[0].operationId, /^bop_[A-Za-z0-9_-]{21}[AQgw]$/);
});

test("archived filter propagates to session/list and session/search and preserves pending under archived-only", async (t) => {
  const f = fixture({ shared: true });
  const calls = [];
  const allRows = [
    { sessionId: "active-1", title: "进行中会话", workspaceId: "ws-1" },
    { sessionId: "arch-1", title: "历史归档", workspaceId: "ws-1", archived: true },
  ];
  const { store } = await connectShared(t, f, {
    rpc: ({ method, args }) => {
      calls.push({ method, args });
      switch (method) {
        case "host/info":
          return ok({ caps: ["workspace/list", "session/list", "session/search", "pending/list", "approval"] });
        case "workspace/list":
          return ok({
            items: [{ workspaceId: "ws-1", title: "主工作区", sessionCount: 1 }],
            archivedSessionIds: ["arch-1"],
          });
        case "session/list": {
          const mode = args.archived ?? "hide";
          const items = mode === "show"
            ? allRows
            : mode === "only"
              ? allRows.filter((row) => row.sessionId === "arch-1").map(({ archived: _ignored, ...rest }) => rest)
              : allRows.filter((row) => row.sessionId === "active-1");
          return ok({ items });
        }
        case "session/search":
          return ok({ items: allRows.filter((row) => args.archived === "only" ? row.sessionId === "arch-1" : true), hasMore: false });
        case "pending/list":
          return ok({
            items: [{
              kind: "approval",
              pendingId: "p-1",
              sessionId: "active-1",
              agentId: "agent",
              toolName: "shell",
              createdAt: f.now,
              answerable: true,
            }],
          });
        default:
          throw new Error(method);
      }
    },
  });

  await store.refreshPending();
  assert.equal(store.getSnapshot().archivedFilter, "hide");
  assert.deepEqual(calls.find((c) => c.method === "session/list")?.args, {});
  assert.deepEqual(store.getSnapshot().sessions?.map((r) => r.sessionId), ["active-1"]);
  assert.equal(store.getSnapshot().pending.length, 1);

  await store.setArchivedFilter("show");
  assert.equal(store.getSnapshot().archivedFilter, "show");
  assert.deepEqual(calls.findLast((c) => c.method === "session/list")?.args, { archived: "show" });
  assert.deepEqual(store.getSnapshot().sessions?.map((r) => [r.sessionId, Boolean(r.archived)]), [
    ["active-1", false],
    ["arch-1", true],
  ]);

  await store.searchSessions("归档");
  assert.deepEqual(calls.findLast((c) => c.method === "session/search")?.args, { query: "归档", archived: "show" });

  await store.setArchivedFilter("only");
  assert.deepEqual(calls.findLast((c) => c.method === "session/list")?.args, { archived: "only" });
  assert.deepEqual(store.getSnapshot().sessions?.map((r) => [r.sessionId, Boolean(r.archived)]), [["arch-1", true]]);
  assert.equal(store.getSnapshot().pending.length, 1, "active pending approvals survive archived-only browsing");

  await store.setArchivedFilter("hide");
  assert.deepEqual(calls.findLast((c) => c.method === "session/list")?.args, {});
  assert.deepEqual(store.getSnapshot().sessions?.map((r) => r.sessionId), ["active-1"]);
});
