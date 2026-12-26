export declare const BOT_CAP_ROUTE_OPTIONS: "bot/v1/route-options";
export declare const BOT_ROUTE_RPC_METHODS: readonly ["bot/route/current", "bot/route/list", "bot/route/select"];
export type BotRouteRpcMethod = (typeof BOT_ROUTE_RPC_METHODS)[number];
export declare const BOT_ROUTE_DEFAULT_LIMIT = 20;
export declare const BOT_ROUTE_MAX_LIMIT = 50;
export declare const BOT_ROUTE_PAGE_BYTES: number;
export declare const BOT_ROUTE_LABEL_MAX = 512;
export declare function isBotRouteRpcMethod(method: unknown): method is BotRouteRpcMethod;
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
export type BotRouteCurrentResponse = (RouteSnapshot & {
    readonly intentId: string;
}) | Record<string, never>;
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
export declare function parseBotRouteRpcArgs<M extends BotRouteRpcMethod>(method: M, raw: unknown): BotRouteRpcArgsMap[M] | null;
export declare function parseBotRouteCurrentResponse(raw: unknown): BotRouteCurrentResponse | null;
export declare function parseBotRouteListResponse(raw: unknown): BotRouteListResponse | null;
export declare function parseBotRouteSelectResponse(raw: unknown): BotRouteSelectResponse | null;
export {};
