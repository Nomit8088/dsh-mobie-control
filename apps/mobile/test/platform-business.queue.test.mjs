/**
 * Managed send content, queue mutations, projection refresh, and stop cleanup.
 * The reducer and parser stay the authority; this only checks the store wire shape.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { chatTurnActive } from "../src/chat/index.ts";
import { assistantChunk, assistantStart, snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { connectShared, fixture, ok } from "./platform-business-harness.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CAPS = [
  "session/list", "session/history", "session/subscribe", "session/send", "session/stop",
  "session/queue", "session/projections",
];

test("managed send accepts content parts, queue actions, and clears the stream after stop", async (t) => {
  const calls = [];
  const f = fixture({ shared: true });
  const { store, transport } = await connectShared(t, f, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/subscribe": return ok({
        subId: "sub-S",
        snapshot: snapshot({ cursor: 1, records: [userMessage(1, 100, "kept")] }),
      });
      case "session/unsubscribe": return ok({});
      case "session/send": return ok({ accepted: true });
      case "session/stop": return ok({ accepted: true });
      case "session/queue/update": return ok({ accepted: true });
      case "session/projections": return ok({
        kind: "sequenced",
        asOfSeq: 1,
        values: {
          inbox: {
            "next-turn": [{ id: "m1", role: "user", content: [{ type: "text", text: "排队" }], source: { kind: "user" } }],
            "next-step": [],
          },
        },
      });
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  await store.sendMessage(" hello ");
  await store.sendMessage([{ type: "text", text: " caption " }, { type: "image", attachmentId: "att-1" }], "steer");
  await assert.rejects(store.sendMessage([]), { code: "authority/unavailable" });
  await store.updateQueue("m1", { kind: "remove" });
  await store.updateQueue("m1", { kind: "edit", content: [{ type: "text", text: " 改后 " }] });
  await store.updateQueue("m1", { kind: "steer" });
  await store.refreshProjections();

  const send = calls.filter((call) => call.method === "session/send").map((call) => call.args);
  assert.equal(send.length, 2);
  assert.equal(send[0].mode, "queue");
  assert.deepEqual(send[0].content, [{ type: "text", text: "hello" }]);
  assert.equal(send[1].mode, "steer");
  assert.deepEqual(send[1].content, [{ type: "text", text: "caption" }, { type: "image", attachmentId: "att-1" }]);
  assert.deepEqual(calls.filter((call) => call.method === "session/queue/update").map((call) => call.args.action), [
    { kind: "remove" },
    { kind: "edit", content: [{ type: "text", text: "改后" }] },
    { kind: "steer" },
  ]);
  assert.deepEqual(store.getSnapshot().chat?.queue, {
    status: "ready",
    items: [{ id: "m1", text: "排队", target: "next-turn", textOnly: true }],
  });

  const push = transport.sockets[0].push;
  push({ t: "assistant", subId: "sub-S", sessionId: "S", frame: assistantStart({ revision: 1, startedAfterSeq: 1 }) });
  push({ t: "assistant", subId: "sub-S", sessionId: "S", frame: assistantChunk({ revision: 2, text: "running" }) });
  await delay(120);
  assert.equal(chatTurnActive(store.getSnapshot().chat), true);
  await store.stopSession();
  assert.equal(calls.some((call) => call.method === "session/stop"), true);
  assert.equal(store.getSnapshot().chat?.streaming, undefined);
  assert.equal(chatTurnActive(store.getSnapshot().chat), false);
  assert.equal(store.getSnapshot().chat?.items.some((item) => item.kind === "user" && item.text === "kept"), true);
});

test("a live inbox splice updates a known queue and re-reads an unknown one", async (t) => {
  const calls = [];
  const m1 = { id: "m1", role: "user", content: [{ type: "text", text: "追加" }], source: { kind: "user" } };
  let inbox = { "next-turn": [], "next-step": [] };
  const f = fixture({ shared: true });
  const { store, transport } = await connectShared(t, f, { rpc: ({ method }) => {
    calls.push(method);
    switch (method) {
      case "host/info": return ok({ caps: CAPS });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({
        cursor: 1, records: [userMessage(1, 100, "kept")], projections: { asOfSeq: 1, values: {} },
      }) });
      case "session/unsubscribe": return ok({});
      case "session/projections": return ok({ kind: "sequenced", asOfSeq: 2, values: { inbox } });
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  assert.equal(store.getSnapshot().chat?.queue?.status, "unknown");
  const push = transport.sockets[0].push;
  const splice = (seq, data) => push({ t: "event", subId: "sub-S", sessionId: "S", seq,
    event: { type: "agent/inbox/spliced", seq, time: 100 + seq, data } });
  inbox = { "next-turn": [m1], "next-step": [] };
  splice(2, { target: "next-turn", start: 0, inserted: [m1] });
  await delay(120);
  assert.equal(calls.filter((method) => method === "session/projections").length, 1);
  assert.deepEqual(store.getSnapshot().chat?.queue, { status: "ready", items: [{ id: "m1", text: "追加", target: "next-turn", textOnly: true }] });
  splice(3, { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
  await delay(120);
  assert.equal(calls.filter((method) => method === "session/projections").length, 1);
  assert.deepEqual(store.getSnapshot().chat?.queue, { status: "ready", items: [] });
});
