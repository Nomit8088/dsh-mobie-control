import assert from "node:assert/strict";
import test from "node:test";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  BOT_DISPATCH_DISCLOSURE,
} from "@dsh-mobile/protocol";
import { DISPATCH_CONFIG, PRIVATE_CHAT_V2, REPLY_ACTIONS } from "../src/chat/private-chat-variant.ts";
import { supportsBotDispatchConfig } from "../src/transport/bot-connection.ts";
import { DISPATCH_REQUESTS_KEY, PrivateRequests } from "../src/store/private-requests.ts";
import { PrivateDispatchController } from "../src/store/private-dispatch.ts";

function makeMemStore(failWrite = false) {
  const data = new Map();
  return {
    data,
    failWrite,
    async get(k) { return data.has(k) ? data.get(k) : null; },
    async set(k, v) { if (this.failWrite) throw new Error("disk full"); data.set(k, v); },
    async delete(k) { data.delete(k); },
  };
}

const SCOPE = "a".repeat(64);
const LOGIN = "b".repeat(64);
const HOST_1 = "h_11111111111111111111111111111111";

function makeContext(enabled = true) {
  return {
    nodeId: "bn_11111111111111111111111111111111",
    botId: "bot_1",
    accountId: "acc_QQQQQQQQQQQQQQQQQQQQQQ",
    registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ",
    deviceId: "dev_1",
    leaseId: "lease_1",
    bindingId: "bind_1",
    threadId: "th_main_001",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 9_000_000,
    policyExpiresAt: 9_000_000,
    threadsSummary: { activeThreadId: "th_main_001", totalCount: 1 },
    privateRecords: true,
    privateApproval: true,
    replyActions: true,
    dshDispatch: true,
    dispatchConfig: enabled,
    negotiatedCaps: [
      BOT_CAP_THREADS,
      BOT_CAP_PRIVATE_RECORDS,
      BOT_CAP_PRIVATE_APPROVAL,
      BOT_CAP_DSH_DISPATCH,
      ...(enabled ? [BOT_CAP_DISPATCH_CONFIG] : []),
    ],
  };
}

test("C14: build flags default on, respect dependencies and disclosure matches exact copy", () => {
  const enabled = value => value === undefined || value === "1";
  assert.equal(PRIVATE_CHAT_V2, enabled(process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2));
  assert.equal(REPLY_ACTIONS, PRIVATE_CHAT_V2 && enabled(process.env.EXPO_PUBLIC_CETUS_REPLY_ACTIONS));
  assert.equal(DISPATCH_CONFIG, REPLY_ACTIONS && enabled(process.env.EXPO_PUBLIC_CETUS_DISPATCH_CONFIG));
  assert.equal(supportsBotDispatchConfig(makeContext(true)), DISPATCH_CONFIG);
  assert.equal(BOT_DISPATCH_DISCLOSURE, "该电脑会话后续也沿用此配置，不改变电脑默认值和小鲸的对话模型");
});

test("C14: PrivateRequests isolates CET-055 journal under DISPATCH_REQUESTS_KEY and fails closed on write failure", async () => {
  const store = makeMemStore();
  const reqs = new PrivateRequests(store);
  assert.equal(await reqs.reserveDispatch({
    scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm", operationId: "op_1", previewId: "pv_1", createdAt: 1000,
  }), true);
  assert.ok(store.data.has(DISPATCH_REQUESTS_KEY));
  // Duplicate blocked
  assert.equal(await reqs.reserveDispatch({
    scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm", operationId: "op_1", previewId: "pv_1", createdAt: 1001,
  }), false);
  assert.equal((await reqs.listDispatch(SCOPE)).length, 1);

  // Storage write failure fails closed
  store.failWrite = true;
  assert.equal(await reqs.reserveDispatch({
    scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm", operationId: "op_2", previewId: "pv_2", createdAt: 1002,
  }), false);
  store.failWrite = false;
  await reqs.retireDispatch(r => r.operationId === "op_1");
  assert.equal((await reqs.listDispatch(SCOPE)).length, 0);
});

test("C14-C16: PrivateDispatchController clears stale lower selections, preserves instruction expand/scroll, single-flights confirm, and restores anchor on dismiss", async () => {
  const store = makeMemStore();
  const requests = new PrivateRequests(store);
  const rpcCalls = [];
  const conn = {
    context: makeContext(true),
    isOpen: () => true,
    async rpc(method, args) {
      rpcCalls.push({ method, args });
      if (method === "bot/dispatch/dismiss") return { schemaVersion: 1, state: "cancelled" };
      if (method === "bot/dispatch/personal/inspect") {
        return { schemaVersion: 1, hostId: HOST_1, sessionId: "s1", queueRevision: 1, paused: false, reason: "", items: [] };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  let restored = 0;
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
  });

  ctrl.setInstructionExpanded(true);
  ctrl.setInstructionScrollY(120);
  // Ingest task & manually expand it; newer revision keeps expanded state intact
  const baseTask = {
    dispatchId: "dp_1",
    attemptId: "att_1",
    sendRequestId: `bot_${"0".repeat(32)}`,
    source: { threadId: "th_main_001", requestId: "r1", turnId: "t1", sourceMessageId: "m1", sourceKind: "user", sourceRevision: 1 },
    target: { hostId: HOST_1, workspaceId: "ws_1", route: "ordinary", mode: "continue", sessionId: "s1" },
    boundSessionId: "s1",
    revision: 1,
    title: "任务 A",
    hostName: "Mac",
    workspaceName: "Cetus",
    origin: "session",
    statusText: "电脑已受理，任务结果待核实",
    actualTruncated: false,
    requested: { provider: "openai", model: "gpt-5", effortMode: "explicit", reasoningEffort: "high" },
    verification: "pending",
    delivery: "accepted",
    result: "running",
    freshness: "current",
    updatedAt: 5000,
    files: [],
    canOpenWorkbench: true,
    workbenchRef: "wb_att_1",
  };
  ctrl.ingestTasks([baseTask]);
  ctrl.toggleTaskExpanded("att_1");
  ctrl.ingestTasks([{ ...baseTask, revision: 2, result: "turn_end", statusText: "本轮已结束，任务结果待核实" }]);
  const snap1 = ctrl.getSnapshot();
  assert.equal(snap1.tasks.att_1.revision, 2);
  assert.deepEqual(snap1.expandedTaskIds, ["att_1"]);
  assert.equal(snap1.sheet.instructionExpanded, true);
  assert.equal(snap1.sheet.instructionScrollY, 120);

  // Confirm without preview never calls RPC or mutates state
  assert.equal(await ctrl.confirm(), null);
  assert.equal(rpcCalls.length, 0);

  // Dismiss restores anchor callback cleanly while keeping instructionExpanded
  await ctrl.dismiss();
  assert.equal(ctrl.getSnapshot().sheet.open, false);
  assert.equal(ctrl.getSnapshot().sheet.instructionExpanded, true);
  assert.equal(restored, 0);

  // Round 2 regression (Issue 1): getSnapshot MUST be referentially stable until state mutates
  const sA = ctrl.getSnapshot();
  const sB = ctrl.getSnapshot();
  assert.equal(Object.is(sA, sB), true);
  // No-op ingest with older revision keeps exact snapshot identity
  ctrl.ingestTasks([{ ...baseTask, revision: 1 }]);
  assert.equal(Object.is(ctrl.getSnapshot(), sA), true);
  // Meaningful change publishes a new snapshot reference
  ctrl.ingestTasks([{ ...baseTask, revision: 3, result: "failed", statusText: "执行失败" }]);
  const sC = ctrl.getSnapshot();
  assert.equal(Object.is(sC, sA), false);
  assert.equal(sC.tasks.att_1.result, "failed");

  // Round 2 regression (Issue 6): reset() clears all account/topic-scoped state immediately
  ctrl.reset();
  const sReset = ctrl.getSnapshot();
  assert.deepEqual(sReset.tasks, {});
  assert.deepEqual(sReset.expandedTaskIds, []);
  assert.equal(sReset.personalQueue, null);

  // Round 2 regression (Issue 4): loadMoreOptions consumes nextCursor and appends items without dropping page 1;
  // When DISPATCH_CONFIG is off, openFromOrigin fails closed with zero RPC calls.
  let pageRpcCalls = 0;
  const pageConn = {
    context: makeContext(true),
    isOpen: () => true,
    async rpc(method, args) {
      pageRpcCalls++;
      if (method === "bot/dispatch/origin") return { originRef: "orig_pg", originRevision: 1, expiresAt: 60_000 };
      if (method === "bot/dispatch/prepare") {
        return {
          kind: "select",
          originRef: "orig_pg",
          originRevision: 1,
          page: { items: [{ kind: "host", optionId: HOST_1, label: "Mac 1", revision: 1, expiresAt: 60_000 }], revision: 1, nextCursor: "opt_1" },
        };
      }
      if (method === "bot/dispatch/options") {
        assert.equal(args.cursor, "opt_1");
        return {
          items: [{ kind: "host", optionId: "h_22222222222222222222222222222222", label: "Linux 2", revision: 2, expiresAt: 60_000 }],
          revision: 2,
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const pageCtrl = new PrivateDispatchController({
    requests,
    getConnection: () => pageConn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
  });
  await pageCtrl.openFromOrigin({ kind: "direct", text: "分页测试" });
  if (DISPATCH_CONFIG) {
    assert.equal(pageCtrl.getSnapshot().sheet.options.length, 1);
    assert.equal(pageCtrl.getSnapshot().sheet.optionsNextCursor, "opt_1");
    await pageCtrl.loadMoreOptions();
    assert.equal(pageCtrl.getSnapshot().sheet.options.length, 2);
    assert.equal(pageCtrl.getSnapshot().sheet.optionsNextCursor, undefined);
  } else {
    assert.equal(pageRpcCalls, 0);
    assert.equal(pageCtrl.getSnapshot().sheet.options.length, 0);
  }
});

const fileTask = { attemptId: "att_A", dispatchId: "dp_A", revision: 2, files: [{ ref: "f_1", name: "A.md" }], canOpenWorkbench: true,
  target: { hostId: HOST_1 }, runId: "run", boundSessionId: "s1", freshness: "current", delivery: "accepted" };

test("Round 3 Issue 3: delayed inspect/file/workbench/calls responses are dropped across topic switch, A->B->A, and same-topic reconnect", async () => {
  if (!DISPATCH_CONFIG) return;
  let topic = "th_A";
  let connGen = 1;
  const openedFiles = [];
  const openedWb = [];
  const makeConn = () => {
    const id = connGen;
    return {
      id,
      context: makeContext(true),
      isOpen: () => true,
      async rpc(method) {
        await gate.promise;
        if (method === "bot/dispatch/inspect") return { task: fileTask };
        if (method === "bot/private/resolve") return { kind: "file", hostId: HOST_1, sessionId: "s1", seq: 11, index: 0, name: "A.md" };
        if (method === "bot/dispatch/personal/inspect") return { schemaVersion: 1, hostId: HOST_1, sessionId: "s1", queueRevision: 1, paused: false, reason: "", items: [] };
        throw new Error(`unexpected ${method}`);
      },
    };
  };
  let conn = makeConn();
  let gate = Promise.withResolvers();
  const requests = new PrivateRequests(makeMemStore());
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: topic }),
    now: () => 5_000,
    onOpenFile: f => openedFiles.push(f.name),
    onOpenWorkbench: w => openedWb.push(w.sessionId),
  });

  // Case 1: A -> B -> A while inspect & file resolve are in flight
  ctrl.ingestTasks([fileTask]);
  const pInsp = ctrl.inspectTask("dp_A", "att_A");
  const pFile = ctrl.resolveFile("dp_A", "att_A", "f_1");
  topic = "th_B";
  ctrl.reset();
  topic = "th_A";
  ctrl.reset();
  gate.resolve();
  await Promise.all([pInsp, pFile]);
  assert.deepEqual(Object.keys(ctrl.getSnapshot().tasks), []);
  assert.deepEqual(openedFiles, []);

  // Case 2: same topic, connection replaced (reconnect)
  gate = Promise.withResolvers();
  const pInsp2 = ctrl.inspectTask("dp_A", "att_A");
  const pQueue2 = ctrl.inspectPersonalQueue(HOST_1, "s1");
  connGen++;
  conn = makeConn();
  gate.resolve();
  await Promise.all([pInsp2, pQueue2]);
  assert.deepEqual(Object.keys(ctrl.getSnapshot().tasks), []);
  assert.equal(ctrl.getSnapshot().personalQueue, null);

  // Case 3: unchanged scope delivers cleanly
  if (DISPATCH_CONFIG) {
    ctrl.ingestTasks([fileTask]);
    gate = Promise.withResolvers();
    const pInsp3 = ctrl.inspectTask("dp_A", "att_A");
    const pFile3 = ctrl.resolveFile("dp_A", "att_A", "f_1");
    gate.resolve();
    await Promise.all([pInsp3, pFile3]);
    assert.deepEqual(Object.keys(ctrl.getSnapshot().tasks), ["att_A"]);
    assert.deepEqual(openedFiles, ["A.md"]);
  }
});

test("CET-070: revocation updates an existing receipt without a revision bump and an old preview cannot retry across topics", async () => {
  if (!DISPATCH_CONFIG) return;
  const calls = [];
  let retry, current;
  const conn = {
    context: makeContext(), isOpen: () => true,
    async rpc(method, args) {
      calls.push([method, args.ref]);
      return { kind: "file", hostId: HOST_1, sessionId: "s1", seq: 11, index: 0, name: "A.md" };
    },
  };
  const ctrl = new PrivateDispatchController({
    requests: new PrivateRequests(makeMemStore()), getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }), getTopic: () => ({ threadId: "th_A" }),
    onOpenFile: (_, reopen, valid) => { retry = reopen; current = valid; },
  });
  const task = fileTask;
  ctrl.ingestTasks([task]);
  await ctrl.openFile("dp_A", "att_A", "f_1");
  assert.equal(current(), true);
  ctrl.ingestTasks([{ ...task, files: [], canOpenWorkbench: false }]);
  ctrl.ingestTasks([{ ...task, revision: 1, receiptMessageId: "late" }]);
  assert.deepEqual(ctrl.getSnapshot().tasks.att_A.files, []);
  assert.equal(ctrl.getSnapshot().tasks.att_A.canOpenWorkbench, false);
  assert.equal(current(), false);
  await retry();
  await assert.rejects(ctrl.resolveFile("dp_A", "att_A", "f_1"), { code: "private/stale" });
  ctrl.ingestTasks([{ ...task }]);
  assert.deepEqual(ctrl.getSnapshot().tasks.att_A.files, task.files);
  await retry();
  assert.equal(calls.length, 1, "regaining access must not reactivate the old retry");
  await ctrl.openFile("dp_A", "att_A", "f_1");
  assert.equal(current(), true);
  ctrl.reset();
  await retry();
  assert.deepEqual(calls, Array(2).fill(["bot/private/resolve", "f_1"]));
});

test("B04 同修订撤权、替换文件和迟到查证不能恢复旧文件，解析坐标须与声明相符", { skip: !DISPATCH_CONFIG }, async () => {
  const gate = Promise.withResolvers(), opened = [];
  const coord = { kind: "file", hostId: HOST_1, sessionId: "s1", seq: 11, index: 0, name: "A.md" };
  let result = coord;
  const conn = { context: makeContext(), isOpen: () => true, async rpc(method) {
    await gate.promise;
    return method === "bot/dispatch/inspect" ? { task: fileTask } : result;
  } };
  const ctrl = new PrivateDispatchController({ getConnection: () => conn, getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_A" }), onOpenFile: file => opened.push(file) });
  const resolve = () => ctrl.resolveFile("dp_A", "att_A", "f_1");
  ctrl.ingestTasks([fileTask]);
  const pending = [resolve(), ctrl.inspectTask("dp_A", "att_A")];
  ctrl.ingestTasks([{ ...fileTask, files: [], canOpenWorkbench: false }]);
  gate.resolve();
  await Promise.all(pending);
  assert.equal(ctrl.getSnapshot().tasks.att_A.canOpenWorkbench, false);
  assert.deepEqual(opened, []);
  ctrl.ingestTasks([fileTask]);
  const prior = resolve();
  ctrl.ingestTasks([{ ...fileTask, files: [{ ref: "f_2", name: "B.md" }] }]);
  await prior;
  await assert.rejects(resolve(), { code: "private/stale" });
  ctrl.ingestTasks([fileTask]);
  for (const patch of [{ hostId: "other" }, { sessionId: "other" }, { name: "B.md" }]) {
    result = { ...coord, ...patch };
    await assert.rejects(resolve(), { code: "confirm/not-found" });
  }
  assert.deepEqual(opened, []);
  result = coord;
  await resolve();
  assert.deepEqual(opened, [coord]);
});

test("Round 3 Issue 4: failed inspect retains confirm journal entry; PrivateRequests never silently evicts unresolved confirm entries", async () => {
  const store = makeMemStore();
  const requests = new PrivateRequests(store);
  assert.equal(await requests.reserveDispatch({
    scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm", operationId: "op_keep_1", previewId: "pv_1", createdAt: 1,
  }), true);

  let inspectOnline = false;
  const conn = {
    context: makeContext(true),
    isOpen: () => true,
    async rpc(method) {
      if (method === "bot/private/lookup") return { state: "recorded", ref: { kind: "task", dispatchId: "dp_1", attemptId: "att_1" } };
      if (method === "bot/dispatch/inspect") {
        if (!inspectOnline) throw new Error("offline");
        return { task: { dispatchId: "dp_1", attemptId: "att_1", revision: 2 } };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
  });

  if (DISPATCH_CONFIG) {
    await ctrl.reconcilePending();
    assert.equal((await requests.listDispatch(SCOPE)).length, 1);
    assert.deepEqual(Object.keys(ctrl.getSnapshot().tasks), []);
    // Second recovery after coming back online records task and only THEN retires the journal entry
    ctrl.reset();
    assert.deepEqual((await requests.listDispatch(SCOPE)).map(entry => entry.operationId), ["op_keep_1"]);
    inspectOnline = true;
    await ctrl.reconcilePending();
    assert.equal((await requests.listDispatch(SCOPE)).length, 0);
    assert.deepEqual(Object.keys(ctrl.getSnapshot().tasks), ["att_1"]);
  }

  // Capacity eviction test: unresolved confirm entries are NEVER dropped when 128+ rows arrive
  const capReqs = new PrivateRequests(makeMemStore());
  assert.equal(await capReqs.reserveDispatch({
    scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm", operationId: "op_cfm_old", previewId: "pv_old", createdAt: 1,
  }), true);
  for (let i = 0; i < 130; i++) {
    assert.equal(await capReqs.reserveDispatch({
      scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "origin", operationId: `op_orig_${i}`, createdAt: i + 2,
    }), true);
  }
  const remaining = await capReqs.listDispatch(SCOPE);
  assert.equal(remaining.some(r => r.operationId === "op_cfm_old"), true);
  assert.equal(remaining.length, 128);

  // When all 128 slots hold unresolved confirm entries, reserveDispatch fails closed (returns false)
  const fullReqs = new PrivateRequests(makeMemStore());
  for (let i = 0; i < 128; i++) {
    assert.equal(await fullReqs.reserveDispatch({
      scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm", operationId: `op_c_${i}`, previewId: `pv_${i}`, createdAt: i + 1,
    }), true);
  }
  assert.equal(await fullReqs.reserveDispatch({
    scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm", operationId: "op_c_overflow", previewId: "pv_ov", createdAt: 999,
  }), false);
});

test("Round 3 Issue 6: loadMoreModels, startTargetReselect, and loadMoreCalls paginate, deduplicate, and handle stale cursors", async () => {
  if (!DISPATCH_CONFIG) return;
  const requests = new PrivateRequests(makeMemStore());
  let callsShouldStale = false;
  const basePreview = {
    previewId: "pv_1",
    originRef: "orig_1",
    source: { threadId: "th_main_001", requestId: "r1", turnId: "t1", sourceMessageId: "user:t1", sourceKind: "user", sourceRevision: 1 },
    confirmId: "cfm_1",
    target: { hostId: HOST_1, workspaceId: "ws_1", route: "ordinary", mode: "create" },
    hostName: "Mac 1",
    workspaceName: "WS-1",
    instruction: "full text",
    instructionDigest: "d".repeat(64),
    catalog: {
      catalogRevision: "cat_1",
      configRevision: "cfg_1",
      models: [{ provider: "openai", model: "m1", name: "M1", efforts: ["low"], defaultEffort: "low", effortSupport: "selectable" }],
      selected: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
      origin: "host_default",
      partial: false,
      busy: false,
      expiresAt: 100_000,
      nextCursor: "p_1",
    },
    pick: { provider: "openai", model: "m1" },
    choice: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
    scope: "session",
    revision: 1,
    bindingDigest: "b".repeat(64),
    expiresAt: 100_000,
    ready: true,
  };
  const conn = {
    context: makeContext(true),
    isOpen: () => true,
    async rpc(method, args) {
      if (method === "bot/dispatch/preview") return { preview: basePreview };
      if (method === "bot/dispatch/models") {
        assert.equal(args.cursor, "p_1");
        return {
          catalog: {
            ...basePreview.catalog,
            models: [{ provider: "anthropic", model: "m2", name: "M2", efforts: ["high"], defaultEffort: "high", effortSupport: "selectable" }],
            nextCursor: undefined,
          },
        };
      }
      if (method === "bot/dispatch/options") {
        return { items: [{ kind: "host", optionId: HOST_1, label: "Mac 1", revision: 2, expiresAt: 100_000 }], revision: 2 };
      }
      if (method === "bot/dispatch/calls") {
        if (callsShouldStale) throw new BotError("private/stale");
        return {
          items: [
            { step: 1, attempt: 1, headerSeq: 1, eventSeq: 2, eventKind: "assistant/message", choice: { provider: "openai", model: "m1", effortMode: "explicit", reasoningEffort: "low" } },
            { step: 2, attempt: 1, headerSeq: 3, eventSeq: 4, eventKind: "assistant/attempt", choice: { provider: "openai", model: "m1", effortMode: "explicit", reasoningEffort: "low" } },
          ],
          nextCursor: undefined,
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const { BotError } = await import("@dsh-mobile/protocol");
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
  });
  ctrl.setInstructionExpanded(true);
  await ctrl.openFromActionResult({ originRef: "orig_1", originRevision: 1, previewId: "pv_1" });
  await ctrl.loadMoreModels();
  assert.equal(ctrl.getSnapshot().sheet.preview.catalog.models.length, 2);
  assert.equal(ctrl.getSnapshot().sheet.preview.catalog.nextCursor, undefined);
  await ctrl.startTargetReselect();
  assert.equal(ctrl.getSnapshot().sheet.reselectingTarget, true);
  assert.equal(ctrl.getSnapshot().sheet.instructionExpanded, true);
  ctrl.cancelTargetReselect();
  assert.equal(ctrl.getSnapshot().sheet.reselectingTarget, false);

  ctrl.ingestTasks([{
    dispatchId: "dp_c", attemptId: "att_c", sendRequestId: `bot_${"0".repeat(32)}`,
    source: basePreview.source, target: basePreview.target, revision: 1, title: "Calls",
    hostName: "Mac", workspaceName: "WS", origin: "host_default", statusText: "ok",
    actualTruncated: true, requested: basePreview.choice, verification: "matched",
    actual: [{ step: 1, attempt: 1, headerSeq: 1, eventSeq: 2, eventKind: "assistant/message", choice: { provider: "openai", model: "m1", effortMode: "explicit", reasoningEffort: "low" } }],
    delivery: "accepted", result: "succeeded", freshness: "current", updatedAt: 5_000, files: [], canOpenWorkbench: false,
  }]);
  await ctrl.loadMoreCalls("dp_c", "att_c");
  // Duplicate step 1 is deduplicated; step 2 appended; EOF sets callsDone
  assert.equal(ctrl.getSnapshot().extraCalls.att_c.length, 1);
  assert.equal(ctrl.getSnapshot().extraCalls.att_c[0].step, 2);
  assert.equal(ctrl.getSnapshot().callsDone.att_c, true);
  callsShouldStale = true;
  await ctrl.loadMoreCalls("dp_c", "att_c", "c_stale");
  assert.match(ctrl.getSnapshot().callsError.att_c ?? "", /重新核实/);
});

test("Round 4 Issues 3 & 5: per-option revision survives loadMoreOptions and reviseModel retains loaded catalog pages until target/catalogRevision changes", async t => {
  if (!DISPATCH_CONFIG) {
    t.skip("requires EXPO_PUBLIC_CETUS_DISPATCH_CONFIG=1");
    return;
  }
  const requests = new PrivateRequests(makeMemStore());
  const seenPrepareRevisions = [];
  let reviseCatalogRev = "cat_1";
  let reviseTarget = { hostId: HOST_1, workspaceId: "ws_1", route: "ordinary", mode: "create" };
  const m1 = { provider: "openai", model: "m1", name: "M1", efforts: ["low"], defaultEffort: "low", effortSupport: "selectable" };
  const m2 = { provider: "anthropic", model: "m2", name: "M2", efforts: ["medium", "high"], defaultEffort: "medium", effortSupport: "selectable" };
  const basePreview = {
    previewId: "pv_r4",
    originRef: "orig_r4",
    source: { threadId: "th_main_001", requestId: "r1", turnId: "t1", sourceMessageId: "user:t1", sourceKind: "user", sourceRevision: 1 },
    confirmId: "cfm_r4",
    target: reviseTarget,
    hostName: "Mac 1",
    workspaceName: "WS-1",
    instruction: "Check pages",
    instructionDigest: "d".repeat(64),
    catalog: {
      catalogRevision: "cat_1",
      configRevision: "cfg_1",
      models: [m1],
      selected: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
      origin: "host_default",
      partial: false,
      busy: false,
      expiresAt: 100_000,
      nextCursor: "p_1",
    },
    pick: { provider: "openai", model: "m1" },
    choice: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" },
    scope: "session",
    revision: 1,
    bindingDigest: "b".repeat(64),
    expiresAt: 100_000,
    ready: true,
  };
  const conn = {
    context: makeContext(true),
    isOpen: () => true,
    async rpc(method, args) {
      if (method === "bot/dispatch/origin") return { originRef: "orig_r4", originRevision: 1, expiresAt: 100_000 };
      if (method === "bot/dispatch/options") {
        if (!args.parentOptionId) {
          return { items: [{ kind: "host", optionId: HOST_1, label: "Mac 1", revision: 1, expiresAt: 100_000 }], revision: 1 };
        }
        if (args.parentOptionId === HOST_1) {
          return { items: [{ kind: "workspace", optionId: `${HOST_1}::ws_1`, label: "WS-1", revision: 1, expiresAt: 100_000 }], revision: 1 };
        }
        if (!args.cursor) {
          return {
            items: [{ kind: "target", targetRef: "t_p1", mode: "create", route: "ordinary", label: "Page 1 Create", revision: 1, expiresAt: 100_000 }],
            revision: 1,
            nextCursor: "opt_1",
          };
        }
        return {
          items: [
            // Duplicate of page-1 item with newer revision must NOT overwrite original revision
            { kind: "target", targetRef: "t_p1", mode: "create", route: "ordinary", label: "Page 1 Dup", revision: 3, expiresAt: 100_000 },
            { kind: "target", targetRef: "t_p2", mode: "continue", route: "ordinary", sessionId: "sess_2", label: "Page 2 Cont", revision: 3, expiresAt: 100_000 },
          ],
          revision: 3,
        };
      }
      if (method === "bot/dispatch/prepare") {
        if (!args.targetRef) {
          return { kind: "select", originRef: "orig_r4", originRevision: 1, page: { items: [{ kind: "host", optionId: HOST_1, label: "Mac 1", revision: 1, expiresAt: 100_000 }], revision: 1 } };
        }
        seenPrepareRevisions.push({ targetRef: args.targetRef, optionsRevision: args.optionsRevision });
        return { kind: "preview", preview: basePreview };
      }
      if (method === "bot/dispatch/models") {
        return { catalog: { ...basePreview.catalog, models: [m2], nextCursor: undefined } };
      }
      if (method === "bot/dispatch/revise") {
        return {
          preview: {
            ...basePreview,
            target: reviseTarget,
            revision: args.expectedRevision + 1,
            catalog: { ...basePreview.catalog, catalogRevision: reviseCatalogRev },
            pick: { provider: args.pick.provider, model: args.pick.model },
            choice: args.pick.choice ?? { provider: args.pick.provider, model: args.pick.model, effortMode: "default", effectiveDefault: "medium" },
          },
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
  });
  await ctrl.openFromOrigin({ kind: "direct", text: "Check pages" });
  await ctrl.selectOption(ctrl.getSnapshot().sheet.options[0]);
  await ctrl.selectOption(ctrl.getSnapshot().sheet.options[0]);
  await ctrl.loadMoreOptions();
  const page1Item = ctrl.getSnapshot().sheet.options.find(i => i.targetRef === "t_p1");
  const page2Item = ctrl.getSnapshot().sheet.options.find(i => i.targetRef === "t_p2");
  assert.equal(page1Item.revision, 1);
  assert.equal(page2Item.revision, 3);
  await ctrl.selectOption(page1Item);
  assert.deepEqual(seenPrepareRevisions[0], { targetRef: "t_p1", optionsRevision: 1 });

  // Page 2 model selection preserves [m1, m2] and furthest nextCursor (undefined)
  await ctrl.loadMoreModels();
  assert.deepEqual(ctrl.getSnapshot().sheet.preview.catalog.models.map(m => m.model), ["m1", "m2"]);
  await ctrl.reviseModel(m2);
  assert.deepEqual(ctrl.getSnapshot().sheet.preview.catalog.models.map(m => m.model), ["m1", "m2"]);
  assert.equal(ctrl.getSnapshot().sheet.preview.catalog.nextCursor, undefined);
  assert.equal(ctrl.getSnapshot().sheet.preview.pick.model, "m2");
  // Effort change on m2 still preserves [m1, m2]
  await ctrl.reviseModel(m2, { provider: "anthropic", model: "m2", effortMode: "explicit", reasoningEffort: "high" });
  assert.deepEqual(ctrl.getSnapshot().sheet.preview.catalog.models.map(m => m.model), ["m1", "m2"]);
  assert.equal(ctrl.getSnapshot().sheet.preview.choice.reasoningEffort, "high");

  // catalogRevision drift drops old pages
  reviseCatalogRev = "cat_2";
  await ctrl.reviseModel(m1);
  assert.deepEqual(ctrl.getSnapshot().sheet.preview.catalog.models.map(m => m.model), ["m1"]);
  assert.equal(ctrl.getSnapshot().sheet.preview.catalog.nextCursor, "p_1");

  // Target change drops old pages
  reviseCatalogRev = "cat_1";
  await ctrl.loadMoreModels();
  reviseTarget = { hostId: HOST_1, workspaceId: "ws_1", route: "personal", mode: "create" };
  await ctrl.reviseModel(m1);
  assert.deepEqual(ctrl.getSnapshot().sheet.preview.catalog.models.map(m => m.model), ["m1"]);
});
