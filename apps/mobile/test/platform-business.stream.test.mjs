/**
 * Managed-session streaming: snapshot projection, coalesced assistant chunks,
 * sub_end resubscribe, and the history-only fallback that leaves chat null.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { isStreamingVisible } from "../src/chat/index.ts";
import { assistantChunk, assistantStart, page, snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("managed session projects snapshot text, throttles chunks, and resubscribes after sub_end", async (t) => {
  const calls = [];
  let subCount = 0;
  const f = fixture({ shared: true });
  const { store, transport } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/subscribe"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/history": return ok(page([userMessage(0, 90, "older")], false));
      case "session/subscribe": {
        subCount += 1;
        return ok({
          subId: `sub-${args.sessionId}-${subCount}`,
          snapshot: snapshot({
            cursor: 1,
            hasMore: args.sessionId === "S",
            records: [userMessage(1, 100, args.sessionId === "S" ? "hello from history" : "other")],
          }),
        });
      }
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  } });
  const seen = [];
  store.subscribe(() => {
    const chat = store.getSnapshot().chat;
    if (chat) seen.push({ sessionId: chat.sessionId, resync: chat.resyncRequired, text: chat.streaming?.text ?? "" });
  });
  await store.openHistory("S");
  const chat = store.getSnapshot().chat;
  assert.ok(chat);
  assert.equal(chat.sessionId, "S");
  assert.equal(chat.items.some((item) => item.kind === "user" && item.text === "hello from history"), true);
  assert.equal(calls.find((call) => call.method === "session/subscribe").args.assistantStream, true);
  assert.equal(chat.streaming, undefined);

  const push = transport.sockets[0].push;
  const subId = "sub-S-1";
  push({ t: "assistant", subId, sessionId: "S", frame: assistantStart({ revision: 1, startedAfterSeq: 1 }) });
  push({ t: "assistant", subId, sessionId: "S", frame: assistantChunk({ revision: 2, index: 0, text: "hel" }) });
  push({ t: "assistant", subId, sessionId: "S", frame: assistantChunk({ revision: 3, index: 1, text: "lo" }) });
  push({ t: "assistant", subId: "sub-other", sessionId: "S", frame: assistantChunk({ revision: 4, index: 2, text: "NO" }) });
  push({ t: "assistant", subId, sessionId: "T", frame: assistantChunk({ revision: 4, index: 2, text: "NO" }) });
  assert.equal(store.getSnapshot().chat.streaming, undefined);
  await delay(120);
  assert.equal(store.getSnapshot().chat.streaming?.text, "hello");
  assert.equal(isStreamingVisible(store.getSnapshot().chat), true);

  const before = calls.filter((call) => call.method === "session/subscribe").length;
  push({ t: "sub_end", subId, reason: "resync-required" });
  assert.ok(seen.some((row) => row.resync > 0));
  await delay(80);
  assert.equal(calls.filter((call) => call.method === "session/subscribe").length, before + 1);
  assert.equal(store.getSnapshot().following, true);
  assert.equal(store.getSnapshot().chat.resyncRequired, 0);
  assert.equal(store.getSnapshot().chat.sessionId, "S");

  const historyArgs = [];
  await store.loadOlderHistory();
  historyArgs.push(...calls.filter((call) => call.method === "session/history").map((call) => call.args));
  assert.deepEqual(historyArgs.at(-1), { sessionId: "S", throughSeq: 1, beforeSeq: 1, maxMessages: 40 });
  assert.equal(store.getSnapshot().chat.items.some((item) => item.kind === "user" && item.text === "older"), true);
  assert.equal(store.getSnapshot().chat.hasMore, false);

  await store.openHistory("T");
  assert.equal(store.getSnapshot().chat.sessionId, "T");
  assert.equal(store.getSnapshot().chat.items.some((item) => item.text === "other"), true);
  assert.equal(store.getSnapshot().chat.items.some((item) => item.text === "hello from history"), false);
  store.closeSelection();
  assert.equal(store.getSnapshot().chat, null);
});

test("history-only sessions keep chat null", async (t) => {
  const f = fixture({ shared: true });
  const { store } = await connectShared(t, f, { rpc: ({ method }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/history": return ok(HISTORY);
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  assert.equal(store.getSnapshot().chat, null);
  assert.deepEqual(store.getSnapshot().history, HISTORY);
});
