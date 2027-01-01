import type { BotToolMap } from "../capabilities/registry.ts";
import type { LoadedUserMcpTools, UserMcpServerSummary } from "../mcp-connections.ts";
import type { BotSendTurnInput } from "./types.ts";
import type { ActionTools } from "./action-tools.ts";
export declare function mcpReadRequest(text: string): boolean;
export declare function selectWriteServer(servers: readonly UserMcpServerSummary[], text: string): UserMcpServerSummary | undefined;
/** A server match only narrows the source. Apply the same local contract on
 * initial load, static fallback and reload, always using the original request. */
export declare function projectMcp(loaded: LoadedUserMcpTools, text: string, ids: readonly string[], discovery: boolean, stickyRead?: boolean): {
    tools: BotToolMap;
    serverIds: string[];
    actions?: Readonly<Record<string, {
        readonly serverId: string;
        readonly kind: "read" | "write";
        readonly command?: string;
    }>>;
    toolServerIds?: Readonly<Record<string, string>>;
    disconnect(): Promise<void>;
};
export declare function readSources(servers: readonly UserMcpServerSummary[], text: string): {
    candidates: never[];
    named: boolean;
    selected?: undefined;
} | {
    candidates: UserMcpServerSummary[];
    named: boolean;
    selected: UserMcpServerSummary | undefined;
};
type Dependencies = {
    google?: Pick<NonNullable<BotSendTurnInput["google"]>, "services">;
    mail?: Pick<NonNullable<BotSendTurnInput["mail"]>, "providers">;
};
export declare function dependencyMounted(id: string, tools: BotToolMap, input: Dependencies, servers: readonly UserMcpServerSummary[]): boolean;
/** The index is local. Only the next step can load the chosen service. */
export declare function discovery(actions: ActionTools, candidates: BotToolMap, input: BotSendTurnInput, scope: string, servers: readonly UserMcpServerSummary[], check: () => void, hosts: ReadonlySet<string>, onDiscover?: () => void): {
    tool: import("@mastra/core/tools").Tool<{
        query: string;
    }, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_discover_capabilities", unknown>;
    take(): {
        tools: BotToolMap;
        server?: UserMcpServerSummary;
    } | undefined;
};
export declare function stableTools(tools: BotToolMap): BotToolMap;
/** Wrap beforeApproval as well as execute: resolving a target may itself contact a host. */
export declare function guardTools(tools: BotToolMap, check: () => void, allow?: (id: string, args?: unknown) => boolean, onExecuted?: (name: string, result: unknown) => void): BotToolMap;
export {};
