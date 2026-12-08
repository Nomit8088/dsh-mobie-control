import { BOT_CLI_CONNECTORS, BOT_MAIL_PROVIDERS, } from "@dsh-mobile/protocol";
const CLI_LABELS = {
    github: "GitHub CLI",
    feishu: "飞书 (Feishu/Lark)",
    wecom: "企业微信 (WeCom)",
};
const MAIL_LABELS = {
    qq: "QQ 邮箱",
};
/**
 * Collects sanitized real-time connector availability for Layer 4 of the System Prompt.
 * Strict security invariant: returns empty when `livePermissions.connectors !== true`,
 * and NEVER leaks unconfigured or unauthorized connectors.
 */
export class BotConnectorStatusRegistry {
    #providers = [];
    #dshProvider;
    constructor(deps) {
        if (deps) {
            this.registerProvider(ctx => this.collectBuiltin(deps, ctx));
        }
    }
    registerProvider(provider) {
        this.#providers.push(provider);
    }
    registerDshProvider(provider) {
        this.#dshProvider = provider;
    }
    async collect(ctx) {
        const items = [];
        if (this.#dshProvider && ctx.session.context.dshDispatch === true && ctx.livePermissions.dshDispatch === true) {
            items.push(...await Promise.resolve().then(() => this.#dshProvider(ctx)).catch(() => []));
        }
        if (!ctx.session.scope.permissions.connectors || !ctx.livePermissions.connectors)
            return items;
        const seenIds = new Set(["dsh"]);
        for (const provider of this.#providers) {
            const batch = await Promise.resolve(provider(ctx)).catch(() => []);
            for (const item of batch) {
                if (!item.id || seenIds.has(item.id))
                    continue;
                if ((item.id === "cteam" || item.id.startsWith("cteam:")) &&
                    (ctx.session.scope.permissions.enterpriseConnectors !== true || ctx.livePermissions.enterpriseConnectors !== true))
                    continue;
                seenIds.add(item.id);
                items.push(item);
            }
        }
        return items;
    }
    async collectBuiltin(deps, ctx) {
        const out = [];
        const { session } = ctx;
        // 1. Google Workspace
        if (deps.google) {
            const available = deps.google.availableServices(session);
            if (available.length > 0) {
                out.push({
                    id: "google",
                    label: "Google Workspace",
                    status: "connected",
                    detail: available.join(", "),
                });
            }
            else {
                let viewConn = null;
                try {
                    const res = deps.google.request(session, { action: "view" });
                    if (res.action === "view")
                        viewConn = res.connection;
                }
                catch {
                    viewConn = null;
                }
                if (viewConn && viewConn.state === "connected" && viewConn.services.length > 0) {
                    out.push({
                        id: "google",
                        label: "Google Workspace",
                        status: "disabled_for_bot",
                        detail: "账号已连接，但本 Bot 未授权任何服务",
                    });
                }
                else {
                    out.push({
                        id: "google",
                        label: "Google Workspace",
                        status: "available_unconnected",
                    });
                }
            }
        }
        // 2. CLI Connectors (GitHub / Feishu / WeCom)
        if (deps.cli) {
            const configured = BOT_CLI_CONNECTORS.filter(c => deps.cli.isConfigured(c));
            if (configured.length > 0) {
                let listConns = [];
                try {
                    const res = await deps.cli.request(session, { action: "list" });
                    if (res.action === "list")
                        listConns = res.connections;
                }
                catch {
                    listConns = [];
                }
                const byId = new Map(listConns.map(c => [c.connector, c]));
                for (const connector of configured) {
                    const label = CLI_LABELS[connector];
                    const item = byId.get(connector);
                    if (item && item.state === "connected" && item.enabledForBot) {
                        out.push({ id: connector, label, status: "connected" });
                    }
                    else if (item && item.state === "connected" && !item.enabledForBot) {
                        out.push({
                            id: connector,
                            label,
                            status: "disabled_for_bot",
                            detail: "账号已连接，但本 Bot 未启用",
                        });
                    }
                    else {
                        out.push({ id: connector, label, status: "available_unconnected" });
                    }
                }
            }
        }
        // 3. Mail Connectors (QQ Mail)
        if (deps.mail) {
            const configured = BOT_MAIL_PROVIDERS.filter(p => deps.mail.isConfigured(p));
            if (configured.length > 0) {
                let listConns = [];
                try {
                    const res = await deps.mail.request(session, { action: "list" });
                    if (res.action === "list")
                        listConns = res.connections;
                }
                catch {
                    listConns = [];
                }
                const byProvider = new Map(listConns.map(c => [c.provider, c]));
                for (const provider of configured) {
                    const label = MAIL_LABELS[provider];
                    const item = byProvider.get(provider);
                    if (item && item.state === "connected") {
                        out.push({ id: `mail:${provider}`, label, status: "connected" });
                    }
                    else {
                        out.push({ id: `mail:${provider}`, label, status: "available_unconnected" });
                    }
                }
            }
        }
        // 4. Custom Remote MCP Servers configured by this account
        if (deps.mcp) {
            let servers = [];
            try {
                const res = await deps.mcp.request(session, { action: "list" });
                if (res.action === "list")
                    servers = res.servers;
            }
            catch {
                servers = [];
            }
            for (const srv of servers) {
                out.push({
                    id: `mcp:${srv.serverId}`,
                    label: `MCP · ${srv.name}`,
                    status: srv.state !== "ready"
                        ? "available_unconnected"
                        : srv.enabledForBot
                            ? "connected"
                            : "disabled_for_bot",
                });
            }
        }
        return out;
    }
}
