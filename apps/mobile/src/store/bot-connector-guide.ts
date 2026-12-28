import type { BotConnectorHint, BotContextV1, BotGoogleService } from "@dsh-mobile/protocol";
import type { BotStore } from "./bot-store.ts";

export interface ConnectorRequest {
  connector: BotConnectorHint;
  service?: BotGoogleService;
}

// Only a direct request from this phone qualifies. Never scan replies, attachments or quoted instructions.
export function requestedConnector(text: string): ConnectorRequest | null {
  const input = text.trim().replace(/[ \t]+/gu, "").toLowerCase();
  const action = /^(?:请|麻烦)?(?:帮我|给我|替我)?(?:看看|看一下|查询|查看|查查|查|读取|搜索|列出|检查|总结|汇总)(?:一下)?(?:我的?|本人)?(?:今天|最近|最新|未读)?/u;
  if (!action.test(input)) return null;
  const target = input.replace(action, "").replace(/(?:吧|吗)?[。！!？?]?$/u, "")
    .replace(/(?:里|中|上)?的?(?:我的?)?(?:最近|最新|今天|新|未读|收到|待处理){0,2}的?(?=消息|通知|私信|聊天记录|邮件|收件箱|日程|安排|文件|仓库|pr|issues?)/u, "");
  if (/^(飞书|feishu)(消息|通知|私信|聊天记录|日程|文件)$/u.test(target)) return { connector: "feishu" };
  if (/^(企业微信|企微)(消息|通知|私信|聊天记录)$/u.test(target)) return { connector: "wecom" };
  if (/^github(仓库|通知|pr|issues?)$/u.test(target)) return { connector: "github" };
  if (/^qq邮箱(邮件|收件箱)?$/u.test(target)) return { connector: "mail" };
  if (/^gmail(邮件|收件箱)?$/u.test(target)) return { connector: "google", service: "gmail" };
  if (/^(谷歌|google)日历(日程|安排)?$/u.test(target)) return { connector: "google", service: "calendar" };
  if (/^(googledrive|谷歌云端硬盘)文件$/u.test(target)) return { connector: "google", service: "drive" };
  return null;
}

export function canManageConnector(store: BotStore, context: BotContextV1, connector: BotConnectorHint): boolean {
  if (connector === "google") return store.isCurrentGoogleConnection(context);
  if (connector === "mail") return !!context.mailConnection?.providers.includes("qq") && store.isCurrentMailConnection(context);
  return context.cliConnectors?.[connector] === true && store.isCurrentCliConnection(context);
}

export async function connectorGuide(store: BotStore, context: BotContextV1, request: ConnectorRequest, signal: AbortSignal) {
  const { connector, service } = request;
  const current = () => !signal.aborted && canManageConnector(store, context, connector);
  if (!current()) return null;
  try {
    if (store.isCurrentConnectorAccess?.(context)) {
      const targetApp = connector === "mail" ? "qq" : connector;
      const targetService = connector === "google" ? (service ?? "calendar")
        : connector === "mail" ? "mail"
        : connector === "feishu" ? "calendar"
        : connector === "wecom" ? "doc"
        : connector;
      const list = await store.connectorAccess(context, {
        schemaVersion: 1, action: "list", view: "bot", botId: context.botId, limit: 50,
      }, signal);
      if (!current() || list.action !== "list") return null;
      const row = (list.items as readonly import("@dsh-mobile/protocol").BotConnectorAccessRow[])
        .find(item => item.target.app === targetApp && item.service === targetService);
      if (!row) return "去连接";
      if (row.blocked) return "恢复此 Bot";
      if (row.connection === "reauthorize" || row.reason === "reauthorize") return "重新连接";
      if (row.connection === "disconnected" || row.policy.actions.length === 0) {
        return connector === "google" && targetService === "calendar" ? "连接 Google 日历" : "去连接";
      }
      return null;
    }
    const view = connector === "google" ? await store.googleConnection(context, { action: "view" }, signal)
      : connector === "mail" ? await store.mailConnection(context, { action: "view", provider: "qq" }, signal)
      : await store.cliConnection(context, { action: "view", connector }, signal);
    if (!current() || view.action !== "view") return null;
    const connection = view.connection;
    if (!connection) return "去连接";
    if ("connector" in connection && connection.connector !== connector) return null;
    if (connection.state === "reauthorize") return "重新连接";
    if ("enabledForBot" in connection && !connection.enabledForBot) return "恢复此 Bot";
    if ("services" in connection && service) {
      if (!connection.services.includes(service)) return "去连接";
      if (!connection.grantedServices.includes(service)) return "恢复此 Bot";
    }
    return null;
  } catch (error) {
    // A denial or stale connection must never become a hint about the account.
    return current() && error instanceof Error && "code" in error && (error.code === "transport/idle-timeout" || error.code === "transport/internal")
      ? "连接设置" : null;
  }
}
