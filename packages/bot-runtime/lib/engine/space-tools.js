import { isSkillAuthorizedForScope } from "../skills.js";
import { scopeDenied } from "../space-scope.js";
/** Requirements that are not account connectors and keep their own permission checks. */
const GENERIC_REQUIREMENTS = new Set(["search", "web", "browser", "schedules", "computer"]);
/** Space connector resource that a Skill requirement or connector status ID depends on. */
export function spaceConnectorOf(id) {
    if (id === "google")
        return "google";
    if (id === "github" || id === "feishu" || id === "wecom" || id === "cli")
        return "cli";
    if (id === "mail" || id === "qq" || id.startsWith("mail:"))
        return "mail";
    if (id === "mcp" || id.startsWith("mcp:"))
        return "mcp";
    if (id === "gitlab")
        return "gitlab";
    if (id === "cteam")
        return "cteam";
    if (id === "dsh")
        return "dsh";
    return undefined;
}
export function spaceToolGate(route) {
    if (!route)
        return undefined;
    const inSpace = Boolean(route.spaceId) && (route.mode === "primary" || route.mode === "temporary");
    const connectors = new Map();
    const dshHosts = new Set();
    for (const resource of inSpace ? route.resources : []) {
        if (resource.resourceType === "connector")
            connectors.set(resource.resourceId, resource.actions);
        else if (resource.resourceType === "dsh-host" && resource.actions.includes("dispatch"))
            dshHosts.add(resource.resourceId);
    }
    // A generic MCP grant covers every configured server. It cannot enforce the library's roots,
    // write mode or revocation, even when the dedicated connection is currently unavailable.
    if (inSpace && route.resources.some(r => r.resourceType === "knowledge-library"))
        connectors.delete("mcp");
    const read = (connector) => connectors.get(connector)?.includes("read") === true;
    const write = (connector) => read(connector) && connectors.get(connector)?.includes("write") === true;
    const mounts = (connector) => connector === "cli" || connector === "mcp" ? write(connector) : read(connector);
    return {
        spaceId: inSpace ? route.spaceId : null,
        read,
        write,
        mounts,
        dshHosts,
        allows: requirement => {
            if (GENERIC_REQUIREMENTS.has(requirement))
                return true;
            const connector = spaceConnectorOf(requirement);
            if (connector === "dsh")
                return dshHosts.size > 0;
            return connector !== undefined && mounts(connector);
        },
    };
}
/**
 * Current limit for turns routed to a space: account-private Skills (manual and Obsidian-derived)
 * are not offered, because they carry no space assignment yet; managed Skills only when the space
 * binds a DSH host. Returns the extra disabled keys and the narrowed context.
 */
export function spaceSkillScope(ctx, gate, privateSkills) {
    const narrowed = restrictSkillContext(ctx, gate);
    if (gate.spaceId === null)
        return { ctx: narrowed, disabled: [] };
    return {
        ctx: gate.dshHosts.size > 0 ? narrowed : { ...narrowed, managedSkillSpaceId: undefined },
        disabled: privateSkills.flatMap(skill => (skill.skillId ? [skill.slug, skill.skillId] : [skill.slug])),
    };
}
/** Skill visibility of a routed turn: the original checks plus the space's connector bindings. */
export function restrictSkillContext(ctx, gate) {
    return {
        ...ctx,
        isConnectorAuthorized: id => gate.allows(id) && isSkillAuthorizedForScope([id], ctx),
        ...(ctx.managedConnector ? { managedConnector: (id) => gate.allows(id) && ctx.managedConnector(id) } : {}),
    };
}
export function restrictConnectorStatuses(items, gate) {
    return items?.filter(item => gate.allows(item.id));
}
function hostOf(args) {
    return args && typeof args === "object" && typeof args.hostId === "string"
        ? args.hostId : undefined;
}
/**
 * Limits DSH tools to the hosts bound to the space: calls naming another host are refused before
 * the DSH service runs, and `list_hosts` results are filtered to the bound hosts.
 */
export function restrictDshTools(tools, gate) {
    const out = {};
    const refusal = { code: "permission/denied", error: "scope/denied: this DSH host is not bound to the current space" };
    for (const [name, tool] of Object.entries(tools)) {
        const wrapped = Object.create(Object.getPrototypeOf(tool));
        const original = tool;
        const execute = original.execute?.bind(tool);
        const beforeApproval = original.beforeApproval?.bind(tool);
        Object.assign(wrapped, tool, {
            ...(execute ? {
                execute: async (args, ctx) => {
                    const hostId = hostOf(args);
                    if (hostId !== undefined && !gate.dshHosts.has(hostId))
                        throw scopeDenied(refusal.error);
                    const result = await execute(args, ctx);
                    const hosts = result?.hosts;
                    if (args?.action === "list_hosts" && Array.isArray(hosts)) {
                        return { ...result, hosts: hosts.filter(host => gate.dshHosts.has(hostOf(host) ?? "")) };
                    }
                    return result;
                },
            } : {}),
            ...(beforeApproval ? {
                beforeApproval: async (args) => {
                    const hostId = hostOf(args);
                    if (hostId !== undefined && !gate.dshHosts.has(hostId))
                        return { proceed: false, output: refusal };
                    return beforeApproval(args);
                },
            } : {}),
        });
        out[name] = wrapped;
    }
    return out;
}
