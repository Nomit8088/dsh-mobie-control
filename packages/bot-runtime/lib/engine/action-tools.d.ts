import { type TurnIntent } from "./turn-intent.ts";
type Tools = Record<string, any>;
export declare class ActionTools {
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
