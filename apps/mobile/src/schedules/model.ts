/** Presentation and editor values preserve the host's exact CAS record and zone. */
import { parseScheduleUpdateArgs, scheduleRecordOf, type ScheduleCatalogEntry, type ScheduleRecord,
  type ScheduleStatus, type ScheduleTimingChange, type ScheduleUpdateArgs } from "@dsh-mobile/protocol";

export type ScheduleAction = "pause" | "resume" | "run" | "delete";
export interface ScheduleDraft {
  sessionId: string; expected: ScheduleRecord; expectedStatus: ScheduleStatus;
  title: string; prompt: string; changeTiming: boolean;
  kind: "at" | "every" | "daily" | "weekly" | "cron";
  at: string; everySeconds: string; time: string; timeZone: string; weekdays: string; expression: string;
}
export function scheduleIdentity(entry: Pick<ScheduleCatalogEntry, "sessionId" | "id">): string {
  return JSON.stringify([entry.sessionId, entry.id]);
}
export function scheduleStatusLabel(status: ScheduleStatus): string {
  return status === "active" ? "已启用" : status === "paused" ? "已暂停" : "已结束";
}
export function scheduleRuleLabel(record: ScheduleRecord): string {
  switch (record.kind) {
    case "after": return `单次延时 ${record.afterSeconds} 秒`;
    case "at": return `单次 · ${record.scheduledAt}`;
    case "every": return `每 ${record.everySeconds} 秒`;
    case "daily": return `每天 ${record.time} · ${record.timeZone}`;
    case "weekly": return `每周 ${record.weekdays.map(day => ["", "一", "二", "三", "四", "五", "六", "日"][day]).join("、")} ${record.time} · ${record.timeZone}`;
    case "cron": return `Cron ${record.expression} · ${record.timeZone}`;
  }
}
export function sameScheduleRecord(left: ScheduleRecord, right: ScheduleRecord): boolean {
  return JSON.stringify(scheduleRecordOf(left)) === JSON.stringify(scheduleRecordOf(right));
}
export function draftIsStale(draft: ScheduleDraft, entry: ScheduleCatalogEntry | null): boolean {
  return !entry || draft.sessionId !== entry.sessionId || draft.expectedStatus !== entry.status || !sameScheduleRecord(draft.expected, entry);
}
export function createScheduleDraft(entry: ScheduleCatalogEntry): ScheduleDraft {
  return { sessionId: entry.sessionId, expected: scheduleRecordOf(entry), expectedStatus: entry.status,
    title: entry.title, prompt: entry.prompt, changeTiming: false, kind: entry.kind === "after" ? "at" : entry.kind,
    at: entry.scheduledAt, everySeconds: entry.kind === "every" ? String(entry.everySeconds) : "3600",
    time: entry.kind === "daily" || entry.kind === "weekly" ? entry.time : "09:00:00",
    timeZone: "timeZone" in entry ? entry.timeZone : "UTC",
    weekdays: entry.kind === "weekly" ? entry.weekdays.join(",") : "1,2,3,4,5",
    expression: entry.kind === "cron" ? entry.expression : "0 9 * * *" };
}
export function scheduleDraftArgs(draft: ScheduleDraft): ScheduleUpdateArgs {
  let change: ScheduleTimingChange | undefined;
  if (draft.changeTiming) {
    switch (draft.kind) {
      case "at": change = { kind: "at", at: draft.at.trim() }; break;
      case "every":
        if (!/^\d+$/.test(draft.everySeconds.trim())) throw new Error("间隔须为不少于 60 的整数秒");
        change = { kind: "every", every_seconds: Number(draft.everySeconds) }; break;
      case "daily": change = { kind: "daily", daily: { time: draft.time.trim(), time_zone: draft.timeZone.trim() } }; break;
      case "weekly": {
        const parts = draft.weekdays.split(",").map(value => value.trim());
        if (parts.some(value => !/^[1-7]$/.test(value))) throw new Error("星期请用 1–7，以英文逗号分隔");
        change = { kind: "weekly", weekly: { time: draft.time.trim(), time_zone: draft.timeZone.trim(), weekdays: parts.map(Number) } }; break;
      }
      case "cron": change = { kind: "cron", cron: { expression: draft.expression.trim(), time_zone: draft.timeZone.trim() } }; break;
    }
  }
  return parseScheduleUpdateArgs({ sessionId: draft.sessionId, id: draft.expected.id, expected: draft.expected,
    expectedStatus: draft.expectedStatus, title: draft.title.trim(), prompt: draft.prompt.trim(), ...(change ? { change } : {}) });
}
export function scheduleDraftProblem(draft: ScheduleDraft): string | undefined {
  if (!draft.title.trim() || draft.title.trim().length > 120) return "标题须为 1–120 个字符";
  if (!draft.prompt.trim()) return "请填写提示内容";
  try { scheduleDraftArgs(draft); return undefined; }
  catch (error) { return error instanceof Error && /星期|间隔/.test(error.message) ? error.message : "请检查规则、时间、时区和提示内容格式"; }
}
