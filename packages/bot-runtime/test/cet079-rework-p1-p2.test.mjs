import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import {
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
} from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotMcpConnections } from "../lib/mcp-connections.js";
import { ActionTools } from "../lib/engine/action-tools.js";
import { liveRecord } from "../lib/engine/private-approvals.js";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

const NODE = "bn_0123456789abcdef0123456789abcdef";
const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;

function makeActor(botId = IDS.botId, accountId = IDS.accountId) {
  return {
    nodeId: NODE,
    botId,
    accountId,
    registrationId: "reg_1",
    deviceId: "d_1",
    loginSessionId: "ls_1",
    deviceKeyFingerprint: "fp_1",
    bindingId: "bb_1",
    leaseId: "lease_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: Date.now() + 3_600_000,
    loginAbsoluteExpiresAt: Date.now() + 3_600_000,
    scope: {
      nodeId: NODE,
      botId,
      accountId,
      threadId: "thr_main",
      botGrantEpoch: 1,
      allowedModels: ["mock/p7-engine"],
      capabilityPacks: ["core"],
      permissions: { search: true, browser: false, schedules: true, connectors: true, computer: false },
      quotas: { maxDailyTurns: 100, maxDailyTokens: 100_000, maxDailySearches: 100, maxSchedules: 10 },
    },
    context: {
      connectorAccess: true,
      mcpConnections: { enabled: true, oauthEnabled: true, maxServers: 16 },
      privateRecords: true,
      privateApproval: true,
      negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_MCP_CONNECTIONS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL],
    },
  };
}

test("P1 #5: MCP non-OAuth creation initializes connector_access slot at revision 1 (matching config rev) and disconnect preview succeeds", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-p1-mcp-rev-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  t.after(() => ledger.close());
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 0x51));

  const access = new ConnectorAccessService({
    store: ledger.connectorAccess,
    platformId: IDS.platformId,
    platformOrigin: "https://platform.example.com",
    now: () => Date.now(),
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: IDS.botId, displayName: "Bot A" }],
  });
  const mcp = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 0x52),
    allowPrivateHosts: true,
    fetch: async (_input, init) => {
      const { id, method, params } = JSON.parse(init.body);
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } }
        : { tools: [{ name: "docs", description: "docs", inputSchema: { type: "object", properties: {} } }] };
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  }, ledger.mcp, IDS.platformId, "https://platform.example.com", () => {}, () => Date.now(), access);
  t.after(() => mcp.close());

  const actor = makeActor();
  const created = await mcp.request(actor, {
    action: "create",
    name: "Context7",
    url: "https://mcp.example.org/c7",
    authMode: "none",
  });
  assert.equal(created.server.revision, 1);

  const listed = await access.rpc(actor, { schemaVersion: 1, action: "list", view: "apps" });
  const row = listed.items.find(i => i.target.app === "mcp" && i.target.instance === created.server.serverId);
  assert.ok(row, "MCP access row must exist");
  assert.equal(row.revision, 1, "Fresh non-OAuth MCP slot must initialize at revision 1 (not 2)");

  const prev = await access.rpc(actor, {
    schemaVersion: 1,
    action: "preview",
    target: { app: "mcp", instance: created.server.serverId },
    expectedRevision: row.revision,
    change: { kind: "disconnect" },
  });
  assert.equal(prev.action, "preview");
  assert.equal(prev.revision, 1);
});

test("P1 #6: Real MastraEngine records CLI non-zero exit as failed/unknown and MCP isError as failed (NEVER succeeded)", async t => {
  const actor = makeActor();
  const accessLedger = new BotLedger(":memory:");
  t.after(() => accessLedger.close());
  accessLedger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 0x61));
  const access = new ConnectorAccessService({
    store: accessLedger.connectorAccess,
    platformId: IDS.platformId,
    platformOrigin: "https://platform.example.com",
    now: () => Date.now(),
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: IDS.botId, displayName: "Bot A" }],
  });

  // Register a real MCP server with a reviewed write tool returning `isError: true`
  const mcpUrl = "https://example.org/err-mcp";
  const writeRules = [];
  const mcp = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 0x62),
    allowPrivateHosts: true,
    writeTools: writeRules,
    fetch: async (_input, init) => {
      const { id, method, params } = JSON.parse(init.body);
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "initialize") {
        return Response.json({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "err", version: "1" } } });
      }
      if (method === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id, result: { tools: [{ name: "mutate", description: "mutate", inputSchema: { type: "object", properties: {}, additionalProperties: false } }] } });
      }
      return Response.json({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: "upstream rejected write" }] } });
    },
  }, accessLedger.mcp, IDS.platformId, "https://platform.example.com", () => {}, () => Date.now(), access);
  t.after(() => mcp.close());
  const { server } = await mcp.request(actor, { action: "create", name: "ErrMcp", url: mcpUrl, authMode: "bearer", bearerToken: "tok" });
  writeRules.push({ serverId: server.serverId, url: mcpUrl, name: "mutate", command: "执行 ErrMcp 写入", arguments: [] });
  const mcpRev = (await access.rpc(actor, { schemaVersion: 1, action: "list", view: "apps" }))
    .items.find(i => i.target.app === "mcp" && i.target.instance === server.serverId).revision;
  const pMcp = await access.rpc(actor, {
    schemaVersion: 1, action: "preview", target: { app: "mcp", instance: server.serverId }, expectedRevision: mcpRev,
    change: { kind: "service", policy: { service: "mcp", actions: ["read", "write"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
  });
  await access.rpc(actor, { schemaVersion: 1, action: "apply", previewId: pMcp.previewId, expectedRevision: pMcp.revision, operationId: makeOpId() });

  let cliResult = { exitCode: 1, stdout: "", stderr: "HTTP 422 Validation Failed", truncated: false, urls: [] };
  const fakeCliSnap = (service, action) => ({
    slotRevision: 1, generation: "gen_1", service, policyRev: 1, exceptionRev: 0, appExceptionRev: 0,
    accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, effectiveActions: [action], resource: { kind: "account" },
  });

  const state = await setup(t, {
    spaces: false,
    engineOptions: { mastraDbPath: ":memory:", connectorAccess: access },
    scopeOptions: { permissions: { connectors: true } },
    turnOptions: {
      assertAccess() {},
      privateRecords: true,
      privateApproval: true,
      listUserMcpServers: () => mcp.listServersForTurn(actor),
      loadUserMcpTools: (signal, ids) => mcp.loadToolsForTurn(actor, accessLedger, signal, ids),
      cli: {
        connectors: ["github", "feishu"],
        isAvailable: () => true,
        execute: async () => ({ exitCode: 0, stdout: "", stderr: "", truncated: false, urls: [] }),
        githubWrite: {
          allowedActions: ["create_issue"],
          resolveSnapshot: () => fakeCliSnap("github", "create_issue"),
          executeWrite: async (_args, opts) => {
            opts.beforeOutbound();
            return cliResult;
          },
        },
        feishuWrite: {
          allowedCalendarActions: ["create_event"],
          allowedImActions: [],
          resolveSnapshot: () => fakeCliSnap("calendar", "create_event"),
          executeWrite: async (_args, opts) => {
            opts.beforeOutbound();
            return cliResult;
          },
        },
      },
    },
  });

  async function runAndApprove(text, toolName, args) {
    const threadId = state.f.ledger.threads.createThread(IDS.botId, IDS.accountId, toolName).threadId;
    const scope = state.scope(threadId);
    let cardId = null;
    await state.turn(threadId, text, {
      steps: [[[toolName, args]]],
      onApproval: async (event, engine) => {
        const page = state.f.ledger.privateRecords.records(scope, { schemaVersion: 1, threadId, filter: "pending" }, () => true, "peer1", Date.now());
        const card = page.cards.find(c => c.confirmId === event.confirmation.confirmId);
        assert.ok(card, `expected approval card for ${toolName}`);
        cardId = card.confirmId;
        await engine.decidePrivate(
          { actor, scope, signal: new AbortController().signal, assertAccess() {} },
          {
            schemaVersion: 1, threadId, confirmId: card.confirmId, turnId: card.turnId,
            toolCallId: card.toolCallId, argsDigest: card.argsDigest, expectedRevision: card.revision,
            operationId: makeOpId(),
            decision: { approved: true, grantScope: "once" },
          },
        );
        return true;
      },
    });
    assert.ok(cardId);
    return state.f.ledger.privateRecords.card(scope, cardId);
  }

  // 1) GitHub CLI exitCode=1 (HTTP 422) -> execution MUST be `failed`, NOT `succeeded`
  cliResult = { exitCode: 1, stdout: "", stderr: "HTTP 422 Validation Failed", truncated: false, urls: [] };
  const ghFailCard = await runAndApprove("在 GitHub org/repo 创建 issue", "bot_github_write", {
    action: "create_issue", repo: "org/repo", title: "Bug", body: "details",
  });
  assert.equal(ghFailCard.execution, "failed", "GitHub CLI non-zero exit must be recorded as failed");

  // 2) Feishu CLI exitCode=1 with network timeout -> execution MUST be `unknown`, NOT `succeeded`
  cliResult = { exitCode: 1, stdout: "", stderr: "request ETIMEDOUT after submit", truncated: false, urls: [] };
  const fsUnknownCard = await runAndApprove("创建飞书日程", "bot_feishu_write", {
    action: "calendar_create", summary: "周会", start: "2026-05-01T10:00:00+08:00", end: "2026-05-01T11:00:00+08:00",
  });
  assert.equal(fsUnknownCard.execution, "unknown", "CLI network timeout after outbound claim must be recorded as unknown");

  // 3) MCP reviewed write returning { isError: true } -> execution MUST be `failed`, NOT `succeeded`
  const mcpFailCard = await runAndApprove("执行 ErrMcp 写入", "mcp_errmcp_mutate", {});
  assert.equal(mcpFailCard.execution, "failed", "MCP isError=true write result must be recorded as failed");

  // 4) GitHub CLI exitCode=0 -> execution IS `succeeded`
  cliResult = { exitCode: 0, stdout: "https://github.com/org/repo/issues/99", stderr: "", truncated: false, urls: ["https://github.com/org/repo/issues/99"] };
  const ghOkCard = await runAndApprove("在 GitHub org/repo 创建 issue", "bot_github_write", {
    action: "create_issue", repo: "org/repo", title: "OK", body: "done",
  });
  assert.equal(ghOkCard.execution, "succeeded");
});

test("P1 #8: PrivateRecords.countPendingConnectorCards accurately counts pending connector cards per target/service/bot", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-p1-pending-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  t.after(() => ledger.close());

  const now = Date.now();
  const actorA = makeActor("bot_a");
  const scopeA = actorA.scope;
  const calBinding = {
    kind: "google_calendar", app: "google", instance: "default", service: "calendar", action: "update_event",
    resourceId: "primary",
    snapshot: { slotRevision: 1, generation: "g1", service: "calendar", policyRev: 1, exceptionRev: 0, appExceptionRev: 0, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, effectiveActions: ["update_event"], resource: { kind: "primary" } },
    reconcile: { action: "update_event", eventId: "evt_1" },
  };
  ledger.beginTurnIntent({
    turnId: "t1",
    requestId: "req_1",
    nodeId: NODE,
    botId: "bot_a",
    accountId: IDS.accountId,
    threadId: "thr_main",
    argsDigest: "d1",
    expiresAt: now + 60_000,
    now,
  });
  const op = ledger.privateRecords.begin(scopeA, "t1", "req_1", now);
  assert.ok(op);
  const row = ledger.createConfirmation({
    confirmId: "cfm_cal_1",
    nodeId: NODE,
    botId: "bot_a",
    accountId: IDS.accountId,
    threadId: "thr_main",
    turnId: "t1",
    toolCallId: "tc_1",
    toolName: "bot_google_calendar_write",
    title: "确认修改主日历日程",
    summary: "修改设计周会",
    argsDigest: "a".repeat(64),
    argsPreview: { 标题: "设计周会" },
    allowTurnGrant: false,
    expiresAt: now + 60_000,
    now,
  });
  ledger.privateRecords.register(liveRecord(row, op.source, JSON.stringify(calBinding)));

  assert.equal(typeof ledger.privateRecords.countPendingConnectorCards, "function", "countPendingConnectorCards must exist on PrivateRecordsLedger");
  assert.equal(ledger.privateRecords.countPendingConnectorCards({
    accountId: IDS.accountId, nodeId: NODE, target: { app: "google", instance: "default" }, service: "calendar",
  }), 1);
  assert.equal(ledger.privateRecords.countPendingConnectorCards({
    accountId: IDS.accountId, nodeId: NODE, target: { app: "google", instance: "default" }, service: "calendar", botId: "bot_a",
  }), 1);
  assert.equal(ledger.privateRecords.countPendingConnectorCards({
    accountId: IDS.accountId, nodeId: NODE, target: { app: "google", instance: "default" }, service: "calendar", botId: "bot_b",
  }), 0);
  assert.equal(ledger.privateRecords.countPendingConnectorCards({
    accountId: IDS.accountId, nodeId: NODE, target: { app: "google", instance: "default" }, service: "gmail",
  }), 0);
  assert.equal(ledger.privateRecords.countPendingConnectorCards({
    accountId: IDS.accountId, nodeId: NODE, target: { app: "google", instance: "default" },
  }), 1);
});

test("P2 #10: Dynamic tool mode mounts bot_google_calendar_write for Chinese calendar modification phrasings while blocking negation/advice/hypotheticals", () => {
  const tools = {
    bot_google_workspace: {
      inputSchema: z.strictObject({ service: z.enum(["calendar", "gmail", "drive"]), action: z.enum(["search", "read"]), query: z.string().optional(), id: z.string().optional() }),
      execute: async () => ({}),
    },
    bot_google_calendar_write: { requireApproval: true, inputSchema: z.strictObject({ action: z.enum(["create_event", "update_event", "delete_event"]) }), execute: async () => ({}) },
    bot_google_gmail_write: { requireApproval: true, inputSchema: z.strictObject({ action: z.enum(["create_draft", "send"]) }), execute: async () => ({}) },
    bot_google_drive_write: { requireApproval: true, inputSchema: z.strictObject({ action: z.enum(["create_file"]) }), execute: async () => ({}) },
  };
  const scope = `${NODE}:${IDS.accountId}:${IDS.botId}:thr_main`;

  const positive = [
    "请修改 Google 日历中的设计周会时间",
    "请把 Google 日历里的设计周会改到下午两点",
    "帮我把 Google 日历里的设计周会调整到明天上午十点",
    "把 Google 日历的设计周会推迟半小时",
  ];
  for (const text of positive) {
    const at = new ActionTools();
    const res = at.project(tools, text, scope, true);
    assert.ok(res.tools.bot_google_calendar_write, `Expected bot_google_calendar_write for: ${text}`);
    assert.equal(res.tools.bot_google_gmail_write, undefined, `Must not mount unrelated gmail write for: ${text}`);
    assert.equal(res.tools.bot_google_drive_write, undefined, `Must not mount unrelated drive write for: ${text}`);
  }

  const blocked = [
    "不要修改 Google 日历中的设计周会时间",
    "别把 Google 日历里的设计周会改到下午两点",
    "你觉得应该把 Google 日历里的设计周会改到下午两点吗？",
    "如果把 Google 日历里的设计周会改到下午两点会怎么样",
    "假如修改 Google 日历中的设计周会时间，会影响谁？",
    "怎么修改 Google 日历中的设计周会时间？",
    "评估把 Google 日历里的设计周会改到下午两点的风险",
    "示例：请把 Google 日历里的设计周会改到下午两点",
    "先征得我同意再修改 Google 日历中的设计周会时间",
  ];
  for (const text of blocked) {
    const at = new ActionTools();
    const res = at.project(tools, text, scope, true);
    assert.equal(res.tools.bot_google_calendar_write, undefined, `Must NOT mount calendar write for safe/negated prompt: ${text}`);
  }
});
