import type { PlatformAccount } from './platform-auth.ts';
import { accountLabel, code, consoleTable, copyButton, escape, hidden, operationForm, page, rows, time, type ConsoleContext } from './platform-console.ts';
import { hostPath, link, operationPath, section, userPath } from './platform-console-control.ts';
import type { ConsoleHostAccess } from './platform-control.ts';
import type { ResourceOperation, ResourceView } from './platform-resources.ts';

const availability = { online: '上报在线', offline: '离线', removed: '已移除' };
const states = { pending: '待实例同步', unknown: '等待核实', applied: '已生效', failed: '失败', removed: '资源已移除' };
const resourcePath = (hostId: string, resourceId: string) => `${hostPath(hostId)}/resources/${resourceId}`;
const manage = (r: ResourceView) => `<a id="${r.resourceId}" href="${resourcePath(r.hostId, r.resourceId)}">${r.status === 'removed' ? '查看历史' : '管理访问'}</a>`;
const pendingLabel = (grant: ResourceView['grants'][number]) => `${grant.desired ? '授予' : '撤销'}${grant.pendingState === 'unknown' ? '结果未知，待核实' : '待电脑回执'}`;
const rowLabel = (r: ResourceView) => `${r.displayName} · ${r.resourceId}`;
const accountLink = (id: string, accounts: readonly PlatformAccount[]) => {
  const account = accounts.find(account => account.accountId === id);
  return link(userPath(id), account ? accountLabel(account) : id);
};

export function resourceChanges(operations: ResourceOperation[], resources: ResourceView[], accounts: readonly PlatformAccount[]): string {
  return consoleTable('资源访问变更', ['时间', '资源', '账号', '变更', '状态', '操作记录'], operations.map(op => [time(op.requestedAt),
    link(resourcePath(op.hostId, op.resourceId), resources.find(r => r.hostId === op.hostId && r.resourceId === op.resourceId)?.displayName ?? op.resourceId)
      + `<small>${code(op.resourceId)} · ${code(op.hostId)}</small>`,
    accountLink(op.accountId, accounts), op.granted ? '授予访问' : '撤销访问', states[op.state], link(operationPath(op.operationId), '查看详情') + `<small>${code(op.operationId)}</small>`]),
  '暂无资源访问变更。', operations.length > 3 ? '搜索资源、账号、状态或操作号' : undefined);
}

function drawer(context: ConsoleContext, hostName: string, resource: ResourceView, accounts: readonly PlatformAccount[], access: ConsoleHostAccess): string {
  const back = `${hostPath(resource.hostId)}/resources#${resource.resourceId}`;
  const header = `<dialog class="drawer" open closedby="any" aria-labelledby="resource-title"><div class="drawer-head"><strong>管理访问</strong><a class="button button-quiet" data-close autofocus href="${back}">关闭</a></div>
    <h2 id="resource-title">${escape(resource.displayName)}</h2>${code(resource.resourceId)} ${copyButton(resource.resourceId, '资源 ID 已复制', '复制 ID')}
    <p>${escape(hostName)} · ${code(resource.hostId)}</p><p>${availability[resource.status]} · 资源修订 r${resource.revision} · ${time(resource.lastReportedAt)}</p>`;
  if (resource.status === 'removed') return `${header}<p class="notice">电脑已移除此登记，原授权已清除。同名资源需按新 ID 单独授权。</p>
    ${link(`${hostPath(resource.hostId)}/operations`, '核对历史操作')}</dialog>`;
  const entries = accounts.flatMap(account => {
    const grant = resource.grants.find(entry => entry.accountId === account.accountId);
    if (account.status !== 'active' && !grant?.applied && !grant?.pendingOperationId) return [];
    const member = access.members.some(entry => entry.accountId === account.accountId && entry.current);
    const label = accountLabel(account);
    const pending = grant?.pendingOperationId;
    const fields = hidden('resourceId', resource.resourceId) + hidden('accountId', account.accountId) + hidden('granted', grant?.applied ? 'no' : 'yes');
    const impact = `${hostName} · ${resource.hostId}\n${rowLabel(resource)}\n${label}\n${grant?.applied ? '从已授权改为撤销访问' : '从未授权改为授予访问'}。只影响这项资源，原权限保留到电脑确认。`;
    const submit = operationForm(context.csrf, 'resource.grant.set', resource.hostId, resource.revision, fields, grant?.applied ? '确认撤销' : '授予访问',
      grant?.applied ? { buttonClass: 'button-danger-solid' } : { confirm: impact });
    const action = pending ? `${link(operationPath(pending), pendingLabel(grant))}<small>${code(pending)} · 请核对原操作，勿重复提交。</small>`
      : resource.hostApproved === false ? '电脑未获批或未启用，暂不能变更'
        : grant?.applied ? `<details><summary>撤销访问</summary><div class="confirm"><p>${escape(impact)}</p>${submit}<button type="button" hidden data-cancel>取消</button></div></details>` : submit;
    return [`<div class="line" data-account="${escape(label)}" data-account-id="${account.accountId}"><p><strong>${escape(account.displayName)} · @${escape(account.username)}</strong><small>${code(account.accountId)}</small>
      <small>${member ? 'DSH 实例成员' : '仅资源访问'} · ${grant?.applied ? '已授权' : '未授权'}${account.status === 'active' ? '' : ' · 账号未启用，保留原授权或待核实记录'}</small></p>${action}</div>`];
  });
  return `${header}<p>每次只变更一个账号的资源权限，成员资格与手机访问另行管理。其他账号变更也会推进资源修订。</p>
    <label>查找账号 <input type="search" placeholder="名称、用户名或 ID"></label><p class="muted" role="status" data-source-account></p>
    ${entries.join('')}<p data-empty role="status"${entries.length ? ' hidden' : ''}>没有匹配的账号</p></dialog>`;
}

export function resourcePanel(context: ConsoleContext, hostId: string, hostName: string, resources: ResourceView[], operations: ResourceOperation[], accounts: readonly PlatformAccount[], access: ConsoleHostAccess, selected?: ResourceView, emptyReportAt: number | null = null): string {
  return section(`接入资源 ／ ${resources.length}`, '<p>由电脑上报，可独立授予非成员。离线时保留授权，移除登记后原授权失效。</p>' + consoleTable('接入资源', ['资源名称与 ID', '类型', '上报状态', '已授权账号', '未决变更', '操作'], resources.map(r => [
    `${escape(r.displayName)}<small>${code(r.resourceId)}</small>`, escape(r.resourceType), `${availability[r.status]}<small>最近上报 ${time(r.lastReportedAt)}</small>`,
    r.grants.filter(g => g.applied).map(g => accountLink(g.accountId, accounts)).join('、') || '暂无',
    r.grants.filter(g => g.pendingOperationId).map(g => link(operationPath(g.pendingOperationId!), pendingLabel(g))).join('、') || '无', manage(r)]),
  emptyReportAt === null ? '此实例尚未上报接入资源。' : `实例已上报空清单，当前没有接入资源。最近上报 ${new Date(emptyReportAt).toISOString()}`, '搜索资源、状态或账号'))
    + section('最近访问变更', resourceChanges(operations.slice(0, 3), resources, accounts) + link(`${hostPath(hostId)}/operations`, '全部记录 ›'))
    + (selected ? drawer(context, hostName, selected, accounts, access) : '');
}

export function accountResources(accountId: string, resources: ResourceView[], hostNames: Map<string, string>, admin: boolean): string {
  const pending: string[] = [];
  const records = resources.flatMap(r => {
    const grant = r.grants.find(g => g.accountId === accountId);
    if (!grant || r.status === 'removed') return [];
    if (!grant.applied) {
      if (admin && grant.pendingOperationId) pending.push(link(operationPath(grant.pendingOperationId), `${rowLabel(r)} · ${pendingLabel(grant)}`));
      return [];
    }
    const path = resourcePath(r.hostId, r.resourceId);
    const state = grant.pendingOperationId ? `已授权 · ${pendingLabel(grant)}，保留上次确认值` : '已授权';
    return [[`${admin ? link(path, r.displayName) : escape(r.displayName)}<small>${code(r.resourceId)}</small>`,
      escape(hostNames.get(r.hostId) ?? r.hostId), availability[r.status], state, ...(admin ? [link(`${path}#${accountId}`, '管理访问')] : [])]];
  });
  return consoleTable('可访问资源', ['资源名称', '所属实例', '上报状态', '电脑已确认的权限', ...(admin ? ['操作'] : [])], records, '暂无已生效的资源授权。')
    + (pending.length ? `<p class="notice">尚未生效的授予请求 · ${pending.join('、')}</p>` : '');
}

export function resourceResult(context: ConsoleContext, op: ResourceOperation): string {
  const outcome = op.state === 'removed' ? '登记已移除，授权已清除。旧回执不能恢复原登记。'
    : op.state === 'applied' ? `电脑已确认${op.granted ? '授予' : '撤销'}这项访问。实际可用性仍需在电脑核实。`
      : `${op.state === 'unknown' ? '结果未知，已停止下发。核对原操作号，等待电脑补回执，勿重复提交。' : op.state === 'pending' ? '等待电脑回执，请刷新原操作。' : '操作失败。'}原权限保留为${op.granted ? '未授权' : '已授权'}。`;
  return page('资源访问变更', `<p class="notice" role="status">${outcome}</p>` + rows([['操作 ID', code(op.operationId)],
    ['电脑', link(hostPath(op.hostId), op.hostId)], ['资源', link(resourcePath(op.hostId, op.resourceId), op.resourceId)],
    ['账号', link(userPath(op.accountId), op.accountId)], ['请求动作', op.granted ? '授予访问' : '撤销访问'], ['操作状态', states[op.state]],
    ['提交人', link(userPath(op.actorAccountId), op.actorAccountId)], ['提交时间', time(op.requestedAt)], ['期望修订', code(op.expectedRevision)],
    ['目标修订', code(op.revision)], ['实例回执', op.ack ? code(op.ack.status) : '等待回执'], ['回执时间', time(op.ackAt)]])
    + `<p>${link(operationPath(op.operationId), '刷新操作状态')} · ${link(`/console/audit/${op.operationId}`, '查看审计事件')}</p>`, context, '/console/operations');
}
