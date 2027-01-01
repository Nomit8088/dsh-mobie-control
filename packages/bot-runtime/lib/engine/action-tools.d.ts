import { type ReplyIssue } from "../reply-action-read.ts";
import { type TurnIntent } from "./turn-intent.ts";
type Tools = Record<string, any>;
type RouteContext = {
    pendingDispatchContext?: string;
    dispatchContextSummary?: string;
    mcpServerId?: string;
    handoff?: boolean;
    scoped?: boolean;
    allowTool?: (name: string) => boolean;
};
export declare class ActionTools {
    /** Observe only a real projected connector call for the exact target bound from the original request. */
    observeIssue(tools: Tools, target: ReplyIssue, verify: (result: unknown) => Promise<void>): boolean;
    private readonly hints;
    private readonly computerHints;
    private readonly domains;
    clear(nodeId: string, accountId: string, botId: string): void;
    private recent;
    preload(scope: string, text: string): {
        web: boolean;
        mcpServerId?: string;
    };
    rememberMcp(scope: string, serverId: string): void;
    private storeDomains;
    private projectDomains;
    private takeComputerHint;
    private recordComputerHint;
    project(tools: Tools, text: string, scope: string, dynamic: boolean, discoveryQuery?: string, allowedHosts?: ReadonlySet<string>, context?: RouteContext): {
        tools: {
            [k: string]: any;
        };
        needsDiscovery: boolean;
        intent: TurnIntent;
    } & {
        stickyDomains: string[];
        coldSmalltalkZeroTools: boolean;
    };
}
export {};
