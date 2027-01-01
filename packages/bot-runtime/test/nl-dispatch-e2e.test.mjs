/**
 * End-to-end regression suite for Cetus Bot V2 natural-language DSH dispatch remediation
 * covering T01–T24 (natural language intent -> tool projection -> runtime execution boundary ->
 * real catalog inspection -> DispatchConfigService preview -> broadcast -> confirmation / cancel / recovery).
 */
import { createHash, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PERSONAL,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  BOT_DISPATCH_DISCLOSURE,
  BotError,
  botMainThreadId,
} from "@dsh-mobile/protocol";
import { validateBotRuntimeConfig } from "../lib/config.js";
import { evaluateComputerExecPrecheck } from "../lib/capabilities/computer.js";
import { createDshDispatchTools } from "../lib/capabilities/dsh-dispatch.js";
import { DispatchConfigService } from "../lib/dispatch-config-service.js";
import { ActionTools } from "../lib/engine/action-tools.js";
import { MastraEngine } from "../lib/engine/mastra-engine.js";
import { turnIntent } from "../lib/engine/turn-intent.js";
import { BotLedger } from "../lib/ledger.js";
import { PrivateDispatchController } from "../../../apps/mobile/src/store/private-dispatch.ts";
import { PrivateRequests } from "../../../apps/mobile/src/store/private-requests.ts";

const HOST_MAC = "h_6a14fc66e6dd3ea4fbbf7b934cc9b4eb";
const HOST_DAISY = "h_b0b51b0a912c5fa045e7663d4e6e6826";
const WS_MAC = "ws_mac_dsh_mobie_control";
const WS_MAC_OTHER = "ws_mac_other_project";
const WS_DAISY = "ws_daisy_dsh_mobie_control";
const SESS_BOT_UI = "sess_bot_ui_001";
const THREAD_ID = botMainThreadId("personal_test", "acc_1x29g0LUVdokhBee3LukMw");

function makeSession(overrides = {}) {
  return {
    nodeId: "bn_11111111111111111111111111111111",
    accountId: "acc_1x29g0LUVdokhBee3LukMw",
    botId: "personal_test",
    leaseExpiresAt: 10_000_000,
    authEpoch: { account: 1, node: 1, botGrant: 1, registration: 1 },
    groupScope: undefined,
    context: {
      dshDispatch: true,
      personal: true,
      dispatchConfig: true,
      negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_DISPATCH_CONFIG],
      ...overrides.context,
    },
    scope: {
      threadId: THREAD_ID,
      botGrantEpoch: 1,
      personalDefinitionRevision: 3,
      permissions: { dshDispatch: true, computer: true },
      ...overrides.scope,
    },
  };
}

function makeEndToEndHarness(t, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-nl-dispatch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  t.after(() => ledger.close());

  let nowMs = 1_000_000;
  let openCalls = 0;
  let sendCalls = 0;
  let sentPayloads = [];
  const pushedPreviews = [];
  const readLog = [];
  const hosts = [
    { hostId: HOST_MAC, displayName: "DSH Host", displayAlias: "Mac mini", grantEpoch: 1, online: true },
    { hostId: HOST_DAISY, displayName: "我的电脑", displayAlias: "DAISY", grantEpoch: 1, online: true },
  ];
  const workspacesByHost = {
    [HOST_MAC]: [
      { workspaceId: WS_MAC, title: "dsh-mobie-control" },
      { workspaceId: WS_MAC_OTHER, title: "kingeye" },
    ],
    [HOST_DAISY]: [
      { workspaceId: WS_DAISY, title: "dsh-mobie-control" },
    ],
  };
  const sessionsByWorkspace = {
    [WS_MAC]: [
      { sessionId: SESS_BOT_UI, title: "讨论 Bot UI 与派发交互", workspaceId: WS_MAC, status: "idle" },
    ],
    [WS_MAC_OTHER]: [],
    [WS_DAISY]: [],
  };

  const defaultModels = opts.models ?? [
    { provider: "deepseek", model: "deepseek-reasoner", name: "DeepSeek Reasoner", efforts: ["low", "medium", "high"], defaultEffort: "high", effortSupport: "selectable" },
    { provider: "openai", model: "gpt-5.4", name: "GPT-5.4", efforts: ["low", "medium"], defaultEffort: "medium", effortSupport: "selectable" },
    { provider: "anthropic", model: "claude-sonnet-4", name: "Claude Sonnet 4", efforts: ["low", "medium", "high", "max"], defaultEffort: "high", effortSupport: "selectable" },
  ];

  const dsh = {
    supportsDispatchConfig: true,
    authorizedHosts: () => hosts,
    usable: () => true,
    canSee: (_s, hostId) => hosts.some(h => h.hostId === hostId),
    switchRevision: () => ({ enabled: true, revision: 1 }),
    resolveTimelineSpaceId: () => undefined,
    async read(_session, req) {
      readLog.push(req);
      if (req.action === "list_hosts") return { hosts };
      if (req.action === "list_workspaces") {
        return { hostId: req.hostId, workspaces: workspacesByHost[req.hostId] ?? [] };
      }
      if (req.action === "list_sessions") {
        return { hostId: req.hostId, sessions: sessionsByWorkspace[req.workspaceId] ?? [], hasMore: false };
      }
      if (req.action === "get_model_catalog") {
        const { catalog } = await dsh.configCatalog(_session, {
          schemaVersion: 1,
          target: req.sessionId
            ? { hostId: req.hostId, workspaceId: req.workspaceId, route: "ordinary", mode: "continue", sessionId: req.sessionId }
            : { hostId: req.hostId, workspaceId: req.workspaceId, route: "ordinary", mode: "create" },
        });
        return {
          hostId: req.hostId,
          workspaceId: req.workspaceId,
          ...(req.sessionId ? { sessionId: req.sessionId } : {}),
          origin: catalog.origin,
          partial: catalog.partial,
          busy: catalog.busy,
          selected: catalog.selected,
          models: catalog.models,
        };
      }
      throw new BotError("dsh/unavailable");
    },
    async prepare(_session, req) {
      const host = hosts.find(h => h.hostId === req.hostId);
      if (!host) throw new BotError("permission/denied");
      if (req.action === "create_and_send") {
        const ws = (workspacesByHost[req.hostId] ?? []).find(w => w.workspaceId === req.workspaceId);
        if (!ws) throw new BotError("dsh/target-changed");
        return {
          host,
          switchRevision: 1,
          targetDigest: `dig_${req.hostId}_${ws.workspaceId}`,
          workspaceId: ws.workspaceId,
          workspaceName: ws.title,
          sessionId: null,
          sessionName: null,
        };
      }
      if (req.action === "send_to_session") {
        const allWs = workspacesByHost[req.hostId] ?? [];
        for (const ws of allWs) {
          const sess = (sessionsByWorkspace[ws.workspaceId] ?? []).find(s => s.sessionId === req.sessionId);
          if (sess) {
            return {
              host,
              switchRevision: 1,
              targetDigest: `dig_${req.hostId}_${sess.sessionId}`,
              workspaceId: ws.workspaceId,
              workspaceName: ws.title,
              sessionId: sess.sessionId,
              sessionName: sess.title,
            };
          }
        }
        throw new BotError("dsh/target-changed");
      }
      throw new BotError("dsh/target-changed");
    },
    async configCatalog(_session, args) {
      if (opts.bridgeConfigUnavailable) throw new BotError("capability/unavailable");
      const isContinue = args.target.mode === "continue";
      const selected = opts.unavailableDefault
        ? { provider: "deepseek", model: "removed-model", effortMode: "explicit", reasoningEffort: "high" }
        : isContinue
          ? { provider: "openai", model: "gpt-5.4", effortMode: "explicit", reasoningEffort: "medium" }
          : { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" };
      const hex = value => createHash("sha256").update(value).digest("hex");
      return {
        catalog: {
          catalogRevision: hex(`cat_${args.target.hostId}_${args.target.workspaceId}`),
          configRevision: hex(isContinue ? `cfg_sess_${args.target.sessionId}` : `cfg_host_${args.target.hostId}`),
          models: defaultModels,
          selected,
          origin: isContinue ? "session" : "host_default",
          partial: false,
          busy: false,
          expiresAt: nowMs + 600_000,
        },
        policyRevision: 1,
        grantEpoch: 1,
        switchRevision: 1,
      };
    },
    async configOpen(_session, args) {
      openCalls++;
      return {
        dispatchId: args.bound.dispatchId,
        workspaceId: args.bound.target.workspaceId,
        sessionId: `sess_created_${openCalls}`,
        boundConfigRevision: `cfg_created_${openCalls}`,
      };
    },
    async configSend(_session, args) {
      sendCalls++;
      sentPayloads.push(args);
      if (opts.sendThrowsUnknown) throw new BotError("dsh/result-unknown");
      return {
        dispatchId: args.bound.dispatchId,
        sessionId: args.sessionId,
        sendRequestId: args.bound.sendRequestId,
        applied: args.bound.choice,
      };
    },
    async configInspect(_session, _hostId, _route, args) {
      return {
        dispatchId: args.dispatchId,
        attemptId: args.attemptId,
        sendRequestId: args.sendRequestId,
        sessionId: args.sessionId ?? "sess_created_1",
        delivery: "accepted",
        executionEnded: false,
        sessionBusy: true,
        verification: "pending",
        observedAt: nowMs,
      };
    },
  };

  const session = makeSession(opts.sessionOverrides);
  const service = new DispatchConfigService({
    ledger,
    dsh,
    admission: {
      checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: nowMs + 9_000_000 } }),
      getBotConfig: () => ({ ownerAccountId: session.accountId }),
    },
    now: () => nowMs,
    readUserMessage: (_scope, _turnId, _msgId) => opts.userMessage ?? {
      text: "请新建会话，工作区 dsh-mobie-control，统计待开发需求",
      hasAttachments: false,
      isQuoteEnvelope: false,
      sourceKind: "user",
      revision: 1,
    },
    onDispatchPreview: notice => pushedPreviews.push(notice),
  });

  const actionTools = new ActionTools();
  const allowedHosts = new Set([HOST_MAC, HOST_DAISY]);
  const scopeKey = JSON.stringify([session.nodeId, session.accountId, session.botId, "cap"]);

  function buildTurnTools(turnId, userText, { hasAttachments = false } = {}) {
    const dshBundle = createDshDispatchTools({
      service: dsh,
      session,
      signal: new AbortController().signal,
      hosts: allowedHosts,
      presentDispatchSheet: choice =>
        service.presentVerified(session, { threadId: THREAD_ID }, turnId, `user:${turnId}`, choice, new AbortController().signal),
      ...(hasAttachments ? {} : { original: { ledger, turnId, text: userText } }),
      consumeApproval: () => {},
      onReceipt: () => {},
    });
    const fullTools = {
      ...dshBundle.tools,
      bot_history_search: { inputSchema: {}, execute: async () => ({ matches: [] }) },
      bot_computer_profile: { inputSchema: {}, execute: async () => ({ ok: true }) },
      bot_computer_exec: { inputSchema: {}, execute: async () => ({ ok: true }) },
    };
    const projected = actionTools.project(fullTools, userText, scopeKey, false, undefined, allowedHosts);
    return { fullTools, projected };
  }

  return {
    ledger,
    dsh,
    session,
    service,
    pushedPreviews,
    readLog,
    buildTurnTools,
    counts: () => ({ openCalls, sendCalls, sentPayloads }),
    advanceTime: ms => { nowMs += ms; },
  };
}

test("T01, T10, T11, T14: natural-language dispatch mounts ordinary DSH tools (never hijacked by personal queue), opens editable sheet, cancels cleanly, and confirms once", async t => {
  const h = makeEndToEndHarness(t);
  const turn1Text = "请新建会话，工作区 dsh-mobie-control，统计待开发需求";
  const { projected } = h.buildTurnTools("turn_1", turn1Text);

  // T14: dispatchConfig=true mounts ordinary bot_dsh_read & bot_dsh_dispatch, NOT legacy bot_dsh_personal, and NO bot_computer_exec!
  assert.ok(projected.tools.bot_dsh_read, "bot_dsh_read must be mounted");
  assert.ok(projected.tools.bot_dsh_dispatch, "bot_dsh_dispatch must be mounted");
  assert.equal(projected.tools.bot_dsh_personal, undefined, "legacy bot_dsh_personal must not hijack dispatchConfig V2");
  assert.equal(projected.tools.bot_computer_exec, undefined, "computer exec must NEVER mount on DSH dispatch turns");

  // Model inspects hosts, workspaces, and real model catalog
  const hostsRes = await projected.tools.bot_dsh_read.execute({ action: "list_hosts" });
  assert.equal(hostsRes.hosts.length, 2);
  const wsRes = await projected.tools.bot_dsh_read.execute({ action: "list_workspaces", hostId: HOST_MAC });
  assert.ok(wsRes.workspaces.some(w => w.title === "dsh-mobie-control"));
  const catRes = await projected.tools.bot_dsh_read.execute({ action: "get_model_catalog", hostId: HOST_MAC, workspaceId: WS_MAC });
  assert.equal(catRes.models.length, 3);

  // Model invokes bot_dsh_dispatch -> opens DispatchSheet cleanly (NON-error result!) without creating session yet
  const beforeRes = await projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "统计 dsh-mobie-control 项目的待开发需求，按模块分类输出清单和总数。",
    title: "统计待开发需求",
  });
  assert.equal(beforeRes.proceed, false);
  assert.equal(beforeRes.output.ok, true);
  assert.equal(beforeRes.output.opened, true);
  assert.equal(beforeRes.output.status, "awaiting_user_confirmation");
  assert.equal(beforeRes.output.error, undefined);
  assert.equal(h.pushedPreviews.length, 1);
  assert.equal(h.counts().openCalls, 0, "must not create session before user confirms");
  assert.equal(h.counts().sendCalls, 0, "must not send prompt before user confirms");

  // T10: User cancels -> zero sessions created, zero dispatches
  const firstPreviewId = h.pushedPreviews[0].previewId;
  const pv1 = await h.service.rpc(h.session, "bot/dispatch/preview", {
    schemaVersion: 1, threadId: THREAD_ID, previewId: firstPreviewId,
  }, new AbortController().signal);
  assert.equal(pv1.preview.ready, true);
  await h.service.rpc(h.session, "bot/dispatch/dismiss", {
    schemaVersion: 1, threadId: THREAD_ID, operationId: `op_${randomBytes(16).toString("base64url")}`, expectedRevision: pv1.preview.revision, previewId: firstPreviewId,
  }, new AbortController().signal);
  assert.equal(h.counts().openCalls, 0);
  assert.equal(h.counts().sendCalls, 0);

  // Re-open & T11: User confirms -> submits ONCE with exact card parameters
  await projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "统计 dsh-mobie-control 项目的待开发需求，按模块分类输出清单和总数。",
  });
  const pv2 = await h.service.rpc(h.session, "bot/dispatch/preview", {
    schemaVersion: 1, threadId: THREAD_ID, previewId: h.pushedPreviews[1].previewId,
  }, new AbortController().signal);
  const confirmed = await h.service.rpc(h.session, "bot/dispatch/confirm", {
    schemaVersion: 1,
    threadId: THREAD_ID,
    previewId: pv2.preview.previewId,
    confirmId: pv2.preview.confirmId,
    operationId: `op_${randomBytes(16).toString("base64url")}`,
    expectedRevision: pv2.preview.revision,
    bindingDigest: pv2.preview.bindingDigest,
    choice: pv2.preview.choice,
    scope: "session",
  }, new AbortController().signal);
  assert.equal(h.counts().openCalls, 1);
  assert.equal(h.counts().sendCalls, 1);
  assert.equal(confirmed.task.delivery, "accepted");
  assert.equal(confirmed.task.result, "running");
  assert.equal(h.counts().sentPayloads[0].text, "统计 dsh-mobie-control 项目的待开发需求，按模块分类输出清单和总数。");
});

test("T02, T03, T04, T05, T20: 5-turn incident replay & multi-turn natural-language follow-ups preserve full task context without ever calling computer exec", async t => {
  const h = makeEndToEndHarness(t);

  // T02: Natural language without explicit host/model
  assert.equal(turnIntent("帮我统计一下这个项目还有哪些需求没做"), "dispatch");

  // Turn 1 of 2026-12-24 incident
  const t1 = h.buildTurnTools("t_inc_1", "请新建会话，工作区 dsh-mobie-control，统计待开发需求");
  assert.ok(t1.projected.tools.bot_dsh_read);
  assert.ok(t1.projected.tools.bot_dsh_dispatch);
  assert.equal(t1.projected.tools.bot_computer_exec, undefined);

  // A screenshot and a question about approval cannot authorize a new dispatch.
  const t2 = h.buildTurnTools("t_inc_2", "这不是批准了吗", { hasAttachments: true });
  assert.ok(t2.projected.tools.bot_dsh_read);
  assert.equal(t2.projected.tools.bot_dsh_dispatch, undefined);

  // Turn 3 of incident: "那为什么刚才不行？在mac上派发" -> MUST recognize dispatch, mount DSH tools, and NEVER mount bot_computer_exec!
  assert.equal(turnIntent("那为什么刚才不行？在mac上派发"), "dispatch");
  const t3 = h.buildTurnTools("t_inc_3", "那为什么刚才不行？在mac上派发");
  assert.ok(t3.projected.tools.bot_dsh_read);
  assert.ok(t3.projected.tools.bot_dsh_dispatch);
  assert.equal(t3.projected.tools.bot_computer_exec, undefined, "Turn 3 must NEVER leak bot_computer_exec");

  // Even on Turn 3 (short follow-up text), compiled instruction preserves full original task!
  const res3 = await t3.projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "统计 dsh-mobie-control 项目还有哪些待开发需求",
    recommendedProvider: "anthropic",
    recommendedModel: "claude-sonnet-4",
    recommendedEffort: "high",
  });
  assert.equal(res3.output.ok, true);
  assert.equal(res3.output.selectedModel.model, "claude-sonnet-4");
  assert.equal(res3.output.selectedModel.reasoningEffort, "high");

  // Pending context summary is automatically available for Turn 4 / Turn 5 continuity!
  const ctxSummary = h.service.pendingContextSummary(h.session, { threadId: THREAD_ID });
  assert.ok(ctxSummary && ctxSummary.includes("dsh-mobie-control") && ctxSummary.includes("统计 dsh-mobie-control"));

  // Turn 5 of incident: "那你再派发一个" -> MUST recognize dispatch and mount DSH tools (previously dropped ALL DSH tools!)
  assert.equal(turnIntent("那你再派发一个"), "dispatch");
  const t5 = h.buildTurnTools("t_inc_5", "那你再派发一个");
  assert.ok(t5.projected.tools.bot_dsh_read);
  assert.ok(t5.projected.tools.bot_dsh_dispatch);
  assert.equal(t5.projected.tools.bot_computer_exec, undefined);

  // T04: Continue existing session by topic ("在之前讨论 Bot UI 的会话继续处理")
  assert.equal(turnIntent("在之前讨论 Bot UI 的会话继续处理"), "continue");
  const t4 = h.buildTurnTools("t_cont_4", "在之前讨论 Bot UI 的会话继续处理");
  const res4 = await t4.projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "send_to_session",
    hostId: HOST_MAC,
    sessionId: SESS_BOT_UI,
    instruction: "在之前讨论 Bot UI 的会话中继续完善派发配置卡片交互",
  });
  assert.equal(res4.output.ok, true);
  assert.equal(res4.output.mode, "continue");
  assert.equal(res4.output.sessionName, "讨论 Bot UI 与派发交互");
  // T23: Continue inherits existing session's model (gpt-5.4 medium)
  assert.equal(res4.output.selectedModel.model, "gpt-5.4");
  assert.equal(res4.output.selectedModel.reasoningEffort, "medium");
});

test("T05 & T09: explicit unsupported reasoning effort leaves preview not ready and disables confirm", async t => {
  const h = makeEndToEndHarness(t);
  const { projected } = h.buildTurnTools("turn_t09", "用 gpt-5.4 和极高思考强度派发任务");
  const res = await projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "执行代码检查",
    recommendedProvider: "openai",
    recommendedModel: "gpt-5.4",
    recommendedEffort: "max", // gpt-5.4 only supports low/medium
  });
  assert.equal(res.output.ok, true);
  assert.equal(res.output.ready, false);
  assert.equal(res.output.reasonCode, "effort_invalid");
});

test("T15 & T21: Bridge missing dispatch/config-v1 reports accurate gap, blocks dsh CLI bypass, while keeping normal Mac terminal commands allowed", async t => {
  const h = makeEndToEndHarness(t, { bridgeConfigUnavailable: true });
  const { projected } = h.buildTurnTools("turn_t15", "请新建会话，工作区 dsh-mobie-control，统计待开发需求");
  const res = await projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "统计待开发需求",
  });
  assert.equal(res.proceed, false);
  assert.equal(res.output.ok, false);
  assert.equal(res.output.code, "capability/unavailable");
  assert.match(res.output.error, /dispatch\/config-v1/);

  // Hard L0 runtime block on dsh CLI bypass via bot_computer_exec
  for (const bypass of [
    { bin: "/opt/homebrew/bin/dsh", args: ["headless", "--permission-mode", "read-only", "统计需求"] },
    { bin: "dsh", args: ["--profile", "headless", "task"] },
    { command: "dsh headless --permission-mode read-only '统计需求'" },
    { command: "cd /Volumes/EXT-1TB/agentPrograms/dsh-mobie-control && /opt/homebrew/bin/dsh web --help" },
  ]) {
    const check = evaluateComputerExecPrecheck(bypass);
    assert.equal(check.allowed, false, `expected dsh CLI bypass to be blocked: ${JSON.stringify(bypass)}`);
    assert.equal(check.rule, "dsh-cli-bypass");
  }

  // T21: Normal Mac terminal commands remain allowed and mount bot_computer_exec
  assert.equal(evaluateComputerExecPrecheck({ command: "ls -la ~/Desktop" }).allowed, true);
  assert.equal(evaluateComputerExecPrecheck({ bin: "git", args: ["status"] }).allowed, true);
  const termTurn = h.buildTurnTools("turn_t21", "在 Mac 终端执行命令 git status");
  assert.ok(termTurn.projected.tools.bot_computer_exec, "explicit Mac terminal command should keep bot_computer_exec");
});

test("T16: when host default model is unavailable, recommends a legal candidate with default_fallback reasonCode", async t => {
  const h = makeEndToEndHarness(t, { unavailableDefault: true });
  const { projected } = h.buildTurnTools("turn_t16", "请新建会话，工作区 dsh-mobie-control，统计待开发需求");
  const res = await projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "统计待开发需求",
  });
  assert.equal(res.output.ok, true);
  assert.equal(res.output.ready, true);
  assert.equal(res.output.reasonCode, "default_fallback");
  assert.equal(res.output.selectedModel.model, "deepseek-reasoner");
});

test("T17: '先讨论一下，不要执行' suppresses bot_dsh_dispatch at runtime so no card or dispatch can happen", async t => {
  const h = makeEndToEndHarness(t);
  for (const phrase of [
    "先讨论一下，不要执行",
    "先聊聊 dsh-mobie-control 的需求方案，暂不派发",
    "查 DSH 主机，不要派发",
  ]) {
    const { projected } = h.buildTurnTools("turn_t17", phrase);
    assert.equal(projected.tools.bot_dsh_dispatch, undefined, `must not mount bot_dsh_dispatch for: ${phrase}`);
    assert.equal(projected.tools.bot_dsh_stop, undefined, `must not mount bot_dsh_stop for: ${phrase}`);
  }
});

test("T22: when an earlier dispatch is unknown, requesting another dispatch surfaces existing_task instead of duplicating", async t => {
  const h = makeEndToEndHarness(t, { sendThrowsUnknown: true });
  const { projected } = h.buildTurnTools("turn_t22_1", "请新建会话，工作区 dsh-mobie-control，统计待开发需求");
  await projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "统计待开发需求",
  });
  const pv = await h.service.rpc(h.session, "bot/dispatch/preview", {
    schemaVersion: 1, threadId: THREAD_ID, previewId: h.pushedPreviews[0].previewId,
  }, new AbortController().signal);
  const confirmed = await h.service.rpc(h.session, "bot/dispatch/confirm", {
    schemaVersion: 1,
    threadId: THREAD_ID,
    previewId: pv.preview.previewId,
    confirmId: pv.preview.confirmId,
    operationId: `op_${randomBytes(16).toString("base64url")}`,
    expectedRevision: pv.preview.revision,
    bindingDigest: pv.preview.bindingDigest,
    choice: pv.preview.choice,
    scope: "session",
  }, new AbortController().signal);
  assert.equal(confirmed.task.delivery, "unknown");

  // User says "那你再派发一个" while earlier task is unknown -> MUST check original, NOT open a duplicate preview!
  const t2 = h.buildTurnTools("turn_t22_2", "那你再派发一个");
  const retryRes = await t2.projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "统计待开发需求",
  });
  assert.equal(retryRes.output.ok, false);
  assert.equal(retryRes.output.status, "existing_task_pending_verification");
  assert.equal(retryRes.output.dispatchId, confirmed.dispatchId);
  assert.equal(h.pushedPreviews.length, 1, "must NOT push a duplicate preview when prior task is unknown");
  assert.equal(BOT_DISPATCH_DISCLOSURE.includes("不改变电脑默认值"), true);
});

test("FULL E2E: real MastraEngine turn -> live tool mounting -> DispatchConfigService preview push during streaming -> PrivateDispatchController edit & confirm -> single Bridge open+send", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-full-e2e-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const h = makeEndToEndHarness(t);
  const NODE = h.session.nodeId;
  const MODEL = "mock/e2e-chat";
  const usage = { inputTokens: 10, outputTokens: 10, totalTokens: 20 };

  // Record exact tools exposed to the model on every step of the real MastraEngine turn.
  const observedToolSets = [];
  const stepPlans = [
    [["bot_dsh_read", { action: "list_hosts" }]],
    [["bot_dsh_read", { action: "list_workspaces", hostId: HOST_MAC }]],
    [["bot_dsh_read", { action: "get_model_catalog", hostId: HOST_MAC, workspaceId: WS_MAC }]],
    [["bot_dsh_dispatch", {
      action: "create_and_send",
      hostId: HOST_MAC,
      workspaceId: WS_MAC,
      instruction: "统计 dsh-mobie-control 项目所有待开发需求，按模块分类列出明细和总数。",
      recommendedProvider: "anthropic",
      recommendedModel: "claude-sonnet-4",
      recommendedEffort: "high",
    }]],
  ];
  const mockModel = {
    specificationVersion: "v2",
    provider: "mock",
    modelId: MODEL,
    supportedUrls: {},
    async doGenerate() {
      return { content: [{ type: "text", text: "ok" }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      observedToolSets.push((options.tools ?? []).map(tool => tool.name));
      const planned = stepPlans.shift() ?? [];
      const chunks = planned.length
        ? planned.map(([toolName, args], idx) => ({
            type: "tool-call",
            toolCallId: `call_e2e_${observedToolSets.length}_${idx}`,
            toolName,
            input: JSON.stringify(args),
            providerExecuted: false,
          }))
        : [
            { type: "text-start", id: "r" },
            { type: "text-delta", id: "r", delta: "已为你准备好 Mac mini / dsh-mobie-control 的派发配置卡，请确认或调整后派发。" },
            { type: "text-end", id: "r" },
          ];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const c of chunks) controller.enqueue(c);
            controller.enqueue({ type: "finish", finishReason: planned.length ? "tool-calls" : "stop", usage });
            controller.close();
          },
        }),
      };
    },
  };

  const config = validateBotRuntimeConfig({
    nodeId: NODE,
    platformId: "plat_e2e",
    platformOrigin: "https://platform.example.com",
    dataDir: dir,
    systemPrompt: "Cetus assistant",
    models: [{ id: MODEL }],
    providers: { mock: { providerId: "mock", api: "chat" } },
  });
  const opNow = Date.now();
  const personalOpId = `op_${randomBytes(16).toString("base64url")}`;
  h.ledger.beginPersonalOperation({
    schemaVersion: 1,
    platformId: "plat_e2e",
    nodeId: NODE,
    botId: h.session.botId,
    ownerAccountId: h.session.accountId,
    operationId: personalOpId,
    revision: 3,
    issuedAt: opNow,
    expiresAt: opNow + 60_000,
    change: { type: "upsert", displayName: "test", avatar: null },
  }, personalOpId);
  h.ledger.finishPersonalOperation({
    operationId: personalOpId,
    botId: h.session.botId,
    revision: 3,
    status: "applied",
    error: null,
    descriptor: {
      botId: h.session.botId,
      displayName: "test",
      description: "",
      avatar: null,
      status: "enabled",
      definitionRevision: 3,
      allowedModels: [],
      capabilityPacks: ["core"],
    },
  });
  h.ledger.setGrantStatus(h.session.botId, h.session.accountId, "enabled", 1);
  h.ledger.setDshDispatchEnabled(h.session.botId, h.session.accountId, true);
  h.dsh.turnGrant = () => ({ revision: 1, hosts: [{ hostId: HOST_MAC, grantEpoch: 1 }, { hostId: HOST_DAISY, grantEpoch: 1 }] });

  const engine = new MastraEngine({
    config,
    ledger: h.ledger,
    dshDispatch: h.dsh,
    modelResolver: () => mockModel,
    schedulerTickIntervalMs: 50,
  });
  await engine.start();
  t.after(async () => { await engine.stop(); });

  // Wire PrivateDispatchController directly to DispatchConfigService RPCs (simulating real /bot/v1 client)
  const mem = new Map();
  const requests = new PrivateRequests({
    async get(k) { return mem.has(k) ? mem.get(k) : null; },
    async set(k, v) { mem.set(k, v); },
    async delete(k) { mem.delete(k); },
  });
  const clientConn = {
    context: {
      ...h.session.context,
      threadId: THREAD_ID,
      threadsSummary: { activeThreadId: THREAD_ID, totalCount: 1 },
      privateRecords: true,
      privateApproval: true,
      replyActions: true,
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    },
    isOpen: () => true,
    rpc: (method, args) => h.service.rpc(h.session, method, args, new AbortController().signal),
  };
  const clientCtrl = new PrivateDispatchController({
    requests,
    getConnection: () => clientConn,
    getOwnerKeys: () => ({ scope: "a".repeat(64), login: "b".repeat(64) }),
    getTopic: () => ({ threadId: THREAD_ID }),
    now: () => 1_000_000,
  });

  // Stream a real natural-language turn through MastraEngine
  const turnId = `turn_e2e_${randomBytes(6).toString("hex")}`;
  const events = [];
  for await (const ev of engine.sendTurnStream({
    scope: {
      nodeId: NODE,
      botId: h.session.botId,
      accountId: h.session.accountId,
      threadId: THREAD_ID,
      botGrantEpoch: 1,
      personalDefinitionRevision: 3,
      accountPolicyRevision: 1,
      allowedModels: [MODEL],
      defaultModel: MODEL,
      permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true, computer: false },
      capabilityPacks: ["core"],
      quotas: { maxDailyTokens: 100_000, maxDailyTurns: 50, maxDailySearches: 0, maxDailyBrowserPages: 0, maxBrowserMinutesPerTurn: 0, maxActiveSchedules: 0, minScheduleIntervalSec: 60 },
    },
    dshSession: h.session,
    presentDispatchSheet: choice =>
      h.service.presentVerified(h.session, { threadId: THREAD_ID }, turnId, `user:${turnId}`, choice, new AbortController().signal),
    privateRecords: true,
    turnId,
    requestId: `req_e2e_${randomBytes(6).toString("hex")}`,
    threadId: THREAD_ID,
    text: "请新建会话，工作区 dsh-mobie-control，统计待开发需求",
    signal: new AbortController().signal,
  })) {
    events.push(ev);
    // Simulate real-time preview push arriving mid-stream (before terminal event!)
    if (h.pushedPreviews.length === 1 && !clientCtrl.getSnapshot().sheet.open) {
      const notice = h.pushedPreviews[0];
      await clientCtrl.openFromActionResult({
        originRef: notice.originRef,
        originRevision: notice.originRevision,
        previewId: notice.previewId,
      });
    }
  }

  // 1. Real MastraEngine mounted bot_dsh_read & bot_dsh_dispatch (and NO legacy personal / computer tools)
  assert.ok(observedToolSets.length >= 4);
  assert.ok(observedToolSets[0].includes("bot_dsh_read"));
  assert.ok(observedToolSets[0].includes("bot_dsh_dispatch"));
  assert.equal(observedToolSets[0].includes("bot_dsh_personal"), false);
  assert.equal(observedToolSets[0].includes("bot_computer_exec"), false);

  // 2. bot_dsh_dispatch emitted non-error tool_progress ("completed", summary "已准备派发配置，等待确认")
  const dispatchProgress = events.filter(e => e.type === "tool_progress" && e.toolName === "bot_dsh_dispatch");
  assert.ok(dispatchProgress.some(e => e.phase === "completed" && e.summary === "已准备派发配置，等待确认"));
  assert.equal(dispatchProgress.some(e => e.phase === "failed"), false);

  // 3. Sheet opened automatically with recommended model & effort, ZERO Bridge writes before user confirms
  const sheet = clientCtrl.getSnapshot().sheet;
  assert.equal(sheet.open, true);
  assert.equal(sheet.error, undefined);
  assert.equal(sheet.preview?.hostName, "Mac mini");
  assert.equal(sheet.preview?.workspaceName, "dsh-mobie-control");
  assert.equal(sheet.preview?.choice?.model, "claude-sonnet-4");
  assert.equal(sheet.preview?.choice?.reasoningEffort, "high");
  assert.equal(h.counts().openCalls, 0);
  assert.equal(h.counts().sendCalls, 0);

  // 4. User adjusts model to DeepSeek Reasoner (explicit medium) right inside the sheet, then confirms ONCE
  const deepseekModel = sheet.preview.catalog.models.find(m => m.model === "deepseek-reasoner");
  await clientCtrl.reviseModel(deepseekModel, {
    provider: "deepseek",
    model: "deepseek-reasoner",
    effortMode: "explicit",
    reasoningEffort: "medium",
  });
  const task = await clientCtrl.confirm();
  assert.ok(task);
  assert.equal(h.counts().openCalls, 1);
  assert.equal(h.counts().sendCalls, 1);
  assert.equal(h.counts().sentPayloads[0].bound.choice.model, "deepseek-reasoner");
  assert.equal(h.counts().sentPayloads[0].bound.choice.reasoningEffort, "medium");
  assert.equal(h.counts().sentPayloads[0].text, "统计 dsh-mobie-control 项目所有待开发需求，按模块分类列出明细和总数。");
  assert.equal(clientCtrl.getSnapshot().sheet.open, false);
});

test("Real-device regression: slash/at model IDs (magpie/auto/gpt-6.2-sol), mismatched host vs node policyRevision (2868 vs 52), and short read-lease TTL all confirm cleanly", async t => {
  const slashCatalog = {
    catalogRevision: "b".repeat(64),
    configRevision: "c".repeat(64),
    models: [
      {
        provider: "magpie",
        model: "auto/gpt-6.2-sol",
        name: "GPT-6.2 Sol · routing group",
        efforts: ["low", "medium", "high", "xhigh", "max"],
        defaultEffort: "high",
        effortSupport: "selectable",
      },
      {
        provider: "magpie-responses",
        model: "grok/grok-4.7@500k",
        name: "Grok 4.7 @ 500k · Grok",
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
        effortSupport: "selectable",
      },
      {
        provider: "magpie",
        model: "workbuddy/deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash · WorkBuddy",
        efforts: ["off", "low", "high", "max"],
        defaultEffort: "high",
        effortSupport: "selectable",
      },
    ],
    selected: {
      provider: "magpie",
      model: "auto/gpt-6.2-sol",
      effortMode: "default",
      effectiveDefault: "high",
    },
    origin: "host_default",
    partial: false,
    busy: false,
    // Simulate legacy Bridge returning a 20s read-lease expiry relative to test clock (nowMs = 1_000_000)
    expiresAt: 1_000_000 + 20_000,
  };
  const h = makeEndToEndHarness(t);
  // Simulate production divergence: host config lease has policyRevision=2868 while bot node has policyRevision=1
  // and Bridge returns Magpie models with `/` and `@` in their model IDs plus a short 20s read-lease expiresAt.
  h.dsh.configCatalog = async () => ({
    catalog: slashCatalog,
    policyRevision: 2868,
    grantEpoch: 1,
    switchRevision: 1,
  });

  const { projected } = h.buildTurnTools("turn_real_reg", "请新建会话，工作区 dsh-mobie-control，用 GPT-6.2 Sol 统计待开发需求");
  const openRes = await projected.tools.bot_dsh_dispatch.beforeApproval({
    action: "create_and_send",
    hostId: HOST_MAC,
    workspaceId: WS_MAC,
    instruction: "只读盘点 dsh-mobie-control 待开发需求",
    recommendedProvider: "magpie",
    recommendedModel: "auto/gpt-6.2-sol",
    recommendedEffort: "high",
  });
  assert.equal(openRes.output.ok, true);
  assert.equal(openRes.output.opened, true);
  const pv = await h.service.rpc(h.session, "bot/dispatch/preview", {
    schemaVersion: 1, threadId: THREAD_ID, previewId: h.pushedPreviews[0].previewId,
  });
  // Preview must NOT be truncated to 20s read-lease expiry
  assert.ok(pv.preview.expiresAt > slashCatalog.expiresAt + 60_000, "preview TTL must not clamp to 20s Bridge read-lease");
  assert.equal(pv.preview.catalog.models.length, 3);
  assert.equal(pv.preview.choice.model, "auto/gpt-6.2-sol");

  // Confirm must SUCCEED with zero `policy changed since preview` error!
  const confirmed = await h.service.rpc(h.session, "bot/dispatch/confirm", {
    schemaVersion: 1,
    threadId: THREAD_ID,
    previewId: pv.preview.previewId,
    confirmId: pv.preview.confirmId,
    operationId: `op_${randomBytes(16).toString("base64url")}`,
    expectedRevision: pv.preview.revision,
    bindingDigest: pv.preview.bindingDigest,
    choice: pv.preview.choice,
    scope: "session",
  });
  assert.equal(confirmed.task.delivery, "accepted");
  assert.equal(h.counts().sendCalls, 1);
  assert.equal(h.counts().sentPayloads[0].bound.choice.model, "auto/gpt-6.2-sol");
});
