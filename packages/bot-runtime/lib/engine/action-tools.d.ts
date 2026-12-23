import { type ReplyIssue } from "../reply-action-read.ts";
import { type TurnIntent } from "./turn-intent.ts";
type Tools = Record<string, any>;
export declare class ActionTools {
    /** Observe only a real projected connector call for the exact target bound from the original request. */
    observeIssue(tools: Tools, target: ReplyIssue, verify: (result: unknown) => Promise<void>): boolean;
    private readonly hints;
    private readonly computerHints;
    clear(nodeId: string, accountId: string, botId: string): void;
    private takeComputerHint;
    private recordComputerHint;
    project(tools: Tools, text: string, scope: string, dynamic: boolean, discoveryQuery?: string, allowedHosts?: ReadonlySet<string>): {
        tools: {
            [k: string]: any;
        };
        needsDiscovery: boolean;
        intent: TurnIntent;
    };
}
export {};
