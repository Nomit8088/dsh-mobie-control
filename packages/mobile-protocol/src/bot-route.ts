import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";
import { utf8 } from "./util.ts";

export const BOT_CAP_ROUTE_OPTIONS = "bot/v1/route-options" as const;
export const BOT_ROUTE_RPC_METHODS = ["bot/route/current", "bot/route/list", "bot/route/select"] as const;
export type BotRouteRpcMethod = (typeof BOT_ROUTE_RPC_METHODS)[number];
export const BOT_ROUTE_DEFAULT_LIMIT = 20;
export const BOT_ROUTE_MAX_LIMIT = 50;
export const BOT_ROUTE_PAGE_BYTES = 224 * 1024;
export const BOT_ROUTE_LABEL_MAX = 512;

export function isBotRouteRpcMethod(method: unknown): method is BotRouteRpcMethod {
  return typeof method === "string" && (BOT_ROUTE_RPC_METHODS as readonly string[]).includes(method);
}

export interface BotRouteCurrentArgs {
  readonly threadId: string;
  readonly sourceMessageId: string;
}
export interface BotRouteListArgs {
  readonly threadId: string;
  readonly intentId: string;
  readonly cursor?: string;
  readonly limit?: number;
}
export interface BotRouteSelectArgs {
  readonly threadId: string;
  readonly intentId: string;
  readonly optionId: string;
  readonly operationId: string;
  readonly expectedRevision: number;
}
export interface BotRouteRpcArgsMap {
  "bot/route/current": BotRouteCurrentArgs;
  "bot/route/list": BotRouteListArgs;
  "bot/route/select": BotRouteSelectArgs;
}

interface RouteSnapshot {
  readonly revision: number;
  readonly expiresAt: number;
}
export type BotRouteCurrentResponse = (RouteSnapshot & { readonly intentId: string }) | Record<string, never>;
export interface BotRouteOption {
  readonly optionId: string;
  readonly hostLabel: string;
  readonly workspaceLabel: string;
  readonly sessionLabel?: string;
  readonly mode: "new" | "continue";
  readonly available: boolean;
}
export interface BotRouteListResponse extends RouteSnapshot {
  readonly options: readonly BotRouteOption[];
  readonly complete: boolean;
  readonly nextCursor?: string;
}
/** 仅标识本次选择，不能作为授权或发送凭据。 */
export interface BotRouteSelectResponse extends RouteSnapshot {
  readonly intentId: string;
  readonly selectionRef: string;
}

const id = (value: unknown): value is string => typeof value === "string" && /^[\w.:@+-]{1,256}$/.test(value);
const threadId = (value: unknown) => id(value) && !value.startsWith("group:");
const positive = (value: unknown): value is number => typeof value === "number" && platformInteger(value) && value > 0;
const limit = (value: unknown) => positive(value) && value <= BOT_ROUTE_MAX_LIMIT;
const snapshot = { revision: platformInteger, expiresAt: positive };
const label = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= BOT_ROUTE_LABEL_MAX
  && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value);

export function parseBotRouteRpcArgs<M extends BotRouteRpcMethod>(method: M, raw: unknown): BotRouteRpcArgsMap[M] | null {
  return platformParseData<BotRouteRpcArgsMap[M]>(raw, value => {
    if (!value || typeof value !== "object") return false;
    switch (method) {
      case "bot/route/current": return platformExact(value, { threadId, sourceMessageId: id });
      case "bot/route/list": return platformExact(value, {
        threadId, intentId: id,
        ...(Object.hasOwn(value, "cursor") ? { cursor: id } : {}),
        ...(Object.hasOwn(value, "limit") ? { limit } : {}),
      });
      case "bot/route/select": return platformExact(value, {
        threadId, intentId: id, optionId: id, operationId: id, expectedRevision: platformInteger,
      });
      default: return false;
    }
  });
}

export function parseBotRouteCurrentResponse(raw: unknown): BotRouteCurrentResponse | null {
  return platformParseData(raw, value => platformExact(value, {}) || platformExact(value, { ...snapshot, intentId: id }));
}

function option(value: unknown): value is BotRouteOption {
  if (!value || typeof value !== "object" || !("mode" in value)) return false;
  return platformExact(value, {
    optionId: id, hostLabel: label, workspaceLabel: label,
    ...(value.mode === "continue" && Object.hasOwn(value, "sessionLabel") ? { sessionLabel: label } : {}),
    mode: mode => mode === "new" || mode === "continue", available: flag => typeof flag === "boolean",
  });
}

export function parseBotRouteListResponse(raw: unknown): BotRouteListResponse | null {
  return platformParseData(raw, value => {
    if (!value || typeof value !== "object") return false;
    const more = Object.hasOwn(value, "nextCursor");
    return platformExact(value, {
      ...snapshot, complete: flag => typeof flag === "boolean",
      options: items => Array.isArray(items) && items.length <= BOT_ROUTE_MAX_LIMIT && (!more || items.length > 0)
        && items.every(option) && new Set(items.map(item => item.optionId)).size === items.length,
      ...(more ? { nextCursor: id } : {}),
    }) && utf8(JSON.stringify(value)).length <= BOT_ROUTE_PAGE_BYTES;
  });
}

export function parseBotRouteSelectResponse(raw: unknown): BotRouteSelectResponse | null {
  return platformParseData(raw, value => platformExact(value, { ...snapshot, intentId: id, selectionRef: id }));
}
