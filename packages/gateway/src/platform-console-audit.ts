import { isNasResourceId, isWebhookId } from '@dsh-mobile/protocol';
import { code, CONSOLE_ROUTES as routes, escape, form, page, time, type ConsoleContext } from './platform-console.ts';
import { link, operationPath, section } from './platform-console-control.ts';
import { accountCheck, hostIdCheck, operationIdCheck, registrationCheck } from './platform-http-wire.ts';
import type { PlatformStore } from './platform-store.ts';

export const auditIdCheck = (value: unknown): value is string => accountCheck(value) || hostIdCheck(value) || registrationCheck(value) || operationIdCheck(value) || isNasResourceId(value) || isWebhookId(value);

type AuditRow = {
  at: number;
  event: string;
  actor: string;
  subject: string | null;
  detail: string | null;
  operation_id: string | null;
  affected_account: string | null;
  result_digest: string | null;
};

function summary(row: AuditRow): string {
  const { detail, operation_id: operationId } = row;
  const resultLink = operationId ? link(operationPath(operationId), operationId) : '';
  if (row.event === 'control.ack' && detail && ['applied', 'blocked', 'failed', 'unknown'].includes(detail)) {
    const digest = row.result_digest && /^[0-9a-f]{64}$/.test(row.result_digest) ? ` · 结果摘要 ${code(row.result_digest)}` : '';
    const states: Record<string, string> = { applied: '已生效', blocked: '已阻止', failed: '失败', unknown: '结果未知' };
    return `Bridge ${states[detail]}${digest}${resultLink ? ` · ${resultLink}` : ''}`;
  }
  if (row.event === 'control.submit' && operationIdCheck(detail)) return resultLink || code(detail);
  if ((row.event === 'control.login-revocation' || row.event === 'session-share.issue') && operationIdCheck(detail)) {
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
      if (operationIdCheck(operationId) && accountCheck(ownerAccountId)) return `${resultLink || code(operationId)} · 所有者 ${code(ownerAccountId)}`;
    } catch { /* A malformed detail is omitted. */ }
  }
  if ((row.event === 'nas.grant' || row.event === 'nas.revoke') && accountCheck(detail)) return `账号 ${link(`${routes.users}/${detail}`, detail)}`;
  if ((row.event === 'nas.path.enable' || row.event === 'nas.path.remove') && hostIdCheck(detail)) return `读取实例 ${link(`${routes.instances}/${detail}`, detail)}`;
  if (row.event === 'account.update' && detail) {
    try {
      const { role, status } = JSON.parse(detail) as { role?: unknown; status?: unknown };
      if ((role === 'admin' || role === 'user') && (status === 'active' || status === 'disabled' || status === 'invited')) return `${role} · ${status}`;
    } catch { /* A malformed detail is omitted. */ }
  }
  return '';
}

export function consoleAudit(context: ConsoleContext, store: PlatformStore, id?: string): string {
  const revocation = `json_extract(d.body,'$.kind')='login-revocation'`;
  const revocationAccount = `CASE WHEN ${revocation} THEN json_extract(d.body,'$.revocation.accountId') END`;
  const recent = `SELECT a.at,a.event,a.actor,a.subject,a.detail,
      coalesce(o.operation_id, CASE WHEN ${revocation} AND d.parent_operation_id IS NULL THEN d.operation_id END) AS operation_id,
      coalesce(r.account_id, ${revocationAccount}) AS affected_account,
      CASE WHEN a.event='control.ack' AND a.detail=json_extract(d.ack,'$.status')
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
    const extra = summary(row);
    const subject = row.subject ? ` · 对象 ${code(row.subject)}` : '';
    const account = row.affected_account ? ` · 受影响账号 ${code(row.affected_account)}` : '';
    return `${time(row.at)} · ${code(row.event)} · 操作者 ${code(row.actor)}${subject}${account}${extra ? ` · ${extra}` : ''}`;
  });
  const filter = form(routes.audit, context.csrf,
    `<p><label for="audit-subject">账号、实例、手机登记、NAS 或操作 ID</label><input id="audit-subject" name="subject" value="${escape(id ?? '')}" required maxlength="34" spellcheck="false" autocomplete="off"></p>`, '查询审计事件');
  const auditList = events.length ? `<ul class="audit-list">${events.map(item => `<li>${item}</li>`).join('')}</ul>` : '<p>暂无匹配的审计事件。</p>';
  return page('审计日志', section('查询审计', `<search>${filter}</search>`)
    + section(id ? `${id} 的事件` : '最近事件', auditList), context, routes.audit);
}
