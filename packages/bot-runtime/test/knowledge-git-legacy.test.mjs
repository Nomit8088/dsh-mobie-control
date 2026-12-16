import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { ObsidianVault } from "../lib/obsidian-vault.js";
import { git, knowledgeGitFixture } from "./knowledge-git-fixture.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotAppConnections } from "../lib/app-connections.js";
import { createAppConnectorTools } from "../lib/capabilities/app-connections.js";
import { BotLedger } from "../lib/ledger.js";

const actor = {
  nodeId: "bn_0123456789abcdef0123456789abcdef", accountId: `acc_${Buffer.alloc(16, 1).toString("base64url")}`,
  botId: "bot_fixture", authEpoch: { node: 1, account: 1 }, permissions: () => ({ connectors: true }),
};
const request = { action: "connect", remoteUrl: "https://fixture.invalid/research.git", branch: "main", accessToken: "fixture-token" };
const signal = new AbortController().signal;

async function legacy(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "cetus-legacy-"));
  const config = { dataDir, platformId: "fixture", platformOrigin: "https://platform.invalid", nodeId: actor.nodeId,
    obsidian: { enabled: true, syncIntervalSec: 0 } };
  const calls = [];
  const network = {
    resolve: async () => [{ address: "93.184.215.14", family: 4 }],
    obsidianVault: {
      test: async () => calls.push("test"), clone: async () => { calls.push("clone"); return { status: "synced" }; },
      list: async () => { calls.push("list"); return []; },
      sync: async () => { calls.push("sync"); return { status: "conflict", reason: "pending-local" }; },
      push: async () => { calls.push("push"); return { status: "pending" }; },
      writeNote: async () => calls.push("commit"), remove: async () => calls.push("remove"),
    },
  };
  let service, ledger;
  async function reopen() {
    await service?.close();
    ledger?.close();
    ledger = new BotLedger(join(dataDir, "db.sqlite"));
    service = new BotAppConnections(config, ledger.appConnections, ledger.skills, 10, Buffer.alloc(32, 9), network);
    return service;
  }
  t.after(async () => { await service.close(); ledger.close(); await rm(dataDir, { recursive: true, force: true }); });
  await reopen();
  const { connection } = await service.obsidian(actor, request);
  assert.equal(connection.writePolicy, "always_ask");
  calls.length = 0;
  return { service, calls, reopen, revision: connection.revision, dataDir, store: ledger.appConnections, vault: network.obsidianVault };
}

test("P0-07 ordinary legacy manual sync requests push on pending-local even with always_ask", async t => {
  const { service, calls, revision } = await legacy(t);
  await service.readVault(actor, { action: "list_tree" }, signal, revision);
  assert.deepEqual(calls.splice(0), ["sync", "list"]);
  await service.obsidian(actor, { action: "sync" });
  assert.deepEqual(calls, ["sync", "push"]);
});

test("protected repository blocks legacy sync, tools, stale approvals, reconnect and cleanup across restarts", async t => {
  const { service, calls, reopen, revision } = await legacy(t);
  const tools = connectors => createAppConnectorTools({ connectors, actor, signal, unattended: false, consumeApproval() {} });
  const old = tools(service);
  assert.ok(old.bot_obsidian_write);
  await service.protectKnowledgeGit(request.remoteUrl.replace(".git", "/"));
  const write = { action: "append_note", path: "notes/a.md", content: "fixture" };
  await assert.rejects(old.bot_obsidian_write.execute(write), { code: "connector/not-connected" });
  const current = await reopen();
  assert.deepEqual(tools(current), {});
  assert.deepEqual(createAppConnectorTools({ connectors: current, actor, signal, unattended: true }), {});
  assert.equal((await current.obsidian(actor, { action: "view" })).connection, null);
  for (const args of [{ action: "sync" }, { action: "test" }, { action: "disconnect", revision }, request,
    { action: "update_policy", revision, writePolicy: "auto_notes" }]) await assert.rejects(current.obsidian(actor, args));
  await assert.rejects(current.readVault(actor, { action: "list_tree" }, signal, revision));
  await assert.rejects(current.writeVault(actor, write, revision, true, signal));
  await current.revoke(actor.accountId, "all");
  await assert.rejects(current.obsidian(actor, { ...request, branch: "other" }));
  assert.deepEqual(calls, []);
  await current.obsidian(actor, { ...request, remoteUrl: "https://fixture.invalid/other.git" });
  assert.deepEqual(calls, ["test", "clone"]);
});

test("legacy pending-local response arriving after registration cannot request push", async t => {
  const { service, calls, vault } = await legacy(t);
  const entered = Promise.withResolvers();
  const held = Promise.withResolvers();
  vault.sync = async () => { entered.resolve(); return held.promise; };
  const pending = assert.rejects(service.obsidian(actor, { action: "sync" }));
  await entered.promise;
  const protect = service.protectKnowledgeGit(request.remoteUrl);
  held.resolve({ status: "conflict", reason: "pending-local" });
  await Promise.all([pending, protect]);
  assert.deepEqual(calls, []);
});

test("registration waits for an in-flight first clone and isolates its unpublished container", async t => {
  const { service, calls, vault, dataDir } = await legacy(t);
  const other = { ...actor, accountId: `acc_${Buffer.alloc(16, 2).toString("base64url")}` };
  const container = join(dataDir, "accounts", other.accountId, "obsidian");
  const entered = Promise.withResolvers();
  const held = Promise.withResolvers();
  vault.clone = async () => {
    entered.resolve();
    await held.promise;
    await mkdir(container, { recursive: true });
    await writeFile(join(container, "pending.md"), "first clone");
    return { status: "synced" };
  };
  const connecting = assert.rejects(service.obsidian(other, request));
  await entered.promise;
  const protect = service.protectKnowledgeGit(request.remoteUrl);
  held.resolve();
  await protect;
  assert.equal(await readFile(join(`${container}-quarantine-0`, "pending.md"), "utf8"), "first clone");
  await connecting;
  assert.equal((await service.obsidian(other, { action: "view" })).connection, null);
  assert.deepEqual(calls, ["test"]);
});

test("cleanup with a cleared legacy connection cannot discard an unclassified checkout", async t => {
  const { service, calls, store, dataDir, revision, reopen } = await legacy(t);
  const container = join(dataDir, "accounts", actor.accountId, "obsidian");
  await mkdir(container, { recursive: true });
  await writeFile(join(container, "pending.md"), "unclassified");
  store.disconnectObsidian(actor.accountId, revision);
  await service.protectKnowledgeGit(request.remoteUrl);
  await (await reopen()).drainCleanups();
  assert.deepEqual(calls, []);
  assert.equal(await readFile(join(`${container}-quarantine-${revision + 1}`, "pending.md"), "utf8"), "unclassified");
});

test("legacy migration keeps unpublished history, dirty worktree and interrupted copies through durable cleanup", async t => {
  const f = await knowledgeGitFixture(t);
  await mkdir(join(f.workspace, "skills"));
  await writeFile(join(f.workspace, "skills/guide.md"), "---\nslug: old-guide\nname: Old guide\n---\nSynthetic instructions.\n");
  const upstream = await f.advance("published");
  const config = { dataDir: f.dataDir, platformId: "fixture", platformOrigin: "https://platform.invalid", nodeId: actor.nodeId,
    obsidian: { enabled: true } };
  const ledger = new BotLedger(join(f.dataDir, "db.sqlite"));
  const open = () => new BotAppConnections(config, ledger.appConnections, ledger.skills, 10, Buffer.alloc(32, 9), {
    resolve: async () => [{ address: f.remote.pinnedIp, family: 4 }], obsidianVault: new ObsidianVault(f),
  });
  let service = open();
  t.after(async () => { await service.close(); ledger.close(); });
  const { connection } = await service.obsidian(actor, { ...request, remoteUrl: f.remote.url, skillsSubdir: "skills", writePolicy: "auto_notes" });
  assert.equal(ledger.skills.getBySlug(actor.accountId, "old-guide").source, "obsidian");
  const container = join(f.dataDir, "accounts", actor.accountId, "obsidian");
  const root = join(container, "vault");
  await writeFile(join(root, "notes/same.md"), "pending");
  await git(root, "commit", "-am", "Fixture pending");
  const local = await git(root, "rev-parse", "HEAD");
  await writeFile(join(root, "notes/same.md"), "dirty");
  for (const name of ["backup", "stage"]) {
    await mkdir(join(container, name));
    await writeFile(join(container, name, "pending.md"), name);
  }
  ledger.appConnections.queueCleanup(actor.accountId, "vault");
  f.commands.length = 0;
  await service.protectKnowledgeGit(f.remote.url);
  await service.close();
  service = open();
  await service.drainCleanups();
  assert.equal(ledger.skills.getBySlug(actor.accountId, "old-guide"), null);
  assert.equal((await service.obsidian(actor, { action: "view" })).connection, null);
  await assert.rejects(service.obsidian(actor, { ...request, remoteUrl: f.remote.url }));
  assert.deepEqual(f.commands, []);
  const archive = `${container}-quarantine-${connection.revision}`;
  assert.equal(await git(join(archive, "vault"), "rev-parse", "HEAD"), local);
  assert.equal(await git(f.bare, "rev-parse", "HEAD"), upstream);
  assert.equal(await readFile(join(archive, "vault/notes/same.md"), "utf8"), "dirty");
  for (const name of ["backup", "stage"]) assert.equal(await readFile(join(archive, name, "pending.md"), "utf8"), name);
});

test("old interactive and unattended readers cannot follow an account to a replacement vault", async t => {
  const { service, calls } = await legacy(t);
  const readers = [true, false].map(unattended => createAppConnectorTools({ connectors: service, actor, signal, unattended }).bot_obsidian_read);
  await service.protectKnowledgeGit(request.remoteUrl);
  await service.obsidian(actor, { ...request, remoteUrl: "https://fixture.invalid/other.git" });
  calls.length = 0;
  for (const reader of readers) {
    await assert.rejects(reader.execute({ request: { action: "list_tree" } }), { code: "connector/not-connected" });
  }
  assert.deepEqual(calls, []);
});
