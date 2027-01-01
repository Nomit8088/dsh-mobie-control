import { type BotContextV1 } from "./bot-contracts.ts";
export declare const BOT_CAP_TOOL_TRACE = "bot/v1/tool-trace";
export declare const BOT_TOOL_TRACE_MAX_EVENTS = 64;
export declare const BOT_TOOL_TRACE_TTL_MS: number;
/** Also filter legacy progress before it reaches the operation list or a replay buffer. */
export declare function isBotInternalTool(name: unknown): boolean;
declare const labels: readonly ["工作查询", "服务查询", "日历查询", "邮件查询", "文件查询", "网页查询", "电脑查询", "业务查询", "业务操作", "电脑操作"];
export interface BotToolTraceArgs {
    schemaVersion: 1;
    threadId: string;
    turnId: string;
}
export interface BotToolTraceEvent {
    seq: number;
    step: number;
    kind: "add" | "remove" | "read" | "write";
    label: typeof labels[number];
    status?: "ok" | "failed" | "cancelled" | "unknown";
    elapsedMs?: number;
}
export interface BotToolTraceAvailable {
    schemaVersion: 1;
    state: "available";
    modelRequests: number;
    discoveries: number;
    businessCalls: number;
    elapsedMs: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    events: BotToolTraceEvent[];
    truncated: boolean;
}
export type BotToolTraceResult = BotToolTraceAvailable | {
    schemaVersion: 1;
    state: "unavailable";
};
/** Both capability lists and the explicit acceptance are necessary. Old nodes can echo arbitrary names. */
export declare function acceptsBotToolTrace(offered: readonly string[], ctx: BotContextV1): boolean;
export declare function parseBotToolTraceArgs(raw: unknown): BotToolTraceArgs | null;
export declare function parseBotToolTraceResult(raw: unknown): BotToolTraceResult | null;
export declare function isBotToolTraceResult(value: unknown): value is BotToolTraceResult;
export {};
