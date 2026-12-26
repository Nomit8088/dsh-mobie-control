import type {
  BotGroupPushKind,
  BotWebhookKind,
  PushKind,
  WebhookChannel,
  WebhookErrorCode,
  WebhookView,
} from "@dsh-mobile/protocol";

export const WEBHOOK_CHANNEL_LABELS: Record<WebhookChannel, string> = {
  feishu: "飞书",
  wecom: "企业微信",
  dingtalk: "钉钉",
  bark: "Bark",
  gotify: "Gotify",
  generic: "通用",
};

export const WEBHOOK_KIND_LABELS: Record<PushKind, string> = {
  "approval/request": "待审批",
  "question/request": "待回答",
  "session/turn-ended": "回合完成",
};

export const WEBHOOK_BOT_KIND_LABELS: Record<BotWebhookKind, string> = {
  "bot/turn-ended": "Bot 回合完成",
  "bot/confirm-request": "Bot 待确认",
  "bot/schedule-fired": "定时任务触发",
};

export const WEBHOOK_GROUP_KIND_LABELS: Record<BotGroupPushKind, string> = {
  "bot/group-message": "群聊新消息",
  "bot/group-mention": "协作群 @ 我",
  "bot/group-confirm-request": "个人群待确认",
};

export function describeWebhookScopeAndEvents(
  webhook: Pick<WebhookView, "hostIds" | "kinds" | "includeBots" | "botKinds" | "includeGroups" | "groupKinds">,
  hostNameMap: ReadonlyMap<string, string>,
): string {
  const scopes: string[] = [];
  if (webhook.kinds.length > 0) {
    scopes.push(
      webhook.hostIds.length === 0
        ? "全部电脑"
        : webhook.hostIds.map(id => hostNameMap.get(id) ?? id.slice(0, 10)).join("、"),
    );
  }
  if (webhook.includeBots === true) {
    scopes.push("Bot");
  } else if (webhook.includeBots === undefined && webhook.hostIds.length === 0 && webhook.kinds.length > 0) {
    scopes.push("Bot（兼容模式）");
  }
  if (webhook.includeGroups === true) {
    scopes.push("群聊");
  }

  const events: string[] = [];
  for (const kind of webhook.kinds) events.push(WEBHOOK_KIND_LABELS[kind]);
  if (webhook.includeBots === true) {
    const botKinds = webhook.botKinds ?? ["bot/turn-ended", "bot/confirm-request", "bot/schedule-fired"];
    for (const kind of botKinds) events.push(WEBHOOK_BOT_KIND_LABELS[kind]);
  }
  if (webhook.includeGroups === true) {
    const groupKinds = webhook.groupKinds ?? ["bot/group-message", "bot/group-mention", "bot/group-confirm-request"];
    for (const kind of groupKinds) events.push(WEBHOOK_GROUP_KIND_LABELS[kind]);
  }
  return `范围：${scopes.join(" / ") || "未指定"} · 事件：${events.join(" / ") || "无"}`;
}

export const WEBHOOK_ERROR_LABELS: Record<WebhookErrorCode, string> = {
  ssrf_blocked: "目标地址被安全策略拦截（仅允许公网 HTTPS）",
  redirect_blocked: "目标返回 3xx 重定向（已拒绝）",
  tls_error: "TLS 证书校验失败",
  timeout: "请求超时",
  network_error: "网络连接失败",
  http_4xx: "目标返回 4xx 错误",
  http_5xx: "目标返回 5xx 错误",
  provider_rejected: "平台拒绝推送（请核对密钥或参数）",
  circuit_open: "连续失败已触发熔断",
  invalid_config: "通道配置无效",
};

export function webhookMatchesHost(webhook: Pick<WebhookView, "hostIds">, hostId: string): boolean {
  return webhook.hostIds.length === 0 || webhook.hostIds.includes(hostId);
}

export function webhookIsCircuitOpen(webhook: Pick<WebhookView, "circuitOpenUntil">, now: number): boolean {
  return webhook.circuitOpenUntil !== null && webhook.circuitOpenUntil > now;
}

export function filterWebhooksForHost(webhooks: readonly WebhookView[], hostId: string): WebhookView[] {
  return webhooks.filter(item => webhookMatchesHost(item, hostId));
}

export interface WebhookSummary {
  value: string;
  subtitle: string;
  matchedCount: number;
  enabledCount: number;
  circuitOpenCount: number;
}

export function summarizeWebhooksForHost(
  webhooks: readonly WebhookView[],
  hostId: string,
  serverEnabled: boolean,
  now: number,
): WebhookSummary {
  if (!serverEnabled) {
    return {
      value: "服务端已禁用",
      subtitle: "当前 Gateway 已全局禁用 Webhook 离线提醒",
      matchedCount: 0,
      enabledCount: 0,
      circuitOpenCount: 0,
    };
  }
  const matched = filterWebhooksForHost(webhooks, hostId);
  const enabled = matched.filter(item => item.enabled);
  const circuitOpen = enabled.filter(item => webhookIsCircuitOpen(item, now));

  if (matched.length === 0) {
    return {
      value: "未配置",
      subtitle: "国内无 FCM 时可通过飞书、企业微信、钉钉、Bark 等接收离线提醒",
      matchedCount: 0,
      enabledCount: 0,
      circuitOpenCount: 0,
    };
  }

  if (enabled.length === 0) {
    return {
      value: "已停用",
      subtitle: `已关联 ${matched.length} 个通道，当前均已停用`,
      matchedCount: matched.length,
      enabledCount: 0,
      circuitOpenCount: 0,
    };
  }

  const channelNames = [...new Set(enabled.map(item => WEBHOOK_CHANNEL_LABELS[item.channel]))].join("、");
  const suffix = circuitOpen.length > 0 ? `（${circuitOpen.length} 个已熔断）` : "";
  return {
    value: circuitOpen.length > 0 ? `${enabled.length} 个（含熔断）` : `${enabled.length} 个已启用`,
    subtitle: `已关联 ${channelNames}${suffix}`,
    matchedCount: matched.length,
    enabledCount: enabled.length,
    circuitOpenCount: circuitOpen.length,
  };
}

export function summarizeAccountWebhooks(
  webhooks: readonly WebhookView[],
  serverEnabled: boolean,
  now: number,
): WebhookSummary {
  if (!serverEnabled) {
    return {
      value: "服务端已禁用",
      subtitle: "当前 Gateway 已禁用 Webhook 离线提醒",
      matchedCount: 0,
      enabledCount: 0,
      circuitOpenCount: 0,
    };
  }
  const enabled = webhooks.filter(item => item.enabled);
  const circuitOpen = enabled.filter(item => webhookIsCircuitOpen(item, now));

  if (webhooks.length === 0) {
    return {
      value: "未配置",
      subtitle: "飞书、企业微信、钉钉、Bark、Gotify、通用 Webhook",
      matchedCount: 0,
      enabledCount: 0,
      circuitOpenCount: 0,
    };
  }

  if (enabled.length === 0) {
    return {
      value: "已停用",
      subtitle: `已配置 ${webhooks.length} 个通道，当前均已停用`,
      matchedCount: webhooks.length,
      enabledCount: 0,
      circuitOpenCount: 0,
    };
  }

  const channelNames = [...new Set(enabled.map(item => WEBHOOK_CHANNEL_LABELS[item.channel]))].join("、");
  return {
    value: circuitOpen.length > 0 ? `${enabled.length} 个（含熔断）` : `${enabled.length} 个已启用`,
    subtitle: `已启用：${channelNames}`,
    matchedCount: webhooks.length,
    enabledCount: enabled.length,
    circuitOpenCount: circuitOpen.length,
  };
}
