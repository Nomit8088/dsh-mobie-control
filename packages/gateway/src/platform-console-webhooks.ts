import {
  PUSH_KINDS, WEBHOOK_CHANNELS, WEBHOOK_MAX_COOLDOWN_SECONDS, WEBHOOK_MAX_NAME_LENGTH, WEBHOOK_MAX_PER_ACCOUNT,
  type PushKind, type WebhookChannel, type WebhookErrorCode, type WebhookView,
} from '@dsh-mobile/protocol';
import { code, CONSOLE_ROUTES, escape, form, hidden, notice, page, rows, time, type ConsoleContext } from './platform-console.ts';

export const WEBHOOK_CONSOLE_ROUTES = {
  list: '/me/webhooks',
  save: '/me/webhooks/save',
  delete: '/me/webhooks/delete',
  test: '/me/webhooks/test',
} as const;

const CHANNEL_LABELS: Record<WebhookChannel, string> = {
  feishu: '飞书机器人',
  wecom: '企业微信机器人',
  dingtalk: '钉钉机器人',
  bark: 'Bark',
  gotify: 'Gotify',
  generic: '通用 Webhook',
};

const KIND_LABELS: Record<PushKind, string> = {
  'approval/request': '待审批提醒',
  'question/request': '待回答提醒',
  'session/turn-ended': '回合完成提醒',
};

const ERROR_LABELS: Record<WebhookErrorCode, string> = {
  ssrf_blocked: '目标地址被安全策略拦截（仅允许公网 HTTPS）',
  redirect_blocked: '目标返回 3xx 重定向（已拒绝）',
  tls_error: 'TLS 证书校验失败',
  timeout: '请求超时',
  network_error: '网络连接失败',
  http_4xx: '目标接口返回 4xx 错误',
  http_5xx: '目标接口返回 5xx 错误',
  provider_rejected: '通知平台拒绝了本次推送（请检查密钥或参数）',
  circuit_open: '连续失败已触发自动熔断',
  invalid_config: '通道配置无效',
};

export interface WebhookHostOption {
  hostId: string;
  displayName: string;
}

export function consoleWebhooks(
  context: ConsoleContext,
  options: {
    enabled: boolean;
    webhooks: readonly WebhookView[];
    hosts: readonly WebhookHostOption[];
    now: number;
    edit?: WebhookView;
    banner?: { kind: 'notice' | 'error'; message: string };
  },
): string {
  const { csrf } = context;
  const { enabled, webhooks, hosts, now, edit, banner } = options;
  const hostMap = new Map(hosts.map(item => [item.hostId, item.displayName]));

  const bannerHtml = banner
    ? banner.kind === 'error'
      ? `<p role="alert" tabindex="-1" autofocus>${escape(banner.message)}</p>`
      : notice(banner.message)
    : '';

  const intro = `<section class="panel">
    <h2>离线提醒 Webhook 通道</h2>
    <p class="muted">当手机离线或未使用 FCM 时，Gateway 会向以下通道发送<strong>脱敏通用提醒</strong>（仅含电脑名称、事件类型与时间，绝不传输会话正文、命令、审批详情或代码 Diff）。</p>
    <p class="muted">每个账号最多配置 ${WEBHOOK_MAX_PER_ACCOUNT} 个通道。仅允许公网 HTTPS 地址，禁止内网/回环地址与 3xx 重定向。</p>
    ${!enabled ? '<p role="alert">当前 Gateway 已通过服务端环境变量全局禁用 Webhook 通知。</p>' : ''}
  </section>`;

  const cards = webhooks.length === 0
    ? '<section class="panel"><div class="empty"><strong>尚未配置通知通道</strong><p>在下方添加飞书、企业微信、钉钉、Bark、Gotify 或通用 Webhook 即可接收离线提醒。</p></div></section>'
    : `<section class="panel"><h2>已配置通道（${webhooks.length} / ${WEBHOOK_MAX_PER_ACCOUNT}）</h2><div class="card-grid">${webhooks.map(item => {
      const circuitOpen = item.circuitOpenUntil !== null && item.circuitOpenUntil > now;
      const pillClass = !item.enabled ? 'off' : circuitOpen ? 'pending' : 'active';
      const statusLabel = !item.enabled ? '已停用' : circuitOpen ? '已熔断' : '正常';
      const scopeLabel = item.hostIds.length === 0
        ? '全部已授权电脑'
        : item.hostIds.map(id => hostMap.get(id) ?? id).join('、');
      const kindLabels = item.kinds.map(k => KIND_LABELS[k]).join('、');
      const details: [string, string][] = [
        ['状态', `<span class="pill ${pillClass}">${escape(statusLabel)}</span>`],
        ['通道类型', escape(CHANNEL_LABELS[item.channel])],
        ['目标地址（脱敏）', code(item.urlMask)],
        ['密钥 / Token', item.hasSecret ? '已配置' : '未配置'],
        ['电脑范围', escape(scopeLabel)],
        ['订阅事件', escape(kindLabels)],
        ['触发策略', item.whenOfflineOnly ? '仅手机离线时发送' : '始终发送'],
        ['冷却间隔', item.cooldownSeconds > 0 ? `${item.cooldownSeconds} 秒` : '无冷却'],
        ['最近送达', time(item.lastDeliveredAt, '暂无记录')],
      ];
      if (item.lastErrorCode) {
        details.push(['最近异常', `${escape(ERROR_LABELS[item.lastErrorCode])} (${code(item.lastErrorCode)})`]);
      }
      if (circuitOpen && item.circuitOpenUntil) {
        details.push(['熔断恢复时间', `${time(item.circuitOpenUntil)}（连续失败 ${item.consecutiveFailures} 次；试发测试或保存配置可立即恢复）`]);
      }
      const actions = `<div class="actions">
        ${enabled ? form(WEBHOOK_CONSOLE_ROUTES.test, csrf, hidden('webhookId', item.webhookId), '试发测试提醒') : ''}
        <a class="button button-quiet" href="${WEBHOOK_CONSOLE_ROUTES.list}/${encodeURIComponent(item.webhookId)}#webhook-editor">编辑</a>
        <details class="danger-fold"><summary>删除</summary><div class="confirm"><p>确认删除通知通道「${escape(item.name)}」？删除后无法恢复。</p>${form(WEBHOOK_CONSOLE_ROUTES.delete, csrf, hidden('webhookId', item.webhookId), '确认删除')}</div></details>
      </div>`;
      return `<article class="card" id="${escape(item.webhookId)}"><h3>${escape(item.name)}</h3>${rows(details)}${actions}</article>`;
    }).join('')}</div></section>`;

  const channelOptions = WEBHOOK_CHANNELS.map(ch =>
    `<option value="${ch}"${(edit?.channel ?? 'feishu') === ch ? ' selected' : ''}>${escape(CHANNEL_LABELS[ch])}</option>`).join('');
  const selectedKinds = new Set<PushKind>(edit?.kinds ?? ['approval/request', 'question/request']);
  const kindCheckboxes = PUSH_KINDS.map(kind => {
    const fieldName = kind === 'approval/request' ? 'kindApproval' : kind === 'question/request' ? 'kindQuestion' : 'kindTurnEnded';
    return `<label><input type="checkbox" name="${fieldName}" value="yes"${selectedKinds.has(kind) ? ' checked' : ''}> ${escape(KIND_LABELS[kind])}</label>`;
  }).join(' ');
  const hostSelector = hosts.length === 0
    ? '<p class="muted">当前账号暂无关联电脑，将默认作用于未来授权的全部电脑。</p>'
    : `<p><label for="wh-host">电脑范围</label><select id="wh-host" name="hostId">
        <option value=""${!edit || edit.hostIds.length === 0 ? ' selected' : ''}>全部已授权电脑</option>
        ${hosts.map(h => `<option value="${escape(h.hostId)}"${edit?.hostIds.length === 1 && edit.hostIds[0] === h.hostId ? ' selected' : ''}>${escape(h.displayName)} (${escape(h.hostId.slice(0, 10))})</option>`).join('')}
      </select></p>`;

  const editor = enabled ? `<section class="panel" id="webhook-editor" tabindex="-1">
    <h2>${edit ? `编辑通道：${escape(edit.name)}` : '新增通知通道'}</h2>
    ${edit ? `<p class="muted">留空 URL 或密钥将保留现有配置。<a href="${WEBHOOK_CONSOLE_ROUTES.list}">取消编辑并新建</a></p>` : ''}
    ${form(WEBHOOK_CONSOLE_ROUTES.save, csrf, `
      ${edit ? hidden('webhookId', edit.webhookId) : ''}
      <p><label for="wh-name">通道名称</label>
        <input id="wh-name" name="name" value="${escape(edit?.name ?? '')}" maxlength="${WEBHOOK_MAX_NAME_LENGTH}" placeholder="例如：个人 Bark / 工作飞书" required></p>
      <p><label for="wh-channel">通道类型</label>
        <select id="wh-channel" name="channel">${channelOptions}</select></p>
      <p><label for="wh-url">Webhook URL（仅 HTTPS）</label>
        <input id="wh-url" name="url" type="url" autocomplete="off" spellcheck="false" maxlength="1024"
          placeholder="${edit ? `当前：${escape(edit.urlMask)}（留空保持不变）` : 'https://open.feishu.cn/open-apis/bot/v2/hook/...'}"${edit ? '' : ' required'}></p>
      <p><label for="wh-secret">签名密钥 / App Token（Gotify 必填，其余可选）</label>
        <input id="wh-secret" name="secret" type="password" autocomplete="new-password" maxlength="512"
          placeholder="${edit?.hasSecret ? '已配置密钥（留空保持不变）' : '可选'}"></p>
      ${edit?.hasSecret ? '<p><label><input type="checkbox" name="clearSecret" value="yes"> 清除现有密钥</label></p>' : ''}
      ${hostSelector}
      <p><span>订阅事件（至少选一项）</span><br>${kindCheckboxes}</p>
      <p><label><input type="checkbox" name="enabled" value="yes"${(edit?.enabled ?? true) ? ' checked' : ''}> 启用该通道</label></p>
      <p><label><input type="checkbox" name="whenOfflineOnly" value="yes"${(edit?.whenOfflineOnly ?? true) ? ' checked' : ''}> 仅当手机未在线连接该电脑时发送</label></p>
      <p><label for="wh-cooldown">冷却间隔（秒，0–${WEBHOOK_MAX_COOLDOWN_SECONDS}）</label>
        <input id="wh-cooldown" name="cooldownSeconds" type="number" min="0" max="${WEBHOOK_MAX_COOLDOWN_SECONDS}" value="${edit?.cooldownSeconds ?? 0}"></p>
    `, edit ? '保存修改' : '添加通道')}
  </section>` : '';

  return page('通知通道', bannerHtml + intro + cards + editor, context, CONSOLE_ROUTES.myWebhooks);
}
