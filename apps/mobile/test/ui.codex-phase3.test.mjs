/** Phase 3 Codex helpers & capabilities: permissions, schedule formatting/editing, activity buffers, and historical image attachment reading. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { CAP_SESSION_ATTACHMENT } from "@dsh-mobile/protocol";

import { record, userMessage } from "../../../tools/reducer-fixtures/build.mjs";
import { connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";
import { appendJobOutput, buildSubagentRows, oldestRecordSeq } from "../src/ui/codex/activity-helpers.ts";
import {
  buildScheduleUpdatePatch,
  canEditScheduleTiming,
  createScheduleEditDraft,
  formatScheduleDuration,
  formatScheduleRule,
  scheduleFailureLabel,
} from "../src/ui/codex/schedule-format.ts";
import {
  imageFilenameWithExt,
  isHighRiskPermissionPreset,
  permissionIconKind,
  permissionOptionLabel,
  presetOptionLabel,
} from "../src/ui/codex/session-permissions.ts";

test("session permission helpers classify risk, icons, labels, and image filenames", () => {
  assert.equal(isHighRiskPermissionPreset("danger-full-access"), true);
  assert.equal(isHighRiskPermissionPreset("full-access"), true);
  assert.equal(isHighRiskPermissionPreset("workspace-write"), false);
  assert.equal(isHighRiskPermissionPreset("read-only"), false);

  assert.equal(permissionIconKind("read-only"), "read-only");
  assert.equal(permissionIconKind("workspace-write"), "workspace-write");
  assert.equal(permissionIconKind("danger-full-access"), "full-access");
  assert.equal(permissionIconKind("auto-review"), "auto-review");
  assert.equal(permissionIconKind(undefined), "default");

  const options = [{ id: "workspace-write", label: "工作区读写" }];
  assert.equal(permissionOptionLabel("workspace-write", options), "工作区读写");
  assert.equal(permissionOptionLabel(undefined, options), "默认权限");
  assert.equal(presetOptionLabel(undefined, options), "默认预设");

  assert.equal(imageFilenameWithExt("screenshot", "image/png"), "screenshot.png");
  assert.equal(imageFilenameWithExt("photo.JPG", "image/jpeg"), "photo.JPG");
  assert.equal(imageFilenameWithExt("../dir/anim", "image/webp"), "anim.webp");
});

test("schedule format helpers format rules, support single-shot time edits, preserve recurring rules, and map errors", () => {
  assert.equal(formatScheduleDuration(90), "1 分钟 30 秒");
  assert.equal(formatScheduleDuration(3600), "1 小时");
  assert.equal(formatScheduleRule({ id: "1", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "after", afterSeconds: 120 }), "延时执行 · 2 分钟后");
  assert.equal(formatScheduleRule({ id: "2", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "at" }), "单次定时");
  assert.equal(formatScheduleRule({ id: "3", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "every", everySeconds: 3600 }), "周期重复 · 每 1 小时");
  assert.equal(formatScheduleRule({ id: "4", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "daily", time: "09:00:00", timeZone: "Asia/Shanghai" }), "每天 · 09:00（Asia/Shanghai）");
  assert.equal(formatScheduleRule({ id: "5", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "weekly", time: "09:30:00", timeZone: "UTC", weekdays: [5, 1] }), "每周一、五 · 09:30（UTC）");
  assert.equal(formatScheduleRule({ id: "6", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "cron", expression: "0 9 * * 1-5", timeZone: "America/New_York" }), "Cron · 0 9 * * 1-5（America/New_York）");

  assert.equal(canEditScheduleTiming({ id: "1", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "at" }), true);
  assert.equal(canEditScheduleTiming({ id: "2", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "after", afterSeconds: 60 }), true);
  assert.equal(canEditScheduleTiming({ id: "3", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "every", everySeconds: 60 }), false);
  assert.equal(canEditScheduleTiming({ id: "4", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "daily", time: "09:00:00", timeZone: "UTC" }), false);
  assert.equal(canEditScheduleTiming({ id: "5", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "weekly", time: "09:00:00", timeZone: "UTC", weekdays: [1] }), false);
  assert.equal(canEditScheduleTiming({ id: "6", title: "A", prompt: "p", scheduledAt: "2026-12-01T01:00:00Z", kind: "cron", expression: "0 9 * * *", timeZone: "UTC" }), false);

  const dailyEntry = {
    id: "sch-1",
    sessionId: "S",
    title: "早报",
    prompt: "汇总昨夜任务",
    scheduledAt: "2026-12-01T01:00:00.000Z",
    kind: "daily",
    time: "09:00:00",
    timeZone: "Asia/Shanghai",
    status: "active",
  };
  const dailyDraft = createScheduleEditDraft(dailyEntry, "+08:00");
  assert.deepEqual(buildScheduleUpdatePatch(dailyEntry, dailyDraft), { ok: false, error: "尚未修改任何内容" });
  assert.deepEqual(buildScheduleUpdatePatch(dailyEntry, { ...dailyDraft, atDate: "2026-12-02" }), { ok: false, error: "尚未修改任何内容" });
  assert.deepEqual(buildScheduleUpdatePatch(dailyEntry, { ...dailyDraft, title: "早间总结" }), { ok: true, patch: { title: "早间总结" } });

  const atEntry = {
    id: "sch-at",
    sessionId: "S",
    title: "单次检查",
    prompt: "检查部署",
    scheduledAt: "2026-12-01T01:00:00.000Z",
    kind: "at",
    status: "active",
  };
  const atDraft = createScheduleEditDraft(atEntry, "+08:00");
  assert.equal(atDraft.atDate, "2026-12-01");
  assert.equal(atDraft.atTime, "09:00");
  assert.equal(atDraft.atOffset, "+08:00");
  assert.deepEqual(buildScheduleUpdatePatch(atEntry, atDraft), { ok: false, error: "尚未修改任何内容" });
  assert.deepEqual(buildScheduleUpdatePatch(atEntry, { ...atDraft, atTime: "10:30" }), {
    ok: true,
    patch: { change: { kind: "at", at: "2026-12-01T10:30:00+08:00" } },
  });
  assert.equal(buildScheduleUpdatePatch(atEntry, { ...atDraft, atOffset: "UTC+8" }).ok, false);
  assert.equal(buildScheduleUpdatePatch(atEntry, { ...atDraft, atDate: "2026-02-30" }).ok, false);
  assert.match(scheduleFailureLabel({ code: "schedule/conflict" }, "fallback"), /保留草稿/);
});

test("activity helpers accumulate job output, bound characters, and reduce subagent messages chronologically", () => {
  const job = { id: "j1", owner: "S", kind: "shell", label: "build", status: "running", startedAt: 1, output: { total: 10, earliest: 0 } };
  const first = appendJobOutput(null, {
    sessionId: "S",
    job,
    chunks: [{ at: 0, text: "line 1\n", channel: "stdout" }],
    next: 7,
    lossy: false,
    truncated: true,
  });
  assert.equal(first.plainText, "line 1\n");

  const second = appendJobOutput(first, {
    sessionId: "S",
    job: { ...job, status: "completed", output: { total: 20, earliest: 0 } },
    chunks: [{ at: 12, text: "error!", channel: "stderr", gapBefore: true }],
    next: 20,
    lossy: true,
    truncated: false,
  }, 18);
  assert.equal(second.lossy, true);
  assert.equal(second.displayTrimmed, true);
  assert.equal(second.plainText.length, 18);
  assert.ok(second.plainText.endsWith("error!"));

  const records = [record(userMessage(2, 1000, "first child message")), record(userMessage(5, 2000, "second child message"))];
  assert.equal(oldestRecordSeq(records), 2);
  const rows = buildSubagentRows("c1", 5, records, false);
  const userTexts = rows.filter((row) => row.kind === "item" && row.item.kind === "user").map((row) => row.item.text);
  assert.deepEqual(userTexts, ["first child message", "second child message"]);
});

test("readSessionAttachment reassembles chunks, verifies sha256, isolates/evicts cache, and supports abort", async (t) => {
  const rawBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]);
  const digest = createHash("sha256").update(rawBytes).digest("hex");
  const attachmentId = `sha256:${digest}`;
  let rpcCalls = 0;
  let corruptNext = false;
  let caps = ["session/list", "session/history", CAP_SESSION_ATTACHMENT];

  const { store } = await connectShared(t, fixture({ shared: true }), {
    rpc: ({ method, args }) => {
      switch (method) {
        case "host/info":
          return ok({ caps });
        case "session/list":
          return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
        case "session/history":
          return ok(HISTORY);
        case "session/attachment": {
          rpcCalls += 1;
          const offset = args.offset ?? 0;
          if (corruptNext) {
            const bad = Uint8Array.from(rawBytes);
            bad[0] ^= 0xff;
            return ok({
              attachmentId,
              mediaType: "image/png",
              bytes: bad.length,
              width: 10,
              height: 10,
              offset: 0,
              length: bad.length,
              data: Buffer.from(bad).toString("base64"),
              eof: true,
            });
          }
          const slice = offset === 0 ? rawBytes.subarray(0, 4) : rawBytes.subarray(4);
          return ok({
            attachmentId,
            mediaType: "image/png",
            bytes: rawBytes.length,
            width: 10,
            height: 10,
            offset,
            length: slice.length,
            data: Buffer.from(slice).toString("base64"),
            eof: offset + slice.length === rawBytes.length,
          });
        }
      }
    },
  });

  await store.openHistory("S");
  await assert.rejects(() => store.readSessionAttachment("att_temp"), { code: "protocol/args-invalid" });
  await assert.rejects(() => store.readSessionAttachment("/etc/passwd"), { code: "protocol/args-invalid" });

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => store.readSessionAttachment(attachmentId, aborted.signal), { code: "authority/unavailable" });

  const first = await store.readSessionAttachment(attachmentId);
  assert.deepEqual(first.bytes, rawBytes);
  assert.equal(first.mediaType, "image/png");
  assert.equal(rpcCalls, 2);

  // Cache hit avoids network RPC within the same session/connection generation.
  const cached = await store.readSessionAttachment(attachmentId);
  assert.deepEqual(cached.bytes, rawBytes);
  assert.equal(rpcCalls, 2);

  // Returning to session list clears cache.
  store.closeSelection();
  await store.openHistory("S");
  corruptNext = true;
  await assert.rejects(() => store.readSessionAttachment(attachmentId), { code: "session/attachment-invalid" });
  corruptNext = false;

  // Missing capability refuses attachment read cleanly.
  caps = ["session/list", "session/history"];
  await store.loadCapabilities();
  await assert.rejects(() => store.readSessionAttachment(attachmentId), { code: "permission/denied" });
});
