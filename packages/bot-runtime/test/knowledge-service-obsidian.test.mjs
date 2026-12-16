import assert from "node:assert/strict";
import { readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parseBotKnowledgeListResponse, parseBotKnowledgeQueryResponse, parseBotKnowledgeSyncResponse } from "@dsh-mobile/protocol";
import { getKnowledgeGitRoot } from "../lib/knowledge-git.js";
import { IDS, serviceFixture } from "./knowledge-service-fixture.mjs";

const denied = reason => ({ code: "permission/denied", message: `knowledge/${reason}` });
const scope = { code: "permission/denied", message: "scope/denied" };
const note = { ref: "notes/same.md" };

async function view(f, libraryId) {
  const list = await f.call("bot/knowledge/list", IDS.dev);
  assert.ok(parseBotKnowledgeListResponse(list));
  return list.items.find(item => item.libraryId === libraryId);
}

async function sync(f, libraryId) {
  const result = await f.call("bot/knowledge/sync", IDS.dev, { libraryId });
  assert.ok(parseBotKnowledgeSyncResponse(result));
  return result;
}

function replicaRoot(f, libraryId) {
  const row = f.db.prepare("SELECT * FROM knowledge_replicas WHERE library_id = ? AND status = 'active'").get(libraryId);
  return getKnowledgeGitRoot({ dataDir: f.dataDir, storageKey: row.binding_key,
    remote: { url: row.remote_url, branch: row.branch, pinnedIp: "192.0.2.1" }, notesSubdir: row.notes_subdir ?? undefined });
}

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

test("two libraries stay isolated: same-name notes, search, tools and fast-forward; zero commits and pushes", async t => {
  const f = await serviceFixture(t);
  await f.apply();
  assert.deepEqual(f.protectedUrls.sort(), [f.repos[IDS.libA].url, f.repos[IDS.libB].url].sort());
  // Attached but not yet verified: nothing is readable and no tool is offered.
  assert.equal((await view(f, IDS.libA)).state, "unconnected");
  assert.equal((await view(f, IDS.libA)).reason, "unverified");
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note }), denied("unverified"));
  assert.deepEqual(f.service.tools(f.route(IDS.dev), { unattended: true }), {});

  assert.equal((await sync(f, IDS.libA)).status, "updated");
  assert.equal((await sync(f, IDS.libB)).status, "updated");
  const a = await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note });
  assert.ok(parseBotKnowledgeQueryResponse(a));
  assert.equal(a.freshness, "fresh");
  assert.match(a.items[0].content, /ZQXOBSA/);
  assert.doesNotMatch(a.items[0].content, /ZQXOBSB/);
  const b = await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libB, ...note });
  assert.match(b.items[0].content, /ZQXOBSB/);
  assert.deepEqual((await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, query: "ZQXOBSB" })).items, []);
  // Paths outside notesSubdir and traversal are refused.
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ref: "outside.md" }), denied("denied"));
  const v = await view(f, IDS.libA);
  assert.equal(v.state, "ready");
  assert.deepEqual(v.actions, ["read", "sync"]);
  assert.equal(typeof v.lastSyncedAt, "number");

  const tools = f.service.tools(f.route(IDS.dev), { unattended: true });
  assert.deepEqual(Object.keys(tools).sort(), ["bot_knowledge_read", "bot_knowledge_search"]);
  const search = await tools.bot_knowledge_search.execute({ query: "ZQXOBSB" }, {});
  assert.deepEqual(search.results.map(r => [r.libraryId, r.freshness, r.items.length]), [[IDS.libA, "fresh", 0], [IDS.libB, "fresh", 1]]);
  const read = await tools.bot_knowledge_read.execute({ ref: search.results[1].items[0].ref }, {});
  assert.equal(read.libraryId, IDS.libB);
  assert.match(read.content, /ZQXOBSB/);
  // The personal space's tools never include these libraries.
  assert.deepEqual(f.service.tools(f.route(IDS.personal), { unattended: false }), {});

  const head = await f.repos[IDS.libA].advance("# same\nZQXOBSA changed");
  assert.equal((await sync(f, IDS.libA)).status, "updated");
  assert.equal((await sync(f, IDS.libA)).status, "unchanged");
  assert.match((await tools.bot_knowledge_read.execute({ ref: `${IDS.libA}/notes/same.md` }, {})).content, /changed/);
  assert.equal(await f.runGit(replicaRoot(f, IDS.libA), "rev-parse", "HEAD"), head);
  assert.equal(f.commands.filter(c => c === "commit" || c === "push").length, 0);
});

test("manual sync with a local commit returns conflict without pushing; revocation keeps unpublished work held", async t => {
  const f = await serviceFixture(t);
  await f.apply();
  await sync(f, IDS.libA);
  const root = replicaRoot(f, IDS.libA);
  await writeFile(join(root, "notes/same.md"), "local work");
  await f.runGit(root, "add", "notes/same.md");
  await f.runGit(root, "commit", "-m", "fixture-only local commit");
  const local = await f.runGit(root, "rev-parse", "HEAD");
  await f.repos[IDS.libA].advance("# same\nremote moved");
  const result = await sync(f, IDS.libA);
  assert.equal(result.status, "conflict");
  assert.equal(result.library.state, "conflict");
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note }), denied("unverified"));
  assert.equal(f.commands.filter(c => c === "commit" || c === "push").length, 0);
  assert.notEqual(await f.runGit(f.repos[IDS.libA].bare, "rev-parse", "HEAD"), local);

  // Revoke library A: the replica holds a local commit, so it is kept and marked, never pushed or erased.
  f.grants.spaces[IDS.dev].resources = f.grants.spaces[IDS.dev].resources.filter(r => r.resourceId !== IDS.libA);
  f.grants.spaces[IDS.dev].revision++;
  await f.apply();
  const held = f.db.prepare("SELECT status FROM knowledge_replicas WHERE library_id = ?").all(IDS.libA).map(r => r.status);
  assert.ok(held.includes("held"));
  assert.equal(await f.runGit(root, "rev-parse", "HEAD"), local);
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note }), scope);
  // B was re-attached under the new space revision and must be synced again before reads.
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libB, ...note }), denied("unverified"));
  await sync(f, IDS.libB);
  assert.match((await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libB, ...note })).items[0].content, /ZQXOBSB/);
});

test("offline sync serves the last verified copy as stale; authentication failure and revocation close the cache", async t => {
  const f = await serviceFixture(t);
  await f.apply();
  const first = await sync(f, IDS.libA);
  f.gitControl.failure = "offline";
  const offline = await sync(f, IDS.libA);
  assert.equal(offline.status, "offline");
  assert.equal(offline.library.state, "stale");
  assert.equal(offline.library.lastSyncedAt, first.library.lastSyncedAt);
  const stale = await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note });
  assert.equal(stale.freshness, "stale");
  assert.equal(stale.lastSyncedAt, first.library.lastSyncedAt);
  const tools = f.service.tools(f.route(IDS.dev), { unattended: true });
  const searched = await tools.bot_knowledge_search.execute({ query: "ZQXOBSA" }, {});
  assert.equal(searched.results[0].freshness, "stale");

  f.gitControl.failure = "authentication-failed";
  await assert.rejects(f.call("bot/knowledge/sync", IDS.dev, { libraryId: IDS.libA }), denied("denied"));
  assert.equal((await view(f, IDS.libA)).state, "revoked");
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note }), denied("unverified"));
  f.gitControl.failure = undefined;
  await sync(f, IDS.libA);
  const root = replicaRoot(f, IDS.libA);
  assert.ok(await exists(root));

  // Clean revocation removes the replica directory and the cached tool stops working.
  f.grants.spaces[IDS.dev].resources = f.grants.spaces[IDS.dev].resources.filter(r => r.resourceId !== IDS.libA);
  f.grants.spaces[IDS.dev].revision++;
  await f.apply();
  assert.equal(await exists(root), false);
  assert.deepEqual(f.db.prepare("SELECT status FROM knowledge_replicas WHERE library_id = ?").all(IDS.libA), []);
  await assert.rejects(tools.bot_knowledge_read.execute({ ref: `${IDS.libA}/notes/same.md` }, {}), /scope\/denied/);
});

test("restart with the same SQLite and data directory requires a new sync; stale revision directories are reclaimed", async t => {
  const f = await serviceFixture(t);
  await f.apply();
  await sync(f, IDS.libA);
  const before = replicaRoot(f, IDS.libA);
  await f.restart();
  await f.apply();
  assert.equal(replicaRoot(f, IDS.libA), before);
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note }), denied("unverified"));
  assert.deepEqual(f.service.tools(f.route(IDS.dev), { unattended: false }), {});
  assert.equal((await sync(f, IDS.libA)).status, "unchanged");
  assert.match((await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note })).items[0].content, /ZQXOBSA/);

  // A grant change while the node is down: the old revision directory is removed on the next apply.
  await f.restart();
  f.grants.spaces[IDS.dev].resources = f.grants.spaces[IDS.dev].resources.map(r => ({ ...r, revision: r.revision + 1 }));
  f.grants.spaces[IDS.dev].revision++;
  await f.apply();
  assert.equal(await exists(before), false);
  assert.notEqual(replicaRoot(f, IDS.libA), before);
  const containers = await readdir(join(f.dataDir, "knowledge-git", "accounts"));
  // The old revision left nothing behind; new revisions exist only in the manifest until synced.
  assert.deepEqual(containers, []);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM knowledge_replicas WHERE status = 'active'").get().n, 2);
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note }), denied("unverified"));

  // The Notion credential survives the restart (sealed in SQLite); the replica cache does not.
  await f.connectNotion(["root-a"]);
  await f.restart();
  await f.apply();
  assert.equal((await f.call("bot/knowledge/list", IDS.personal)).items[0].state, "ready");
});

test("disabled service exposes nothing", async t => {
  const f = await serviceFixture(t, { obsidian: false });
  const { BotKnowledgeService } = await import("../lib/knowledge-service.js");
  const { randomBytes } = await import("node:crypto");
  const off = new BotKnowledgeService({ db: f.db, key: randomBytes(32), dataDir: f.dataDir, config: { enabled: false },
    legacy: { async protectKnowledgeGit() { throw new Error("must not run"); } } });
  await off.applyPolicy([f.derive()]);
  assert.equal(off.connection(IDS.accountId, IDS.botId, IDS.personal, IDS.notionLib), undefined);
  await assert.rejects(off.handle("bot/knowledge/list", f.session(IDS.personal), { threadId: "t", spaceId: IDS.personal }),
    { code: "capability/unavailable" });
  assert.deepEqual(off.tools(f.route(IDS.personal), { unattended: false }), {});
  assert.equal(off.transferWriter(), undefined);
  assert.equal((await off.handleOAuthCallback(new URL("http://127.0.0.1/oauth/notion/callback?state=x&code=y"))).status, 404);
});

test("node-held libraries belong to the listed accounts and Bots only: others get nothing cloned, protected or read", async t => {
  const f = await serviceFixture(t);
  const other = { accountId: "acc_kb_attacker", botId: "bot_kb_attacker", spaceId: "space_kb_attacker" };
  // A validly signed policy of another account that names the owner's libraryId.
  const attackerPolicy = () => {
    const live = f.service.connection(other.accountId, other.botId, other.spaceId, IDS.libA)
      ?? { connectionId: `pending:${IDS.libA}`, connectionRevision: 1, connected: false };
    return {
      platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: other.accountId, botId: other.botId, ownerAccountId: other.accountId,
      revision: 1, spaces: [{ spaceId: other.spaceId, kind: "technical", revision: 1, enabled: true, egress: false, resources: [] }],
      bindings: [{ platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: other.accountId, botId: other.botId, spaceId: other.spaceId,
        libraryId: IDS.libA, provider: "obsidian", connectionId: live.connectionId, connectionRevision: live.connectionRevision,
        policyRevision: 1, bindingRevision: 1, enabled: true, connected: live.connected, actions: ["read", "sync"] }],
    };
  };
  const session = () => () => ({
    threadId: `manage:${other.spaceId}`, sessionId: "login_attacker", scopeRevision: 1, platformId: IDS.platformId, nodeId: IDS.nodeId,
    accountId: other.accountId, botId: other.botId, spaceId: other.spaceId, private: true, owner: true, capability: true,
    connectors: true, bindings: attackerPolicy().bindings,
  });
  const args = { threadId: "t", spaceId: other.spaceId, libraryId: IDS.libA };

  // Only the attacker's policy: no clone, no legacy protection, no manifest row.
  await f.service.applyPolicy([attackerPolicy()]);
  assert.deepEqual(f.protectedUrls, []);
  assert.equal(f.service.connection(other.accountId, other.botId, other.spaceId, IDS.libA), undefined);
  // Both together: only the owner's replica exists.
  await f.service.applyPolicy([f.derive(), attackerPolicy()]);
  await sync(f, IDS.libA);
  assert.equal(f.protectedUrls.length, 2);
  await assert.rejects(f.service.handle("bot/knowledge/sync", session(), args), { code: "capability/unavailable" });
  await assert.rejects(f.service.handle("bot/knowledge/query", session(), { ...args, ref: "notes/same.md" }), { code: "capability/unavailable" });
  await assert.rejects(f.service.handle("bot/knowledge/query", session(), { ...args, query: "ZQXOBSA" }), { code: "capability/unavailable" });
  const list = await f.service.handle("bot/knowledge/list", session(), { threadId: "t", spaceId: other.spaceId });
  assert.deepEqual(list.items, [{ libraryId: IDS.libA, spaceId: other.spaceId, provider: "obsidian", actions: [], state: "unconnected",
    reason: "unavailable", revision: 1 }]);
  assert.deepEqual(f.service.tools({ spaceId: other.spaceId, knowledge: session() }, { unattended: false }), {});
  assert.equal(f.service.connection(other.accountId, other.botId, other.spaceId, IDS.libA), undefined);
  assert.deepEqual(f.db.prepare("SELECT DISTINCT account_id FROM knowledge_replicas").all().map(r => r.account_id), [IDS.accountId]);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM knowledge_connections WHERE account_id = ?").get(other.accountId).n, 0);
  // The owner still reads.
  assert.match((await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note })).items[0].content, /ZQXOBSA/);
});

test("a Bot allowlist excludes other Bots of the same account", async t => {
  const f = await serviceFixture(t, { botIds: ["bot_kb_other"] });
  await f.apply();
  assert.deepEqual(f.protectedUrls, []);
  await assert.rejects(f.call("bot/knowledge/sync", IDS.dev, { libraryId: IDS.libA }), { code: "capability/unavailable" });
  assert.equal((await view(f, IDS.libA)).reason, "unavailable");
});

test("a failed attachment answers knowledge/<reason> and the owner's sync attaches it lazily", async t => {
  const dns = { fail: true };
  const f = await serviceFixture(t, { extra: { network: { resolve: async () => {
    if (dns.fail) throw new Error("synthetic DNS failure");
    return [{ address: "93.184.215.14", family: 4 }];
  } } } });
  await f.apply();
  assert.equal(f.service.connection(IDS.accountId, IDS.botId, IDS.dev, IDS.libA)?.connected ?? false, false);
  assert.equal((await view(f, IDS.libA)).state, "error");
  await assert.rejects(f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note }), denied("unverified"));
  // Still failing: the explicit sync retries the attachment and reports the reason.
  await assert.rejects(f.call("bot/knowledge/sync", IDS.dev, { libraryId: IDS.libA }), { code: "permission/denied" });
  dns.fail = false;
  assert.equal((await sync(f, IDS.libA)).status, "updated");
  assert.match((await f.call("bot/knowledge/query", IDS.dev, { libraryId: IDS.libA, ...note })).items[0].content, /ZQXOBSA/);
  // Real authorization failures stay scope/denied.
  f.grants.spaces[IDS.dev].resources = f.grants.spaces[IDS.dev].resources.map(r => r.resourceId === IDS.libA
    ? { ...r, actions: ["read"], revision: r.revision + 1 } : r);
  await f.apply();
  await assert.rejects(f.call("bot/knowledge/sync", IDS.dev, { libraryId: IDS.libA }), scope);
});
