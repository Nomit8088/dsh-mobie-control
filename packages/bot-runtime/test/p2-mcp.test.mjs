import assert from "node:assert/strict";
import { test } from "node:test";
import { BotLedger } from "../lib/ledger.js";
import { BotMcpConnections } from "../lib/mcp-connections.js";
import { BotSkillManager, isSkillAuthorizedForScope } from "../lib/skills.js";
import { restrictSkillContext, spaceToolGate } from "../lib/engine/space-tools.js";

const actor = { accountId: "alice", botId: "bot", nodeId: "node", authEpoch: { account: 1, node: 1, botGrant: 1 } };
const signal = new AbortController().signal;

function fixture(t, onList) {
  const ledger = new BotLedger(":memory:");
  const requests = [];
  const empty = new Set();
  const service = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 1), allowPrivateHosts: true,
    async fetch(input, init) {
      const path = new URL(input).pathname;
      const { id, method, params } = JSON.parse(init.body);
      requests.push([path, method]);
      if (method === "tools/list") await onList?.(path);
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : method === "tools/list"
          ? { tools: empty.has(path) ? [] : [{ name: "lookup", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: path }] };
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  }, ledger.mcp, "platform", "https://example.org", () => {}, Date.now);
  t.after(() => { service.close(); ledger.close(); });
  const create = async (path, name = path) => (await service.request(actor, {
    action: "create", name, url: `https://example.org/${path}`, authMode: "bearer", bearerToken: "private-token",
  })).server;
  const toggle = async ({ serverId, revision }, enabled) => (await service.request(actor, {
    action: "toggle", serverId, revision, enabled,
  })).server;
  return { service, ledger, create, toggle, requests, empty };
}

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

test("T17: Bot toggles invalidate only that Bot while an account edit invalidates both", async t => {
  const { service, ledger, create, toggle, requests } = fixture(t);
  const other = { ...actor, botId: "other" };
  const server = await create("shared");
  const before = service.listServersForTurn(other);
  const otherTools = await service.loadToolsForTurn(other, ledger, signal);
  try {
    const disabled = await toggle(server, false);
    assert.deepEqual(service.listServersForTurn(actor), []);
    assert.deepEqual(service.listServersForTurn(other), before);
    assert.match(JSON.stringify(await otherTools.tools.mcp_shared_lookup.execute({}, {})), /shared/);
    const enabled = await toggle(disabled, true);
    assert.deepEqual(service.listServersForTurn(other), before);
    assert.equal((await service.request(other, { action: "list" })).servers[0].revision, server.revision);
    const actorTools = await service.loadToolsForTurn(actor, ledger, signal);
    try {
      const { server: edited } = await service.request(other, {
        action: "update", serverId: server.serverId, revision: server.revision, name: "renamed",
      });
      assert.ok(edited.revision > enabled.revision);
      assert.equal(service.listServersForTurn(actor)[0].revision, edited.revision);
      await assert.rejects(toggle(enabled, false), { code: "mcp/connection-conflict" });
      for (const loaded of [actorTools, otherTools]) {
        await assert.rejects(loaded.tools.mcp_shared_lookup.execute({}, {}), { code: "permission/denied" });
      }
      assert.equal(requests.filter(([, method]) => method === "tools/call").length, 1);
    } finally { await actorTools.disconnect(); }
  } finally { await otherTools.disconnect(); }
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
