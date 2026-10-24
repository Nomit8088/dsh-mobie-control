/**
 * T0 deterministic skills (需求③, docs/research/ondevice-agent-runtime.md §4):
 * the offline base layer — every skill runs WITHOUT a model and WITHOUT a
 * host connection. Zero- or low-permission Android entry points only:
 * `ACTION_INSERT` calendar drafts, `ACTION_SENDTO` sms drafts, deep links,
 * plus MediaStore queries over the D1 kernel.
 *
 * Risk classes (ondevice-agent-runtime §5.5): `read` runs silently,
 * `write-local` needs an in-app confirm card showing STRUCTURED parameters
 * (never a model-written description), `external` (leaves the app) needs the
 * same confirm. The confirmation itself is injected — the UI owns it.
 */

/** JSON-schema-ish argument spec shared by T0 and the T2 tool table. */
export interface SkillFieldSpec {
  type: "string" | "number" | "integer" | "boolean";
  required?: boolean;
  description?: string;
}

export type SkillRisk = "read" | "write-local" | "external";

export interface SkillContext {
  /** MediaStore query (D1 kernel). */
  mediaRecent?(limit: number, days?: number): Promise<Array<Record<string, unknown>>>;
  /** Android ACTION_INSERT calendar draft — zero permission. */
  openCalendarDraft?(title: string, beginMs?: number, endMs?: number, note?: string): Promise<boolean>;
  /** Android ACTION_SENDTO smsto: draft — zero permission, user taps send. */
  openSmsDraft?(phoneNumber: string, body: string): Promise<boolean>;
  /** Deep link / web URL — leaves the app. */
  openDeepLink?(url: string): Promise<boolean>;
  now(): number;
}

export interface DeviceSkill {
  id: string;
  title: string;
  description: string;
  risk: SkillRisk;
  fields: Record<string, SkillFieldSpec>;
  /** Human-readable summary of the STRUCTURED arguments — confirmation cards show this. */
  summarize(args: Record<string, unknown>): string;
  execute(args: Record<string, unknown>, context: SkillContext): Promise<unknown>;
}

export class SkillError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "SkillError";
  }
}

/**
 * Schemes the assistant may hand to the OS (`app.open` and any deep link).
 * Everything else is refused: `javascript:`/`data:` execute in a WebView,
 * `file:`/`content:` read local files, and `intent:` can reach app internals —
 * none of them are things the user asked for when they said "打开 …".
 */
export const ALLOWED_DEEP_LINK_SCHEMES: readonly string[] = ["http:", "https:", "mailto:", "tel:", "sms:", "geo:"];

const ALLOWED_DEEP_LINK_SET = new Set(ALLOWED_DEEP_LINK_SCHEMES);

/** Scheme of a URL, lower-cased with the colon, or null when there is none. */
export function deepLinkScheme(url: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim());
  return match === null ? null : match[1]!.toLowerCase() + ":";
}

/** Whitelist gate for every URL the app hands to the OS. */
export function isAllowedDeepLink(url: string): boolean {
  const scheme = deepLinkScheme(url);
  return scheme !== null && ALLOWED_DEEP_LINK_SET.has(scheme);
}

function requireStringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim().length === 0) throw new SkillError("args-invalid", key + " 必须是非空字符串");
  return value.trim();
}

function optionalNumberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new SkillError("args-invalid", key + " 必须是数字");
  return value;
}

/** Truncate display text for a confirmation card (never used for execution). */
function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max) + "…";
}

export const T0_SKILLS: readonly DeviceSkill[] = [
  {
    id: "calendar.insert",
    title: "新建日程",
    description: "打开系统日历的新建界面并预填标题与时间（零权限；保存由用户确认）",
    risk: "external",
    fields: {
      title: { type: "string", required: true, description: "日程标题" },
      beginMs: { type: "number", description: "开始时间（epoch 毫秒）" },
      endMs: { type: "number", description: "结束时间（epoch 毫秒）" },
      note: { type: "string", description: "备注" },
    },
    summarize: (args) => "新建日程「" + String(args.title ?? "") + "」",
    async execute(args, context) {
      if (context.openCalendarDraft === undefined) throw new SkillError("unavailable", "此构建不支持日历草稿");
      const ok = await context.openCalendarDraft(
        requireStringArg(args, "title"),
        optionalNumberArg(args, "beginMs"),
        optionalNumberArg(args, "endMs"),
        args.note === undefined ? undefined : requireStringArg(args, "note"),
      );
      return { ok, opened: ok };
    },
  },
  {
    id: "sms.draft",
    title: "写短信草稿",
    description: "打开系统短信应用并预填收件人与内容（零权限；发送由用户完成）",
    risk: "external",
    fields: {
      phoneNumber: { type: "string", required: true, description: "收件人号码" },
      body: { type: "string", required: true, description: "短信内容" },
    },
    // The confirm card must show WHAT will be pre-filled, not just the target:
    // the body is read from the structured args (never model prose).
    summarize: (args) =>
      "给 " + String(args.phoneNumber ?? "") + " 预填短信：" + clip(String(args.body ?? ""), 80),
    async execute(args, context) {
      if (context.openSmsDraft === undefined) throw new SkillError("unavailable", "此构建不支持短信草稿");
      const ok = await context.openSmsDraft(requireStringArg(args, "phoneNumber"), requireStringArg(args, "body"));
      return { ok, opened: ok };
    },
  },
  {
    id: "app.open",
    title: "打开链接/应用",
    description: "通过深链或网址打开目标页面（离开本应用）",
    risk: "external",
    fields: {
      url: { type: "string", required: true, description: "https 链接，或 mailto:/tel:/sms:/geo: 深链" },
    },
    summarize: (args) => "打开 " + String(args.url ?? ""),
    async execute(args, context) {
      if (context.openDeepLink === undefined) throw new SkillError("unavailable", "此构建不支持深链");
      const url = requireStringArg(args, "url");
      if (!isAllowedDeepLink(url)) {
        throw new SkillError("args-invalid", "不支持的链接协议，仅允许 " + ALLOWED_DEEP_LINK_SCHEMES.join("/"));
      }
      const ok = await context.openDeepLink(url);
      return { ok, opened: ok };
    },
  },
  {
    id: "photos.recent",
    title: "找最近照片",
    description: "按时间列出手机最近的拍摄（只读元数据；离线可用）",
    risk: "read",
    fields: {
      limit: { type: "integer", description: "数量（默认 10，上限 50）" },
      days: { type: "integer", description: "只看最近 N 天" },
    },
    summarize: (args) => "检索最近照片 ×" + String(args.limit ?? 10),
    async execute(args, context) {
      if (context.mediaRecent === undefined) throw new SkillError("unavailable", "此构建不支持相册检索");
      const limit = Math.min(50, Math.max(1, typeof args.limit === "number" && Number.isSafeInteger(args.limit) ? args.limit : 10));
      const days = typeof args.days === "number" && Number.isSafeInteger(args.days) ? Math.min(3650, Math.max(1, args.days)) : undefined;
      const items = await context.mediaRecent(limit, days);
      return { ok: true, count: items.length, items };
    },
  },
];

/** Validate args against a skill's field spec — the T2 loop's hard gate. */
export function validateSkillArgs(skill: DeviceSkill, args: Record<string, unknown>): { ok: true } | { ok: false; error: string } {
  for (const [key, spec] of Object.entries(skill.fields)) {
    const value = args[key];
    if (value === undefined) {
      if (spec.required === true) return { ok: false, error: "缺少必填参数 " + key };
      continue;
    }
    const typeOk =
      (spec.type === "string" && typeof value === "string") ||
      (spec.type === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (spec.type === "integer" && typeof value === "number" && Number.isSafeInteger(value)) ||
      (spec.type === "boolean" && typeof value === "boolean");
    if (!typeOk) return { ok: false, error: key + " 的类型应为 " + spec.type };
  }
  for (const key of Object.keys(args)) {
    if (skill.fields[key] === undefined) return { ok: false, error: "未知参数 " + key };
  }
  return { ok: true };
}

/**
 * Offline router (T0): keyword/intent matching that needs no model. Covers the
 * high-frequency phrasings; anything unmatched returns null so the caller can
 * fall through to T2 (cloud) or show the skill list.
 */
export function matchSkillOffline(input: string, now: number): { skill: DeviceSkill; args: Record<string, unknown> } | null {
  const text = input.trim();
  if (text.length === 0) return null;
  // 提醒/日程: "提醒我 18:30 开会" / "明天 10 点 …"（时间解析只认 24h 与“明天”）
  const reminder = text.match(/(?:提醒我|日程|提醒|开会|订闹钟)/);
  if (reminder !== null) {
    const time = parseLooseTime(text, now);
    return {
      skill: T0_SKILLS.find((skill) => skill.id === "calendar.insert")!,
      args: { title: text.slice(0, 40), ...(time === undefined ? {} : { beginMs: time }) },
    };
  }
  const sms = text.match(/(?:给|发)\s*([0-9+][0-9\s-]{4,})\s*(?:发)?(?:短信|消息)?[:：]?\s*(.*)$/);
  if (sms !== null && sms[2] !== undefined && sms[2].length > 0) {
    return {
      skill: T0_SKILLS.find((skill) => skill.id === "sms.draft")!,
      args: { phoneNumber: sms[1]!.trim(), body: sms[2].trim() },
    };
  }
  const open = text.match(/^(?:打开|启动)\s+(https?:\/\/\S+|[a-z][a-z0-9+.-]*:\/\/\S+|\S+\.(?:com|cn|net|org)\S*)$/i);
  if (open !== null) {
    const target = open[1]!;
    return {
      skill: T0_SKILLS.find((skill) => skill.id === "app.open")!,
      args: { url: /^https?:/i.test(target) ? target : "https://" + target },
    };
  }
  const photos = text.match(/(?:照片|相册|拍的|截图)/);
  if (photos !== null) {
    return {
      skill: T0_SKILLS.find((skill) => skill.id === "photos.recent")!,
      args: { limit: 10 },
    };
  }
  return null;
}

/** "18:30"、"明天 9点" 级别的宽松解析；失败返回 undefined（不猜）。 */
export function parseLooseTime(text: string, now: number): number | undefined {
  const hm = text.match(/(\d{1,2})[:：点时](\d{1,2})?/);
  if (hm === null) return undefined;
  const hour = Number(hm[1]);
  const minute = hm[2] === undefined ? 0 : Number(hm[2]);
  if (hour > 23 || minute > 59) return undefined;
  const date = new Date(now);
  date.setHours(hour, minute, 0, 0);
  if (/明天/.test(text)) date.setDate(date.getDate() + 1);
  else if (date.getTime() < now) date.setDate(date.getDate() + 1); // 已过时刻顺延到明天
  return date.getTime();
}
