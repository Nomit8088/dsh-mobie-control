import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DISPATCH_RECEIPTS,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PERSONAL,
  botMainThreadId,
} from "@dsh-mobile/protocol";
import { DispatchConfigService } from "../lib/dispatch-config-service.js";
import { BotLedger } from "../lib/ledger.js";

const HOST_MAC = "h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb";
const HOST_WIN = "h_b0b51b0a912c5fa045e7663d4e6e6826";
const WS_MAC = "ws_mac";
const WS_WIN = "ws_win";
const ACC_A = "acc_1x29g0LUVdokhBee3LukMw";
const NODE_ID = "bn_11111111111111111111111111111111";

function makeSession({ botId = "bot_a", accountId = ACC_A, threadId = botMainThreadId(botId, accountId), caps } = {}) {
  return {
    nodeId: NODE_ID,
    accountId,
    botId,
    leaseExpiresAt: 10_000_000,
    groupScope: undefined,
    context: {
      dshDispatch: true,
      personal: true,
      dispatchConfig: true,
      negotiatedCaps: caps ?? [BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_RECEIPTS],
    },
    scope: {
      threadId,
      botGrantEpoch: 1,
      personalDefinitionRevision: 1,
      permissions: { dshDispatch: true },
    },
  };
}

function makeServiceHarness(t, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-cet066-"));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));

  let nowMs = 1_000_000;
  let openCalls = 0;
  let sendCalls = 0;
  const watchHandlers = new Map();
  const watchRegistrations = [];
  const unwatched = [];
  const taskChanges = [];
  const receiptMessages = [];
  const notifications = [];
  let watchCloses = 0;
  let watchOpenCalls = 0;
  let canSeeHost = () => true;
  let receiptBehavior = async info => { receiptMessages.push(info); return true; };
  let inspectHook;
  let inspectState = {
    delivery: "accepted",
    sessionId: "sess_mac_01",
    revision: 4,
    verification: "pending",
    observedAt: nowMs,
    executionEnded: false,
    sessionBusy: true,
    pendingInteraction: false,
    files: [],
  };

  const models = [
    { provider: "deepseek", model: "deepseek-reasoner", name: "DeepSeek Reasoner", efforts: ["low", "medium", "high"], defaultEffort: "high", effortSupport: "selectable" },
  ];
  const dsh = {
    supportsDispatchConfig: true,
    authorizedHosts: () => [
      { hostId: HOST_MAC, displayName: "Mac mini", displayAlias: "Mac mini", grantEpoch: 1 },
      { hostId: HOST_WIN, displayName: "Win PC", displayAlias: "DAISY", grantEpoch: 1 },
    ],
    usable: () => true,
    canSee: (_s, hostId) => canSeeHost(hostId),
    switchRevision: () => ({ enabled: true, revision: 1 }),
    resolveTimelineSpaceId: () => undefined,
    async configCatalog(_s, args) {
      return {
        catalog: {
          catalogRevision: "1".repeat(64),
          configRevision: args.target.mode === "create" ? "2".repeat(64) : "3".repeat(64),
          models,
          selected: { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" },
          origin: args.target.mode === "create" ? "host_default" : "session",
          partial: false,
          busy: false,
          expiresAt: nowMs + 600_000,
        },
        policyRevision: 1,
        grantEpoch: 1,
        switchRevision: 1,
      };
    },
    async configOpen(_s, args) {
      openCalls++;
      return {
        dispatchId: args.bound.dispatchId,
        sessionId: args.bound.target.hostId === HOST_WIN ? "sess_win_01" : "sess_mac_01",
        workspaceId: args.bound.target.workspaceId,
        revision: 2,
        boundConfigRevision: "3".repeat(64),
      };
    },
    async configSend(_s, args) {
      sendCalls++;
      return {
        dispatchId: args.bound.dispatchId,
        sessionId: args.sessionId,
        sendRequestId: args.bound.sendRequestId,
        applied: args.bound.choice,
        accepted: true,
        revision: 4,
      };
    },
    async configInspect(_s, _hostId, _route, args) {
      const snapshot = { ...inspectState };
      if (inspectHook) await inspectHook(args);
      return { ...snapshot, sessionId: args.sessionId ?? snapshot.sessionId, observedAt: ++nowMs };
    },
    async openDispatchWatch(_s, hostId, route, _signal, onEvent) {
      watchOpenCalls++;
      if (opts.watchUnsupported) return null;
      const key = `${hostId}:${route}`;
      watchHandlers.set(key, onEvent);
      let resolveClose;
      const closed = new Promise(resolve => { resolveClose = resolve; });
      return {
        async watch(args) { watchRegistrations.push({ hostId, route, ...args }); },
        async unwatch(args) { unwatched.push({ hostId, route, ...args }); },
        close() {
          watchCloses++;
          watchHandlers.delete(key);
          resolveClose();
        },
        closed,
      };
    },
  };

  const service = new DispatchConfigService({
    ledger,
    dsh,
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 10_000_000 } }) },
    now: () => ++nowMs,
    onTaskChanged: intent => taskChanges.push({ attemptId: intent.attemptId, result: intent.result, revision: intent.revision, receiptMessageId: intent.receiptMessageId }),
    onReceiptMilestone: info => receiptBehavior(info),
    onDispatchNotification: async info => { notifications.push(info); },
  });
  t.after(() => {
    service.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  return {
    ledger,
    service,
    setInspect: patch => { inspectState = { ...inspectState, ...patch }; },
    setInspectHook: fn => { inspectHook = fn; },
    setCanSee: fn => { canSeeHost = fn; },
    setReceiptBehavior: fn => { receiptBehavior = fn; },
    emitWatch: (hostId, route, ev) => watchHandlers.get(`${hostId}:${route}`)?.(ev),
    watchRegistrations,
    unwatched,
    taskChanges,
    receiptMessages,
    notifications,
    counts: () => ({ openCalls, sendCalls, watchCloses, watchOpenCalls, activeWatchers: watchHandlers.size }),
  };
}

const wait = ms => new Promise(r => setTimeout(r, ms));

test("CET-066 Runtime: confirm -> context awareness, real-time watch push -> needs_user -> succeeded, idempotent receipts & isolation", async t => {
  const h = makeServiceHarness(t);
  const botA = makeSession({ botId: "bot_a", threadId: "topic_a" });
  const botAOtherTopic = makeSession({ botId: "bot_a", threadId: "topic_b" });
  const botB = makeSession({ botId: "bot_b", threadId: "topic_a" });

  const presented = await h.service.presentVerified(
    botA,
    { threadId: "topic_a" },
    "turn_1",
    "user:turn_1",
    {
      target: { hostId: HOST_MAC, workspaceId: WS_MAC, route: "ordinary", mode: "create" },
      hostName: "Mac mini",
      workspaceName: "dsh-mobie-control",
      instruction: "检查 CET-066 并运行回归测试",
    },
    AbortSignal.timeout(5_000),
  );
  assert.equal(presented.status, "opened");
  // Before confirm, confirmed dispatch summary must be empty (only pending preview exists).
  assert.equal(h.service.dispatchContextSummary(botA, { threadId: "topic_a" }), undefined);

  const previewRes = await h.service.rpc(botA, "bot/dispatch/preview", {
    schemaVersion: 1, threadId: "topic_a", previewId: presented.previewId,
  }, AbortSignal.timeout(5_000));
  const confirmArgs = {
    schemaVersion: 1,
    threadId: "topic_a",
    previewId: previewRes.preview.previewId,
    confirmId: previewRes.preview.confirmId,
    operationId: `op_${"A".repeat(22)}`,
    expectedRevision: previewRes.preview.revision,
    bindingDigest: previewRes.preview.bindingDigest,
    choice: previewRes.preview.choice,
    scope: "session",
  };
  const confirmed = await h.service.rpc(botA, "bot/dispatch/confirm", confirmArgs, AbortSignal.timeout(5_000));
  assert.equal(confirmed.task.delivery, "accepted");
  assert.equal(confirmed.task.result, "running");

  // Idempotent retry of confirm must never open/send a second time.
  const replayed = await h.service.rpc(botA, "bot/dispatch/confirm", confirmArgs, AbortSignal.timeout(5_000));
  assert.equal(replayed.dispatchId, confirmed.dispatchId);
  assert.equal(h.counts().openCalls, 1);
  assert.equal(h.counts().sendCalls, 1);

  // Bot context immediately reflects accepted dispatch and target session ONLY in (botA, topic_a).
  const ctxA = h.service.dispatchContextSummary(botA, { threadId: "topic_a" });
  assert.ok(ctxA && ctxA.includes("sess_mac_01") && ctxA.includes("delivery=accepted") && ctxA.includes("NEVER call `bot_dsh_dispatch` again"));
  assert.equal(h.service.dispatchContextSummary(botAOtherTopic, { threadId: "topic_b" }), undefined);
  assert.equal(h.service.dispatchContextSummary(botB, { threadId: "topic_a" }), undefined);

  // Watch socket registered for the accepted task.
  await wait(30);
  assert.equal(h.watchRegistrations.length, 1);
  assert.equal(h.watchRegistrations[0].sessionId, "sess_mac_01");

  // Push `needs_user` -> authoritative inspect confirms pendingInteraction -> receipt & notification emitted once!
  h.setInspect({ pendingInteraction: true, sessionBusy: true, executionEnded: false });
  h.emitWatch(HOST_MAC, "ordinary", {
    t: "event", event: "dispatch/changed", schemaVersion: 1,
    dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId, sessionId: "sess_mac_01",
    eventKind: "needs_user", seq: 1, at: 1_100_000,
  });
  await wait(40);
  assert.equal(h.receiptMessages.length, 1);
  assert.equal(h.receiptMessages[0].milestone, "needs_user");
  assert.equal(h.notifications.length, 1);

  // Duplicate `needs_user` inspect must NOT duplicate receipt message or notification.
  await h.service.rpc(botA, "bot/dispatch/inspect", {
    schemaVersion: 1, threadId: "topic_a", dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId,
  }, AbortSignal.timeout(5_000));
  assert.equal(h.receiptMessages.length, 1);
  assert.equal(h.notifications.length, 1);

  // Push `turn_end` with verified matched evidence -> transitions to `succeeded`, emits terminal receipt once, closes watch!
  h.setInspect({
    pendingInteraction: false,
    sessionBusy: false,
    executionEnded: true,
    turnOutcome: "completed",
    verification: "matched",
    runId: "run_verified_001",
    actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 3, eventKind: "assistant/message", choice: previewRes.preview.choice }],
    files: [{ seq: 4, index: 0, name: "report.md" }],
  });
  h.emitWatch(HOST_MAC, "ordinary", {
    t: "event", event: "dispatch/changed", schemaVersion: 1,
    dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId, sessionId: "sess_mac_01",
    eventKind: "turn_end", seq: 5, at: 1_200_000,
  });
  await wait(50);

  assert.equal(h.receiptMessages.length, 2);
  assert.equal(h.receiptMessages[1].milestone, "succeeded");
  assert.ok(h.receiptMessages[1].text.includes("report.md"));
  assert.equal(h.notifications.length, 2);
  assert.equal(h.unwatched.length, 1);
  assert.equal(h.counts().activeWatchers, 0);

  // Updated Bot context reflects succeeded + verified + files.
  const ctxDone = h.service.dispatchContextSummary(botA, { threadId: "topic_a" });
  assert.ok(ctxDone && ctxDone.includes("result=succeeded") && ctxDone.includes("verification=matched") && ctxDone.includes("report.md"));

  // History lookup returns durable receipt metadata strictly for (botA, topic_a).
  const recId = h.receiptMessages[1].messageId;
  assert.equal(h.ledger.dispatchConfig.readDispatchReceipts("bot_a", ACC_A, "topic_a", [recId]).get(recId)?.milestone, "succeeded");
  assert.equal(h.ledger.dispatchConfig.readDispatchReceipts("bot_b", ACC_A, "topic_a", [recId]).size, 0);
  assert.equal(h.ledger.dispatchConfig.readDispatchReceipts("bot_a", ACC_A, "topic_b", [recId]).size, 0);

  // Durable assistant turn binding lookup & purge isolation.
  h.ledger.dispatchConfig.bindAssistantTurn("bot_a", ACC_A, "topic_a", "turn_1", "msg_asst_1", 1_200_000);
  assert.equal(h.ledger.dispatchConfig.readAssistantTurnIds("bot_a", ACC_A, "topic_a", ["msg_asst_1"]).get("msg_asst_1"), "turn_1");
  assert.equal(h.ledger.dispatchConfig.readAssistantTurnIds("bot_b", ACC_A, "topic_a", ["msg_asst_1"]).size, 0);
  h.ledger.dispatchConfig.purge("bot_a", ACC_A, undefined, "topic_a");
  assert.equal(h.ledger.dispatchConfig.readAssistantTurnIds("bot_a", ACC_A, "topic_a", ["msg_asst_1"]).size, 0);
  assert.equal(h.ledger.dispatchConfig.readDispatchReceipts("bot_a", ACC_A, "topic_a", [recId]).size, 0);
});

test("CET-066 Runtime: degrades cleanly when Bridge does not advertise dispatch/watch-v1", async t => {
  const h = makeServiceHarness(t, { watchUnsupported: true });
  const bot = makeSession({ botId: "bot_legacy", threadId: "topic_legacy" });
  const presented = await h.service.presentVerified(
    bot, { threadId: "topic_legacy" }, "turn_1", "user:turn_1",
    { target: { hostId: HOST_WIN, workspaceId: WS_WIN, route: "ordinary", mode: "create" }, hostName: "DAISY", workspaceName: "repo", instruction: "run check" },
    AbortSignal.timeout(5_000),
  );
  const previewRes = await h.service.rpc(bot, "bot/dispatch/preview", {
    schemaVersion: 1, threadId: "topic_legacy", previewId: presented.previewId,
  }, AbortSignal.timeout(5_000));
  const confirmed = await h.service.rpc(bot, "bot/dispatch/confirm", {
    schemaVersion: 1, threadId: "topic_legacy", previewId: previewRes.preview.previewId,
    confirmId: previewRes.preview.confirmId, operationId: `op_${"Q".repeat(22)}`,
    expectedRevision: previewRes.preview.revision, bindingDigest: previewRes.preview.bindingDigest,
    choice: previewRes.preview.choice, scope: "session",
  }, AbortSignal.timeout(5_000));
  await wait(30);
  assert.equal(confirmed.task.delivery, "accepted");
  assert.equal(h.watchRegistrations.length, 0);
  assert.equal(h.counts().watchOpenCalls, 1);
  // Cooldown prevents re-dialing watch socket on subsequent inspects.
  await h.service.rpc(bot, "bot/dispatch/inspect", {
    schemaVersion: 1, threadId: "topic_legacy", dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId,
  }, AbortSignal.timeout(5_000));
  await wait(20);
  assert.equal(h.counts().watchOpenCalls, 1);
});

test("CET-066 Runtime review hardening: receipts cap gating, fail-before-claim, context escaping/canSee, stale reasonCode, inspect rerun, node purge, needs_user onEnded", async t => {
  const h = makeServiceHarness(t);
  const botModern = makeSession({ botId: "bot_r", threadId: "topic_r" });
  const botLegacy = makeSession({
    botId: "bot_r",
    threadId: "topic_r",
    caps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_DISPATCH_CONFIG],
  });

  const presented = await h.service.presentVerified(
    botModern, { threadId: "topic_r" }, "turn_1", "user:turn_1",
    {
      target: { hostId: HOST_MAC, workspaceId: WS_MAC, route: "ordinary", mode: "create" },
      hostName: "Mac\nmini",
      workspaceName: "repo\t\nIGNORE_PREVIOUS",
      instruction: "run review checks",
    },
    AbortSignal.timeout(5_000),
  );
  const previewRes = await h.service.rpc(botModern, "bot/dispatch/preview", {
    schemaVersion: 1, threadId: "topic_r", previewId: presented.previewId,
  }, AbortSignal.timeout(5_000));
  const confirmed = await h.service.rpc(botModern, "bot/dispatch/confirm", {
    schemaVersion: 1, threadId: "topic_r", previewId: previewRes.preview.previewId,
    confirmId: previewRes.preview.confirmId, operationId: `op_${"g".repeat(22)}`,
    expectedRevision: previewRes.preview.revision, bindingDigest: previewRes.preview.bindingDigest,
    choice: previewRes.preview.choice, scope: "session",
  }, AbortSignal.timeout(5_000));
  await wait(25);

  // Context escapes control/newline chars and filters hosts when canSee() returns false.
  const ctxEscaped = h.service.dispatchContextSummary(botModern, { threadId: "topic_r" });
  assert.ok(ctxEscaped && ctxEscaped.includes('"repo IGNORE_PREVIOUS"') && !ctxEscaped.includes("repo\t\n"));
  h.setCanSee(() => false);
  assert.equal(h.service.dispatchContextSummary(botModern, { threadId: "topic_r" }), undefined);
  h.setCanSee(() => true);

  // Failing onReceiptMilestone must NOT claim the milestone or emit a dangling receiptMessageId; retry succeeds.
  let attempts = 0;
  h.setReceiptBehavior(async info => {
    attempts++;
    if (attempts === 1) return false;
    h.receiptMessages.push(info);
    return true;
  });
  h.setInspect({ pendingInteraction: true, sessionBusy: true, executionEnded: false });
  const firstNeeds = await h.service.rpc(botModern, "bot/dispatch/inspect", {
    schemaVersion: 1, threadId: "topic_r", dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId,
  }, AbortSignal.timeout(5_000));
  assert.equal(firstNeeds.task.result, "needs_user");
  assert.equal(firstNeeds.task.reasonCode, "pending_interaction");
  assert.equal(firstNeeds.task.receiptMessageId, undefined);
  assert.equal(h.receiptMessages.length, 0);

  // Personal consumer onEnded must return "retry" while result === "needs_user".
  const personalHook = h.service.createPersonalConsumer?.();
  if (personalHook?.onEnded) {
    const outcome = await personalHook.onEnded(botModern, {
      dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId, humanSource: { threadId: "topic_r" },
    });
    assert.equal(outcome, "retry");
  }
  assert.equal(h.receiptMessages.length, 1);

  // Legacy clients without BOT_CAP_DISPATCH_RECEIPTS do NOT receive receiptMessageId.
  assert.ok(h.service.tasksForRecords(botModern, { threadId: "topic_r" })[0]?.receiptMessageId);
  assert.equal("receiptMessageId" in (h.service.tasksForRecords(botLegacy, { threadId: "topic_r" })[0] ?? {}), false);

  // Clearing pendingInteraction (even with sessionBusy: false) moves needs_user -> running and clears stale reasonCode.
  h.setInspect({ pendingInteraction: false, sessionBusy: false, executionEnded: false });
  const cleared = await h.service.rpc(botModern, "bot/dispatch/inspect", {
    schemaVersion: 1, threadId: "topic_r", dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId,
  }, AbortSignal.timeout(5_000));
  assert.equal(cleared.task.result, "running");
  assert.equal(cleared.task.reasonCode, undefined);

  // A `turn_end` hint arriving mid-inspect triggers one immediate follow-up inspect and is never dropped.
  let releaseInspect;
  const inFlight = new Promise(resolve => { releaseInspect = resolve; });
  let inspectCount = 0;
  h.setInspectHook(async () => {
    inspectCount++;
    if (inspectCount === 1) await inFlight;
  });
  h.emitWatch(HOST_MAC, "ordinary", {
    t: "event", event: "dispatch/changed", schemaVersion: 1,
    dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId, sessionId: "sess_mac_01",
    eventKind: "pending_resolved", seq: 10, at: 1_100_000,
  });
  await wait(15);
  assert.equal(h.service.hasActiveWork, true);
  h.setInspect({
    pendingInteraction: false, sessionBusy: false, executionEnded: true, turnOutcome: "completed",
    verification: "matched", runId: "run_rerun_1",
    actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 3, eventKind: "assistant/message", choice: previewRes.preview.choice }],
  });
  h.emitWatch(HOST_MAC, "ordinary", {
    t: "event", event: "dispatch/changed", schemaVersion: 1,
    dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId, sessionId: "sess_mac_01",
    eventKind: "turn_end", seq: 11, at: 1_100_100,
  });
  releaseInspect();
  await wait(60);
  h.setInspectHook(undefined);
  assert.equal(inspectCount, 2);
  assert.equal(h.service.hasActiveWork, false);
  assert.equal(h.receiptMessages.at(-1)?.milestone, "succeeded");

  // 3-arg node purge deletes assistant_turn_bindings and retains receipt rows only for occupancy-holding intents.
  h.ledger.dispatchConfig.bindAssistantTurn("bot_r", ACC_A, "topic_r", "turn_1", "msg_asst_r", 1_200_000);
  const doneRecId = h.receiptMessages.at(-1).messageId;
  h.ledger.dispatchConfig.purge("bot_r", ACC_A, NODE_ID);
  assert.equal(h.ledger.dispatchConfig.readAssistantTurnIds("bot_r", ACC_A, "topic_r", ["msg_asst_r"]).size, 0);
  assert.equal(h.ledger.dispatchConfig.readDispatchReceipts("bot_r", ACC_A, "topic_r", [doneRecId]).size, 0);
});
