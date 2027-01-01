import { randomBytes } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import { BotError, type BotGoogleService } from "@dsh-mobile/protocol";
import { z } from "zod";
import type { ConnectorExecutionSnapshot } from "../connector-access.ts";
import {
  canApplyCalendarTimeZone,
  GOOGLE_CALENDAR_MAX_ATTENDEES,
  GOOGLE_CALENDAR_MAX_DESCRIPTION,
  GOOGLE_CALENDAR_MAX_LOCATION,
  GOOGLE_CALENDAR_MAX_SUMMARY,
  GOOGLE_DRIVE_CREATE_MIME_TYPES,
  GOOGLE_DRIVE_MAX_CONTENT_CHARS,
  GOOGLE_DRIVE_MAX_NAME,
  GOOGLE_GMAIL_MAX_BODY_CHARS,
  GOOGLE_GMAIL_MAX_HEADER,
  GOOGLE_GMAIL_MAX_IN_REPLY_TO,
  GOOGLE_GMAIL_MAX_SUBJECT,
  GoogleApiError,
  type GoogleCalendarEventMeta,
  type GoogleDriveFileMeta,
} from "../google-api.ts";
import type { BotGoogleToolRequest } from "../google-connections.ts";
import type { BotLedger } from "../ledger.ts";
import { digestApproval } from "../pending-action.ts";
import type { BotActorScope } from "../types.ts";

export const CET079_CONNECTOR_WRITE_TOOLS = new Set<string>([
  "bot_google_calendar_write",
  "bot_google_gmail_write",
  "bot_google_drive_write",
  "bot_mail_write",
  "bot_github_write",
  "bot_feishu_write",
  "bot_wecom_write",
]);

export function isCet079ConnectorWriteTool(toolName: string | undefined): boolean {
  if (!toolName) return false;
  return CET079_CONNECTOR_WRITE_TOOLS.has(toolName) || toolName.startsWith("mcp_");
}

/**
 * Unified business execution outcome classification for ALL CET-079 connector write tools
 * (Google, QQ Mail, GitHub CLI, Feishu CLI, WeCom CLI, reviewed remote MCP).
 * Ensures non-zero CLI exit codes, `ok: false`, and MCP `isError: true` are NEVER recorded as `succeeded`.
 */
export function classifyConnectorWriteResult(result: unknown, toolName?: string): {
  readonly outcome: "succeeded" | "failed" | "unknown";
  readonly reasonCode?: string;
} {
  const missing = { outcome: "unknown", reasonCode: "missing_receipt" } as const;
  if (!result || typeof result !== "object" || Array.isArray(result)) return missing;
  const rec = result as Record<string, unknown>;
  const reasonCode = typeof rec.reasonCode === "string" && rec.reasonCode.trim()
    ? rec.reasonCode.trim().slice(0, 64)
    : undefined;
  const nested = rec.result && typeof rec.result === "object" ? rec.result as Record<string, unknown> : undefined;
  if (rec.isError === true || nested?.isError === true) {
    return { outcome: "failed", reasonCode: reasonCode ?? "mcp_tool_error" };
  }
  if (rec.outcome === "failed" || rec.outcome === "unknown") {
    return reasonCode ? { outcome: rec.outcome, reasonCode } : { outcome: rec.outcome };
  }
  if (rec.ok === false) {
    if (rec.unknown === true) return { outcome: "unknown", reasonCode: reasonCode ?? "result_unknown" };
    return {
      outcome: "failed",
      reasonCode: reasonCode ?? (typeof rec.exitCode === "number" ? `cli_exit_${rec.exitCode}` : "tool_failed"),
    };
  }
  if (typeof rec.exitCode === "number" && rec.exitCode !== 0) {
    return { outcome: "failed", reasonCode: reasonCode ?? `cli_exit_${rec.exitCode}` };
  }
  const success = { outcome: "succeeded" } as const;
  const nonempty = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  if (toolName?.startsWith("mcp_") || (!toolName && "content" in rec)) {
    // Only a successful protocol response with a nonempty result counts. Remote
    // tool output cannot supply a local CLI outcome or a Google receipt.
    const content = Array.isArray(rec.content) && rec.content.some(item => item && typeof item === "object"
      && (nonempty(item.text) || nonempty(item.data) || nonempty(item.resource?.uri)));
    const structured = rec.structuredContent && typeof rec.structuredContent === "object"
      && Object.keys(rec.structuredContent).length > 0;
    return rec.isError === false && (content || structured) ? success : missing;
  }
  if (rec.ok !== true) return missing;
  if (rec.outcome === "succeeded" && rec.exitCode === 0) return success;
  if (Array.isArray(rec.items) && rec.items.length === 1 && nonempty(rec.items[0]?.id)) return success;
  if (nested?.action === "send" && typeof nested.accepted === "number" && nested.accepted > 0) return success;
  if (nested?.action === "create_draft" && nonempty(nested.folder)) return success;
  if ((nested?.action === "mark_read" || nested?.action === "mark_unread") && nested.ok === true
    && typeof nested.uid === "number" && nested.uid > 0) return success;
  return missing;
}

const BASE32HEX = "0123456789abcdefghijklmnopqrstuv";

/** Generates a valid Google Calendar event ID (base32hex [a-v0-9], 5-1024 chars). */
export function createDeterministicCalendarEventId(): string {
  const bytes = randomBytes(16);
  let out = "cetus";
  for (const byte of bytes) {
    out += BASE32HEX[(byte >> 3) & 31]!;
    out += BASE32HEX[byte & 31]!;
  }
  return out;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseTimeBounds(start: string, end: string): { allDay: boolean } {
  const startIsDate = ISO_DATE_RE.test(start);
  const endIsDate = ISO_DATE_RE.test(end);
  if (startIsDate || endIsDate) {
    if (!startIsDate || !endIsDate) {
      throw new BotError("protocol/args-invalid", "全天日程的开始和结束时间必须同时为 YYYY-MM-DD 格式");
    }
    if (start > end) {
      throw new BotError("protocol/args-invalid", "日程结束日期不能早于开始日期");
    }
    return { allDay: true };
  }
  if (!ISO_DATETIME_RE.test(start) || !ISO_DATETIME_RE.test(end)) {
    throw new BotError("protocol/args-invalid", "日程时间必须是带时区偏移的 ISO 8601 格式（如 2026-05-01T10:00:00+08:00）");
  }
  const sMs = Date.parse(start);
  const eMs = Date.parse(end);
  if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) {
    throw new BotError("protocol/args-invalid", "日程结束时间必须晚于开始时间");
  }
  return { allDay: false };
}

function sendUpdatesLabel(value: "all" | "externalOnly" | "none"): string {
  if (value === "all") return "将向所有参会人发送日历邀请/变更通知邮件";
  if (value === "externalOnly") return "将向外部参会人发送通知邮件";
  return "不发送外部通知邮件（sendUpdates=none）";
}

export interface ConnectorPreparedApproval {
  readonly title: string;
  readonly summary: string;
  readonly target: string;
  readonly impact: string;
  readonly risk: string;
  readonly preview: Record<string, unknown>;
  readonly binding: Record<string, unknown>;
  readonly connectorBinding: ConnectorWriteCardBinding;
}

// An edit must not replace the live tool's prepared request until its revision wins the ledger CAS.
export type StageApproval = (commit: () => void) => void;

export interface ConnectorWriteCardBinding {
  readonly kind: "google_calendar" | "google_gmail" | "google_drive" | "qq_mail" | "github" | "feishu" | "mcp";
  readonly app: string;
  readonly instance: string;
  readonly service: string;
  readonly action: string;
  readonly resourceId?: string;
  readonly snapshot: ConnectorExecutionSnapshot;
  readonly reconcile: Record<string, unknown>;
}

export interface GoogleCalendarWriteAdapter {
  readonly allowedActions: readonly ("create_event" | "update_event" | "delete_event")[];
  readonly resolveSnapshot: (action: "create_event" | "update_event" | "delete_event") => ConnectorExecutionSnapshot;
  readonly inspectEvent: (eventId: string, signal: AbortSignal) => Promise<GoogleCalendarEventMeta | null>;
  readonly executeWrite: (
    request: BotGoogleToolRequest,
    options: {
      readonly signal: AbortSignal;
      readonly approvedSnapshot: ConnectorExecutionSnapshot;
      readonly beforeOutbound: () => void;
    },
  ) => Promise<readonly { readonly id?: string; readonly title: string; readonly url?: string; readonly excerpt: string }[]>;
}

export interface ConnectorOutboundClaimContext {
  readonly claimOutbound?: (reconcile?: Record<string, unknown>) => void;
}

const SINGLE_LINE_DISALLOWED_RE = /[\r\n\0\p{Cc}\p{Cf}\p{Cs}]/u;
const singleLineString = (min: number, max: number) =>
  z.string().trim().min(min).max(max).refine(v => !SINGLE_LINE_DISALLOWED_RE.test(v), "不能包含换行或控制字符");
const safeMultilineString = (min: number, max: number) =>
  z.string().min(min).max(max).refine(v => !v.includes("\0"), "不能包含空字符");

const sendUpdatesSchema = z.enum(["all", "externalOnly", "none"]).default("none");
const attendeesSchema = z
  .array(z.string().trim().toLowerCase().regex(EMAIL_RE).max(254))
  .max(GOOGLE_CALENDAR_MAX_ATTENDEES)
  .optional();
const eventIdSchema = z.string().trim().min(5).max(512).regex(/^[A-Za-z0-9_-]+$/);

const createEventSchema = z.strictObject({
  action: z.literal("create_event"),
  calendarId: z.literal("primary").default("primary"),
  summary: singleLineString(1, GOOGLE_CALENDAR_MAX_SUMMARY),
  start: z.string().trim().min(1).max(64),
  end: z.string().trim().min(1).max(64),
  timeZone: singleLineString(1, 64).optional(),
  description: safeMultilineString(0, GOOGLE_CALENDAR_MAX_DESCRIPTION).optional(),
  location: singleLineString(0, GOOGLE_CALENDAR_MAX_LOCATION).optional(),
  attendees: attendeesSchema,
  sendUpdates: sendUpdatesSchema,
});

const updateEventSchema = z.strictObject({
  action: z.literal("update_event"),
  calendarId: z.literal("primary").default("primary"),
  eventId: eventIdSchema,
  summary: singleLineString(1, GOOGLE_CALENDAR_MAX_SUMMARY).optional(),
  start: z.string().trim().min(1).max(64).optional(),
  end: z.string().trim().min(1).max(64).optional(),
  timeZone: singleLineString(1, 64).optional(),
  description: safeMultilineString(0, GOOGLE_CALENDAR_MAX_DESCRIPTION).optional(),
  location: singleLineString(0, GOOGLE_CALENDAR_MAX_LOCATION).optional(),
  attendees: attendeesSchema,
  sendUpdates: sendUpdatesSchema,
});

const deleteEventSchema = z.strictObject({
  action: z.literal("delete_event"),
  calendarId: z.literal("primary").default("primary"),
  eventId: eventIdSchema,
  sendUpdates: sendUpdatesSchema,
});

type PreparedCalendarWrite = {
  readonly argsDigest: string;
  readonly request: BotGoogleToolRequest;
  readonly snapshot: ConnectorExecutionSnapshot;
  readonly approval: ConnectorPreparedApproval;
};

export function createGoogleCalendarWriteTool(params: {
  readonly scope: BotActorScope;
  readonly ledger: BotLedger;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly calendarWrite: GoogleCalendarWriteAdapter;
}) {
  const { scope, ledger, signal, now, calendarWrite } = params;
  const branches: z.ZodObject<any>[] = [];
  if (calendarWrite.allowedActions.includes("create_event")) branches.push(createEventSchema);
  if (calendarWrite.allowedActions.includes("update_event")) branches.push(updateEventSchema);
  if (calendarWrite.allowedActions.includes("delete_event")) branches.push(deleteEventSchema);
  if (branches.length === 0) return null;

  const inputSchema = branches.length === 1
    ? branches[0]!
    : z.discriminatedUnion("action", branches as [z.ZodObject<any>, z.ZodObject<any>, ...z.ZodObject<any>[]]);

  const preparedByCallId = new Map<string, PreparedCalendarWrite>();
  const preparedByArgsDigest = new Map<string, PreparedCalendarWrite>();

  async function prepareApproval(rawArgs: unknown, toolCallId?: string, stage?: StageApproval): Promise<ConnectorPreparedApproval> {
    signal.throwIfAborted();
    const parsed = inputSchema.safeParse(rawArgs);
    if (!parsed.success) {
      throw new BotError("protocol/args-invalid", "日程写入参数不完整或超出允许范围（仅支持主日历 primary）");
    }
    const args = parsed.data as z.infer<typeof createEventSchema> | z.infer<typeof updateEventSchema> | z.infer<typeof deleteEventSchema>;
    if (!calendarWrite.allowedActions.includes(args.action)) {
      throw new BotError("permission/denied", `当前策略不允许执行 ${args.action}`);
    }
    if (args.action !== "delete_event" && !canApplyCalendarTimeZone(args)) {
      throw new BotError("protocol/args-invalid", "请为需要设置时区的开始或结束时间提供具体日期时间和有效时区，全天日程不设置时区");
    }
    const snapshot = calendarWrite.resolveSnapshot(args.action);
    const argsDigest = digestApproval(args);

    if (args.action === "create_event") {
      parseTimeBounds(args.start, args.end);
      const eventId = createDeterministicCalendarEventId();
      const sendUpdates = args.sendUpdates ?? "none";
      const attendees = args.attendees ?? [];
      const request: BotGoogleToolRequest = {
        service: "calendar",
        action: "create_event",
        id: eventId,
        summary: args.summary,
        start: args.start,
        end: args.end,
        ...(args.timeZone ? { timeZone: args.timeZone } : {}),
        ...(args.description ? { description: args.description } : {}),
        ...(args.location ? { location: args.location } : {}),
        ...(attendees.length ? { attendees } : {}),
        sendUpdates,
      };
      const reconcile = {
        action: "create_event",
        calendarId: "primary",
        eventId,
        expectedSummary: args.summary,
        expectedStart: args.start,
        expectedEnd: args.end,
        ...(args.timeZone !== undefined ? { expectedTimeZone: args.timeZone } : {}),
        ...(args.location !== undefined ? { expectedLocation: args.location } : {}),
        ...(args.description !== undefined ? { expectedDescription: args.description } : {}),
        expectedAttendees: [...attendees],
      };
      const preview: Record<string, unknown> = {
        动作: "创建主日历日程",
        目标日历: "Google 主日历 (primary)",
        预分配日程ID: eventId,
        标题: args.summary,
        开始时间: args.start,
        结束时间: args.end,
        ...(args.timeZone ? { 时区: args.timeZone } : {}),
        ...(args.location ? { 地点: args.location } : {}),
        ...(attendees.length ? { 参会人: attendees.join(", ") } : { 参会人: "无" }),
        通知影响: sendUpdatesLabel(sendUpdates),
        ...(args.description ? { 说明: args.description } : {}),
      };
      const approval: ConnectorPreparedApproval = {
        title: "确认创建主日历日程",
        summary: `在 Google 主日历创建「${args.summary}」（${args.start} ~ ${args.end}）`,
        target: `Google 主日历 (primary) · 新日程「${args.summary}」`,
        impact: `将在你的 Google 主日历中创建一条日程；${sendUpdatesLabel(sendUpdates)}。`,
        risk: attendees.length > 0 && sendUpdates !== "none"
          ? "确认后将写入外部日历并向参会人发送通知邮件，每次写入仅生效一次。"
          : "确认后将向外部 Google 主日历写入新日程，每次写入仅生效一次。",
        preview,
        binding: { calendarId: "primary", eventId, action: "create_event" },
        connectorBinding: {
          kind: "google_calendar",
          app: "google",
          instance: "default",
          service: "calendar",
          action: "create_event",
          resourceId: "primary",
          snapshot,
          reconcile,
        },
      };
      const entry: PreparedCalendarWrite = { argsDigest, request, snapshot, approval };
      if (stage && toolCallId) stage(() => preparedByCallId.set(toolCallId, entry));
      else {
        if (toolCallId) preparedByCallId.set(toolCallId, entry);
        preparedByArgsDigest.set(argsDigest, entry);
      }
      return approval;
    }

    // update_event / delete_event require inspecting the exact live event & freezing its ETag!
    const meta = await calendarWrite.inspectEvent(args.eventId, signal);
    if (!meta) {
      throw new BotError("protocol/args-invalid", "找不到指定的主日历日程，请先核实日程编号");
    }
    if (meta.hasRecurrence && !meta.recurringEventId) {
      throw new BotError("protocol/args-invalid", "不支持直接修改或删除整个周期日程系列，请先定位具体单次日程实例");
    }
    if (!meta.etag) {
      throw new BotError("connector/conflict", "无法获取目标日程版本标记（ETag），为防止误覆盖已拒绝本次操作");
    }
    const sendUpdates = args.sendUpdates ?? "none";

    if (args.action === "update_event") {
      if (
        args.summary === undefined && args.start === undefined && args.end === undefined
        && args.description === undefined && args.location === undefined && args.attendees === undefined
      ) {
        throw new BotError("protocol/args-invalid", "请至少指定一项需要修改的日程字段");
      }
      const nextStart = args.start ?? meta.start;
      const nextEnd = args.end ?? meta.end;
      if (nextStart && nextEnd) parseTimeBounds(nextStart, nextEnd);
      const nextSummary = args.summary ?? meta.summary;
      const nextAttendees = args.attendees ?? meta.attendees;
      const writeToken = `wt_${randomBytes(16).toString("base64url")}`;
      const request: BotGoogleToolRequest = {
        service: "calendar",
        action: "update_event",
        id: meta.id,
        ifMatch: meta.etag,
        writeToken,
        ...(args.summary !== undefined ? { summary: args.summary } : {}),
        ...(args.start !== undefined ? { start: args.start } : {}),
        ...(args.end !== undefined ? { end: args.end } : {}),
        ...(args.timeZone !== undefined ? { timeZone: args.timeZone } : {}),
        ...(args.description !== undefined ? { description: args.description } : {}),
        ...(args.location !== undefined ? { location: args.location } : {}),
        ...(args.attendees !== undefined ? { attendees: args.attendees } : {}),
        sendUpdates,
      };
      const reconcile = {
        action: "update_event",
        calendarId: "primary",
        eventId: meta.id,
        beforeEtag: meta.etag,
        writeToken,
        expectedSummary: nextSummary,
        ...(args.start !== undefined ? { expectedStart: args.start } : {}),
        ...(args.end !== undefined ? { expectedEnd: args.end } : {}),
        ...(args.timeZone !== undefined ? { expectedTimeZone: args.timeZone } : {}),
        ...(args.location !== undefined ? { expectedLocation: args.location } : {}),
        ...(args.description !== undefined ? { expectedDescription: args.description } : {}),
        expectedAttendees: [...nextAttendees],
      };
      const preview: Record<string, unknown> = {
        动作: "修改主日历日程",
        目标日历: "Google 主日历 (primary)",
        日程ID: meta.id,
        版本标记: meta.etag,
        修改前标题: meta.summary,
        修改后标题: nextSummary,
        修改前时间: `${meta.start} ~ ${meta.end}`,
        修改后时间: `${nextStart} ~ ${nextEnd}`,
        ...(meta.startTimeZone ? { 原开始时区: meta.startTimeZone } : {}),
        ...(meta.endTimeZone ? { 原结束时区: meta.endTimeZone } : {}),
        ...(args.timeZone && args.start ? { 修改后开始时区: args.timeZone } : {}),
        ...(args.timeZone && args.end ? { 修改后结束时区: args.timeZone } : {}),
        ...(meta.organizerEmail ? { 组织者: meta.organizerEmail } : {}),
        参会人: nextAttendees.length ? nextAttendees.join(", ") : "无",
        通知影响: sendUpdatesLabel(sendUpdates),
        ...(args.location === "" ? { 地点变更: "清空原地点" } : args.location ? { 修改后地点: args.location } : {}),
        ...(args.description === "" ? { 说明变更: "清空原说明" } : args.description ? { 修改后说明: args.description } : {}),
      };
      const approval: ConnectorPreparedApproval = {
        title: "确认修改主日历日程",
        summary: `修改主日历日程「${meta.summary}」->「${nextSummary}」（${nextStart} ~ ${nextEnd}）`,
        target: `Google 主日历 (primary) · ${meta.summary} (${meta.id})`,
        impact: `将以条件更新（If-Match）修改该日程；${sendUpdatesLabel(sendUpdates)}。`,
        risk: "如果该日程在确认前被其他端修改，本次写入将自动中止且不会覆盖。外部变更不可自动回滚。",
        preview,
        binding: { calendarId: "primary", eventId: meta.id, etag: meta.etag, action: "update_event" },
        connectorBinding: {
          kind: "google_calendar",
          app: "google",
          instance: "default",
          service: "calendar",
          action: "update_event",
          resourceId: "primary",
          snapshot,
          reconcile,
        },
      };
      const entry: PreparedCalendarWrite = { argsDigest, request, snapshot, approval };
      if (stage && toolCallId) stage(() => preparedByCallId.set(toolCallId, entry));
      else {
        if (toolCallId) preparedByCallId.set(toolCallId, entry);
        preparedByArgsDigest.set(argsDigest, entry);
      }
      return approval;
    }

    // delete_event
    const request: BotGoogleToolRequest = {
      service: "calendar",
      action: "delete_event",
      id: meta.id,
      ifMatch: meta.etag,
      sendUpdates,
    };
    const reconcile = {
      action: "delete_event",
      calendarId: "primary",
      eventId: meta.id,
      beforeEtag: meta.etag,
    };
    const preview: Record<string, unknown> = {
      动作: "删除主日历日程（高风险）",
      目标日历: "Google 主日历 (primary)",
      日程ID: meta.id,
      版本标记: meta.etag,
      日程标题: meta.summary,
      原日程时间: `${meta.start} ~ ${meta.end}`,
      ...(meta.organizerEmail ? { 组织者: meta.organizerEmail } : {}),
      参会人: meta.attendees.length ? meta.attendees.join(", ") : "无",
      通知影响: sendUpdatesLabel(sendUpdates),
    };
    const approval: ConnectorPreparedApproval = {
      title: "确认删除主日历日程",
      summary: `删除主日历日程「${meta.summary}」（${meta.start} ~ ${meta.end}）`,
      target: `Google 主日历 (primary) · ${meta.summary} (${meta.id})`,
      impact: `将以条件删除（If-Match）移除此日程；${sendUpdatesLabel(sendUpdates)}。`,
      risk: "删除日程属于高风险敏感操作，删除后无法自动恢复，且可能向参会人发送取消通知。",
      preview,
      binding: { calendarId: "primary", eventId: meta.id, etag: meta.etag, action: "delete_event" },
      connectorBinding: {
        kind: "google_calendar",
        app: "google",
        instance: "default",
        service: "calendar",
        action: "delete_event",
        resourceId: "primary",
        snapshot,
        reconcile,
      },
    };
    const entry: PreparedCalendarWrite = { argsDigest, request, snapshot, approval };
    if (toolCallId) preparedByCallId.set(toolCallId, entry);
    preparedByArgsDigest.set(argsDigest, entry);
    return approval;
  }

  const tool = createTool({
    id: "bot_google_calendar_write",
    requireApproval: true,
    description:
      `Write actions on the user's primary Google Calendar (${calendarWrite.allowedActions.join(", ")}). ` +
      "Every call requires explicit single-use user confirmation. Always inspect the target event with bot_google_workspace before updating or deleting.",
    inputSchema,
    execute: async (rawArgs, ctx) => {
      signal.throwIfAborted();
      const parsed = inputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        throw new BotError("protocol/args-invalid", "日程写入参数无效");
      }
      const argsDigest = digestApproval(parsed.data);
      const callId = (ctx as { agent?: { toolCallId?: string } } | undefined)?.agent?.toolCallId;
      const prepared = (callId ? preparedByCallId.get(callId) : undefined) ?? preparedByArgsDigest.get(argsDigest);
      if (!prepared || prepared.argsDigest !== argsDigest) {
        throw new BotError("confirm/mismatch", "写入参数与已批准的预览不一致，已中止执行");
      }
      if (callId) preparedByCallId.delete(callId);
      preparedByArgsDigest.delete(argsDigest);

      const claimOutbound = (ctx as ConnectorOutboundClaimContext | undefined)?.claimOutbound;
      if (!claimOutbound) {
        throw new BotError("permission/denied", "缺少单次出站发送资格声明，禁止执行外部写入");
      }

      try {
        const items = await calendarWrite.executeWrite(prepared.request, {
          signal,
          approvedSnapshot: prepared.snapshot,
          beforeOutbound: () => claimOutbound(prepared.approval.connectorBinding.reconcile),
        });
        ledger.appendAudit({
          at: now(),
          event: "capability.google_calendar.write",
          nodeId: scope.nodeId,
          botId: scope.botId,
          accountId: scope.accountId,
          subject: prepared.request.action,
          outcome: "ok",
        });
        return {
          ok: true,
          action: prepared.request.action,
          calendarId: "primary",
          items,
        };
      } catch (error) {
        if (error instanceof GoogleApiError && error.code === "precondition-failed") {
          throw new BotError("connector/conflict", "日程在确认后已被修改，本次写入已失败且未覆盖原日程");
        }
        throw error;
      }
    },
  });

  return Object.assign(tool, {
    prepareConnectorApproval: prepareApproval,
  });
}

// ---------------------------------------------------------------------------
// M3.1 — Gmail approval-gated write tool (create_draft / send independent!)
// ---------------------------------------------------------------------------

export interface GoogleGmailWriteAdapter {
  readonly allowedActions: readonly ("create_draft" | "send")[];
  readonly resolveSnapshot: (action: "create_draft" | "send") => ConnectorExecutionSnapshot;
  readonly executeWrite: (
    request: BotGoogleToolRequest,
    options: {
      readonly signal: AbortSignal;
      readonly approvedSnapshot: ConnectorExecutionSnapshot;
      readonly beforeOutbound: () => void;
    },
  ) => Promise<readonly { readonly id?: string; readonly title: string; readonly url?: string; readonly excerpt: string }[]>;
}

const gmailCommonFields = {
  to: singleLineString(3, GOOGLE_GMAIL_MAX_HEADER),
  cc: singleLineString(1, GOOGLE_GMAIL_MAX_HEADER).optional(),
  bcc: singleLineString(1, GOOGLE_GMAIL_MAX_HEADER).optional(),
  subject: singleLineString(1, GOOGLE_GMAIL_MAX_SUBJECT),
  body: safeMultilineString(1, GOOGLE_GMAIL_MAX_BODY_CHARS),
  threadId: singleLineString(1, 128).optional(),
  inReplyTo: singleLineString(1, GOOGLE_GMAIL_MAX_IN_REPLY_TO).optional(),
};

const gmailCreateDraftSchema = z.strictObject({
  action: z.literal("create_draft"),
  ...gmailCommonFields,
});

const gmailSendSchema = z.strictObject({
  action: z.literal("send"),
  ...gmailCommonFields,
});

export function createGoogleGmailWriteTool(params: {
  readonly scope: BotActorScope;
  readonly ledger: BotLedger;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly gmailWrite: GoogleGmailWriteAdapter;
}) {
  const { scope, ledger, signal, now, gmailWrite } = params;
  const branches: z.ZodObject<any>[] = [];
  if (gmailWrite.allowedActions.includes("create_draft")) branches.push(gmailCreateDraftSchema);
  if (gmailWrite.allowedActions.includes("send")) branches.push(gmailSendSchema);
  if (branches.length === 0) return null;

  const inputSchema = branches.length === 1
    ? branches[0]!
    : z.discriminatedUnion("action", branches as [z.ZodObject<any>, z.ZodObject<any>]);

  const preparedByCallId = new Map<string, { argsDigest: string; request: BotGoogleToolRequest; snapshot: ConnectorExecutionSnapshot; approval: ConnectorPreparedApproval }>();
  const preparedByDigest = new Map<string, { argsDigest: string; request: BotGoogleToolRequest; snapshot: ConnectorExecutionSnapshot; approval: ConnectorPreparedApproval }>();

  async function prepareApproval(rawArgs: unknown, toolCallId?: string, stage?: StageApproval): Promise<ConnectorPreparedApproval> {
    signal.throwIfAborted();
    const parsed = inputSchema.safeParse(rawArgs);
    if (!parsed.success) throw new BotError("protocol/args-invalid", "Gmail 写入参数不完整或超出允许范围");
    const args = parsed.data as z.infer<typeof gmailCreateDraftSchema> | z.infer<typeof gmailSendSchema>;
    if (!gmailWrite.allowedActions.includes(args.action)) {
      throw new BotError("permission/denied", `当前 Gmail 策略不允许 ${args.action}`);
    }
    const snapshot = gmailWrite.resolveSnapshot(args.action);
    const argsDigest = digestApproval(args);
    const isSend = args.action === "send";
    const request: BotGoogleToolRequest = {
      service: "gmail",
      action: args.action,
      to: args.to,
      subject: args.subject,
      body: args.body,
      ...(args.cc ? { cc: args.cc } : {}),
      ...(args.bcc ? { bcc: args.bcc } : {}),
      ...(args.threadId ? { threadId: args.threadId } : {}),
      ...(args.inReplyTo ? { inReplyTo: args.inReplyTo } : {}),
    };
    const preview: Record<string, unknown> = {
      动作: isSend ? "发送邮件（不可撤回）" : "保存 Gmail 草稿",
      收件人: args.to,
      ...(args.cc ? { 抄送: args.cc } : {}),
      ...(args.bcc ? { 密送: args.bcc } : {}),
      主题: args.subject,
      正文全文: args.body,
      ...(args.threadId ? { 会话ID: args.threadId } : {}),
    };
    const approval: ConnectorPreparedApproval = {
      title: isSend ? "确认发送 Gmail 邮件" : "确认创建 Gmail 草稿",
      summary: isSend ? `发送邮件给 ${args.to}：${args.subject}` : `保存草稿给 ${args.to}：${args.subject}`,
      target: `Gmail · ${args.to}`,
      impact: isSend ? "将以你的 Gmail 账号直接发出此邮件，外部收件人将立即收到。" : "将在你的 Gmail 草稿箱中创建一封草稿（不会自动发送）。",
      risk: isSend ? "邮件发出后无法撤回。若网络中断无法确认回执，系统不会自动重发。" : "草稿将保存在你的 Gmail 账号中。",
      preview,
      binding: { service: "gmail", action: args.action, to: args.to, subject: args.subject },
      connectorBinding: {
        kind: "google_gmail",
        app: "google",
        instance: "default",
        service: "gmail",
        action: args.action,
        snapshot,
        reconcile: { action: args.action, to: args.to, subject: args.subject },
      },
    };
    const entry = { argsDigest, request, snapshot, approval };
    if (stage && toolCallId) stage(() => preparedByCallId.set(toolCallId, entry));
    else {
      if (toolCallId) preparedByCallId.set(toolCallId, entry);
      preparedByDigest.set(argsDigest, entry);
    }
    return approval;
  }

  const tool = createTool({
    id: "bot_google_gmail_write",
    requireApproval: true,
    description: `Approval-gated Gmail write actions (${gmailWrite.allowedActions.join(", ")}). Every call requires single-use human confirmation.`,
    inputSchema,
    execute: async (rawArgs, ctx) => {
      signal.throwIfAborted();
      const parsed = inputSchema.safeParse(rawArgs);
      if (!parsed.success) throw new BotError("protocol/args-invalid", "Gmail 写入参数无效");
      const argsDigest = digestApproval(parsed.data);
      const callId = (ctx as { agent?: { toolCallId?: string } } | undefined)?.agent?.toolCallId;
      const prepared = (callId ? preparedByCallId.get(callId) : undefined) ?? preparedByDigest.get(argsDigest);
      if (!prepared || prepared.argsDigest !== argsDigest) {
        throw new BotError("confirm/mismatch", "Gmail 写入参数与已批准预览不一致");
      }
      if (callId) preparedByCallId.delete(callId);
      preparedByDigest.delete(argsDigest);
      const claimOutbound = (ctx as ConnectorOutboundClaimContext | undefined)?.claimOutbound;
      if (!claimOutbound) throw new BotError("permission/denied", "缺少单次出站发送资格");
      const items = await gmailWrite.executeWrite(prepared.request, {
        signal,
        approvedSnapshot: prepared.snapshot,
        beforeOutbound: () => claimOutbound(prepared.approval.connectorBinding.reconcile),
      });
      ledger.appendAudit({
        at: now(), event: "capability.google_gmail.write",
        nodeId: scope.nodeId, botId: scope.botId, accountId: scope.accountId,
        subject: prepared.request.action, outcome: "ok",
      });
      return { ok: true, action: prepared.request.action, items };
    },
  });
  return Object.assign(tool, { prepareConnectorApproval: prepareApproval });
}

// ---------------------------------------------------------------------------
// M3.2 — Google Drive approval-gated write tool (create_file only; update_file
// stays disabled because Drive REST API v3 lacks atomic If-Match version lock)
// ---------------------------------------------------------------------------

export interface GoogleDriveWriteAdapter {
  readonly allowedActions: readonly "create_file"[];
  readonly resolveSnapshot: (action: "create_file", resourceId?: string, candidateResourceIds?: readonly string[]) => ConnectorExecutionSnapshot;
  readonly inspectFile: (fileId: string, signal: AbortSignal) => Promise<GoogleDriveFileMeta | null>;
  readonly executeWrite: (
    request: BotGoogleToolRequest,
    options: {
      readonly signal: AbortSignal;
      readonly approvedSnapshot: ConnectorExecutionSnapshot;
      readonly resourceId?: string;
      readonly beforeOutbound: () => void;
    },
  ) => Promise<readonly { readonly id?: string; readonly title: string; readonly url?: string; readonly excerpt: string }[]>;
}

const driveCreateFileSchema = z.strictObject({
  action: z.literal("create_file"),
  name: singleLineString(1, GOOGLE_DRIVE_MAX_NAME),
  content: safeMultilineString(0, GOOGLE_DRIVE_MAX_CONTENT_CHARS),
  mimeType: z.enum(GOOGLE_DRIVE_CREATE_MIME_TYPES).default("text/plain"),
  parentId: singleLineString(1, 256).optional(),
});

export function createGoogleDriveWriteTool(params: {
  readonly scope: BotActorScope;
  readonly ledger: BotLedger;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly driveWrite: GoogleDriveWriteAdapter;
}) {
  const { scope, ledger, signal, now, driveWrite } = params;
  if (!driveWrite.allowedActions.includes("create_file")) return null;

  const inputSchema = driveCreateFileSchema;

  const preparedByCallId = new Map<string, { argsDigest: string; request: BotGoogleToolRequest; snapshot: ConnectorExecutionSnapshot; resourceId?: string; approval: ConnectorPreparedApproval }>();
  const preparedByDigest = new Map<string, { argsDigest: string; request: BotGoogleToolRequest; snapshot: ConnectorExecutionSnapshot; resourceId?: string; approval: ConnectorPreparedApproval }>();

  async function prepareApproval(rawArgs: unknown, toolCallId?: string, stage?: StageApproval): Promise<ConnectorPreparedApproval> {
    signal.throwIfAborted();
    const parsed = inputSchema.safeParse(rawArgs);
    if (!parsed.success) throw new BotError("protocol/args-invalid", "Google Drive 写入参数不完整或无效（当前仅支持新建文件 create_file）");
    const args = parsed.data;
    if (!driveWrite.allowedActions.includes(args.action)) {
      throw new BotError("permission/denied", `当前 Drive 策略不允许 ${args.action}`);
    }
    const argsDigest = digestApproval(args);
    const snapshot = driveWrite.resolveSnapshot("create_file", args.parentId);
    const request: BotGoogleToolRequest = {
      service: "drive",
      action: "create_file",
      name: args.name,
      content: args.content,
      mimeType: args.mimeType,
      ...(args.parentId ? { parentId: args.parentId } : {}),
    };
    const approval: ConnectorPreparedApproval = {
      title: "确认创建 Google Drive 文件",
      summary: `在 Google Drive 创建文件「${args.name}」`,
      target: `Google Drive · ${args.name}${args.parentId ? ` (目录 ${args.parentId})` : ""}`,
      impact: "将在已授权的 Google Drive 范围内新建文件。",
      risk: "文件创建后可能随目标目录的共享设置对协作者可见。",
      preview: {
        动作: "创建 Drive 文件",
        文件名: args.name,
        ...(args.parentId ? { 父目录ID: args.parentId } : {}),
        类型: args.mimeType,
        内容: args.content,
      },
      binding: { service: "drive", action: "create_file", name: args.name, parentId: args.parentId ?? null },
      connectorBinding: {
        kind: "google_drive",
        app: "google",
        instance: "default",
        service: "drive",
        action: "create_file",
        ...(args.parentId ? { resourceId: args.parentId } : {}),
        snapshot,
        reconcile: { action: "create_file", expectedName: args.name },
      },
    };
    const entry = { argsDigest, request, snapshot, resourceId: args.parentId, approval };
    if (stage && toolCallId) stage(() => preparedByCallId.set(toolCallId, entry));
    else {
      if (toolCallId) preparedByCallId.set(toolCallId, entry);
      preparedByDigest.set(argsDigest, entry);
    }
    return approval;
  }

  const tool = createTool({
    id: "bot_google_drive_write",
    requireApproval: true,
    description: `Approval-gated Google Drive write actions (${driveWrite.allowedActions.join(", ")}). Every call requires single-use human confirmation.`,
    inputSchema,
    execute: async (rawArgs, ctx) => {
      signal.throwIfAborted();
      const parsed = inputSchema.safeParse(rawArgs);
      if (!parsed.success) throw new BotError("protocol/args-invalid", "Drive 写入参数无效");
      const argsDigest = digestApproval(parsed.data);
      const callId = (ctx as { agent?: { toolCallId?: string } } | undefined)?.agent?.toolCallId;
      const prepared = (callId ? preparedByCallId.get(callId) : undefined) ?? preparedByDigest.get(argsDigest);
      if (!prepared || prepared.argsDigest !== argsDigest) {
        throw new BotError("confirm/mismatch", "Drive 写入参数与已批准预览不一致");
      }
      if (callId) preparedByCallId.delete(callId);
      preparedByDigest.delete(argsDigest);
      const claimOutbound = (ctx as ConnectorOutboundClaimContext | undefined)?.claimOutbound;
      if (!claimOutbound) throw new BotError("permission/denied", "缺少单次出站发送资格");
      const items = await driveWrite.executeWrite(prepared.request, {
        signal,
        approvedSnapshot: prepared.snapshot,
        resourceId: prepared.resourceId,
        beforeOutbound: () => claimOutbound(prepared.approval.connectorBinding.reconcile),
      });
      ledger.appendAudit({
        at: now(), event: "capability.google_drive.write",
        nodeId: scope.nodeId, botId: scope.botId, accountId: scope.accountId,
        subject: prepared.request.action, outcome: "ok",
      });
      return { ok: true, action: prepared.request.action, items };
    },
  });
  return Object.assign(tool, { prepareConnectorApproval: prepareApproval });
}
