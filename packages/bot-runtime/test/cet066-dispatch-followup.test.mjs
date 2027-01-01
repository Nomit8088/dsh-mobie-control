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
  parseDispatchRecordsTasks,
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
    authEpoch: { account: 1, node: 1, botGrant: 1, registration: 1 },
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
      if (opts.lostSend) throw new Error("timeout");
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
    readPendingDispatch: opts.readPendingDispatch,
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
    dsh,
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

async function pendingFixture(t) {
  const h = makeServiceHarness(t, { watchUnsupported: true });
  const bot = makeSession(), topic = { threadId: bot.scope.threadId }, signal = AbortSignal.timeout(5_000);
  const rpc = (name, args) => h.service.rpc(bot, `bot/dispatch/${name}`, { schemaVersion: 1, ...topic, ...args }, signal);
  const present = (hostId = HOST_MAC) => h.service.presentVerified(bot, topic, "turn_1", "user:turn_1", {
    target: { hostId, workspaceId: WS_MAC, route: "ordinary", mode: "create" },
    hostName: "PRIVATE_HOST", workspaceName: "PRIVATE_WORKSPACE", instruction: "PRIVATE_INSTRUCTION",
  }, signal);
  const { originRef, originRevision, previewId } = await present();
  const { preview } = await rpc("preview", { previewId });
  const summary = () => h.service.pendingContextSummary(bot, topic);
  const pending = () => h.service.latestPendingPreview(bot, topic);
  return { h, bot, topic, rpc, present, preview, originRef, originRevision, previewId, summary, pending };
}

for (const loss of ["visibility", "grant", "switch", "disabled", "account", "node", "botGrant", "permission"]) {
  test(`B04: pending preview stays private after ${loss} changes and returns only with its original grant`, async t => {
    const { h, bot, rpc, preview, originRef, originRevision, previewId, summary, pending } = await pendingFixture(t);
    assert.match(summary(), /PRIVATE_INSTRUCTION/);
    assert.deepEqual(pending(), { originRef, originRevision, previewId });
    let restore;
    if (loss === "visibility") {
      h.setCanSee(() => false);
      restore = () => h.setCanSee(() => true);
    } else if (loss === "grant" || loss === "switch" || loss === "disabled") {
      const fn = loss === "grant" ? t.mock.method(h.dsh, "authorizedHosts", () => [{ hostId: HOST_MAC, grantEpoch: 2 }])
        : t.mock.method(h.dsh, "switchRevision", () => ({ enabled: loss !== "disabled", revision: loss === "switch" ? 2 : 1 }));
      restore = () => fn.mock.restore();
    } else if (loss === "permission") {
      bot.scope.permissions.dshDispatch = false;
      restore = () => { bot.scope.permissions.dshDispatch = true; };
    } else {
      bot.authEpoch[loss]++;
      restore = () => { bot.authEpoch[loss]--; };
    }
    assert.equal(summary(), undefined);
    assert.equal(pending(), null);
    const operationId = `op_${"Q".repeat(22)}`, expectedRevision = preview.revision;
    for (const [name, args] of [
      ["preview", { previewId }], ["prepare", { originRef, originRevision, operationId }],
      ["options", { previewId }], ["options", { originRef }],
      ["models", { previewId, expectedRevision, catalogRevision: preview.catalog.catalogRevision }],
      ["revise", { previewId, operationId, expectedRevision, pick: preview.pick }],
      ["confirm", { previewId, operationId, expectedRevision, confirmId: preview.confirmId, bindingDigest: preview.bindingDigest, choice: preview.choice, scope: "session" }],
    ]) await assert.rejects(rpc(name, args), { code: "permission/denied" });
    assert.equal(h.counts().openCalls + h.counts().sendCalls, 0);
    restore();
    assert.equal(pending().previewId, previewId);
    assert.deepEqual((await rpc("preview", { previewId })).preview, preview);
    assert.deepEqual((await rpc("prepare", { originRef, originRevision, operationId })).preview, preview);
    assert.deepEqual(await rpc("dismiss", { previewId, operationId, expectedRevision }), { schemaVersion: 1, state: "cancelled" });
    assert.equal(pending(), null);
    assert.equal(summary(), undefined);
    assert.equal(h.counts().openCalls + h.counts().sendCalls, 0);
  });
}

test("B04: late catalog and replacement preview cannot reveal or destroy a hidden original", async t => {
  const { h, rpc, present, preview, previewId, pending } = await pendingFixture(t);
  const catalog = h.dsh.configCatalog;
  const mock = t.mock.method(h.dsh, "configCatalog", async (...args) => {
    const result = await catalog(...args);
    h.setCanSee(id => id !== HOST_MAC);
    return result;
  });
  await assert.rejects(rpc("models", { previewId, expectedRevision: preview.revision, catalogRevision: preview.catalog.catalogRevision }),
    { code: "permission/denied" });
  h.setCanSee(() => true);
  await assert.rejects(present(), { code: "permission/denied" });
  mock.mock.restore();
  assert.equal(pending(), null);
  const other = await present(HOST_WIN);
  assert.equal(pending().previewId, other.previewId);
  h.setCanSee(() => false);
  const dismissed = await rpc("dismiss", { previewId: other.previewId, operationId: `op_${"Q".repeat(22)}`, expectedRevision: 1 });
  assert.equal(dismissed.state, "cancelled");
  h.setCanSee(() => true);
  assert.equal(pending().previewId, previewId);
  assert.deepEqual((await rpc("preview", { previewId })).preview, preview);
  assert.equal(h.counts().openCalls + h.counts().sendCalls, 0);
});

test("B04: lookup and replay of the original operation cannot disclose the preview after a grant change", async t => {
  const { h, bot, rpc, topic } = await pendingFixture(t);
  h.dsh.read = async (_s, req) => req.action === "list_workspaces" ? { workspaces: [{ workspaceId: WS_MAC, title: "Demo" }] } : { sessions: [] };
  const origin = { operationId: `op_${"A".repeat(22)}`, kind: "direct", text: "保留原操作" };
  const { originRef, originRevision } = await rpc("origin", origin);
  const page = await rpc("options", { originRef, parentOptionId: `${HOST_MAC}::${WS_MAC}` });
  const prepare = { originRef, originRevision, operationId: `op_${"Q".repeat(22)}`, targetRef: page.items[0].targetRef, optionsRevision: page.revision };
  const { preview } = await rpc("prepare", prepare);
  const lookup = (namespace, operationId) => h.service.lookup(bot, { schemaVersion: 1, ...topic, namespace, operationId });
  assert.equal(lookup("prepare", prepare.operationId).ref.previewId, preview.previewId);
  h.setCanSee(() => false);
  assert.throws(() => lookup("prepare", prepare.operationId), { code: "permission/denied" });
  assert.throws(() => lookup("origin", origin.operationId), { code: "permission/denied" });
  await assert.rejects(rpc("origin", origin), { code: "permission/denied" });
  await assert.rejects(rpc("prepare", prepare), { code: "permission/denied" });
  h.setCanSee(() => true);
  assert.deepEqual((await rpc("prepare", prepare)).preview, preview);
  assert.equal(h.counts().openCalls + h.counts().sendCalls, 0);
});

test("B04: loss during session creation prevents send and keeps the claimed confirmation idempotent", async t => {
  const { h, rpc, preview, previewId } = await pendingFixture(t);
  const open = h.dsh.configOpen;
  t.mock.method(h.dsh, "configOpen", async (...args) => {
    const result = await open(...args);
    h.setCanSee(() => false);
    return result;
  });
  const confirm = { previewId, operationId: `op_${"A".repeat(22)}`, expectedRevision: preview.revision,
    confirmId: preview.confirmId, bindingDigest: preview.bindingDigest, choice: preview.choice, scope: "session" };
  const { task } = await rpc("confirm", confirm);
  assert.equal(task.canOpenWorkbench, false);
  assert.doesNotMatch(JSON.stringify(task), /PRIVATE|sess_mac/);
  h.setCanSee(() => true);
  const retried = await rpc("confirm", confirm);
  assert.equal(retried.task.result, "not_sent");
  assert.equal(retried.task.delivery, "created");
  assert.equal(retried.task.dispatchId, task.dispatchId);
  assert.equal(h.counts().openCalls, 1);
  assert.equal(h.counts().sendCalls, 0);
});

async function checkRetargetedGrant(t, duringOpen) {
  const bot = makeSession(), threadId = bot.scope.threadId, signal = AbortSignal.timeout(5000);
  const auth = { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, hostId: HOST_MAC, grantEpoch: 1,
    switchRevision: 1, loginSessionId: "PRIVATE_LOGIN", loginExpiresAt: 10_000_000 };
  const h = makeServiceHarness(t, { watchUnsupported: true, readPendingDispatch: () => ({
    confirmId: "cfm_original", auth, expiresAt: 2_000_000, instruction: "原始待办", hostName: "Mac", workspaceName: "Demo",
    target: { hostId: HOST_MAC, workspaceId: WS_MAC, mode: "create", route: "ordinary" },
    source: { threadId, turnId: "t_one", requestId: "req_source", sourceMessageId: "user:t_one", sourceKind: "user", sourceRevision: 1 },
  }) });
  const rpc = (name, args) => h.service.rpc(bot, `bot/dispatch/${name}`, { schemaVersion: 1, threadId, ...args }, signal);
  h.dsh.read = async (_s, req) => req.action === "list_workspaces" ? { workspaces: [{ workspaceId: WS_WIN, title: "Demo" }] } : { sessions: [] };
  const { originRef, originRevision } = await rpc("origin", { kind: "pending", confirmId: "cfm_original", operationId: `op_${"A".repeat(22)}` });
  const page = await rpc("options", { originRef, parentOptionId: `${HOST_WIN}::${WS_WIN}` });
  const { preview } = await rpc("prepare", { originRef, originRevision, operationId: `op_${"Q".repeat(22)}`,
    targetRef: page.items[0].targetRef, optionsRevision: page.revision });
  assert.equal(preview.target.hostId, HOST_WIN);
  assert.doesNotMatch(JSON.stringify([preview, h.service.pendingContextSummary(bot, { threadId })]), /PRIVATE_LOGIN|pendingBindingDigest|accountEpoch/);
  const open = h.dsh.configOpen;
  t.mock.method(h.dsh, "configOpen", async (...args) => {
    assert.doesNotMatch(JSON.stringify(args[1]), /PRIVATE_LOGIN|pendingGrant|accountEpoch/);
    const result = await open(...args);
    if (duringOpen) h.setCanSee(id => id === HOST_WIN);
    return result;
  });
  const confirm = { previewId: preview.previewId, confirmId: preview.confirmId, operationId: `op_${"g".repeat(22)}`,
    expectedRevision: preview.revision, bindingDigest: preview.bindingDigest, choice: preview.choice, scope: "session" };
  const { task } = await rpc("confirm", confirm);
  if (duringOpen) assert.doesNotMatch(JSON.stringify(task), /原始待办|sess_win_01/);
  else assert.equal(task.delivery, "accepted");
  h.setCanSee(id => id === HOST_WIN);
  const history = () => h.service.tasksForRecords(bot, { threadId });
  const hidden = async () => {
    assert.doesNotMatch(JSON.stringify(history()), /PRIVATE_LOGIN|pendingGrant|原始待办|sess_win_01/);
    assert.equal(history()[0].canOpenWorkbench, false);
    await assert.rejects(rpc("preview", { previewId: preview.previewId }), { code: "permission/denied" });
    await assert.rejects(rpc("confirm", confirm), { code: "permission/denied" });
  };
  await hidden();
  h.setCanSee(() => true);
  const hosts = h.dsh.authorizedHosts();
  const grant = t.mock.method(h.dsh, "authorizedHosts", () => hosts.map(host => host.hostId === HOST_MAC ? { ...host, grantEpoch: 2 } : host));
  await hidden();
  grant.mock.restore();
  const login = t.mock.method(h.ledger, "isLoginSessionRevoked", id => id === auth.loginSessionId);
  await hidden();
  login.mock.restore();
  const retried = await rpc("confirm", confirm);
  assert.equal(retried.task.result, duringOpen ? "not_sent" : "pending");
  assert.equal(retried.task.delivery, duringOpen ? "created" : "accepted");
  assert.equal(retried.task.dispatchId, task.dispatchId);
  assert.equal(history()[0].title, "原始待办");
  assert.doesNotMatch(JSON.stringify([retried, history()]), /PRIVATE_LOGIN|pendingGrant|accountEpoch/);
  assert.deepEqual((await rpc("preview", { previewId: preview.previewId })).preview, preview);
  const stored = h.ledger.dispatchConfig.getOrigin(bot, originRef);
  delete stored.pendingGrant;
  h.ledger.dispatchConfig.updateOrigin(stored);
  await hidden();
  assert.deepEqual([h.counts().openCalls, h.counts().sendCalls], [1, duringOpen ? 0 : 1]);
}

test("B04: source grant lost while opening the new session blocks send and hides the original", t => checkRetargetedGrant(t, true));
test("B04: source grant lost after acceptance hides the retargeted task and replay without resending", t => checkRetargetedGrant(t, false));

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
  assert.equal(confirmed.task.result, "pending");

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
  h.setInspect({ pendingInteraction: true, sessionBusy: true, executionEnded: false, verification: "matched", runId: "run_verified_001",
    actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 3, eventKind: "assistant/message", choice: previewRes.preview.choice }] });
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
  assert.match(h.receiptMessages[1].text, /本轮执行成功.*交付仍待核实/);
  assert.doesNotMatch(h.receiptMessages[1].text, /已完成|已核实交付|report\.md|Mac mini/);
  assert.equal(h.receiptMessages[1].meta.files[0].name, "report.md");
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

async function confirmedAttempt(t, opts) {
  const h = makeServiceHarness(t, { watchUnsupported: true, ...opts });
  const bot = makeSession(), topic = { threadId: bot.scope.threadId }, signal = AbortSignal.timeout(5000);
  const rpc = (method, args) => h.service.rpc(bot, method, { schemaVersion: 1, ...topic, ...args }, signal);
  const choice = {
    target: { hostId: HOST_MAC, workspaceId: WS_MAC, route: "ordinary", mode: "create" },
    hostName: "Demo", workspaceName: "Demo", instruction: "生成带区域页的新版报表并交付文件",
  };
  const present = () => h.service.presentVerified(bot, topic, "turn_v2", "user:turn_v2", choice, signal);
  const opened = await present();
  const { preview } = await rpc("bot/dispatch/preview", { previewId: opened.previewId });
  assert.equal(h.counts().openCalls + h.counts().sendCalls, 0);
  const { dispatchId, attemptId, task } = await rpc("bot/dispatch/confirm", {
    previewId: preview.previewId, confirmId: preview.confirmId, operationId: `op_${"A".repeat(22)}`,
    expectedRevision: preview.revision, bindingDigest: preview.bindingDigest, choice: preview.choice, scope: "session",
  });
  const ids = { dispatchId, attemptId };
  const inspect = () => rpc("bot/dispatch/inspect", ids);
  const calls = expectedRevision => rpc("bot/dispatch/calls", { ...ids, expectedRevision });
  const resolve = ref => rpc("bot/private/resolve", { ...ids, kind: "file", ref });
  const summary = () => h.service.dispatchContextSummary(bot, topic);
  const verify = () => h.service.verifyDelivery(bot, topic, dispatchId, attemptId, signal);
  const complete = { executionEnded: true, sessionBusy: false, turnOutcome: "completed", runId: "K1", verification: "matched",
    actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 3, eventKind: "assistant/message", choice: preview.choice }],
    files: [{ seq: 5, index: 0, name: "private-report.md" }] };
  return { h, bot, topic, task, inspect, calls, present, resolve, summary, verify, complete };
}

test("W0 S017/S020/S021/S085: inspect confirms only this turn without claiming overall completion or delivery", async t => {
  const { h, bot, topic, task, inspect, complete } = await confirmedAttempt(t);
  assert.equal(task.delivery, "accepted");
  assert.equal(task.result, "pending");
  assert.equal(task.verification, "pending");
  const requests = [];
  h.setInspectHook(args => requests.push(args.sendRequestId));
  h.setInspect({ executionEnded: true, sessionBusy: false, turnOutcome: "completed", verification: "unknown" });
  assert.equal((await inspect()).task.result, "turn_end");
  h.setInspect({ ...complete, files: [] });
  assert.equal((await inspect()).task.result, "succeeded");
  await inspect();
  assert.equal(requests.length, 3);
  assert.ok(requests[0] && requests.every(id => id === requests[0]));
  assert.deepEqual(h.receiptMessages.map(m => m.milestone), ["turn_end", "succeeded"]);
  assert.equal(h.notifications.length, 2);
  for (const m of h.receiptMessages) {
    assert.match(m.text, /本轮.*交付仍待核实/);
    assert.doesNotMatch(m.text, /已完成|已交付|可读|已核实交付|Demo|sess_mac/);
  }
  assert.match(h.service.dispatchContextSummary(bot, topic), /result=succeeded verification=matched freshness=current fileList=empty .*files=\[\]/);
  assert.equal(h.counts().openCalls, 1);
  assert.equal(h.counts().sendCalls, 1);
});

test("B04 S097-S100: declarations are per-run coordinates, omitted and empty lists both disable old refs", async t => {
  const { h, bot, topic, inspect, resolve, summary, complete } = await confirmedAttempt(t);
  h.setInspect(complete);
  const first = (await inspect()).task;
  const ref = first.files[0].ref;
  const meta = h.receiptMessages[0].meta;
  const history = () => h.service.historyReceipt(bot, topic.threadId, meta);
  assert.deepEqual(history().files, first.files);
  assert.match(summary(), /fileList=reported .*private-report.md/);
  assert.deepEqual(await resolve(ref), { schemaVersion: 1, kind: "file", hostId: HOST_MAC, sessionId: "sess_mac_01",
    seq: 5, index: 0, name: "private-report.md" });
  assert.equal((await inspect()).task.revision, first.revision);
  let activeRef = ref;
  for (const [files, expected] of [[[], "empty"], [undefined, "unknown"]]) {
    h.setInspect({ files });
    const cleared = (await inspect()).task;
    assert.equal(cleared.result, "succeeded");
    assert.ok(cleared.revision > first.revision);
    assert.deepEqual(cleared.files, []);
    assert.equal(history().files, undefined);
    assert.ok(summary().includes(`fileList=${expected}`));
    assert.doesNotMatch(summary(), /private-report/);
    await assert.rejects(resolve(activeRef), { code: "confirm/not-found" });
    h.setInspect(complete);
    const restored = (await inspect()).task;
    assert.equal(restored.files.length, 1);
    assert.notEqual(restored.files[0].ref, activeRef);
    await assert.rejects(resolve(activeRef), { code: "confirm/not-found" });
    activeRef = restored.files[0].ref;
  }
  h.setInspect({ runId: "K2", actual: undefined, files: undefined, revision: 6 });
  const second = (await inspect()).task;
  assert.equal(second.result, "turn_end");
  assert.equal(second.runId, "K2");
  assert.equal(second.evidenceRef, undefined);
  assert.equal(second.actual, undefined);
  assert.deepEqual(second.files, []);
  assert.equal(history().files, undefined);
  assert.doesNotMatch(summary().split("\n")[1], /private-report|evidenceRef=ev_|result=succeeded/);
  await assert.rejects(resolve(ref), { code: "confirm/not-found" });
  h.setInspect({ ...complete, revision: 5 });
  assert.deepEqual((await inspect()).task, second);
  h.setInspect({ ...complete, runId: "K2", revision: 7 });
  const next = (await inspect()).task;
  assert.notEqual(next.evidenceRef, first.evidenceRef);
  assert.notEqual(next.files[0].ref, ref);
  assert.equal(history().files, undefined);
  await assert.rejects(resolve(ref), { code: "confirm/not-found" });
  assert.equal((await resolve(next.files[0].ref)).seq, 5);
  assert.equal(h.counts().sendCalls, 1);
});

test("B04: a concurrent late snapshot cannot resurrect an explicit withdrawal at the same host revision", async t => {
  const { h, inspect, resolve, complete } = await confirmedAttempt(t);
  h.setInspect(complete);
  const { ref } = (await inspect()).task.files[0];
  const gate = Promise.withResolvers();
  h.setInspectHook(() => gate.promise);
  const late = inspect();
  h.setInspectHook(undefined);
  h.setInspect({ files: [] });
  const cleared = (await inspect()).task;
  gate.resolve();
  assert.deepEqual((await late).task, cleared);
  assert.deepEqual(cleared.files, []);
  await assert.rejects(resolve(ref), { code: "confirm/not-found" });
});

test("B04: paged evidence stays on the original run, card revision and grant", async t => {
  const { h, inspect, calls, complete } = await confirmedAttempt(t);
  h.setInspect(complete);
  const { revision } = (await inspect()).task;
  assert.deepEqual((await calls(revision)).items, complete.actual);
  h.setInspect({ runId: "K2" });
  await assert.rejects(calls(revision), { code: "private/stale" });
  h.setInspect(complete);
  const gate = Promise.withResolvers();
  h.setInspectHook(() => gate.promise);
  const late = calls(revision);
  h.setInspectHook(undefined);
  h.setInspect({ files: [] });
  const next = (await inspect()).task;
  gate.resolve();
  await assert.rejects(late, { code: "private/stale" });
  h.setInspectHook(() => h.setCanSee(() => false));
  await assert.rejects(calls(next.revision), { code: "permission/denied" });
});

test("B04: offline records retain only the prior outcome, late errors cannot replace a fresh result", async t => {
  const { h, inspect, resolve, summary, complete } = await confirmedAttempt(t);
  h.setInspect(complete);
  const first = (await inspect()).task;
  h.setInspectHook(() => { throw new Error("offline"); });
  const offline = (await inspect()).task;
  assert.equal(offline.freshness, "offline");
  assert.equal(offline.result, "succeeded");
  assert.equal(offline.verifiedAt, first.verifiedAt);
  assert.match(offline.statusText, /上次记录.*待核实/);
  assert.deepEqual(offline.files, []);
  assert.match(summary(), /freshness=offline fileList=unknown/);
  assert.doesNotMatch(summary(), /private-report/);
  await assert.rejects(resolve(first.files[0].ref), { code: "confirm/not-found" });
  const gate = Promise.withResolvers();
  h.setInspectHook(() => gate.promise);
  const delayed = inspect();
  h.setInspectHook(undefined);
  const fresh = (await inspect()).task;
  gate.reject(new Error("late offline"));
  assert.deepEqual((await delayed).task, fresh);
  assert.equal(fresh.freshness, "current");
  assert.equal(fresh.files.length, 1);
  assert.equal(h.notifications.length, 1);
});

test("B04: unrelated sessions, revoked host and changed epochs cannot refresh or reveal old dispatches", async t => {
  const { h, bot, topic, inspect, present, verify, task, summary, complete } = await confirmedAttempt(t, { lostSend: true });
  const seen = [];
  h.setInspectHook(args => seen.push(args.sendRequestId));
  for (const key of ["account", "node", "botGrant"]) {
    bot.authEpoch[key]++;
    assert.equal(await verify(), undefined);
    await assert.rejects(present(), { code: "permission/denied" });
    assert.equal(summary(), undefined);
    bot.authEpoch[key]--;
  }
  for (const [name, value] of [["authorizedHosts", [{ hostId: HOST_MAC, grantEpoch: 2 }]], ["switchRevision", { enabled: true, revision: 2 }]]) {
    const mock = t.mock.method(h.dsh, name, () => value);
    assert.equal(await verify(), undefined);
    await assert.rejects(present(), { code: "permission/denied" });
    mock.mock.restore();
  }
  assert.deepEqual(seen, []);
  const foreign = t.mock.method(h.dsh, "configInspect", async () => ({ ...complete, sessionId: "other", delivery: "accepted", revision: 10, observedAt: 20 }));
  await assert.rejects(inspect(), { code: "dsh/target-changed" });
  foreign.mock.restore();
  h.setInspect(complete);
  h.setInspectHook(() => h.setCanSee(() => false));
  await assert.rejects(inspect(), { code: "permission/denied" });
  assert.equal(h.ledger.dispatchConfig.unsettled(bot, topic).attemptId, task.attemptId);
  assert.equal(h.notifications.length, 0);
  h.setCanSee(() => true);
  h.setInspectHook(args => seen.push(args.sendRequestId));
  const text = await verify();
  assert.match(text, /本轮执行成功.*交付仍待核实/);
  assert.doesNotMatch(text, /Demo|private-report|sess_mac|K1/);
  assert.deepEqual(seen, [task.sendRequestId]);
  assert.equal(h.counts().sendCalls, 1);
});

test("B04: accepted cancellation and queue removal never imply a pending send", async t => {
  const { h, bot, inspect, complete } = await confirmedAttempt(t);
  h.setInspect({ ...complete, turnOutcome: "cancelled" });
  const cancelled = (await inspect()).task;
  assert.match(cancelled.statusText, /已受理.*已取消/);
  assert.doesNotMatch(cancelled.statusText, /未投递|未派发|排队/);
  const intent = h.ledger.dispatchConfig.getIntentByDispatch(bot, cancelled.dispatchId);
  const queued = h.ledger.dispatchConfig.toWireTask({ ...intent, delivery: "queued", route: "personal" }, true);
  assert.match(queued.statusText, /已取消/);
  assert.doesNotMatch(queued.statusText, /已受理|已入队|等待|未投递/);
});

test("B03: a lost receipt may be rechecked while running, without re-sending or re-blocking a confirmed delivery", async t => {
  const { h, bot, topic, verify, task, complete } = await confirmedAttempt(t, { lostSend: true });
  const rows = h.ledger.dispatchConfig;
  const reads = [];
  h.setInspectHook(args => reads.push(args.sendRequestId));
  h.setInspect({ sessionBusy: false });
  assert.match(await verify(), /已受理.*待核实/);
  assert.equal(rows.unsettled(bot, topic), undefined);
  assert.equal(rows.unsettledForTopic(bot, topic, undefined, true)[0].attemptId, task.attemptId);
  h.setInspect({ sessionBusy: true, pendingInteraction: true, runId: "K1" });
  assert.match(await verify(), /已受理.*待核实/, "a different turn can be busy while this input is queued");
  h.setInspect({ sessionBusy: true, pendingInteraction: false, verification: "matched", actual: complete.actual });
  assert.match(await verify(), /本轮执行中/);
  h.setInspect(complete);
  assert.match(await verify(), /本轮执行成功.*待核实/);
  assert.deepEqual(rows.unsettledForTopic(bot, topic, undefined, true), []);
  assert.equal(await verify(), undefined);
  assert.deepEqual(reads, Array(4).fill(task.sendRequestId));
  assert.equal(h.counts().sendCalls, 1);
});

test("B04: revoked and re-granted host cannot expose original task details or file refs", async t => {
  const { h, bot, topic, inspect, resolve, summary, complete } = await confirmedAttempt(t);
  h.setInspect(complete);
  const original = (await inspect()).task;
  const ref = original.files[0].ref;
  const records = () => parseDispatchRecordsTasks(h.service.tasksForRecords(bot, topic));
  const hidden = async () => {
    const [task] = records();
    assert.equal(task.attemptId, original.attemptId);
    assert.equal(task.canOpenWorkbench, false);
    assert.deepEqual(task.files, []);
    assert.doesNotMatch(JSON.stringify(task), /private-report|Demo|sess_mac|ws_mac|K1|deepseek|ev_|新版报表/);
    assert.equal(summary(), undefined);
    assert.equal(h.service.historyReceipt(bot, topic.threadId, h.receiptMessages[0].meta), undefined);
    await assert.rejects(resolve(ref), { code: "permission/denied" });
  };
  h.setCanSee(() => false);
  await hidden();
  h.setCanSee(() => true);
  assert.deepEqual(records()[0].files, original.files);
  t.mock.method(h.dsh, "authorizedHosts", () => [{ hostId: HOST_MAC, grantEpoch: 2 }]);
  await hidden();
});

test("W0 S065: visibility is applied after the five most recently updated attempts", t => {
  const h = makeServiceHarness(t), bot = makeSession();
  const hosts = [HOST_WIN, HOST_WIN, HOST_WIN, HOST_WIN, HOST_WIN, HOST_MAC];
  h.setCanSee(id => id === HOST_MAC);
  const list = t.mock.method(h.ledger.dispatchConfig, "listTasksForTopic", (_owner, _topic, limit) =>
    hosts.slice(0, limit).map(hostId => ({ target: { hostId }, delivery: "accepted" })));
  assert.equal(h.service.dispatchContextSummary(bot, { threadId: bot.scope.threadId }), undefined);
  assert.equal(list.mock.calls[0].arguments[2], 5);
  assert.equal(h.counts().openCalls + h.counts().sendCalls, 0);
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
  h.setInspect({ pendingInteraction: true, sessionBusy: true, executionEnded: false, verification: "matched", runId: "run_rerun_1",
    actual: [{ step: 1, attempt: 1, headerSeq: 2, eventSeq: 3, eventKind: "assistant/message", choice: previewRes.preview.choice }] });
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

  // Clearing a prompt alone cannot prove that execution resumed.
  h.setInspect({ pendingInteraction: false, sessionBusy: false, executionEnded: false });
  const cleared = await h.service.rpc(botModern, "bot/dispatch/inspect", {
    schemaVersion: 1, threadId: "topic_r", dispatchId: confirmed.dispatchId, attemptId: confirmed.attemptId,
  }, AbortSignal.timeout(5_000));
  assert.equal(cleared.task.result, "pending");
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
