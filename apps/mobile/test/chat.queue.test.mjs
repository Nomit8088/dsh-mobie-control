/**
 * Pending-inbox queue parser (protocol §5.13).
 *
 * The single most important property under test is that the phone can never
 * conflate "the host did not report a queue" with "the queue is empty". The
 * projection has two upstream sources and only the live one carries `inbox`, so
 * every test below treats a missing key as `unknown` — never as `items: []`.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  composeQueueRows,
  parseInboxProjection,
  parseSessionQueue,
  queueEmptyExplanation,
  queueStripSummary,
  queueTargetLabel,
  reconcilePendingQueue,
} from "../src/chat/queue.ts";

const message = (id, text, extra = {}) => ({
  id,
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: "user" },
  ...extra,
});

test("a well-formed inbox parses both lists with the target attached", () => {
  const view = parseInboxProjection({
    "next-turn": [message("m1", "先跑测试"), message("m2", "再看日志")],
    "next-step": [message("m3", "顺便重命名")],
  });
  assert.equal(view.status, "ready");
  assert.deepEqual(view.items, [
    // next-step runs soonest, so it renders first.
    { id: "m3", text: "顺便重命名", target: "next-step", textOnly: true },
    { id: "m1", text: "先跑测试", target: "next-turn", textOnly: true },
    { id: "m2", text: "再看日志", target: "next-turn", textOnly: true },
  ]);
});

test("an explicitly empty inbox is ready-and-empty, not unknown", () => {
  const view = parseInboxProjection({ "next-turn": [], "next-step": [] });
  assert.deepEqual(view, { status: "ready", items: [] });
  // The distinction the UI depends on: "empty" is a claim, "unknown" is not.
  const unknown = parseInboxProjection(undefined);
  assert.notDeepEqual(view, unknown);
  assert.equal(unknown.status, "unknown");
});

test("a missing inbox key is unknown, never an empty queue", () => {
  // This is the cold/unattached-session shape: `values` exists but carries no
  // agent-loop runtime projection. Coercing it to [] would fabricate "0 条排队".
  for (const value of [undefined, null, {}, { other: [] }, 42, "inbox", [], true]) {
    const view = parseInboxProjection(value);
    assert.equal(view.status, "unknown", JSON.stringify(value));
    assert.equal("items" in view, false, JSON.stringify(value));
  }
});

test("a partially reported inbox is malformed, not empty", () => {
  for (const value of [
    { "next-turn": [] },
    { "next-step": [] },
    { "next-turn": [], "next-step": undefined },
    { "next-turn": [], "next-step": {} },
    { "next-turn": "nope", "next-step": [] },
    { "next-turn": null, "next-step": [] },
  ]) {
    const view = parseInboxProjection(value);
    assert.deepEqual(view, { status: "unknown", reason: "malformed" }, JSON.stringify(value));
  }
});

test("dirty entries are dropped without taking the good rows down", () => {
  const view = parseInboxProjection({
    "next-turn": [
      message("good", "保留我"),
      null,
      42,
      "string",
      [],
      message("no-role", "x", { role: undefined }),
      message("bad-role", "模型说的话", { role: "assistant" }),
      message("", "空 id"),
      message("   ", "空白 id"),
      message("no-content", "", { content: undefined }),
      message("empty-content", "", { content: [] }),
      message("blank-text", "   "),
      message("no-source", "来源缺失", { source: undefined }),
      message("bad-source", "来源异常", { source: { rpcId: "r_1" } }),
    ],
    "next-step": [],
  });
  assert.equal(view.status, "ready");
  assert.deepEqual(view.items.map((item) => item.id), ["good"]);
});

test("attachment-only messages retain a label, mixed content stays non-editable and reasoning stays hidden", () => {
  const view = parseInboxProjection({
    "next-turn": [
      { id: "img", role: "user", content: [{ type: "image", attachment: { id: "a1" } }], source: { kind: "user" } },
      { id: "file", role: "user", content: [{ type: "text", text: "看看" }, { type: "file", attachment: { name: "notes.md", path: "/private" } }], source: { kind: "user" } },
      { id: "reason", role: "user", content: [{ type: "reasoning", text: "思考" }], source: { kind: "user" } },
      { id: "mixed", role: "user", content: [{ type: "reasoning", text: "思考" }, { type: "text", text: "真正的文本" }], source: { kind: "user" } },
      { id: "weird", role: "user", content: [{ type: "text", text: 42 }, { type: "text" }, null], source: { kind: "user" } },
    ],
    "next-step": [],
  });
  assert.equal(view.status, "ready");
  assert.deepEqual(view.items, [
    { id: "img", text: "[图片] 图片", target: "next-turn" },
    { id: "file", text: "[文件] notes.md\n看看", target: "next-turn" },
    { id: "mixed", text: "真正的文本", target: "next-turn" },
  ]);
});

test("multiple text blocks join in order and trim each part", () => {
  const view = parseInboxProjection({
    "next-turn": [{
      id: "multi",
      role: "user",
      content: [{ type: "text", text: "  第一行  " }, { type: "text", text: "   " }, { type: "text", text: "第二行" }],
      source: { kind: "user" },
    }],
    "next-step": [],
  });
  assert.equal(view.status, "ready");
  assert.equal(view.items[0].text, "第一行\n第二行");
});

test("an id duplicated across both lists is rendered once", () => {
  const view = parseInboxProjection({
    // Upstream guarantees uniqueness; the parser defends anyway so "remove one"
    // can never become ambiguous. `next-step` is parsed first, so it keeps the id.
    "next-turn": [message("dup", "先到的")],
    "next-step": [message("dup", "后到的"), message("unique", "独立的")],
  });
  assert.equal(view.status, "ready");
  assert.deepEqual(view.items.map((item) => item.id), ["dup", "unique"]);
  assert.equal(view.items.find((item) => item.id === "dup").text, "后到的");
  assert.equal(view.items.length, 2);
});

test("the client requestId is correlated only from a user source", () => {
  const view = parseInboxProjection({
    "next-turn": [
      message("with-rpc", "带 rpcId", { source: { kind: "user", rpcId: "r_abc12345" } }),
      message("plain", "没有 rpcId"),
      message("empty-rpc", "空 rpcId", { source: { kind: "user", rpcId: "" } }),
      message("model-source", "非用户来源", { source: { kind: "model", rpcId: "r_zzz" } }),
    ],
    "next-step": [],
  });
  assert.equal(view.status, "ready");
  const byId = new Map(view.items.map((item) => [item.id, item]));
  assert.equal(byId.get("with-rpc").rpcId, "r_abc12345");
  assert.equal(byId.get("plain").rpcId, undefined);
  assert.equal(byId.get("empty-rpc").rpcId, undefined);
  assert.equal(byId.has("model-source"), false);
});

test("only ordinary user inputs count, even when their text matches an internal notice", () => {
  const text = "Agent worker sent a message: 继续";
  const hidden = ["agent-message", "subagent-settled", "tool-jobs", "user-approval", "user-question-reply", "team-message", "future-source"]
    .map(kind => message(kind, text, { source: { kind, rpcId: "r_1" } }));
  const inbox = { "next-turn": hidden.slice(0, 3), "next-step": hidden.slice(3) };
  assert.deepEqual(parseInboxProjection(inbox), { status: "ready", items: [] });
  // Trimming the prompt ID would target the hidden agent-message instead.
  const id = " agent-message ";
  inbox["next-turn"].splice(1, 0, message(id, text));
  const view = parseSessionQueue({ kind: "sequenced", asOfSeq: 8, values: { inbox } });
  assert.deepEqual(view.items, [{ id, text, target: "next-turn", textOnly: true }]);
  assert.equal(queueStripSummary(view, 0, { online: true, supported: true }), "1 条排队");
});

test("the parser is total: hostile values never throw", () => {
  const circular = { "next-turn": [], "next-step": [] };
  circular.self = circular;
  const nested = { "next-turn": [[[[[]]]]], "next-step": [{ id: {}, role: "user", content: "x" }] };
  for (const value of [circular, nested, Symbol("s"), () => undefined, new Map(), new Date(), NaN, -0, 10n]) {
    assert.doesNotThrow(() => parseInboxProjection(value));
  }
});

test("session/projections envelopes are unwrapped, migration and null are unknown", () => {
  const inbox = { "next-turn": [message("m1", "排队")], "next-step": [] };
  assert.deepEqual(parseSessionQueue({ kind: "sequenced", asOfSeq: 9, values: { inbox } }), {
    status: "ready",
    items: [{ id: "m1", text: "排队", target: "next-turn", textOnly: true }],
  });
  // A bare values map (older bridge) is accepted the same way.
  assert.equal(parseSessionQueue({ inbox }).status, "ready");
  // `null` = the host has no projection block for this session at all.
  assert.deepEqual(parseSessionQueue(null), { status: "unknown", reason: "absent" });
  assert.deepEqual(parseSessionQueue(undefined), { status: "unknown", reason: "absent" });
  // migration-required carries cached hints, not the live inbox.
  assert.deepEqual(parseSessionQueue({ kind: "migration-required", values: { inbox } }), {
    status: "unknown",
    reason: "absent",
  });
  // An unknown envelope kind is not trusted.
  assert.deepEqual(parseSessionQueue({ kind: "cached", values: { inbox } }), {
    status: "unknown",
    reason: "absent",
  });
});

test("reconcile drops a pending row the host now confirms by rpcId or id", () => {
  const pending = [{ id: "local:r1", text: "排队中", target: "next-turn", rpcId: "r1" }];
  // Confirmed via the durable row's rpcId.
  assert.deepEqual(
    reconcilePendingQueue(pending, { status: "ready", items: [{ id: "m9", text: "排队中", target: "next-turn", rpcId: "r1" }] }, 1000, 15_000, () => 1000),
    [],
  );
  // Confirmed by identical row id (a durable echo reusing the same identity).
  assert.deepEqual(
    reconcilePendingQueue(
      [{ id: "m1", text: "x", target: "next-turn" }],
      { status: "ready", items: [{ id: "m1", text: "x", target: "next-turn" }] },
      1000,
      15_000,
      () => 1000,
    ),
    [],
  );
});

test("reconcile keeps a row inside the grace window and drops it after", () => {
  const pending = [{ id: "local:r1", text: "排队中", target: "next-turn", rpcId: "r1" }];
  const empty = { status: "ready", items: [] };
  assert.equal(reconcilePendingQueue(pending, empty, 14_999, 15_000, () => 1000).length, 1);
  assert.equal(reconcilePendingQueue(pending, empty, 16_000, 15_000, () => 1000).length, 0);
});

test("reconcile never settles rows while the queue is unreadable", () => {
  // `unknown` cannot confirm or deny: the row must survive its grace window
  // instead of being silently promoted to "sent".
  const pending = [{ id: "local:r1", text: "排队中", target: "next-turn", rpcId: "r1" }];
  for (const view of [{ status: "unknown", reason: "absent" }, { status: "unknown", reason: "malformed" }, { status: "unsupported" }]) {
    assert.equal(reconcilePendingQueue(pending, view, 1000, 15_000, () => 1000).length, 1, JSON.stringify(view));
    assert.equal(reconcilePendingQueue(pending, view, 99_999, 15_000, () => 1000).length, 0, JSON.stringify(view));
  }
});

test("reconcile with no pending rows is a no-op", () => {
  assert.deepEqual(reconcilePendingQueue([], { status: "ready", items: [] }, 0, 1000, () => 0), []);
});

test("compose keeps durable rows first and pending rows last within their target", () => {
  const view = {
    status: "ready",
    items: [
      { id: "s1", text: "下一步", target: "next-step", textOnly: true },
      { id: "t1", text: "下一回合", target: "next-turn" },
    ],
  };
  const rows = composeQueueRows(view, [
    { id: "local:r1", text: "刚刚发送", target: "next-turn", rpcId: "r1" },
    { id: "local:r2", text: "另一条", target: "next-turn", rpcId: "r2" },
  ]);
  // Durable rows first (in target order), then unconfirmed rows in send order.
  assert.deepEqual(rows.map((row) => row.id), ["s1", "t1", "local:r1", "local:r2"]);
  // Once a durable row carries the rpcId, its pending copy is not rendered twice.
  const withRpc = composeQueueRows(
    { status: "ready", items: [{ id: "t9", text: "另一条", target: "next-turn", rpcId: "r2" }] },
    [{ id: "local:r2", text: "另一条", target: "next-turn", rpcId: "r2" }],
  );
  assert.deepEqual(withRpc.map((row) => row.id), ["t9"]);
});

test("compose still renders pending rows when the queue is unknown", () => {
  // The user just sent while busy; the projection is stale/unavailable. Showing
  // their own accepted send is not fabrication, it is the one thing we know.
  const rows = composeQueueRows(
    { status: "unknown", reason: "absent" },
    [{ id: "local:r1", text: "刚发的", target: "next-turn", rpcId: "r1" }],
  );
  assert.deepEqual(rows.map((row) => row.id), ["local:r1"]);
});

test("strip copy never claims zero while the queue is unknown", () => {
  const online = { online: true, supported: true };
  assert.equal(queueStripSummary({ status: "ready", items: [] }, 0, online), "队列为空");
  assert.equal(queueStripSummary({ status: "ready", items: [] }, 0, { online: true, supported: false }), "电脑端不支持");
  assert.equal(queueStripSummary({ status: "ready", items: [] }, 0, { online: false, supported: true }), "连接后查看");
  assert.equal(queueStripSummary({ status: "unsupported" }, 0, online), "电脑端不支持");
  for (const reason of ["absent", "malformed"]) {
    const text = queueStripSummary({ status: "unknown", reason }, 0, online);
    assert.doesNotMatch(text, /0|为空/, reason);
    assert.equal(text, "无法获取队列");
  }
  // Pending rows keep the count non-zero and are labelled as unconfirmed.
  assert.equal(
    queueStripSummary({ status: "ready", items: [] }, 1, online),
    "0 条排队 +1 待确认",
  );
  assert.equal(
    queueStripSummary({ status: "ready", items: [{ id: "m1", text: "x", target: "next-turn" }] }, 2, online),
    "1 条排队 +2 待确认",
  );
  // An error outranks the count without hiding it.
  assert.equal(queueStripSummary({ status: "ready", items: [] }, 0, { ...online, error: "boom" }), "刷新失败 · 重试");
});

test("empty-state copy distinguishes unsupported, unknown and genuinely empty", () => {
  const unsupported = queueEmptyExplanation({ status: "unsupported" });
  const absent = queueEmptyExplanation({ status: "unknown", reason: "absent" });
  const malformed = queueEmptyExplanation({ status: "unknown", reason: "malformed" });
  const empty = queueEmptyExplanation({ status: "ready", items: [] });
  const all = [unsupported, absent, malformed, empty];
  assert.equal(new Set(all).size, 4);
  for (const text of [unsupported, absent, malformed]) assert.doesNotMatch(text, /没有排队/);
  assert.match(empty, /没有排队/);
});

test("target labels name the execution boundary, not a generic queue position", () => {
  assert.equal(queueTargetLabel("next-step"), "下一步执行");
  assert.equal(queueTargetLabel("next-turn"), "下一回合");
});
