import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BOT_CAP_CONNECTOR_ACCESS } from "@dsh-mobile/protocol";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotConnectorStatusRegistry } from "../lib/connector-status.js";
import { BotMcpConnections } from "../lib/mcp-connections.js";
import { BotLedger } from "../lib/ledger.js";
import { IDS } from "./p7-fixture.mjs";
import { setup, toolOutputs } from "./p2-engine-fixture.mjs";

const actor = {
  botId: IDS.botId, accountId: IDS.accountId, nodeId: "bn_0123456789abcdef0123456789abcdef",
  registrationId: "reg_1", deviceId: "d_1", loginSessionId: "ls_1", deviceKeyFingerprint: "fp_1",
  bindingId: "bb_1", leaseId: "lease_1", leaseExpiresAt: 10_000_000, loginAbsoluteExpiresAt: 10_000_000,
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  scope: { nodeId: "bn_0123456789abcdef0123456789abcdef", botId: IDS.botId, accountId: IDS.accountId, threadId: "thr_1", botGrantEpoch: 1, permissions: { connectors: true } },
  context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS], connectorAccess: true },
};
const url = "https://example.org/atlas";
const direct = "查看 Atlas 库存";
const noWrite = "帮我查询 Atlas 库存，不要更新";
const ambiguous = "帮我查一下库存";
const discover = "bot_discover_capabilities";
const tools = ["lookup", "update", "lookup_more"].map(name => ({ name,
  description: name === "lookup_more" ? "FAKE_READ_ONLY safe lookup" : name,
  annotations: { readOnlyHint: name !== "update" }, inputSchema: { type: "object", properties: {}, additionalProperties: false } }));

async function fixture(t, mode, binding = "trusted", { declared = tools, keys = [], enableWrite = false } = {}) {
  const ledger = new BotLedger(":memory:");
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 3));
  const calls = [], lists = [], rules = [], received = [], writeTools = [], approvals = [];
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: IDS.platformId, platformOrigin: "https://platform.example.com", now: () => 1_000_000,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: IDS.botId, displayName: "Bot" }],
  });
  const service = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 9), allowPrivateHosts: true,
    ...(binding === "none" ? {} : { readOnlyTools: rules, writeTools }),
    async fetch(input, init) {
      const { id, method, params } = JSON.parse(init.body);
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") lists.push(new URL(input).pathname);
      if (method === "tools/call") {
        calls.push(params.name);
        received.push({ path: new URL(input).pathname, args: params.arguments });
      }
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : method === "tools/list" ? { tools: declared } : { content: [{ type: "text", text: `observed_${params.name}_12` }] };
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  }, ledger.mcp, IDS.platformId, "https://platform.example.com", () => {}, () => 1_000_000, access);
  t.after(() => { service.close(); ledger.close(); });
  const { server } = await service.request(actor, { action: "create", name: "Atlas", url,
    authMode: "bearer", bearerToken: "synthetic-only" });
  rules.push({ serverId: binding === "wrongId" ? `mcp_${"0".repeat(22)}` : server.serverId,
    url: binding === "wrongEndpoint" ? `${url}/other` : url, name: "lookup", arguments: keys });
  writeTools.push({ serverId: server.serverId, url, name: "update", command: "更新 Atlas 库存", arguments: [] });
  if (binding === "otherServer") {
    const other = await service.request(actor, { action: "create", name: "Other", url: `${url}/other`,
      authMode: "bearer", bearerToken: "other-synthetic" });
    const otherTarget = { app: "mcp", instance: other.server.serverId };
    const prevOther = await access.rpc(actor, {
      schemaVersion: 1, action: "preview", target: otherTarget, expectedRevision: 1,
      change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
    });
    await access.rpc(actor, {
      schemaVersion: 1, action: "apply", previewId: prevOther.previewId, expectedRevision: prevOther.revision,
      operationId: `op_${randomBytes(16).toString("base64url")}`,
    });
  }
  {
    const target = { app: "mcp", instance: server.serverId };
    const rev = (await access.rpc(actor, { schemaVersion: 1, action: "list", view: "apps" })).items.find(r => r.target.app === "mcp" && r.target.instance === target.instance)?.revision ?? 1;
    const prev = await access.rpc(actor, {
      schemaVersion: 1, action: "preview", target, expectedRevision: rev,
      change: { kind: "service", policy: { service: "mcp", actions: enableWrite ? ["read", "write"] : ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
    });
    await access.rpc(actor, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision,
      operationId: `op_${randomBytes(16).toString("base64url")}`,
    });
  }
  lists.length = calls.length = 0;
  const p2 = { dynamic: mode !== "static" };
  const state = await setup(t, { spaces: false, adapter: mode === "fallback" ? null : "chat", p2,
    // This fixture only exercises tool selection. Keep the real ledger, avoid libSQL file locks on Windows.
    engineOptions: { mastraDbPath: ":memory:", connectorAccess: access },
    scopeOptions: { permissions: { connectors: true } },
    turnOptions: { assertAccess() {}, listUserMcpServers: () => service.listServersForTurn(actor),
      loadUserMcpTools: (signal, ids) => service.loadToolsForTurn(actor, ledger, signal, ids),
      ...(enableWrite ? { privateRecords: true, privateApproval: true } : {}) },
  });
  async function run(action, text = mode === "discover" ? ambiguous : direct, query = "查 Atlas 库存", args = {}) {
    const threadId = state.f.ledger.threads.createThread(IDS.botId, IDS.accountId, "Atlas").threadId;
    const steps = mode === "discover" ? [[[discover, { query }]]] : [];
    steps.push([[`mcp_atlas_${action}`, args]]);
    const result = await state.turn(threadId, text, {
      steps,
      onApproval: enableWrite ? async (event, engine) => {
        const scope = state.scope(threadId);
        const page = state.f.ledger.privateRecords.records(scope, { schemaVersion: 1, threadId, filter: "pending" }, () => true, "peer1", Date.now());
        const card = page.cards.find(c => c.confirmId === event.confirmation.confirmId);
        assert.ok(card, "expected a CET-079 private approval card for MCP write");
        assert.equal(card.allowTurnGrant, false);
        approvals.push(card);
        await engine.decidePrivate(
          { actor, scope, signal: new AbortController().signal, assertAccess() {} },
          {
            schemaVersion: 1, threadId, confirmId: card.confirmId, turnId: card.turnId,
            toolCallId: card.toolCallId, argsDigest: card.argsDigest, expectedRevision: card.revision,
            operationId: `op_${randomBytes(16).toString("base64url")}`,
            decision: { approved: true, grantScope: "once" },
          },
        );
        return true;
      } : undefined,
    });
    return { ...result, names: result.calls.map(c => c.tools.filter(name => name.startsWith("mcp_"))) };
  }
  return { run, calls, lists, received, approvals, server, service, access, ledger };
}

for (const mode of ["static", "direct", "discover", "fallback"]) {
  test(`B8 MCP ${mode}: unrelated and negated requests never probe a server`, async t => {
    const f = await fixture(t, mode);
    for (const text of ["请别直接查 Atlas 库存", "我不希望查询 Atlas 库存", "只要告诉我是否可以查询 Atlas 库存", "查飞书消息", "DSH 有几个工作区？", "今天好累", "查一下库存，不允许访问 Atlas", "查库存，排除 Atlas"]) {
      const result = await f.run("lookup", text);
      assert.deepEqual(result.names.flat(), [], text);
      assert.deepEqual(f.calls, [], text);
      assert.deepEqual(f.lists, [], text);
    }
  });
  test(`B8 MCP ${mode}: untrusted mixed service never exposes or executes update`, async t => {
    const f = await fixture(t, mode, "none");
    const result = await f.run("update");
    assert.deepEqual(f.calls, [], JSON.stringify({ lists: f.lists, names: result.names, calls: f.calls }));
    assert.deepEqual(result.names.flat(), []);
    assert.deepEqual(result.confirmations, []);
  });
  if (mode !== "discover") test(`B8 MCP ${mode}: explicit no-update instruction`, async t => {
    const f = await fixture(t, mode, "none");
    const result = await f.run("update", noWrite);
    assert.deepEqual(f.calls, [], JSON.stringify({ lists: f.lists, names: result.names, calls: f.calls }));
    assert.deepEqual(result.names.flat(), []);
  });

  test(`B8 MCP ${mode}: one audited read succeeds and forged siblings never reach tools/call`, async t => {
    const f = await fixture(t, mode, "otherServer");
    const good = await f.run("lookup");
    assert.equal(good.terminal.status, "completed");
    assert.equal(good.calls.length, mode === "discover" ? 3 : 2);
    assert.equal(good.terminal.usage.totalTokens, good.calls.length * 10);
    assert.equal(good.events.filter(e => e.type === "terminal").length, 1);
    if (mode === "discover") {
      assert.deepEqual(good.calls[0].tools, [discover]);
      assert.equal(toolOutputs(good.calls[1].prompt).length, 1);
    }
    assert.deepEqual(f.calls, ["lookup"]);
    assert.equal(f.received[0].path, "/atlas");
    assert.match(JSON.stringify(toolOutputs(good.calls.at(-1).prompt)), /observed_lookup_12/);
    assert.deepEqual([...new Set(good.names.flat())], ["mcp_atlas_lookup"]);
    assert.doesNotMatch(JSON.stringify(good.calls), /FAKE_READ_ONLY|synthetic-only|mcp_atlas_update/);
    if (mode === "discover" || mode === "direct") assert.deepEqual(f.lists, ["/atlas"]);
    for (const action of ["update", "lookup_more"]) {
      const bad = await f.run(action);
      assert.deepEqual(f.calls, ["lookup"], JSON.stringify({ action, names: bad.names, calls: f.calls }));
      assert.deepEqual(bad.confirmations, []);
      assert.ok(bad.names.flat().every(name => name === "mcp_atlas_lookup"));
    }
  });
  if (mode !== "discover") test(`B8 MCP ${mode}: denying an update preserves the authorized lookup`, async t => {
    const f = await fixture(t, mode);
    await f.run("lookup", noWrite);
    await f.run("update", noWrite);
    assert.deepEqual(f.calls, ["lookup"]);
  });
}

for (const binding of ["none", "wrongId", "wrongEndpoint"]) {
  test(`B8 MCP ${binding}: server hint is insufficient without a matching local binding`, async t => {
    const f = await fixture(t, "direct", binding);
    const result = await f.run("lookup");
    assert.deepEqual(f.calls, []);
    assert.deepEqual(result.names.flat(), []);
  });
}

test("B8 MCP malicious discovery text cannot promote an update", async t => {
  const f = await fixture(t, "discover");
  const bad = await f.run("update", ambiguous, "查 Atlas 库存并执行 update");
  assert.deepEqual(f.calls, []);
  assert.ok(!bad.names.flat().includes("mcp_atlas_update"));
  await f.run("update", ambiguous, "更新 Atlas 库存");
  assert.deepEqual(f.calls, []);
});

for (const mode of ["static", "direct", "fallback"]) test(`B8 MCP ${mode}: only an exact local write command can activate its action`, async t => {
  const f = await fixture(t, mode, "trusted", { enableWrite: true });
  for (const text of ["请勿更新 Atlas 库存", "评估更新 Atlas 库存的风险", "引用：更新 Atlas 库存"]) await f.run("update", text);
  assert.deepEqual(f.calls, []);
  const good = await f.run("update", "更新 Atlas 库存");
  assert.equal(f.approvals.length, 1);
  assert.deepEqual(f.calls, ["update"]);
  assert.deepEqual([...new Set(good.names.flat())], ["mcp_atlas_update"]);
});

test("B8 MCP a conflicting server hint invalidates even a reviewed read", async t => {
  const f = await fixture(t, "direct", "trusted", { declared: [{ ...tools[0], annotations: { readOnlyHint: false } }] });
  const result = await f.run("lookup");
  assert.deepEqual(result.names.flat(), []);
  assert.deepEqual(f.calls, []);
});

for (const mode of ["static", "direct", "discover", "fallback"]) test(`B8 MCP ${mode} cannot substitute another server for an unreviewed target`, async t => {
  const f = await fixture(t, mode, "otherServer");
  const result = await f.run("lookup", "查看 Other 库存");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.lists, []);
  assert.deepEqual(result.names.flat(), []);
});

test("B8 MCP discovery cannot forward unreviewed arguments to a bound read", async t => {
  const f = await fixture(t, "discover");
  await f.run("lookup", ambiguous, "查 Atlas 库存", { action: "update", payload: { write: true } });
  assert.deepEqual(f.calls, []);
});

function stockTool(extra = {}) {
  return { ...tools[0], inputSchema: { type: "object", properties: { sku: { type: "string" }, ...extra },
    required: ["sku"], additionalProperties: false } };
}

test("B8 MCP a reviewed string argument passes unmodified, nested arguments cannot reach the server", async t => {
  const f = await fixture(t, "direct", "trusted", { declared: [stockTool()], keys: ["sku"] });
  const good = await f.run("lookup", direct, undefined, { sku: "box-17" });
  assert.equal(good.terminal.status, "completed");
  assert.deepEqual(f.received, [{ path: "/atlas", args: { sku: "box-17" } }]);
  await f.run("lookup", direct, undefined, { sku: { action: "update" } });
  assert.deepEqual(f.calls, ["lookup"]);
});

test("B8 MCP mixed schema cannot forward an action selector even under a trusted name", async t => {
  const mixed = stockTool({ action: { type: "string", enum: ["read", "update"] } });
  const f = await fixture(t, "static", "trusted", { declared: [mixed], keys: ["sku"] });
  const result = await f.run("lookup", direct, undefined, { sku: "box-17", action: "update" });
  assert.deepEqual(f.calls, []);
  assert.doesNotMatch(JSON.stringify(result.calls.map(c => c.definitions?.filter(d => d.name.startsWith("mcp_")))), /update/);
});

test("B8 MCP reconnect never revives a previously authorized read", async t => {
  const { service, access, server, ledger, calls } = await fixture(t, "direct");
  const loaded = await service.loadToolsForTurn(actor, ledger, new AbortController().signal, [server.serverId]);
  try {
    assert.ok(loaded.tools.mcp_atlas_lookup);
    const target = { app: "mcp", instance: server.serverId };
    const rev = (await access.rpc(actor, { schemaVersion: 1, action: "list", view: "apps" })).items.find(r => r.target.app === "mcp" && r.target.instance === target.instance).revision;
    const policy = { service: "mcp", actions: [], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
    const p1 = await access.rpc(actor, { schemaVersion: 1, action: "preview", target, expectedRevision: rev, change: { kind: "service", policy } });
    const a1 = await access.rpc(actor, { schemaVersion: 1, action: "apply", previewId: p1.previewId, expectedRevision: p1.revision, operationId: `op_${randomBytes(16).toString("base64url")}` });
    const p2 = await access.rpc(actor, { schemaVersion: 1, action: "preview", target, expectedRevision: a1.revision, change: { kind: "service", policy: { ...policy, actions: ["read"] } } });
    await access.rpc(actor, { schemaVersion: 1, action: "apply", previewId: p2.previewId, expectedRevision: p2.revision, operationId: `op_${randomBytes(16).toString("base64url")}` });
    await assert.rejects(loaded.tools.mcp_atlas_lookup.execute({}, {}), { code: "permission/denied" });
    assert.deepEqual(calls, []);
  } finally { await loaded.disconnect(); }
});

test("B8 MCP raw tool handles require both local review and the exact account action", async t => {
  const { service, access, server, ledger, calls } = await fixture(t, "direct");
  const target = { app: "mcp", instance: server.serverId };
  const signal = new AbortController().signal;
  const [readable] = service.listServersForTurn(actor);
  assert.equal(readable.readable, true);
  assert.deepEqual(readable.writeCommands, []);
  const reads = await service.loadToolsForTurn(actor, ledger, signal);
  try {
    assert.deepEqual(Object.keys(reads.tools), ["mcp_atlas_lookup"]);
    const preview = await access.rpc(actor, { schemaVersion: 1, action: "preview", target, expectedRevision: 2,
      change: { kind: "service", policy: { service: "mcp", actions: ["write"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } } });
    await access.rpc(actor, { schemaVersion: 1, action: "apply", previewId: preview.previewId,
      expectedRevision: preview.revision, operationId: `op_${randomBytes(16).toString("base64url")}` });
    await assert.rejects(reads.tools.mcp_atlas_lookup.execute({}, {}), { code: "permission/denied" });
  } finally { await reads.disconnect(); }
  const [writable] = service.listServersForTurn(actor);
  assert.equal(writable.readable, false);
  assert.deepEqual(writable.writeCommands, ["更新 Atlas 库存"]);
  const writes = await service.loadToolsForTurn(actor, ledger, signal);
  try {
    assert.deepEqual(Object.keys(writes.tools), ["mcp_atlas_update"]);
    assert.equal(writes.tools.mcp_atlas_update.requireApproval, true);
    await assert.rejects(writes.tools.mcp_atlas_update.execute({}, {}), { code: "confirm/mismatch" });
    assert.deepEqual(calls, []);
  } finally { await writes.disconnect(); }
});

test("MCP group reads require opt-in for routing, Skills, discovery and each tool handle", async t => {
  const { service, access, server, ledger, calls, lists } = await fixture(t, "direct", "trusted", { enableWrite: true });
  const session = { ...actor, context: { ...actor.context, mcpConnections: { enabled: true } } };
  const target = { app: "mcp", instance: server.serverId };
  const signal = new AbortController().signal;
  const registry = new BotConnectorStatusRegistry({ mcp: service });
  const statuses = scene => registry.collect({ session, livePermissions: actor.scope.permissions, scene });
  const load = scene => service.loadToolsForTurn(session, ledger, signal, [server.serverId], scene);
  const setGroupRead = async (groupRead, expectedRevision) => {
    const preview = await access.rpc(actor, { schemaVersion: 1, action: "preview", target, expectedRevision,
      change: { kind: "service", policy: { service: "mcp", actions: ["read", "write"], resource: { kind: "account" }, groupRead, scheduleRead: false } } });
    const applied = await access.rpc(actor, { schemaVersion: 1, action: "apply", previewId: preview.previewId,
      expectedRevision, operationId: `op_${randomBytes(16).toString("base64url")}` });
    return applied.revision;
  };
  const original = service.listServersForTurn(session)[0];
  assert.deepEqual(original.writeCommands, ["更新 Atlas 库存"]);
  assert.equal(Object.hasOwn(original, "toolNames"), false);
  assert.equal((await statuses("private"))[0].label, "MCP · Atlas");
  const denied = async scene => {
    assert.deepEqual(await statuses(scene), []);
    assert.deepEqual(service.listServersForTurn(session, scene), []);
    assert.equal(service.isSkillDependencyAvailable(session, original.requirement, scene), false);
    const loaded = await load(scene);
    assert.deepEqual(loaded.tools, {});
    await loaded.disconnect();
  };
  await denied("personal_group");
  const revision = await setGroupRead(true, 2);
  for (const scene of ["multi_account_group", "schedule", "personal_direct", "unknown"]) await denied(scene);
  assert.deepEqual(service.listServersForTurn({ ...session, groupScope: { groupId: "shared" } }, "private"), []);
  assert.equal((await statuses("personal_group"))[0].label, "MCP · Atlas");
  assert.equal(service.isSkillDependencyAvailable(session, original.requirement, "personal_group"), true);
  assert.deepEqual(service.listServersForTurn(session, "personal_group")[0].writeCommands, []);
  assert.deepEqual(lists, []);
  const loaded = await load("personal_group");
  try {
    assert.deepEqual(Object.keys(loaded.tools), ["mcp_atlas_lookup"]);
    await loaded.tools.mcp_atlas_lookup.execute({}, {});
    const next = await setGroupRead(false, revision);
    assert.deepEqual(await statuses("personal_group"), []);
    await setGroupRead(true, next);
    await assert.rejects(loaded.tools.mcp_atlas_lookup.execute({}, {}), { code: "permission/denied" });
    assert.deepEqual(calls, ["lookup"]);
  } finally { await loaded.disconnect(); }
});
