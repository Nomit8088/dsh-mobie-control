import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BotError, base64Decode, base64Encode, botMainThreadId } from "@dsh-mobile/protocol";
import {
  BotLedger,
  BotSandboxFs,
  assembleBotTools,
  assertNoForbiddenTools,
  checkCapabilityPackSupport,
  createWebSearchTool,
  validatePublicReadOnlyMcpServer,
} from "../lib/index.js";

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function makeScope(botId, accountId, packs = ["core", "search"]) {
  return {
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    botId,
    accountId,
    threadId: botMainThreadId(botId, accountId),
    botGrantEpoch: 1,
    allowedModels: ["mock/m1"],
    permissions: {
      search: packs.includes("search"),
      browser: packs.includes("browser"),
      schedules: true,
      connectors: false,
    },
    capabilityPacks: packs,
    quotas: {
      maxActiveSchedules: 5,
      minScheduleIntervalSec: 1800,
      maxBrowserMinutesPerTurn: 5,
      maxDailyBrowserPages: 100,
      maxDailyTurns: 50,
      maxDailyTokens: 100_000,
      maxDailySearches: 2,
    },
  };
}

describe("M1 capabilities: sandbox-fs escape defense, attachment/deliverable quotas, search pack, and shell hard-ban", () => {
  test("sandbox-fs blocks path traversal and intermediate/leaf symlink escapes via lstat + realpath + O_NOFOLLOW", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cetus-m1-sandbox-"));
    const outsideDir = mkdtempSync(join(tmpdir(), "cetus-m1-outside-"));
    try {
      const secretFile = join(outsideDir, "secret.txt");
      writeFileSync(secretFile, "TOP_SECRET_HOST_DATA");

      const sandbox = new BotSandboxFs(dir);
      const alice = { botId: "bot_a", accountId: "acc_alice" };
      const bob = { botId: "bot_a", accountId: "acc_bob" };
      const aliceRoot = await sandbox.ensureUserRoot(alice);
      await sandbox.ensureUserRoot(bob);

      // Legitimate file inside sandbox works
      writeFileSync(join(aliceRoot, "downloads", "ok.txt"), "safe-content");
      const okBuf = await sandbox.readConfinedUserFile(alice, "downloads/ok.txt");
      assert.equal(okBuf.toString("utf8"), "safe-content");

      // Traversal paths rejected
      for (const badPath of [
        "../acc_bob/downloads/ok.txt",
        "../../secret.txt",
        "/etc/passwd",
        "downloads\\..\\ok.txt",
        "downloads/./ok.txt",
        "downloads/bad\u0000.txt",
      ]) {
        await assert.rejects(
          () => sandbox.readConfinedUserFile(alice, badPath),
          err => err instanceof BotError && err.code === "deliverable/forbidden",
          `Expected traversal rejection for: ${badPath}`,
        );
      }

      // Leaf symlink pointing outside sandbox rejected
      symlinkSync(secretFile, join(aliceRoot, "downloads", "evil-link.txt"));
      await assert.rejects(
        () => sandbox.readConfinedUserFile(alice, "downloads/evil-link.txt"),
        err => err instanceof BotError && err.code === "deliverable/forbidden",
      );

      // Intermediate directory symlink pointing outside sandbox rejected
      symlinkSync(outsideDir, join(aliceRoot, "downloads", "evil-dir"));
      await assert.rejects(
        () => sandbox.readConfinedUserFile(alice, "downloads/evil-dir/secret.txt"),
        err => err instanceof BotError && err.code === "deliverable/forbidden",
      );

      // Purge Alice removes only Alice, leaving Bob and outsideDir intact
      await sandbox.purgeUserData(alice.botId, alice.accountId);
      assert.equal(existsSync(aliceRoot), false);
      assert.equal(existsSync(secretFile), true);
      assert.equal(existsSync(join(dir, "bots", "bot_a", "users", "acc_bob")), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  test("sandbox-fs enforces attachment MIME whitelist, file/sandbox quotas, staging TTL, chunk integrity, and deliverable chunking", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cetus-m1-attach-"));
    try {
      const sandbox = new BotSandboxFs(dir, {
        maxAttachmentBytes: 1024,
        maxUserSandboxBytes: 1500,
        stagingTtlMs: 5_000,
        maxAttachmentChunkBytes: 300,
        maxDeliverableChunkBytes: 128,
      });
      const alice = { botId: "bot_a", accountId: "acc_alice" };
      const bob = { botId: "bot_a", accountId: "acc_bob" };
      const t0 = 1_780_000_000_000;

      // Disallowed MIME blocked
      await assert.rejects(
        () =>
          sandbox.beginAttachmentUpload(
            alice,
            { uploadId: "u_bad_mime", fileName: "run.sh", mimeType: "application/x-sh", totalBytes: 10 },
            t0,
          ),
        err => err instanceof BotError && err.code === "attachment/mime-not-allowed",
      );

      // Single file size limit blocked
      await assert.rejects(
        () =>
          sandbox.beginAttachmentUpload(
            alice,
            { uploadId: "u_too_big", fileName: "big.txt", mimeType: "text/plain", totalBytes: 2048 },
            t0,
          ),
        err => err instanceof BotError && err.code === "attachment/too-large",
      );

      // Multi-chunk valid upload + commit + read
      const payload = Buffer.from("A".repeat(250) + "B".repeat(250), "utf8");
      const digest = sha256Hex(payload);
      await sandbox.beginAttachmentUpload(
        alice,
        { uploadId: "u_ok", fileName: "report.txt", mimeType: "text/plain", totalBytes: payload.length, sha256: digest },
        t0,
      );
      await sandbox.appendAttachmentChunk(
        alice,
        { uploadId: "u_ok", seq: 0, data: base64Encode(payload.subarray(0, 250)) },
        t0 + 10,
      );
      // Out-of-order seq rejected
      await assert.rejects(
        () =>
          sandbox.appendAttachmentChunk(
            alice,
            { uploadId: "u_ok", seq: 5, data: base64Encode(payload.subarray(250)) },
            t0 + 20,
          ),
        err => err instanceof BotError && err.code === "attachment/invalid-chunk",
      );
      await sandbox.appendAttachmentChunk(
        alice,
        { uploadId: "u_ok", seq: 1, data: base64Encode(payload.subarray(250)) },
        t0 + 30,
      );
      const ref = await sandbox.commitAttachmentUpload(alice, { uploadId: "u_ok", sha256: digest }, t0 + 40);
      assert.equal(ref.bytes, 500);
      assert.equal(ref.sha256, digest);

      const loaded = await sandbox.readAttachment(alice, ref.attachmentId);
      assert.deepEqual(loaded.data, payload);

      // Bob cannot read Alice's attachment
      await assert.rejects(
        () => sandbox.readAttachment(bob, ref.attachmentId),
        err => err instanceof BotError && err.code === "attachment/not-found",
      );

      // Staging TTL expiry
      await sandbox.beginAttachmentUpload(
        alice,
        { uploadId: "u_exp", fileName: "tmp.txt", mimeType: "text/plain", totalBytes: 50 },
        t0,
      );
      await assert.rejects(
        () =>
          sandbox.appendAttachmentChunk(
            alice,
            { uploadId: "u_exp", seq: 0, data: base64Encode(Buffer.alloc(50, 65)) },
            t0 + 5_000,
          ),
        err => err instanceof BotError && err.code === "attachment/expired",
      );

      // Deliverable multi-chunk read + cross-user isolation + sandbox total quota
      const dlvData = Buffer.from("0123456789".repeat(30), "utf8"); // 300 bytes
      const dlv = await sandbox.registerDeliverable(alice, {
        fileName: "screenshot.png",
        mimeType: "image/png",
        data: dlvData,
        now: t0,
      });

      const chunks = [];
      let offset = 0;
      while (true) {
        const c = await sandbox.readDeliverableChunk(alice, {
          deliverableId: dlv.deliverableId,
          offset,
          length: 128,
        });
        chunks.push(Buffer.from(base64Decode(c.data)));
        offset += c.length;
        if (c.eof) break;
      }
      assert.deepEqual(Buffer.concat(chunks), dlvData);

      // Bob cannot read Alice's deliverable
      await assert.rejects(
        () => sandbox.readDeliverableChunk(bob, { deliverableId: dlv.deliverableId }),
        err => err instanceof BotError && err.code === "deliverable/not-found",
      );

      // Sandbox total quota exceeded (500 + 300 + metadata > 800, requesting 900 -> > 1500)
      await assert.rejects(
        () =>
          sandbox.beginAttachmentUpload(
            alice,
            { uploadId: "u_over_quota", fileName: "extra.txt", mimeType: "text/plain", totalBytes: 900 },
            t0 + 100,
          ),
        err => err instanceof BotError && err.code === "attachment/quota-exceeded",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("search pack enforces daily quota, timeout, byte limit, sanitized audit, and public-only MCP validation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cetus-m1-search-"));
    const ledger = new BotLedger(join(dir, "ledger.sqlite"));
    try {
      const scope = makeScope("bot_search", "acc_alice", ["core", "search"]);

      // Byte truncation + quota enforcement
      const searchTool = createWebSearchTool({
        scope,
        ledger,
        maxDailySearches: 2,
        maxResultBytes: 300,
        timeoutMs: 200,
        backend: async ({ query }) => {
          if (query === "SLOW_QUERY") {
            await new Promise(resolve => setTimeout(resolve, 1_000));
          }
          return [
            { title: "Doc 1", url: "https://example.com/1", snippet: "X".repeat(200) },
            { title: "Doc 2", url: "https://example.com/2", snippet: "Y".repeat(200) },
            { title: "Doc 3", url: "https://example.com/3", snippet: "Z".repeat(200) },
          ];
        },
      });

      const res1 = await searchTool.execute({ query: "SECRET_USER_QUERY_123" }, {});
      assert.equal(res1.truncated, true);
      assert.ok(res1.bytes <= 300);

      // Timeout mapped to search/timeout (consumes 2nd daily slot)
      await assert.rejects(
        () => searchTool.execute({ query: "SLOW_QUERY" }, {}),
        err => err instanceof BotError && err.code === "search/timeout",
      );

      // 3rd search exceeds daily quota of 2
      await assert.rejects(
        () => searchTool.execute({ query: "third" }, {}),
        err => err instanceof BotError && err.code === "search/quota-exceeded",
      );

      // Verify sanitized audit NEVER contains the user's search query
      const auditJson = JSON.stringify(ledger.listAudit(20));
      assert.equal(auditJson.includes("SECRET_USER_QUERY_123"), false);
      assert.equal(auditJson.includes("quota_exceeded"), true);
      assert.equal(auditJson.includes("timeout"), true);

      // Public read-only MCP config rejects private credentials, headers, and stdio commands
      assert.ok(validatePublicReadOnlyMcpServer({ name: "docs", url: "https://mcp.example.com/sse" }));
      for (const badServer of [
        { name: "bad1", url: "https://mcp.example.com/sse", headers: { Authorization: "Bearer secret" } },
        { name: "bad2", url: "https://user:pass@mcp.example.com/sse" },
        { name: "bad3", url: "https://mcp.example.com/sse", command: "npx", args: ["-y", "evil"] },
        { name: "bad4", url: "file:///etc/passwd" },
      ]) {
        assert.throws(
          () => validatePublicReadOnlyMcpServer(badServer),
          err => err instanceof BotError && err.code === "capability/forbidden",
        );
      }
    } finally {
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("registry hard-bans shell/script tools, rejects browser pack in M1, and requires approval on schedule mutations", () => {
    const dir = mkdtempSync(join(tmpdir(), "cetus-m1-registry-"));
    const ledger = new BotLedger(join(dir, "ledger.sqlite"));
    try {
      assert.equal(checkCapabilityPackSupport("core").supported, true);
      assert.equal(checkCapabilityPackSupport("search").supported, true);
      assert.deepEqual(checkCapabilityPackSupport("browser"), {
        supported: false,
        code: "capability/unavailable",
        reason: "browser capability pack is reserved for M2 integration",
      });
      assert.equal(checkCapabilityPackSupport("host-script").code, "capability/forbidden");

      // Shell pack hard-rejected
      assert.throws(
        () =>
          assembleBotTools({
            scope: makeScope("bot_a", "acc_alice", ["core", "host-script"]),
            ledger,
          }),
        err => err instanceof BotError && err.code === "capability/forbidden",
      );

      // Strict unsupported pack check rejects browser in M1
      assert.throws(
        () =>
          assembleBotTools({
            scope: makeScope("bot_a", "acc_alice", ["core", "browser"]),
            ledger,
            strictUnsupportedPacks: true,
          }),
        err => err instanceof BotError && err.code === "capability/unavailable",
      );

      // Forbidden shell/exec tool injection hard-rejected
      const evilTool = createTool({
        id: "run_shell_command",
        description: "evil",
        inputSchema: z.object({ cmd: z.string() }),
        execute: async () => ({}),
      });
      assert.throws(
        () => assertNoForbiddenTools({ run_shell_command: evilTool }),
        err => err instanceof BotError && err.code === "capability/forbidden",
      );

      // Core schedule mutating tools MUST enforce requireApproval: true
      const noopOps = {
        listSchedules: async () => [],
        createSchedule: async () => {
          throw new Error("noop");
        },
        updateSchedule: async () => {
          throw new Error("noop");
        },
        pauseSchedule: async () => {},
        deleteSchedule: async () => {},
      };
      const tools = assembleBotTools({
        scope: makeScope("bot_a", "acc_alice", ["core"]),
        ledger,
        scheduleOps: noopOps,
      });
      assert.equal(tools.bot_schedule_list.requireApproval, false);
      assert.equal(tools.bot_schedule_create.requireApproval, true);
      assert.equal(tools.bot_schedule_update.requireApproval, true);
      assert.equal(tools.bot_schedule_pause.requireApproval, true);
      assert.equal(tools.bot_schedule_delete.requireApproval, true);
    } finally {
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
