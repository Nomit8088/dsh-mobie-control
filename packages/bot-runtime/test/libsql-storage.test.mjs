import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { describe, test } from "node:test";
import { LibSQLStore } from "@mastra/libsql";

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("M0-2: @mastra/libsql@1.32.0 local file storage, reopen persistence, and online consistent backup", () => {
  test("initializes schema, persists threads/messages/schedules across reopen, and supports online consistent backup", async () => {
    const dir = makeTempDir("cetus-m0-libsql-");
    const dbPath = join(dir, "mastra.sqlite");
    const vacuumBackupPath = join(dir, "backup-vacuum.sqlite");
    const apiBackupPath = join(dir, "backup-online-api.sqlite");
    const dbUrl = `file:${dbPath}`;

    let store1 = null;
    let store2 = null;
    let backupStoreVacuum = null;
    let backupStoreApi = null;

    try {
      // 1. Create local file database and initialize Mastra domain tables
      store1 = new LibSQLStore({ id: "m0-libsql-1", url: dbUrl });
      await store1.init();

      const memoryStore = await store1.getStore("memory");
      const schedulesStore = await store1.getStore("schedules");
      assert.ok(memoryStore, "memory domain store must be available");
      assert.ok(schedulesStore, "schedules domain store must be available");

      const now = new Date();
      const threadId = "main:bot_alpha:acc_alice";
      const resourceId = "bot_alpha:acc_alice";

      await memoryStore.saveThread({
        thread: {
          id: threadId,
          resourceId,
          title: "Alice main bot thread",
          metadata: { botId: "bot_alpha", accountId: "acc_alice" },
          createdAt: now,
          updatedAt: now,
        },
      });

      await memoryStore.saveMessages({
        messages: [
          {
            id: "msg_1",
            threadId,
            resourceId,
            role: "user",
            createdAt: now,
            content: {
              format: 2,
              parts: [{ type: "text", text: "Hello from M0 libsql test" }],
            },
          },
        ],
      });

      const scheduleId = "agent_m0-persistence-check";
      await schedulesStore.createSchedule({
        id: scheduleId,
        target: {
          type: "agent",
          agentId: "bot:bot_alpha",
          prompt: "daily digest",
          threadId,
          resourceId,
        },
        cron: "0 9 * * *",
        status: "active",
        nextFireAt: Date.now() + 3_600_000,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ownerType: "agent",
        ownerId: "bot:bot_alpha",
      });

      // 2. Online consistent backup WHILE LibSQLStore is STILL OPEN in WAL mode:
      //    Verify both SQLite `VACUUM INTO` and Node 24 built-in `node:sqlite` Online Backup API.
      const readerDb = new DatabaseSync(dbPath, { open: true, readOnly: false });
      try {
        const modeRow = readerDb.prepare("PRAGMA journal_mode;").get();
        assert.equal(String(modeRow.journal_mode).toLowerCase(), "wal", "LibSQLStore should configure WAL mode");

        // 2a. Online consistent single-file snapshot via VACUUM INTO
        const escapedVacuumPath = vacuumBackupPath.replaceAll("'", "''");
        readerDb.exec(`VACUUM INTO '${escapedVacuumPath}';`);

        // 2b. Online consistent snapshot via node:sqlite backup() API
        const pagesCopied = await sqliteBackup(readerDb, apiBackupPath);
        assert.ok(pagesCopied > 0, "node:sqlite online backup must copy pages");
      } finally {
        readerDb.close();
      }

      // Close primary store and reopen from scratch to confirm durability across restarts
      await store1.close();
      store1 = null;

      store2 = new LibSQLStore({ id: "m0-libsql-2", url: dbUrl });
      await store2.init();
      const reopenedMemory = await store2.getStore("memory");
      const reopenedSchedules = await store2.getStore("schedules");

      const thread = await reopenedMemory.getThreadById({ threadId });
      assert.ok(thread);
      assert.equal(thread.resourceId, resourceId);
      assert.equal(thread.title, "Alice main bot thread");

      const msgResult = await reopenedMemory.listMessages({ threadId, resourceId });
      assert.equal(msgResult.messages.length, 1);
      assert.equal(msgResult.messages[0].id, "msg_1");

      const savedSchedule = await reopenedSchedules.getSchedule(scheduleId);
      assert.ok(savedSchedule);
      assert.equal(savedSchedule.target.type, "agent");
      assert.equal(savedSchedule.target.threadId, threadId);
      assert.equal(savedSchedule.target.resourceId, resourceId);

      // 3. Verify BOTH standalone backup files pass PRAGMA integrity_check and open cleanly in LibSQLStore
      for (const [label, backupFile] of [
        ["VACUUM INTO", vacuumBackupPath],
        ["node:sqlite backup()", apiBackupPath],
      ]) {
        assert.equal(existsSync(backupFile), true, `${label} backup file must exist`);
        const checkDb = new DatabaseSync(backupFile, { readOnly: true });
        try {
          const check = checkDb.prepare("PRAGMA integrity_check;").get();
          assert.equal(check.integrity_check, "ok", `${label} backup integrity_check must be ok`);
        } finally {
          checkDb.close();
        }
      }

      backupStoreVacuum = new LibSQLStore({ id: "m0-backup-vacuum", url: `file:${vacuumBackupPath}` });
      await backupStoreVacuum.init();
      const vacuumMem = await backupStoreVacuum.getStore("memory");
      const vacuumSched = await backupStoreVacuum.getStore("schedules");
      assert.equal((await vacuumMem.getThreadById({ threadId }))?.resourceId, resourceId);
      assert.equal((await vacuumMem.listMessages({ threadId, resourceId })).messages.length, 1);
      assert.equal((await vacuumSched.getSchedule(scheduleId))?.target.resourceId, resourceId);

      backupStoreApi = new LibSQLStore({ id: "m0-backup-api", url: `file:${apiBackupPath}` });
      await backupStoreApi.init();
      const apiMem = await backupStoreApi.getStore("memory");
      const apiSched = await backupStoreApi.getStore("schedules");
      assert.equal((await apiMem.getThreadById({ threadId }))?.resourceId, resourceId);
      assert.equal((await apiMem.listMessages({ threadId, resourceId })).messages.length, 1);
      assert.equal((await apiSched.getSchedule(scheduleId))?.target.resourceId, resourceId);
    } finally {
      await store1?.close().catch(() => {});
      await store2?.close().catch(() => {});
      await backupStoreVacuum?.close().catch(() => {});
      await backupStoreApi?.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(existsSync(dir), false, "temp directory must be cleaned up");
  });
});
