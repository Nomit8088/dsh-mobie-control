import {
  BOT_GROUP_PUSH_KINDS, BOT_WEBHOOK_KINDS, PUSH_KINDS, WEBHOOK_CHANNELS, WEBHOOK_MAX_COOLDOWN_SECONDS,
  WEBHOOK_MAX_HOST_IDS, WEBHOOK_MAX_NAME_LENGTH, WEBHOOK_MAX_PER_ACCOUNT, WEBHOOK_MAX_SECRET_LENGTH,
  WEBHOOK_MAX_URL_LENGTH, isWebhookChannel, isWebhookId, isWebhookName, parseWebhookSaveRequest,
  type BotGroupPushKind, type BotWebhookKind, type PushKind, type WebhookChannel, type WebhookErrorCode,
  type WebhookSaveRequest, type WebhookView,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import { code, CONSOLE_ROUTES, escape, hidden, page, rows, time, type ConsoleContext } from './platform-console.ts';
import { WEBHOOK_SCRIPT } from './platform-console-webhook-script.ts';
import { effectiveWebhookEvents, webhookImpact } from './platform-webhook.ts';
import { maskWebhookUrl, parseWebhookUrl } from './platform-webhook-net.ts';

export const WEBHOOK_CONSOLE_ROUTES = {
  list: '/me/webhooks',
  save: '/me/webhooks/save',
  delete: '/me/webhooks/delete',
  test: '/me/webhooks/test',
} as const;
const routes = WEBHOOK_CONSOLE_ROUTES;
const CHANNEL_LABELS: Record<WebhookChannel, string> = {
  feishu: '飞书机器人', wecom: '企业微信机器人', dingtalk: '钉钉机器人', bark: 'Bark', gotify: 'Gotify', generic: '通用 Webhook',
};
const CHANNEL_HINTS: Record<WebhookChannel, string> = {
  feishu: '可选签名密钥。飞书返回成功业务码才计为受理。',
  wecom: '使用地址中的机器人凭据，不使用独立密钥。请核对企业微信业务回执。',
  dingtalk: '可选签名密钥。签名附在请求地址中，钉钉返回成功业务码才计为受理。',
  bark: '可选 Bearer 令牌。按事件紧急程度发送，数值业务码须为 200。',
  gotify: '必须配置 App Token，通过专用请求头发送。按事件紧急程度设置优先级。',
  generic: '可选请求签名。接收服务会取得相关对象的标识和显示名，HTTP 2xx 计为受理。',
};
const KIND_LABELS: Record<PushKind | BotWebhookKind | BotGroupPushKind, string> = {
  'approval/request': '待审批', 'question/request': '待回答', 'session/turn-ended': '回合完成',
  'bot/turn-ended': '回合结束', 'bot/confirm-request': '确认请求', 'bot/schedule-fired': '定时任务触发',
  'bot/group-message': '群消息', 'bot/group-mention': '@ 提醒', 'bot/group-confirm-request': '群确认请求',
};
const ERROR_LABELS: Record<WebhookErrorCode, string> = {
  ssrf_blocked: '安全策略拦截了目标地址，仅允许公网 HTTPS', redirect_blocked: '已拒绝 3xx 重定向',
  tls_error: 'TLS 证书校验失败', timeout: '请求超时', network_error: '网络连接失败',
  http_4xx: '目标接口返回 4xx 错误', http_5xx: '目标接口返回 5xx 错误',
  provider_rejected: '通知平台拒绝了本次推送，请核对凭据及参数', circuit_open: '连续失败已触发自动熔断', invalid_config: '通道配置无效',
};

type Fields = Record<string, string>;
type Host = { hostId: string; displayName: string; eligible: boolean };
type Receipt = { id: string; at: number; event: string; detail: { ok: boolean; errorCode?: WebhookErrorCode; httpStatus?: number } | null };
export type WebhookPageState = {
  error?: string;
  draft?: Fields;
  receipt?: Receipt;
  preview?: { form: Fields; payload: WebhookSaveRequest; intent: string };
};
type Options = WebhookPageState & {
  enabled: boolean;
  webhooks: readonly WebhookView[];
  hosts: Host[];
  now: number;
  open: boolean;
  edit?: WebhookView;
  revision: number;
  stamp: (at: number) => string;
};

class WebhookInputError extends PlatformHttpError {
  readonly hint: string;
  constructor(hint: string) { super('request/invalid'); this.hint = hint; }
}

const groups = { kind: PUSH_KINDS, bot: BOT_WEBHOOK_KINDS, group: BOT_GROUP_PUSH_KINDS };
const flags = ['clearSecret', 'enabled', 'whenOfflineOnly', 'confirmScope', 'confirmReuse',
  ...Object.entries(groups).flatMap(([key, values]) => values.map((_, i) => `${key}${i}`))];
const fields = ['csrf', 'stage', 'revision', 'snapshot', 'name', 'channel', 'url', 'secret', 'cooldownSeconds', 'range', 'includeBots', 'includeGroups'];
const hostKey = (id: string) => `host${id.slice(2)}`;
const mode = (value: boolean | undefined) => value === undefined ? 'legacy' : value ? 'on' : 'off';

export function parseWebhookForm(form: Fields, old?: WebhookView): WebhookSaveRequest {
  const hostIds: string[] = [];
  requirePlatform(fields.every(key => Object.hasOwn(form, key)));
  for (const [key, value] of Object.entries(form)) {
    // Form keys must be unique and alphanumeric. Bind each checked ID to its own key.
    if (/^host[0-9a-f]{32}$/.test(key)) {
      requirePlatform(value === `h_${key.slice(4)}`);
      if (form.range === 'subset') hostIds.push(value);
    } else if (flags.includes(key)) requirePlatform(value === 'yes');
    else requirePlatform(fields.includes(key) || key === 'webhookId' || key === 'intent');
  }
  requirePlatform(form.webhookId === undefined ? !old : isWebhookId(form.webhookId) && old?.webhookId === form.webhookId);
  requirePlatform(isWebhookChannel(form.channel) && (form.range === 'all' || form.range === 'subset'));
  if (form.range === 'subset' && !hostIds.length) throw new WebhookInputError('至少选一台电脑，或明确选择全部已授权电脑。');
  if (hostIds.length > WEBHOOK_MAX_HOST_IDS) throw new WebhookInputError(`最多可指定 ${WEBHOOK_MAX_HOST_IDS} 台电脑。`);
  const name = form.name!.trim();
  if (!isWebhookName(name)) throw new WebhookInputError(`请填写 1 至 ${WEBHOOK_MAX_NAME_LENGTH} 个字符的通道名称。`);
  const cooldown = form.cooldownSeconds!.trim() || '0';
  if (!/^\d+$/.test(cooldown) || Number(cooldown) > WEBHOOK_MAX_COOLDOWN_SECONDS) {
    throw new WebhookInputError(`冷却间隔须为 0 至 ${WEBHOOK_MAX_COOLDOWN_SECONDS} 之间的整秒数。`);
  }
  const url = form.url!.trim() || null, secret = form.secret!.trim() || null, clearSecret = form.clearSecret === 'yes';
  if ((!old && !url) || (url && !parseWebhookUrl(url))) throw new WebhookInputError('请输入公网 HTTPS 域名地址，不允许 IP、用户信息或受限制的端口。');
  if (secret && clearSecret) throw new WebhookInputError('不能同时清除和更换密钥，请保留一种操作。');
  if (form.channel === 'gotify' && !secret && (!old?.hasSecret || clearSecret)) throw new WebhookInputError('Gotify 必须配置 App Token，不能清空。');
  const kinds = PUSH_KINDS.filter((_, i) => form[`kind${i}`] === 'yes');
  const botKinds = BOT_WEBHOOK_KINDS.filter((_, i) => form[`bot${i}`] === 'yes');
  const groupKinds = BOT_GROUP_PUSH_KINDS.filter((_, i) => form[`group${i}`] === 'yes');
  const bots = form.includeBots, chats = form.includeGroups;
  requirePlatform(bots === 'on' || bots === 'off' || (bots === 'legacy' && old?.includeBots === undefined));
  requirePlatform(chats === 'on' || chats === 'off' || (chats === 'legacy' && old?.includeGroups === undefined));
  // Older API clients could enable a source while retaining an empty filter. Preserve such
  // filters by omission on rename, never by converting [] to the implicit all-events default.
  const retainBotEmpty = old?.includeBots && old.botKinds?.length === 0;
  const retainGroupEmpty = old?.includeGroups && old.groupKinds?.length === 0;
  if (bots === 'on' && !botKinds.length && !retainBotEmpty) throw new WebhookInputError('请勾选至少一项 Bot 事件，或关闭 Bot 提醒。');
  if (chats === 'on' && !groupKinds.length && !retainGroupEmpty) throw new WebhookInputError('请勾选至少一项群聊事件，或关闭群聊提醒。');
  if (!kinds.length && !(bots === 'on' && botKinds.length) && !(chats === 'on' && groupKinds.length)) {
    throw new WebhookInputError('电脑、Bot 和群聊三类来源中至少订阅一项事件。');
  }
  const request = parseWebhookSaveRequest({
    schemaVersion: 1, webhookId: old?.webhookId ?? null, name, channel: form.channel, url, secret, clearSecret,
    enabled: form.enabled === 'yes', hostIds, kinds, whenOfflineOnly: form.whenOfflineOnly === 'yes', cooldownSeconds: Number(cooldown),
    ...(bots !== 'legacy' && { includeBots: bots === 'on' }), ...(bots === 'on' && botKinds.length && { botKinds }),
    ...(chats !== 'legacy' && { includeGroups: chats === 'on' }), ...(chats === 'on' && groupKinds.length && { groupKinds }),
  });
  if (!request) throw new WebhookInputError('请核对事件、电脑标识、地址和密钥格式。');
  return request;
}

export function webhookFailure(error: unknown, saving: boolean, enabled: boolean): string {
  if (!enabled) return 'Gateway 已全局关闭提醒。仍可查看和删除通道。';
  if (error instanceof WebhookInputError) return error.hint;
  if (error instanceof PlatformHttpError) {
    if (error.code === 'rate/limited') return saving ? '已达到账号或全站通道数量上限，请管理已有通道。'
      : '已达到试发频率限制。单通道每 10 秒一次，每账号每分钟最多 5 次。';
    if (error.code === 'revision/conflict') return '配置、预览或电脑授权已变化。旧表单不能覆盖新设置，请先重新读取并核对。';
    if (error.code === 'resource/not-found') return '未找到本人通道，可能已被删除。请返回列表重新读取。';
    if (error.code === 'permission/denied') return '当前账号或所选电脑已失去授权，请重新核对。';
    if (error.status < 500) return '请核对表单、电脑范围和凭据确认项。';
  }
  return '服务暂不可用，操作结果未知。请先重新读取通道，避免重复提交。';
}

const eventNames = (kinds: readonly (keyof typeof KIND_LABELS)[]) => kinds.map(kind => KIND_LABELS[kind]).join('、') || '不订阅';
function hostName(hosts: Host[], id: string): string {
  const host = hosts.find(h => h.hostId === id);
  return host?.eligible ? host.displayName : `${id}（授权失效或策略未生效，暂不投递）`;
}
function summary(item: WebhookView | WebhookSaveRequest, hosts: Host[], prior?: WebhookView): string {
  const { bots, groups } = effectiveWebhookEvents(item, prior);
  const scope = item.hostIds.length ? item.hostIds.map(id => hostName(hosts, id)).join('、') : '全部已授权电脑（含未来新增）';
  const ids = item.hostIds.length ? `<details><summary>核对 ${item.hostIds.length} 台电脑标识</summary>${item.hostIds.map(id =>
    `<div>${escape(hostName(hosts, id))} ${code(id)}</div>`).join('')}</details>` : '';
  return rows([
    ['电脑范围', `${escape(scope)}${ids}`], ['DSH 事件', eventNames(item.kinds)],
    ['Bot 事件', item.includeBots === undefined ? `沿用旧规则 · ${eventNames(bots)}` : item.includeBots ? eventNames(bots) : '已关闭'],
    ['群聊事件', item.includeGroups === undefined ? '未设置 · 不订阅' : item.includeGroups ? eventNames(groups) : '已关闭'],
    ['触发策略', `${item.whenOfflineOnly ? '仅手机离线时' : '始终发送'} · ${item.cooldownSeconds ? `冷却 ${item.cooldownSeconds} 秒` : '无冷却'}`],
  ]);
}

function outbound(channel: WebhookChannel): string {
  return `<p>${CHANNEL_HINTS[channel]}</p><p class="muted">${channel === 'generic'
    ? '外发事件、时间、标题和通用摘要。电脑事件含主机 ID 和名称，Bot 事件含节点 ID、Bot ID 和显示名，群聊事件含节点 ID、群 ID、群类型和显示名。'
    : '外发事件类型、时间及电脑、Bot 或协作群的显示名称。'}个人群仅显示“个人群聊”。不发送会话正文、命令、文件、审批详情或成员私密信息。</p>`;
}

function alertBox(): string {
  return `<p data-wh-error role="alert" tabindex="-1" hidden><span></span> <a href="${routes.list}">重新读取通道</a></p>`;
}

function card(item: WebhookView, options: Options, csrf: string): string {
  const { enabled, now, hosts } = options;
  const circuit = item.circuitOpenUntil !== null && item.circuitOpenUntil > now;
  const status = !enabled ? '全局关闭' : !item.enabled ? '已停用' : circuit ? '已熔断' : item.lastErrorCode ? '最近异常' : '已启用';
  const label = `${escape(item.name)} · ${CHANNEL_LABELS[item.channel]} · ${code(item.urlMask)}`;
  const details: [string, string][] = [
    ['通道类型', CHANNEL_LABELS[item.channel]], ['脱敏目标', code(item.urlMask)],
    ['密钥 / Token', (item.hasSecret ? '已配置' : '未配置') + (item.channel === 'wecom' ? ' · 此类型不使用独立密钥' : '')],
    ['最近受理', time(item.lastDeliveredAt, '暂无记录')],
  ];
  if (!enabled) details.unshift(['单通道设置', item.enabled ? '已启用，当前停发' : '已停用']);
  if (item.lastFailedAt) details.push(['最近失败', time(item.lastFailedAt)]);
  if (item.lastErrorCode) details.push(['最近异常', `${escape(ERROR_LABELS[item.lastErrorCode])} ${code(item.lastErrorCode)}`]);
  if (item.consecutiveFailures) details.push(['失败计数', `连续失败 ${item.consecutiveFailures} 次`]);
  if (circuit) details.push(['暂停自动投递至', time(item.circuitOpenUntil)]);
  const confirm = (action: 'test' | 'delete', text: string) => `<form method="post" action="${routes[action]}" data-wh="${action}">
    ${hidden('csrf', csrf)}${hidden('webhookId', item.webhookId)}${hidden('revision', options.revision)}
    <button type="submit" class="${action === 'delete' ? 'button-danger' : 'button-primary'}">${text}</button></form>`;
  return `<article class="panel" id="${item.webhookId}">
    <div class="split"><h3>${escape(item.name)} <span class="pill ${!enabled || !item.enabled ? 'off' : circuit || item.lastErrorCode ? 'pending' : 'active'}">${status}</span></h3>
    ${enabled ? `<a id="wh-edit-${item.webhookId}" class="button button-primary" href="${routes.list}/${item.webhookId}#webhook-editor">编辑</a>` : ''}</div>
    <div class="two"><div>${summary(item, hosts)}</div><div>${rows(details)}</div></div>
    ${circuit ? '<p class="notice">试发失败不会解除熔断。成功试发或保存设置会重置异常计数和熔断状态，业务投递仍需核实。</p>' : ''}
    ${alertBox()}<div class="actions">
    ${enabled ? `<details><summary>试发测试提醒</summary><p>向已保存的目标 ${label} 发送脱敏测试，停用或熔断时也会发出。成功会重置熔断并更新冷却时间。</p>
      <p>单通道每 10 秒一次，每账号每分钟最多 5 次。</p>${confirm('test', '确认试发')}</details>` : ''}
    <details><summary>通道详情</summary>${code(item.webhookId)}${outbound(item.channel)}${rows([['创建时间', time(item.createdAt)], ['修改时间', time(item.updatedAt)]])}</details>
    <details class="danger-fold"><summary>删除</summary><p>删除 ${label}（${code(item.webhookId)}）？电脑、Bot、群聊订阅及凭据将一并移除，无法恢复。</p>${confirm('delete', '确认删除')}</details></div></article>`;
}

const checked = (value: boolean) => value ? ' checked' : '';
const selected = (value: boolean) => value ? ' selected' : '';
function editor(options: Options, csrf: string): string {
  const { edit, hosts, revision, draft } = options;
  const channel = isWebhookChannel(draft?.channel) ? draft.channel : edit?.channel ?? 'feishu';
  const has = (key: string, value: boolean) => checked(draft ? draft[key] === 'yes' : value);
  const choices = (key: keyof typeof groups, values: readonly string[]) => groups[key].map((kind, i) =>
    `<label><input type="checkbox" name="${key}${i}" value="yes"${has(`${key}${i}`, values.includes(kind))}> ${KIND_LABELS[kind]}</label>`).join('');
  const toggle = (key: 'includeBots' | 'includeGroups', label: string) => {
    const original = mode(edit?.[key]), current = draft?.[key] ?? (edit ? original : 'off');
    return `<label>${label}<select name="${key}">${original === 'legacy' ? `<option value="legacy"${selected(current === 'legacy')}>${key === 'includeBots' ? '沿用旧规则' : '未设置 · 不订阅'}</option>` : ''}
      <option value="off"${selected(current === 'off')}>关闭</option><option value="on"${selected(current === 'on')}>开启并选择事件</option></select></label>`;
  };
  const hostIds = edit?.hostIds ?? [];
  const all = draft ? draft.range === 'all' : !hostIds.length;
  const candidates = [...new Set([...hosts.filter(h => h.eligible).map(h => h.hostId), ...hostIds])];
  return `<form id="wh-editor-form" method="post" action="${routes.save}" data-wh="preview" autocomplete="off">
    ${hidden('csrf', csrf)}${hidden('revision', revision)}${hidden('snapshot', options.stamp(revision))}${hidden('stage', 'preview')}${edit ? hidden('webhookId', edit.webhookId) : ''}
    <div class="two"><label for="wh-name">通道名称<input id="wh-name" name="name" maxlength="${WEBHOOK_MAX_NAME_LENGTH}" value="${escape(draft?.name ?? edit?.name ?? '')}" required></label>
    <label for="wh-channel">通道类型<select id="wh-channel" name="channel" data-original="${edit?.channel ?? 'feishu'}">${WEBHOOK_CHANNELS.map(ch =>
      `<option value="${ch}" data-hint="${CHANNEL_HINTS[ch]}"${selected(channel === ch)}>${CHANNEL_LABELS[ch]}</option>`).join('')}</select></label></div>
    <details id="wh-target" class="fold"${!edit || draft ? ' open' : ''}><summary>目标与密钥 · ${edit?.hasSecret ? '已配置密钥' : '未配置密钥'}</summary>
      ${edit ? `<p>当前目标 ${code(edit.urlMask)}。地址和密钥分别留空可沿用原值。</p>` : ''}
      <p id="wh-hint">${CHANNEL_HINTS[channel]}</p>
      <label for="wh-url">Webhook URL（公网 HTTPS）<input type="url" id="wh-url" name="url" maxlength="${WEBHOOK_MAX_URL_LENGTH}" spellcheck="false" autocomplete="off"${edit ? '' : ' required'}></label>
      <label for="wh-secret">签名密钥或 App Token（Gotify 必填）<input type="password" id="wh-secret" name="secret" maxlength="${WEBHOOK_MAX_SECRET_LENGTH}" autocomplete="new-password"></label>
      ${edit?.hasSecret ? `<label><input type="checkbox" name="clearSecret" value="yes"${has('clearSecret', false)}> 清除现有密钥</label>` : ''}
      <small>更换目标或类型时请核对凭据归属。清除与填入新密钥不能同时选择。</small></details>
    <fieldset class="bot-fieldset"><legend>电脑范围</legend>
      <label for="wh-range">选择方式<select id="wh-range" name="range"><option value="subset"${selected(!all)}>仅限指定电脑</option><option value="all"${selected(all)}>全部已授权电脑（含未来新增）</option></select></label>
      ${!hosts.some(h => h.eligible) ? '<p>暂无可投递的电脑。选择全部会包括以后获授权的电脑。</p>' : ''}
      <div class="checks" id="wh-hosts">${candidates.map(id => `<label><input type="checkbox" name="${hostKey(id)}" value="${escape(id)}"${checked(draft ? draft[hostKey(id)] === id : hostIds.includes(id))}> ${escape(hostName(hosts, id))}<small>${code(id)}</small></label>`).join('')}</div>
      <small>最多指定 ${WEBHOOK_MAX_HOST_IDS} 台。仅投递给当前授权和策略均有效的电脑。</small>
    </fieldset>
    <fieldset class="bot-fieldset"><legend>订阅事件 · 三类来源至少选一项</legend>
      <h4>DSH 电脑</h4><div class="checks">${choices('kind', edit?.kinds ?? ['approval/request', 'question/request'])}</div>
      ${toggle('includeBots', 'Bot 提醒')}<div class="checks" id="wh-bots">${choices('bot', edit?.botKinds ?? (edit?.includeBots ? BOT_WEBHOOK_KINDS : []))}</div>
      ${edit?.includeBots === undefined ? '<small>旧规则仅在全部电脑下生效。待审批兼收 Bot 确认，回合完成兼收 Bot 回合结束和定时触发。</small>' : ''}
      ${toggle('includeGroups', '群聊提醒')}<div class="checks" id="wh-groups">${choices('group', edit?.groupKinds ?? (edit?.includeGroups ? BOT_GROUP_PUSH_KINDS : []))}</div>
      <small>群确认仅限个人群。协作群复核成员资格并排除发送者。</small>
    </fieldset>
    <div class="checks"><label><input type="checkbox" name="enabled" value="yes"${has('enabled', edit?.enabled ?? true)}> 启用通道</label>
      <label><input type="checkbox" name="whenOfflineOnly" value="yes"${has('whenOfflineOnly', edit?.whenOfflineOnly ?? true)}> 仅手机离线时发送</label></div>
    <label for="wh-cooldown">冷却间隔（秒）<input id="wh-cooldown" name="cooldownSeconds" type="number" min="0" max="${WEBHOOK_MAX_COOLDOWN_SECONDS}" step="1" value="${escape(draft?.cooldownSeconds ?? edit?.cooldownSeconds ?? 0)}"></label>
    <small>留空或 0 表示无冷却，最多 ${WEBHOOK_MAX_COOLDOWN_SECONDS} 秒。三类事件与试发共用最近受理时间。</small>
    <div class="drawer-actions"><button class="button-primary" type="submit">核对变更</button></div>
  </form>`;
}

function review(options: Options): string {
  const { form, payload, intent } = options.preview!;
  const { edit, hosts } = options;
  const impact = webhookImpact(edit, payload);
  const secret = payload.clearSecret ? '清除' : payload.secret ? '使用新凭据' : edit?.hasSecret ? '沿用原密钥' : '未配置';
  const target = payload.url ? maskWebhookUrl(payload.url) : edit!.urlMask;
  const safeFields = Object.entries(form).filter(([key]) => !['url', 'secret', 'stage', 'intent', 'confirmScope', 'confirmReuse'].includes(key));
  const heading = (name: string, channel: WebhookChannel, enabled: boolean) => `<h3>${escape(name)} · ${CHANNEL_LABELS[channel]} · ${enabled ? '启用' : '停用'}</h3>`;
  return `<form id="wh-review" method="post" action="${routes.save}" data-wh="save" autocomplete="off">
    ${safeFields.map(([name, value]) => hidden(name, value)).join('')}${hidden('stage', 'save')}${hidden('intent', intent)}
    ${heading(payload.name, payload.channel, payload.enabled)}${summary(payload, hosts, edit)}
    ${rows([['脱敏目标', code(target)], ['密钥 / Token', secret]])}
    ${edit ? `<details class="fold"><summary>保存前</summary>${heading(edit.name, edit.channel, edit.enabled)}${summary(edit, hosts)}${code(edit.urlMask)} · ${edit.hasSecret ? '已配置密钥' : '未配置密钥'}</details>` : ''}
    ${impact.scope ? `<p class="notice">${impact.wider ? '电脑范围将扩大，新增电脑可能产生提醒。' : '电脑范围或订阅事件将变化。'}请对照保存前的范围。</p>
      <label><input type="checkbox" name="confirmScope" value="yes" required> ${impact.wider ? '确认接收新增电脑的提醒' : '确认调整通知范围'}</label>` : ''}
    ${impact.reuse ? '<label><input type="checkbox" name="confirmReuse" value="yes" required> 已核实新目标可信，并确认沿用原密钥</label>' : ''}
    ${edit && (impact.changedTarget || edit.enabled !== payload.enabled) ? '<p>更换目标、类型或切换启用状态会作废三类待发提醒，重新开启不会恢复旧队列。</p>' : ''}
    ${outbound(payload.channel)}
    ${edit ? '<p>保存将重置连续失败、最近异常和熔断状态，不代表业务投递已恢复。</p>' : ''}
    <div data-reenter>${payload.url || payload.secret ? '<p>页面不回显新凭据，请再次输入刚核对的值。</p>' : ''}
      ${payload.url ? '<label>再次输入目标地址<input type="url" name="url" autocomplete="off" required></label>' : hidden('url', '')}
      ${payload.secret ? '<label>再次输入新密钥<input type="password" name="secret" autocomplete="new-password" required></label>' : hidden('secret', '')}</div>
    <div class="drawer-actions"><a class="button" data-wh-back href="${routes.list}/${edit?.webhookId ?? 'new'}#webhook-editor">返回修改</a>
      <button class="button-primary" type="submit">保存配置</button></div></form>`;
}

function result(options: Options): string {
  const { receipt, error } = options;
  if (error) return `<p id="webhook-result" tabindex="-1" autofocus role="alert"><span data-wh-message>${escape(error)}</span> <a href="${routes.list}">重新读取通道</a></p>`;
  if (!receipt) return '';
  const item = options.webhooks.find(h => h.webhookId === receipt.id);
  const detail = receipt.detail;
  const failed = receipt.event === 'webhook.test' && !detail?.ok;
  const message = receipt.event === 'webhook.delete' ? '通道已删除。'
    : receipt.event !== 'webhook.test' ? '配置已保存，未发送提醒。'
      : !failed ? '接收服务已受理测试提醒。请在终端核实是否实际显示。'
        : `试发未获受理回执。${ERROR_LABELS[detail?.errorCode ?? 'network_error']}（${detail?.errorCode ?? 'network_error'}${detail?.httpStatus ? `，HTTP ${detail.httpStatus}` : ''}）。`;
  return `<p id="webhook-result" tabindex="-1" autofocus ${failed ? 'role="alert"' : 'class="notice" role="status"'}>${escape(message)} ${time(receipt.at)} · ${item ? `<a href="#${item.webhookId}">查看当前设置 · ${escape(item.name)}</a>` : code(receipt.id)}</p>`;
}

export function consoleWebhooks(context: ConsoleContext, options: Options): string {
  const { enabled, webhooks, edit, preview } = options;
  const full = webhooks.length >= WEBHOOK_MAX_PER_ACCOUNT;
  const canEdit = enabled && options.open && (!!edit || !full);
  const close = `${routes.list}#wh-${edit ? `edit-${edit.webhookId}` : 'new'}`;
  const drawer = canEdit ? `<dialog class="drawer drawer-wide" data-drawer-dialog id="webhook-editor" aria-labelledby="wh-title" open>
    <div class="drawer-head"><h2 id="wh-title" tabindex="-1">${preview ? '核对通知范围' : edit ? '编辑通知通道' : '新增通知通道'}</h2>
      <a class="button button-quiet" data-close href="${close}">取消</a></div>
    ${edit ? `<small>原通道 ${escape(edit.name)} · ${code(edit.webhookId)}</small>` : ''}
    ${result(options)}${alertBox()}${preview ? review(options) : editor(options, context.csrf)}
    </dialog>` : '';
  const actions = `<span class="muted">本人通道 ${webhooks.length} / ${WEBHOOK_MAX_PER_ACCOUNT}</span>${enabled && !full
    ? `<a id="wh-new" class="button button-primary" href="${routes.list}/new#webhook-editor">新增通道</a>` : ''}`;
  const rules = `<details class="fold"><summary>投递规则与限制</summary><p>仅允许公网 HTTPS，拒绝重定向。列表仅显示脱敏目标。三类来源共用每通道每分钟 20 次业务发送额度，超出时排队。临时错误在有效期内最多尝试 4 次。</p>
    <p>离线策略同时参考事件来源的在线标记和账号轻量事件流。试发只验证接收服务，不能核实业务授权、手机通知权限或实际展示。</p>
    <p>连续 5 次最终失败后暂停自动投递，依次等待 5、15、60 分钟。成功试发会更新冷却时间并解除熔断。</p>
    ${context.principal.account.role === 'admin' ? '<p>本人启用且未熔断的通道还接收签名信任状态告警，不受电脑筛选、离线策略和业务冷却限制。</p>' : ''}</details>`;
  return page('通知通道', `${canEdit ? '' : result(options)}${!enabled ? '<p role="alert" data-wh-off>Gateway 已全局关闭提醒。暂时无法新增、编辑或试发，仍可查看和删除。</p>'
    : full ? '<p class="notice">已达到本人通道上限。请先管理已有通道。</p>' : ''}
    ${webhooks.map(item => card(item, options, context.csrf)).join('') || `<div class="empty"><strong>尚未配置通知通道</strong><p>${enabled ? '点“新增通道”配置飞书、企业微信、钉钉、Bark、Gotify 或通用 Webhook。' : '服务恢复后可新增通道。'}</p></div>`}
    ${rules}<a href="${CONSOLE_ROUTES.me}">返回个人中心</a>${drawer}`, context, CONSOLE_ROUTES.myWebhooks, `<script>${WEBHOOK_SCRIPT}</script>`, actions);
}
