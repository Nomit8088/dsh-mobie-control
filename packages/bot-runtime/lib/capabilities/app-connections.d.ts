import type { SpaceToolGate } from "../engine/space-tools.ts";
import type { AppConnectorAccess } from "../app-connector-access.ts";
import type { BotAppConnections } from "../app-connections.ts";
import type { BotToolMap } from "./registry.ts";
export declare function createAppConnectorTools(options: {
    readonly connectors: BotAppConnections;
    readonly actor: AppConnectorAccess;
    readonly unattended: boolean;
    readonly signal: AbortSignal;
    readonly gate?: SpaceToolGate;
    readonly consumeApproval?: (toolName: string, callId: string | undefined, args: unknown) => void;
}): BotToolMap;
