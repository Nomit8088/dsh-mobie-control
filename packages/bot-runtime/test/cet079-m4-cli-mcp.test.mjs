import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BOT_CAP_CONNECTOR_ACCESS } from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { classifyCliCommand } from "../lib/cli-connections.js";
import { createFeishuWriteTool, createGitHubWriteTool } from "../lib/capabilities/cli.js";
import { isCet079ConnectorWriteTool } from "../lib/capabilities/google-writes.js";

test("X04: CLI command classification blocks gh api/workflow, Feishu --as switching, and WeCom writes; enforces repo constraint and approval writes", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-m4-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = () => 1_700_000_000_000;
  const ledger = new BotLedger(join(dir, "bot.sqlite"));
  t.after(() => ledger.close());

  // 1) GitHub templates
  assert.deepEqual(classifyCliCommand("github", ["issue", "list", "--repo", "acme/app"]), {
    service: "github", action: "list", readOnly: true, resourceId: "acme/app",
  });
  assert.deepEqual(classifyCliCommand("github", ["issue", "create", "--repo", "acme/app", "--title", "Bug"]), {
    service: "github", action: "create_issue", readOnly: false, resourceId: "acme/app",
  });
  assert.throws(() => classifyCliCommand("github", ["api", "repos/acme/app/issues"]), { code: "capability/forbidden" });
  assert.throws(() => classifyCliCommand("github", ["workflow", "run", "deploy.yml"]), { code: "capability/forbidden" });
  assert.throws(() => classifyCliCommand("github", ["repo", "clone", "acme/app"]), { code: "capability/forbidden" });

  // 2) Feishu templates & identity switch block
  assert.deepEqual(classifyCliCommand("feishu", ["calendar", "+agenda", "--as", "user"]), {
    service: "calendar", action: "read", readOnly: true,
  });
  assert.deepEqual(classifyCliCommand("feishu", ["drive", "+search", "--query", "spec", "--as=user"]), {
    service: "drive", action: "search", readOnly: true,
  });
  assert.throws(
    () => classifyCliCommand("feishu", ["calendar", "+agenda", "--as", "bot"]),
    { code: "capability/forbidden" },
  );
  assert.throws(
    () => classifyCliCommand("feishu", ["im", "+send", "--as=tenant", "--receive-id", "ou_1", "--text", "hi"]),
    { code: "capability/forbidden" },
  );

  // 3) WeCom controlled read-only; all writes disabled!
  assert.deepEqual(classifyCliCommand("wecom", ["doc", "search", "--json", '{"keywords":["test"]}']), {
    service: "doc", action: "search", readOnly: true,
  });
  assert.throws(
    () => classifyCliCommand("wecom", ["message", "send", "--json", "{}"]),
    { code: "capability/forbidden" },
  );

  // 4) bot_github_write & bot_feishu_write require approval preview + atomic claimOutbound!
  assert.equal(isCet079ConnectorWriteTool("bot_github_write"), true);
  assert.equal(isCet079ConnectorWriteTool("bot_feishu_write"), true);
  assert.equal(isCet079ConnectorWriteTool("mcp_notes_create_issue"), true);

  const scope = {
    nodeId: "bn_1", botId: "bot_a", accountId: "acc_1", threadId: "thr_1", botGrantEpoch: 1,
    allowedModels: ["gpt-5"], capabilityPacks: [],
    permissions: { search: true, browser: false, schedules: true, connectors: true, computer: false },
    quotas: { maxDailyTurns: 100, maxDailyTokens: 100000, maxDailySearches: 100, maxSchedules: 10 },
  };
  const fakeSnap = {
    slotRevision: 1, generation: "gen_1", service: "github",
    policyRev: 1, exceptionRev: 0, appExceptionRev: 0,
    accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
    effectiveActions: ["list", "view", "create_issue"],
    resource: { kind: "selected", ids: ["acme/allowed"] },
  };
  const signal = new AbortController().signal;
  let ghClaimed = 0;
  let ghArgsRan = null;
  const ghWrite = createGitHubWriteTool({
    scope, ledger, signal, now,
    githubWrite: {
      allowedActions: ["create_issue"],
      resolveSnapshot: (_action, repo) => {
        if (repo !== "acme/allowed") throw new Error("repo denied");
        return fakeSnap;
      },
      executeWrite: async (args, opts) => {
        opts.beforeOutbound();
        ghArgsRan = args;
        return { exitCode: 0, stdout: "https://github.com/acme/allowed/issues/42", stderr: "", truncated: false, urls: ["https://github.com/acme/allowed/issues/42"] };
      },
    },
  });
  await assert.rejects(
    ghWrite.prepareConnectorApproval({ action: "create_issue", repo: "acme/forbidden", title: "X", body: "Y" }, "c1"),
    /repo denied/,
  );
  const ghPrep = await ghWrite.prepareConnectorApproval({ action: "create_issue", repo: "acme/allowed", title: "Fix bug", body: "Details" }, "c2");
  assert.equal(ghPrep.binding.repo, "acme/allowed");
  const ghRes = await ghWrite.execute({ action: "create_issue", repo: "acme/allowed", title: "Fix bug", body: "Details" }, {
    agent: { toolCallId: "c2" },
    claimOutbound: () => { ghClaimed++; },
  });
  assert.equal(ghRes.ok, true);
  assert.equal(ghClaimed, 1);
  assert.deepEqual(ghArgsRan, ["issue", "create", "--repo", "acme/allowed", "--title", "Fix bug", "--body", "Details"]);

  let fsClaimed = 0;
  let fsArgsRan = null;
  const fsWrite = createFeishuWriteTool({
    scope, ledger, signal, now,
    feishuWrite: {
      allowedCalendarActions: ["create_event"],
      allowedImActions: [],
      resolveSnapshot: () => ({ ...fakeSnap, service: "calendar", resource: { kind: "primary" } }),
      executeWrite: async (args, opts) => {
        opts.beforeOutbound();
        fsArgsRan = args;
        return { exitCode: 0, stdout: '{"event_id":"ev_1"}', stderr: "", truncated: false, urls: [] };
      },
    },
  });
  // im_send not granted -> rejected before approval!
  await assert.rejects(
    fsWrite.prepareConnectorApproval({ action: "im_send", receiveId: "ou_1", text: "hi" }, "f_deny"),
    /不完整|超出/,
  );
  const fsPrep = await fsWrite.prepareConnectorApproval({ action: "calendar_create", summary: "评审", start: "2026-05-01T10:00:00+08:00", end: "2026-05-01T11:00:00+08:00" }, "f_ok");
  assert.equal(fsPrep.preview["身份"], "本人 (--as user)");
  const fsRes = await fsWrite.execute({ action: "calendar_create", summary: "评审", start: "2026-05-01T10:00:00+08:00", end: "2026-05-01T11:00:00+08:00" }, {
    agent: { toolCallId: "f_ok" },
    claimOutbound: () => { fsClaimed++; },
  });
  assert.equal(fsRes.ok, true);
  assert.equal(fsClaimed, 1);
  assert.ok(fsArgsRan.includes("--as") && fsArgsRan[fsArgsRan.indexOf("--as") + 1] === "user");
});

test("X05: Remote MCP config mutation rotates generation via handleConfigMutation and invalidates old snapshots", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-m4-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = () => 1_700_000_000_000;
  const ledger = new BotLedger(join(dir, "bot.sqlite"));
  ledger.connectorAccess.setEncryptionKey(randomBytes(32));
  t.after(() => ledger.close());

  let ruleVer = "rule-v1";
  const target = { app: "mcp", instance: `mcp_${"A".repeat(22)}` };
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: "p1", platformOrigin: "https://cetus.example", now,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: "bot_a", displayName: "Bot A" }],
  });
  access.registerAdapter({
    app: "mcp",
    listTargets: () => [target],
    getSlotStatus: () => ({
      target, configured: true, connection: "connected", instanceLabel: "Notes MCP",
      upstream: { state: "verified", labels: ["MCP bearer"] },
      grantedActionsByService: new Map([["mcp", new Set(["read", "write"])]]),
      ruleVersion: ruleVer,
    }),
    checkAuthRequirement: () => ({ requiresAuth: false, upstreamAdded: [] }),
    disconnectSlot: () => {},
  });

  const session = {
    nodeId: "bn_1", botId: "bot_a", accountId: "acc_1",
    registrationId: "reg_1", deviceId: "d_1", loginSessionId: "ls_1",
    deviceKeyFingerprint: "fp_1", bindingId: "bb_1", leaseId: "lease_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 1_700_100_000_000, loginAbsoluteExpiresAt: 1_700_100_000_000,
    scope: {
      nodeId: "bn_1", botId: "bot_a", accountId: "acc_1", threadId: "thr_1", botGrantEpoch: 1,
      permissions: { search: true, browser: false, schedules: true, connectors: true, computer: false },
    },
    context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS], connectorAccess: true },
  };

  // Enable MCP read+write through preview + apply RPC
  const prev = await access.rpc(session, {
    schemaVersion: 1, action: "preview", target, expectedRevision: 1,
    change: { kind: "service", policy: { service: "mcp", actions: ["read", "write"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
  });
  const appRes = await access.rpc(session, {
    schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision,
    operationId: `op_${randomBytes(16).toString("base64url")}`,
  });
  assert.equal(appRes.state, "applied");

  const res1 = access.resolve({ actor: session, target, service: "mcp", action: "write", scene: "private" });
  assert.equal(res1.allowed, true);
  assert.equal(access.matchesSnapshot(session, res1.snapshot, "write"), true);

  // Rule version drift -> old snapshot immediately invalidated!
  ruleVer = "rule-v2";
  assert.equal(access.matchesSnapshot(session, res1.snapshot, "write"), false);

  // Config mutation rotates generation -> old snapshot invalidated!
  ruleVer = "rule-v1";
  access.handleConfigMutation(session, target);
  assert.equal(access.matchesSnapshot(session, res1.snapshot, "write"), false);
});
