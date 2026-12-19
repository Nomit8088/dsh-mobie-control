import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";
import { utf8 } from "./util.ts";
import { checkBotDshDispatchReceipt, type BotDshDispatchReceipt } from "./bot-dsh.ts";

export const BOT_CAP_PENDING_DISPATCH = "bot/v1/pending-dispatch";
export const BOT_CAP_COORD_VIEW = "bot/v1/coord-view";
export const BOT_CAP_TASK_PUSH = "bot/v1/task-push";
export const BOT_COORD_DEFAULT_LIMIT = 20;
export const BOT_COORD_MAX_LIMIT = 50;
export const BOT_COORD_PAGE_BYTES = 224 * 1024;
export const BOT_COORD_RPC_METHODS = ["bot/dispatch/pending", "bot/dispatch/decide", "bot/coord/list", "bot/coord/get", "bot/coord/events", "bot/coord/watch"] as const;
export type BotCoordMethod = typeof BOT_COORD_RPC_METHODS[number];
export function isBotCoordMethod(method: unknown): method is BotCoordMethod {
  return typeof method === "string" && (BOT_COORD_RPC_METHODS as readonly string[]).includes(method);
}
interface Thread { threadId: string }
interface Page extends Thread { cursor?: string; limit?: number }
interface Binding { confirmId: string; turnId: string; toolCallId: string; argsDigest: string }
export interface BotDispatchPending extends Binding {
  revision: number; expiresAt: number;
  preview: { title: string; summary: string; action: "create_and_send" | "send_to_session"; hostId: string;
    hostName: string; workspaceName: string; sessionName?: string; sessionId?: string; instruction: string };
}
export interface BotDispatchDecision extends Thread, Binding { approved: boolean; operationId: string; expectedRevision: number }
export interface BotCoordRpcArgsMap {
  "bot/dispatch/pending": Page;
  "bot/dispatch/decide": BotDispatchDecision;
  "bot/coord/list": Page & { filter?: "active" | "pending" | "completed" | "archived" };
  "bot/coord/get": Thread & { goalId: string };
  "bot/coord/events": Thread & { goalId: string; afterSeq: number; limit?: number };
  "bot/coord/watch": Thread & { enabled: boolean };
}
export type BotDispatchState = "pending" | "claimed" | "settled" | "unknown" | "denied" | "expired" | "invalidated";
export interface BotCoordGoal { goalId: string; title: string; revision: number; originThreadId: string; updatedAt: number; completedAt?: number; hold: false }
export interface BotCoordItem {
  receipt?: BotDshDispatchReceipt;
  itemId: string; route: "ordinary" | "personal" | "managed";
  delivery: "prepared" | "queued" | "sending" | "accepted" | "denied" | "failed" | "unknown";
  execution: "unknown" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  pending: "none" | "approval" | "question"; freshness: "current" | "stale" | "offline"; revision: number; updatedAt: number;
}
export interface BotCoordEvent {
  eventId: string; itemId: string; seq: number; kind: "progress" | "milestone" | "pending" | "closed" | "failure" | "final";
  occurredAt: number; revision: number; stageId?: string; summary?: string;
}
export interface BotCoordChanged { t: "bot/coord/changed"; goalId: string; revision: number; lastSeq: number }
export interface BotCoordResults {
  "bot/dispatch/pending": { items: BotDispatchPending[]; nextCursor?: string };
  "bot/dispatch/decide": { confirmId: string; revision: number; state: BotDispatchState };
  "bot/coord/list": { goals: BotCoordGoal[]; nextCursor?: string; syncedAt: number };
  "bot/coord/get": { goal: BotCoordGoal; items: BotCoordItem[]; lastSeq: number; syncedAt: number };
  "bot/coord/events": { goalId: string; events: BotCoordEvent[]; nextSeq: number; hasMore: boolean; resetRequired: boolean };
  "bot/coord/watch": { enabled: boolean };
}
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): x is string => typeof x === "string" && /^[\w.:@+-]{1,256}$/.test(x);
const key = (x: unknown) => id(x) && x.length <= 64;
const threadId = (x: unknown) => id(x) && !x.startsWith("group:");
const bool = (x: unknown) => typeof x === "boolean";
const text = (max: number) => (x: unknown) => typeof x === "string" && x.length > 0 && [...x].length <= max && !x.includes("\0");
const choice = (...values: string[]) => (x: unknown) => typeof x === "string" && values.includes(x);
const n = platformInteger;
const positive = (x: unknown) => typeof x === "number" && n(x) && x > 0;
const optional = (x: object, name: string, check: (arg: unknown) => boolean) => Object.hasOwn(x, name) ? { [name]: check } : {};
const binding = { confirmId: id, turnId: id, toolCallId: text(128), argsDigest: (x: unknown) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x) };
export function parseBotCoordRpcArgs<M extends BotCoordMethod>(method: M, raw: unknown): BotCoordRpcArgsMap[M] | null {
  return platformParseData(raw, x => {
    if (!object(x)) return false;
    const limit = optional(x, "limit", v => typeof v === "number" && positive(v) && v <= BOT_COORD_MAX_LIMIT);
    const page = { threadId, ...limit, ...optional(x, "cursor", id) };
    switch (method) {
      case "bot/dispatch/pending": return platformExact(x, page);
      case "bot/dispatch/decide": return platformExact(x, { threadId, ...binding, approved: bool, operationId: id, expectedRevision: n });
      case "bot/coord/list": return platformExact(x, { ...page, ...optional(x, "filter", choice("active", "pending", "completed", "archived")) });
      case "bot/coord/get": return platformExact(x, { threadId, goalId: key });
      case "bot/coord/events": return platformExact(x, { threadId, goalId: key, afterSeq: n, ...limit });
      case "bot/coord/watch": return platformExact(x, { threadId, enabled: bool });
      default: return false;
    }
  });
}
export function isBotCoordChanged(x: unknown): x is BotCoordChanged {
  return platformExact(x, { t: choice("bot/coord/changed"), goalId: key, revision: n, lastSeq: n });
}
const preview = (x: unknown) => object(x) && platformExact(x, {
  title: text(256), summary: text(2048), action: choice("create_and_send", "send_to_session"), hostId: id,
  hostName: text(256), workspaceName: text(512), instruction: text(512), ...optional(x, "sessionName", text(512)),
  ...(x.action === "send_to_session" ? { sessionId: id } : {}),
});
const pending = (x: unknown) => platformExact(x, { ...binding, revision: positive, expiresAt: positive, preview });
const goal = (x: unknown) => object(x) && platformExact(x, { goalId: key, title: text(80), revision: n, originThreadId: threadId,
  updatedAt: n, ...optional(x, "completedAt", n), hold: v => v === false });
const item = (x: unknown) => object(x) && platformExact(x, { itemId: key, route: choice("ordinary", "personal", "managed"),
  ...(x.route === "ordinary" ? optional(x, "receipt", checkBotDshDispatchReceipt) : {}),
  delivery: choice("prepared", "queued", "sending", "accepted", "denied", "failed", "unknown"),
  execution: choice("unknown", "running", "succeeded", "failed", "cancelled", "interrupted"),
  pending: choice("none", "approval", "question"), freshness: choice("current", "stale", "offline"), revision: n, updatedAt: n });
const event = (x: unknown) => object(x) && platformExact(x, { eventId: key, itemId: key, seq: positive,
  kind: choice("progress", "milestone", "pending", "closed", "failure", "final"), occurredAt: n, revision: n,
  ...optional(x, "stageId", key), ...optional(x, "summary", text(240)) });
const rows = (field: string, check: (x: unknown) => boolean) => (v: unknown) => Array.isArray(v) && v.length <= BOT_COORD_MAX_LIMIT
  && v.every(check) && new Set(v.map(row => row[field])).size === v.length;
export function parseBotCoordResult<M extends BotCoordMethod>(method: M, raw: unknown): BotCoordResults[M] | null {
  return platformParseData(raw, x => {
    if (!object(x) || utf8(JSON.stringify(x)).length > BOT_COORD_PAGE_BYTES) return false;
    const cursor = optional(x, "nextCursor", id);
    switch (method) {
      case "bot/dispatch/pending": return platformExact(x, { items: rows("confirmId", pending), ...cursor });
      case "bot/dispatch/decide": return platformExact(x, { confirmId: id, revision: positive, state: choice("claimed", "settled", "unknown", "denied", "expired", "invalidated") });
      case "bot/coord/list": return platformExact(x, { goals: rows("goalId", goal), ...cursor, syncedAt: n });
      case "bot/coord/get": return platformExact(x, { goal, items: rows("itemId", item), lastSeq: n, syncedAt: n });
      case "bot/coord/events": return platformExact(x, { goalId: key, events: rows("eventId", event), nextSeq: n, hasMore: bool, resetRequired: bool })
        && Array.isArray(x.events) && (!x.resetRequired || (!x.hasMore && !x.events.length)) && (!x.hasMore || x.events.length > 0)
        && x.events.every((e, i, all) => e.seq === Number(x.nextSeq) - all.length + i + 1);
      case "bot/coord/watch": return platformExact(x, { enabled: bool });
      default: return false;
    }
  });
}
