// P7 owner-initiated classification of legacy memories: all-or-nothing batches, idempotency, undo,
// backup/restore and reopening a pre-P7 ledger. Synthetic data only, in temp dirs.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BotLedger, BotSpaceMigration, BotSpaceRouter, purgeSpaceMigrationJournal } from "../lib/index.js";

assert.equal(typeof BotSpaceMigration, "function");
import { IDS, createActor, createPolicy, createTwoSpaceFixture } from "./p7-fixture.mjs";

const { botId, accountId } = IDS;
const denied = error => error?.code === "permission/denied" && /scope\/denied/.test(error.message);
const notFound = error => error?.code === "memory/not-found";
const conflict = error => error?.code === "memory/locked" && /memory\/conflict/.test(error.message);
const ids = items => items.map(item => item.memoryId).sort();
const partition = spaceId => `${botId}\u001f${spaceId}`;

function migrationFor(fx, extra = {}) {
  const deps = { router: fx.router, policy: () => fx.policyState.value, ...extra };
  return fx.ledger.createSpaceMigration(deps);
}

/** Legacy L1/L2 rows with every column set to a distinctive value. */
function seedLegacy(ledger) {
  const m = ledger.memories;
  const l1 = m.upsert({ scope: "account", accountId, key: "legacy.lang", content: "旧 L1 偏好 ZQXL1MEM7", category: "preference",
    tags: ["lang", "old"], pinned: true, locked: true, actor: "user", now: 1_000 }).item;
  const l2 = m.upsert({ scope: "bot", accountId, botId, key: "legacy.host", content: "旧 L2 主机 ZQXL2MEM7", category: "workflow",
    tags: ["host"], pinned: false, actor: "ai", confidence: 61, now: 2_000 }).item;
  const l2b = m.upsert({ scope: "bot", accountId, botId, content: "旧 L2 事实 ZQXL2FACT7", category: "rule", actor: "user", now: 3_000 }).item;
  // Foreign rows: another account's L1 and another Bot's L2 must never be classifiable.
  const foreignAccount = m.upsert({ scope: "account", accountId: IDS.otherAccountId, content: "他人 ZQXFOREIGN7", actor: "user" }).item;
  const foreignBot = m.upsert({ scope: "bot", accountId, botId: "bot_p7_other", content: "别的 Bot ZQXOTHERBOT7", actor: "user" }).item;
  return { l1, l2, l2b, foreignAccount, foreignBot };
}

function withFixture(fn) {
  return async () => {
    const fx = createTwoSpaceFixture();
    try {
      await fn(fx, seedLegacy(fx.ledger));
    } finally {
      fx.close();
    }
  };
}

const legacyItem = (ledger, item) => (item.scope === "account"
  ? ledger.memories.getById("account", accountId, item.memoryId)
  : ledger.memories.getById("bot", accountId, item.memoryId, botId));
const rawCount = (db, table) => {
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get().cnt);
  } catch (error) {
    if (/no such table/.test(error.message)) return 0;
    throw error;
  }
};
const strip = item => { const { scope: _s, botId: _b, ...rest } = item; return rest; };

test("preview lists unclassified legacy items to the owner only", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const preview = migration.preview(fx.personalActor.current);
  assert.equal(preview.total, 3);
  assert.deepEqual(ids(preview.items), ids([s.l1, s.l2, s.l2b]));
  const l1 = preview.items.find(item => item.memoryId === s.l1.memoryId);
  assert.deepEqual(l1, { memoryId: s.l1.memoryId, level: "account", category: "preference", key: "legacy.lang", content: s.l1.content,
    tags: ["lang", "old"], pinned: true, locked: true, createdAt: 1_000, updatedAt: 1_000 });
  assert.equal(preview.items.find(item => item.memoryId === s.l2.memoryId).level, "bot");
  // Space items are not legacy and never appear.
  fx.ledger.spaceMemory.saveSpace(fx.view(IDS.personal), { content: "空间项 ZQXSPACEONLY7", actor: "user" });
  assert.equal(migration.preview(fx.personalActor.current).total, 3);
  for (const actor of [createActor(fx.devThread.threadId, { private: false }), createActor("group:p7"),
    createActor(fx.devThread.threadId, { loggedIn: false })]) {
    assert.throws(() => migration.preview(actor.current), denied);
  }
  // Non-owner account with its own policy for the Bot.
  const otherPolicy = createPolicy({ accountId: IDS.otherAccountId });
  const other = fx.ledger.createSpaceMigration({
    router: new BotSpaceRouter({ store: fx.ledger.spaces, threads: fx.ledger.threads, policy: () => otherPolicy }),
    policy: () => otherPolicy,
  });
  assert.throws(() => other.preview(createActor("thread_other", { accountId: IDS.otherAccountId }).current), denied);
}));

test("classify to a space moves legacy rows exactly and removes them from legacy tables", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const before = [s.l1, s.l2].map(item => legacyItem(fx.ledger, item));
  const result = migration.classify(fx.personalActor.current, { batchId: "batch_space_1", memoryIds: [s.l2.memoryId, s.l1.memoryId],
    targetLevel: "space", spaceId: IDS.personal });
  assert.deepEqual(result, { revision: 1, changed: 2 });
  const sm = fx.ledger.spaceMemory;
  const P = fx.view(IDS.personal);
  for (const old of before) {
    const moved = sm.getVisible(P, "space", old.memoryId);
    assert.deepEqual(strip(moved), strip(old), "content, key, tags, pinned, locked, category, source, confidence and timestamps kept");
    assert.equal(moved.scope, "bot");
    assert.equal(legacyItem(fx.ledger, old), null, "no double visibility");
  }
  assert.deepEqual(ids(sm.search(P, "ZQXL1MEM7 ZQXL2MEM7")), ids([s.l1, s.l2]));
  assert.deepEqual(ids(sm.search(P, "legacy.host")), [s.l2.memoryId]);
  assert.deepEqual(sm.search(fx.view(IDS.dev), "ZQXL1MEM7 ZQXL2MEM7"), []);
  assert.ok(!JSON.stringify(sm.selectForPrompt(fx.view(IDS.dev), "ZQXL1MEM7 ZQXL2MEM7")).includes("ZQXL"));
  assert.ok(JSON.stringify(sm.selectForPrompt(P, "ZQXL2MEM7")).includes("ZQXL1MEM7"));
  // Legacy paths no longer return moved items; the untouched one stays.
  assert.deepEqual(fx.ledger.memories.search({ scope: "all", accountId, botId, query: "ZQXL1MEM7 ZQXL2MEM7" }), []);
  assert.deepEqual(ids(fx.ledger.memories.search({ scope: "all", accountId, botId, query: "ZQXL2FACT7" })), [s.l2b.memoryId]);
  assert.deepEqual(ids(migration.preview(fx.personalActor.current).items), [s.l2b.memoryId]);
}));

test("classify to global needs an explicit owner action and records owner_classify evidence", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const base = { batchId: "batch_global_1", memoryIds: [s.l1.memoryId], targetLevel: "global" };
  assert.throws(() => migration.classify(fx.personalActor.current, base), denied);
  assert.throws(() => migration.classify(fx.personalActor.current, { ...base, explicitSourceId: "" }), error => error?.code === "protocol/args-invalid");
  assert.throws(() => migration.classify(fx.personalActor.current, { ...base, explicitSourceId: "ui_1", spaceId: IDS.personal }),
    error => error?.code === "protocol/args-invalid");
  assert.ok(legacyItem(fx.ledger, s.l1), "refusals change nothing");
  const old = legacyItem(fx.ledger, s.l1);
  assert.deepEqual(migration.classify(fx.personalActor.current, { ...base, explicitSourceId: "owner_ui_tap_1" }), { revision: 1, changed: 1 });
  const sm = fx.ledger.spaceMemory;
  assert.deepEqual(sm.evidence(accountId, s.l1.memoryId).kind, "owner_classify");
  assert.equal(sm.evidence(accountId, s.l1.memoryId).sourceId, "owner_ui_tap_1");
  for (const spaceId of [IDS.personal, IDS.dev, null]) {
    assert.deepEqual(strip(sm.getVisible({ ...fx.view(IDS.personal), spaceId }, "global", s.l1.memoryId)), strip(old));
  }
  assert.equal(legacyItem(fx.ledger, s.l1), null);
}));

test("classify to global accepts only preference and rule items, all or nothing", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const before = [s.l1, s.l2].map(item => legacyItem(fx.ledger, item));
  assert.equal(s.l2.category, "workflow");
  assert.throws(() => migration.classify(fx.personalActor.current, { batchId: "batch_cat", memoryIds: [s.l1.memoryId, s.l2.memoryId],
    targetLevel: "global", explicitSourceId: "ui_cat" }), denied);
  assert.deepEqual([s.l1, s.l2].map(item => legacyItem(fx.ledger, item)), before);
  assert.equal(fx.ledger.spaceMemory.store.countScope("account", accountId), 0);
  assert.equal(fx.ledger.spaceMemory.evidence(accountId, s.l1.memoryId), null);
  // The workflow item can still go to a space.
  assert.equal(migration.classify(fx.personalActor.current, { batchId: "batch_cat", memoryIds: [s.l2.memoryId], targetLevel: "space",
    spaceId: IDS.dev }).changed, 1);
}));

test("a failure after validation rolls the whole batch back (no partial move, no journal)", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const sm = fx.ledger.spaceMemory;
  const extra = fx.ledger.memories.upsert({ scope: "bot", accountId, botId, content: "旧 L2 偏好 ZQXL2PREF7", category: "preference",
    actor: "user", now: 4_000 }).item;
  const batch = [s.l1.memoryId, extra.memoryId].sort();
  const [first, last] = batch;
  // Orphan evidence for the item processed last: pre-validation passes, its evidence insert fails mid-batch.
  sm.saveGlobal(accountId, { memoryId: last, content: "占位 ZQXORPHAN7", category: "preference", actor: "user" },
    { kind: "owner_classify", sourceId: "orphan_src" });
  sm.store.delete({ scope: "account", accountId, memoryId: last, actor: "user" });
  assert.equal(sm.store.getById("account", accountId, last), null);
  assert.equal(sm.evidence(accountId, last).sourceId, "orphan_src");
  const items = [s.l1, extra];
  const before = items.map(item => legacyItem(fx.ledger, item));
  assert.throws(() => migration.classify(fx.personalActor.current, { batchId: "batch_fail", memoryIds: batch, targetLevel: "global",
    explicitSourceId: "ui_fail" }), /UNIQUE|constraint/i);
  assert.deepEqual(items.map(item => legacyItem(fx.ledger, item)), before, "legacy rows unchanged");
  assert.equal(sm.store.countScope("account", accountId), 0, "no moved global rows");
  assert.equal(sm.evidence(accountId, first), null, "no evidence for the first item");
  assert.equal(sm.evidence(accountId, last).sourceId, "orphan_src");
  assert.deepEqual(ids(fx.ledger.memories.search({ scope: "all", accountId, botId, query: "ZQXL1MEM7 ZQXL2PREF7" })), ids(items));
  const raw = new DatabaseSync(join(fx.dir, "ledger.sqlite"));
  try {
    assert.equal(rawCount(raw, "space_memory_batches"), 0);
    assert.equal(rawCount(raw, "space_memory_batch_items"), 0);
  } finally {
    raw.close();
  }
  assert.deepEqual(ids(migration.preview(fx.personalActor.current).items), ids([s.l1, s.l2, s.l2b, extra]));
}));

test("batch IDs are scoped to the owner: another account can neither probe nor squat them", withFixture((fx, s) => {
  const owner = migrationFor(fx);
  // A second account that owns its own policy for the same Bot.
  const otherPolicy = createPolicy({ accountId: IDS.otherAccountId, ownerAccountId: IDS.otherAccountId });
  const otherRouter = new BotSpaceRouter({ store: fx.ledger.spaces, threads: fx.ledger.threads, policy: () => otherPolicy });
  const other = fx.ledger.createSpaceMigration({ router: otherRouter, policy: () => otherPolicy });
  const otherActor = createActor(fx.ledger.threads.createThread(botId, IDS.otherAccountId, "他人").threadId, { accountId: IDS.otherAccountId });
  // The other account claims the batch ID first, for its own item.
  assert.deepEqual(other.classify(otherActor.current, { batchId: "batch_shared", memoryIds: [s.foreignAccount.memoryId], targetLevel: "space",
    spaceId: IDS.dev }), { revision: 1, changed: 1 });
  // The owner's batch with the same ID is independent: no conflict, no stored result from the other account.
  assert.deepEqual(owner.classify(fx.personalActor.current, { batchId: "batch_shared", memoryIds: [s.l1.memoryId, s.l2.memoryId],
    targetLevel: "space", spaceId: IDS.personal }), { revision: 1, changed: 2 });
  assert.equal(legacyItem(fx.ledger, s.l1), null);
  // Neither side can probe or undo the other's batches.
  owner.classify(fx.personalActor.current, { batchId: "batch_owner_only", memoryIds: [s.l2b.memoryId], targetLevel: "space", spaceId: IDS.dev });
  assert.throws(() => other.undo(otherActor.current, { batchId: "batch_owner_only" }), notFound);
  assert.deepEqual(other.undo(otherActor.current, { batchId: "batch_shared" }), { revision: 2, changed: 1 });
  assert.equal(fx.ledger.memories.getById("account", IDS.otherAccountId, s.foreignAccount.memoryId).content, s.foreignAccount.content);
  assert.equal(fx.ledger.spaceMemory.getVisible(fx.view(IDS.personal), "space", s.l1.memoryId).content, s.l1.content, "owner batch untouched");
  assert.deepEqual(owner.undo(fx.personalActor.current, { batchId: "batch_shared" }), { revision: 3, changed: 2 });
  assert.equal(legacyItem(fx.ledger, s.l1).content, s.l1.content);
}));

test("purges delete the classification journal including the kept legacy text", () => {
  for (const purge of ["bot", "account"]) {
    const fx = createTwoSpaceFixture();
    try {
      const s = seedLegacy(fx.ledger);
      const migration = migrationFor(fx);
      migration.classify(fx.personalActor.current, { batchId: "batch_purge", memoryIds: [s.l1.memoryId, s.l2.memoryId], targetLevel: "space",
        spaceId: IDS.personal });
      migration.classify(fx.personalActor.current, { batchId: "batch_purge_undone", memoryIds: [s.l2b.memoryId], targetLevel: "global",
        explicitSourceId: "ui_p" });
      migration.undo(fx.personalActor.current, { batchId: "batch_purge_undone" });
      const raw = new DatabaseSync(join(fx.dir, "ledger.sqlite"));
      try {
        const journalText = () => raw.prepare("SELECT legacy_row_json FROM space_memory_batch_items").all().map(row => row.legacy_row_json).join("\n");
        assert.equal(rawCount(raw, "space_memory_batches"), 2);
        assert.ok(journalText().includes("ZQXL1MEM7"));
        if (purge === "bot") fx.ledger.purgeUserRecords(botId, accountId);
        else fx.ledger.purgeAccountRecords(accountId);
        assert.equal(rawCount(raw, "space_memory_batches"), 0, purge);
        assert.equal(rawCount(raw, "space_memory_batch_items"), 0, purge);
        assert.ok(!journalText().includes("ZQXL"));
        assert.equal(rawCount(raw, "space_memories"), 0);
      } finally {
        raw.close();
      }
    } finally {
      fx.close();
    }
  }
});

test("purgeSpaceMigrationJournal is scoped and creates nothing on an unused database", () => {
  const dir = mkdtempSync(join(tmpdir(), "p7-journal-"));
  try {
    const empty = new DatabaseSync(join(dir, "empty.sqlite"));
    try {
      assert.equal(purgeSpaceMigrationJournal(empty, botId, accountId), 0);
      assert.equal(purgeSpaceMigrationJournal(empty, null, accountId), 0);
      assert.deepEqual(empty.prepare("SELECT name FROM sqlite_master").all(), []);
    } finally {
      empty.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const fx = createTwoSpaceFixture();
  try {
    const s = seedLegacy(fx.ledger);
    const migration = migrationFor(fx);
    migration.classify(fx.personalActor.current, { batchId: "b_keep", memoryIds: [s.l1.memoryId], targetLevel: "space", spaceId: IDS.dev });
    const raw = new DatabaseSync(join(fx.dir, "ledger.sqlite"));
    try {
      // Other Bot and other account purges leave this owner's journal alone.
      assert.equal(purgeSpaceMigrationJournal(raw, "bot_p7_other", accountId), 0);
      assert.equal(purgeSpaceMigrationJournal(raw, null, IDS.otherAccountId), 0);
      assert.equal(rawCount(raw, "space_memory_batches"), 1);
      assert.equal(purgeSpaceMigrationJournal(raw, botId, accountId), 1);
      assert.equal(rawCount(raw, "space_memory_batch_items"), 0);
    } finally {
      raw.close();
    }
  } finally {
    fx.close();
  }
});

test("an early single-key journal is rebuilt keyed by owner without losing batches", () => {
  const fx = createTwoSpaceFixture();
  try {
    const s = seedLegacy(fx.ledger);
    const raw = new DatabaseSync(join(fx.dir, "ledger.sqlite"));
    try {
      raw.exec(`
        CREATE TABLE space_memory_batches (batch_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, bot_id TEXT NOT NULL, args_digest TEXT NOT NULL,
          target_level TEXT NOT NULL, space_id TEXT, explicit_source_id TEXT, state TEXT NOT NULL, revision INTEGER NOT NULL,
          changed INTEGER NOT NULL, undo_revision INTEGER, created_at INTEGER NOT NULL, undone_at INTEGER) STRICT;
        CREATE INDEX idx_space_memory_batches_owner ON space_memory_batches (account_id, bot_id);
        CREATE TABLE space_memory_batch_items (batch_id TEXT NOT NULL, memory_id TEXT NOT NULL, source_level TEXT NOT NULL,
          legacy_row_json TEXT NOT NULL, moved_digest TEXT NOT NULL, PRIMARY KEY (batch_id, memory_id)) STRICT;
      `);
      raw.prepare(`INSERT INTO space_memory_batches VALUES ('b_old', ?, ?, 'digest', 'space', ?, NULL, 'applied', 4, 1, NULL, 1, NULL)`)
        .run(accountId, botId, IDS.dev);
      raw.prepare("INSERT INTO space_memory_batch_items VALUES ('b_old', 'mem_old', 'bot', '{}', 'x')").run();
    } finally {
      raw.close();
    }
    const migration = migrationFor(fx);
    migrationFor(fx); // idempotent
    const check = new DatabaseSync(join(fx.dir, "ledger.sqlite"));
    try {
      const pk = check.prepare("PRAGMA table_info(space_memory_batches)").all().filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
      assert.deepEqual(pk, ["account_id", "bot_id", "batch_id"]);
      assert.deepEqual(check.prepare("SELECT account_id, bot_id, batch_id, memory_id FROM space_memory_batch_items").all().map(r => ({ ...r })),
        [{ account_id: accountId, bot_id: botId, batch_id: "b_old", memory_id: "mem_old" }]);
      assert.equal(check.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name LIKE '%_v1'").get().c, 0);
    } finally {
      check.close();
    }
    // Revisions continue after the migrated batch.
    assert.deepEqual(migration.classify(fx.personalActor.current, { batchId: "b_new", memoryIds: [s.l1.memoryId], targetLevel: "space",
      spaceId: IDS.dev }), { revision: 5, changed: 1 });
  } finally {
    fx.close();
  }
});

test("a batch is all-or-nothing: missing, foreign, conflict, limit or disallowed space change nothing", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const actor = fx.personalActor.current;
  const legacyBefore = [s.l1, s.l2, s.l2b].map(item => legacyItem(fx.ledger, item));
  const unchanged = () => {
    assert.deepEqual([s.l1, s.l2, s.l2b].map(item => legacyItem(fx.ledger, item)), legacyBefore);
    assert.equal(fx.ledger.spaceMemory.store.countScope("bot", accountId, partition(IDS.personal)), 0);
  };
  const space = memoryIds => ({ batchId: "batch_aon", memoryIds, targetLevel: "space", spaceId: IDS.personal });
  assert.throws(() => migration.classify(actor, space([s.l1.memoryId, "mem_missing"])), notFound);
  unchanged();
  assert.throws(() => migration.classify(actor, space([s.l2.memoryId, s.foreignAccount.memoryId])), notFound);
  assert.throws(() => migration.classify(actor, space([s.l2.memoryId, s.foreignBot.memoryId])), notFound);
  unchanged();
  assert.throws(() => migration.classify(actor, space([s.l1.memoryId, s.l1.memoryId])), error => error?.code === "protocol/args-invalid");
  assert.throws(() => migration.classify(actor, space([])), error => error?.code === "protocol/args-invalid");
  // Limit: the target already holds one item and the cap is two.
  const limited = migrationFor(fx, { maxPerScope: 2 });
  fx.ledger.spaceMemory.saveSpace(fx.view(IDS.dev), { content: "研发已有 ZQXDEVHAS7", actor: "user" });
  assert.throws(() => limited.classify(actor, { ...space([s.l1.memoryId, s.l2.memoryId]), spaceId: IDS.dev }),
    error => error?.code === "memory/limit-exceeded");
  unchanged();
  // Slot key already used in the target space (e.g. a locked space item): conflict, no overwrite.
  const held = fx.ledger.spaceMemory.saveSpace(fx.view(IDS.personal), { key: "legacy.host", content: "空间槽位 ZQXHELD7", locked: true, actor: "user" }).item;
  assert.throws(() => migration.classify(actor, space([s.l1.memoryId, s.l2.memoryId])), conflict);
  assert.equal(fx.ledger.spaceMemory.getVisible(fx.view(IDS.personal), "space", held.memoryId).content, "空间槽位 ZQXHELD7");
  assert.ok(legacyItem(fx.ledger, s.l1) && legacyItem(fx.ledger, s.l2));
  fx.ledger.spaceMemory.deleteVisible(fx.view(IDS.personal), "space", held.memoryId, "user");
  // Disallowed target: disabled space, personal space from a non-private chat, group, unknown space.
  fx.policyState.value = createPolicy({ spaces: createPolicy().spaces.map(e => (e.spaceId === IDS.dev ? { ...e, enabled: false } : e)) });
  assert.throws(() => migration.classify(actor, { ...space([s.l1.memoryId]), spaceId: IDS.dev }), denied);
  fx.policyState.value = createPolicy();
  assert.throws(() => migration.classify(createActor(fx.devThread.threadId, { private: false }).current, space([s.l1.memoryId])), denied);
  assert.throws(() => migration.classify(createActor("group:p7").current, space([s.l1.memoryId])), denied);
  assert.throws(() => migration.classify(actor, { ...space([s.l1.memoryId]), spaceId: "space_unknown" }), denied);
  unchanged();
  // Nothing was journaled: the batch ID is still free for a valid batch.
  assert.deepEqual(migration.classify(actor, space([s.l1.memoryId, s.l2.memoryId])), { revision: 1, changed: 2 });
}));

test("batchId is idempotent for identical arguments and rejects different arguments", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const actor = fx.personalActor.current;
  const input = { batchId: "batch_idem", memoryIds: [s.l1.memoryId, s.l2.memoryId], targetLevel: "space", spaceId: IDS.dev };
  const first = migration.classify(actor, input);
  assert.deepEqual(first, { revision: 1, changed: 2 });
  // Same canonical arguments (order differs): same result, nothing re-applied.
  assert.deepEqual(migration.classify(actor, { ...input, memoryIds: [s.l2.memoryId, s.l1.memoryId] }), first);
  assert.equal(fx.ledger.spaceMemory.store.countScope("bot", accountId, partition(IDS.dev)), 2);
  for (const changed of [{ spaceId: IDS.personal }, { memoryIds: [s.l1.memoryId] }, { explicitSourceId: "ui_2" },
    { targetLevel: "global", spaceId: undefined, explicitSourceId: "ui_2" }]) {
    assert.throws(() => migration.classify(actor, { ...input, ...changed }), error => error?.code === "protocol/args-invalid");
  }
  assert.ok(legacyItem(fx.ledger, s.l2b), "rejected reuse touched nothing");
  // A later batch gets the next revision.
  assert.deepEqual(migration.classify(actor, { batchId: "batch_idem_2", memoryIds: [s.l2b.memoryId], targetLevel: "space", spaceId: IDS.dev }),
    { revision: 2, changed: 1 });
}));

test("undo restores the exact legacy rows and removes the moved copies", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const actor = fx.personalActor.current;
  const before = [s.l1, s.l2].map(item => legacyItem(fx.ledger, item));
  const l2bBefore = legacyItem(fx.ledger, s.l2b);
  migration.classify(actor, { batchId: "batch_undo", memoryIds: [s.l1.memoryId, s.l2.memoryId], targetLevel: "space", spaceId: IDS.personal });
  migration.classify(actor, { batchId: "batch_undo_g", memoryIds: [s.l2b.memoryId], targetLevel: "global", explicitSourceId: "ui_g" });
  assert.deepEqual(migration.undo(actor, { batchId: "batch_undo" }), { revision: 3, changed: 2 });
  assert.deepEqual([s.l1, s.l2].map(item => legacyItem(fx.ledger, item)), before);
  assert.equal(fx.ledger.spaceMemory.store.countScope("bot", accountId, partition(IDS.personal)), 0);
  assert.deepEqual(fx.ledger.spaceMemory.search(fx.view(IDS.personal), "ZQXL1MEM7 ZQXL2MEM7"), []);
  assert.deepEqual(ids(fx.ledger.memories.search({ scope: "all", accountId, botId, query: "ZQXL1MEM7 ZQXL2MEM7" })), ids([s.l1, s.l2]));
  assert.deepEqual(ids(fx.ledger.memories.search({ scope: "all", accountId, botId, query: "legacy.lang" })), [s.l1.memoryId]);
  // Undo is idempotent; the undone batch cannot be re-applied under the same ID.
  assert.deepEqual(migration.undo(actor, { batchId: "batch_undo" }), { revision: 3, changed: 2 });
  assert.throws(() => migration.classify(actor, { batchId: "batch_undo", memoryIds: [s.l1.memoryId, s.l2.memoryId], targetLevel: "space",
    spaceId: IDS.personal }), conflict);
  // Global undo also drops the evidence.
  assert.deepEqual(migration.undo(actor, { batchId: "batch_undo_g" }), { revision: 4, changed: 1 });
  assert.equal(fx.ledger.spaceMemory.evidence(accountId, s.l2b.memoryId), null);
  assert.equal(fx.ledger.spaceMemory.store.getById("account", accountId, s.l2b.memoryId), null);
  assert.deepEqual(legacyItem(fx.ledger, s.l2b), l2bBefore);
  assert.equal(legacyItem(fx.ledger, s.l2b).content, "旧 L2 事实 ZQXL2FACT7");
  // Only the owner can undo; unknown batches are not found.
  assert.throws(() => migration.undo(createActor(fx.devThread.threadId, { private: false }).current, { batchId: "batch_undo" }), denied);
  assert.throws(() => migration.undo(actor, { batchId: "batch_none" }), notFound);
}));

test("undo is refused when a moved copy changed or a legacy slot is taken again", withFixture((fx, s) => {
  const migration = migrationFor(fx);
  const actor = fx.personalActor.current;
  const P = fx.view(IDS.personal);
  migration.classify(actor, { batchId: "batch_edit", memoryIds: [s.l1.memoryId, s.l2.memoryId], targetLevel: "space", spaceId: IDS.personal });
  fx.ledger.spaceMemory.saveSpace(P, { memoryId: s.l2.memoryId, content: "已在空间里修改 ZQXEDITED7", actor: "user" });
  assert.throws(() => migration.undo(actor, { batchId: "batch_edit" }), conflict);
  assert.equal(fx.ledger.spaceMemory.getVisible(P, "space", s.l1.memoryId).content, s.l1.content, "no partial undo");
  assert.equal(fx.ledger.spaceMemory.getVisible(P, "space", s.l2.memoryId).content, "已在空间里修改 ZQXEDITED7");
  assert.equal(legacyItem(fx.ledger, s.l1), null);
  assert.equal(legacyItem(fx.ledger, s.l2), null);
  // An old client writing a new legacy row with the original slot key also blocks undo.
  const fresh = migration.classify(actor, { batchId: "batch_slot", memoryIds: [s.l2b.memoryId], targetLevel: "space", spaceId: IDS.dev });
  assert.equal(fresh.changed, 1);
  const l1Batch = createTwoSpaceFixture();
  try {
    const l = seedLegacy(l1Batch.ledger);
    const m = migrationFor(l1Batch);
    const l1Before = legacyItem(l1Batch.ledger, l.l1);
    m.classify(l1Batch.personalActor.current, { batchId: "batch_l1", memoryIds: [l.l1.memoryId], targetLevel: "space", spaceId: IDS.dev });
    const squatter = l1Batch.ledger.memories.upsert({ scope: "account", accountId, key: "legacy.lang", content: "新旧行 ZQXSQUAT7", actor: "user" }).item;
    assert.throws(() => m.undo(l1Batch.personalActor.current, { batchId: "batch_l1" }), conflict);
    assert.equal(l1Batch.ledger.memories.getById("account", accountId, squatter.memoryId).content, "新旧行 ZQXSQUAT7");
    assert.equal(l1Batch.ledger.spaceMemory.getVisible(l1Batch.view(IDS.dev), "space", l.l1.memoryId).content, l.l1.content);
    // Once the owner removes the squatter, undo succeeds.
    l1Batch.ledger.memories.delete({ scope: "account", accountId, memoryId: squatter.memoryId, actor: "user" });
    assert.equal(m.undo(l1Batch.personalActor.current, { batchId: "batch_l1" }).changed, 1);
    assert.deepEqual(legacyItem(l1Batch.ledger, l.l1), l1Before);
  } finally {
    l1Batch.close();
  }
}));


test("backupTo before a batch restores legacy rows intact with empty space tables", withFixture((fx, s) => {
  const backup = join(fx.dir, "before-batch.sqlite");
  const before = [s.l1, s.l2, s.l2b].map(item => legacyItem(fx.ledger, item));
  migrationFor(fx); // creates the journal tables, so the backup holds them empty
  fx.ledger.backupTo(backup);
  migrationFor(fx).classify(fx.personalActor.current, { batchId: "batch_bk", memoryIds: [s.l1.memoryId, s.l2.memoryId, s.l2b.memoryId],
    targetLevel: "space", spaceId: IDS.personal });
  assert.equal(legacyItem(fx.ledger, s.l1), null);
  const restoredDir = mkdtempSync(join(tmpdir(), "p7-restore-"));
  try {
    const restoredPath = join(restoredDir, "ledger.sqlite");
    copyFileSync(backup, restoredPath);
    const restored = new BotLedger(restoredPath);
    try {
      assert.deepEqual([s.l1, s.l2, s.l2b].map(item => legacyItem(restored, item)), before);
      assert.deepEqual(ids(restored.memories.search({ scope: "all", accountId, botId, query: "ZQXL1MEM7 ZQXL2MEM7 ZQXL2FACT7" })),
        ids([s.l1, s.l2, s.l2b]));
      assert.equal(restored.spaceMemory.store.countScope("bot", accountId, partition(IDS.personal)), 0);
      assert.equal(restored.spaceMemory.store.countScope("account", accountId), 0);
      assert.deepEqual(restored.spaceMemory.search({ accountId, botId, spaceId: IDS.personal, includeGlobal: true }, "ZQXL1MEM7 ZQXL2MEM7"), []);
    } finally {
      restored.close();
    }
    const raw = new DatabaseSync(restoredPath);
    try {
      for (const table of ["space_memories", "space_global_memories", "space_global_evidence", "space_memory_batches", "space_memory_batch_items"]) {
        assert.equal(rawCount(raw, table), 0, table);
      }
    } finally {
      raw.close();
    }
  } finally {
    rmSync(restoredDir, { recursive: true, force: true });
  }
  // The live ledger still has the applied batch.
  assert.equal(fx.ledger.spaceMemory.store.countScope("bot", accountId, partition(IDS.personal)), 3);
}));

test("reopening a pre-P7 ledger is idempotent and keeps legacy data unclassified", () => {
  const dir = mkdtempSync(join(tmpdir(), "p7-prep7-"));
  const path = join(dir, "ledger.sqlite");
  try {
    let ledger = new BotLedger(path);
    const thread = ledger.threads.createThread(botId, accountId, "旧话题");
    ledger.threads.indexHistoryMessages(botId, accountId, thread.threadId,
      [{ messageId: "m_pre", role: "user", content: "旧历史 ZQXPREHIST7 哑铃", createdAt: 7 }], 7);
    ledger.threads.upsertSummary({ threadId: thread.threadId, botId, accountId, summaryText: "旧摘要 ZQXPRESUM7", coveredMessageIds: ["m_pre"],
      coveredUntilTs: 7 });
    const l1 = ledger.memories.upsert({ scope: "account", accountId, content: "旧 L1 ZQXPREL17", pinned: true, actor: "user", now: 70 }).item;
    const l2 = ledger.memories.upsert({ scope: "bot", accountId, botId, content: "旧 L2 ZQXPREL27", pinned: true, actor: "user", now: 71 }).item;
    ledger.close();
    // Strip every P7 addition so the file has the pre-P7 shape.
    const raw = new DatabaseSync(path);
    raw.exec(`
      DROP INDEX IF EXISTS idx_thread_history_space;
      ALTER TABLE thread_history_index DROP COLUMN context_id;
      ALTER TABLE thread_history_index DROP COLUMN space_id;
      ALTER TABLE thread_summaries DROP COLUMN space_id;
    `);
    for (const { name } of raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 6) = 'space_'").all()) {
      raw.exec(`DROP TABLE IF EXISTS "${name}"`);
    }
    assert.deepEqual(raw.prepare("SELECT name FROM sqlite_master WHERE substr(name, 1, 6) = 'space_'").all(), []);
    raw.close();

    for (let round = 0; round < 2; round++) {
      ledger = new BotLedger(path);
      try {
        const policy = createPolicy();
        const router = new BotSpaceRouter({ store: ledger.spaces, threads: ledger.threads, policy: () => policy });
        const actor = createActor(thread.threadId);
        assert.equal(ledger.threads.getIndexedMessage(botId, accountId, "m_pre").spaceId, null);
        assert.equal(router.route(actor.current).mode, "legacy");
        assert.equal(router.route(actor.current).knowledge(), undefined);
        assert.throws(() => router.bindThread(actor.current, IDS.personal), denied);
        // Legacy paths still work.
        assert.deepEqual(ledger.threads.searchHistory({ botId, accountId, query: "ZQXPREHIST7" }).map(hit => hit.messageId), ["m_pre"]);
        assert.deepEqual(ledger.threads.searchHistory({ botId, accountId, query: "哑铃" }).map(hit => hit.messageId), ["m_pre"]);
        assert.equal(ledger.threads.getSummary(botId, accountId, thread.threadId, { spaceId: null }).summaryText, "旧摘要 ZQXPRESUM7");
        assert.deepEqual(ids(ledger.memories.search({ scope: "all", accountId, botId, query: "ZQXPREL17 ZQXPREL27" })), ids([l1, l2]));
        // Space reads see nothing of it.
        for (const spaceId of [IDS.personal, IDS.dev]) {
          assert.deepEqual(ledger.threads.searchHistory({ botId, accountId, query: "ZQXPREHIST7 哑铃", space: { spaceId } }), []);
          assert.equal(ledger.threads.getSummary(botId, accountId, thread.threadId, { spaceId }), null);
          const view = { accountId, botId, spaceId, includeGlobal: true };
          assert.deepEqual(ledger.spaceMemory.search(view, "ZQXPREL17 ZQXPREL27"), []);
          assert.ok(!JSON.stringify(ledger.spaceMemory.selectForPrompt(view, "ZQXPREL17 ZQXPREL27")).includes("ZQXPRE"));
        }
        // Nothing was classified automatically; the owner sees both items as unclassified.
        const migration = ledger.createSpaceMigration({ router, policy: () => policy });
        assert.deepEqual(ids(migration.preview(actor.current).items), ids([l1, l2]));
        const raw2 = new DatabaseSync(path);
        try {
          assert.equal(rawCount(raw2, "space_memory_batches"), 0);
          assert.equal(rawCount(raw2, "space_memories"), 0);
          assert.equal(rawCount(raw2, "space_global_memories"), 0);
        } finally {
          raw2.close();
        }
      } finally {
        ledger.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
