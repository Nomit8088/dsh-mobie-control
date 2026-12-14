import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseBotManagedSkillListResponse } from "@dsh-mobile/protocol";
import { BotLedger, BotManagedSkills, BotPlatformSync, BotSkillInventoryCache, BotSkillManager, PlatformSyncHttpError, projectBotSkill } from "../lib/index.js";

const id = n => `skill_${String(n).padStart(32, "0")}`;
const space = { accountId: "acc_A", botId: "bot_A", spaceId: `space_${"1".repeat(32)}`, resources: ["notes.read"] };
const target = { targetKind: "node", targetId: "node-A", accountId: space.accountId, botId: space.botId, spaceId: space.spaceId };
const files = ["SKILL.md", "manifest.yaml"].map(path => ({ path, digest: "a".repeat(64), bytes: 10 }));
function fixture(n, slug, patch = {}) {
  return {
    delivery: { target, skillId: id(n), grantEpoch: 1, policyRevision: 2 },
    ownerKind: "shared", directory: "/private/never-expose", body: `Instructions ${n} {{VAULT_ROOT}}`,
    manifest: { schema: 1, slug, name: slug, description: "Safe", modelInvocable: true, version: "v1", platforms: ["linux", "darwin", "windows"],
      executors: ["bot"], requiredConnectors: [], resources: [], requiresSkills: [], files, ...patch },
  };
}

function setup(t, items, dispatch) {
  const dir = mkdtempSync(join(tmpdir(), "managed-bot-"));
  const live = { session: true, allowed: true, epoch: 1, connector: true };
  const admission = {
    nodeId: target.targetId,
    managedSkillSpace: (account, bot) => account === space.accountId && bot === space.botId ? space : undefined,
    checkAccountBotAccess: () => ({ allowed: live.allowed, policy: { policyRevision: 2, grants: [{ ...space, status: "enabled", grantEpoch: live.epoch }] } }),
  };
  const ctx = { accountId: space.accountId, botId: space.botId, managedSkillSpaceId: space.spaceId, permissions: { connectors: true },
    managedAccess: () => live.session, managedConnector: () => live.connector, isConnectorAuthorized: () => live.connector };
  let ledger;
  function open() {
    ledger?.close();
    ledger = new BotLedger(join(dir, "ledger.sqlite"));
    const managed = dispatch ? new BotManagedSkills(admission, ledger.skills, () => items, () => [], dispatch)
      : new BotManagedSkills(admission, ledger.skills, () => items);
    const skills = new BotSkillManager({ store: ledger.skills, managed });
    return { skills, managed, ledger };
  }
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  return { ...open(), open, ctx, live };
}

test("managed projection accepts only the signed declarative entry and rejects unsafe content", () => {
  const item = fixture(1, "safe");
  assert.equal(projectBotSkill(item), item.body);
  for (const body of ["See /Users/test/key", "C:\\secret", "<script>alert(1)</script>", "```bash\n#!/bin/sh\n```", "---\nrequiredConnectors: [gitlab]\n---\nMore", "---\nslug: other\n---\nMore"]) {
    assert.throws(() => projectBotSkill({ ...item, body }));
  }
  for (const patch of [{ modelInvocable: false }, { executors: ["dsh"] }, { files: [...files, { path: "scripts/run.sh" }] }]) {
    assert.throws(() => projectBotSkill(fixture(1, "safe", patch)));
  }
});

test("management and direct reads share scope, live dependencies, resource and connector checks", t => {
  const dep = fixture(2, "dep", { requiredConnectors: ["gitlab"], resources: ["notes.read"] });
  const items = [fixture(1, "root", { requiresSkills: [id(2)] }), dep, fixture(3, "blocked", { resources: ["notes.write"] }),
    fixture(4, "user-only", { modelInvocable: false }), fixture(5, "cycle", { requiresSkills: [id(5)] })];
  const { ctx, skills, managed, live } = setup(t, items);
  const catalog = () => skills.getPromptCatalog(ctx, []).map(s => s.slug);
  const read = key => skills.readForTool(ctx, [], key);
  const deny = () => {
    assert.deepEqual(catalog(), []);
    for (const key of ["root", id(1), "dep", id(2), "blocked", "user-only", "cycle"]) assert.throws(() => read(key));
  };
  assert.deepEqual(catalog(), ["root", "dep"]);
  assert.equal(read(id(1)).content, "Instructions 1 vault:/");
  const list = managed.list(ctx);
  assert.ok(parseBotManagedSkillListResponse({ skills: list }));
  assert.deepEqual(list[0].requiredConnectors, ["gitlab"]);
  assert.equal(list.find(s => s.slug === "blocked").unavailableReason, "resource");
  assert.equal(list.find(s => s.slug === "cycle").unavailableReason, "dependency");
  assert.ok(!JSON.stringify(list).match(/private|Instructions|user-only/));
  live.connector = false;
  deny();
  live.connector = true;
  for (const key of ["spaceId", "accountId", "botId", "targetId"]) {
    dep.delivery.target = { ...target, [key]: "other" };
    deny();
  }
  dep.delivery.target = target;
  live.epoch++;
  deny();
  assert.ok(managed.catalog(ctx).reserved.has("root"), "expired managed authority still excludes a public namesake");
  live.epoch--;
  live.allowed = false;
  deny();
  live.session = false;
  assert.throws(() => read(id(1)));
  assert.throws(() => managed.list(ctx));
  assert.throws(() => managed.list({ ...ctx, managedSkillSpaceId: "other" }));
});

test("stable choice survives restart and disabled entries cannot fall back to a same-slug skill", t => {
  const items = [fixture(1, "same"), { ...fixture(2, "same"), ownerKind: "personal" }, fixture(3, "dependent", { requiresSkills: [id(1)] })];
  const { ctx, skills, managed, open } = setup(t, items);
  skills.upsertPrivateSkill(ctx, [], { slug: "same", content: "Legacy" });
  const old = { ...ctx, managedSkillSpaceId: undefined };
  assert.equal(skills.readForTool(old, [], "same").content, "Legacy");
  assert.match(skills.readForTool(ctx, [], "same").content, /Instructions 2/);
  assert.throws(() => skills.readForTool(ctx, [], id(1)));
  const change = { spaceId: space.spaceId, skillId: id(1), enabled: true, expectedRevision: 0 };
  assert.throws(() => managed.set(ctx, { ...change, spaceId: "other" }));
  assert.equal(managed.set(ctx, change).revision, 1);
  assert.throws(() => managed.set(ctx, change), { code: "skill/conflict" });
  assert.match(skills.readForTool(ctx, [], "same").content, /Instructions 1/);
  assert.ok(skills.readForTool(ctx, [], "dependent"));
  managed.set(ctx, { ...change, expectedRevision: 1, enabled: false });
  const reopened = open();
  assert.deepEqual(reopened.skills.getPromptCatalog(ctx, []), []);
  for (const key of ["same", id(1), id(2), "dependent"]) assert.throws(() => reopened.skills.readForTool(ctx, [], key));
  assert.equal(reopened.skills.getSkill(old, [], "same").content, "Legacy");
  assert.equal(reopened.managed.list(ctx)[0].revision, 2);
  reopened.ledger.purgeUserRecords(ctx.botId, ctx.accountId);
  assert.equal(reopened.managed.list(ctx)[0].revision, 0);
});

test("long skill descriptions are cut to the Bot limit in summaries, dispatch rows and the prompt catalog", t => {
  const long = "长".repeat(1024);
  const inventory = { state: "ok", items: [{ skillId: id(9), accountId: space.accountId, slug: "remote", name: "remote", description: long,
    version: "p.1", requiredConnectors: [], bots: [{ botId: space.botId, spaceId: space.spaceId }], hosts: [] }] };
  const source = { inventory: () => inventory, hosts: () => [] };
  const { ctx, skills, managed } = setup(t, [fixture(1, "verbose", { description: long })], source);
  const list = managed.list({ ...ctx, managedDispatch: true });
  assert.ok(parseBotManagedSkillListResponse({ skills: list }));
  for (const row of list) assert.equal([...row.description].length, 320);
  assert.equal([...skills.getPromptCatalog(ctx, [])[0].description].length, 320);
});

const hostId = n => `h_${String(n).repeat(32).slice(0, 32)}`;
function dispatchItem(n, slug, patch = {}) {
  return { skillId: id(n), accountId: space.accountId, slug, name: slug, description: "Runs on a computer", version: "p.1",
    requiredConnectors: [], bots: [{ botId: space.botId, spaceId: space.spaceId }], hosts: [], ...patch };
}

function dispatchSetup(t, items, inventory) {
  const state = { inventory, hosts: [{ hostId: hostId(1), displayName: "Office Mac", displayAlias: null },
    { hostId: hostId(2), displayName: "raw-name", displayAlias: "  Home PC  " }] };
  const source = { inventory: () => state.inventory, hosts: (account, bot) => account === space.accountId && bot === space.botId ? state.hosts : [] };
  const base = setup(t, items, source);
  return { ...base, state, dctx: { ...base.ctx, managedDispatch: true } };
}

test("dispatch rows appear only for connections that negotiated the dispatch view", t => {
  const items = [fixture(1, "direct")];
  const inventory = { state: "ok", items: [dispatchItem(2, "remote", { hosts: [{ hostId: hostId(1), installed: true }] })] };
  const { ctx, dctx, managed } = dispatchSetup(t, items, inventory);
  const legacy = setup(t, items);
  assert.deepEqual(managed.list(ctx), legacy.managed.list(legacy.ctx));
  assert.equal(JSON.stringify(managed.list(ctx)), JSON.stringify(legacy.managed.list(legacy.ctx)));
  assert.throws(() => managed.set(ctx, { spaceId: space.spaceId, skillId: id(2), enabled: true, expectedRevision: 0 }), { code: "skill/not-found" });
  const list = managed.list(dctx);
  assert.equal(list.length, 2);
  assert.ok(parseBotManagedSkillListResponse({ skills: list }));
  assert.deepEqual(list[1], { skillId: id(2), slug: "remote", spaceId: space.spaceId, name: "remote", description: "Runs on a computer",
    version: "p.1", enabled: false, available: true, revision: 0, requiredConnectors: [], resources: [], requiresSkills: [],
    mode: "dispatch", missing: [], missingConnectors: [], hosts: [{ hostId: hostId(1), name: "Office Mac", installed: true },
      { hostId: hostId(2), name: "Home PC", installed: false }] });
});

test("dispatch rows report missing connectors, computers and installs", t => {
  const inventory = { state: "ok", items: [
    dispatchItem(1, "needs-git", { requiredConnectors: ["gitlab", "dsh"], hosts: [{ hostId: hostId(1), installed: true }] }),
    dispatchItem(2, "not-installed", { hosts: [{ hostId: hostId(1), installed: false }, { hostId: hostId(9), installed: true }] }),
    dispatchItem(3, "other-account", { accountId: "acc_B" }),
    dispatchItem(4, "other-bot", { bots: [{ botId: "bot_B", spaceId: space.spaceId }] }),
    dispatchItem(5, "other-space", { bots: [{ botId: space.botId, spaceId: `space_${"2".repeat(32)}` }] }),
  ] };
  const { dctx, managed, live, state } = dispatchSetup(t, [], inventory);
  const row = slug => {
    const list = managed.list(dctx);
    assert.ok(parseBotManagedSkillListResponse({ skills: list }));
    return list.find(item => item.slug === slug);
  };
  assert.deepEqual(managed.list(dctx).map(item => item.slug), ["needs-git", "not-installed"]);
  assert.deepEqual([row("needs-git").missing, row("needs-git").available], [[], true]);
  assert.deepEqual(row("not-installed").missing, ["not-installed"]);
  assert.deepEqual(row("not-installed").hosts.map(h => h.installed), [false, false]);
  live.connector = false;
  assert.deepEqual([row("needs-git").missing, row("needs-git").missingConnectors, row("needs-git").available], [["connector"], ["gitlab"], false]);
  assert.deepEqual(row("needs-git").requiredConnectors, ["gitlab", "dsh"]);
  state.hosts = [];
  assert.deepEqual([row("needs-git").missing, row("needs-git").hosts], [["connector", "dsh-host"], []]);
  assert.deepEqual(row("not-installed").missing, ["dsh-host"]);
  live.connector = true;
  assert.deepEqual(row("needs-git").missing, ["dsh-host"]);
  assert.equal(row("needs-git").unavailableReason, undefined);
});

test("dispatch rows have no switch and never enter the prompt catalog", t => {
  const inventory = { state: "ok", items: [dispatchItem(2, "remote", { hosts: [{ hostId: hostId(1), installed: true }] })] };
  const { dctx, managed, skills } = dispatchSetup(t, [fixture(1, "direct")], inventory);
  for (const enabled of [true, false]) {
    assert.throws(() => managed.set(dctx, { spaceId: space.spaceId, skillId: id(2), enabled, expectedRevision: 0 }), { code: "permission/denied" });
  }
  assert.equal(managed.list(dctx).find(item => item.slug === "remote").revision, 0);
  assert.deepEqual(skills.getPromptCatalog(dctx, []).map(s => s.slug), ["direct"]);
  for (const key of ["remote", id(2)]) assert.throws(() => skills.readForTool(dctx, [], key));
  assert.equal(managed.set(dctx, { spaceId: space.spaceId, skillId: id(1), enabled: false, expectedRevision: 0 }).revision, 1);
});

test("dispatch rows skip installed managed skills and report unknown inventory", t => {
  const inventory = { state: "unknown", items: [dispatchItem(1, "direct"), dispatchItem(2, "stale", { hosts: [{ hostId: hostId(1), installed: true }] })] };
  const { dctx, managed, state } = dispatchSetup(t, [fixture(1, "direct")], inventory);
  const list = managed.list(dctx);
  assert.ok(parseBotManagedSkillListResponse({ skills: list }));
  assert.deepEqual(list.map(item => [item.slug, item.mode]), [["direct", undefined], ["stale", "dispatch"]]);
  assert.deepEqual([list[1].missing, list[1].available], [["unknown"], false]);
  state.hosts = [];
  assert.deepEqual(managed.list(dctx)[1].missing, ["dsh-host", "unknown"]);
});

test("inventory cache marks failures unknown without dropping the last known rows", async () => {
  const nodeId = `bn_${"c".repeat(32)}`;
  const item = { skillId: id(7), accountId: `acc_${"A".repeat(22)}`, slug: "remote", name: "Remote", description: "Runs on a computer",
    version: "p.1", requiredConnectors: [], bots: [{ botId: "bot_A", spaceId: space.spaceId }], hosts: [{ hostId: hostId(1), installed: true }] };
  const calls = [];
  let reply = () => { const error = new Error("not found"); error.status = 404; throw error; };
  const cache = new BotSkillInventoryCache(nodeId, async body => { calls.push(body); return reply(); });
  assert.deepEqual(cache.current(), { state: "unknown", items: [] });
  await cache.refresh();
  assert.deepEqual(cache.current(), { state: "unknown", items: [] });
  assert.deepEqual(calls, [{ targetId: nodeId }]);
  reply = () => ({ items: [item] });
  await cache.refresh();
  assert.deepEqual(cache.current(), { state: "ok", items: [item] });
  for (const bad of [{ items: [{ ...item, extra: 1 }] }, null, { items: "x" }]) {
    reply = () => bad;
    await cache.refresh();
    assert.deepEqual(cache.current(), { state: "unknown", items: [item] });
  }
  reply = () => { throw Object.assign(new Error("bad request"), { status: 400 }); };
  await cache.refresh();
  assert.equal(cache.current().state, "unknown");
  reply = () => ({ items: [] });
  await cache.refresh();
  assert.deepEqual(cache.current(), { state: "ok", items: [] });
});

test("node sync asks the inventory after every skill round and keeps the sync result", async t => {
  const dir = mkdtempSync(join(tmpdir(), "managed-inventory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const nodeId = `bn_${"d".repeat(32)}`;
  const sync = new BotPlatformSync({
    config: { nodeId, dataDir: dir, platformId: "plat", platformOrigin: "https://gateway.invalid", skills: { managedSpaces: [space] } },
    nodeKeyPair: {}, ledger: {}, admission: { modelCatalog: {}, getKeyset: () => null, getNodeCapabilities: () => ({}) },
  });
  const calls = [];
  let reply = () => { throw new PlatformSyncHttpError(404, "http_404"); };
  t.mock.method(sync, "authenticatedNodeRequest", async opts => { calls.push([opts.path, opts.body]); return { status: 200, body: reply() }; });
  assert.deepEqual(sync.skillInventory(), { state: "unknown", items: [] });
  // An old Gateway fails the round with 404. The inventory still runs after it and the sync error still surfaces.
  await assert.rejects(sync.syncSkillsOnce());
  assert.deepEqual(calls.map(([path]) => path.split("/").pop()), ["plan", "inventory"]);
  assert.deepEqual(calls[1], ["/api/v1/bot-nodes/resources/skills/inventory", { targetId: nodeId }]);
  assert.equal(sync.skillInventory().state, "unknown");
  reply = () => ({ items: [] });
  await assert.rejects(sync.syncSkillsOnce());
  assert.deepEqual(sync.skillInventory(), { state: "ok", items: [] });
  assert.deepEqual(calls.map(([path]) => path.split("/").pop()), ["plan", "inventory", "plan", "inventory"]);
});
