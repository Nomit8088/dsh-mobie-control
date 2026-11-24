import {
  SCHEDULE_MAX_PROMPT_BYTES,
  utf8,
  type ScheduleCatalogEntry,
  type ScheduleRecord,
  type ScheduleStatus,
  type ScheduleTimingChange,
} from "@dsh-mobile/protocol";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";

export interface ScheduleEditDraft {
  readonly title: string;
  readonly prompt: string;
  readonly atDate: string;
  readonly atTime: string;
  readonly atOffset: string;
}

export type SchedulePatchBuildResult =
  | { ok: true; patch: { title?: string; prompt?: string; change?: ScheduleTimingChange } }
  | { ok: false; error: string };

export const SCHEDULE_STATUS_LABELS: Record<ScheduleStatus, string> = {
  active: "已启用",
  paused: "已暂停",
  inactive: "未启用",
};

const WEEKDAY_SHORT: Readonly<Record<number, string>> = {
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "日",
};

export function canEditScheduleTiming(entry: ScheduleRecord): boolean {
  return entry.kind === "at" || entry.kind === "after";
}

export function formatScheduleDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded} 秒`;
  const days = Math.floor(rounded / 86_400);
  const remAfterDays = rounded % 86_400;
  const hours = Math.floor(remAfterDays / 3_600);
  const remAfterHours = remAfterDays % 3_600;
  const mins = Math.floor(remAfterHours / 60);
  const secs = remAfterHours % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (mins > 0) parts.push(hours > 0 || days > 0 ? `${mins} 分` : `${mins} 分钟`);
  if (secs > 0) parts.push(`${secs} 秒`);
  return parts.join(" ");
}

function shortClock(time: string): string {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?/.exec(time);
  if (!match) return time;
  return match[3] && match[3] !== "00" ? `${match[1]}:${match[2]}:${match[3]}` : `${match[1]}:${match[2]}`;
}

export function formatScheduleRule(record: ScheduleRecord): string {
  switch (record.kind) {
    case "after":
      return `延时执行 · ${formatScheduleDuration(record.afterSeconds)}后`;
    case "at":
      return "单次定时";
    case "every":
      return `周期重复 · 每 ${formatScheduleDuration(record.everySeconds)}`;
    case "daily":
      return `每天 · ${shortClock(record.time)}（${record.timeZone}）`;
    case "weekly": {
      const days = [...record.weekdays].sort((a, b) => a - b).map((day) => WEEKDAY_SHORT[day] ?? String(day)).join("、");
      return `每周${days} · ${shortClock(record.time)}（${record.timeZone}）`;
    }
    case "cron":
      return `Cron · ${record.expression}（${record.timeZone}）`;
  }
}

export function scheduleFailureLabel(error: unknown, fallback: string): string {
  const code = error instanceof PlatformBusinessRpcError
    ? error.code
    : typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : null;
  switch (code) {
    case "schedule/conflict":
      return "计划已被修改或状态已变化，已保留草稿并刷新最新详情，请核对后再提交";
    case "schedule/ended":
      return "此定时计划已结束，无法继续修改或运行";
    case "schedule/not-found":
      return "未找到此定时计划，可能已被删除";
    case "schedule/invalid-params":
      return "请检查计划标题、提示词、时区或时间规则格式是否正确";
    case "schedule/limit-exceeded":
      return "计划标题或提示词超出长度限制";
    case "schedule/forbidden":
      return "当前会话或账号无权修改此计划";
    case "schedule/unsupported":
      return "当前电脑或连接协议暂不支持此计划修改";
    case "schedule/result-unknown":
      return "计划操作结果未知。请先刷新并核对计划及会话消息，切勿盲目重试";
    case "schedule/request-conflict":
      return "运行请求冲突，请刷新核对历史记录";
    case "schedule/run-limit-reached":
      return "已达到此计划的手动运行记录上限";
    case "schedule/cursor-not-found":
      return "历史记录游标已失效，请重新加载历史";
    case "resource/not-found":
      return "此会话已不可用，可能已失去访问权限";
    case "permission/denied":
      return "当前账号无权执行此操作";
    case "authority/unavailable":
      return "平台授权服务暂不可用，请稍后重试";
    case "operation/conflict":
      return "操作发生冲突，请刷新并核对当前状态";
    case "operation/unknown":
    case "transport/request-timeout":
      return "未能确认操作结果。请先刷新并核对，避免重复提交";
    default:
      return fallback;
  }
}

function normalizeUtcOffset(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "Z" || trimmed === "z") return "Z";
  if (/^[+-](?:[01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) return trimmed;
  return null;
}

function offsetToMinutes(offset: string): number {
  if (offset === "Z") return 0;
  const sign = offset.startsWith("-") ? -1 : 1;
  const hours = Number(offset.slice(1, 3));
  const mins = Number(offset.slice(4, 6));
  return sign * (hours * 60 + mins);
}

function formatLocalOffset(date: Date): string {
  const offsetMins = -date.getTimezoneOffset();
  if (offsetMins === 0) return "Z";
  const sign = offsetMins < 0 ? "-" : "+";
  const abs = Math.abs(offsetMins);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${sign}${hh}:${mm}`;
}

function extractOffsetFromInstant(isoInstant: string, fallbackOffset?: string): string {
  const match = /([+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(isoInstant.trim());
  if (match) return match[1]!;
  if (fallbackOffset !== undefined) {
    const normalized = normalizeUtcOffset(fallbackOffset);
    if (normalized !== null) return normalized;
  }
  const parsed = new Date(isoInstant);
  if (!Number.isFinite(parsed.getTime())) return "Z";
  return formatLocalOffset(parsed);
}

function datePartsForOffset(isoInstant: string, offset: string): { date: string; time: string } {
  const parsedMs = Date.parse(isoInstant);
  if (!Number.isFinite(parsedMs)) return { date: "", time: "09:00" };
  const shifted = new Date(parsedMs + offsetToMinutes(offset) * 60_000);
  const year = String(shifted.getUTCFullYear()).padStart(4, "0");
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  const hour = String(shifted.getUTCHours()).padStart(2, "0");
  const minute = String(shifted.getUTCMinutes()).padStart(2, "0");
  const second = String(shifted.getUTCSeconds()).padStart(2, "0");
  return {
    date: `${year}-${month}-${day}`,
    time: second !== "00" ? `${hour}:${minute}:${second}` : `${hour}:${minute}`,
  };
}

function normalizeLocalTime(value: string): string | null {
  const trimmed = value.trim();
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) return `${trimmed}:00`;
  if (/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?$/.test(trimmed)) return trimmed;
  return null;
}

function isValidDateString(value: string): boolean {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const parsed = Date.parse(`${trimmed}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === trimmed;
}

export function createScheduleEditDraft(entry: ScheduleCatalogEntry, fallbackOffset?: string): ScheduleEditDraft {
  const atOffset = extractOffsetFromInstant(entry.scheduledAt, fallbackOffset);
  const { date: atDate, time: atTime } = datePartsForOffset(entry.scheduledAt, atOffset);
  return {
    title: entry.title,
    prompt: entry.prompt,
    atDate,
    atTime,
    atOffset,
  };
}

export function buildScheduleUpdatePatch(entry: ScheduleCatalogEntry, draft: ScheduleEditDraft): SchedulePatchBuildResult {
  const titleText = draft.title;
  if (!titleText.trim()) return { ok: false, error: "标题不能为空" };
  if (titleText.length > 120) return { ok: false, error: "标题最多 120 个字符" };
  const promptText = draft.prompt;
  if (!promptText.trim()) return { ok: false, error: "提示词不能为空" };
  if (utf8(promptText).length > SCHEDULE_MAX_PROMPT_BYTES) return { ok: false, error: "提示词超出 64 KiB 限制" };

  const titleChanged = titleText !== entry.title;
  const promptChanged = promptText !== entry.prompt;
  let change: ScheduleTimingChange | undefined;

  if (canEditScheduleTiming(entry)) {
    if (!isValidDateString(draft.atDate)) return { ok: false, error: "单次日期格式需为 YYYY-MM-DD" };
    const time = normalizeLocalTime(draft.atTime);
    if (time === null) return { ok: false, error: "时间格式需为 HH:MM 或 HH:MM:SS" };
    const offset = normalizeUtcOffset(draft.atOffset);
    if (offset === null) return { ok: false, error: "UTC 偏移格式需为 Z 或 ±HH:MM（如 +08:00）" };
    const candidate = `${draft.atDate.trim()}T${time}${offset}`;
    const candidateMs = Date.parse(candidate);
    if (!Number.isFinite(candidateMs)) return { ok: false, error: "执行时间无效" };
    const entryMs = Date.parse(entry.scheduledAt);
    if (!Number.isFinite(entryMs) || Math.floor(candidateMs / 1000) !== Math.floor(entryMs / 1000)) {
      change = { kind: "at", at: candidate };
    }
  }

  if (!titleChanged && !promptChanged && change === undefined) {
    return { ok: false, error: "尚未修改任何内容" };
  }
  return {
    ok: true,
    patch: {
      ...(titleChanged ? { title: titleText } : {}),
      ...(promptChanged ? { prompt: promptText } : {}),
      ...(change === undefined ? {} : { change }),
    },
  };
}
