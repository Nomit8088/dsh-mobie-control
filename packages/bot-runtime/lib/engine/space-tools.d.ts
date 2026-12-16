import type { BotSpaceConnectorId } from "@dsh-mobile/protocol";
import type { BotToolMap } from "../capabilities/registry.ts";
import type { BotConnectorStatusItem } from "../connector-status.ts";
import { type BotSkillPermissionContext } from "../skills.ts";
import { type SpaceRoute } from "../space-scope.ts";
/**
 * P7 tool gate of a space-routed turn (a session that negotiated `bot/v1/spaces`). In a space,
 * account-level connectors (Google, mail, CLI, MCP, GitLab, CTeam) and DSH hosts are mounted only
 * when the space's signed policy binds them; the legacy single-account Obsidian connector is never
 * mounted (P6 knowledge libraries replace it). Unassigned and legacy topics of such a session get an
 * empty gate: general capabilities only. Turns of clients without spaces are not gated.
 */
export interface SpaceToolGate {
    /** Routed space, or `null` for an unassigned or legacy topic (general capabilities only). */
    readonly spaceId: string | null;
    /** The space binds `connector` with `read`. */
    read(connector: BotSpaceConnectorId): boolean;
    /** The space binds `connector` with `write`. */
    write(connector: BotSpaceConnectorId): boolean;
    /**
     * Whether the connector's tools may be mounted at all. CLI and user MCP tools have no read-only
     * mode, so they need both `read` and `write`; the rest need `read`.
     */
    mounts(connector: BotSpaceConnectorId): boolean;
    /** DSH hosts bound to the space (`dsh-host` resources). */
    readonly dshHosts: ReadonlySet<string>;
    /** Whether a Skill `requiredConnectors` entry or a connector status ID is usable in this space. */
    allows(requirement: string): boolean;
}
/** Space connector resource that a Skill requirement or connector status ID depends on. */
export declare function spaceConnectorOf(id: string): BotSpaceConnectorId | "dsh" | undefined;
export declare function spaceToolGate(route: SpaceRoute | undefined): SpaceToolGate | undefined;
/**
 * Current limit for turns routed to a space: account-private Skills (manual and Obsidian-derived)
 * are not offered, because they carry no space assignment yet; managed Skills only when the space
 * binds a DSH host. Returns the extra disabled keys and the narrowed context.
 */
export declare function spaceSkillScope(ctx: BotSkillPermissionContext, gate: SpaceToolGate, privateSkills: readonly {
    readonly slug: string;
    readonly skillId?: string;
}[]): {
    readonly ctx: BotSkillPermissionContext;
    readonly disabled: readonly string[];
};
/** Skill visibility of a routed turn: the original checks plus the space's connector bindings. */
export declare function restrictSkillContext(ctx: BotSkillPermissionContext, gate: SpaceToolGate): BotSkillPermissionContext;
export declare function restrictConnectorStatuses<T extends Pick<BotConnectorStatusItem, "id">>(items: readonly T[] | undefined, gate: SpaceToolGate): T[] | undefined;
/**
 * Limits DSH tools to the hosts bound to the space: calls naming another host are refused before
 * the DSH service runs, and `list_hosts` results are filtered to the bound hosts.
 */
export declare function restrictDshTools(tools: BotToolMap, gate: SpaceToolGate): BotToolMap;
