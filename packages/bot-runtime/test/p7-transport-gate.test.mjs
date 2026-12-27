// P7 routed-turn tool gate and node config switch (unit level, no network).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { spacesEnabled, validateBotRuntimeConfig } from "../lib/index.js";
import { restrictConnectorStatuses, restrictDshTools, restrictSkillContext, spaceToolGate } from "../lib/engine/space-tools.js";

const HOST_A = `h_${"a".repeat(32)}`;
const HOST_B = `h_${"b".repeat(32)}`;

function route(resources, overrides = {}) {
  return { mode: "primary", spaceId: "space_dev", kind: "technical", contextId: "t1", displayThreadId: "t1", boundAt: 1,
    grant: { key: "k", check() {} }, knowledge: () => undefined, resources, ...overrides };
}

test("unrouted turns are not gated; unassigned and legacy routes of a spaces session get general capabilities only", () => {
  assert.equal(spaceToolGate(undefined), undefined);
  for (const mode of ["legacy", "unassigned"]) {
    const gate = spaceToolGate(route([{ resourceType: "connector", resourceId: "google", actions: ["read"], revision: 1 }], { mode, spaceId: null }));
    assert.equal(gate.spaceId, null);
    assert.equal(gate.dshHosts.size, 0);
    for (const id of ["google", "mcp", "mcp:srv", "github", "mail:qq", "gitlab", "cteam", "obsidian", "dsh"]) assert.equal(gate.allows(id), false, id);
    for (const id of ["search", "web", "browser", "schedules"]) assert.equal(gate.allows(id), true, id);
  }
});

test("connectors mount only when bound; CLI and user MCP need write; legacy Obsidian never", () => {
  const gate = spaceToolGate(route([
    { resourceType: "connector", resourceId: "google", actions: ["read"], revision: 1 },
    { resourceType: "connector", resourceId: "cli", actions: ["read"], revision: 1 },
    { resourceType: "connector", resourceId: "mcp", actions: ["read", "write"], revision: 1 },
    { resourceType: "dsh-host", resourceId: HOST_A, actions: ["dispatch"], revision: 1 },
  ]));
  assert.equal(gate.mounts("google"), true);
  assert.equal(gate.write("google"), false);
  assert.equal(gate.mounts("cli"), false);
  assert.equal(gate.mounts("mcp"), true);
  assert.equal(gate.mounts("mail"), false);
  for (const [id, expected] of [["google", true], ["github", false], ["mail:qq", false], ["mcp:srv", true], ["obsidian", false],
    ["gitlab", false], ["dsh", true], ["search", true], ["notion", false]]) {
    assert.equal(gate.allows(id), expected, id);
  }
  assert.deepEqual(restrictConnectorStatuses([{ id: "google" }, { id: "obsidian" }, { id: "mcp:x" }, { id: "wecom" }], gate).map(s => s.id),
    ["google", "mcp:x"]);
  const ctx = restrictSkillContext({ accountId: "a", botId: "b", permissions: { search: true, browser: false, schedules: false, connectors: true, dshDispatch: true },
    isConnectorAuthorized: () => true, managedConnector: () => true }, gate);
  assert.equal(ctx.isConnectorAuthorized("google"), true);
  assert.equal(ctx.isConnectorAuthorized("obsidian"), false);
  assert.equal(ctx.managedConnector("github"), false);
});

test("a generic MCP grant cannot bypass a dedicated knowledge boundary in a primary or temporary route", () => {
  for (const mode of ['primary', 'temporary']) for (const provider of ['obsidian', 'notion']) {
    const gate = spaceToolGate(route([
      { resourceType: 'knowledge-library', resourceId: 'notes', provider, actions: ['read'], revision: 1 },
      { resourceType: 'connector', resourceId: 'mcp', actions: ['read', 'write'], revision: 1 },
      { resourceType: 'connector', resourceId: 'mail', actions: ['read'], revision: 1 },
    ], { mode }));
    assert.equal(gate.read('mcp'), false);
    assert.equal(gate.mounts('mcp'), false);
    assert.equal(gate.allows('mcp:notion'), false);
    assert.equal(gate.allows('obsidian'), false);
    assert.equal(gate.read('mail'), true);
  }
});

test("DSH tools are limited to the hosts bound to the space", async () => {
  const gate = spaceToolGate(route([{ resourceType: "dsh-host", resourceId: HOST_A, actions: ["dispatch"], revision: 1 }]));
  const seen = [];
  const read = createTool({ id: "bot_dsh_read", inputSchema: z.any(), description: "read", execute: async args => {
    seen.push(args);
    return args.action === "list_hosts" ? { hosts: [{ hostId: HOST_A }, { hostId: HOST_B }] } : { hostId: args.hostId };
  } });
  const dispatch = createTool({ id: "bot_dsh_dispatch", inputSchema: z.any(), description: "dispatch", requireApproval: true,
    beforeApproval: async () => undefined, execute: async () => ({ ok: true }) });
  const tools = restrictDshTools({ bot_dsh_read: read, bot_dsh_dispatch: dispatch }, gate);
  assert.deepEqual(await tools.bot_dsh_read.execute({ action: "list_hosts" }, {}), { hosts: [{ hostId: HOST_A }] });
  assert.deepEqual(await tools.bot_dsh_read.execute({ action: "list_workspaces", hostId: HOST_A }, {}), { hostId: HOST_A });
  await assert.rejects(tools.bot_dsh_read.execute({ action: "list_workspaces", hostId: HOST_B }, {}), { code: "permission/denied" });
  assert.equal(seen.length, 2, "the DSH service never runs for an unbound host");
  const refused = await tools.bot_dsh_dispatch.beforeApproval({ action: "send_to_session", hostId: HOST_B, sessionId: "s", instruction: "x" });
  assert.equal(refused.proceed, false);
  assert.equal(await tools.bot_dsh_dispatch.beforeApproval({ action: "send_to_session", hostId: HOST_A, sessionId: "s", instruction: "x" }), undefined);
  assert.equal(tools.bot_dsh_dispatch.requireApproval, true);
});

test("spaces config is strict and off by default", () => {
  const base = { nodeId: "bn_0123456789abcdef0123456789abcdef", platformId: "p", platformOrigin: "https://p.example.com", dataDir: "/tmp/x" };
  assert.equal(spacesEnabled(validateBotRuntimeConfig({ ...base })), false);
  assert.equal(spacesEnabled(validateBotRuntimeConfig({ ...base, spaces: {} })), false);
  assert.equal(spacesEnabled(validateBotRuntimeConfig({ ...base, spaces: { enabled: true, knowledge: { enabled: false } } })), true);
  for (const spaces of [null, [], { enabled: "yes" }, { enabled: true, extra: 1 }, { enabled: true, knowledge: [] }, { knowledge: {} }]) {
    assert.throws(() => validateBotRuntimeConfig({ ...base, spaces }), { code: "protocol/args-invalid" }, JSON.stringify(spaces));
  }
});
