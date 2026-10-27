/** Shared offline/model skills. Device reads and writes retain the executor's policy gates. */
import { CONTROL_SKILLS, type LocalControlContext } from "./control-skills.ts";

export interface SkillFieldSpec {
  type: "string" | "number" | "integer" | "boolean";
  required?: boolean;
  description?: string;
}

export type SkillRisk = "read" | "write-local" | "external";
export interface SkillFileRoot { path: string; displayName?: string; writable?: boolean }

export interface SkillContext {
  /** Created by LocalTaskOwnerController, never assembled from model arguments. */
  control?: LocalControlContext;
  mediaRecent?(limit: number, days?: number): Promise<Array<Record<string, unknown>>>;
  /** Opens an editor; does not prove that the user saved or sent anything. */
  openCalendarDraft?(title: string, beginMs?: number, endMs?: number, note?: string): Promise<boolean>;
  openSmsDraft?(phoneNumber: string, body: string): Promise<boolean>;
  openDeepLink?(url: string): Promise<boolean>;
  calendarUpcoming?(days: number, max: number): Promise<Array<Record<string, unknown>>>;
  /** File methods must be backed by DeviceExecutor, including roots enumeration. */
  listFileRoots?(signal?: AbortSignal): Promise<SkillFileRoot[]>;
  fsList?(root: string, max: number, signal?: AbortSignal): Promise<unknown>;
  fsRead?(path: string, offset: number, maxBytes: number, signal?: AbortSignal): Promise<unknown>;
  fsWrite?(path: string, dataBase64: string, append: boolean, signal?: AbortSignal): Promise<unknown>;
  now(): number;
}

export interface DeviceSkill {
  id: string;
  title: string;
  description: string;
  risk: SkillRisk;
  /** The executor owns the physical confirmation; the model loop must not ask twice. */
  selfConfirming?: boolean;
  /** Calls the shared phone control service instead of the legacy generic confirmation. */
  policyManaged?: boolean;
  fields: Record<string, SkillFieldSpec>;
  summarize(args: Record<string, unknown>): string;
  execute(args: Record<string, unknown>, context: SkillContext, signal?: AbortSignal): Promise<unknown>;
}

export class SkillError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "SkillError";
  }
}

export const ALLOWED_DEEP_LINK_SCHEMES: readonly string[] = ["http:", "https:", "mailto:", "tel:", "sms:", "geo:"];
const ALLOWED_DEEP_LINK_SET = new Set(ALLOWED_DEEP_LINK_SCHEMES);
export function deepLinkScheme(url: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim());
  return match === null ? null : match[1]!.toLowerCase() + ":";
}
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
function integerArg(args: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const value = args[key] ?? fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new SkillError("args-invalid", key + " 必须是 " + String(min) + " 到 " + String(max) + " 之间的整数");
  }
  return value;
}
function assertArgs(skillId: string, args: Record<string, unknown>): void {
  const skill = T0_SKILLS.find((item) => item.id === skillId)!;
  const validation = validateSkillArgs(skill, args);
  if (!validation.ok) throw new SkillError("args-invalid", validation.error);
}
function timestampText(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "未指定（在日历中选择）";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "无效时间";
  const pad = (part: number) => String(part).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  return String(date.getFullYear()) + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " +
    pad(date.getHours()) + ":" + pad(date.getMinutes()) + "（UTC" + (offset >= 0 ? "+" : "-") +
    pad(Math.floor(Math.abs(offset) / 60)) + ":" + pad(Math.abs(offset) % 60) + "）";
}

export const T0_SKILLS: readonly DeviceSkill[] = [
  {
    id: "calendar.insert", title: "新建日程", risk: "external",
    description: "打开系统日历编辑页并预填日程；保存仍由用户完成，不能声称已设置闹钟或已保存日程",
    fields: {
      title: { type: "string", required: true, description: "日程标题" },
      beginMs: { type: "number", description: "开始时间（epoch 毫秒，按用户本地时区解析；有歧义先询问）" },
      endMs: { type: "number", description: "结束时间（epoch 毫秒，必须晚于开始时间）" },
      note: { type: "string", description: "完整备注" },
    },
    summarize: (args) => "打开日历草稿「" + String(args.title ?? "") + "」\n开始：" + timestampText(args.beginMs) +
      "\n结束：" + timestampText(args.endMs) + (args.note === undefined ? "" : "\n备注：" + String(args.note)) + "\n保存需在日历中完成。",
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("calendar.insert", args);
      if (context.openCalendarDraft === undefined) throw new SkillError("unavailable", "此构建不支持日历草稿");
      const opened = await context.openCalendarDraft(requireStringArg(args, "title"), optionalNumberArg(args, "beginMs"),
        optionalNumberArg(args, "endMs"), args.note === undefined ? undefined : String(args.note));
      return { ok: opened, opened, saved: false, requiresUserSave: opened };
    },
  },
  {
    id: "sms.draft", title: "写短信草稿", risk: "external",
    description: "打开系统短信编辑页并预填收件人与完整内容；发送仍由用户完成",
    fields: {
      phoneNumber: { type: "string", required: true, description: "收件人号码" },
      body: { type: "string", required: true, description: "完整短信内容" },
    },
    summarize: (args) => "短信草稿\n收件人：" + String(args.phoneNumber ?? "") + "\n内容：" + String(args.body ?? "") + "\n发送需在短信应用中完成。",
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("sms.draft", args);
      if (context.openSmsDraft === undefined) throw new SkillError("unavailable", "此构建不支持短信草稿");
      const opened = await context.openSmsDraft(requireStringArg(args, "phoneNumber"), requireStringArg(args, "body"));
      return { ok: opened, opened, sent: false, requiresUserSend: opened };
    },
  },
  {
    id: "app.open", title: "打开链接/应用", risk: "external",
    description: "通过允许的深链或网址打开目标页面（离开本应用）",
    fields: { url: { type: "string", required: true, description: "https 链接，或 mailto:/tel:/sms:/geo: 深链" } },
    summarize: (args) => "打开 " + String(args.url ?? ""),
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("app.open", args);
      if (context.openDeepLink === undefined) throw new SkillError("unavailable", "此构建不支持深链");
      const url = requireStringArg(args, "url");
      if (!isAllowedDeepLink(url)) throw new SkillError("args-invalid", "不支持的链接协议，仅允许 " + ALLOWED_DEEP_LINK_SCHEMES.join("/"));
      const opened = await context.openDeepLink(url);
      return { ok: opened, opened };
    },
  },
  {
    id: "photos.recent", title: "找最近照片", risk: "read",
    description: "按加入媒体库的时间列出最近照片和视频的元数据；不读取图片内容",
    fields: {
      limit: { type: "integer", description: "数量（默认 10，上限 50）" },
      days: { type: "integer", description: "只看最近 N 天（1 到 3650）" },
    },
    summarize: (args) => "检索最近照片 ×" + String(args.limit ?? 10) + (args.days === undefined ? "" : " · 最近 " + String(args.days) + " 天"),
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("photos.recent", args);
      if (context.mediaRecent === undefined) throw new SkillError("unavailable", "此构建不支持相册检索");
      const items = await context.mediaRecent(integerArg(args, "limit", 10, 1, 50), args.days === undefined ? undefined : integerArg(args, "days", 1, 1, 3650));
      signal?.throwIfAborted();
      return { ok: true, count: items.length, items };
    },
  },
  {
    id: "calendar.upcoming", title: "读取近期日程", risk: "read",
    description: "读取已授权日历的近期日程，默认未来 7 天、最多 20 条",
    fields: {
      days: { type: "integer", description: "未来天数（1 到 31）" },
      max: { type: "integer", description: "最多条数（1 到 100）" },
    },
    summarize: (args) => "读取未来 " + String(args.days ?? 7) + " 天的日程，最多 " + String(args.max ?? 20) + " 条",
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("calendar.upcoming", args);
      if (context.calendarUpcoming === undefined) throw new SkillError("unavailable", "此构建不支持日程读取");
      const events = await context.calendarUpcoming(integerArg(args, "days", 7, 1, 31), integerArg(args, "max", 20, 1, 100));
      signal?.throwIfAborted();
      return { ok: true, count: events.length, events };
    },
  },
  {
    id: "files.roots", title: "查看授权文件夹", risk: "read",
    description: "列出本机当前允许访问的文件夹及其读写模式；先查询此工具，不能猜测手机路径",
    fields: {},
    summarize: () => "查看当前授权文件夹",
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("files.roots", args);
      if (context.listFileRoots === undefined) throw new SkillError("unavailable", "此构建不支持文件夹查询");
      const roots = await context.listFileRoots(signal);
      signal?.throwIfAborted();
      return { ok: true, roots };
    },
  },
  {
    id: "files.list", title: "列出文件", risk: "read",
    description: "列出已授权文件夹中的文件名；root 必须来自 files.roots 或已有目录结果",
    fields: {
      root: { type: "string", required: true, description: "已授权文件夹的完整路径或 URI" },
      max: { type: "integer", description: "最多条目（默认 50，上限 200）" },
    },
    summarize: (args) => "列出文件夹：" + String(args.root ?? "") + "\n最多 " + String(args.max ?? 50) + " 项",
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("files.list", args);
      if (context.fsList === undefined) throw new SkillError("unavailable", "此构建不支持文件列表");
      return await context.fsList(requireStringArg(args, "root"), integerArg(args, "max", 50, 1, 200), signal);
    },
  },
  {
    id: "files.read", title: "读取文件", risk: "read",
    description: "在授权与文件策略允许时，按字节窗口读取文件；返回 base64，不猜测路径",
    fields: {
      path: { type: "string", required: true, description: "文件的完整路径或 URI" },
      offset: { type: "integer", description: "起始字节（默认 0）" },
      maxBytes: { type: "integer", description: "读取字节上限（默认 65536，最多 184320）" },
    },
    summarize: (args) => "读取文件：" + String(args.path ?? "") + "\n偏移 " + String(args.offset ?? 0) + "，最多 " + String(args.maxBytes ?? 65536) + " 字节",
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("files.read", args);
      if (context.fsRead === undefined) throw new SkillError("unavailable", "此构建不支持文件读取");
      return await context.fsRead(requireStringArg(args, "path"), integerArg(args, "offset", 0, 0, Number.MAX_SAFE_INTEGER), integerArg(args, "maxBytes", 65536, 1, 180 * 1024), signal);
    },
  },
  {
    id: "files.write", title: "写入文件", risk: "write-local", selfConfirming: true,
    description: "写入已授权可写文件；dataBase64 是标准 base64。执行器会在手机上确认目标与写入方式，不能绕过确认或自动重试",
    fields: {
      path: { type: "string", required: true, description: "目标文件的完整路径或 URI" },
      dataBase64: { type: "string", required: true, description: "要写入的标准 base64 数据（非空，最多 180 KiB 原始字节）" },
      append: { type: "boolean", description: "true 追加；false 创建或覆盖（默认 false）" },
    },
    summarize: (args) => (args.append === true ? "追加文件：" : "创建或覆盖文件：") + String(args.path ?? "") + "\n需在手机上确认写入。",
    async execute(args, context, signal) {
      signal?.throwIfAborted();
      assertArgs("files.write", args);
      if (context.fsWrite === undefined) throw new SkillError("unavailable", "此构建不支持文件写入");
      return await context.fsWrite(requireStringArg(args, "path"), requireStringArg(args, "dataBase64"), args.append === true, signal);
    },
  },
];

const SUPPORT_METHODS: Record<string, keyof SkillContext> = {
  "calendar.insert": "openCalendarDraft", "sms.draft": "openSmsDraft", "app.open": "openDeepLink", "photos.recent": "mediaRecent",
  "calendar.upcoming": "calendarUpcoming", "files.roots": "listFileRoots", "files.list": "fsList", "files.read": "fsRead", "files.write": "fsWrite",
};
/** Only advertise callable capabilities; permissions remain checked at execution. */
export function availableSkills(context: SkillContext): readonly DeviceSkill[] {
  if (context.control) return CONTROL_SKILLS;
  return T0_SKILLS.filter((skill) => typeof context[SUPPORT_METHODS[skill.id]!] === "function");
}

export function validateSkillArgs(skill: DeviceSkill, args: Record<string, unknown>): { ok: true } | { ok: false; error: string } {
  for (const [key, spec] of Object.entries(skill.fields)) {
    const value = args[key];
    if (value === undefined) {
      if (spec.required === true) return { ok: false, error: "缺少必填参数 " + key };
      continue;
    }
    const typeOk = (spec.type === "string" && typeof value === "string") ||
      (spec.type === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (spec.type === "integer" && typeof value === "number" && Number.isSafeInteger(value)) ||
      (spec.type === "boolean" && typeof value === "boolean");
    if (!typeOk) return { ok: false, error: key + " 的类型应为 " + spec.type };
    if (spec.required && typeof value === "string" && !value.trim()) return { ok: false, error: key + " 不能为空" };
  }
  for (const key of Object.keys(args)) if (skill.fields[key] === undefined) return { ok: false, error: "未知参数 " + key };
  if (skill.id === "calendar.insert") {
    for (const key of ["beginMs", "endMs"]) {
      if (args[key] !== undefined && !Number.isFinite(new Date(args[key] as number).getTime())) return { ok: false, error: key + " 不是有效时间" };
    }
    if (args.endMs !== undefined && (args.beginMs === undefined || (args.endMs as number) <= (args.beginMs as number))) return { ok: false, error: "结束时间必须晚于开始时间" };
  }
  const bounds: Record<string, Record<string, readonly [number, number]>> = {
    "photos.recent": { limit: [1, 50], days: [1, 3650] },
    "calendar.upcoming": { days: [1, 31], max: [1, 100] },
    "files.list": { max: [1, 200] },
    "files.read": { offset: [0, Number.MAX_SAFE_INTEGER], maxBytes: [1, 180 * 1024] },
  };
  for (const [key, [min, max]] of Object.entries(bounds[skill.id] ?? {})) {
    if (args[key] !== undefined && ((args[key] as number) < min || (args[key] as number) > max)) return { ok: false, error: key + " 超出允许范围" };
  }
  if (skill.id === "files.write" && typeof args.dataBase64 === "string") {
    const data = args.dataBase64;
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data) || data.length === 0) return { ok: false, error: "dataBase64 必须是非空标准 base64" };
    const bytes = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (bytes > 180 * 1024) return { ok: false, error: "写入超过 180 KiB 上限" };
  }
  return { ok: true };
}

const NEGATION = /不要|别(?:再)?|不用|不必|无需|禁止|取消|撤销|关闭|不想|不需要|不允许/;
const QUESTION = /[?？]|怎么|怎样|如何|为什么|什么(?:是|意思)|是否|能否|可不可以|可以吗|能不能|会不会|(?:吗|么|呢)[。！!]?$/;
const REQUEST_PREFIX = /^(?:请帮我|麻烦帮我|帮我|请|麻烦)\s*/;
function skillMatch(id: string, args: Record<string, unknown>) {
  return { skill: T0_SKILLS.find((skill) => skill.id === id)!, args };
}

/** Conservative offline routing: uncertain language goes to the model for clarification. */
export function matchSkillOffline(input: string, now: number): { skill: DeviceSkill; args: Record<string, unknown> } | null {
  const text = input.trim();
  if (!text || /^(?:请\s*)?(?:不要|别|不用|不必|取消|停止|禁止)/.test(text)) return null;
  const command = text.replace(REQUEST_PREFIX, "");
  // Explicitly delimited SMS content is data: a question or negation in its body is not a new command.
  const sms = command.match(/^(?:给|向)\s*(\+?\d[\d -]{3,}\d)\s*(?:发(?:送)?|写)(?:一条)?(?:短信|消息)\s*[:：]?\s*([\s\S]+)$/);
  if (sms?.[2]?.trim()) return skillMatch("sms.draft", { phoneNumber: sms[1]!.trim(), body: sms[2].trim() });
  if (NEGATION.test(text) || QUESTION.test(text)) return null;
  // An alarm is a different capability from a calendar editor; never silently substitute it.
  if (/闹钟|闹铃|定时器|倒计时|叫醒|每(?:天|周|月|年)|每天|重复|工作日/.test(text)) return null;
  if (/(?:提醒我|(?:新建|创建|添加|安排)(?:一个|一条|个)?\s*日程)/.test(command)) {
    const beginMs = parseLooseTime(command, now);
    if (beginMs === undefined) return null;
    return skillMatch("calendar.insert", { title: command, beginMs });
  }
  const open = command.match(/^(?:打开|启动)\s*(\S+)$/i);
  if (open !== null) {
    const target = open[1]!;
    const url = /^[a-z][a-z0-9+.-]*:/i.test(target) ? target : /^[a-z0-9.-]+\.(?:com|cn|net|org)(?:[/:?#]\S*)?$/i.test(target) ? "https://" + target : "";
    if (!url || !isAllowedDeepLink(url)) return null;
    return skillMatch("app.open", { url });
  }
  const photos = command.match(/^(?:找(?:找|一下)?|看(?:看|一下)?|查(?:看|找|询)?|列出|显示|检索)\s*(?:最近|最新)?(?:的)?\s*(?:(\d+)\s*(天|张|个)(?:内|里|之内)?(?:的)?)?\s*(?:照片|相册|拍的照片|截图)[。！!]?$/);
  if (photos !== null) {
    const count = photos[1] === undefined ? undefined : Number(photos[1]);
    const args = photos[2] === "天" ? { limit: 10, days: count } : { limit: count ?? 10 };
    return validateSkillArgs(T0_SKILLS.find((skill) => skill.id === "photos.recent")!, args).ok ? skillMatch("photos.recent", args) : null;
  }
  if (/^(?:查看|查询|列出|看看)\s*(?:最近|近期|接下来|未来)?(?:的)?\s*日程[。！!]?$/u.test(command)) return skillMatch("calendar.upcoming", {});
  if (/^(?:查看|查询|列出|看看)\s*(?:已授权|授权)(?:的)?\s*(?:文件夹|目录)[。！!]?$/u.test(command)) return skillMatch("files.roots", {});
  return null;
}

function chineseNumber(text: string): number | undefined {
  if (/^\d+$/.test(text)) return Number(text);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (text.length === 1) return text === "十" ? 10 : digits[text];
  const tens = text.match(/^([一二三四五]?)[十]([一二三四五六七八九]?)$/);
  return tens === null ? undefined : (tens[1] ? digits[tens[1]]! : 1) * 10 + (tens[2] ? digits[tens[2]]! : 0);
}

/** Local-clock parsing only for explicit supported dates/times; unsupported or conflicting dates refuse. */
export function parseLooseTime(text: string, now: number): number | undefined {
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) return undefined;
  const number = "(?:\\d{1,2}|[零〇一二两三四五六七八九十]{1,3})";
  const times = [...text.matchAll(new RegExp("(" + number + ")\\s*([:：点时])\\s*(?:(半|一刻|三刻)|(" + number + ")(?:分)?)?", "g"))];
  if (times.length !== 1) return undefined;
  const time = times[0]!;
  let hour = chineseNumber(time[1]!);
  const minute = time[3] === "半" ? 30 : time[3] === "一刻" ? 15 : time[3] === "三刻" ? 45 : time[4] === undefined ? 0 : chineseNumber(time[4]);
  if (hour === undefined || minute === undefined || hour > 23 || minute > 59 || (time[2] === ":" || time[2] === "：") && time[4] === undefined) return undefined;
  const periods = [...text.matchAll(/凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|今晚|明晚|今早|明早/g)];
  if (periods.length > 1) return undefined;
  const period = periods[0]?.[0];
  if (period !== undefined) {
    if (/^(?:下午|傍晚)$/.test(period)) {
      if (hour < 1 || hour > 23 || hour === 12 && period === "傍晚") return undefined;
      if (hour < 12) hour += 12;
    } else if (/^(?:晚上|今晚|明晚)$/.test(period)) {
      if (hour >= 6 && hour <= 11) hour += 12;
      else if (hour < 18 || hour > 23) return undefined;
    } else if (period === "中午") {
      if (hour === 1) hour = 13;
      else if (hour !== 11 && hour !== 12 && hour !== 13) return undefined;
    } else if (period === "凌晨") {
      if (hour === 12) hour = 0;
      if (hour > 6) return undefined;
    } else if (hour >= 12) return undefined;
  }
  const date = new Date(now);
  const originalDay = date.getDay();
  const relative = [...text.matchAll(/大后天|后天|明天|今天|今晚|明晚|今早|明早/g)];
  const weekdays = [...text.matchAll(/(下下周|下周|本周|这周|周|下星期|本星期|这星期|星期|下礼拜|本礼拜|这礼拜|礼拜)([一二三四五六日天1-7])/g)];
  if (relative.length > 1 || weekdays.length > 1 || relative.length && weekdays.length) return undefined;
  // Never discard an unsupported date, range, repeated schedule or alternative time.
  if (/\d\s*(?:年|月|号|日)|下个月|下月|明年|后年|昨天|前天|周末|星期几|周几|礼拜几|(?:\d+|[一二三四五六七八九十]+)\s*(?:天|周|星期|个月|小时|分钟)\s*(?:后|前)|每|重复|或者|还是|到|至|左右|大约|差不多/.test(text)) return undefined;
  if (/(?:周|星期|礼拜)/.test(text) && weekdays.length === 0) return undefined;
  let explicitDay = false;
  let days = 0;
  if (relative.length) {
    explicitDay = true;
    const day = relative[0]![0];
    days = day === "大后天" ? 3 : day === "后天" ? 2 : /^明/.test(day) ? 1 : 0;
  } else if (weekdays.length) {
    const weekday = weekdays[0]!;
    const targetDay = weekday[2] === "日" || weekday[2] === "天" || weekday[2] === "7" ? 0 : chineseNumber(weekday[2]!)!;
    const prefix = weekday[1]!;
    const mondayOffset = (originalDay + 6) % 7;
    const targetOffset = (targetDay + 6) % 7;
    explicitDay = /^(?:下|本|这)/.test(prefix);
    days = explicitDay ? -mondayOffset + targetOffset + (prefix === "下下周" ? 14 : prefix.startsWith("下") ? 7 : 0) : (targetDay - originalDay + 7) % 7;
  }
  date.setDate(date.getDate() + days);
  date.setHours(hour, minute, 0, 0);
  // A skipped DST local time must not silently become a different clock time.
  if (date.getHours() !== hour || date.getMinutes() !== minute) return undefined;
  if (date.getTime() <= now) {
    if (explicitDay) return undefined;
    date.setDate(date.getDate() + (weekdays.length ? 7 : 1));
  }
  return date.getTime();
}
