import { type BotAccountPermissions } from "@dsh-mobile/protocol";
import type { BotAppConnector } from "./app-connection-store.ts";
import type { BotAdmissionController, BotAuthenticatedSession } from "./admission.ts";
import type { BotConnectorActor } from "./google-connections.ts";
export interface AppConnectorAccess extends BotConnectorActor {
    readonly permissions: () => BotAccountPermissions;
    readonly negotiated?: readonly BotAppConnector[];
}
export declare function appConnectorAccessForSession(admission: BotAdmissionController, session: BotAuthenticatedSession): AppConnectorAccess;
export declare function appConnectorAccessForSchedule(admission: BotAdmissionController, nodeId: string, botId: string, accountId: string): AppConnectorAccess | undefined;
