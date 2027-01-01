import assert from "node:assert/strict";
import { test } from "node:test";
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_REVISE } from "@dsh-mobile/protocol";
import { BOT_CAP_DISPATCH_PLAN, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DSH_DISPATCH } from "@dsh-mobile/protocol";

// The production flag is evaluated at module load, before the client constructs its signed offer.
process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = "1";
const { connectBotSession, supportsBotPrivateApproval, supportsBotPrivateRecords } = await import("../src/transport/bot-connection.ts");
const { createTaskHarness, sampleTrustedTime } = await import("./support/bot-task-harness.mjs");

const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL];
const threadId = "thr_main";
const threadsSummary = { activeThreadId: threadId, totalCount: 1 };
const records = { schemaVersion: 1, threadId, filter: "all" };
const change = { schemaVersion: 1, threadId, t: "bot/private/changed", kind: "card", id: "cf2", revision: 3 };
const cardRequest = { schemaVersion: 1, threadId, confirmId: change.id };
const page = { schemaVersion: 1, cards: [], tasks: [], operations: [], serverTime: 1, snapshotRevision: 1 };

async function connect(t, markers, negotiated = caps) {
  const h = await createTaskHarness(t, { caps: negotiated, markers });
  const { value } = await h.account.connectBot(h);
  const pushes = [];
  const handle = await connectBotSession({
    ...value, crypto: h.crypto, publicTransport: h.publicTransport, time: sampleTrustedTime,
    generation: h.account.currentGeneration(), isCurrent: () => true,
    onPush: frame => pushes.push(frame), onClosed: () => {}, heartbeatIntervalMs: 0,
  });
  t.after(() => handle.close());
  for (const cap of caps) assert.ok(h.observedOffers[0].caps.includes(cap));
  return { ...h, handle, pushes };
}

test("V3 old nodes echoing the offer keep the socket and cannot enable plan or revise", async t => {
  const offered = [...caps, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_PLAN, BOT_CAP_PRIVATE_REVISE];
  const base = { threadsSummary, privateRecords: true, privateApproval: true, dshDispatch: true, dispatchConfig: true };
  const args = { schemaVersion: 1, threadId, turnId: 'turn_1' };
  for (const markers of [{ threadsSummary }, base]) {
    const h = await connect(t, markers, offered);
    await assert.rejects(h.handle.rpc('bot/dispatch/plan', args), { code: 'capability/unavailable' });
    await assert.rejects(h.handle.rpc('bot/private/revise', cardRequest), { code: 'capability/unavailable' });
    assert.deepEqual(h.rpcCalls, []);
  }
  const h = await connect(t, { ...base, dispatchPlan: true }, offered);
  const single = { schemaVersion: 1, turnId: args.turnId, revision: 1, paused: false, items: [] };
  h.setHandler((_, reply) => { reply(single); return true; });
  assert.deepEqual(await h.handle.rpc('bot/dispatch/plan', args), single);
  await assert.rejects(h.handle.rpc('bot/dispatch/plan', { ...args, turnId: 'different' }), { code: 'protocol/bad-frame' });
});

test("A08 four-step WebSocket handshake: legacy missing caps, cap echo and partial acceptance send no unsupported RPC", async t => {
  for (const offered of [[BOT_CAP_CORE, BOT_CAP_THREADS], caps]) {
    const h = await connect(t, { threadsSummary }, offered);
    assert.equal(supportsBotPrivateRecords(h.handle.context), false);
    assert.equal(supportsBotPrivateApproval(h.handle.context), false);
    await assert.rejects(h.handle.rpc("bot/private/records", records), { code: "capability/unavailable" });
    await assert.rejects(h.handle.rpc("bot/private/card", cardRequest), { code: "capability/unavailable" });
    assert.deepEqual(h.rpcCalls, []);
    h.handle.close();
  }
  const h = await connect(t, { threadsSummary, privateRecords: true });
  assert.equal(supportsBotPrivateRecords(h.handle.context), true);
  assert.equal(supportsBotPrivateApproval(h.handle.context), false);
  h.setHandler((_, reply, _fail, ws) => { ws.send(JSON.stringify(change)); reply(page); return true; });
  await assert.rejects(h.handle.rpc("bot/private/card", cardRequest), { code: "capability/unavailable" });
  await assert.rejects(h.handle.rpc("bot/private/records", { ...records, filter: "pending" }), { code: "capability/unavailable" });
  assert.deepEqual(await h.handle.rpc("bot/private/records", records), page);
  assert.equal(h.rpcCalls.length, 1);
  assert.deepEqual(h.pushes, []);
});

test("A08 explicitly accepted cards validate both directions, reject another source and route only invalidations", async t => {
  const h = await connect(t, { threadsSummary, privateRecords: true, privateApproval: true }, [...caps, BOT_CAP_PRIVATE_REVISE]);
  assert.equal(supportsBotPrivateApproval(h.handle.context), true);
  await assert.rejects(h.handle.rpc("bot/private/card", { ...cardRequest, accountId: h.accountId }), { code: "protocol/args-invalid" });
  assert.deepEqual(h.rpcCalls, []);
  const card = { confirmId: change.id, toolCallId: "call_1", turnId: "t1", argsDigest: "f".repeat(64),
    source: { threadId, turnId: "t1", requestId: "r1", sourceMessageId: "m1", sourceKind: "user", sourceRevision: 1 },
    decision: "pending", execution: "not_started", revision: 3, mode: "live", title: "操作", target: "对象",
    impact: "影响", risk: "风险", needsSecondCheck: true, allowTurnGrant: false, updatedAt: 2, expiresAt: 900 };
  const result = { schemaVersion: 1, card, complete: true, details: [{ label: "影响", value: "新增一条评论" }] };
  const changes = [{ key: "body", value: "这是没有协商过的修改" }];
  await assert.rejects(h.handle.rpc("bot/private/revise", { ...cardRequest, turnId: card.turnId, toolCallId: card.toolCallId,
    argsDigest: card.argsDigest, expectedRevision: card.revision, changes }), { code: "capability/unavailable" });
  assert.deepEqual(h.rpcCalls, []);
  for (const bad of [{}, { ...result, editable: changes }, { ...result, extra: true }, { ...result, card: { ...card, confirmId: "wrong" } },
    { ...result, card: { ...card, source: { ...card.source, threadId: "thr_second" } } }]) {
    h.setHandler((_, reply) => { reply(bad); return true; });
    await assert.rejects(h.handle.rpc("bot/private/card", cardRequest), { code: "protocol/bad-frame" });
  }
  h.setHandler((_, reply, _fail, ws) => { ws.send(JSON.stringify(change)); reply(result); return true; });
  assert.deepEqual(await h.handle.rpc("bot/private/card", cardRequest), result);
  assert.deepEqual(h.pushes, [change]);
  const operationId = "op_AAECAwQFBgcICQoLDA0ODw";
  const args = { ...cardRequest, operationId, turnId: card.turnId, toolCallId: card.toolCallId,
    expectedRevision: card.revision, argsDigest: card.argsDigest, decision: { approved: true, grantScope: "once" } };
  const winner = { schemaVersion: 1, operationId, card: { ...card, decision: "declined", execution: "not_executed", revision: 4 } };
  h.setHandler((_, reply) => { reply(winner); return true; });
  assert.deepEqual(await h.handle.rpc("bot/private/decide", args), winner, "the other device won the race");
  for (const patch of [{ operationId: "op_" + "A".repeat(22) }, { card: { ...winner.card, argsDigest: "0".repeat(64) } }]) {
    h.setHandler((_, reply) => { reply({ ...winner, ...patch }); return true; });
    await assert.rejects(h.handle.rpc("bot/private/decide", args), { code: "protocol/bad-frame" });
  }
  const retry = { ...records, operationId, toolCallId: "read_2", expectedRevision: 2, requestId: "retry_2" };
  delete retry.filter;
  h.setHandler((_, reply) => { reply({ schemaVersion: 1, requestId: "unrelated", turnId: "t2" }); return true; });
  await assert.rejects(h.handle.rpc("bot/private/retryRead", retry), { code: "protocol/bad-frame" });
});
