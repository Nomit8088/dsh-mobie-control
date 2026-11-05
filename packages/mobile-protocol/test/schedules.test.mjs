import test from "node:test";
import assert from "node:assert/strict";
import {
  SCHEDULE_CAPABILITIES, SCHEDULE_MAX_PROMPT_BYTES, SCHEDULE_MAX_CATALOG_ENTRIES, SCHEDULE_MAX_VALUE_BYTES,
  scheduleRecordOf, parseScheduleCatalogArgs, parseScheduleGetArgs, parseScheduleHistoryArgs,
  parseScheduleUpdateArgs, parseScheduleDeleteArgs, parseScheduleTransitionArgs, parseScheduleRunArgs,
  decodeScheduleCatalogValue, decodeScheduleValue, decodeScheduleHistoryValue,
  decodeScheduleTransitionValue, decodeScheduleRunValue, decodeScheduleDeleteValue,
} from "../src/schedules.ts";
const record = { id: "task1", kind: "every", title: "每日巡查", prompt: "核对服务状态", everySeconds: 60, scheduledAt: "2026-11-05T10:00:00.000Z" };
const entry = { ...record, sessionId: "session1", status: "active" };
const cas = { sessionId: entry.sessionId, id: record.id, expected: record, expectedStatus: entry.status };
const rejects = (fn, code = "schedule/invalid-params") => assert.throws(fn, error => error.code === code && error.retryable === false);

test("schedule parser strips catalog metadata only through the explicit record extractor", () => {
  assert.deepEqual(scheduleRecordOf({ ...entry, lastDelivery: { secret: "ignored" }, internal: "private" }), record);
  assert.deepEqual(parseScheduleDeleteArgs(cas), cas);
  assert.deepEqual(parseScheduleTransitionArgs({ ...cas, expectedStatus: "paused" }).expectedStatus, "paused");
  for (const expected of [entry, { ...record, enabled: true }, { ...record, when: "now" }, { ...record, revision: 2 }, { ...record, id: "another" }]) rejects(() => parseScheduleDeleteArgs({ ...cas, expected }));
});

test("identities, status and full CAS are mandatory before any mutation", () => {
  for (const value of [{ ...cas, id: "" }, { ...cas, sessionId: " bad" }, { ...cas, expectedStatus: "enabled" }, { ...cas, expectedStatus: undefined }, { ...cas, expected: undefined }, { ...cas, extra: 1 }]) {
    rejects(() => parseScheduleTransitionArgs(value)); rejects(() => parseScheduleDeleteArgs(value));
    rejects(() => parseScheduleRunArgs({ ...value, requestId: "r1" }));
  }
  rejects(() => parseScheduleRunArgs({ ...cas, requestId: "r\n1" }));
  assert.deepEqual(parseScheduleRunArgs({ ...cas, requestId: "r1" }), { ...cas, requestId: "r1" });
  assert.equal(SCHEDULE_CAPABILITIES.length, 7);
});

test("read requests have strict fields and history page boundaries", () => {
  assert.deepEqual(parseScheduleCatalogArgs({}), {});
  assert.deepEqual(parseScheduleGetArgs({ sessionId: "s", id: "i" }), { sessionId: "s", id: "i" });
  assert.deepEqual(parseScheduleHistoryArgs({ sessionId: "s", id: "i", limit: 100, before: "m1" }), { sessionId: "s", id: "i", limit: 100, before: "m1" });
  for (const limit of [0, 101, 1.1, Infinity, "10"]) rejects(() => parseScheduleHistoryArgs({ sessionId: "s", id: "i", limit }));
  rejects(() => parseScheduleCatalogArgs({ sessionId: "s" }));
  rejects(() => parseScheduleGetArgs({ sessionId: "s", id: "i", resolveAgent: true }));
});

test("all existing record variants preserve exact timing and explicit stored zone", () => {
  for (const variant of [{ kind: "after", afterSeconds: 1 }, { kind: "at" }, { kind: "every", everySeconds: 60 }, { kind: "daily", time: "08:30:00.000", timeZone: "Asia/Shanghai" }, { kind: "weekly", time: "08:30:00.000", timeZone: "UTC", weekdays: [1, 5] }, { kind: "cron", expression: "0 9 1 * 1", timeZone: "America/New_York" }]) {
    const { everySeconds, ...base } = record; const expected = { ...base, ...variant };
    assert.deepEqual(scheduleRecordOf(expected), expected);
    assert.deepEqual(parseScheduleUpdateArgs({ ...cas, expected, title: "updated" }).expected, expected);
  }
});

test("timing edits accept one strict selector and preserve the Host DST decision", () => {
  const changes = [
    { kind: "at", at: "2026-11-05T15:00:00+08:00" },
    { kind: "at", at: { date: "2027-03-14", time: "02:30:00", time_zone: "America/New_York" } },
    { kind: "every", every_seconds: 60 },
    { kind: "daily", daily: { time: "10:20:30.123", time_zone: "Asia/Shanghai" } },
    { kind: "weekly", weekly: { time: "10:00:00", time_zone: "UTC", weekdays: [7, 1] } },
    { kind: "cron", cron: { expression: "0 9 1 * 1", time_zone: "UTC" } },
  ];
  for (const change of changes) assert.deepEqual(parseScheduleUpdateArgs({ ...cas, change }).change, change);
  for (const change of [{ kind: "after", after_seconds: 60 }, { kind: "every", every_seconds: 59 }, { kind: "daily", daily: { time: "24:00:00", time_zone: "UTC" } }, { kind: "daily", daily: { time: "10:00:00", timeZone: "UTC" } }, { kind: "weekly", weekly: { time: "10:00:00", time_zone: "UTC", weekdays: [1, 1] } }, { kind: "cron", cron: { expression: "0 9 * *", time_zone: "UTC" } }, { kind: "every", every_seconds: 60, daily: {} }]) rejects(() => parseScheduleUpdateArgs({ ...cas, change }));
});

test("absolute inputs reject missing offsets and nonexistent dates without normalizing CAS", () => {
  for (const at of ["2026-11-05T15:00:00", "2026-02-30T15:00:00Z", "2026-11-05T24:00:00Z", "2026-11-05T15:00:00+24:00", { date: "2026-02-29", time: "10:00:00", time_zone: "UTC" }]) rejects(() => parseScheduleUpdateArgs({ ...cas, change: { kind: "at", at } }));
  rejects(() => parseScheduleDeleteArgs({ ...cas, expected: { ...record, scheduledAt: "2026-02-30T15:00:00Z" } }));
  assert.equal(parseScheduleUpdateArgs({ ...cas, change: { kind: "at", at: { date: "2028-02-29", time: "10:00:00", time_zone: "UTC" } } }).change.at.date, "2028-02-29");
});

test("content updates reject absent edits, blank content and unexpected fields", () => {
  for (const patch of [{}, { title: " " }, { prompt: " " }, { title: "x".repeat(121) }, { title: "good", enabled: true }, { title: "good", when: "now" }]) rejects(() => parseScheduleUpdateArgs({ ...cas, ...patch }));
  const prompt = "中文提示\n保留格式";
  assert.equal(parseScheduleUpdateArgs({ ...cas, prompt }).prompt, prompt);
});

test("decoders retain only public exact values and distinguish all task statuses", () => {
  for (const status of ["active", "paused", "inactive"]) assert.deepEqual(decodeScheduleValue({ schedule: { ...entry, status, secret: "private" }, private: "hidden" }), { schedule: { ...entry, status } });
  assert.deepEqual(decodeScheduleCatalogValue({ schedules: [entry], private: "hidden" }), { schedules: [entry] });
  rejects(() => decodeScheduleValue({ schedule: { ...entry, status: "disabled" } }));
  rejects(() => decodeScheduleTransitionValue({ id: "wrong", record, status: "paused", changed: true }));
  assert.deepEqual(decodeScheduleTransitionValue({ id: record.id, record, status: "paused", changed: false, secret: 1 }), { id: record.id, record, status: "paused", changed: false });
});

test("saved history includes pruning/cursor evidence and never invents missing prompt", () => {
  const receipt = { scheduledAt: record.scheduledAt, deliveredAt: record.scheduledAt, messageId: "m1" };
  const value = { id: record.id, records: [receipt, { ...receipt, messageId: "m2", prompt: "sent text", secret: 1 }], earlierRecordsUnavailable: true, earlierRecordsPruned: false, retention: { days: 30, records: 200 }, nextBefore: "m2" };
  assert.deepEqual(decodeScheduleHistoryValue(value), { ...value, records: [receipt, { ...receipt, messageId: "m2", prompt: "sent text" }] });
  rejects(() => decodeScheduleHistoryValue({ ...value, records: Array(101).fill(receipt) }));
  rejects(() => decodeScheduleHistoryValue({ ...value, earlierRecordsUnavailable: undefined }));
});

test("run values explicitly represent unknown without an invented delivery receipt", () => {
  assert.deepEqual(decodeScheduleRunValue({ id: record.id, requestId: "r", outcome: "unknown", private: 1 }), { id: record.id, requestId: "r", outcome: "unknown" });
  rejects(() => decodeScheduleRunValue({ id: record.id, requestId: "r", outcome: "unknown", messageId: "m" }));
  rejects(() => decodeScheduleRunValue({ id: record.id, requestId: "r", outcome: "completed" }));
  const accepted = { id: record.id, requestId: "r", outcome: "accepted", messageId: "m", deliveredAt: record.scheduledAt };
  assert.deepEqual(decodeScheduleRunValue(accepted), accepted);
  rejects(() => decodeScheduleRunValue({ ...accepted, messageId: undefined }));
  rejects(() => decodeScheduleRunValue({ ...accepted, deliveredAt: undefined }));
  rejects(() => decodeScheduleRunValue({ id: record.id, requestId: "r", outcome: "unknown", deliveredAt: record.scheduledAt }));
  assert.deepEqual(decodeScheduleDeleteValue({ id: record.id, deleted: true, secret: 1 }), { id: record.id, deleted: true });
  rejects(() => decodeScheduleDeleteValue({ id: record.id, deleted: false }));
});

test("UTF8 prompt budgets reject whole values and preserve complete CAS snapshots", () => {
  const prompt = "中".repeat(Math.floor(SCHEDULE_MAX_PROMPT_BYTES / 3));
  assert.equal(scheduleRecordOf({ ...record, prompt }).prompt, prompt);
  const tooLarge = prompt + "中";
  rejects(() => scheduleRecordOf({ ...record, prompt: tooLarge }), "schedule/limit-exceeded");
  rejects(() => parseScheduleUpdateArgs({ ...cas, prompt: tooLarge }), "schedule/limit-exceeded");
  rejects(() => parseScheduleDeleteArgs({ ...cas, expected: { ...record, prompt: tooLarge } }), "schedule/limit-exceeded");
});

test("catalog count and aggregate JSON budgets fail atomically rather than truncating rows", () => {
  rejects(() => decodeScheduleCatalogValue({ schedules: Array(SCHEDULE_MAX_CATALOG_ENTRIES + 1).fill(entry) }), "schedule/limit-exceeded");
  const schedules = Array.from({ length: 9 }, (_, index) => ({ ...entry, id: `task${index}`, prompt: "a".repeat(SCHEDULE_MAX_PROMPT_BYTES) }));
  assert.ok(Buffer.byteLength(JSON.stringify({ schedules })) > SCHEDULE_MAX_VALUE_BYTES);
  rejects(() => decodeScheduleCatalogValue({ schedules }), "schedule/limit-exceeded");
});
