import { type BotAccountPermissions } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { BotCliConnections } from "./cli-connections.ts";
import type { ConnectorScene } from "./connector-access.ts";
import type { BotGoogleConnections } from "./google-connections.ts";
import type { BotMailConnections } from "./mail-connections.ts";
import type { BotMcpConnections } from "./mcp-connections.ts";
export type BotConnectorLiveState = "connected" | "disabled_for_bot" | "restricted" | "available_unconnected";
export interface BotConnectorStatusItem {
    readonly id: string;
    readonly label: string;
    readonly status: BotConnectorLiveState;
    /** Safe, non-secret capability detail (e.g. enabled service names). Never tokens/credentials. */
    readonly detail?: string;
}
export interface BotConnectorStatusContext {
    readonly session: BotSessionActor;
    readonly livePermissions: BotAccountPermissions;
    readonly scene?: ConnectorScene;
}
/**
 * Reserved Phase 2 extension hook: external connectors (e.g. Obsidian Vault, NAS,
 * enterprise connectors) register a status provider so Layer 4 of the System Prompt
 * automatically reflects live connection state without leaking unauthorized connectors.
 */
export type BotConnectorStatusProvider = (ctx: BotConnectorStatusContext) => readonly BotConnectorStatusItem[] | Promise<readonly BotConnectorStatusItem[]>;
export interface BuiltinConnectorStatusDeps {
    readonly google?: BotGoogleConnections;
    readonly cli?: BotCliConnections;
    readonly mail?: BotMailConnections;
    readonly mcp?: BotMcpConnections;
}
/**
 * Collects sanitized real-time connector availability for Layer 4 of the System Prompt.
 * Strict security invariant: returns empty when `livePermissions.connectors !== true`,
 * and NEVER leaks unconfigured or unauthorized connectors.
 */
export declare class BotConnectorStatusRegistry {
    #private;
    constructor(deps?: BuiltinConnectorStatusDeps);
    registerProvider(provider: BotConnectorStatusProvider): void;
    registerDshProvider(provider: BotConnectorStatusProvider): void;
    collect(ctx: BotConnectorStatusContext): Promise<readonly BotConnectorStatusItem[]>;
    private collectBuiltin;
}
