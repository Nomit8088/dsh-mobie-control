import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BotError, } from "@dsh-mobile/protocol";
import { createReadPublicUrlTool, createWebSearchTool } from "./search.js";
const FORBIDDEN_CAPABILITY_PACKS = new Set([
    "host-script",
    "shell",
    "exec",
    "terminal",
    "host-fs",
    "local-shell",
]);
const FORBIDDEN_TOOL_NAME_RE = /(?:^|[_.:-])(shell|bash|sh|zsh|cmd|powershell|pwsh|exec|execfile|spawn|terminal|pty|eval|evaluate|host[_-]?script|run[_-]?command|run[_-]?script|system[_-]?command|child[_-]?process)(?:$|[_.:-])/i;
/**
 * Evaluates whether a capability pack is allowed and implemented in the current runtime.
 * - `core`, `search`: supported in M1
 * - `browser`: reserved for M2 (explicitly unavailable unless M2 factory attached)
 * - `media-openfilm`: reserved for M5
 * - `host-script` / shell: permanently forbidden
 */
export function checkCapabilityPackSupport(pack, options = {}) {
    if (FORBIDDEN_CAPABILITY_PACKS.has(pack)) {
        return {
            supported: false,
            code: "capability/forbidden",
            reason: `capability pack "${pack}" is permanently forbidden in bot-runtime`,
        };
    }
    if (pack === "core" || pack === "search") {
        return { supported: true };
    }
    if (pack === "browser") {
        if (options.hasBrowserProvider)
            return { supported: true };
        return {
            supported: false,
            code: "capability/unavailable",
            reason: "browser capability pack is reserved for M2 integration",
        };
    }
    if (pack === "media-openfilm") {
        return {
            supported: false,
            code: "capability/unavailable",
            reason: "media-openfilm capability pack is reserved for M5 integration",
        };
    }
    return {
        supported: false,
        code: "capability/unavailable",
        reason: `unknown capability pack "${pack}"`,
    };
}
/**
 * Hard security invariant: bot-runtime MUST NEVER register any Shell, script,
 * or arbitrary command execution tool regardless of configuration or plugins.
 */
export function assertNoForbiddenTools(tools) {
    for (const [name, tool] of Object.entries(tools)) {
        const id = typeof tool?.id === "string" ? tool.id : name;
        if (FORBIDDEN_TOOL_NAME_RE.test(name) || FORBIDDEN_TOOL_NAME_RE.test(id)) {
            throw new BotError("capability/forbidden", `forbidden shell/script tool registration blocked: "${name}" (id="${id}")`);
        }
    }
}
/**
 * Self-developed whitelisted schedule management tools for the `core` capability pack.
 * All mutating tools enforce `requireApproval: true` so every conversational schedule
 * creation/update/pause/deletion goes through a strongly bound user confirmation card.
 */
export function createCoreScheduleTools(scope, scheduleOps) {
    return {
        bot_schedule_list: createTool({
            id: "bot_schedule_list",
            description: "List the current user's personal schedules for this bot.",
            inputSchema: z.object({}),
            requireApproval: false,
            execute: async () => {
                const items = await scheduleOps.listSchedules(scope);
                return { schedules: items };
            },
        }),
        bot_schedule_create: createTool({
            id: "bot_schedule_create",
            description: "Create a personal schedule with confirmation. Use exactly one of delaySeconds (60–31536000 for one-off relative reminders), runAt (Unix ms), or cron (recurring).",
            inputSchema: z.object({
                name: z.string().min(1).max(128).optional(),
                prompt: z.string().min(1).max(8_000),
                cron: z.string().regex(/\S/).max(128).optional(),
                delaySeconds: z.number().int().min(60).max(31_536_000).optional(),
                runAt: z.number().int().positive().optional(),
                endAt: z.number().int().positive().optional(),
                timezone: z.string().min(1).max(100).optional(),
            }).refine(({ cron, runAt, delaySeconds }) => [cron, runAt, delaySeconds].filter(v => v !== undefined).length === 1, "Supply exactly one of cron, runAt or delaySeconds"),
            requireApproval: true,
            execute: async (inputData, context) => {
                const runAt = scheduleOps.consumeCreateApproval?.(context?.agent?.toolCallId, inputData);
                const { delaySeconds, ...spec } = inputData;
                if (delaySeconds !== undefined && runAt === undefined)
                    throw new BotError("permission/denied");
                const created = await scheduleOps.createSchedule(scope, runAt === undefined ? spec : { ...spec, runAt });
                return { schedule: created };
            },
        }),
        bot_schedule_update: createTool({
            id: "bot_schedule_update",
            description: "Update one of the current user's personal schedules. Requires explicit user confirmation.",
            inputSchema: z.object({
                scheduleId: z.string().min(1).max(128),
                name: z.string().min(1).max(128).optional(),
                prompt: z.string().min(1).max(8_000).optional(),
                cron: z.string().min(1).max(128).optional(),
                runAt: z.number().int().positive().optional(),
                timezone: z.string().min(1).max(100).optional(),
                status: z.enum(["active", "paused"]).optional(),
            }),
            requireApproval: true,
            execute: async (inputData) => {
                const { scheduleId, ...patch } = inputData;
                const updated = await scheduleOps.updateSchedule(scope, scheduleId, patch);
                return { schedule: updated };
            },
        }),
        bot_schedule_pause: createTool({
            id: "bot_schedule_pause",
            description: "Pause one of the current user's active schedules. Requires explicit user confirmation.",
            inputSchema: z.object({
                scheduleId: z.string().min(1).max(128),
            }),
            requireApproval: true,
            execute: async (inputData) => {
                await scheduleOps.pauseSchedule(scope, inputData.scheduleId);
                return { scheduleId: inputData.scheduleId, status: "paused" };
            },
        }),
        bot_schedule_delete: createTool({
            id: "bot_schedule_delete",
            description: "Delete one of the current user's schedules permanently. Requires explicit user confirmation.",
            inputSchema: z.object({
                scheduleId: z.string().min(1).max(128),
            }),
            requireApproval: true,
            execute: async (inputData) => {
                await scheduleOps.deleteSchedule(scope, inputData.scheduleId);
                return { scheduleId: inputData.scheduleId, deleted: true };
            },
        }),
    };
}
/**
 * Assembles the whitelisted Mastra tool map for a given `BotActorScope.capabilityPacks`.
 */
export function assembleBotTools(options) {
    const packs = options.scope.capabilityPacks;
    const permissions = options.scope.permissions;
    const tools = {};
    for (const pack of packs) {
        const status = checkCapabilityPackSupport(pack, {
            hasBrowserProvider: Boolean(options.browserToolsProvider),
        });
        if (!status.supported) {
            if (status.code === "capability/forbidden") {
                throw new BotError("capability/forbidden", status.reason);
            }
            if (options.strictUnsupportedPacks) {
                throw new BotError(status.code, status.reason);
            }
            continue;
        }
        if (pack === "core" && options.scheduleOps && permissions.schedules) {
            Object.assign(tools, createCoreScheduleTools(options.scope, options.scheduleOps));
        }
        if (pack === "search" && options.search && permissions.search) {
            const { backend, fetchReader, defaultMaxResults, maxResultBytes, timeoutMs, maxDailySearches, now } = options.search;
            const toolOptions = {
                scope: options.scope, ledger: options.ledger, signal: options.signal, maxResultBytes, timeoutMs, maxDailySearches, now,
                structuredErrors: true,
            };
            if (backend)
                tools.bot_web_search = createWebSearchTool({ ...toolOptions, backend, defaultMaxResults });
            if (fetchReader)
                tools.bot_read_public_url = createReadPublicUrlTool({ ...toolOptions, fetchReader });
        }
        if (pack === "browser" && options.browserToolsProvider && permissions.browser) {
            Object.assign(tools, options.browserToolsProvider(options.scope, { signal: options.signal }));
        }
    }
    if (options.extraTools) {
        Object.assign(tools, options.extraTools);
    }
    assertNoForbiddenTools(tools);
    return tools;
}
