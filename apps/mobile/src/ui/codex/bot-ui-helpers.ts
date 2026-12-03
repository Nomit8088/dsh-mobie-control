/**
 * Pure-TS presentation helpers for Bot chat tools, 6-tuple confirmations,
 * and personal routine schedules. Zero React Native imports for direct `node --test`.
 */
import { isBotChatImageMimeType, type BotChatFeatures, type BotPendingConfirmation, type BotSchedule } from "@dsh-mobile/protocol";
import type { BotToolActivity } from "../../store/bot-store.ts";

export type BotToolPresentationKind = "web" | "search" | "schedule" | "download" | "tool";

export interface HumanizedBotTool {
  readonly kind: BotToolPresentationKind;
  readonly label: string;
  readonly detail?: string;
  readonly blocked: boolean;
}

export function botFirstMessageExamples(features?: BotChatFeatures) {
  const examples = [];
  if (features?.webRead === "available") {
    examples.push({ label: "总结网页", text: "请总结这个网页的要点，并附上来源链接：" });
  } else if (features?.webSearch === "available") {
    examples.push({ label: "联网查资料", text: "请查找关于这个主题的最新资料，并列出来源：" });
  }
  if (features?.attachmentMimeTypes.includes("application/pdf")) {
    examples.push({ label: "提取 PDF 待办", text: "请从我附上的 PDF 里提取待办，按事项、负责人和截止时间列出。" });
  } else if (features?.attachmentMimeTypes.some(mime => !isBotChatImageMimeType(mime))) {
    examples.push({ label: "整理文档", text: "请把我附上的文档整理成要点，并指出需要进一步确认的事项。" });
  } else if (features?.imageModels.length && features.attachmentMimeTypes.some(isBotChatImageMimeType)) {
    examples.push({ label: "解读图片", text: "请描述我附上的图片，列出用得上的关键信息。" });
  }
  if (examples.length < 2) examples.push({ label: "整理想法", text: "请帮我把下面的想法整理成清晰的行动计划：" });
  if (examples.length < 2) examples.push({ label: "起草消息", text: "请帮我按下面的背景起草一条简明、自然的消息：" });
  return examples;
}

const BLOCKED_PATTERN = /blocked|ssrf|private|loopback|disallowed|forbidden|拦截|禁止访问|非公网/i;

export function humanizeBotTool(tool: Pick<BotToolActivity, "toolName" | "phase" | "summary">): HumanizedBotTool {
  const name = tool.toolName.toLowerCase();
  const summary = tool.summary?.trim() || undefined;
  const blocked = Boolean(
    (tool.phase === "failed" || (summary && BLOCKED_PATTERN.test(summary))) &&
    summary &&
    BLOCKED_PATTERN.test(summary),
  );

  if (name.includes("screenshot")) {
    return {
      kind: "web",
      label: tool.phase === "completed" ? "已截取网页截图" : tool.phase === "failed" ? "网页截图未完成" : "正在截取网页截图",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name.includes("download")) {
    return {
      kind: "download",
      label:
        tool.phase === "awaiting_confirmation"
          ? "等待确认受控下载"
          : tool.phase === "completed"
            ? "文件已保存至隔离沙箱"
            : tool.phase === "failed"
              ? blocked ? "已拦截受限下载" : "文件下载未完成"
              : "正在下载网页文件",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_read_public_url" || name.includes("browser") || name.includes("navigate") || name.includes("extract") || name.includes("fetch")) {
    return {
      kind: "web",
      label:
        tool.phase === "completed"
          ? "已完成只读网页浏览"
          : tool.phase === "failed"
            ? blocked ? "已拦截受限地址（隔离保护）" : "网页访问未完成"
            : "正在只读浏览网页",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name.includes("search")) {
    return {
      kind: "search",
      label: tool.phase === "completed" ? "已完成联网检索" : tool.phase === "failed" ? "联网检索未完成" : "正在联网检索",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name.includes("schedule")) {
    return {
      kind: "schedule",
      label:
        tool.phase === "awaiting_confirmation"
          ? "等待确认定时例程"
          : tool.phase === "completed"
            ? "定时例程已更新"
            : tool.phase === "failed"
              ? "定时例程操作未完成"
              : "正在处理定时例程",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }

  const phaseText =
    tool.phase === "completed"
      ? "已完成"
      : tool.phase === "failed"
        ? "未完成"
        : tool.phase === "awaiting_confirmation"
          ? "等待确认"
          : "正在处理";
  return {
    kind: "tool",
    label: `${tool.toolName} · ${phaseText}`,
    ...(summary ? { detail: summary } : {}),
    blocked,
  };
}

export interface ConfirmationFieldRow {
  readonly label: string;
  readonly value: string;
}

export interface FormattedBotConfirmation {
  readonly title: string;
  readonly summary?: string;
  readonly approveLabel: string;
  readonly confirmAgainLabel: string;
  readonly rows: readonly ConfirmationFieldRow[];
  readonly rawJson?: string;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  return undefined;
}

function safeHostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  } catch {
    return rawUrl;
  }
}

export function formatBotConfirmation(confirmation: BotPendingConfirmation): FormattedBotConfirmation {
  const args = confirmation.argsPreview ?? {};
  const tool = confirmation.toolName.toLowerCase();
  const rows: ConfirmationFieldRow[] = [];

  let rawJson: string | undefined;
  try {
    if (Object.keys(args).length > 0) rawJson = JSON.stringify(args, null, 2);
  } catch {
    rawJson = undefined;
  }

  if (tool.includes("schedule")) {
    const name = asString(args.name);
    const cron = asString(args.cron);
    const runAt = typeof args.runAt === "number" ? args.runAt : undefined;
    const timezone = asString(args.timezone);
    const prompt = asString(args.prompt);
    rows.push({ label: "操作动作", value: tool.includes("delete") ? "删除定时例程" : tool.includes("update") ? "修改定时例程" : "创建个人定时例程" });
    if (name) rows.push({ label: "例程名称", value: name });
    if (cron) {
      const human = describeCronExpression(cron);
      rows.push({ label: "触发频率", value: timezone ? `${human}（${timezone}）` : human });
    } else if (runAt !== undefined) {
      rows.push({ label: "执行时间", value: formatLocalDateTime(runAt) });
    }
    if (prompt) rows.push({ label: "执行指令", value: prompt });
    rows.push({ label: "作用范围", value: "仅发送至当前主会话（不触碰手机本机）" });

    return {
      title: confirmation.title || "确认创建定时例程",
      ...(confirmation.summary ? { summary: confirmation.summary } : {}),
      approveLabel: tool.includes("delete") ? "确认删除" : "确认创建",
      confirmAgainLabel: "再次点击 · 确认执行",
      rows,
      ...(rawJson ? { rawJson } : {}),
    };
  }

  if (tool.includes("download")) {
    const url = asString(args.url);
    const fileName = asString(args.fileName) ?? asString(args.filename);
    const maxBytes = typeof args.maxBytes === "number" ? args.maxBytes : undefined;
    rows.push({ label: "操作动作", value: "受控只读网页文件下载" });
    if (url) rows.push({ label: "来源域名", value: `${safeHostOf(url)}（公网已校验）` });
    if (fileName) rows.push({ label: "目标文件", value: fileName });
    if (maxBytes !== undefined) rows.push({ label: "体积上限", value: `${Math.round(maxBytes / (1024 * 1024) * 10) / 10} MB` });
    rows.push({ label: "保存位置", value: "仅限个人隔离沙箱（禁止自动执行）" });

    return {
      title: confirmation.title || "确认受控文件下载",
      ...(confirmation.summary ? { summary: confirmation.summary } : {}),
      approveLabel: "确认下载",
      confirmAgainLabel: "再次点击 · 确认下载",
      rows,
      ...(rawJson ? { rawJson } : {}),
    };
  }

  // Generic structured fallback: flatten up to 5 readable fields.
  const entries = Object.entries(args).slice(0, 5);
  for (const [k, v] of entries) {
    const rendered = asString(v);
    if (rendered) rows.push({ label: k, value: rendered });
  }
  return {
    title: confirmation.title || confirmation.toolName || "确认执行操作",
    ...(confirmation.summary ? { summary: confirmation.summary } : {}),
    approveLabel: "确认执行",
    confirmAgainLabel: "再次点击 · 确认执行",
    rows,
    ...(rawJson ? { rawJson } : {}),
  };
}

export function formatRemainingTtl(expiresAt: number, now = Date.now()): {
  readonly label: string;
  readonly expired: boolean;
  readonly urgent: boolean;
} {
  const remainingMs = expiresAt - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { label: "已过期", expired: true, urgent: true };
  }
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return {
    label: `剩余 ${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`,
    expired: false,
    urgent: totalSec <= 60,
  };
}

const WEEKDAY_NAMES: Readonly<Record<string, string>> = {
  "0": "周日",
  "7": "周日",
  "1": "周一",
  "2": "周二",
  "3": "周三",
  "4": "周四",
  "5": "周五",
  "6": "周六",
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Translate common 5-field Cron expressions into gentle Chinese routine labels. */
export function describeCronExpression(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return `周期 ${cron}`;
  const [minRaw, hourRaw, dom, mon, dow] = parts as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return `周期 ${cron}`;

  const everyMin = /^\*\/(\d+)$/.exec(minRaw);
  if (everyMin && hourRaw === "*" && dow === "*") {
    return `每隔 ${everyMin[1]} 分钟`;
  }
  const everyHour = /^\*\/(\d+)$/.exec(hourRaw);
  if (everyHour && /^\d+$/.test(minRaw) && dow === "*") {
    const m = Number(minRaw);
    return m === 0 ? `每隔 ${everyHour[1]} 小时` : `每隔 ${everyHour[1]} 小时（第 ${m} 分）`;
  }

  if (!/^\d+$/.test(minRaw) || !/^\d+$/.test(hourRaw)) return `周期 ${cron}`;
  const minute = Number(minRaw);
  const hour = Number(hourRaw);
  if (minute < 0 || minute > 59 || hour < 0 || hour > 23) return `周期 ${cron}`;
  const clock = `${pad2(hour)}:${pad2(minute)}`;

  if (dow === "*") return `每天 ${clock}`;
  if (dow === "1-5") return `工作日 ${clock}`;
  if (dow === "0,6" || dow === "6,0" || dow === "6,7") return `周末 ${clock}`;
  if (WEEKDAY_NAMES[dow]) return `每${WEEKDAY_NAMES[dow]} ${clock}`;
  return `周期 ${cron}`;
}

export function formatLocalDateTime(epochMs: number): string {
  const date = new Date(epochMs);
  if (!Number.isFinite(date.getTime())) return "";
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${month}/${day} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function describeBotSchedule(schedule: BotSchedule): {
  readonly cadence: string;
  readonly nextLabel?: string;
  readonly lastLabel?: string;
} {
  let cadence = "未配置触发时间";
  if (schedule.cron) {
    cadence = describeCronExpression(schedule.cron);
  } else if (schedule.runAt !== undefined) {
    cadence = `单次 · ${formatLocalDateTime(schedule.runAt)}`;
  }
  return {
    cadence,
    ...(schedule.nextFireAt !== undefined ? { nextLabel: `下次 ${formatLocalDateTime(schedule.nextFireAt)}` } : {}),
    ...(schedule.lastFireAt !== undefined ? { lastLabel: `上次 ${formatLocalDateTime(schedule.lastFireAt)}` } : {}),
  };
}

export type RoutinePresetKind = "daily" | "weekday" | "weekly" | "once";

export function parseClockText(raw: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

export function buildPresetCron(
  preset: Exclude<RoutinePresetKind, "once">,
  hour: number,
  minute: number,
  weekday = 1,
): string {
  const m = Math.max(0, Math.min(59, Math.trunc(minute)));
  const h = Math.max(0, Math.min(23, Math.trunc(hour)));
  if (preset === "daily") return `${m} ${h} * * *`;
  if (preset === "weekday") return `${m} ${h} * * 1-5`;
  const d = Math.max(0, Math.min(6, Math.trunc(weekday)));
  return `${m} ${h} * * ${d}`;
}
