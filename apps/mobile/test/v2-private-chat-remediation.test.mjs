/**
 * Mobile regression tests covering V2 private chat remediation:
 *  - T06: switching host auto-matches same-named workspace on the second computer
 *  - T07: switching workspace cascades sessions and model catalog
 *  - T08: toggling 新建会话 <-> 已有会话 in place
 *  - T12: single-flight confirm prevents duplicate dispatch on double click
 *  - T13: reconnect refreshes open preview freshness without duplicating confirm
 *  - T18: BotChatScreen has NO full-width "派发到电脑" button under user messages
 *  - T19: extractInlineAttachmentMarkers strips [Attachment: ...] and extracts clean metadata
 *  - Streaming preview push: BotStore handles bot/private/changed(kind:"preview") while streaming
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  BotError,
} from "@dsh-mobile/protocol";
import { extractInlineAttachmentMarkers } from "../src/chat/private-attachments.ts";
import { PrivateDispatchController } from "../src/store/private-dispatch.ts";
import { PrivateRequests } from "../src/store/private-requests.ts";

const HOST_MAC = "h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb";
const HOST_DAISY = "h_b0b51b0a912c5fa045e7663d4e6e6826";
const SCOPE = "a".repeat(64);
const LOGIN = "b".repeat(64);

function makeMemStore() {
  const data = new Map();
  return {
    async get(k) { return data.has(k) ? data.get(k) : null; },
    async set(k, v) { data.set(k, v); },
    async delete(k) { data.delete(k); },
  };
}

function makeControllerFixture() {
  const requests = new PrivateRequests(makeMemStore());
  let confirmCount = 0;
  let previewCalls = 0;
  const reviseCalls = [];

  const makePreview = (overrides = {}) => ({
    previewId: "pv_v2",
    originRef: "orig_v2",
    source: { threadId: "th_main_001", requestId: "r1", turnId: "t1", sourceMessageId: "user:t1", sourceKind: "user", sourceRevision: 1 },
    confirmId: "cfm_v2",
    target: { hostId: HOST_MAC, workspaceId: "ws_mac_cetus", route: "ordinary", mode: "create" },
    hostName: "Mac mini",
    workspaceName: "dsh-mobie-control",
    instruction: "统计 dsh-mobie-control 项目待开发需求",
    instructionDigest: "d".repeat(64),
    catalog: {
      catalogRevision: "cat_mac",
      configRevision: "cfg_mac",
      models: [
        { provider: "deepseek", model: "deepseek-reasoner", name: "DeepSeek Reasoner", efforts: ["low", "medium", "high"], defaultEffort: "high", effortSupport: "selectable" },
        { provider: "openai", model: "gpt-5.4", name: "GPT-5.4", efforts: ["low", "medium"], defaultEffort: "medium", effortSupport: "selectable" },
      ],
      selected: { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" },
      origin: "host_default",
      partial: false,
      busy: false,
      expiresAt: 100_000,
    },
    pick: { provider: "deepseek", model: "deepseek-reasoner" },
    choice: { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" },
    scope: "session",
    revision: 1,
    bindingDigest: "b".repeat(64),
    expiresAt: 100_000,
    ready: true,
    ...overrides,
  });

  let livePreview = makePreview();

  const conn = {
    context: {
      nodeId: "bn_11111111111111111111111111111111", botId: "bot_1", accountId: "acc_QQQQQQQQQQQQQQQQQQQQQQ",
      registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ", deviceId: "dev_1", leaseId: "l1", bindingId: "b1",
      threadId: "th_main_001", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
      leaseExpiresAt: 9_000_000, policyExpiresAt: 9_000_000,
      threadsSummary: { activeThreadId: "th_main_001", totalCount: 1 },
      privateRecords: true, privateApproval: true, replyActions: true, dshDispatch: true, dispatchConfig: true,
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    },
    isOpen: () => true,
    async rpc(method, args) {
      if (method === "bot/dispatch/preview") {
        previewCalls++;
        return { preview: livePreview };
      }
      if (method === "bot/dispatch/options") {
        if (!args.parentOptionId) {
          return {
            revision: 2,
            items: [
              { kind: "host", optionId: HOST_MAC, label: "Mac mini", revision: 2, expiresAt: 100_000 },
              { kind: "host", optionId: HOST_DAISY, label: "DAISY", revision: 2, expiresAt: 100_000 },
            ],
          };
        }
        if (args.parentOptionId === HOST_DAISY) {
          return {
            revision: 3,
            items: [
              { kind: "workspace", optionId: `${HOST_DAISY}::ws_daisy_cetus`, label: "dsh-mobie-control", revision: 3, expiresAt: 100_000 },
            ],
          };
        }
        if (args.parentOptionId === HOST_MAC) {
          return {
            revision: 3,
            items: [
              { kind: "workspace", optionId: `${HOST_MAC}::ws_mac_cetus`, label: "dsh-mobie-control", revision: 3, expiresAt: 100_000 },
              { kind: "workspace", optionId: `${HOST_MAC}::ws_mac_other`, label: "kingeye", revision: 3, expiresAt: 100_000 },
            ],
          };
        }
        if (args.parentOptionId === `${HOST_DAISY}::ws_daisy_cetus`) {
          return {
            revision: 4,
            items: [
              { kind: "target", targetRef: "t_daisy_create", mode: "create", route: "ordinary", label: "dsh-mobie-control · 新建", revision: 4, expiresAt: 100_000 },
            ],
          };
        }
        if (args.parentOptionId === `${HOST_MAC}::ws_mac_other`) {
          return {
            revision: 4,
            items: [
              { kind: "target", targetRef: "t_mac_other_create", mode: "create", route: "ordinary", label: "kingeye · 新建", revision: 4, expiresAt: 100_000 },
            ],
          };
        }
        if (args.parentOptionId === `${HOST_MAC}::ws_mac_cetus`) {
          return {
            revision: 4,
            items: [
              { kind: "target", targetRef: "t_mac_create", mode: "create", route: "ordinary", label: "dsh-mobie-control · 新建", revision: 4, expiresAt: 100_000 },
              { kind: "target", targetRef: "t_mac_cont_ui", mode: "continue", route: "ordinary", sessionId: "sess_ui_1", label: "讨论 Bot UI · 续发", revision: 4, expiresAt: 100_000 },
            ],
          };
        }
      }
      if (method === "bot/dispatch/revise") {
        reviseCalls.push(args);
        const nextRev = livePreview.revision + 1;
        if (args.targetRef === "t_daisy_create") {
          livePreview = makePreview({
            revision: nextRev,
            target: { hostId: HOST_DAISY, workspaceId: "ws_daisy_cetus", route: "ordinary", mode: "create" },
            hostName: "DAISY",
            workspaceName: "dsh-mobie-control",
          });
        } else if (args.targetRef === "t_mac_other_create") {
          livePreview = makePreview({
            revision: nextRev,
            target: { hostId: HOST_MAC, workspaceId: "ws_mac_other", route: "ordinary", mode: "create" },
            hostName: "Mac mini",
            workspaceName: "kingeye",
          });
        } else if (args.targetRef === "t_mac_cont_ui") {
          livePreview = makePreview({
            revision: nextRev,
            target: { hostId: HOST_MAC, workspaceId: "ws_mac_cetus", route: "ordinary", mode: "continue", sessionId: "sess_ui_1" },
            hostName: "Mac mini",
            workspaceName: "dsh-mobie-control",
            sessionName: "讨论 Bot UI",
            catalog: { ...livePreview.catalog, origin: "session" },
          });
        } else if (args.targetRef === "t_mac_create") {
          livePreview = makePreview({
            revision: nextRev,
            target: { hostId: HOST_MAC, workspaceId: "ws_mac_cetus", route: "ordinary", mode: "create" },
            hostName: "Mac mini",
            workspaceName: "dsh-mobie-control",
            catalog: { ...livePreview.catalog, origin: "host_default" },
          });
        }
        return { preview: livePreview };
      }
      if (method === "bot/dispatch/confirm") {
        confirmCount++;
        await new Promise(r => setTimeout(r, 20));
        return {
          task: {
            dispatchId: "dp_1", attemptId: "att_1", sendRequestId: `bot_${"1".repeat(32)}`,
            source: livePreview.source, target: livePreview.target, revision: 1, title: "统计待开发需求",
            hostName: livePreview.hostName, workspaceName: livePreview.workspaceName, origin: "host_default",
            statusText: "电脑已受理", actualTruncated: false, requested: livePreview.choice,
            verification: "pending", delivery: "accepted", result: "running", freshness: "current", updatedAt: 5_000,
            files: [], canOpenWorkbench: true, workbenchRef: "wb_att_1",
          },
        };
      }
      throw new Error(`unexpected rpc ${method}`);
    },
  };

  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 5_000,
  });

  return { ctrl, conn, requests, counts: () => ({ confirmCount, previewCalls, reviseCalls }) };
}

test("B04 缩起和展开的派发配置失权即退出，重授、迟到刷新和旧按钮不能复活预览或更改未决日志", async () => {
  const { ctrl, conn, requests } = makeControllerFixture();
  const action = { originRef: "orig_v2", originRevision: 1, previewId: "pv_v2" };
  const calls = [], gate = Promise.withResolvers();
  const rpc = conn.rpc;
  conn.rpc = async (method, args) => {
    calls.push(method);
    if (calls.length === 2) await gate.promise;
    return rpc(method, args);
  };
  await requests.reserveDispatch({ scope: SCOPE, login: LOGIN, threadId: "th_main_001", namespace: "confirm",
    operationId: "op_keep_1", previewId: "pv_v2", createdAt: 1 });
  const journal = await requests.listDispatch(SCOPE);
  assert.equal(journal.length, 1);
  const both = new Set([HOST_MAC, HOST_DAISY]), daisy = new Set([HOST_DAISY]);
  const cleared = () => {
    const sheet = ctrl.getSnapshot().sheet;
    assert.equal(sheet.preview, undefined);
    assert.equal(sheet.open, false);
    assert.doesNotMatch(JSON.stringify(sheet), /Mac mini|统计|pv_v2|dsh-mobie-control/);
  };
  ctrl.restrictHosts(both);
  await ctrl.openFromActionResult(action);
  const shown = ctrl.getSnapshot().sheet.preview;
  assert.equal(shown.hostName, "Mac mini");
  ctrl.minimize();
  const late = ctrl.openFromActionResult(action);
  ctrl.restrictHosts(daisy);
  cleared();
  ctrl.restrictHosts(both);
  gate.resolve();
  await late;
  cleared();
  await ctrl.reopen();
  assert.equal(await ctrl.confirm(shown), null);
  await ctrl.dismiss();
  ctrl.restrictHosts(daisy);
  await ctrl.openFromActionResult(action);
  cleared();
  ctrl.restrictHosts(both);
  await ctrl.openFromActionResult(action);
  assert.equal(ctrl.getSnapshot().sheet.open, true);
  ctrl.restrictHosts(daisy);
  cleared();
  assert.deepEqual(calls, Array(4).fill("bot/dispatch/preview"));
  assert.deepEqual(await requests.listDispatch(SCOPE), journal);
});

test("B04 首次加载期间撤权再恢复，只丢弃曾失权主机的旧响应，允许重新读取", async () => {
  for (const remaining of [HOST_DAISY, HOST_MAC]) {
    const { ctrl, conn, counts } = makeControllerFixture();
    const action = { originRef: "orig_v2", originRevision: 1, previewId: "pv_v2" };
    const ready = Promise.withResolvers(), gate = Promise.withResolvers(), rpc = conn.rpc;
    conn.rpc = async (method, args) => {
      const result = await rpc(method, args);
      ready.resolve();
      await gate.promise;
      return result;
    };
    const both = new Set([HOST_MAC, HOST_DAISY]);
    ctrl.restrictHosts(both);
    const initial = ctrl.openFromActionResult(action);
    await ready.promise;
    ctrl.restrictHosts(new Set([remaining]));
    ctrl.restrictHosts(both);
    gate.resolve();
    await initial;
    const sheet = ctrl.getSnapshot().sheet;
    assert.equal(sheet.open, remaining === HOST_MAC);
    assert.equal(sheet.preview?.hostName, remaining === HOST_MAC ? "Mac mini" : undefined);
    await ctrl.openFromActionResult(action);
    assert.equal(ctrl.getSnapshot().sheet.preview.hostName, "Mac mini");
    assert.equal(counts().confirmCount, 0);
  }
});

test("B04 撤销其他主机不影响有效配置或切换，重新查证被拒绝则清除详情", async () => {
  const { ctrl, conn, counts } = makeControllerFixture();
  const both = new Set([HOST_MAC, HOST_DAISY]);
  ctrl.restrictHosts(both);
  await ctrl.openFromActionResult({ originRef: "orig_v2", originRevision: 1, previewId: "pv_v2" });
  const preview = ctrl.getSnapshot().sheet.preview;
  await ctrl.openFieldPicker("host");
  ctrl.restrictHosts(new Set([HOST_MAC]));
  assert.equal(ctrl.getSnapshot().sheet.preview, preview);
  assert.deepEqual(ctrl.getSnapshot().sheet.hostOptions.map(o => o.optionId), [HOST_MAC]);
  await ctrl.switchHost(HOST_DAISY);
  assert.equal(counts().reviseCalls.length, 0);
  ctrl.restrictHosts(both);
  await ctrl.switchHost(HOST_DAISY);
  ctrl.restrictHosts(new Set([HOST_DAISY]));
  assert.equal(ctrl.getSnapshot().sheet.preview.hostName, "DAISY");
  conn.rpc = async () => { throw new BotError("permission/denied"); };
  await ctrl.reconcilePending();
  assert.equal(ctrl.getSnapshot().sheet.preview, undefined);
  assert.doesNotMatch(JSON.stringify(ctrl.getSnapshot().sheet), /DAISY|统计/);
  assert.equal(counts().confirmCount, 0);
});

test("T06, T07, T08, T12, T13: inline host/workspace/session switching, reconnect preview refresh, and single-flight confirm", async () => {
  const { ctrl, counts } = makeControllerFixture();
  await ctrl.openFromActionResult({ originRef: "orig_v2", originRevision: 1, previewId: "pv_v2" });
  assert.equal(ctrl.getSnapshot().sheet.preview?.hostName, "Mac mini");

  // T08: Toggle to 已有会话 -> lists real sessions -> select existing session -> origin becomes "session"
  await ctrl.switchSessionMode("continue");
  assert.equal(ctrl.getSnapshot().sheet.activePicker, "session");
  assert.equal(ctrl.getSnapshot().sheet.sessionOptions?.length, 1);
  await ctrl.switchSession(ctrl.getSnapshot().sheet.sessionOptions[0]);
  assert.equal(ctrl.getSnapshot().sheet.preview?.target.mode, "continue");
  assert.equal(ctrl.getSnapshot().sheet.preview?.catalog.origin, "session");

  // Toggle back to 新建会话 -> origin returns to "host_default"
  await ctrl.switchSessionMode("create");
  assert.equal(ctrl.getSnapshot().sheet.preview?.target.mode, "create");
  assert.equal(ctrl.getSnapshot().sheet.preview?.catalog.origin, "host_default");

  // T07: Switch workspace inline -> cascades target & model catalog
  await ctrl.switchWorkspace(`${HOST_MAC}::ws_mac_other`);
  assert.equal(ctrl.getSnapshot().sheet.preview?.workspaceName, "kingeye");

  // T06: Switch host to DAISY -> auto-matches workspace (single match dsh-mobie-control) and revises preview in place
  await ctrl.switchHost(HOST_DAISY);
  assert.equal(ctrl.getSnapshot().sheet.preview?.hostName, "DAISY");
  assert.equal(ctrl.getSnapshot().sheet.preview?.workspaceName, "dsh-mobie-control");

  // T13: Reconnect refreshes the open preview without auto-confirming
  const beforePreviewCalls = counts().previewCalls;
  ctrl.reset(true);
  assert.equal(ctrl.getSnapshot().sheet.needsRefresh, true);
  assert.equal(await ctrl.confirm(), null);
  await ctrl.reconcilePending();
  assert.equal(counts().previewCalls, beforePreviewCalls + 1);
  assert.equal(counts().confirmCount, 0);

  // T12: Double-click confirm triggers exactly ONE rpc call
  const [first, second] = await Promise.all([ctrl.confirm(), ctrl.confirm()]);
  assert.ok(first);
  assert.equal(second, null);
  assert.equal(counts().confirmCount, 1);
});

test("Real-device regression: minimize keeps inline pending card without dismissing, reopen & refreshPreview recover from expired/policy-changed error cleanly", async () => {
  let dismissCalls = 0;
  let originCalls = 0;
  let prepareCalls = 0;
  let confirmShouldFailPolicy = true;
  let nowMs = 5_000;
  const requests = new PrivateRequests(makeMemStore());
  let livePreview = {
    previewId: "pv_v2",
    originRef: "orig_v2",
    source: { threadId: "th_main_001", requestId: "req_1", turnId: "turn_1", sourceMessageId: "user:turn_1", sourceKind: "user", sourceRevision: 1 },
    confirmId: "cfm_v2",
    target: { hostId: HOST_MAC, workspaceId: "ws_mac_cetus", route: "ordinary", mode: "create" },
    hostName: "Mac mini",
    workspaceName: "dsh-mobie-control",
    instruction: "统计待开发需求",
    instructionDigest: "1".repeat(64),
    catalog: {
      catalogRevision: "2".repeat(64),
      configRevision: "3".repeat(64),
      models: [{ provider: "magpie", model: "auto/gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: ["low", "medium", "high"], defaultEffort: "high", effortSupport: "selectable" }],
      origin: "host_default",
      partial: false,
      busy: false,
      expiresAt: 600_000,
    },
    pick: { provider: "magpie", model: "auto/gpt-6.2-sol" },
    choice: { provider: "magpie", model: "auto/gpt-6.2-sol", effortMode: "explicit", reasoningEffort: "high" },
    scope: "session",
    revision: 1,
    bindingDigest: "4".repeat(64),
    expiresAt: 50_000,
    ready: true,
  };
  const makeFreshPreview = (overrides = {}) => ({ ...livePreview, ...overrides });
  const conn = {
    isOpen: () => true,
    context: {
      nodeId: "bn_11111111111111111111111111111111", botId: "bot_1", accountId: "acc_QQQQQQQQQQQQQQQQQQQQQQ",
      registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ", deviceId: "dev_1", leaseId: "l1", bindingId: "b1",
      threadId: "th_main_001", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
      leaseExpiresAt: 9_000_000, policyExpiresAt: 9_000_000,
      threadsSummary: { activeThreadId: "th_main_001", totalCount: 1 },
      privateRecords: true, privateApproval: true, replyActions: true, dshDispatch: true, dispatchConfig: true,
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    },
    async rpc(method, args) {
      if (method === "bot/dispatch/preview") return { preview: livePreview };
      if (method === "bot/dispatch/dismiss") { dismissCalls++; return { state: "cancelled" }; }
      if (method === "bot/dispatch/origin") {
        originCalls++;
        return { originRef: `orig_fresh_${originCalls}`, originRevision: 1, expiresAt: nowMs + 600_000 };
      }
      if (method === "bot/dispatch/options") {
        if (!args.parentOptionId) return { items: [{ kind: "host", optionId: HOST_MAC, hostId: HOST_MAC, label: "Mac mini", revision: 1 }], revision: 1 };
        if (args.parentOptionId === HOST_MAC) return { items: [{ kind: "workspace", optionId: `${HOST_MAC}::ws_mac_cetus`, hostId: HOST_MAC, workspaceId: "ws_mac_cetus", label: "dsh-mobie-control", revision: 1 }], revision: 1 };
        return { items: [{ kind: "target", targetRef: "t_mac_create", label: "新建会话", mode: "create", route: "ordinary", revision: 1 }], revision: 1 };
      }
      if (method === "bot/dispatch/prepare") {
        prepareCalls++;
        livePreview = makeFreshPreview({ previewId: `pv_fresh_${prepareCalls}`, revision: 1, expiresAt: nowMs + 600_000 });
        return { kind: "preview", preview: livePreview };
      }
      if (method === "bot/dispatch/confirm") {
        if (confirmShouldFailPolicy) {
          confirmShouldFailPolicy = false;
          throw new BotError("dsh/target-changed", "policy changed since preview");
        }
        return {
          task: {
            dispatchId: "dp_ok", attemptId: "att_ok", sendRequestId: `bot_${"2".repeat(32)}`,
            source: livePreview.source, target: livePreview.target, revision: 1, title: "统计待开发需求",
            hostName: livePreview.hostName, workspaceName: livePreview.workspaceName, origin: "host_default",
            statusText: "电脑已受理", actualTruncated: false, requested: livePreview.choice,
            verification: "pending", delivery: "accepted", result: "running", freshness: "current", updatedAt: nowMs,
            files: [], canOpenWorkbench: true, workbenchRef: "wb_att_ok",
          },
        };
      }
      throw new Error(`unexpected rpc ${method}`);
    },
  };
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => nowMs,
  });

  await ctrl.openFromActionResult({ originRef: "orig_v2", originRevision: 1, previewId: "pv_v2" });
  assert.equal(ctrl.getSnapshot().sheet.open, true);

  // Minimize (×/backdrop) keeps preview alive for PendingDispatchCard and sends ZERO dismiss RPCs
  ctrl.minimize();
  assert.equal(ctrl.getSnapshot().sheet.open, false);
  assert.equal(ctrl.getSnapshot().sheet.preview?.previewId, "pv_v2");
  assert.equal(dismissCalls, 0);

  // Repeated server push for the same minimized preview does NOT force-reopen the modal
  await ctrl.openFromActionResult({ originRef: "orig_v2", originRevision: 1, previewId: "pv_v2" });
  assert.equal(ctrl.getSnapshot().sheet.open, false);

  // Reopen brings back the sheet; confirm hitting policy-changed shows humanized Chinese error + needsRefresh
  await ctrl.reopen();
  assert.equal(ctrl.getSnapshot().sheet.open, true);
  const failed = await ctrl.confirm();
  assert.equal(failed, null);
  assert.equal(ctrl.getSnapshot().sheet.needsRefresh, true);
  assert.doesNotMatch(ctrl.getSnapshot().sheet.error ?? "", /policy changed since preview/i);
  assert.match(ctrl.getSnapshot().sheet.error ?? "", /重新核对/);

  // One-tap refreshPreview creates a fresh preview and confirm succeeds!
  await ctrl.refreshPreview();
  assert.equal(originCalls, 1);
  assert.equal(prepareCalls, 1);
  assert.equal(ctrl.getSnapshot().sheet.needsRefresh, false);
  assert.equal(ctrl.getSnapshot().sheet.preview?.previewId, "pv_fresh_1");
  const okTask = await ctrl.confirm();
  assert.ok(okTask);
  assert.equal(okTask.delivery, "accepted");
  // Newly confirmed task stays collapsed by default (V2 Scenario 06 calm card)
  assert.equal(ctrl.getSnapshot().expandedTaskIds.includes(okTask.attemptId), false);
});

test("Real-device regression: inspectTask updates running->succeeded and resolveWorkbench surfaces errors instead of failing silently", async () => {
  const errors = [];
  const opened = [];
  let resolveShouldFail = true;
  const requests = new PrivateRequests(makeMemStore());
  const conn = {
    isOpen: () => true,
    context: {
      nodeId: "bn_11111111111111111111111111111111", botId: "bot_1", accountId: "acc_QQQQQQQQQQQQQQQQQQQQQQ",
      registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ", deviceId: "dev_1", leaseId: "l1", bindingId: "b1",
      threadId: "th_main_001", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
      leaseExpiresAt: 9_000_000, policyExpiresAt: 9_000_000,
      threadsSummary: { activeThreadId: "th_main_001", totalCount: 1 },
      privateRecords: true, privateApproval: true, replyActions: true, dshDispatch: true, dispatchConfig: true,
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    },
    async rpc(method) {
      if (method === "bot/dispatch/inspect") {
        return {
          task: {
            dispatchId: "dp_poll", attemptId: "att_poll", sendRequestId: `bot_${"9".repeat(32)}`,
            source: { threadId: "th_main_001", requestId: "req_1", turnId: "turn_1", sourceMessageId: "user:turn_1", sourceKind: "user", sourceRevision: 1 },
            target: { hostId: HOST_MAC, workspaceId: "ws_mac_cetus", route: "ordinary", mode: "create" },
            revision: 7, title: "统计待开发需求", hostName: "Mac mini", workspaceName: "dsh-mobie-control",
            boundSessionId: "session-4795ba93", runId: "run", evidenceRef: "evidence",
            origin: "host_default", statusText: "已完成（证据已核实）", actualTruncated: false,
            requested: { provider: "magpie-responses", model: "codex/gpt-6.3-astra", effortMode: "explicit", reasoningEffort: "medium" },
            applied: { provider: "magpie-responses", model: "codex/gpt-6.3-astra", effortMode: "explicit", reasoningEffort: "medium" },
            actual: [{ step: 1, attempt: 1, headerSeq: 13, eventSeq: 18, eventKind: "assistant/message", choice: { provider: "magpie-responses", model: "codex/gpt-6.3-astra", effortMode: "explicit", reasoningEffort: "medium" } }],
            verification: "matched", delivery: "accepted", result: "succeeded", freshness: "current", updatedAt: 10_000,
            files: [], canOpenWorkbench: true, workbenchRef: "wb_att_poll",
          },
        };
      }
      if (method === "bot/private/resolve") {
        if (resolveShouldFail) {
          resolveShouldFail = false;
          throw new BotError("permission/denied", "denied");
        }
        return {
          schemaVersion: 1, kind: "workbench", hostId: HOST_MAC, hostName: "Mac mini",
          sessionId: "session-4795ba93", workspaceName: "dsh-mobie-control",
        };
      }
      throw new Error(`unexpected rpc ${method}`);
    },
  };
  const ctrl = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: SCOPE, login: LOGIN }),
    getTopic: () => ({ threadId: "th_main_001" }),
    now: () => 10_000,
    onOpenWorkbench: coord => opened.push(coord),
    onError: msg => errors.push(msg),
  });
  const updated = await ctrl.inspectTask("dp_poll", "att_poll", { silent: true });
  assert.equal(updated?.result, "succeeded");
  assert.equal(updated?.verification, "matched");

  await ctrl.resolveWorkbench("att_poll", "wb_att_poll");
  assert.equal(errors.length, 1);
  assert.equal(opened.length, 0);

  await ctrl.resolveWorkbench("att_poll", "wb_att_poll");
  assert.equal(opened.length, 0, "a denied link stays retired until a new inspection");
  await ctrl.inspectTask("dp_poll", "att_poll");
  await ctrl.resolveWorkbench("att_poll", "wb_att_poll");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].sessionId, "session-4795ba93");
});

test("T18 & live streaming preview push: BotChatScreen omits per-user-message full-width dispatch button and BotStore accepts preview pushes during streaming", () => {
  const screenSrc = readFileSync(new URL("../src/screens/BotChatScreen.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(screenSrc, /label="派发到电脑"/, "ordinary user messages must not render a full-width 派发到电脑 button (T18)");

  const storeSrc = readFileSync(new URL("../src/store/bot-store.ts", import.meta.url), "utf8");
  assert.match(
    storeSrc,
    /frame\.kind === "card" \|\| frame\.kind === "task" \|\| frame\.kind === "preview" \|\| active\.streaming === null/,
    "bot/private/changed(kind:'preview') must be processed during streaming turns",
  );
});

test("T19: extractInlineAttachmentMarkers removes raw attachment tags while preserving multi-line prose and metadata", () => {
  const input = "这不是批准了吗\n\n[Attachment: 1000038306.jpg (image/jpeg, 96422 bytes, id=att_AMwJFKF0uiMdrfF2)]";
  const parsed = extractInlineAttachmentMarkers(input);
  assert.equal(parsed.cleanText, "这不是批准了吗");
  assert.equal(parsed.inlineAttachments.length, 1);
  assert.deepEqual(parsed.inlineAttachments[0], {
    attachmentId: "att_AMwJFKF0uiMdrfF2",
    fileName: "1000038306.jpg",
    mimeType: "image/jpeg",
    bytes: 96422,
    isImage: true,
  });
});
