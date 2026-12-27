/**
 * Managed send content, queue mutations, projection refresh, and stop cleanup.
 * The reducer and parser stay the authority; this only checks the store wire shape.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { chatTurnActive } from "../src/chat/index.ts";
import { assistantChunk, assistantStart, event, snapshot, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { connectExclusive, connectShared, fixture, ok } from "./platform-business-harness.mjs";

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
            "next-step": [{ id: "notice", role: "user", content: [{ type: "text", text: "通知" }], source: { kind: "tool-jobs" } }],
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
  await store.refreshProjections();
  for (const action of [{ kind: "remove" }, { kind: "edit", content: [{ type: "text", text: "修改" }] }, { kind: "steer" }]) {
    await assert.rejects(store.updateQueue("notice", action), { code: "session/queue-item-not-found" });
  }
  const expected = store.getSnapshot().chat.queue.items[0];
  await assert.rejects(store.updateQueue("m1", { kind: "remove" }, { ...expected, text: "旧正文" }), { code: "session/queue-item-not-found" });
  await store.updateQueue("m1", { kind: "remove" }, expected);
  await store.updateQueue("m1", { kind: "edit", content: [{ type: "text", text: " 改后 " }] }, expected);
  await store.updateQueue("m1", { kind: "steer" }, expected);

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

test("mixed inbox splices keep host offsets and Team metadata stays silent after reconnect", async (t) => {
  const f = fixture();
  const prompt = userMessage(8, 108, "追加").data;
  const notice = (id, kind) => ({ id, role: "user", source: { kind }, content: [{ type: "text", text: kind }] });
  const reports = [notice("a", "agent-message"), notice("b", "agent-message"), notice("c", "subagent-settled"), notice("d", "tool-jobs")];
  const policy = notice("p", "user-approval");
  const inbox = { "next-step": reports, "next-turn": [] };
  const records = [userMessage(1, 100, "原始请求")];
  let enabled = false;
  const { store, transport } = await connectExclusive(t, f, { rpc: ({ method }) => {
    switch (method) {
      case "host/info": return ok({ caps: [...CAPS, "session/team/get"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/team/get": return ok({ sessionId: "S", enabled });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: snapshot({
        cursor: records.length, records, projections: { asOfSeq: records.length, values: { inbox } },
      }) });
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  } });
  await store.openHistory("S");
  await store.loadTeam();
  assert.deepEqual(store.getSnapshot().chat.queue, { status: "ready", items: [] });
  const push = (type, data) => {
    const seq = records.length + 1;
    const next = event(type, seq, 100 + seq, data);
    records.push(next);
    transport.sockets.at(-1).push({ t: "event", subId: "sub-S", sessionId: "S", seq, event: next });
  };
  push("team/mode", { enabled: true });
  push("command/run", { commandId: "switch", name: "permission", source: { kind: "user" } });
  push("permission/preset", { preset: "default" });
  push("approval/policy", { policy: "ask" });
  push("agent/inbox/spliced", { target: "next-step", start: 4, inserted: [policy] });
  push("command/done", { commandId: "switch", kind: "success" });
  push("agent/inbox/spliced", { target: "next-step", start: 2, inserted: [prompt] });
  push("agent/inbox/spliced", { target: "next-step", start: 0, removedCount: 2, inserted: [] });
  inbox["next-step"] = [prompt, ...reports.slice(2), policy];
  await delay(120);
  const check = () => {
    const { chat, team } = store.getSnapshot();
    assert.equal(chat.lastSeq, records.length);
    assert.equal(chat.unknownEvents, 0);
    assert.deepEqual(chat.items.map(row => row.text), ["原始请求"]);
    assert.deepEqual(chat.queue.items, [{ id: prompt.id, text: "追加", target: "next-step", textOnly: true }]);
    assert.equal(team.enabled, enabled);
  };
  check();
  store.disconnect();
  enabled = true;
  assert.deepEqual(await store.connect({ hostId: f.verifiedBinding.hostId, registrationId: f.registrationId }), { ok: true });
  await store.loadCapabilities();
  await store.listSessions();
  await store.openHistory("S");
  await store.loadTeam();
  check();
});
