import assert from "node:assert/strict";
import test from "node:test";
import {
  isBotVaultPath, parseBotCTeamConnectionResponse, parseBotGitLabConnectionResponse,
  parseBotObsidianConnectionResponse, parseBotRpcArgs, parseBotGoogleConnectionResponse,
  parseBotCliConnectionResponse, parseBotMailConnectionResponse, parseBotMcpConnectionResponse,
} from "../lib/index.js";

const instanceId = "0123456789abcdef0123456789abcdef";
const credentials = { accessToken: "fixture-token" };

test("connector actions use own data fields and share the same positive revision boundary", () => {
  const invalid = { get action() { throw new Error("action getter invoked"); } };
  for (const parse of [parseBotGoogleConnectionResponse, parseBotCliConnectionResponse, parseBotMailConnectionResponse,
    parseBotMcpConnectionResponse, parseBotCTeamConnectionResponse, parseBotGitLabConnectionResponse, parseBotObsidianConnectionResponse]) {
    assert.equal(parse(invalid), null);
  }
  for (const [kind, args] of [
    ["cteam", { action: "disconnect" }], ["gitlab", { action: "disconnect", instanceId }], ["obsidian", { action: "disconnect" }],
  ]) {
    const method = `bot/${kind}/connection`;
    const valid = { ...args, revision: Number.MAX_SAFE_INTEGER };
    assert.deepEqual(parseBotRpcArgs(method, valid), valid);
    for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      assert.throws(() => parseBotRpcArgs(method, { ...args, revision }), { code: "protocol/args-invalid" });
    }
  }
  for (const [method, legacyArgs] of [
    ["bot/google/connection", { action: "disconnect", revision: 1 }],
    ["bot/google/connection", { action: "grant", revision: 1, services: ["calendar"] }],
    ["bot/cli/connection", { action: "disconnect", connector: "github", revision: 1 }],
    ["bot/cli/connection", { action: "toggle", connector: "github", revision: 1, enabled: false }],
    ["bot/mail/connection", { action: "disconnect", provider: "qq", revision: 1 }],
    ["bot/mcp/connection", { action: "delete", serverId: `mcp_${"A".repeat(22)}`, revision: 1 }],
    ["bot/mcp/connection", { action: "toggle", serverId: `mcp_${"A".repeat(22)}`, revision: 1, enabled: false }],
  ]) {
    assert.throws(() => parseBotRpcArgs(method, legacyArgs), { code: "protocol/args-invalid" });
  }
});

test("connector attempt states stay distinct from connection states", () => {
  for (const [parse, action] of [[parseBotGoogleConnectionResponse, "status"], [parseBotCliConnectionResponse, "status"],
    [parseBotMcpConnectionResponse, "oauth_status"]]) {
    for (const state of ["pending", "connected", "failed", "expired", "cancelled"]) {
      assert.deepEqual(parse({ action, state }), { action, state });
    }
    assert.equal(parse({ action, state: "reauthorize" }), null);
  }
});

test("new connector RPCs accept only each action's exact fields", () => {
  const gitlab = { action: "connect", baseUrl: "https://forge.example.test", ...credentials, alias: "Fixture" };
  assert.deepEqual(parseBotRpcArgs("bot/gitlab/connection", gitlab), gitlab);
  assert.throws(() => parseBotRpcArgs("bot/gitlab/connection", { ...gitlab, accountId: "acc_other" }), { code: "protocol/args-invalid" });
  assert.throws(() => parseBotRpcArgs("bot/gitlab/connection", { action: "toggle", instanceId, revision: 1, botEnabled: 1 }), { code: "protocol/args-invalid" });
  assert.throws(() => parseBotRpcArgs("bot/cteam/connection", { action: "connect", userId: "reader", ...credentials, baseUrl: gitlab.baseUrl }), { code: "protocol/args-invalid" });
  const vault = { action: "connect", remoteUrl: "https://notes.example.test/vault.git", branch: "main", ...credentials, notesSubdir: "笔记/工作" };
  assert.deepEqual(parseBotRpcArgs("bot/obsidian/connection", vault), vault);
  for (const remoteUrl of ["file:///repo", "ssh://git@example.test/vault.git", "http://notes.example.test/vault.git"]) {
    assert.throws(() => parseBotRpcArgs("bot/obsidian/connection", { ...vault, remoteUrl }), { code: "protocol/args-invalid" });
  }
  for (const path of ["/notes", "../notes", "notes/%2e%2e", "notes\\x", "notes/.Git", "notes/.ＧＩＴ", "notes/.Obsidian", "notes/.. ", "notes/x：y"]) {
    assert.equal(isBotVaultPath(path), false, path);
  }
});

test("connector responses reject returned credentials and unexpected fields", () => {
  const common = { revision: 1, state: "connected", botEnabled: true };
  const gitlab = { ...common, instanceId, alias: null, baseUrl: "https://forge.example.test" };
  const cteam = { ...common, userId: "reader" };
  const vault = { ...common, remoteUrl: "https://notes.example.test/vault.git", branch: "main", notesSubdir: null, skillsSubdir: null, writePolicy: "always_ask" };
  assert.notEqual(parseBotGitLabConnectionResponse({ action: "list", connections: [gitlab] }), null);
  assert.equal(parseBotGitLabConnectionResponse({ action: "list", connections: [gitlab, gitlab] }), null);
  assert.equal(parseBotGitLabConnectionResponse({ action: "view", connection: { ...gitlab, ...credentials } }), null);
  assert.notEqual(parseBotCTeamConnectionResponse({ action: "connect", connection: cteam }), null);
  assert.equal(parseBotCTeamConnectionResponse({ action: "connect", connection: { ...cteam, ...credentials } }), null);
  assert.notEqual(parseBotObsidianConnectionResponse({ action: "sync", connection: vault, status: "conflict" }), null);
  assert.equal(parseBotObsidianConnectionResponse({ action: "sync", connection: { ...vault, gitDirectory: "/tmp/vault" }, status: "synced" }), null);
});
