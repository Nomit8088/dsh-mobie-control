import assert from "node:assert/strict";
import { test } from "node:test";
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_REVISE, BOT_CAP_TURN_STATUS, makeBotPushEventId } from "@dsh-mobile/protocol";

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = "1";
const { createTaskHarness, waitFor, sha256Hex } = await import("./support/bot-task-harness.mjs");
const { BotStore } = await import("../src/store/bot-store.ts");
const { BotCache } = await import("../src/store/bot-cache.ts");
const { PRIVATE_REQUESTS_KEY } = await import("../src/store/private-requests.ts");
const threadId = "thr_main", turnId = "t1";
const source = { threadId, turnId, requestId: "r1", sourceMessageId: "m1", sourceKind: "user", sourceRevision: 1 };
const pending = () => ({ confirmId: "cf1", toolCallId: "call1", turnId, argsDigest: "f".repeat(64), source,
  decision: "pending", execution: "not_started", revision: 1, mode: "detached", title: "添加评论", target: "议题", impact: "新增一条评论",
  risk: "项目成员可见", needsSecondCheck: true, allowTurnGrant: false, updatedAt: Date.now(), expiresAt: Date.now() + 120_000 });
const op = { operationId: "op_AAECAwQFBgcICQoLDA0ODw", source, revision: 2, at: Date.now(), label: "工具步骤", total: 1, truncated: false,
  steps: [{ toolCallId: "call1", label: "查询", order: 1, revision: 1, state: "failed", retryable: true }] };

async function fixture(t, { cards = [], operations = [], handler, storeOptions, revise = false } = {}) {
  const h = await createTaskHarness(t, {
    storeOptions,
    caps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_TURN_STATUS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, ...(revise ? [BOT_CAP_PRIVATE_REVISE] : [])],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, turnStatus: true, privateRecords: true, privateApproval: true, ...(revise && { privateRevise: true }) },
  });
  h.setHandler(({ method, args }, reply, fail, ws) => {
    if (handler?.(method, args, reply, fail, ws)) return true;
    if (method === "bot/private/records") {
      reply({ schemaVersion: 1, snapshotRevision: 1, serverTime: Date.now(), tasks: [],
        cards: cards.filter(c => c.source.threadId === args.threadId && (args.filter === "all" || c.decision === "pending")),
        operations: args.filter === "all" ? operations.filter(o => o.source.threadId === args.threadId) : [] });
    } else if (method === "bot/private/card") {
      reply({ schemaVersion: 1, card: cards.find(c => c.confirmId === args.confirmId), details: [{ label: "内容", value: "仅详情可见" }], complete: true });
    } else if (method === "bot/turn/send") reply({ status: "unknown" });
    else if (method === "bot/turn/status") reply({ requestId: args.requestId, status: "unknown" });
    else if (method === "bot/turn/cancel") reply({ cancelled: true });
    else return false;
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  await waitFor(() => active()?.privateCards && active().threads.length === 2);
  return { ...h, active, calls: method => h.rpcCalls.filter(c => c.method === method).map(c => c.args) };
}

test("A15 only a negotiated card signal bound to this account can request private background delivery", async t => {
  const events = [];
  const h = await fixture(t, { storeOptions: { onNotificationSignal: event => events.push(event) } });
  const eventId = id => makeBotPushEventId(h.nodeId, h.botId, "bot/confirm-request", threadId,
    `${h.botId}:${h.accountId}:${id}`, sha256Hex);
  const ws = [...h.activeSockets][0];
  const change = { t: "bot/private/changed", schemaVersion: 1, kind: "card", threadId, id: "cf1", pushEventId: eventId("cf1") };
  const expiresAt = Date.now() + 60_000;
  ws.send(JSON.stringify({ ...change, revision: 1, expiresAt, pushEventId: eventId("other") }));
  ws.send(JSON.stringify({ ...change, revision: 2, expiresAt }));
  ws.send(JSON.stringify({ ...change, revision: 3 }));
  await waitFor(() => events.some(e => e.action === "revoke"));
  assert.deepEqual(events.map(e => [e.eventId, e.action, e.privateApproval]), [
    [change.pushEventId, "signal", true], [change.pushEventId, "revoke", undefined],
  ]);
});

test("A07 corrupted, failed or silently lost journal and invalid frame all prevent dispatch", async t => {
  const h = await fixture(t);
  const set = h.storage.set;
  for (const action of [() => { throw new Error("disk full"); }, () => {}]) {
    h.storage.set = (key, value) => key === PRIVATE_REQUESTS_KEY ? action() : set(key, value);
    assert.equal((await h.store.sendMessage("保留草稿")).code, "storage/unavailable");
    assert.equal(h.active().inFlightRequest, null);
  }
  h.storage.set = set;
  h.storage.map.set(PRIVATE_REQUESTS_KEY, "{");
  assert.equal((await h.store.sendMessage("保留草稿")).code, "storage/unavailable");
  assert.equal((await h.store.sendMessage("字".repeat(64001))).code, "protocol/args-invalid");
  assert.deepEqual(h.calls("bot/turn/send"), []);
  assert.ok(!h.active().messages.some(m => m.text === "保留草稿"));
});

test("A07 switching A → B → A while obtaining randomness or writing the journal never redirects text", async t => {
  const h = await fixture(t);
  for (const [obj, method] of [[h.crypto, "randomBytes"], [h.storage, "set"]]) {
    const original = obj[method].bind(obj);
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    obj[method] = async (...args) => {
      if (method === "randomBytes" || args[0] === PRIVATE_REQUESTS_KEY) { entered.resolve(); await gate.promise; }
      return original(...args);
    };
    const result = h.store.sendMessage("原题草稿");
    await entered.promise;
    await h.store.selectThread("thr_second");
    await h.store.selectThread(threadId);
    gate.resolve();
    assert.equal((await result).ok, false);
    obj[method] = original;
    assert.deepEqual(await h.cache.requests.list(h.store.privateDraftOwner()), []);
  }
  assert.deepEqual(h.calls("bot/turn/send"), []);
});

test("A07 cold start from another topic looks up original coordinates without resending or restoring plaintext", async t => {
  const h = await fixture(t);
  await h.store.selectThread("thr_second");
  assert.equal((await h.store.sendMessage("敏感草稿不落待查表")).code, "turn/result-unknown");
  const requestId = h.active().inFlightRequest.requestId;
  assert.ok(!h.storage.map.get(PRIVATE_REQUESTS_KEY).includes("敏感草稿"));
  await h.store.selectThread(threadId);
  h.store.closeBot();
  const cache = new BotCache(h.storage);
  await cache.init(h.session);
  const fresh = new BotStore({ cache, account: h.account, publicTransport: h.publicTransport, crypto: h.crypto });
  t.after(() => { fresh.setForeground(false); fresh.closeBot(); });
  fresh.syncSession();
  fresh.confirmRegistration({ registrationId: h.registrationId, epoch: h.regEpoch() });
  fresh.setForeground(true);
  await fresh.openBot(h.nodeId, h.botId);
  await waitFor(() => fresh.getSnapshot().active?.turnRecovery?.status === "unknown");
  assert.deepEqual(h.calls("bot/turn/status"), [{ requestId, threadId: "thr_second" }]);
  assert.equal(fresh.getSnapshot().active.inFlightRequest.text, undefined);
  assert.equal(h.calls("bot/turn/send").length, 1);
  cache.retireBot(h.nodeId, h.botId);
  assert.deepEqual(await cache.requests.list(fresh.privateDraftOwner()), []);
  assert.equal(h.storage.map.has(PRIVATE_REQUESTS_KEY), false);
});

test("A10/A13 progress changes only the target and summary, expansion survives terminal, stop uses the displayed handle", async t => {
  const h = await fixture(t);
  const socket = [...h.activeSockets][0];
  let seq = 0;
  const send = frame => socket.send(JSON.stringify({ ...frame, threadId, turnId, seq: ++seq }));
  send({ t: "bot/turn/started", requestId: "r1", startedAt: Date.now(), model: "deepseek-chat" });
  await waitFor(() => h.active().streaming?.turnId === turnId);
  const steps = h.store.privateSteps;
  const counters = { screen: 0, summary: 0, other: 0 };
  t.after(h.store.subscribe(() => counters.screen++));
  t.after(steps.subscribe(turnId, () => counters.summary++));
  t.after(steps.subscribe("other", () => counters.other++));
  const progress = (toolCallId, phase) => send({ t: "bot/tool/progress", toolCallId, phase, toolName: "bot_web_search", at: Date.now(), summary: "SECRET" });
  progress("s1", "started");
  progress("s2", "started");
  await waitFor(() => steps.get(turnId)?.total === 2);
  const other = steps.get(turnId).steps[0];
  for (let i = 0; i < 100; i++) progress("s2", "progress");
  progress("s2", "completed");
  await waitFor(() => steps.get(turnId).steps[1].state === "succeeded");
  assert.equal(other, steps.get(turnId).steps[0]);
  assert.equal(JSON.stringify(steps.get(turnId)).includes("SECRET"), false);
  assert.deepEqual(counters, { screen: 0, summary: 4, other: 0 });
  assert.ok(!steps.get(turnId).expanded);
  steps.toggle(turnId);
  for (const wrong of [{ threadId: "thr_second" }, { turnId: "other" }, { connectionSerial: -1 }]) {
    assert.equal(await h.store.cancelActiveTurn(undefined, { threadId, turnId, ...wrong }), false);
  }
  assert.equal(await h.store.cancelActiveTurn(undefined, { threadId, turnId }), true);
  assert.equal(h.active().cancellingTurnId, turnId);
  assert.equal(await h.store.cancelActiveTurn(), false);
  assert.deepEqual(h.calls("bot/turn/cancel"), [{ threadId, turnId }]);
  send({ t: "bot/turn/terminal", status: "cancelled", requestId: "r1", finishedAt: Date.now(), text: "已停止" });
  await waitFor(() => !h.active().streaming);
  assert.equal(h.active().cancellingTurnId, undefined);
  assert.equal(steps.get(turnId).expanded, true);
  assert.equal(steps.get(turnId).steps[0].state, "stopped");
});

test("A13 retry binds a new request to a failed read and never sends a text prompt", async t => {
  const h = await fixture(t, { operations: [op], handler(method, args, reply) {
    if (method !== "bot/private/retryRead") return false;
    reply({ schemaVersion: 1, turnId: "t2", requestId: args.requestId }); return true;
  } });
  const step = h.store.privateSteps.get(turnId).steps[0];
  assert.equal(await h.store.retryPrivateRead(turnId, { ...step }), false);
  assert.equal(await h.store.retryPrivateRead(turnId, step), true);
  const [retry] = h.calls("bot/private/retryRead");
  assert.notEqual(retry.requestId, source.requestId);
  assert.deepEqual(retry, { schemaVersion: 1, threadId, requestId: h.active().inFlightRequest.requestId, operationId: op.operationId,
    toolCallId: step.toolCallId, expectedRevision: step.revision });
  assert.equal(h.calls("bot/turn/send").length, 0);
});

for (const mode of ["live", "detached"]) test(`V3 signed connection edits the same ${mode} request twice, then sends only the reviewed revision`, async t => {
  const cards = [{ ...pending(), mode }];
  let body = "原文";
  const detail = () => ({ schemaVersion: 1, card: cards[0], complete: true, details: [{ label: "评论全文", value: body }], editable: [{ key: "body", value: body }] });
  const h = await fixture(t, { cards, revise: true, handler(method, args, reply) {
    if (method === "bot/private/card") reply(detail());
    else if (method === "bot/private/revise") {
      body = args.changes?.[0]?.value ?? "模型改写";
      cards[0] = { ...cards[0], revision: args.expectedRevision + 1, argsDigest: String(args.expectedRevision).repeat(64) };
      reply(detail());
    } else if (method === "bot/private/decide") {
      cards[0] = { ...cards[0], revision: 4, decision: "approved", execution: "waiting" };
      reply({ schemaVersion: 1, operationId: args.operationId, card: cards[0] });
    } else return false;
    return true;
  } });
  const first = (await h.store.loadPrivateCard("cf1")).card;
  assert.strictEqual(first, h.active().privateCards[0]);
  const changes = [{ key: "body", value: "本人修改" }];
  assert.equal(await h.store.revisePrivateCard(first, { changes, confirmId: "another" }), null);
  if (mode === "live") {
    assert.equal(await h.store.revisePrivateCard(first, { changes }), null);
    const { confirmId, toolCallId, turnId, argsDigest, title, expiresAt } = first;
    const confirmation = { confirmId, toolCallId, turnId, argsDigest, title, expiresAt, createdAt: Date.now(),
      summary: "新增评论", toolName: "bot_gitlab_write", argsPreview: { request: { body } } };
    [...h.activeSockets][0].send(JSON.stringify({ t: "bot/confirm/request", turnId, threadId, seq: 1, confirmation }));
    await waitFor(() => h.active()?.pendingConfirmations.length === 1);
  }
  const approve = card => h.store.decidePrivateCard(card, { approved: true });
  const [second, overlap, raced] = await Promise.all([h.store.revisePrivateCard(first, { changes }), h.store.revisePrivateCard(first, { changes }), approve(first)]);
  assert.equal(overlap, null);
  assert.equal(raced, false);
  assert.equal(second.editable[0].value, "本人修改");
  assert.strictEqual(second.card, h.active().privateCards[0]);
  const third = await h.store.revisePrivateCard(second.card, { prompt: "改成简短的回复" });
  assert.equal(third.editable[0].value, "模型改写");
  await h.store.refreshPrivateRecords();
  assert.strictEqual(third.card, h.active().privateCards[0]);
  assert.equal(await approve(first), false);
  assert.equal(await approve(second.card), false);
  assert.deepEqual(h.calls("bot/private/revise").map(({ confirmId, argsDigest, expectedRevision }) => [confirmId, argsDigest, expectedRevision]),
    [["cf1", first.argsDigest, 1], ["cf1", second.card.argsDigest, 2]]);
  assert.deepEqual(h.calls("bot/private/decide"), []);
  assert.equal(await approve(third.card), true);
  assert.deepEqual(h.calls("bot/private/decide").map(a => [a.argsDigest, a.expectedRevision, a.decision]), [[third.card.argsDigest, 3, { approved: true, grantScope: "once" }]]);
  await h.store.selectThread("thr_second");
  assert.equal(await h.store.revisePrivateCard(third.card, { changes }), null);
  assert.equal(h.calls("bot/private/revise").length, 2);
});

test("V3 an explicit stale decision cannot lock a verified replacement revision", async t => {
  const cards = [pending()];
  const h = await fixture(t, { cards, handler(method, args, reply, fail) {
    if (method !== "bot/private/decide") return false;
    cards[0] = { ...cards[0], revision: 2, argsDigest: "e".repeat(64) };
    fail("confirm/mismatch", "changed");
    return true;
  } });
  const before = (await h.store.loadPrivateCard("cf1")).card;
  assert.equal(await h.store.decidePrivateCard(before, { approved: true }), false);
  assert.equal(h.active().privateCards[0].revision, 2);
  assert.equal(h.storage.map.has(PRIVATE_REQUESTS_KEY), false);
  assert.deepEqual(h.active().privateChecking, []);
  assert.equal(await h.store.decidePrivateCard(before, { approved: true }), false);
  assert.equal(h.calls("bot/private/decide").length, 1);
});

test("A14 incomplete proof, failed storage and double clicks cannot dispatch, lost reply is looked up once per refresh", async t => {
  const cards = [pending()];
  const h = await fixture(t, { cards, handler(method, args, reply, fail) {
    if (method === "bot/private/decide") { fail("transport/internal", "reply lost"); return true; }
    if (method === "bot/private/lookup") { reply({ schemaVersion: 1, state: "unknown" }); return true; }
  } });
  const card = h.active().privateCards[0];
  const approve = () => h.store.decidePrivateCard(card, { approved: true });
  assert.equal(await h.store.decidePrivateCard(card, { approved: false, reason: "字".repeat(513) }), false);
  assert.equal(h.storage.map.has(PRIVATE_REQUESTS_KEY), false);
  assert.equal(await approve(), false);
  assert.ok((await h.store.loadPrivateCard(card.confirmId)).complete);
  const set = h.storage.set;
  h.storage.set = () => { throw new Error("no space"); };
  assert.equal(await approve(), false);
  assert.equal(h.calls("bot/private/decide").length, 0);
  h.storage.set = set;
  await Promise.all([approve(), approve()]);
  await waitFor(() => h.calls("bot/private/lookup").length);
  const [decide] = h.calls("bot/private/decide");
  assert.equal(h.calls("bot/private/lookup")[0].operationId, decide.operationId);
  await waitFor(() => h.calls("bot/private/card").length >= 2);
  const start = h.rpcCalls.length;
  await h.store.verifyPrivateDecision("another");
  await h.store.verifyPrivateDecision(card.confirmId);
  assert.deepEqual(h.rpcCalls.slice(start).map(c => c.method), ["bot/private/lookup", "bot/private/card"]);
  assert.equal(h.calls("bot/private/lookup").at(-1).operationId, decide.operationId);
  assert.equal(h.calls("bot/private/card").at(-1).confirmId, card.confirmId);
  assert.equal(await approve(), false);
  assert.equal(h.calls("bot/private/decide").length, 1);
  const raw = h.storage.map.get(PRIVATE_REQUESTS_KEY);
  for (const text of ["approved", "仅详情可见", card.argsDigest, card.target]) assert.ok(!raw.includes(text));
  cards[0] = { ...card, revision: 3, decision: "approved", execution: "failed" };
  await h.store.refreshPrivateRecords();
  assert.equal(h.active().privateCards[0].execution, "failed");
  assert.equal(h.storage.map.has(PRIVATE_REQUESTS_KEY), false);
  await h.store.selectThread("thr_second");
  assert.equal(await approve(), false);
  assert.equal(h.calls("bot/private/decide").length, 1);
});

test("A07 concurrent taps send once, explicit continuation retains the first request for lookup", async t => {
  const h = await fixture(t);
  const original = "  保留首尾空格  ";
  const [first, second] = await Promise.all([h.store.sendMessage(original), h.store.sendMessage(original)]);
  assert.equal(first.code, "turn/result-unknown");
  assert.equal(second.code, "turn/busy");
  const [args] = h.calls("bot/turn/send");
  assert.equal(args.text, original);
  await h.store.reconcileUnknownTurn();
  assert.equal(h.active().turnRecovery.status, "unknown");
  h.store.acknowledgeUnconfirmedTurn();
  assert.equal(h.calls("bot/turn/send").length, 1);
  assert.equal((await h.store.sendMessage("另一条")).code, "turn/result-unknown");
  const journal = await h.cache.requests.list(h.store.privateDraftOwner());
  assert.equal(journal[0].requestId, args.requestId);
  assert.equal(journal[0].continued, true);
  assert.equal(journal.length, 2);
  assert.equal(journal[1].continued, undefined);
  await h.store.selectThread("thr_second");
  assert.equal(h.active().inFlightRequest.text, undefined);
});

test("A13 preserve manual expansion only after authenticated readback in the same topic and session", async t => {
  const h = await fixture(t, { operations: [op] });
  const steps = h.store.privateSteps;
  steps.toggle(turnId);
  h.store.reconcileCachedThreadSpaces([], []);
  assert.equal(steps.get(turnId).expanded, true);
  await h.store.selectThread("thr_second");
  assert.equal(steps.get(turnId), undefined);
  await h.store.selectThread(threadId);
  await waitFor(() => !!steps.get(turnId));
  assert.equal(steps.get(turnId).expanded, true);
  h.store.closeBot();
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => !!steps.get(turnId));
  assert.ok(!steps.get(turnId).expanded);
});

test("A09/A13 snapshot changes restart pagination and expiry removes retry without a durable revision change", async t => {
  let stale = true;
  const operations = [op];
  const h = await fixture(t, { operations, handler(method, args, reply) {
    if (stale && method === "bot/private/records" && args.filter === "pending") {
      stale = false;
      reply({ schemaVersion: 1, snapshotRevision: 3, serverTime: Date.now(), cards: [pending()], operations: [], tasks: [] });
      return true;
    }
  } });
  assert.equal(h.active().privateCards.length, 0);
  assert.ok(h.calls("bot/private/records").filter(c => c.filter === "pending").length >= 2);
  const original = h.store.privateSteps.get(turnId).steps[0];
  const { retryable, ...expired } = op.steps[0];
  operations[0] = { ...op, steps: [expired] };
  await h.store.refreshPrivateRecords();
  assert.equal(h.store.privateSteps.get(turnId).steps[0].retryable, undefined);
  assert.equal(await h.store.retryPrivateRead(turnId, original), false);
  assert.deepEqual(h.calls("bot/private/retryRead"), []);
});

test("A10 late stop reads original status and cannot claim cancellation after completion", async t => {
  const h = await fixture(t, { handler(method, args, reply, fail) {
    if (method === "bot/turn/send") reply({ status: "started", turnId });
    else if (method === "bot/turn/cancel") fail("turn/not-found", "too late");
    else if (method === "bot/turn/status") reply({ requestId: args.requestId, turnId, status: "completed" });
    else return false;
    return true;
  } });
  await h.store.sendMessage("已完成的回合");
  const { requestId } = h.active().inFlightRequest;
  assert.equal(await h.store.cancelActiveTurn(), false);
  assert.equal(h.active().turnRecovery.status, "completed");
  assert.deepEqual(h.calls("bot/turn/status"), [{ threadId, requestId }]);
  assert.equal(h.active().inFlightRequest, null);
});
