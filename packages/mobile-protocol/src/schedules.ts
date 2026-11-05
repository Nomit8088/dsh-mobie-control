/** Host-owned reminders. Delivery acknowledgment is distinct from model completion. */
import { BridgeError } from "./errors.ts";
import { utf8 } from "./util.ts";

/** Mobile transport budgets, never truncation of a Host record or its CAS snapshot. */
export const SCHEDULE_MAX_PROMPT_BYTES = 64 * 1024;
export const SCHEDULE_MAX_CATALOG_ENTRIES = 1000;
export const SCHEDULE_MAX_VALUE_BYTES = 512 * 1024;
function budget(value: unknown): void { if (utf8(JSON.stringify(value)).length > SCHEDULE_MAX_VALUE_BYTES) throw new BridgeError("schedule/limit-exceeded"); }
function prompt(value: unknown): string { const result = text(value); if (utf8(result).length > SCHEDULE_MAX_PROMPT_BYTES) throw new BridgeError("schedule/limit-exceeded"); return result; }

export const SCHEDULE_CAPABILITIES = ["schedule/read", "schedule/history", "schedule/update", "schedule/delete", "schedule/pause", "schedule/resume", "schedule/run"] as const;
export type ScheduleCapability = typeof SCHEDULE_CAPABILITIES[number];
export type ScheduleStatus = "active" | "paused" | "inactive";
interface ScheduleBase { id: string; title: string; prompt: string; scheduledAt: string }
export type ScheduleRecord = ScheduleBase & (
  | { kind: "after"; afterSeconds: number }
  | { kind: "at" }
  | { kind: "every"; everySeconds: number }
  | { kind: "daily"; time: string; timeZone: string }
  | { kind: "weekly"; time: string; timeZone: string; weekdays: number[] }
  | { kind: "cron"; expression: string; timeZone: string }
);
export interface ScheduleDeliveryReceipt { scheduledAt: string; deliveredAt: string; messageId: string }
export interface ScheduleDeliveryRecord extends ScheduleDeliveryReceipt { prompt?: string }
export type ScheduleCatalogEntry = ScheduleRecord & { sessionId: string; status: ScheduleStatus; lastDelivery?: ScheduleDeliveryReceipt };
export interface ScheduleLocalAt { date: string; time: string; time_zone: string }
export interface ScheduleDailyInput { time: string; time_zone: string }
export type ScheduleTimingChange =
  | { kind: "at"; at: string | ScheduleLocalAt }
  | { kind: "every"; every_seconds: number }
  | { kind: "daily"; daily: ScheduleDailyInput }
  | { kind: "weekly"; weekly: ScheduleDailyInput & { weekdays: number[] } }
  | { kind: "cron"; cron: { expression: string; time_zone: string } };
export interface ScheduleGetArgs { sessionId: string; id: string }
export interface ScheduleTransitionArgs extends ScheduleGetArgs { expected: ScheduleRecord; expectedStatus: ScheduleStatus }
export interface ScheduleUpdateArgs extends ScheduleTransitionArgs { title?: string; prompt?: string; change?: ScheduleTimingChange }
export type ScheduleDeleteArgs = ScheduleTransitionArgs;
export interface ScheduleRunArgs extends ScheduleTransitionArgs { requestId: string }
export interface ScheduleHistoryArgs extends ScheduleGetArgs { limit?: number; before?: string }
export interface ScheduleCatalogValue { schedules: ScheduleCatalogEntry[] }
export interface ScheduleValue { schedule: ScheduleCatalogEntry }
export interface ScheduleHistoryValue {
  id: string; records: ScheduleDeliveryRecord[]; earlierRecordsUnavailable: boolean; earlierRecordsPruned: boolean;
  retention: { days: number; records: number }; nextBefore?: string;
}
export interface ScheduleMethodArgsMap {
  "schedule/catalog": Record<string, never>; "schedule/get": ScheduleGetArgs; "schedule/history": ScheduleHistoryArgs;
  "schedule/update": ScheduleUpdateArgs; "schedule/delete": ScheduleDeleteArgs; "schedule/pause": ScheduleTransitionArgs;
  "schedule/resume": ScheduleTransitionArgs; "schedule/run": ScheduleRunArgs;
}
export interface ScheduleMethodValueMap {
  "schedule/catalog": ScheduleCatalogValue; "schedule/get": ScheduleValue; "schedule/history": ScheduleHistoryValue;
  "schedule/update": ScheduleValue; "schedule/delete": ScheduleDeleteValue; "schedule/pause": ScheduleTransitionValue;
  "schedule/resume": ScheduleTransitionValue; "schedule/run": ScheduleRunValue;
}
export interface ScheduleDeleteValue { id: string; deleted: true }
export interface ScheduleTransitionValue { id: string; changed: boolean; record: ScheduleRecord; status: ScheduleStatus }
/** accepted means durable inbox admission; unknown must never trigger a new requestId automatically. */
export type ScheduleRunValue = { id: string; requestId: string } & (
  | { outcome: "accepted"; messageId: string; deliveredAt: string }
  | { outcome: "unknown"; messageId?: never; deliveredAt?: never }
);

type Row = Record<string, unknown>;
function invalid(): never { throw new BridgeError("schedule/invalid-params"); }
function object(value: unknown): Row { if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(); return value as Row; }
function keys(value: Row, allowed: string[]): void { if (Object.keys(value).some(key => !allowed.includes(key))) invalid(); }
function text(value: unknown): string { if (typeof value !== "string" || !value.trim()) return invalid(); return value; }
function identifier(value: unknown): string { const result = text(value); if (result.length > 256 || result.trim() !== result || /[\u0000-\u001f\u007f]/.test(result)) invalid(); return result; }
function title(value: unknown): string { const result = text(value); if (result.length > 120) invalid(); return result; }
function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return invalid(); return value; }
function bool(value: unknown): boolean { if (typeof value !== "boolean") return invalid(); return value; }
function status(value: unknown): ScheduleStatus { if (value !== "active" && value !== "paused" && value !== "inactive") return invalid(); return value; }
function date(value: unknown): string { const result = text(value); if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || !Number.isFinite(Date.parse(`${result}T00:00:00Z`)) || new Date(`${result}T00:00:00Z`).toISOString().slice(0, 10) !== result) invalid(); return result; }
function instant(value: unknown): string { const result = text(value); if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(result) || !Number.isFinite(Date.parse(result))) invalid(); date(result.slice(0, 10)); return result; }
function localTime(value: unknown): string { const result = text(value); if (!/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?$/.test(result)) invalid(); return result; }
function zone(value: unknown): string { const result = text(value); try { new Intl.DateTimeFormat("en", { timeZone: result }); } catch { invalid(); } return result; }
function weekdays(value: unknown): number[] { if (!Array.isArray(value) || value.length < 1 || value.length > 7) return invalid(); const result = value.map(day => integer(day, 1, 7)); if (new Set(result).size !== result.length) invalid(); return result; }
function expression(value: unknown): string { const result = text(value); if (result.length > 512 || result.trim().split(/\s+/).length !== 5) invalid(); return result; }

/** Extract only the complete Host CAS record; catalog metadata never enters expected. */
export function scheduleRecordOf(value: unknown): ScheduleRecord {
  const source = object(value);
  const base = { id: identifier(source.id), title: title(source.title), prompt: prompt(source.prompt), scheduledAt: instant(source.scheduledAt) };
  switch (source.kind) {
    case "after": return { ...base, kind: "after", afterSeconds: integer(source.afterSeconds, 1) };
    case "at": return { ...base, kind: "at" };
    case "every": return { ...base, kind: "every", everySeconds: integer(source.everySeconds, 60) };
    case "daily": return { ...base, kind: "daily", time: localTime(source.time), timeZone: zone(source.timeZone) };
    case "weekly": return { ...base, kind: "weekly", time: localTime(source.time), timeZone: zone(source.timeZone), weekdays: weekdays(source.weekdays) };
    case "cron": return { ...base, kind: "cron", expression: expression(source.expression), timeZone: zone(source.timeZone) };
    default: return invalid();
  }
}
function expectedRecord(value: unknown): ScheduleRecord { const result = scheduleRecordOf(value); keys(object(value), Object.keys(result)); return result; }
function identity(source: Row): ScheduleGetArgs { return { sessionId: identifier(source.sessionId), id: identifier(source.id) }; }
function transition(source: Row): ScheduleTransitionArgs { const result = { ...identity(source), expected: expectedRecord(source.expected), expectedStatus: status(source.expectedStatus) }; if (result.id !== result.expected.id) invalid(); return result; }
export function parseScheduleCatalogArgs(value: unknown): Record<string, never> { keys(object(value), []); return {}; }
export function parseScheduleGetArgs(value: unknown): ScheduleGetArgs { const source = object(value); keys(source, ["sessionId", "id"]); return identity(source); }
export function parseScheduleHistoryArgs(value: unknown): ScheduleHistoryArgs {
  const source = object(value); keys(source, ["sessionId", "id", "limit", "before"]);
  return { ...identity(source), ...(source.limit === undefined ? {} : { limit: integer(source.limit, 1, 100) }), ...(source.before === undefined ? {} : { before: identifier(source.before) }) };
}
function timing(value: unknown): ScheduleTimingChange {
  const source = object(value);
  if (source.kind === "at") {
    keys(source, ["kind", "at"]);
    if (typeof source.at === "string") return { kind: "at", at: instant(source.at) };
    const at = object(source.at); keys(at, ["date", "time", "time_zone"]);
    return { kind: "at", at: { date: date(at.date), time: localTime(at.time), time_zone: zone(at.time_zone) } };
  }
  if (source.kind === "every") { keys(source, ["kind", "every_seconds"]); return { kind: "every", every_seconds: integer(source.every_seconds, 60) }; }
  if (source.kind === "daily" || source.kind === "weekly") {
    const kind = source.kind; keys(source, ["kind", kind]); const input = object(source[kind]); keys(input, kind === "weekly" ? ["time", "time_zone", "weekdays"] : ["time", "time_zone"]);
    const daily = { time: localTime(input.time), time_zone: zone(input.time_zone) };
    return kind === "daily" ? { kind, daily } : { kind, weekly: { ...daily, weekdays: weekdays(input.weekdays) } };
  }
  if (source.kind === "cron") { keys(source, ["kind", "cron"]); const cron = object(source.cron); keys(cron, ["expression", "time_zone"]); return { kind: "cron", cron: { expression: expression(cron.expression), time_zone: zone(cron.time_zone) } }; }
  return invalid();
}
export function parseScheduleTransitionArgs(value: unknown): ScheduleTransitionArgs { const source = object(value); keys(source, ["sessionId", "id", "expected", "expectedStatus"]); return transition(source); }
export const parseScheduleDeleteArgs = parseScheduleTransitionArgs;
export function parseScheduleRunArgs(value: unknown): ScheduleRunArgs { const source = object(value); keys(source, ["sessionId", "id", "expected", "expectedStatus", "requestId"]); return { ...transition(source), requestId: identifier(source.requestId) }; }
export function parseScheduleUpdateArgs(value: unknown): ScheduleUpdateArgs {
  const source = object(value); keys(source, ["sessionId", "id", "expected", "expectedStatus", "title", "prompt", "change"]);
  if (source.title === undefined && source.prompt === undefined && source.change === undefined) invalid();
  return { ...transition(source), ...(source.title === undefined ? {} : { title: title(source.title) }), ...(source.prompt === undefined ? {} : { prompt: prompt(source.prompt) }), ...(source.change === undefined ? {} : { change: timing(source.change) }) };
}
function receipt(value: unknown): ScheduleDeliveryReceipt { const source = object(value); return { scheduledAt: instant(source.scheduledAt), deliveredAt: instant(source.deliveredAt), messageId: identifier(source.messageId) }; }
export function decodeScheduleEntry(value: unknown): ScheduleCatalogEntry {
  const source = object(value); return { ...scheduleRecordOf(source), sessionId: identifier(source.sessionId), status: status(source.status), ...(source.lastDelivery === undefined ? {} : { lastDelivery: receipt(source.lastDelivery) }) };
}
export function decodeScheduleCatalogValue(value: unknown): ScheduleCatalogValue { const source = object(value); if (!Array.isArray(source.schedules)) invalid(); if (source.schedules.length > SCHEDULE_MAX_CATALOG_ENTRIES) throw new BridgeError("schedule/limit-exceeded"); const result = { schedules: (source.schedules as unknown[]).map(decodeScheduleEntry) }; budget(result); return result; }
export function decodeScheduleValue(value: unknown): ScheduleValue { return { schedule: decodeScheduleEntry(object(value).schedule) }; }
export function decodeScheduleHistoryValue(value: unknown): ScheduleHistoryValue {
  const source = object(value), retention = object(source.retention); if (!Array.isArray(source.records) || source.records.length > 100) invalid();
  const result = { id: identifier(source.id), records: (source.records as unknown[]).map(value => { const source = object(value); return { ...receipt(source), ...(source.prompt === undefined ? {} : { prompt: prompt(source.prompt) }) }; }), earlierRecordsUnavailable: bool(source.earlierRecordsUnavailable), earlierRecordsPruned: bool(source.earlierRecordsPruned), retention: { days: integer(retention.days, 1), records: integer(retention.records, 1) }, ...(source.nextBefore === undefined ? {} : { nextBefore: identifier(source.nextBefore) }) }; budget(result); return result;
}
export function decodeScheduleDeleteValue(value: unknown): ScheduleDeleteValue { const source = object(value); if (source.deleted !== true) invalid(); return { id: identifier(source.id), deleted: true }; }
export function decodeScheduleTransitionValue(value: unknown): ScheduleTransitionValue { const source = object(value), record = scheduleRecordOf(source.record), id = identifier(source.id); if (record.id !== id) invalid(); return { id, changed: bool(source.changed), record, status: status(source.status) }; }
export function decodeScheduleRunValue(value: unknown): ScheduleRunValue {
  const source = object(value); if (source.outcome !== "accepted" && source.outcome !== "unknown") invalid();
  if (source.outcome === "unknown" && (source.messageId !== undefined || source.deliveredAt !== undefined)) invalid();
  const identity = { id: identifier(source.id), requestId: identifier(source.requestId) };
  return source.outcome === "accepted"
    ? { ...identity, outcome: "accepted", messageId: identifier(source.messageId), deliveredAt: instant(source.deliveredAt) }
    : { ...identity, outcome: "unknown" };
}
