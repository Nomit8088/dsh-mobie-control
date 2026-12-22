import { createHmac } from 'node:crypto';
import type { BotGroupPushKind, BotPushKind, BotTaskPushKind, PushKind, WebhookChannel, WebhookErrorCode } from '@dsh-mobile/protocol';
import type { WebhookHttpRequest, WebhookHttpResult } from './platform-webhook-net.ts';

export type WebhookEventKind = PushKind | 'webhook/test' | 'system/trust';

export interface WebhookNotificationContext {
  kind: WebhookEventKind;
  hostId: string;
  hostDisplayName: string;
  occurredAt: number;
  expiresAt: number;
  deliveryId: string;
  /** System alerts only: fixed, detail-free summary chosen by the Gateway. */
  systemSummary?: string;
}

export interface BotWebhookNotificationContext {
  kind: Exclude<BotPushKind, BotTaskPushKind>;
  nodeId: string;
  botId: string;
  botDisplayName: string;
  occurredAt: number;
  expiresAt: number;
  deliveryId: string;
}

export interface BotGroupWebhookNotificationContext {
  kind: BotGroupPushKind;
  nodeId: string;
  groupId: string;
  shared: boolean;
  groupDisplayName: string;
  occurredAt: number;
  expiresAt: number;
  deliveryId: string;
}

export interface WebhookEvaluation {
  outcome: 'accepted' | 'retry' | 'failed';
  errorCode: WebhookErrorCode | null;
  httpStatus: number | null;
  retryAfterMs?: number;
}

const EVENT_COPY: Record<WebhookEventKind, { title: string; summary: string; urgent: boolean }> = {
  'approval/request': {
    title: '[Cetus] 待审批提醒',
    summary: '有新的审批请求等待处理，请打开 Cetus App 查看详情。',
    urgent: true,
  },
  'question/request': {
    title: '[Cetus] 待回答提醒',
    summary: '有新的提问等待回答，请打开 Cetus App 查看详情。',
    urgent: true,
  },
  'session/turn-ended': {
    title: '[Cetus] 回合已完成',
    summary: '会话回合已完成，请打开 Cetus App 查看结果。',
    urgent: false,
  },
  'system/trust': {
    title: '[Cetus] 平台签名信任状态变化',
    summary: '请登录 Gateway 管理台查看“签名与信任”页。',
    urgent: true,
  },
  'webhook/test': {
    title: '[Cetus] 通知通道测试',
    summary: '这是一条脱敏测试提醒，说明当前 Webhook 通道配置正常。',
    urgent: false,
  },
};

function sanitizeHostName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').trim();
  if (!cleaned) return '未命名电脑';
  return Array.from(cleaned).slice(0, 80).join('');
}

function formatUtcTime(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? String(ms) : d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function humanBody(context: WebhookNotificationContext): { title: string; body: string; urgent: boolean } {
  const copy = EVENT_COPY[context.kind];
  const hostName = sanitizeHostName(context.hostDisplayName);
  const when = formatUtcTime(context.occurredAt);
  const body = context.kind === 'system/trust'
    ? `时间：${when}\n${context.systemSummary ?? copy.summary}`
    : `电脑：${hostName}\n时间：${when}\n${copy.summary}`;
  return { title: copy.title, body, urgent: copy.urgent };
}

/**
 * Formats strictly desensitized notification payloads for each supported channel.
 * Zero session content, prompts, commands, approval details, or diffs ever leave Gateway.
 */
export function buildWebhookRequest(
  channel: WebhookChannel,
  rawUrl: string,
  secret: string | null,
  context: WebhookNotificationContext,
  now: number,
): WebhookHttpRequest {
  const { title, body, urgent } = humanBody(context);
  const textContent = `${title}\n${body}`;

  switch (channel) {
    case 'feishu': {
      const payload: Record<string, unknown> = {
        msg_type: 'text',
        content: { text: textContent },
      };
      if (secret) {
        const timestamp = String(Math.floor(now / 1000));
        // Official Feishu bot signing: key = "${timestamp}\n${secret}", empty data, base64.
        const sign = createHmac('sha256', `${timestamp}\n${secret}`).digest('base64');
        payload.timestamp = timestamp;
        payload.sign = sign;
      }
      return {
        url: rawUrl,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
      };
    }

    case 'wecom': {
      return {
        url: rawUrl,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          msgtype: 'text',
          text: { content: textContent },
        }),
      };
    }

    case 'dingtalk': {
      let targetUrl = rawUrl;
      if (secret) {
        const timestamp = String(now);
        // Official DingTalk bot signing: key = secret, data = "${timestamp}\n${secret}", base64 + URL-encoded query params.
        const sign = createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
        const parsed = new URL(rawUrl);
        parsed.searchParams.set('timestamp', timestamp);
        parsed.searchParams.set('sign', sign);
        targetUrl = parsed.toString();
      }
      return {
        url: targetUrl,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          msgtype: 'text',
          text: { content: textContent },
        }),
      };
    }

    case 'bark': {
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
      if (secret) headers.authorization = `Bearer ${secret}`;
      return {
        url: rawUrl,
        headers,
        body: JSON.stringify({
          title,
          body,
          group: 'Cetus',
          level: urgent ? 'timeSensitive' : 'active',
        }),
      };
    }

    case 'gotify': {
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
      if (secret) headers['x-gotify-key'] = secret;
      return {
        url: rawUrl,
        headers,
        body: JSON.stringify({
          title,
          message: body,
          priority: urgent ? 8 : 5,
        }),
      };
    }

    case 'generic': {
      const hostDisplayName = sanitizeHostName(context.hostDisplayName);
      const copy = EVENT_COPY[context.kind];
      const payload = JSON.stringify({
        schemaVersion: 1,
        event: context.kind,
        host: { hostId: context.hostId, displayName: hostDisplayName },
        occurredAt: context.occurredAt,
        expiresAt: context.expiresAt,
        title: copy.title,
        summary: copy.summary,
      });
      const timestamp = String(Math.floor(now / 1000));
      const headers: Record<string, string> = {
        'content-type': 'application/json; charset=utf-8',
        'x-cetus-event': context.kind,
        'x-cetus-delivery': context.deliveryId,
        'x-cetus-timestamp': timestamp,
      };
      if (secret) {
        const sig = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
        headers['x-cetus-signature-256'] = `sha256=${sig}`;
      }
      return { url: rawUrl, headers, body: payload };
    }
  }
}

const BOT_EVENT_COPY: Record<BotWebhookNotificationContext['kind'], { title: string; summary: string; urgent: boolean }> = {
  'bot/turn-ended': {
    title: '[Cetus Bot] 回合已完成',
    summary: 'Bot 回合已完成，请打开 Cetus App 查看结果。',
    urgent: false,
  },
  'bot/confirm-request': {
    title: '[Cetus Bot] 待确认操作',
    summary: '有新的待确认操作等待处理，请打开 Cetus App 查看详情。',
    urgent: true,
  },
  'bot/schedule-fired': {
    title: '[Cetus Bot] 定时任务已触发',
    summary: 'Bot 定时任务已触发，请打开 Cetus App 查看结果。',
    urgent: false,
  },
};

function sanitizeDisplayName(name: string, fallback: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').trim();
  if (!cleaned) return fallback;
  return Array.from(cleaned).slice(0, 80).join('');
}

/**
 * Formats strictly desensitized Bot notification payloads.
 * Zero conversation text, prompts, tool args, or local paths ever leave Gateway.
 */
export function buildBotWebhookRequest(
  channel: WebhookChannel,
  rawUrl: string,
  secret: string | null,
  context: BotWebhookNotificationContext,
  now: number,
): WebhookHttpRequest {
  const copy = BOT_EVENT_COPY[context.kind];
  const botName = sanitizeDisplayName(context.botDisplayName, '未命名 Bot');
  const when = formatUtcTime(context.occurredAt);
  const title = copy.title;
  const body = `Bot：${botName}\n时间：${when}\n${copy.summary}`;
  const urgent = copy.urgent;
  const textContent = `${title}\n${body}`;

  switch (channel) {
    case 'feishu': {
      const payload: Record<string, unknown> = { msg_type: 'text', content: { text: textContent } };
      if (secret) {
        const timestamp = String(Math.floor(now / 1000));
        payload.timestamp = timestamp;
        payload.sign = createHmac('sha256', `${timestamp}\n${secret}`).digest('base64');
      }
      return { url: rawUrl, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(payload) };
    }
    case 'wecom':
      return {
        url: rawUrl,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ msgtype: 'text', text: { content: textContent } }),
      };
    case 'dingtalk': {
      let targetUrl = rawUrl;
      if (secret) {
        const timestamp = String(now);
        const sign = createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
        const parsed = new URL(rawUrl);
        parsed.searchParams.set('timestamp', timestamp);
        parsed.searchParams.set('sign', sign);
        targetUrl = parsed.toString();
      }
      return {
        url: targetUrl,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ msgtype: 'text', text: { content: textContent } }),
      };
    }
    case 'bark': {
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
      if (secret) headers.authorization = `Bearer ${secret}`;
      return {
        url: rawUrl,
        headers,
        body: JSON.stringify({ title, body, group: 'Cetus Bot', level: urgent ? 'timeSensitive' : 'active' }),
      };
    }
    case 'gotify': {
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
      if (secret) headers['x-gotify-key'] = secret;
      return {
        url: rawUrl,
        headers,
        body: JSON.stringify({ title, message: body, priority: urgent ? 8 : 5 }),
      };
    }
    case 'generic': {
      const payload = JSON.stringify({
        schemaVersion: 1,
        targetKind: 'bot',
        event: context.kind,
        bot: { nodeId: context.nodeId, botId: context.botId, displayName: botName },
        occurredAt: context.occurredAt,
        expiresAt: context.expiresAt,
        title,
        summary: copy.summary,
      });
      const timestamp = String(Math.floor(now / 1000));
      const headers: Record<string, string> = {
        'content-type': 'application/json; charset=utf-8',
        'x-cetus-event': context.kind,
        'x-cetus-delivery': context.deliveryId,
        'x-cetus-timestamp': timestamp,
      };
      if (secret) {
        const sig = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
        headers['x-cetus-signature-256'] = `sha256=${sig}`;
      }
      return { url: rawUrl, headers, body: payload };
    }
  }
}

const BOT_GROUP_EVENT_COPY: Record<BotGroupPushKind, { title: (shared: boolean) => string; summary: string; urgent: boolean }> = {
  'bot/group-message': {
    title: shared => shared ? '[Cetus 协作群] 新消息' : '[Cetus 群聊] 新消息',
    summary: '群聊有新消息，请打开 Cetus App 查看详情。',
    urgent: false,
  },
  'bot/group-mention': {
    title: () => '[Cetus 协作群] 有人 @ 了你',
    summary: '有人在协作群中 @ 了你，请打开 Cetus App 查看详情。',
    urgent: true,
  },
  'bot/group-confirm-request': {
    title: () => '[Cetus 群聊] 待确认操作',
    summary: '群聊有待确认操作等待处理，请打开 Cetus App 查看详情。',
    urgent: true,
  },
};

/**
 * Formats strictly desensitized Bot group notification payloads.
 * Zero chat body, prompts, commands, or member PII ever leave Gateway.
 */
export function buildBotGroupWebhookRequest(
  channel: WebhookChannel,
  rawUrl: string,
  secret: string | null,
  context: BotGroupWebhookNotificationContext,
  now: number,
): WebhookHttpRequest {
  const copy = BOT_GROUP_EVENT_COPY[context.kind];
  const fallbackName = context.shared ? '协作群' : '个人群聊';
  const groupName = sanitizeDisplayName(context.groupDisplayName, fallbackName);
  const groupCategory = context.shared ? '协作群' : '个人群聊';
  const when = formatUtcTime(context.occurredAt);
  const title = copy.title(context.shared);
  const displayLine = context.shared ? `群聊：${groupCategory}（${groupName}）` : `群聊：${groupCategory}`;
  const body = `${displayLine}\n时间：${when}\n${copy.summary}`;
  const urgent = copy.urgent;
  const textContent = `${title}\n${body}`;

  switch (channel) {
    case 'feishu': {
      const payload: Record<string, unknown> = { msg_type: 'text', content: { text: textContent } };
      if (secret) {
        const timestamp = String(Math.floor(now / 1000));
        payload.timestamp = timestamp;
        payload.sign = createHmac('sha256', `${timestamp}\n${secret}`).digest('base64');
      }
      return { url: rawUrl, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(payload) };
    }
    case 'wecom':
      return {
        url: rawUrl,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ msgtype: 'text', text: { content: textContent } }),
      };
    case 'dingtalk': {
      let targetUrl = rawUrl;
      if (secret) {
        const timestamp = String(now);
        const sign = createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
        const parsed = new URL(rawUrl);
        parsed.searchParams.set('timestamp', timestamp);
        parsed.searchParams.set('sign', sign);
        targetUrl = parsed.toString();
      }
      return {
        url: targetUrl,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ msgtype: 'text', text: { content: textContent } }),
      };
    }
    case 'bark': {
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
      if (secret) headers.authorization = `Bearer ${secret}`;
      return {
        url: rawUrl,
        headers,
        body: JSON.stringify({ title, body, group: 'Cetus Bot Group', level: urgent ? 'timeSensitive' : 'active' }),
      };
    }
    case 'gotify': {
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
      if (secret) headers['x-gotify-key'] = secret;
      return {
        url: rawUrl,
        headers,
        body: JSON.stringify({ title, message: body, priority: urgent ? 8 : 5 }),
      };
    }
    case 'generic': {
      const payload = JSON.stringify({
        schemaVersion: 1,
        targetKind: 'group',
        event: context.kind,
        group: {
          nodeId: context.nodeId,
          groupId: context.groupId,
          shared: context.shared,
          displayName: context.shared ? groupName : groupCategory,
        },
        occurredAt: context.occurredAt,
        expiresAt: context.expiresAt,
        title,
        summary: copy.summary,
      });
      const timestamp = String(Math.floor(now / 1000));
      const headers: Record<string, string> = {
        'content-type': 'application/json; charset=utf-8',
        'x-cetus-event': context.kind,
        'x-cetus-delivery': context.deliveryId,
        'x-cetus-timestamp': timestamp,
      };
      if (secret) {
        const sig = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
        headers['x-cetus-signature-256'] = `sha256=${sig}`;
      }
      return { url: rawUrl, headers, body: payload };
    }
  }
}

function tryJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export function evaluateWebhookResponse(channel: WebhookChannel, result: WebhookHttpResult): WebhookEvaluation {
  if (!result.ok) {
    const retryable = result.errorCode === 'timeout' || result.errorCode === 'network_error';
    return {
      outcome: retryable ? 'retry' : 'failed',
      errorCode: result.errorCode,
      httpStatus: result.status ?? null,
      retryAfterMs: result.retryAfterMs,
    };
  }
  const { status, body, retryAfterMs } = result;
  if (status < 200 || status >= 300) {
    if (status === 408 || status === 429 || status >= 500) {
      return {
        outcome: 'retry',
        errorCode: status >= 500 ? 'http_5xx' : 'http_4xx',
        httpStatus: status,
        retryAfterMs: status === 429 ? Math.max(30_000, retryAfterMs ?? 0) : retryAfterMs,
      };
    }
    return { outcome: 'failed', errorCode: 'http_4xx', httpStatus: status };
  }

  // Channel-specific application-level error checks (Feishu / WeCom / DingTalk / Bark return HTTP 200 with JSON error code)
  const json = tryJsonObject(body);
  switch (channel) {
    case 'feishu': {
      if (!json) return { outcome: 'failed', errorCode: 'provider_rejected', httpStatus: status };
      const ok = json.code === 0 || json.StatusCode === 0;
      return ok
        ? { outcome: 'accepted', errorCode: null, httpStatus: status }
        : { outcome: 'failed', errorCode: 'provider_rejected', httpStatus: status };
    }
    case 'wecom':
    case 'dingtalk': {
      if (!json || json.errcode !== 0) {
        return { outcome: 'failed', errorCode: 'provider_rejected', httpStatus: status };
      }
      return { outcome: 'accepted', errorCode: null, httpStatus: status };
    }
    case 'bark': {
      if (json && typeof json.code === 'number' && json.code !== 200) {
        return { outcome: 'failed', errorCode: 'provider_rejected', httpStatus: status };
      }
      return { outcome: 'accepted', errorCode: null, httpStatus: status };
    }
    case 'gotify':
    case 'generic':
      return { outcome: 'accepted', errorCode: null, httpStatus: status };
  }
}
