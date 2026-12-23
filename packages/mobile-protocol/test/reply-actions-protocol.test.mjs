import assert from "node:assert/strict";
import { test } from "node:test";
import * as p from "../src/index.ts";

const topic = { schemaVersion: 1, threadId: "topic_a", spaceId: "space_1", contextId: "ctx_2" };
const source = { threadId: topic.threadId, spaceId: topic.spaceId, contextId: topic.contextId, requestId: "r0", turnId: "t1",
  sourceMessageId: "msg_12", sourceRevision: 1, sourceKind: "assistant" };
const list = { ...topic, displayGeneration: 1 };
const invoke = { ...topic, sourceMessageId: source.sourceMessageId, actionId: "act_3", setRevision: 8, requestId: "click_17" };
const lookup = { ...topic, namespace: "action", requestId: invoke.requestId };
const action = kind => ({ kind, labelKey: kind, iconKey: kind, actionId: `act_${kind}`, source, setRevision: 8, expiresAt: 900 });
const result = { schemaVersion: 1, requestId: invoke.requestId, operationId: "op_AAECAwQFBgcICQoLDA0ODw" };

test("B01 requests accept only versioned, original private topic coordinates", () => {
  assert.equal(p.BOT_CAP_REPLY_ACTIONS, "bot/v1/reply-actions");
  assert.deepEqual(p.BOT_RPC_METHODS.filter(m => m.startsWith("bot/action/")), ["bot/action/list", "bot/action/invoke"]);
  for (const [method, args] of [["bot/action/list", list], ["bot/action/list", { ...list, sourceMessageId: source.sourceMessageId }],
    ["bot/action/invoke", invoke], ["bot/private/lookup", lookup]]) {
    const frame = { t: "req", id: "rpc1", method, args };
    assert.deepEqual(p.parseBotClientFrame(JSON.stringify(frame)), frame);
    for (const patch of [{ schemaVersion: 2 }, { threadId: "group:test" }, { threadId: `t:bot:user:ct_${"1".repeat(32)}` },
      { accountId: "spoof" }, { toolName: "write" }, { args: {} }, { text: "draft" }, { attachments: [] }, { command: "run" },
      { operationId: result.operationId }, { sourceMessageId: "turn:t1" }, { sourceMessageId: "user:t1" }, { spaceId: "../secret" }]) {
      assert.throws(() => p.parseBotRpcArgs(method, { ...args, ...patch }), { code: "protocol/args-invalid" });
    }
  }
  for (const displayGeneration of [0, -1, 1.5, 2 ** 53, "1"]) {
    assert.equal(p.parseBotPrivateRpcArgs("bot/action/list", { ...list, displayGeneration }), null);
  }
  for (const patch of [{ requestId: "" }, { setRevision: -1 }, { actionId: "a".repeat(129) }, { displayGeneration: 1 }]) {
    assert.equal(p.parseBotPrivateRpcArgs("bot/action/invoke", { ...invoke, ...patch }), null);
  }
  assert.equal(p.isBotPrivateMethod("bot/action/execute"), false);
  const changed = { schemaVersion: 1, t: "bot/private/changed", kind: "action", id: invoke.actionId, threadId: topic.threadId, revision: 1 };
  assert.deepEqual(p.parseBotServerFrame(JSON.stringify(changed)), changed);
  assert.throws(() => p.parseBotServerFrame(JSON.stringify({ ...changed, text: "leak" })), { code: "protocol/bad-frame" });
});

test("B01 sets bind a single source, remove unknown kinds and reject malformed or expired rows", () => {
  const parse = (...items) => p.parseBotPrivateResult("bot/action/list", { schemaVersion: 1, serverTime: 100, setRevision: 8, items });
  const brief = action("brief"), plan = action("plan");
  assert.deepEqual(parse().items, []);
  assert.deepEqual(parse(brief, action("future"), plan).items, [brief, plan]);
  assert.deepEqual(parse({ ...brief, kind: "future" }, plan).items, [plan]);
  for (const kind of p.BOT_ACTION_KINDS) assert.deepEqual(parse(action(kind)).items, [action(kind)]);
  assert.ok(parse({ ...plan, source: { ...source, sourceKind: "operation" } }));
  assert.equal(parse(plan, plan), null);
  assert.equal(parse(brief, plan, action("save"), action("dispatch")), null);
  for (const patch of [{ iconKey: "https://bad" }, { labelKey: "save" }, { setRevision: 9 }, { expiresAt: 100 },
    { expiresAt: 300101 }, { args: {} }, { command: "run" }, { source: { ...source, sourceKind: "user" } },
    { source: { ...source, sourceMessageId: "turn:t1" } }, { source: { ...source, raw: true } }]) assert.equal(parse({ ...brief, ...patch }), null);
  for (const key of Object.keys(source)) {
    const changed = { ...source, [key]: key === "sourceRevision" ? 2 : key === "sourceKind" ? "operation" : "other" };
    assert.equal(parse(brief, { ...plan, source: changed }), null);
  }
  let accessed = false;
  assert.equal(parse({ ...brief, get kind() { accessed = true; return "brief"; } }), null);
  assert.equal(accessed, false);
});

test("B01 direct and recovered action results validate the same discriminated union", () => {
  const parse = value => p.parseBotPrivateResult("bot/action/invoke", value);
  const recover = value => p.parseBotPrivateResult("bot/private/lookup", { schemaVersion: 1, state: "recorded", ref: { kind: "action", value } });
  for (const fields of [{ kind: "read", turnId: "t2" }, { kind: "approval", confirmId: "cf" },
    { kind: "dispatch", originRef: "origin", originRevision: 1, previewId: "preview" },
    { kind: "navigate", target: "approval", ref: "cf" }]) {
    const value = { ...result, ...fields };
    assert.deepEqual(parse(value), value);
    assert.deepEqual(recover(value).ref.value, value);
    for (const patch of [{ operationId: "op_bad" }, { kind: "execute" }, { target: "url" }, { schemaVersion: 2 }, { payload: {} }]) {
      assert.equal(parse({ ...value, ...patch }), null);
      assert.equal(recover({ ...value, ...patch }), null);
    }
  }
});
