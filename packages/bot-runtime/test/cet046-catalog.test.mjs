import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BOT_KNOWLEDGE_MAX_LIBRARIES, parseBotKnowledgeCatalogResponse } from "@dsh-mobile/protocol";
import { BotAppConnectionStore } from "../lib/app-connection-store.js";
import { BotAppConnections } from "../lib/app-connections.js";
import { KnowledgeCatalog } from "../lib/knowledge-catalog.js";

const scope = { platformId: "platform", nodeId: "bn_0123456789abcdef0123456789abcdef",
  accountId: `acc_${Buffer.alloc(16, 1).toString("base64url")}`, botId: "bot_a" };
const sibling = { ...scope, botId: "bot_b" };
const other = { ...scope, accountId: `acc_${Buffer.alloc(16, 2).toString("base64url")}` };
const git = { threadId: "thread", provider: "obsidian", label: "Private label", branch: "main", notesSubdir: "PrivateNotes",
  remoteUrl: "https://git.example.com/team/PrivateVault.git", token: "synthetic-private-token", intranet: true };
const alias = "https://git.example.com/TEAM/privatevault/";
const notion = { threadId: "thread", label: git.label, provider: "notion" };
const managed = { libraryId: "managed", accountIds: [scope.accountId], botIds: [scope.botId], branch: "main",
  remoteUrl: "https://git.example.com/team/operator.git", credentialEnv: "SYNTHETIC_VAULT_TOKEN" };
const config = { enabled: true, notion: {}, obsidian: { libraries: [managed] } };
const conflict = { code: "permission/denied", message: "knowledge/conflict" };
const denied = { code: "permission/denied", message: "scope/denied" };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "cetus-catalog-"));
  const path = join(root, "knowledge.sqlite");
  const key = randomBytes(32);
  let db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const open = (overrides = {}) => new KnowledgeCatalog({ db, key, config,
    legacy: { async protectKnowledgeGit() { assert.fail("registration must not quarantine legacy vaults"); } }, ...overrides });
  return { root, path, db, open, catalog: open(), reopen() { db.close(); db = new DatabaseSync(path); return open(); } };
}

function prefs(item, patch = {}) {
  return { threadId: "thread", spaceId: "space", libraryId: item.libraryId, expectedRevision: item.revision,
    mode: "bot", autoSync: false, suggest: true, ...patch };
}

test("owner registration and defaults persist encrypted, with secret-free views and exact subject isolation", async t => {
  const { catalog, reopen, path } = fixture(t);
  const item = await catalog.register(scope, git);
  const personal = await catalog.register(scope, notion);
  assert.notEqual(item.libraryId, personal.libraryId);
  assert.deepEqual(item, { libraryId: item.libraryId, label: git.label, provider: "obsidian", branch: "main", notesSubdir: git.notesSubdir,
    mode: "read", suggest: false, autoSync: false, managed: false, revision: 1 });
  catalog.setDefault(scope, "space_private");
  const restored = reopen();
  const items = restored.list(scope);
  assert.deepEqual(items, [restored.get(scope, managed.libraryId), item, personal]);
  assert.ok(parseBotKnowledgeCatalogResponse({ items, notionAvailable: true }));
  assert.equal(restored.defaultSpace(scope), "space_private");
  assert.deepEqual(restored.git(scope, item.libraryId), { libraryId: item.libraryId, remoteUrl: git.remoteUrl, token: git.token,
    branch: "main", notesSubdir: git.notesSubdir, intranet: true, accountIds: [scope.accountId], botIds: [scope.botId] });
  assert.equal(restored.git(scope, personal.libraryId), undefined);
  const bytes = readFileSync(path);
  for (const value of [git.remoteUrl, git.token, git.label, git.notesSubdir, "space_private"]) assert.equal(bytes.includes(value), false);
  for (const value of [git.token, git.remoteUrl, managed.remoteUrl, managed.credentialEnv]) assert.equal(JSON.stringify(items).includes(value), false);
  for (const foreign of [sibling, other, { ...scope, nodeId: "otherNode" }, { ...scope, platformId: "otherPlatform" }]) {
    assert.equal(restored.defaultSpace(foreign), undefined);
    assert.equal(restored.get(foreign, item.libraryId), undefined);
    assert.equal(restored.git(foreign, item.libraryId), undefined);
    assert.throws(() => restored.settings(foreign, prefs(item)), denied);
    assert.throws(() => restored.disconnect(foreign, item.libraryId), denied);
  }
  assert.deepEqual(restored.list(other), []);
  assert.deepEqual(restored.list(sibling), []);
  assert.equal(restored.git(other, managed.libraryId), undefined);
  assert.equal(restored.git(sibling, managed.libraryId), undefined);
  const namedPlatform = { ...scope, platformId: "测试平台 / EU" };
  restored.setDefault(namedPlatform, "space_eu");
  assert.equal(restored.defaultSpace(namedPlatform), "space_eu");
  assert.equal(restored.defaultSpace(scope), "space_private");
  assert.throws(() => restored.list({ ...scope, platformId: "" }), denied);
});

test("catalog authentication binds each record to its key, owner, library and revision", async t => {
  const { catalog, db, open } = fixture(t);
  const item = await catalog.register(scope, git);
  const second = await catalog.register(scope, notion);
  assert.throws(() => open({ key: Buffer.alloc(31) }), /32-byte/);
  assert.throws(() => open({ key: randomBytes(32) }).git(scope, item.libraryId), denied);
  db.prepare("UPDATE knowledge_catalog SET sealed = (SELECT sealed FROM knowledge_catalog WHERE library_id = ?) WHERE library_id = ?")
    .run(item.libraryId, second.libraryId);
  assert.throws(() => catalog.get(scope, second.libraryId), denied);
  db.prepare("UPDATE knowledge_catalog SET bot_id = ? WHERE library_id = ?").run(sibling.botId, item.libraryId);
  assert.throws(() => catalog.git(sibling, item.libraryId), denied);
  db.prepare("UPDATE knowledge_catalog SET bot_id = ?, revision = revision + 1 WHERE library_id = ?").run(scope.botId, item.libraryId);
  assert.throws(() => catalog.git(scope, item.libraryId), denied);
});

test("per-library preferences use current revisions, immutable provider rules and current operator targets", async t => {
  const { catalog, open, reopen } = fixture(t);
  const item = await catalog.register(scope, git);
  const next = catalog.settings(scope, prefs(item, { autoSync: true }));
  assert.deepEqual(next, { ...item, revision: 2, mode: "bot", autoSync: true, suggest: true });
  assert.throws(() => catalog.settings(scope, prefs(item)), conflict);
  assert.equal(catalog.git(scope, item.libraryId).token, git.token);
  const personal = await catalog.register(scope, notion);
  assert.throws(() => catalog.settings(scope, prefs(personal, { mode: "dsh" })), denied);
  assert.throws(() => catalog.settings(scope, prefs(personal, { autoSync: true })), denied);
  assert.equal(catalog.settings(scope, prefs(personal)).mode, "bot");
  const admin = catalog.get(scope, managed.libraryId);
  assert.equal(admin.managed, true);
  assert.throws(() => catalog.settings(scope, prefs(admin)), denied);
  assert.throws(() => catalog.disconnect(scope, managed.libraryId), denied);
  const saved = catalog.settings(scope, prefs(admin, { mode: "dsh" }));
  assert.equal(saved.revision, 2);
  assert.throws(() => catalog.settings(scope, prefs(admin, { mode: "read" })), conflict);
  const replacement = open({ config: { ...config, obsidian: { libraries: [{ ...managed, branch: "new" }] } } });
  assert.equal(replacement.get(scope, managed.libraryId).mode, "read");
  assert.throws(() => replacement.settings(scope, prefs(saved, { mode: "dsh" })), conflict);
  const restored = reopen();
  assert.deepEqual(restored.get(scope, managed.libraryId), saved);
  assert.deepEqual(restored.get(scope, item.libraryId), next);
});

test("canonical targets protect invisible operator repos and reject duplicate branches within the account", async t => {
  const { catalog, open } = fixture(t);
  const operatorAlias = { ...git, remoteUrl: "https://git.example.com/TEAM/Operator/", branch: "elsewhere" };
  for (const who of [scope, sibling, other]) await assert.rejects(catalog.register(who, operatorAlias), conflict);
  const [a, b] = await Promise.allSettled([catalog.register(scope, git), catalog.register(sibling, { ...git, remoteUrl: alias })]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.equal(b.reason.message, conflict.message);
  await assert.rejects(catalog.register(scope, { ...git, remoteUrl: alias, branch: "other" }), conflict);
  assert.equal(catalog.hasGitTarget(sibling, alias), true);
  assert.equal(catalog.hasGitTarget(other, alias), false);
  const independent = await catalog.register(other, { ...git, remoteUrl: alias, token: "different-token" });
  assert.equal(catalog.git(other, independent.libraryId).token, "different-token");
  assert.equal(catalog.git(scope, independent.libraryId), undefined);
  const override = open({ config: { ...config, obsidian: { libraries: [{ ...managed, remoteUrl: alias }] } } });
  assert.equal(override.git(other, independent.libraryId), undefined);
  assert.equal(override.git(scope, a.value.libraryId), undefined);
});

test("invalid inputs and owner quota cannot create records or smuggle access settings", async t => {
  const { catalog, open } = fixture(t);
  for (const bad of [{ remoteUrl: "file:///private" }, { remoteUrl: "https://token@host.example/repo.git" }, { branch: "--force" },
    { notesSubdir: ".git/config" }, { notesSubdir: ".CETUS-conflicts/log" }, { notesSubdir: "字".repeat(100) },
    { token: "line\nbreak" }, { mode: "bot" }, { credentialEnv: "SECRET" }, { label: "" }]) {
    await assert.rejects(catalog.register(scope, { ...git, ...bad }), { code: "protocol/args-invalid" });
  }
  assert.throws(() => catalog.setDefault(scope, ""), { code: "protocol/args-invalid" });
  await assert.rejects(open({ config: { enabled: true } }).register(scope, notion), { code: "capability/unavailable" });
  await assert.rejects(open({ config: { enabled: false } }).register(scope, git), { code: "capability/unavailable" });
  for (let i = 0; i < BOT_KNOWLEDGE_MAX_LIBRARIES; i++) await catalog.register(scope, notion);
  await assert.rejects(catalog.register(scope, git), conflict);
  assert.equal(catalog.list(scope).length, BOT_KNOWLEDGE_MAX_LIBRARIES + 1);
  assert.equal(catalog.hasGitTarget(scope, git.remoteUrl), false);
  await catalog.register(sibling, git);
});

test("disconnect, default reset and Bot/account deletion release only the intended owners' records", async t => {
  const { catalog } = fixture(t);
  const first = await catalog.register(scope, git);
  catalog.disconnect(scope, first.libraryId);
  assert.equal(catalog.git(scope, first.libraryId), undefined);
  assert.equal(catalog.hasGitTarget(scope, alias), false);
  const again = await catalog.register(scope, git);
  assert.notEqual(first.libraryId, again.libraryId);
  const personal = await catalog.register(sibling, notion);
  const foreign = await catalog.register(other, git);
  catalog.setDefault(scope, "old");
  catalog.setDefault(scope, "new");
  assert.equal(catalog.defaultSpace(scope), "new");
  catalog.setDefault(scope, null);
  assert.equal(catalog.defaultSpace(scope), undefined);
  for (const who of [scope, sibling, other]) catalog.setDefault(who, "selected");
  catalog.settings(scope, prefs(catalog.get(scope, managed.libraryId), { mode: "dsh" }));
  catalog.purge(scope.botId, scope.accountId);
  assert.equal(catalog.defaultSpace(scope), undefined);
  assert.equal(catalog.hasGitTarget(scope, alias), false);
  assert.equal(catalog.get(scope, managed.libraryId).mode, "read");
  assert.deepEqual(catalog.get(sibling, personal.libraryId), personal);
  catalog.purge(null, scope.accountId);
  assert.deepEqual(catalog.list(sibling), []);
  assert.equal(catalog.defaultSpace(sibling), undefined);
  assert.deepEqual(catalog.list(other), [foreign]);
  assert.equal(catalog.defaultSpace(other), "selected");
});

test("legacy and owner registration are mutually exclusive across an in-flight clone without cross-account eviction", async t => {
  const { db, open, root } = fixture(t);
  const store = new BotAppConnectionStore(db);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const legacy = new BotAppConnections({ ...scope, dataDir: root, platformOrigin: "https://platform.invalid", obsidian: { enabled: true } },
    store, { syncObsidianSkills() {} }, 1, randomBytes(32), {
      resolve: async () => [{ address: "93.184.215.14", family: 4 }],
      obsidianVault: { async test() {}, async clone() { started.resolve(); await release.promise; return { status: "synced" }; } },
    });
  t.after(() => legacy.close());
  const catalog = open({ legacy });
  legacy.setKnowledgeGitGuard((subject, url) => catalog.hasGitTarget(subject, url));
  const actor = { ...scope, authEpoch: { node: 1, account: 1 }, permissions: () => ({ connectors: true }) };
  const request = { action: "connect", remoteUrl: alias, branch: "main", accessToken: "legacy-token" };
  const pending = legacy.obsidian(actor, request);
  await started.promise;
  try {
    await assert.rejects(catalog.register(sibling, git), conflict);
    await assert.rejects(legacy.protectKnowledgeGit(git.remoteUrl, scope.accountId), conflict);
  } finally { release.resolve(); }
  const connected = await pending;
  await assert.rejects(catalog.register(scope, git), conflict);
  const registered = await catalog.register(other, git);
  await legacy.protectKnowledgeGit(git.remoteUrl, other.accountId);
  assert.equal(store.hasProtectedRepositories(), false);
  assert.deepEqual((await legacy.obsidian(actor, { action: "view" })).connection, connected.connection);
  const otherActor = { ...actor, accountId: other.accountId };
  await assert.rejects(legacy.obsidian(otherActor, request), { code: "connector/conflict" });
  catalog.disconnect(other, registered.libraryId);
  assert.equal((await legacy.obsidian(otherActor, request)).connection.state, "connected");
});

test("a persisted operator protection survives removal from the active library list", async t => {
  const { db, open, root } = fixture(t);
  const store = new BotAppConnectionStore(db);
  const legacy = new BotAppConnections({ ...scope, dataDir: root, platformOrigin: "https://platform.invalid" },
    store, {}, 1, randomBytes(32));
  t.after(() => legacy.close());
  await legacy.protectKnowledgeGit(alias);
  const catalog = open({ legacy });
  await assert.rejects(catalog.register(scope, git), conflict);
  await assert.rejects(catalog.register(other, git), conflict);
  assert.equal(catalog.hasGitTarget(scope, alias), false);
});
