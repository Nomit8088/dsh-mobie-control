import {
  BOT_CLI_CONNECTORS,
  BOT_MAIL_PROVIDERS,
  type BotAccountPermissions,
  type BotCliConnector,
  type BotMailProvider,
} from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession } from "./admission.ts";
import type { BotCliConnections } from "./cli-connections.ts";
import type { BotGoogleConnections } from "./google-connections.ts";
import type { BotMailConnections } from "./mail-connections.ts";
import type { BotMcpConnections } from "./mcp-connections.ts";

export type BotConnectorLiveState = "connected" | "disabled_for_bot" | "available_unconnected";

export interface BotConnectorStatusItem {
  readonly id: string;
  readonly label: string;
  readonly status: BotConnectorLiveState;
  /** Safe, non-secret capability detail (e.g. enabled service names). Never tokens/credentials. */
  readonly detail?: string;
}

export interface BotConnectorStatusContext {
  readonly session: BotAuthenticatedSession;
  readonly livePermissions: BotAccountPermissions;
}

/**
 * Reserved Phase 2 extension hook: external connectors (e.g. Obsidian Vault, NAS,
 * enterprise connectors) register a status provider so Layer 4 of the System Prompt
 * automatically reflects live connection state without leaking unauthorized connectors.
 */
export type BotConnectorStatusProvider = (
  ctx: BotConnectorStatusContext,
) => readonly BotConnectorStatusItem[] | Promise<readonly BotConnectorStatusItem[]>;

const CLI_LABELS: Record<BotCliConnector, string> = {
  github: "GitHub CLI",
  feishu: "飞书 (Feishu/Lark)",
  wecom: "企业微信 (WeCom)",
};

const MAIL_LABELS: Record<BotMailProvider, string> = {
  qq: "QQ 邮箱",
};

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
export class BotConnectorStatusRegistry {
  readonly #providers: BotConnectorStatusProvider[] = [];
  #dshProvider: BotConnectorStatusProvider | undefined;

  constructor(deps?: BuiltinConnectorStatusDeps) {
    if (deps) {
      this.registerProvider(ctx => this.collectBuiltin(deps, ctx));
    }
  }

  registerProvider(provider: BotConnectorStatusProvider): void {
    this.#providers.push(provider);
  }

  registerDshProvider(provider: BotConnectorStatusProvider): void {
    this.#dshProvider = provider;
  }

  async collect(ctx: BotConnectorStatusContext): Promise<readonly BotConnectorStatusItem[]> {
    const items: BotConnectorStatusItem[] = [];
    if (this.#dshProvider && ctx.session.context.dshDispatch === true && ctx.livePermissions.dshDispatch === true) {
      items.push(...await Promise.resolve().then(() => this.#dshProvider!(ctx)).catch(() => []));
    }
    if (!ctx.session.scope.permissions.connectors || !ctx.livePermissions.connectors) return items;
    const seenIds = new Set<string>(["dsh"]);
    for (const provider of this.#providers) {
      const batch = await Promise.resolve(provider(ctx)).catch(() => []);
      for (const item of batch) {
        if (!item.id || seenIds.has(item.id)) continue;
        if ((item.id === "cteam" || item.id.startsWith("cteam:")) &&
            (ctx.session.scope.permissions.enterpriseConnectors !== true || ctx.livePermissions.enterpriseConnectors !== true)) continue;
        seenIds.add(item.id);
        items.push(item);
      }
    }
    return items;
  }

  private async collectBuiltin(
    deps: BuiltinConnectorStatusDeps,
    ctx: BotConnectorStatusContext,
  ): Promise<BotConnectorStatusItem[]> {
    const out: BotConnectorStatusItem[] = [];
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
      } else {
        let viewConn: { state: string; services: readonly string[]; grantedServices: readonly string[] } | null = null;
        try {
          const res = deps.google.request(session, { action: "view" });
          if (res.action === "view") viewConn = res.connection;
        } catch {
          viewConn = null;
        }
        if (viewConn && viewConn.state === "connected" && viewConn.services.length > 0) {
          out.push({
            id: "google",
            label: "Google Workspace",
            status: "disabled_for_bot",
            detail: "账号已连接，但本 Bot 未授权任何服务",
          });
        } else {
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
      const configured = BOT_CLI_CONNECTORS.filter(c => deps.cli!.isConfigured(c));
      if (configured.length > 0) {
        let listConns: readonly { connector: BotCliConnector; state: string; enabledForBot: boolean }[] = [];
        try {
          const res = await deps.cli.request(session, { action: "list" });
          if (res.action === "list") listConns = res.connections;
        } catch {
          listConns = [];
        }
        const byId = new Map(listConns.map(c => [c.connector, c]));
        for (const connector of configured) {
          const label = CLI_LABELS[connector];
          const item = byId.get(connector);
          if (item && item.state === "connected" && item.enabledForBot) {
            out.push({ id: connector, label, status: "connected" });
          } else if (item && item.state === "connected" && !item.enabledForBot) {
            out.push({
              id: connector,
              label,
              status: "disabled_for_bot",
              detail: "账号已连接，但本 Bot 未启用",
            });
          } else {
            out.push({ id: connector, label, status: "available_unconnected" });
          }
        }
      }
    }

    // 3. Mail Connectors (QQ Mail)
    if (deps.mail) {
      const configured = BOT_MAIL_PROVIDERS.filter(p => deps.mail!.isConfigured(p));
      if (configured.length > 0) {
        let listConns: readonly { provider: BotMailProvider; state: string }[] = [];
        try {
          const res = await deps.mail.request(session, { action: "list" });
          if (res.action === "list") listConns = res.connections;
        } catch {
          listConns = [];
        }
        const byProvider = new Map(listConns.map(c => [c.provider, c]));
        for (const provider of configured) {
          const label = MAIL_LABELS[provider];
          const item = byProvider.get(provider);
          if (item && item.state === "connected") {
            out.push({ id: `mail:${provider}`, label, status: "connected" });
          } else {
            out.push({ id: `mail:${provider}`, label, status: "available_unconnected" });
          }
        }
      }
    }

    // 4. Custom Remote MCP Servers configured by this account
    if (deps.mcp) {
      let servers: readonly { serverId: string; name: string; state: string; enabledForBot: boolean }[] = [];
      try {
        const res = await deps.mcp.request(session, { action: "list" });
        if (res.action === "list") servers = res.servers;
      } catch {
        servers = [];
      }
      for (const srv of servers) {
        out.push({
          id: `mcp:${srv.serverId}`,
          label: `MCP · ${srv.name}`,
          status:
            srv.state !== "ready"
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
