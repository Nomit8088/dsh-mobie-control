import type { BotSpaceConnectorId } from "@dsh-mobile/protocol";
import type { BotToolMap } from "../capabilities/registry.ts";
import type { BotConnectorStatusItem } from "../connector-status.ts";
import { isSkillAuthorizedForScope, type BotSkillPermissionContext } from "../skills.ts";
import { scopeDenied, type SpaceRoute } from "../space-scope.ts";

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

/** Requirements that are not account connectors and keep their own permission checks. */
const GENERIC_REQUIREMENTS = new Set(["search", "web", "browser", "schedules", "computer"]);

/** Space connector resource that a Skill requirement or connector status ID depends on. */
export function spaceConnectorOf(id: string): BotSpaceConnectorId | "dsh" | undefined {
  if (id === "google") return "google";
  if (id === "github" || id === "feishu" || id === "wecom" || id === "cli") return "cli";
  if (id === "mail" || id === "qq" || id.startsWith("mail:")) return "mail";
  if (id === "mcp" || id.startsWith("mcp:")) return "mcp";
  if (id === "gitlab") return "gitlab";
  if (id === "cteam") return "cteam";
  if (id === "dsh") return "dsh";
  return undefined;
}

export function spaceToolGate(route: SpaceRoute | undefined): SpaceToolGate | undefined {
  if (!route) return undefined;
  const inSpace = Boolean(route.spaceId) && (route.mode === "primary" || route.mode === "temporary");
  const connectors = new Map<string, readonly string[]>();
  const dshHosts = new Set<string>();
  for (const resource of inSpace ? route.resources : []) {
    if (resource.resourceType === "connector") connectors.set(resource.resourceId, resource.actions);
    else if (resource.resourceType === "dsh-host" && resource.actions.includes("dispatch")) dshHosts.add(resource.resourceId);
  }
  // A generic MCP grant covers every configured server. It cannot enforce the library's roots,
  // write mode or revocation, even when the dedicated connection is currently unavailable.
  if (inSpace && route.resources.some(r => r.resourceType === "knowledge-library")) connectors.delete("mcp");
  const read = (connector: BotSpaceConnectorId) => connectors.get(connector)?.includes("read") === true;
  const write = (connector: BotSpaceConnectorId) => read(connector) && connectors.get(connector)?.includes("write") === true;
  const mounts = (connector: BotSpaceConnectorId) => connector === "cli" || connector === "mcp" ? write(connector) : read(connector);
  return {
    spaceId: inSpace ? route.spaceId : null,
    read,
    write,
    mounts,
    dshHosts,
    allows: requirement => {
      if (GENERIC_REQUIREMENTS.has(requirement)) return true;
      const connector = spaceConnectorOf(requirement);
      if (connector === "dsh") return dshHosts.size > 0;
      return connector !== undefined && mounts(connector);
    },
  };
}

/**
 * Current limit for turns routed to a space: account-private Skills (manual and Obsidian-derived)
 * are not offered, because they carry no space assignment yet; managed Skills only when the space
 * binds a DSH host. Returns the extra disabled keys and the narrowed context.
 */
export function spaceSkillScope(
  ctx: BotSkillPermissionContext,
  gate: SpaceToolGate,
  privateSkills: readonly { readonly slug: string; readonly skillId?: string }[],
): { readonly ctx: BotSkillPermissionContext; readonly disabled: readonly string[] } {
  const narrowed = restrictSkillContext(ctx, gate);
  if (gate.spaceId === null) return { ctx: narrowed, disabled: [] };
  return {
    ctx: gate.dshHosts.size > 0 ? narrowed : { ...narrowed, managedSkillSpaceId: undefined },
    disabled: privateSkills.flatMap(skill => (skill.skillId ? [skill.slug, skill.skillId] : [skill.slug])),
  };
}

/** Skill visibility of a routed turn: the original checks plus the space's connector bindings. */
export function restrictSkillContext(ctx: BotSkillPermissionContext, gate: SpaceToolGate): BotSkillPermissionContext {
  return {
    ...ctx,
    isConnectorAuthorized: id => gate.allows(id) && isSkillAuthorizedForScope([id], ctx),
    ...(ctx.managedConnector ? { managedConnector: (id: string) => gate.allows(id) && ctx.managedConnector!(id) } : {}),
  };
}

export function restrictConnectorStatuses<T extends Pick<BotConnectorStatusItem, "id">>(
  items: readonly T[] | undefined,
  gate: SpaceToolGate,
): T[] | undefined {
  return items?.filter(item => gate.allows(item.id));
}

function hostOf(args: unknown): string | undefined {
  return args && typeof args === "object" && typeof (args as { hostId?: unknown }).hostId === "string"
    ? (args as { hostId: string }).hostId : undefined;
}

/**
 * Limits DSH tools to the hosts bound to the space: calls naming another host are refused before
 * the DSH service runs, and `list_hosts` results are filtered to the bound hosts.
 */
export function restrictDshTools(tools: BotToolMap, gate: SpaceToolGate): BotToolMap {
  const out: BotToolMap = {};
  const refusal = { code: "permission/denied", error: "scope/denied: this DSH host is not bound to the current space" };
  for (const [name, tool] of Object.entries(tools)) {
    const wrapped = Object.create(Object.getPrototypeOf(tool)) as typeof tool;
    const original = tool as unknown as {
      execute?: (args: unknown, ctx: unknown) => Promise<unknown>;
      beforeApproval?: (args: unknown) => Promise<unknown>;
    };
    const execute = original.execute?.bind(tool);
    const beforeApproval = original.beforeApproval?.bind(tool);
    Object.assign(wrapped, tool, {
      ...(execute ? {
        execute: async (args: unknown, ctx: unknown) => {
          const hostId = hostOf(args);
          if (hostId !== undefined && !gate.dshHosts.has(hostId)) throw scopeDenied(refusal.error);
          const result = await execute(args, ctx);
          const hosts = (result as { hosts?: unknown } | null)?.hosts;
          if ((args as { action?: unknown } | null)?.action === "list_hosts" && Array.isArray(hosts)) {
            return { ...(result as object), hosts: hosts.filter(host => gate.dshHosts.has(hostOf(host) ?? "")) };
          }
          return result;
        },
      } : {}),
      ...(beforeApproval ? {
        beforeApproval: async (args: unknown) => {
          const hostId = hostOf(args);
          if (hostId !== undefined && !gate.dshHosts.has(hostId)) return { proceed: false as const, output: refusal };
          return beforeApproval(args);
        },
      } : {}),
    });
    out[name] = wrapped;
  }
  return out;
}
