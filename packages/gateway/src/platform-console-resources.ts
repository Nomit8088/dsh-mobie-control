import type { PlatformAccount } from './platform-auth.ts';
import { accountLabel, code, consoleTable, escape, hidden, operationForm, page, rows, time, type ConsoleContext } from './platform-console.ts';
import { hostPath, link, operationPath, section, userPath } from './platform-console-control.ts';
import type { ConsoleHostAccess } from './platform-control.ts';
import type { ResourceOperation, ResourceView } from './platform-resources.ts';

const availability = { online: '可用', offline: '离线', removed: '已移除' };
const states = { pending: '待实例同步', unknown: '等待核实', applied: '已生效', failed: '失败', removed: '资源已移除' };
const resourcePath = (hostId: string, resourceId: string) => `${hostPath(hostId)}/resources/${resourceId}`;
const manage = (r: ResourceView) => link(resourcePath(r.hostId, r.resourceId), '管理访问');
const accountLink = (id: string, accounts: readonly PlatformAccount[]) => {
  const account = accounts.find(account => account.accountId === id);
  return link(userPath(id), account ? accountLabel(account) : id);
};

export function resourceChanges(operations: ResourceOperation[], resources: ResourceView[], accounts: readonly PlatformAccount[]): string {
  return consoleTable('资源访问变更', ['时间', '资源', '账号', '变更', '状态', '操作记录'], operations.map(op => [time(op.requestedAt),
    link(resourcePath(op.hostId, op.resourceId), resources.find(r => r.hostId === op.hostId && r.resourceId === op.resourceId)?.displayName ?? op.resourceId),
    accountLink(op.accountId, accounts), op.granted ? '授予访问' : '撤销访问', states[op.state], link(operationPath(op.operationId), '查看详情')]), '暂无资源访问变更。');
}

function drawer(context: ConsoleContext, hostName: string, resource: ResourceView, accounts: readonly PlatformAccount[], access: ConsoleHostAccess,
  operations: ResourceOperation[]): string {
  const entries = accounts.flatMap(account => {
    const grant = resource.grants.find(entry => entry.accountId === account.accountId);
    if (account.status !== 'active' && !grant?.applied && !grant?.pendingOperationId) return [];
    const member = access.members.some(entry => entry.accountId === account.accountId && entry.current);
    const label = accountLabel(account);
    const pending = grant?.pendingOperationId;
    const fields = hidden('resourceId', resource.resourceId) + hidden('accountId', account.accountId) + hidden('granted', grant?.applied ? 'no' : 'yes');
    const form = operationForm(context.csrf, 'resource.grant.set', resource.hostId, resource.revision, fields, grant?.applied ? '确认撤销' : '授予访问');
    const action = pending ? link(operationPath(pending), states[operations.find(op => op.operationId === pending)?.state ?? 'pending'])
      : resource.status === 'removed' ? '资源已移除' : grant?.applied ? `<details><summary>撤销访问</summary><div class="confirm"><p>撤销${escape(label)}对${escape(resource.displayName)}的访问？</p>${form}<button type="button" hidden data-cancel>取消</button></div></details>` : form;
    return [`<div class="line" data-account="${escape(`${label} ${account.accountId}`)}"><p><strong>${escape(label)}</strong><small>${member ? 'DSH 实例成员' : '仅资源访问'} · ${grant?.applied ? '已授权' : '未授权'}</small></p>${action}</div>`];
  });
  return `<dialog class="drawer" open closedby="any" aria-labelledby="resource-title"><div class="split"><strong>管理访问</strong><a data-close autofocus href="${hostPath(resource.hostId)}/resources">关闭</a></div><p>${escape(hostName)}</p><h2 id="resource-title">${escape(resource.displayName)}</h2><p>每次提交仅变更一个账号对该资源的访问权。</p><label>查找有效账号 <input type="search" placeholder="输入账号名称"></label>${entries.join('')}<p data-empty role="status"${entries.length ? ' hidden' : ''}>没有匹配的账号</p></dialog>`;
}

export function resourcePanel(context: ConsoleContext, hostId: string, hostName: string, resources: ResourceView[], operations: ResourceOperation[], accounts: readonly PlatformAccount[], access: ConsoleHostAccess, selected?: ResourceView, emptyReportAt: number | null = null): string {
  return section(`接入资源 ／ ${resources.length}`, '<p>来源 · DSH 实例上报</p>' + consoleTable('接入资源', ['资源名称', '类型', '可用状态', '已授权账号', '操作'], resources.map(r => [
    escape(r.displayName), escape(r.resourceType), `${availability[r.status]}<small>最近上报 ${time(r.lastReportedAt)}</small>`,
    r.grants.filter(g => g.applied).map(g => accountLink(g.accountId, accounts)).join('、') || '暂无', manage(r)]), emptyReportAt === null ? '此实例尚未上报接入资源。' : `实例已上报空清单，当前没有接入资源。最近上报 ${new Date(emptyReportAt).toISOString()}`))
    + section('最近访问变更', resourceChanges(operations.slice(0, 3), resources, accounts) + link(`${hostPath(hostId)}/operations`, '全部记录 ›'))
    + (selected ? drawer(context, hostName, selected, accounts, access, operations) : '');
}

export function accountResources(accountId: string, resources: ResourceView[], hostNames: Map<string, string>, admin: boolean): string {
  const records = resources.filter(r => r.grants.some(g => g.accountId === accountId && g.applied)).map(r => [escape(r.displayName),
    escape(hostNames.get(r.hostId) ?? r.hostId), availability[r.status], ...(admin ? [manage(r)] : [])]);
  return section('可访问资源', consoleTable('可访问资源', ['资源名称', '所属实例', '可用状态', ...(admin ? ['操作'] : [])], records, '暂无已生效的资源授权。'));
}

export function resourceResult(context: ConsoleContext, op: ResourceOperation): string {
  return page('资源访问变更', rows([['操作 ID', code(op.operationId)], ['资源', link(resourcePath(op.hostId, op.resourceId), op.resourceId)],
    ['账号', link(userPath(op.accountId), op.accountId)], ['请求动作', op.granted ? '授予访问' : '撤销访问'], ['操作状态', states[op.state]],
    ['提交人', link(userPath(op.actorAccountId), op.actorAccountId)], ['提交时间', time(op.requestedAt)], ['期望修订', code(op.expectedRevision)],
    ['目标修订', code(op.revision)], ['实例回执', op.ack ? code(op.ack.status) : '等待回执'], ['回执时间', time(op.ackAt)]])
    + `<p>${link(operationPath(op.operationId), '刷新操作状态')} · ${link(`/console/audit/${op.operationId}`, '查看审计事件')}</p>`, context, '/console/operations');
}
