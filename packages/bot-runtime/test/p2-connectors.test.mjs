import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { BotAppConnections } from "../lib/app-connections.js";
import { createConnectorTools } from "../lib/engine/connector-tools.js";
import { spaceToolGate } from "../lib/engine/space-tools.js";

const scope = { nodeId: "node", accountId: `acc_${Buffer.alloc(16, 1).toString("base64url")}`, botId: "alpha", quotas: {}, permissions: { connectors: true } };
const base = { scope, signal: new AbortController().signal, ledger: { appendAudit() {} }, now: Date.now,
  assertAccess() {}, unattended: false };
const readOnly = spaceToolGate({ mode: "primary", spaceId: "space", resources: ["cli", "mail", "google", "gitlab", "cteam"]
  .map(resourceId => ({ resourceType: "connector", resourceId, actions: ["read"] })) });
const definition = tool => JSON.stringify([tool.description, z.toJSONSchema(tool.inputSchema)]);

test("T15 only live CLI grants mount and revoked pending results never escape", async () => {
  let revision = 1, calls = 0;
  const pending = Promise.withResolvers();
  function project(botId, connected = true) {
    const initial = revision;
    return createConnectorTools({ ...base, scope: { ...scope, botId }, cli: {
      connectors: ["github", "feishu", "wecom"],
      isAvailable: id => initial === revision && connected && botId === "alpha" && id === "feishu",
      execute: () => { calls++; return pending.promise; },
    } });
  }
  assert.deepEqual(project("beta"), {});
  assert.deepEqual(project("alpha", false), {});
  const tools = project("alpha");
  assert.deepEqual(Object.keys(tools), ["bot_feishu_cli"]);
  const args = { args: ["calendar", "+agenda"] };
  const result = tools.bot_feishu_cli.execute(args);
  revision++;
  pending.resolve({ exitCode: 0, stdout: "private", stderr: "", truncated: false, urls: [] });
  assert.equal((await result).status, "unavailable");
  assert.equal((await tools.bot_feishu_cli.execute(args)).status, "unavailable");
  assert.equal(calls, 1);
  assert.equal((await project("alpha").bot_feishu_cli.execute(args)).status, "ok");
});

test("T16 calendar and default mailbox are independently projected and read-only in a space", async () => {
  const calls = [];
  let enabled = true;
  const options = { ...base,
    google: { services: ["gmail", "calendar", "drive"], isAvailable: id => enabled && id === "calendar",
      execute: async req => { calls.push(req); return []; } },
    mail: { providers: ["denied", "qq"], isAvailable: id => enabled && id === "qq",
      execute: async req => { calls.push(req); return { action: "list_folders", folders: [] }; } },
    cli: { connectors: ["feishu"], isAvailable: () => true },
  };
  const tools = createConnectorTools({ ...options, gate: readOnly });
  assert.deepEqual(Object.keys(tools).sort(), ["bot_google_workspace", "bot_mail"]);
  const { bot_google_workspace: google, bot_mail: mail } = tools;
  assert.doesNotMatch(definition(google), /gmail|drive|create_|send|attendees|body/i);
  assert.doesNotMatch(definition(mail), /denied|send|delete|subject|body/i);
  for (const [tool, input] of [[google, { service: "drive", action: "read", id: "1" }],
    [google, { service: "calendar", action: "delete_event", id: "1" }],
    [mail, { provider: "denied", action: "list_folders" }], [mail, { action: "delete", uid: 3 }]]) {
    assert.equal(tool.inputSchema.safeParse(input).success, false);
    assert.notEqual((await tool.execute(input)).status, "ok");
  }
  assert.deepEqual(calls, []);
  assert.equal((await mail.execute({ action: "list_folders" })).status, "ok");
  assert.equal((await google.execute({ action: "read", service: "calendar", id: "1" })).status, "ok");
  assert.deepEqual(calls, [{ action: "list_folders", provider: "qq" }, { action: "read", service: "calendar", id: "1" }]);
  const writable = createConnectorTools(options).bot_google_workspace;
  assert.match(definition(writable), /create_event/);
  assert.doesNotMatch(definition(writable), /gmail|drive|create_file|send|mimeType|subject/i);
  enabled = false;
  assert.deepEqual(createConnectorTools({ ...options, unattended: true }), {});
  assert.equal((await mail.execute({ action: "list_folders" })).status, "unavailable");
  assert.equal(calls.length, 2);
});

test("GitLab targets, approval and connection generations follow only enabled instances", async () => {
  const actor = { ...scope, authEpoch: { node: 1, account: 2, botGrant: 3 }, permissions: () => scope.permissions };
  const other = { ...actor, botId: "beta" };
  const entry = id => ({ instanceId: id.repeat(32), baseUrl: `https://${id}.example.org`, nodeEpoch: 1,
    accountEpoch: 2, alias: null, disabledBots: [], token: "test-only" });
  const first = entry("a"), second = entry("b");
  let row = { revision: 1, value: [first, second] }, approved = 0;
  const store = { pendingCleanups: () => [], read: () => row,
    write(_kind, _account, _scope, _key, revision, value) { row = { revision: revision + 1, value }; return row.revision; } };
  const connectors = new BotAppConnections({ nodeId: scope.nodeId, gitlab: { enabled: true } }, store, {}, 1, Buffer.alloc(32));
  const options = { ...base, connectors, actor, consumeApproval: () => { approved++; } };
  const tools = createConnectorTools(options);
  assert.deepEqual(Object.keys(createConnectorTools({ ...options, gate: readOnly })), ["bot_gitlab_read"]);
  const list = { request: { action: "list_projects" } };
  assert.equal(tools.bot_gitlab_read.inputSchema.safeParse(list).success, false);
  const write = { request: { instanceId: first.instanceId, action: "create_issue", title: "test", projectId: 1 } };
  assert.equal(tools.bot_gitlab_write.inputSchema.safeParse(write).success, true);
  assert.equal(tools.bot_gitlab_write.inputSchema.safeParse({ request: { ...write.request, instanceId: "c".repeat(32) } }).success, false);
  const aVersion = connectors.turnVersion(actor), bVersion = connectors.turnVersion(other);
  const bTools = createConnectorTools({ ...options, actor: other, scope: { ...scope, botId: other.botId } });
  const toggle = botEnabled => connectors.gitlab(actor, { action: "toggle", revision: row.revision, instanceId: first.instanceId, botEnabled });
  await toggle(false);
  const single = createConnectorTools(options);
  assert.equal(single.bot_gitlab_read.inputSchema.safeParse(list).success, true);
  assert.ok(!definition(single.bot_gitlab_write).includes(first.instanceId));
  await toggle(true);
  assert.notEqual(connectors.turnVersion(actor), aVersion);
  assert.equal(connectors.turnVersion(other), bVersion);
  const listInstances = { request: { action: "list_instances" } };
  assert.equal((await bTools.bot_gitlab_read.execute(listInstances)).instances.length, 2);
  await assert.rejects(tools.bot_gitlab_write.execute(write), { code: "connector/conflict" });
  await assert.rejects(single.bot_gitlab_read.execute({ request: { action: "list_instances" } }), { code: "connector/conflict" });
  assert.equal(approved, 0);
  row = { revision: 4, value: [] };
  assert.deepEqual(createConnectorTools(options), {});
  row = { revision: 5, value: [{ ...first, generation: "reconnected" }, second] };
  await assert.rejects(bTools.bot_gitlab_read.execute(listInstances), { code: "connector/conflict" });
  assert.equal((await createConnectorTools(options).bot_gitlab_read.execute(listInstances)).instances.length, 2);
});

test("CTeam and vault calls are fenced by version, account, space and unattended mode", async () => {
  const actor = { ...scope };
  let version = "original", reads = 0;
  const connectors = {
    status: (_, kind) => kind !== "gitlab" ? { status: "connected" } : undefined,
    turnVersion: () => version,
    obsidianForTools: () => ({ revision: 1, value: { writePolicy: "always_ask" } }),
    readVault: async () => { version = "reconnected"; return { notes: ["private"] }; },
    useCteam: async () => { reads++; version = "revoked"; return { items: ["private"] }; },
  };
  const options = { ...base, actor, connectors, consumeApproval: () => assert.fail("stale approval") };
  assert.deepEqual(createConnectorTools({ ...options, actor: { ...actor, accountId: "other" } }), {});
  assert.deepEqual(Object.keys(createConnectorTools({ ...options, gate: readOnly })), ["bot_cteam_read"]);
  assert.deepEqual(Object.keys(createConnectorTools({ ...options, unattended: true })), ["bot_cteam_read", "bot_obsidian_read"]);
  const tools = createConnectorTools(options);
  await assert.rejects(tools.bot_obsidian_read.execute({ request: { action: "list_tree" } }), { code: "connector/not-connected" });
  await assert.rejects(tools.bot_obsidian_write.execute({ action: "append_note", path: "notes/a.md", content: "x" }), { code: "connector/not-connected" });
  await assert.rejects(tools.bot_cteam_read.execute({ request: { action: "lookup_by_code", code: "TASK-42" } }), { code: "connector/conflict" });
  assert.equal(reads, 0);
  const fresh = createConnectorTools(options);
  await assert.rejects(fresh.bot_cteam_read.execute({ request: { action: "lookup_by_code", code: "TASK-42" } }), { code: "connector/conflict" });
  assert.equal(reads, 1);
});
