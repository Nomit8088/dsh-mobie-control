import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_MCP_CONNECTIONS, BOT_CAP_MCP_TOOL_DIRECTORY, parseBotMcpConnectionResponse } from "@dsh-mobile/protocol";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotLedger } from "../lib/ledger.js";
import { BotMcpConnections } from "../lib/mcp-connections.js";
import { BotSkillManager, isSkillAuthorizedForScope } from "../lib/skills.js";
import { restrictSkillContext, spaceToolGate } from "../lib/engine/space-tools.js";

const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;
const actor = {
  accountId: "alice", botId: "bot", nodeId: "node",
  registrationId: "reg_1", deviceId: "d_1", loginSessionId: "ls_1",
  deviceKeyFingerprint: "fp_1", bindingId: "bb_1", leaseId: "lease_1",
  leaseExpiresAt: 10_000_000, loginAbsoluteExpiresAt: 10_000_000,
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  scope: { nodeId: "node", botId: "bot", accountId: "alice", threadId: "thr_1", botGrantEpoch: 1, permissions: { connectors: true, search: true } },
  context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS], connectorAccess: true },
};
const signal = new AbortController().signal;

function fixture(t, onList, names = ["lookup"]) {
  const ledger = new BotLedger(":memory:");
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 2));
  const requests = [];
  const empty = new Set();
  const readOnlyTools = [];
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: "platform", platformOrigin: "https://example.org", now: () => 1_000_000,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: (_acc, botId) => botId === "bot" || botId === "other",
    listEligibleBots: () => [{ botId: "bot", displayName: "Bot" }, { botId: "other", displayName: "Other" }],
  });
  const service = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 1), allowPrivateHosts: true, readOnlyTools,
    async fetch(input, init) {
      const path = new URL(input).pathname;
      const { id, method, params } = JSON.parse(init.body);
      requests.push([path, method]);
      if (method === "tools/list") await onList?.(path);
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : method === "tools/list"
          ? { tools: empty.has(path) ? [] : names.map(name => ({ name, inputSchema: { type: "object" } })) }
          : { content: [{ type: "text", text: path }] };
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  }, ledger.mcp, "platform", "https://example.org", () => {}, () => 1_000_000, access);
  t.after(() => { service.close(); ledger.close(); });
  const create = async (path, name = path) => {
    const server = (await service.request(actor, {
      action: "create", name, url: `https://example.org/${path}`, authMode: "bearer", bearerToken: "private-token",
    })).server;
    readOnlyTools.push({ serverId: server.serverId, url: server.url, name: "lookup", arguments: [] });
    const prev = await access.rpc(actor, {
      schemaVersion: 1, action: "preview", target: { app: "mcp", instance: server.serverId }, expectedRevision: 1,
      change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
    });
    await access.rpc(actor, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: makeOpId(),
    });
    const ready = (await service.request(actor, { action: "list" })).servers.find(s => s.serverId === server.serverId);
    assert.equal(ready.state, "ready");
    return ready;
  };
  const toggle = async ({ serverId }, enabled, targetActor = actor) => {
    const list = await access.rpc(targetActor, { schemaVersion: 1, action: "list", view: "apps" });
    const rev = list.items.find(i => i.target.app === "mcp" && i.target.instance === serverId)?.revision ?? 1;
    const prev = await access.rpc(targetActor, {
      schemaVersion: 1, action: "preview", target: { app: "mcp", instance: serverId }, expectedRevision: rev,
      change: { kind: "service", policy: { service: "mcp", actions: enabled ? ["read"] : [], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
    });
    const applied = await access.rpc(targetActor, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: makeOpId(),
    });
    return { serverId, revision: applied.revision };
  };
  return { service, access, ledger, create, toggle, requests, empty };
}

test("MCP directory keeps full counts and bounds encoded names across services without rediscovery", async t => {
  const names = Array.from({ length: 80 }, (_, i) => `lookup_${i}_${"x".repeat(100)}`);
  const { service, create, requests } = fixture(t, undefined, names);
  await create("first");
  await create("second");
  requests.length = 0;
  const list = maxFrameBytes => service.request({ ...actor, context: { ...actor.context, limits: { maxFrameBytes },
    negotiatedCaps: [...actor.context.negotiatedCaps, BOT_CAP_MCP_CONNECTIONS, BOT_CAP_MCP_TOOL_DIRECTORY] } }, { action: "list" });
  const small = await list(8192);
  assert.ok(parseBotMcpConnectionResponse(small, true));
  assert.ok(Buffer.byteLength(JSON.stringify(small)) < 8192);
  assert.equal(small.servers.length, 2);
  for (const server of small.servers) {
    assert.equal(server.toolCount, names.length);
    assert.ok(server.toolNames.length > 0 && server.toolNames.length < names.length);
    assert.deepEqual(server.toolNames, names.slice(0, server.toolNames.length));
  }
  for (const server of (await list(262144)).servers) assert.deepEqual(server.toolNames, names);
  assert.deepEqual(requests, []);
});

test("T17: server dependencies follow Bot, space and revision across catalog and direct reads", async t => {
  const { service, ledger, create, toggle, requests } = fixture(t);
  const a = await create("one");
  const b = await create("two");
  const [first, second] = service.listServersForTurn(actor);
  await toggle(b, false);
  requests.length = 0;
  const ctx = {
    ...actor, permissions: { connectors: true, search: true },
    isConnectorAuthorized: id => service.isSkillDependencyAvailable(actor, id),
  };
  const skills = new BotSkillManager({ store: ledger.skills });
  for (const [slug, requiredConnectors] of [["one", [first.requirement]], ["both", [first.requirement, second.requirement]],
    ["plain", []], ["public-search", ["search"]]]) {
    skills.upsertPrivateSkill(ctx, [], { slug, name: slug, description: slug, content: `# ${slug}`, requiredConnectors });
  }
  const catalog = context => skills.getPromptCatalog(context, []).map(s => s.slug).sort();
  assert.deepEqual(catalog(ctx), ["one", "plain", "public-search"]);
  assert.equal(skills.getSkill(ctx, [], "both").slug, "both");
  assert.throws(() => skills.readForTool(ctx, [], "both"), { code: "permission/denied" });
  assert.equal(skills.readForTool(ctx, [], "one").slug, "one");
  const restricted = restrictSkillContext(ctx, spaceToolGate({ mode: "primary", spaceId: "s", resources: [
    { resourceType: "connector", resourceId: "mcp", actions: ["read"] },
  ] }));
  assert.deepEqual(catalog(restricted), ["plain", "public-search"]);
  assert.throws(() => skills.readForTool(restricted, [], "one"), { code: "permission/denied" });
  assert.deepEqual(catalog({ ...ctx, turnConnectorAvailable: id => id === "search" }), ["plain", "public-search"]);
  assert.deepEqual(catalog({ ...ctx, isConnectorAuthorized() { throw new Error("offline"); } }), ["plain", "public-search"]);
  assert.equal(isSkillAuthorizedForScope(["unknown"], { ...ctx, isConnectorAuthorized: undefined }), false);
  assert.deepEqual(requests, []);
  const loaded = await service.loadToolsForTurn(actor, ledger, signal);
  try {
    assert.deepEqual(loaded.serverIds, [a.serverId]);
    assert.ok(requests.length && requests.every(([path]) => path === "/one"));
    const disabled = await toggle(a, false);
    assert.deepEqual(catalog(ctx), ["plain", "public-search"]);
    await toggle(disabled, true);
    await assert.rejects(loaded.tools.mcp_one_lookup.execute({}, {}), { code: "permission/denied" });
    assert.ok(requests.every(([, method]) => method !== "tools/call"));
  } finally { await loaded.disconnect(); }
});

test("T17: changing a shared service invalidates both Bots' tools and history even after re-enabling", async t => {
  const { service, ledger, create, toggle, requests } = fixture(t);
  const other = { ...actor, botId: "other", scope: { ...actor.scope, botId: "other" } };
  const server = await create("shared");
  const before = service.listServersForTurn(other);
  const otherTools = await service.loadToolsForTurn(other, ledger, signal);
  try {
    const disabled = await toggle(server, false);
    assert.deepEqual(service.listServersForTurn(actor), []);
    assert.deepEqual(service.listServersForTurn(other), []);
    await assert.rejects(otherTools.tools.mcp_shared_lookup.execute({}, {}), { code: "permission/denied" });
    await toggle(disabled, true, other);
    const after = service.listServersForTurn(other);
    assert.equal(after[0].serverId, before[0].serverId);
    assert.notEqual(after[0].authorizationVersion, before[0].authorizationVersion);
    await assert.rejects(otherTools.tools.mcp_shared_lookup.execute({}, {}), { code: "permission/denied" });
    const actorTools = await service.loadToolsForTurn(actor, ledger, signal);
    try {
      assert.match(JSON.stringify(await actorTools.tools.mcp_shared_lookup.execute({}, {})), /shared/);
      const { server: edited } = await service.request(other, {
        action: "update", serverId: server.serverId, revision: server.revision, name: "renamed",
      });
      assert.ok(edited.revision > server.revision);
      for (const loaded of [actorTools, otherTools]) {
        await assert.rejects(loaded.tools.mcp_shared_lookup.execute({}, {}), { code: "permission/denied" });
      }
      assert.equal(requests.filter(([, method]) => method === "tools/call").length, 1);
    } finally { await actorTools.disconnect(); }
  } finally { await otherTools.disconnect(); }
});

test("T17: encrypted legacy server overrides collapse to one account revision newer than every local revision", async t => {
  const { service, ledger, create } = fixture(t);
  const other = { ...actor, botId: "other", scope: { ...actor.scope, botId: "other" } };
  const server = await create("legacy");
  const key = JSON.stringify(["platform", "https://example.org", "node", "alice"]);
  const { row, servers } = service.loadServers(key);
  service.saveServers(key, row, [{ ...servers[0], disabledBots: [{ botId: "bot", epoch: 1 }],
    botRevisions: [{ botId: "bot", revision: 8 }, { botId: "other", revision: 12 }] }]);
  const before = ledger.mcp.get(key);
  for (const session of [actor, other]) {
    const [migrated] = (await service.request(session, { action: "list" })).servers;
    assert.equal(migrated.revision, 13);
    assert.equal(migrated.enabledForBot, true);
    await assert.rejects(service.request(session, {
      action: "update", serverId: server.serverId, revision: 12, name: "stale",
    }), { code: "mcp/connection-conflict" });
  }
  const migrated = service.loadServers(key);
  assert.equal(migrated.row.revision, before.revision + 1);
  assert.equal(migrated.servers[0].disabledBots, undefined);
  assert.equal(migrated.servers[0].botRevisions, undefined);
  assert.equal(migrated.servers[0].bearerToken, "private-token");
  assert.doesNotMatch(migrated.row.sealed, /private-token/);
});

test("T17: a revocation during concurrent discovery drops only the revoked server", async t => {
  let revoke;
  const { service, ledger, create, toggle } = fixture(t, async path => {
    if (path !== "/slow" || !revoke) return;
    await new Promise(resolve => setImmediate(resolve));
    await revoke();
  });
  const fast = await create("fast");
  const slow = await create("slow");
  revoke = () => toggle(fast, false);
  const loaded = await service.loadToolsForTurn(actor, ledger, signal);
  await loaded.disconnect();
  assert.deepEqual(loaded.serverIds, [slow.serverId]);
  assert.deepEqual(Object.keys(loaded.tools), ["mcp_slow_lookup"]);
});

test("T24: local index and empty selection never connect, selection and full fallback isolate disabled or empty servers", async t => {
  const { service, ledger, create, toggle, requests, empty } = fixture(t);
  const servers = [];
  for (let i = 0; i < 12; i++) servers.push(await create(String(i), "Same Name"));
  await toggle(servers[0], false);
  requests.length = 0;
  const index = service.listServersForTurn(actor);
  assert.equal(index.length, 11);
  assert.doesNotMatch(JSON.stringify(index), /example.org|private-token/);
  assert.deepEqual(service.listServersForTurn({ ...actor, authEpoch: { ...actor.authEpoch, account: 2 } }), []);
  await (await service.loadToolsForTurn(actor, ledger, signal, [])).disconnect();
  assert.deepEqual(requests, []);
  const chosen = await service.loadToolsForTurn(actor, ledger, signal, [servers[0].serverId, servers[1].serverId]);
  await chosen.disconnect();
  assert.deepEqual(chosen.serverIds, [servers[1].serverId]);
  assert.ok(requests.length && requests.every(([path]) => path === "/1"));
  requests.length = 0;
  empty.add("/2");
  const all = await service.loadToolsForTurn(actor, ledger, signal);
  await all.disconnect();
  assert.equal(Object.keys(all.tools).length, 10);
  assert.equal(all.toolServerIds[Object.keys(chosen.tools)[0]], servers[1].serverId);
  assert.equal(all.serverIds.includes(servers[2].serverId), false);
  assert.equal(requests.some(([path]) => path === "/0"), false);
});
