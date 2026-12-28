import type { BotAppConnections } from "../app-connections.ts";
import { createAppConnectorTools } from "../capabilities/app-connections.ts";
import type { BotToolMap } from "../capabilities/registry.ts";
import { createGoogleConnectionTool } from "../capabilities/search.ts";
import type { SpaceToolGate } from "./space-tools.ts";
import type { BotSendTurnInput } from "./types.ts";
type ConnectorOptions = Pick<BotSendTurnInput, "google" | "cli" | "mail" | "assertAccess"> & Omit<Parameters<typeof createGoogleConnectionTool>[0], "google" | "readOnlyOnly"> & {
    readonly actor?: BotSendTurnInput["appConnectorActor"];
    readonly connectors?: BotAppConnections;
    readonly consumeApproval?: Parameters<typeof createAppConnectorTools>[0]["consumeApproval"];
    readonly unattended: boolean;
    readonly isGroup?: boolean;
    readonly privateApproval?: boolean;
    readonly gate?: SpaceToolGate;
};
/** Build only from session-bound grants. Presentation hints never confer access. */
export declare function createConnectorTools(params: ConnectorOptions): BotToolMap;
export {};
