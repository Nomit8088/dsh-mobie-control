import { oneOf } from "./bot-contracts.js";
import { bool, ID_TOKEN_RE, literal, positiveInt } from "./bot-fields.js";
import { BOT_CAP_PRIVATE_RECORDS } from "./bot-private.js";
import { BOT_CAP_THREADS, isBotThreadsContext, isOwnedBotThreadId } from "./bot-threads.js";
import { isBotWorkThread } from "./bot-work.js";
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_TOOL_TRACE = "bot/v1/tool-trace";
export const BOT_TOOL_TRACE_MAX_EVENTS = 64;
export const BOT_TOOL_TRACE_TTL_MS = 30 * 60_000;
/** Also filter legacy progress before it reaches the operation list or a replay buffer. */
export function isBotInternalTool(name) {
    return name === "bot_discover_capabilities" || name === "bot_thread_suggest_new";
}
const labels = ["工作查询", "服务查询", "日历查询", "邮件查询", "文件查询", "网页查询", "电脑查询", "业务查询", "业务操作", "电脑操作"];
/** Both capability lists and the explicit acceptance are necessary. Old nodes can echo arbitrary names. */
export function acceptsBotToolTrace(offered, ctx) {
    return ctx.toolTrace === true && ctx.privateRecords === true && isBotThreadsContext(ctx.threadsSummary)
        && !ctx.managedSkillSpaceId && [ctx.threadId, ctx.threadsSummary.activeThreadId].every(id => isBotWorkThread(id) && isOwnedBotThreadId(id, ctx.botId, ctx.accountId))
        && [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_TOOL_TRACE].every(cap => offered.includes(cap) && ctx.negotiatedCaps.includes(cap));
}
const version = { schemaVersion: literal(1) };
export function parseBotToolTraceArgs(raw) {
    return platformParseData(raw, value => platformExact(value, {
        ...version, threadId: isBotWorkThread, turnId: v => typeof v === "string" && ID_TOKEN_RE.test(v),
    }));
}
const optionalCount = (value, key) => Object.hasOwn(value, key) ? { [key]: platformInteger } : {};
export function parseBotToolTraceResult(raw) {
    return platformParseData(raw, value => {
        if (!value || typeof value !== "object" || !("state" in value))
            return false;
        if (value.state === "unavailable")
            return platformExact(value, { ...version, state: literal("unavailable") });
        let calls = 0, last = 0;
        return platformExact(value, {
            ...version, state: literal("available"), modelRequests: platformInteger, discoveries: platformInteger,
            businessCalls: platformInteger, elapsedMs: platformInteger, truncated: bool,
            ...optionalCount(value, "inputTokens"), ...optionalCount(value, "outputTokens"), ...optionalCount(value, "cachedInputTokens"),
            events: events => Array.isArray(events) && events.length <= BOT_TOOL_TRACE_MAX_EVENTS && events.every(event => {
                if (!event || typeof event !== "object" || !positiveInt(event.seq) || event.seq <= last)
                    return false;
                last = event.seq;
                const business = event.kind === "read" || event.kind === "write";
                if (business)
                    calls++;
                return platformExact(event, {
                    seq: positiveInt, step: positiveInt, kind: oneOf(["add", "remove", "read", "write"]), label: oneOf(labels),
                    ...(business && { status: oneOf(["ok", "failed", "cancelled", "unknown"]) }), ...optionalCount(event, "elapsedMs"),
                });
            }),
        }) && "businessCalls" in value && typeof value.businessCalls === "number" && calls <= value.businessCalls
            && (calls === value.businessCalls || ("truncated" in value && value.truncated === true));
    });
}
export function isBotToolTraceResult(value) {
    return parseBotToolTraceResult(value) !== null;
}
