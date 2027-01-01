import assert from "node:assert/strict";
import { test } from "node:test";
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_RECEIPTS, botMainThreadId } from "@dsh-mobile/protocol";
import { projectDispatchReceiptText } from "../lib/dispatch-receipt-text.js";
import { BotWssServer } from "../lib/transport.js";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

const legacy = "电脑任务已完成（已核实执行证据）：PRIVATE_HOST，已核实交付文件：PRIVATE_FILE。";
const id = "drec:att_1:succeeded";

test("B04: only controlled assistant receipts project safe text, with or without metadata", () => {
  for (const [role, key] of [["user", id], ["assistant", "ordinary"], ["assistant", "drec::succeeded"],
    ["assistant", "drec:a:b:turn_end"], ["assistant", "drec:a:succeeded:extra"], ["assistant", undefined]]) {
    assert.equal(projectDispatchReceiptText(role, key, legacy), legacy);
  }
  for (const key of [id, "drec:att_2:turn_end"]) {
    const projected = projectDispatchReceiptText("assistant", key, legacy);
    assert.match(projected, /本轮.*待核实/);
    assert.doesNotMatch(projected, /已完成|已核实交付|PRIVATE/);
    assert.equal(projectDispatchReceiptText("assistant", key, projected), projected);
  }
});

test("B04: controlled text stays out of the index and follow-up prompt without an extra model call or a rewrite", async t => {
  const { f, engine, model, scope, turn } = await setup(t, { spaces: false, memory: { autoExtract: false } });
  const { threadId } = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "History");
  await turn(threadId, "查看原任务进度");
  const calls = model.calls.length;
  const actor = scope(threadId);
  await engine.appendDispatchReceiptMessage(actor, { messageId: id, text: legacy, createdAt: Date.now() });
  const indexed = f.ledger.threads.getIndexedMessage(IDS.botId, IDS.accountId, id);
  assert.match(indexed.content, /本轮执行成功.*待核实/);
  assert.doesNotMatch(indexed.content, /PRIVATE|已核实交付/);
  const stored = (await engine.memory.recall({ threadId })).messages.find(m => m.id === id);
  assert.equal(stored.content.parts[0].text, legacy);
  assert.equal(model.calls.length, calls);
  const followup = await turn(threadId, "上次提到的文件现在能看吗？");
  assert.equal(followup.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(followup.calls[0].prompt), /PRIVATE|已核实交付/);
});

test("B04: transport protects legacy, hidden-host and oversized history even with a raw engine page", async t => {
  const { f } = await setup(t, { spaces: false });
  const threadId = botMainThreadId(IDS.botId, IDS.accountId);
  const receipt = { dispatchId: "dp_1", attemptId: "att_1", milestone: "succeeded", hostId: `h_${"a".repeat(32)}`,
    hostName: "PRIVATE_HOST", workspaceName: "PRIVATE_WS", sessionId: "PRIVATE_SESSION",
    files: [{ name: "PRIVATE_FILE", ref: "f_1" }] };
  const item = { role: "assistant", messageId: id, text: legacy, createdAt: Date.now(), dispatchReceipt: receipt };
  const caps = [BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_RECEIPTS];
  const session = { ...IDS, scope: { threadId }, context: { dispatchConfig: true, negotiatedCaps: caps } };
  let visible = true;
  const server = new BotWssServer({ ledger: f.ledger, maxFrameBytes: 1024,
    admission: { getAccountPolicy: () => ({ permissions: { dshDispatch: true } }) },
    dshDispatch: { canSee: () => visible }, dispatchConfig: { historyReceipt: () => receipt },
    engine: { listHistory: async () => ({ threadId, hasMore: true, nextCursor: "more", items: [item] }) } });
  try {
    const history = async () => {
      let frame;
      const conn = { session, ws: { readyState: 1, send: raw => { frame = JSON.parse(raw); } } };
      await server.handleRpc(conn, session, { t: "req", id: "q1", method: "bot/history", args: {} }, {});
      assert.equal(frame.ok, true, JSON.stringify(frame.error));
      assert.equal(frame.value.nextCursor, "more");
      assert.match(frame.value.items[0].text, /本轮执行成功.*待核实/);
      return frame.value.items[0];
    };
    assert.deepEqual((await history()).dispatchReceipt, receipt);
    const safe = async () => assert.doesNotMatch(JSON.stringify(await history()), /PRIVATE|已完成|已核实交付|dispatchReceipt/);
    session.context.negotiatedCaps = [];
    await safe();
    session.context.negotiatedCaps = caps;
    visible = false;
    await safe();
    visible = true;
    receipt.files = Array.from({ length: 10 }, (_, i) => ({ ref: `f_${i}`, name: `PRIVATE_${"x".repeat(100)}` }));
    await safe();
    delete item.dispatchReceipt;
    await safe();
    assert.equal(item.text, legacy);
  } finally { await server.close(); }
});
