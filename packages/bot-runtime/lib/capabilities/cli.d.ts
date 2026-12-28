import type { ConnectorExecutionSnapshot } from "../connector-access.ts";
import type { CliExecResult } from "../cli-connections.ts";
import type { BotActorScope } from "../types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
import type { ConnectorPreparedApproval } from "./google-writes.ts";
import type { BotToolMap } from "./registry.ts";
export interface GitHubWriteAdapter {
    readonly allowedActions: readonly ("create_issue" | "comment_issue" | "create_pr" | "comment_pr")[];
    readonly resolveSnapshot: (action: "create_issue" | "comment_issue" | "create_pr" | "comment_pr", repo: string) => ConnectorExecutionSnapshot;
    readonly executeWrite: (args: readonly string[], options: {
        readonly signal: AbortSignal;
        readonly approvedSnapshot: ConnectorExecutionSnapshot;
        readonly beforeOutbound: () => void;
    }) => Promise<CliExecResult>;
}
export interface FeishuWriteAdapter {
    readonly allowedCalendarActions: readonly ("create_event")[];
    readonly allowedImActions: readonly ("send")[];
    readonly resolveSnapshot: (service: "calendar" | "im", action: string) => ConnectorExecutionSnapshot;
    readonly executeWrite: (args: readonly string[], options: {
        readonly signal: AbortSignal;
        readonly approvedSnapshot: ConnectorExecutionSnapshot;
        readonly beforeOutbound: () => void;
    }) => Promise<CliExecResult>;
}
export declare function createCliConnectorTools(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly cli: NonNullable<BotSendTurnInput["cli"]>;
    readonly signal: AbortSignal;
    readonly now: () => number;
}): BotToolMap;
export declare function createGitHubWriteTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly githubWrite: GitHubWriteAdapter;
}): (import("@mastra/core/tools").Tool<Record<string, unknown>, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_github_write", unknown> & {
    prepareConnectorApproval: (rawArgs: unknown, toolCallId?: string) => Promise<ConnectorPreparedApproval>;
}) | null;
export declare function createFeishuWriteTool(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly feishuWrite: FeishuWriteAdapter;
}): (import("@mastra/core/tools").Tool<Record<string, unknown>, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_feishu_write", unknown> & {
    prepareConnectorApproval: (rawArgs: unknown, toolCallId?: string) => Promise<ConnectorPreparedApproval>;
}) | null;
