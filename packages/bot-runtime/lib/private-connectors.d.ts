import type { ConnectorAccessService } from "./connector-access.ts";
import type { BotConnectorActor, BotGoogleConnections } from "./google-connections.ts";
import type { BotMailConnections } from "./mail-connections.ts";
import type { ConnectorWriteCardBinding } from "./capabilities/google-writes.ts";
export interface PrivateConnectorReconcileDeps {
    readonly connectorAccess?: ConnectorAccessService;
    readonly google?: BotGoogleConnections;
    readonly mail?: BotMailConnections;
}
export type ConnectorReconcileOutcome = "succeeded" | "unknown" | "revoked";
export declare function parseConnectorWriteBinding(raw: string | undefined): ConnectorWriteCardBinding | null;
export declare function canSeeConnectorWriteCard(connectorAccess: ConnectorAccessService | undefined, actor: BotConnectorActor, rawBinding: string | undefined): boolean;
/**
 * Pure-read reconciliation for `unknown` connector write executions.
 * - Never auto-resends any write.
 * - Checks original authorization snapshot first; if revoked, makes zero upstream calls.
 * - For Calendar delete_event: 404 alone NEVER confirms success (remains `unknown`).
 */
export declare function reconcileConnectorWrite(deps: PrivateConnectorReconcileDeps, actor: BotConnectorActor, binding: ConnectorWriteCardBinding, assertAccess: () => void, signal: AbortSignal): Promise<ConnectorReconcileOutcome>;
