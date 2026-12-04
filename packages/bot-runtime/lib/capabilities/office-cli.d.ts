import type { BotActorScope } from "../types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
export declare function createOfficeCliTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly officeCli: NonNullable<BotSendTurnInput["officeCli"]>;
    readonly timeoutMs?: number;
    readonly maxResultBytes?: number;
    readonly signal: AbortSignal;
    readonly now: () => number;
}): import("@mastra/core/tools").Tool<{
    connector: "feishu" | "wecom";
    service: "calendar" | "docs" | "doc";
    query?: string | undefined;
}, {
    status: "ok" | "unavailable";
    items: {
        title: string;
        excerpt: string;
        url?: string | undefined;
    }[];
    truncated: boolean;
}, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_office_cli_read", unknown>;
