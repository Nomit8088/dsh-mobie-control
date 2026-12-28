import { randomBytes } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import { BotError, type BotGoogleService } from "@dsh-mobile/protocol";
import { z } from "zod";
import type { ConnectorExecutionSnapshot } from "../connector-access.ts";
import { GoogleApiError, type GoogleCalendarEventMeta, type GoogleDriveFileMeta } from "../google-api.ts";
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

const sendUpdatesSchema = z.enum(["all", "externalOnly", "none"]).default("none");
const attendeesSchema = z.array(z.string().trim().regex(EMAIL_RE).max(254)).max(50).optional();
const eventIdSchema = z.string().trim().min(5).max(512).regex(/^[A-Za-z0-9_-]+$/);

const createEventSchema = z.strictObject({
  action: z.literal("create_event"),
  calendarId: z.literal("primary").default("primary"),
  summary: z.string().trim().min(1).max(300),
  start: z.string().trim().min(1).max(64),
  end: z.string().trim().min(1).max(64),
  timeZone: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(4000).optional(),
  location: z.string().trim().max(500).optional(),
  attendees: attendeesSchema,
  sendUpdates: sendUpdatesSchema,
});

const updateEventSchema = z.strictObject({
  action: z.literal("update_event"),
  calendarId: z.literal("primary").default("primary"),
  eventId: eventIdSchema,
  summary: z.string().trim().min(1).max(300).optional(),
  start: z.string().trim().min(1).max(64).optional(),
  end: z.string().trim().min(1).max(64).optional(),
  timeZone: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(4000).optional(),
  location: z.string().trim().max(500).optional(),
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

  async function prepareApproval(rawArgs: unknown, toolCallId?: string): Promise<ConnectorPreparedApproval> {
    signal.throwIfAborted();
    const parsed = inputSchema.safeParse(rawArgs);
    if (!parsed.success) {
      throw new BotError("protocol/args-invalid", "日程写入参数不完整或超出允许范围（仅支持主日历 primary）");
    }
    const args = parsed.data as z.infer<typeof createEventSchema> | z.infer<typeof updateEventSchema> | z.infer<typeof deleteEventSchema>;
    if (!calendarWrite.allowedActions.includes(args.action)) {
      throw new BotError("permission/denied", `当前策略不允许执行 ${args.action}`);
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
      if (toolCallId) preparedByCallId.set(toolCallId, entry);
      preparedByArgsDigest.set(argsDigest, entry);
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
      const request: BotGoogleToolRequest = {
        service: "calendar",
        action: "update_event",
        id: meta.id,
        ifMatch: meta.etag,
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
        expectedSummary: nextSummary,
        ...(args.start !== undefined ? { expectedStart: args.start } : {}),
        ...(args.end !== undefined ? { expectedEnd: args.end } : {}),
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
        ...(args.timeZone || meta.startTimeZone ? { 时区: args.timeZone ?? meta.startTimeZone } : {}),
        ...(meta.organizerEmail ? { 组织者: meta.organizerEmail } : {}),
        参会人: nextAttendees.length ? nextAttendees.join(", ") : "无",
        通知影响: sendUpdatesLabel(sendUpdates),
        ...(args.location !== undefined ? { 修改后地点: args.location } : {}),
        ...(args.description !== undefined ? { 修改后说明: args.description } : {}),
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
      if (toolCallId) preparedByCallId.set(toolCallId, entry);
      preparedByArgsDigest.set(argsDigest, entry);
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
  to: z.string().trim().min(3).max(500),
  cc: z.string().trim().max(500).optional(),
  bcc: z.string().trim().max(500).optional(),
  subject: z.string().trim().min(1).max(300),
  body: z.string().min(1).max(32_000),
  threadId: z.string().trim().min(1).max(128).optional(),
  inReplyTo: z.string().trim().min(1).max(256).optional(),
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

  async function prepareApproval(rawArgs: unknown, toolCallId?: string): Promise<ConnectorPreparedApproval> {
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
    if (toolCallId) preparedByCallId.set(toolCallId, entry);
    preparedByDigest.set(argsDigest, entry);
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
// M3.2 — Google Drive approval-gated write tool (create_file / update_file)
// ---------------------------------------------------------------------------

export interface GoogleDriveWriteAdapter {
  readonly allowedActions: readonly ("create_file" | "update_file")[];
  readonly resolveSnapshot: (action: "create_file" | "update_file", resourceId?: string, candidateResourceIds?: readonly string[]) => ConnectorExecutionSnapshot;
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
  name: z.string().trim().min(1).max(255),
  content: z.string().max(64_000),
  mimeType: z.string().trim().min(3).max(128).optional(),
  parentId: z.string().trim().min(1).max(256).optional(),
});

const driveUpdateFileSchema = z.strictObject({
  action: z.literal("update_file"),
  fileId: z.string().trim().min(1).max(256),
  content: z.string().max(64_000),
  mimeType: z.string().trim().min(3).max(128).optional(),
});

export function createGoogleDriveWriteTool(params: {
  readonly scope: BotActorScope;
  readonly ledger: BotLedger;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly driveWrite: GoogleDriveWriteAdapter;
}) {
  const { scope, ledger, signal, now, driveWrite } = params;
  const branches: z.ZodObject<any>[] = [];
  if (driveWrite.allowedActions.includes("create_file")) branches.push(driveCreateFileSchema);
  if (driveWrite.allowedActions.includes("update_file")) branches.push(driveUpdateFileSchema);
  if (branches.length === 0) return null;

  const inputSchema = branches.length === 1
    ? branches[0]!
    : z.discriminatedUnion("action", branches as [z.ZodObject<any>, z.ZodObject<any>]);

  const preparedByCallId = new Map<string, { argsDigest: string; request: BotGoogleToolRequest; snapshot: ConnectorExecutionSnapshot; resourceId?: string; approval: ConnectorPreparedApproval }>();
  const preparedByDigest = new Map<string, { argsDigest: string; request: BotGoogleToolRequest; snapshot: ConnectorExecutionSnapshot; resourceId?: string; approval: ConnectorPreparedApproval }>();

  async function prepareApproval(rawArgs: unknown, toolCallId?: string): Promise<ConnectorPreparedApproval> {
    signal.throwIfAborted();
    const parsed = inputSchema.safeParse(rawArgs);
    if (!parsed.success) throw new BotError("protocol/args-invalid", "Google Drive 写入参数不完整或无效");
    const args = parsed.data as z.infer<typeof driveCreateFileSchema> | z.infer<typeof driveUpdateFileSchema>;
    if (!driveWrite.allowedActions.includes(args.action)) {
      throw new BotError("permission/denied", `当前 Drive 策略不允许 ${args.action}`);
    }
    const argsDigest = digestApproval(args);

    if (args.action === "create_file") {
      const snapshot = driveWrite.resolveSnapshot("create_file", args.parentId);
      const request: BotGoogleToolRequest = {
        service: "drive",
        action: "create_file",
        name: args.name,
        content: args.content,
        ...(args.mimeType ? { mimeType: args.mimeType } : {}),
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
          ...(args.mimeType ? { 类型: args.mimeType } : {}),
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
      if (toolCallId) preparedByCallId.set(toolCallId, entry);
      preparedByDigest.set(argsDigest, entry);
      return approval;
    }

    // update_file: inspect metadata first (also enforces selected resource scope!)
    const meta = await driveWrite.inspectFile(args.fileId, signal);
    if (!meta) throw new BotError("protocol/args-invalid", "找不到目标 Drive 文件或文件超出授权范围");
    const candidateIds = [meta.id, ...meta.parents];
    const snapshot = driveWrite.resolveSnapshot("update_file", meta.id, candidateIds);
    const matchedResourceId = snapshot.resource.kind === "selected"
      ? candidateIds.find(cid => snapshot.resource.kind === "selected" && snapshot.resource.ids.includes(cid)) ?? meta.id
      : meta.id;
    const request: BotGoogleToolRequest = {
      service: "drive",
      action: "update_file",
      id: meta.id,
      content: args.content,
      ...(args.mimeType !== undefined ? { mimeType: args.mimeType } : {}),
    };
    const reconcile = {
      action: "update_file",
      fileId: meta.id,
      beforeVersion: meta.version,
      beforeModifiedTime: meta.modifiedTime,
      expectedName: meta.name,
    };
    const approval: ConnectorPreparedApproval = {
      title: "确认更新 Google Drive 文件",
      summary: `更新 Drive 文件「${meta.name}」(${meta.id})`,
      target: `Google Drive · ${meta.name} (${meta.id})`,
      impact: "将覆盖或更新已授权范围内该文件的内容。",
      risk: "覆盖文件内容可能影响其他协作者；写入仅执行一次。",
      preview: {
        动作: "更新 Drive 文件",
        文件ID: meta.id,
        原文件名: meta.name,
        ...(meta.version ? { 原版本: meta.version } : {}),
        ...(meta.modifiedTime ? { 原修改时间: meta.modifiedTime } : {}),
        新内容: args.content,
      },
      binding: { service: "drive", action: "update_file", fileId: meta.id, version: meta.version ?? null },
      connectorBinding: {
        kind: "google_drive",
        app: "google",
        instance: "default",
        service: "drive",
        action: "update_file",
        resourceId: matchedResourceId,
        snapshot,
        reconcile,
      },
    };
    const entry = { argsDigest, request, snapshot, resourceId: matchedResourceId, approval };
    if (toolCallId) preparedByCallId.set(toolCallId, entry);
    preparedByDigest.set(argsDigest, entry);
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
