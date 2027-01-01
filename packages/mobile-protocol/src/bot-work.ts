/** Optional private work lookup. Identity and source coordinates never come from query arguments. */
import { BOT_SHARED_GROUP_ANCHOR, botAuthEpochsEqual, oneOf, type BotContextV1 } from "./bot-contracts.ts";
import { BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW } from "./bot-coord.ts";
import { BOT_CAP_DSH_DISPATCH } from "./bot-dsh.ts";
import { ID_TOKEN_RE, literal, positiveInt } from "./bot-fields.ts";
import { BOT_CAP_THREADS, isBotCoordTopicId, isOwnedBotThreadId } from "./bot-threads.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";
import { utf8 } from "./util.ts";
import { isBotWorkPendingEntry, type BotWorkPendingEntry } from './work-pending.ts';

export const BOT_CAP_WORK_LOOKUP = "bot/v1/work-lookup";
export const BOT_CAP_WORK_ENTRY = 'bot/v1/work-entry';
export type BotWorkEntry = BotWorkPendingEntry | { kind: 'plan'; threadId: string; goalId: string; itemId: string; revision: number }
  | { kind: 'session'; hostId: string; sessionId: string };
export type BotWorkEntryArgs = { schemaVersion: 1; threadId: string; viewRef: string; entryRef: string };
export type BotWorkEntryResult = { schemaVersion: 1; entry: BotWorkEntry };
export const BOT_WORK_READ = "bot_work_read";
export const BOT_WORK_PAGE_BYTES = 32 * 1024;
const kinds = ["blocker", "errors", "changes", "pending", "artifact", "content", "readiness", "recap"] as const;
type Kind = typeof kinds[number];
type Scope = "current" | "visible";
type Period = { basis: "assigned" | "activity" | "finished" } & (
  | { day: string } | { fromDay: string; untilDay: string }
);
export interface BotWorkQuery {
  need: "status" | Kind;
  scope?: Scope;
  hint?: string;
  period?: Period;
  cursor?: string;
}
export type BotWorkReadArgs = BotWorkQuery & { targetRef?: string };
export type BotWorkContext = { timeZone: string } & (
  | { viewRef?: never; ordinal?: never } | { viewRef: string; ordinal?: number }
);
type Origin = { schemaVersion: 1; requestId: string; threadId: string };
export type BotWorkLookupArgs = Origin & BotWorkContext & { query: BotWorkQuery };

export interface BotWorkItem {
  ref: string;
  label?: string;
  observedAt: number;
  evidence: string[];
  run?: "accepted" | "running" | "ended" | "failed" | "cancelled" | "interrupted" | "unknown";
  goal?: "complete" | "incomplete" | "unverified";
  artifact?: "declared" | "readable" | "unverified";
  facts?: { kind: Kind; text: string; evidence: string[] }[];
}
type Coverage = "complete" | "partial" | "unknown";
type Result<T> = { coverage: Coverage } & (
  | { outcome: "found"; items: T[]; count?: number; nextCursor?: string }
  | { outcome: "choose"; items: (T & { label: string })[] } | { outcome: "choose"; prompt: string }
  | { outcome: "unavailable" }
);
export type BotWorkReadResult = Result<BotWorkItem> | { outcome: "shown_in_app" };
export type BotWorkVisibleResult = Result<BotWorkItem & { entryRef?: string }>;
export type BotWorkView = Origin & { seq: number; phase: "partial" | "final"; viewRef: string } & BotWorkVisibleResult;
export type BotWorkViewFrame = { t: "bot/work/view" } & (BotWorkView | (Origin & { seq: number; phase: "clear" }));
export type BotWorkLookupResult = BotWorkView | { schemaVersion: 1; requestId: string; outcome: "needs_context" };

/** Use with a validated accepted context and this connection's actual offer, before checking live grants. */
export function acceptsBotWork(offered: readonly string[], ctx: BotContextV1, scope: Scope = "current"): boolean {
  const both = (cap: string) => offered.includes(cap) && ctx.negotiatedCaps.includes(cap);
  return ctx.workLookup === true && !!ctx.threadsSummary && both(BOT_CAP_THREADS) && both(BOT_CAP_WORK_LOOKUP)
    && isBotWorkThread(ctx.threadsSummary.activeThreadId) && isOwnedBotThreadId(ctx.threadsSummary.activeThreadId, ctx.botId, ctx.accountId)
    && ctx.botId !== BOT_SHARED_GROUP_ANCHOR && isOwnedBotThreadId(ctx.threadId, ctx.botId, ctx.accountId)
    && !isBotCoordTopicId(ctx.threadId) && (scope === "current" || (scope === "visible" && ctx.coordTopics === true
      && ctx.coordView === true && ctx.dshDispatch === true && both(BOT_CAP_COORD_TOPICS) && both(BOT_CAP_COORD_VIEW)
      && both(BOT_CAP_DSH_DISPATCH)));
}

/** Local snapshots only. The authenticated owner supplies the live scope, never the RPC or model. */
export interface BotWorkAccess {
  context: BotContextV1;
  offered: readonly string[];
  threadId: string;
  connectionId: string;
  loginSessionId: string;
  spaceId: string | null;
  grantRevision: number;
  generation: number;
  allowed: boolean;
  scene: "managed-private" | "other";
}
export function checkBotWorkAccess(start: BotWorkAccess, live: BotWorkAccess | null, scope: Scope, now: number):
  "ok" | "offline" | "expired" | "permission/denied" | "capability/unavailable" {
  if (!live) return "offline";
  const a = start.context, b = live.context;
  if (!acceptsBotWork(start.offered, a, scope) || !acceptsBotWork(live.offered, b, scope)) return "capability/unavailable";
  if (!platformInteger(now) || now >= Math.min(a.leaseExpiresAt, a.policyExpiresAt, b.leaseExpiresAt, b.policyExpiresAt)) return "expired";
  if (start.allowed !== true || live.allowed !== true || start.scene !== "managed-private" || live.scene !== start.scene
    || !isBotWorkThread(start.threadId) || !isOwnedBotThreadId(start.threadId, a.botId, a.accountId)
    || !text(256)(start.connectionId) || !text(256)(start.loginSessionId) || !(start.spaceId === null || text(256)(start.spaceId))
    || !platformInteger(start.grantRevision) || !platformInteger(start.generation) || !botAuthEpochsEqual(a.authEpoch, b.authEpoch)
    || a.threadsSummary?.activeThreadId !== b.threadsSummary?.activeThreadId
    || (["nodeId", "botId", "accountId", "threadId", "registrationId", "deviceId", "leaseId", "bindingId", "policyRevision"] as const).some(k => a[k] !== b[k])
    || (["threadId", "connectionId", "loginSessionId", "spaceId", "grantRevision", "generation"] as const).some(k => start[k] !== live[k])) {
    return "permission/denied";
  }
  return "ok";
}

type Check = (v: unknown) => boolean;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const opt = (v: object, key: string, check: Check) => Object.hasOwn(v, key) ? { [key]: check } : {};
const text = (max: number) => (v: unknown) => typeof v === "string" && !!v.trim() && [...v].length <= max && !/[\p{Cc}\p{Cs}]/u.test(v);
const ref = (v: unknown) => typeof v === "string" && /^[\w-]{1,128}$/.test(v);
const cursor = (v: unknown) => typeof v === "string" && /^[\w-]{1,256}$/.test(v);
const isBotRequestId = (v: unknown) => typeof v === "string" && ID_TOKEN_RE.test(v);
export function isBotWorkThread(v: unknown): v is string {
  return typeof v === "string" && v.length <= 256 && /^(?:main:[\w-]+:[\w.@+-]+|t:[\w-]+:[\w.@+-]+:[\w-]{8,64})$/.test(v)
    && !isBotCoordTopicId(v) && v.split(":")[1] !== BOT_SHARED_GROUP_ANCHOR;
}
const origin = { schemaVersion: literal(1), requestId: isBotRequestId, threadId: isBotWorkThread };
function timeZone(v: unknown): boolean {
  if (typeof v !== "string" || v.length > 64 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(v)) return false;
  try { return !!new Intl.DateTimeFormat("en", { timeZone: v }).resolvedOptions().timeZone; } catch { return false; }
}
function day(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !v.startsWith("0000")
    && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
}
function period(v: unknown): boolean {
  if (!object(v)) return false;
  const basis = oneOf(["assigned", "activity", "finished"]);
  return Object.hasOwn(v, "day") ? platformExact(v, { basis, day: x => day(x) || x === "today" || x === "yesterday" })
    : platformExact(v, { basis, fromDay: day, untilDay: day }) && String(v.fromDay) < String(v.untilDay);
}
function query(v: unknown, model: boolean): boolean {
  return object(v) && platformExact(v, {
    need: oneOf(["status", ...kinds]), ...opt(v, "scope", oneOf(["current", "visible"])),
    ...opt(v, "hint", text(256)), ...opt(v, "period", period), ...opt(v, "cursor", cursor),
    ...(model ? opt(v, "targetRef", ref) : {}),
  });
}
function selection(v: object) {
  return { timeZone, ...(Object.hasOwn(v, "viewRef") ? {
    viewRef: ref, ...opt(v, "ordinal", x => positiveInt(x) && x <= 20),
  } : {}) };
}
export function parseBotWorkReadArgs(raw: unknown): BotWorkReadArgs | null {
  return platformParseData(raw, v => query(v, true));
}
export function parseBotWorkContext(raw: unknown): BotWorkContext | null {
  return platformParseData(raw, v => object(v) && platformExact(v, selection(v)));
}
export function parseBotWorkLookupArgs(raw: unknown): BotWorkLookupArgs | null {
  return platformParseData(raw, v => object(v) && platformExact(v, { ...origin, ...selection(v), query: x => query(x, false) }));
}

export function parseBotWorkEntryArgs(raw: unknown): BotWorkEntryArgs | null {
  return platformParseData(raw, v => platformExact(v, { schemaVersion: literal(1), threadId: isBotWorkThread,
    viewRef: ref, entryRef: x => typeof x === 'string' && /^we_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x) }));
}
export function parseBotWorkEntryResult(raw: unknown): BotWorkEntryResult | null {
  return platformParseData(raw, v => platformExact(v, { schemaVersion: literal(1), entry: x => isBotWorkPendingEntry(x)
    || platformExact(x, { kind: k => k === 'session', hostId: ref, sessionId: isBotRequestId })
    || platformExact(x, { kind: k => k === 'plan', threadId: isBotWorkThread, goalId: ref, itemId: ref, revision: positiveInt }) }));
}

const evidence = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 16 && v.every(ref) && new Set(v).size === v.length;
function item(v: unknown, app: boolean): boolean {
  if (!object(v) || !platformExact(v, {
    ref, observedAt: platformInteger, evidence, ...opt(v, "label", text(80)), ...(app ? opt(v, "entryRef", ref) : {}),
    ...opt(v, "run", oneOf(["accepted", "running", "ended", "failed", "cancelled", "interrupted", "unknown"])),
    ...opt(v, "goal", oneOf(["complete", "incomplete", "unverified"])),
    ...opt(v, "artifact", oneOf(["declared", "readable", "unverified"])),
    ...opt(v, "facts", xs => Array.isArray(xs) && xs.length > 0 && xs.every(f => platformExact(f, { kind: oneOf(kinds), text: text(512), evidence }))),
  })) return false;
  const refs = new Set(v.evidence as string[]);
  return !Array.isArray(v.facts) || v.facts.every(f => f.evidence.every((e: string) => refs.has(e)));
}
function result(v: unknown, app: boolean): boolean {
  if (!object(v) || utf8(JSON.stringify(v)).length > BOT_WORK_PAGE_BYTES) return false;
  const coverage = oneOf(["complete", "partial", "unknown"]);
  if (v.outcome === "unavailable") return platformExact(v, { outcome: literal("unavailable"), coverage });
  if (v.outcome === "choose" && Object.hasOwn(v, "prompt")) return platformExact(v, { outcome: literal("choose"), coverage, prompt: text(512) });
  const xs = v.items;
  if (!Array.isArray(xs) || xs.length > 20 || !xs.every(x => item(x, app))) return false;
  const targets = new Set(xs.map(x => x.ref));
  if (targets.size !== xs.length || xs.some(x => x.evidence.some((e: string) => targets.has(e)))) return false;
  const items = Array.isArray;
  if (v.outcome === "choose") return platformExact(v, { outcome: literal("choose"), coverage, items }) && xs.length >= 2
    && xs.every(x => x.label) && new Set(xs.map(x => x.label.trim().normalize())).size === xs.length;
  return platformExact(v, { outcome: literal("found"), coverage, items,
    ...(v.coverage === "complete" ? opt(v, "count", platformInteger) : {}),
    ...(v.coverage === "partial" ? opt(v, "nextCursor", cursor) : {}),
  }) && (xs.length ? v.count === undefined || Number(v.count) >= xs.length : v.count === 0);
}
export function parseBotWorkReadResult(raw: unknown): BotWorkReadResult | null {
  return platformParseData(raw, v => platformExact(v, { outcome: literal("shown_in_app") }) || result(v, false));
}
export function parseBotWorkVisibleResult(raw: unknown): BotWorkVisibleResult | null {
  return platformParseData(raw, v => result(v, true));
}
function view(v: unknown, first: boolean): boolean {
  if (!object(v) || utf8(JSON.stringify(v)).length > BOT_WORK_PAGE_BYTES) return false;
  const { schemaVersion, requestId, threadId, seq, phase, viewRef, ...payload } = v;
  if (!platformExact({ schemaVersion, requestId, threadId }, origin) || !positiveInt(seq) || (first && seq !== 1)) return false;
  if (phase === "clear") return !first && !Object.hasOwn(v, "viewRef") && !Object.keys(payload).length;
  return ref(viewRef) && (phase === "final" || (phase === "partial" && payload.coverage !== "complete")) && result(payload, true)
    && (!Array.isArray(payload.items) || payload.items.every(x => x.ref !== viewRef && !x.evidence.includes(viewRef)));
}
export function parseBotWorkLookupResult(raw: unknown): BotWorkLookupResult | null {
  return platformParseData(raw, v => platformExact(v, { schemaVersion: literal(1), requestId: isBotRequestId, outcome: literal("needs_context") }) || view(v, true));
}
export function parseBotWorkViewFrame(raw: unknown): BotWorkViewFrame | null {
  return platformParseData(raw, v => {
    if (!object(v)) return false;
    const { t, ...body } = v;
    return t === "bot/work/view" && view(body, false);
  });
}
