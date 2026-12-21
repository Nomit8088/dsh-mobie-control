import { isNasResourceId, isWebhookId } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import { code, CONSOLE_ROUTES as routes, escape, form, icon, page, time, type ConsoleContext } from './platform-console.ts';
import { link, operationPath, section } from './platform-console-control.ts';
import type { ConsoleHost, ConsolePhone } from './platform-control.ts';
import { accountCheck, hostIdCheck, operationIdCheck, registrationCheck } from './platform-http-wire.ts';
import type { ConsoleNas } from './platform-nas.ts';
import type { PlatformStore } from './platform-store.ts';

export const auditIdCheck = (value: unknown): value is string =>
  accountCheck(value) || hostIdCheck(value) || registrationCheck(value) || operationIdCheck(value) || isNasResourceId(value) || isWebhookId(value);

export interface AuditLookups {
  readonly accounts?: readonly PlatformAccount[];
  readonly hosts?: readonly ConsoleHost[];
  readonly phones?: readonly ConsolePhone[];
  readonly nas?: readonly ConsoleNas[];
}

type AuditRow = {
  at: number;
  event: string;
  actor: string;
  subject: string | null;
  detail: string | null;
  operation_id: string | null;
  affected_account: string | null;
  result_digest: string | null;
  operation_status: string | null;
  delivery_id: string | null;
};

const eventLabels: Record<string, string> = {
  'account.create': '创建账号',
  'account.activate': '激活账号',
  'account.reinvite': '重新签发激活码',
  'account.reset-password': '签发密码重置码',
  'account.password.change': '修改密码',
  'account.profile.update': '更新账号资料',
  'account.update': '更新账号权限/状态',
  'auth.login': '账号登录',
  'auth.logout': '退出登录',
  'instance.register': '电脑实例登记',
  'instance.alias.set': '重命名电脑实例',
  'registration.create': '手机发起登记',
  'registration.alias.set': '重命名手机',
  'control.submit': '提交控制操作',
  'control.ack': '电脑回执确认',
  'control.rejected': '控制请求被拒绝',
  'control.login-revocation': '下发登录撤销',
  'fixed-owner.whole-domain-consent': '确认固定所有者整域授权',
  'session-share.issue': '签发会话共享回执',
  'nas.create': '登记 NAS 目录',
  'nas.grant': '授予 NAS 读取权',
  'nas.revoke': '撤销 NAS 读取权',
  'nas.path.enable': '添加 NAS 读取电脑',
  'nas.path.remove': '移除 NAS 读取电脑',
  'bot.node.register': 'Bot 节点登记',
  'bot.node.approval': '审核 Bot 节点',
  'bot.node.approval.set': '审核 Bot 节点',
  'bot.node.status': '更新 Bot 节点状态',
  'bot.node.status.set': '更新 Bot 节点状态',
  'bot.node.key.rotate': '轮换 Bot 节点密钥',
  'bot.node.alias.set': '重命名 Bot 节点',
  'bot.node.report': 'Bot 节点上报模型与能力',
  'bot.account.policy.set': '更新账号 Bot 权限与配额',
  'bot.personal.create': '创建用户 Bot',
  'bot.personal.update': '更新用户 Bot',
  'bot.personal.delete': '删除用户 Bot',
  'bot.personal.disable': '停用用户 Bot',
  'bot.personal.enable': '启用用户 Bot',
  'trust.health': '签名信任状态变更',
};

function labelLookup(lookups: AuditLookups | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const account of lookups?.accounts ?? []) map.set(account.accountId, `${account.displayName} (@${account.username})`);
  for (const host of lookups?.hosts ?? []) map.set(host.host.hostId, host.displayName);
  for (const phone of lookups?.phones ?? []) map.set(phone.registrationId, phone.alias ?? `手机 · ${phone.deviceId.slice(-8)}`);
  for (const nas of lookups?.nas ?? []) map.set(nas.resourceId, nas.displayName);
  return map;
}

function formatIdentity(id: string, names: ReadonlyMap<string, string>): string {
  const friendly = names.get(id);
  return friendly ? `${code(id)} <span class="muted">(${escape(friendly)})</span>` : code(id);
}

function summary(row: AuditRow, names: ReadonlyMap<string, string>): string {
  const { detail, operation_id: operationId } = row;
  const resultLink = operationId ? link(operationPath(operationId), operationId) : '';
  if (row.event === 'control.ack' && detail && ['applied', 'blocked', 'failed', 'unknown'].includes(detail)) {
    const digest = row.result_digest && /^[0-9a-f]{64}$/.test(row.result_digest) ? ` · 结果摘要 ${code(row.result_digest)}` : '';
    const states: Record<string, string> = { applied: '已生效', blocked: '已阻止', failed: '失败', unknown: '结果未知' };
    return `Bridge ${states[detail]}${digest}${resultLink ? ` · ${resultLink}` : ''}${row.delivery_id ? '' : ' · 仅存审计，投递明细不可用'}`;
  }
  if (row.event === 'control.submit' && operationIdCheck(detail)) {
    const status = row.operation_status;
    return `${resultLink || code(detail)} · 操作状态 ${status ? code(status) : '无记录'}`;
  }
  if ((row.event === 'control.login-revocation' || row.event === 'session-share.issue') && operationIdCheck(detail)) {
    if (row.event === 'control.login-revocation' && !row.delivery_id) return `${code(detail)} · 仅存审计，投递明细不可用`;
    return operationId === detail ? resultLink : `${code(detail)}${resultLink ? ` · ${resultLink}` : ''}`;
  }
  if (row.event === 'control.rejected' && detail) {
    try {
      const { operationId, reason } = JSON.parse(detail) as { operationId?: unknown; reason?: unknown };
      if (operationIdCheck(operationId) && typeof reason === 'string' && /^[a-z/-]{1,64}$/.test(reason)) return `${code(operationId)} · ${code(reason)}`;
    } catch { /* A malformed detail is omitted. */ }
  }
  if (row.event === 'fixed-owner.whole-domain-consent' && detail) {
    try {
      const { operationId, ownerAccountId } = JSON.parse(detail) as { operationId?: unknown; ownerAccountId?: unknown };
      if (operationIdCheck(operationId) && accountCheck(ownerAccountId)) return `${resultLink || code(operationId)} · 所有者 ${formatIdentity(ownerAccountId, names)}`;
    } catch { /* A malformed detail is omitted. */ }
  }
  if ((row.event === 'nas.grant' || row.event === 'nas.revoke') && accountCheck(detail)) {
    const friendly = names.get(detail);
    return `账号 ${link(`${routes.users}/${detail}`, friendly ? `${friendly} · ${detail}` : detail)}`;
  }
  if ((row.event === 'nas.path.enable' || row.event === 'nas.path.remove') && hostIdCheck(detail)) {
    const friendly = names.get(detail);
    return `读取实例 ${link(`${routes.instances}/${detail}`, friendly ? `${friendly} · ${detail}` : detail)}`;
  }
  if (row.event === 'account.update' && detail) {
    try {
      const { role, status } = JSON.parse(detail) as { role?: unknown; status?: unknown };
      if ((role === 'admin' || role === 'user') && (status === 'active' || status === 'disabled' || status === 'invited')) return `${role} · ${status}`;
    } catch { /* A malformed detail is omitted. */ }
  }
  return '';
}

export function consoleAudit(context: ConsoleContext, store: PlatformStore, id?: string, lookups?: AuditLookups): string {
  const names = labelLookup(lookups);
  const revocation = `json_extract(CASE WHEN json_valid(d.body) THEN d.body END,'$.kind')='login-revocation'`;
  const revocationAccount = `CASE WHEN ${revocation} THEN json_extract(d.body,'$.revocation.accountId') END`;
  const recent = `SELECT a.at,a.event,a.actor,a.subject,a.detail,d.operation_id AS delivery_id,
      coalesce(o.operation_id, CASE WHEN ${revocation} AND d.parent_operation_id IS NULL THEN d.operation_id END) AS operation_id,
      coalesce(r.account_id, ${revocationAccount}) AS affected_account,
      json_extract(CASE WHEN json_valid(o.body) THEN o.body END,'$.status') AS operation_status,
      CASE WHEN a.event='control.ack' AND a.detail=json_extract(CASE WHEN json_valid(d.ack) THEN d.ack END,'$.status')
        THEN json_extract(d.ack,'$.resultDigest') END AS result_digest
    FROM platform_audit a
    LEFT JOIN platform_control_outbox d ON d.host_id=CASE a.event WHEN 'control.ack' THEN a.actor WHEN 'control.login-revocation' THEN a.subject END
      AND d.operation_id=CASE a.event WHEN 'control.ack' THEN a.subject WHEN 'control.login-revocation' THEN a.detail END
    LEFT JOIN platform_control_operations o ON o.operation_id=coalesce(d.parent_operation_id, CASE a.event
      WHEN 'control.ack' THEN a.subject WHEN 'control.submit' THEN a.detail
      WHEN 'fixed-owner.whole-domain-consent' THEN json_extract(CASE WHEN json_valid(a.detail) THEN a.detail END,'$.operationId') END)
    LEFT JOIN platform_control_phones r ON json_extract(o.body,'$.type') IN ('registration.approval.set','registration.status.set')
      AND r.registration_id=json_extract(o.body,'$.payload.registrationId')`;
  const order = 'ORDER BY a.id DESC LIMIT 100';
  const matches = id ? store.db.prepare(`${recent}
    WHERE a.actor=$id OR a.subject=$id OR a.detail=$id OR o.operation_id=$id
      OR r.account_id=$id OR r.registration_id=$id OR ${revocationAccount}=$id
      OR json_extract(CASE WHEN json_valid(a.detail) THEN a.detail END,'$.operationId')=$id
      OR json_extract(o.body,'$.requestedBy')=$id OR json_extract(o.body,'$.payload.accountId')=$id
      OR json_extract(o.body,'$.payload.ownerAccountId')=$id OR o.host_id=$id
      OR (a.event='control.submit' AND EXISTS (SELECT 1 FROM platform_control_outbox p
        WHERE p.parent_operation_id=o.operation_id AND p.host_id=$id)) ${order}`)
    .all({ $id: id }) : store.db.prepare(`${recent} ${order}`).all();

  const events = (matches as AuditRow[]).map(row => {
    const extra = summary(row, names);
    const title = eventLabels[row.event] ? `<strong>${escape(eventLabels[row.event])}</strong> ` : '';
    const subject = row.subject ? ` · 对象 ${formatIdentity(row.subject, names)}` : '';
    const account = row.affected_account ? ` · 受影响账号 ${formatIdentity(row.affected_account, names)}` : '';
    return `${time(row.at)} · ${title}${code(row.event)} · 操作者 ${formatIdentity(row.actor, names)}${subject}${account}${extra ? ` · ${extra}` : ''}`;
  });

  const quickOptions = [
    ...(lookups?.accounts ?? []).map(a => `<option value="${escape(a.accountId)}"${id === a.accountId ? ' selected' : ''}>账号 · ${escape(a.displayName)} (@${escape(a.username)})</option>`),
    ...(lookups?.hosts ?? []).map(h => `<option value="${escape(h.host.hostId)}"${id === h.host.hostId ? ' selected' : ''}>电脑 · ${escape(h.displayName)}</option>`),
    ...(lookups?.phones ?? []).map(p => `<option value="${escape(p.registrationId)}"${id === p.registrationId ? ' selected' : ''}>手机 · ${escape(p.alias ?? `手机 · ${p.deviceId.slice(-8)}`)}</option>`),
    ...(lookups?.nas ?? []).map(n => `<option value="${escape(n.resourceId)}"${id === n.resourceId ? ' selected' : ''}>NAS · ${escape(n.displayName)}</option>`),
  ];

  const picker = quickOptions.length
    ? `<p><label for="audit-quick-picker">快捷按对象筛选</label><select id="audit-quick-picker" data-audit-picker="audit-subject"><option value="">选择账号、电脑、手机或 NAS…</option>${quickOptions.join('')}</select></p>`
    : '';

  const filter = form(routes.audit, context.csrf,
    `${picker}<p><label for="audit-subject">精确查询（账号 / 实例 / 手机登记 / NAS / 操作 ID）</label><input id="audit-subject" name="subject" value="${escape(id ?? '')}" required maxlength="34" spellcheck="false" autocomplete="off" placeholder="从上方下拉选择，或粘贴精确 ID"></p>`, '查询审计事件');

  const clearLink = id ? `<p><a href="${routes.audit}">清除筛选，查看全部最近事件</a></p>` : '';
  const liveFilter = events.length
    ? `<div class="table-tools" hidden><label>当前列表关键词筛选<span class="search-field">${icon('search')}<input type="search" autocomplete="off" placeholder="输入姓名、设备名或动作…"></span></label><span role="status"></span></div>`
    : '';
  const auditList = events.length
    ? `<div data-list-filter>${liveFilter}<ul class="audit-list">${events.map(item => `<li>${item}</li>`).join('')}</ul><p class="empty filter-empty" hidden>没有匹配的审计事件。</p></div>`
    : '<p>暂无匹配的审计事件。</p>';
  const titleHeading = id ? `${names.get(id) ? `${names.get(id)} (${id})` : id} 的事件` : '最近事件（最多 100 条）';
  return page('审计日志', section('查询审计', `<search>${filter}${clearLink}</search>`)
    + section(titleHeading, auditList), context, routes.audit);
}
