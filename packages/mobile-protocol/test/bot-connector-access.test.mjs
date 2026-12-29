import assert from "node:assert/strict";
import test from "node:test";
import {
  BOT_CAP_ACCOUNT_CONNECTORS,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_SHARED_GROUP_ANCHOR,
  parseBotConnectorAccessRequest,
  parseBotConnectorAccessResponse,
  parseBotContextV1,
  parseBotRpcArgs,
  parseBotServerFrame,
  parsePersonalRpc,
} from "../lib/index.js";

const previewId = "A".repeat(22);
const operationId = `op_${"A".repeat(22)}`;
const snapshotRevision = "a".repeat(64);
const mcpId = `mcp_${"B".repeat(21)}A`;

test("M1.2: bot/connector/access validates list, preview, apply, status and cancel strictly", () => {
  const listApps = { schemaVersion: 1, action: "list", view: "apps" };
  assert.deepEqual(parseBotRpcArgs("bot/connector/access", listApps), listApps);
  assert.deepEqual(
    parseBotRpcArgs("bot/connector/access", { schemaVersion: 1, action: "list", view: "bot", botId: "bot_A", limit: 20 }),
    { schemaVersion: 1, action: "list", view: "bot", botId: "bot_A", limit: 20 },
  );
  assert.deepEqual(
    parseBotRpcArgs("bot/connector/access", {
      schemaVersion: 1, action: "list", view: "members",
      target: { app: "google", instance: "default" }, service: "calendar",
    }),
    {
      schemaVersion: 1, action: "list", view: "members",
      target: { app: "google", instance: "default" }, service: "calendar",
    },
  );

  // Reject wildcard service on members view, invalid instance, extra fields, out-of-range limit
  assert.equal(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "list", view: "members",
    target: { app: "google", instance: "default" }, service: "*",
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "list", view: "apps", limit: 51,
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "list", view: "apps", accountId: "acc_evil",
  }), null);

  // Preview calendar primary read -> write
  const calPreview = {
    schemaVersion: 1,
    action: "preview",
    target: { app: "google", instance: "default" },
    expectedRevision: 7,
    change: {
      kind: "service",
      policy: {
        service: "calendar",
        resource: { kind: "primary" },
        actions: ["search", "read", "create_event", "update_event"],
        groupRead: false,
        scheduleRead: false,
      },
    },
  };
  assert.deepEqual(parseBotRpcArgs("bot/connector/access", calPreview), calPreview);

  // Reject invalid calendar policy combinations: account resource, send action, empty actions with scheduleRead, gmail send-only with groupRead, CLI scheduleRead
  assert.equal(parseBotConnectorAccessRequest({
    ...calPreview,
    change: { kind: "service", policy: { ...calPreview.change.policy, resource: { kind: "account" } } },
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    ...calPreview,
    change: { kind: "service", policy: { ...calPreview.change.policy, actions: ["send"] } },
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    ...calPreview,
    change: { kind: "service", policy: { ...calPreview.change.policy, actions: [], scheduleRead: true } },
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    ...calPreview,
    change: { kind: "service", policy: { ...calPreview.change.policy, actions: ["search", "search"] } },
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "preview", target: { app: "google", instance: "default" }, expectedRevision: 1,
    change: { kind: "service", policy: { service: "gmail", actions: ["send"], resource: { kind: "account" }, groupRead: true, scheduleRead: false } },
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "preview", target: { app: "github", instance: "default" }, expectedRevision: 1,
    change: { kind: "service", policy: { service: "github", actions: ["list", "view"], resource: { kind: "account" }, groupRead: false, scheduleRead: true } },
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "preview", target: { app: "mcp", instance: mcpId }, expectedRevision: 1,
    change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: true } },
  }), null);
  // Email only allowed on QQ service preview
  assert.notEqual(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "preview", target: { app: "qq", instance: "default" }, expectedRevision: 1,
    change: {
      kind: "service",
      email: "user@qq.com",
      policy: { service: "mail", actions: ["list", "search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
    },
  }), null);
  assert.equal(parseBotConnectorAccessRequest({
    ...calPreview,
    change: { ...calPreview.change, email: "user@example.com" },
  }), null);

  // Wildcard exception allowed for app-wide block
  assert.notEqual(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "preview", target: { app: "google", instance: "default" }, expectedRevision: 8,
    change: { kind: "exception", service: "*", botId: "bot_B", blocked: true },
  }), null);

  // Apply, status, cancel
  assert.notEqual(parseBotConnectorAccessRequest({
    schemaVersion: 1, action: "apply", previewId, expectedRevision: 7, operationId,
  }), null);
  assert.notEqual(parseBotConnectorAccessRequest({ schemaVersion: 1, action: "status", operationId }), null);
  assert.notEqual(parseBotConnectorAccessRequest({ schemaVersion: 1, action: "cancel", operationId }), null);

  // Accessor getter rejected
  let getterCalled = false;
  const evil = { get action() { getterCalled = true; return "list"; } };
  assert.equal(parseBotConnectorAccessRequest(evil), null);
  assert.equal(getterCalled, false);
});

test("M1.2: bot/connector/access responses, changed event, context gate and personal-mode exclusion", () => {
  const memberList = {
    schemaVersion: 1,
    action: "list",
    snapshotRevision,
    items: [
      { botId: "bot_A", displayName: "日程助手", blocked: false, effectiveActions: ["search", "read"], reason: "ok" },
      { botId: "bot_B", displayName: "研发助手", blocked: true, blockedBy: "service", effectiveActions: [], reason: "blocked" },
    ],
  };
  assert.deepEqual(parseBotConnectorAccessResponse(memberList), memberList);
  // blocked=true must include blockedBy; blocked=false must omit blockedBy
  assert.equal(parseBotConnectorAccessResponse({
    ...memberList,
    items: [{ botId: "bot_B", displayName: "研发助手", blocked: true, effectiveActions: [], reason: "blocked" }],
  }), null);
  assert.equal(parseBotConnectorAccessResponse({
    ...memberList,
    items: [{ botId: "bot_A", displayName: "日程助手", blocked: false, blockedBy: "service", effectiveActions: [], reason: "ok" }],
  }), null);

  const previewResp = {
    schemaVersion: 1,
    action: "preview",
    previewId,
    expiresAt: 1798449600000,
    revision: 7,
    before: { kind: "service", policy: { service: "calendar", resource: { kind: "primary" }, actions: ["search", "read"], groupRead: false, scheduleRead: false } },
    after: { kind: "service", policy: { service: "calendar", resource: { kind: "primary" }, actions: ["search", "read", "create_event", "update_event"], groupRead: false, scheduleRead: false } },
    affected: { following: 2, excluded: 1, pendingCards: 0, knownSchedules: 0, morePossible: false },
    upstreamAdded: ["calendar.events.owned"],
    requiresAuth: true,
  };
  assert.deepEqual(parseBotConnectorAccessResponse(previewResp), previewResp);
  // Response before/after must omit email
  assert.equal(parseBotConnectorAccessResponse({
    ...previewResp,
    after: { ...previewResp.after, email: "user@qq.com" },
  }), null);

  assert.notEqual(parseBotConnectorAccessResponse({ schemaVersion: 1, action: "apply", operationId, state: "needs_auth", expiresAt: 1798449600000 }), null);
  assert.notEqual(parseBotConnectorAccessResponse({ schemaVersion: 1, action: "status", operationId, state: "applied", revision: 8 }), null);
  assert.equal(parseBotConnectorAccessResponse({ schemaVersion: 1, action: "status", operationId, state: "applied" }), null);

  // Push event frame
  const changed = { t: "bot/connector/changed", schemaVersion: 1, target: { app: "google", instance: "default" }, revision: 8 };
  assert.deepEqual(parseBotServerFrame(JSON.stringify(changed)), changed);
  assert.throws(() => parseBotServerFrame(JSON.stringify({ ...changed, extra: 1 })), { code: "protocol/bad-frame" });

  // BotContextV1 requires negotiated BOT_CAP_CONNECTOR_ACCESS and rejects group/shared-group context
  const baseContext = {
    schemaVersion: 1,
    protocolVersion: "bot/v1",
    nodeId: `bn_${"1".repeat(32)}`,
    botId: "bot_A",
    accountId: `acc_${"A".repeat(22)}`,
    registrationId: `reg_${"A".repeat(22)}`,
    deviceId: `d_${"2".repeat(32)}`,
    leaseId: `lease_${"A".repeat(22)}`,
    bindingId: `bb_${"b".repeat(32)}`,
    threadId: "main:bot_A:acc",
    negotiatedCaps: ["bot/v1/core", BOT_CAP_CONNECTOR_ACCESS],
    limits: { maxFrameBytes: 262144, maxAttachmentBytes: 20971520, maxAttachmentChunkBytes: 49152, maxDeliverableChunkBytes: 49152, confirmationTtlMs: 300000 },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    policyRevision: 1,
    leaseExpiresAt: 2000,
    policyExpiresAt: 2000,
    selectedModel: null,
    modelCatalog: [],
    capabilityPacks: ["core"],
    activeTurn: null,
    pendingConfirmations: [],
    connectorAccess: true,
  };
  assert.notEqual(parseBotContextV1(baseContext), null);
  const account = { ...baseContext, accountConnectors: true, negotiatedCaps: [...baseContext.negotiatedCaps, BOT_CAP_ACCOUNT_CONNECTORS] };
  assert.deepEqual(parseBotContextV1(account), account);
  assert.equal(parseBotContextV1({ ...baseContext, accountConnectors: true }), null);
  const { connectorAccess, ...withoutAccess } = account;
  assert.equal(parseBotContextV1(withoutAccess), null);
  assert.equal(parseBotContextV1({ ...account, threadId: "group:grp_1" }), null);
  assert.equal(parseBotContextV1({ ...baseContext, negotiatedCaps: ["bot/v1/core"] }), null);
  assert.equal(parseBotContextV1({ ...baseContext, botId: BOT_SHARED_GROUP_ANCHOR }), null);
  assert.equal(parseBotContextV1({ ...baseContext, threadId: "group:grp_1" }), null);

  // Personal RPC never accepts bot/connector/access
  const listApps = { schemaVersion: 1, action: "list", view: "apps" };
  assert.equal(parsePersonalRpc({ t: "req", id: "req1", method: "bot/connector/access", args: listApps }, "bot"), null);
  assert.equal(parsePersonalRpc({ t: "req", id: "req1", method: "bot/connector/access", args: listApps }, "workbench"), null);
});
