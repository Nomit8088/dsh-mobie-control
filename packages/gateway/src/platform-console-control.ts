import type { ControlOperation, PlatformStatus } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView } from './platform-bots.ts';
import { accountLabel, code, consoleTable, CONSOLE_ROUTES as routes, escape, form, hidden, icon, mascot, operationForm, page, renameAction, rows, time, type ConsoleContext } from './platform-console.ts';
import { hostAliasMaxLength, phoneAliasMaxLength } from './platform-control.ts';
import type { ConsoleDelivery, ConsoleHost, ConsoleHostAccess, ConsoleInventory, ConsoleOperation, ConsolePhone, PlatformControl } from './platform-control.ts';
import { RESOURCE_DRAWER_SCRIPT } from './platform-console-resource-script.ts';
import { wholeDomainConsent } from './platform-fixed-domain.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';

export const hostPath = (id: string) => `${routes.instances}/${id}`;
export const phonePath = (id: string) => `${routes.devices}/${id}`;
export const userPath = (id: string) => `${routes.users}/${id}`;
export const operationPath = (id: string) => `${routes.operations}/${id}`;

export function section(title: string, body: string): string {
  return `<section><h2>${escape(title)}</h2>${body}</section>`;
}

export function list(items: string[], empty: string): string {
  return items.length ? `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>` : `<p>${escape(empty)}</p>`;
}

export function link(path: string, label: string): string {
  return `<a href="${escape(path)}">${escape(label)}</a>`;
}

const states: Record<string, string> = {
  approved: '已批准', rejected: '已拒绝', pending: '待审核', enabled: '已启用', disabled: '已停用', revoked: '已撤销',
  current: '有效', expired: '已过期', unconfirmed: '待确认', exclusive: '独享', shared: '共享', unassigned: '待分配',
};
const stateLabel = (value: string) => states[value] ?? escape(value);
const statePill = (value: string) => `<span class="pill ${['approved', 'enabled', 'online'].includes(value) ? 'active'
  : ['disabled', 'rejected', 'revoked', 'offline'].includes(value) ? 'off' : value === 'pending' ? 'pending' : ''}">${stateLabel(value)}</span>`;
const contactPill = (contact: ConsoleHost['contact']) => `<span class="pill ${contact === 'online' ? 'active' : contact === 'offline' ? 'off' : ''}">${({ online: '在线', offline: '离线', unobserved: '尚无联系' })[contact]}</span>`;

const syncLabels: Record<ConsoleHost['sync'], string> = {
  synced: '已同步', pending: '等待实例同步', unverified: '等待核实',
  diverged: '期望修订与生效修订不一致', unconfirmed: '模式待确认',
};
const contactLabels: Record<ConsoleHost['contact'], string> = {
  online: '在线 · 最近收到签名联系', offline: '离线 · 近期未收到签名联系',
  unobserved: 'Gateway 启动后尚未收到联系',
};
const operationLabels: Record<ControlOperation['status'], string> = {
  submitted: '已提交', pending_sync: '等待实例同步', applying: '正在应用', applied: '已生效', blocked: '已阻止',
  failed: '失败', unknown: '等待核实',
};
const hostLabel = ({ host, displayName }: ConsoleHost) => `${displayName} · ${host.hostId}`;
const phoneName = (phone: ConsolePhone) => phone.alias ?? `手机 · ${phone.deviceId.slice(-8)}`;
const hostLink = (view: ConsoleHost) => link(hostPath(view.host.hostId), hostLabel(view));
const phoneLink = (phone: ConsolePhone) => link(phonePath(phone.registrationId), phoneName(phone));
const entity = (path: string, label: string, reference: string) =>
  `<a class="entity" href="${escape(path)}">${escape(label)}</a><small class="identifier">${code(reference)}</small>`;
const accountCell = (id: string, accounts: readonly PlatformAccount[]) => {
  const account = accounts.find(account => account.accountId === id);
  return account ? entity(userPath(id), account.displayName, `@${account.username}`) : link(userPath(id), id);
};
const deviceStatus = (approval: string, status: string) => `<div class="status-group">${statePill(approval)}${statePill(status)}</div>`;
const userLink = (id: string, accounts: readonly PlatformAccount[]) => {
  const account = accounts.find(account => account.accountId === id);
  return link(userPath(id), account ? accountLabel(account) : id);
};

const versionProduct: Record<PlatformVersionInventoryItem['product'], string> = { app: 'App', bridge: 'Bridge', dsh: 'DSH', gateway: 'Gateway' };
const versionNumber = (report: PlatformVersionInventoryItem | undefined) => report?.version
  ? escape(report.version) + (report.versionCode === null ? '' : ` · 构建 ${report.versionCode}`) : '未上报';

export function consoleOverview(context: ConsoleContext, hosts: ConsoleHost[], phones: ConsolePhone[], operations: ConsoleOperation[], versions: PlatformVersionInventoryItem[], resourceAttention = '', botNodes: readonly ConsoleBotNodeView[] = [], trustBanner = ''): string {
  const versionCounts = new Map<string, number>();
  for (const report of versions) {
    const label = `${versionProduct[report.product]} ${versionNumber(report)}`;
    versionCounts.set(label, (versionCounts.get(label) ?? 0) + 1);
  }
  const pending = [
    ...hosts.filter(({ host }) => host.approval === 'pending').map(hostLink),
    ...phones.filter(phone => phone.approval === 'pending').map(phoneLink),
    ...botNodes.filter(node => node.approval === 'pending' && node.status !== 'revoked').map(node => link(routes.bots, `Bot 节点 · ${node.displayName}`)),
  ];
  const stats = [
    ['computer', '已登记电脑', hosts.length, `${routes.devices}#computers`, false],
    ['phone', '已登记手机', phones.length, `${routes.devices}#phones`, false],
    ['instances', '在线实例', hosts.filter(({ contact }) => contact === 'online').length, routes.instances, false],
    ['bot', 'Bot 节点', botNodes.length, routes.bots, false],
    ['operations', '待审核设备', pending.length, '#pending-devices', pending.length > 0],
  ] as const;
  return page('运行概览', `${trustBanner}<div class="hero"><div class="hero-copy">${mascot('hero-mascot', 48)}<div><h2>你好，${escape(context.principal.account.displayName)}</h2>
      <p>查看设备登记、实例连接、Bot 节点状态与待处理审核。</p></div></div>
      <div class="actions"><a class="button button-primary" href="/console/relationships">账号关系</a><a class="button" href="${routes.devices}">管理设备 ${icon('arrow')}</a></div></div>
    <nav class="stats" aria-label="管理概况">${stats.map(([glyph, label, count, path, alert]) => `<a class="stat${alert ? ' is-alert' : ''}" href="${path}">${icon(glyph)}<strong>${count}</strong><span>${label}</span></a>`).join('')}</nav>
    <div class="cards">
      <section class="panel" id="pending-devices" tabindex="-1"><h2>待审核设备与节点</h2>${list(pending, '暂无待审核设备或 Bot 节点。')}</section>
      ${section('待确认操作', list(operations.map(operationListItem), '暂无待确认操作。'))}
    </div>
    ${section('实例运行状态', consoleTable('最近签名联系', ['实例', '连接', '策略', '同步', '最近联系'], hosts.map(view => [
      entity(hostPath(view.host.hostId), view.displayName, view.host.hostId), contactPill(view.contact), stateLabel(view.policy), syncLabels[view.sync], time(view.lastContactAt),
    ]), '暂无已登记实例。'))}
    <div class="cards">${resourceAttention}
    ${section('已上报版本', list([...versionCounts].map(([label, count]) => `${label} · ${count}`), '暂无版本上报。') + `<p>${link(routes.versions, '查看版本清单')}</p>`)}</div>`, context, routes.overview);
}

export function consoleDevices(context: ConsoleContext, accounts: readonly PlatformAccount[], hosts: ConsoleHost[], phones: ConsolePhone[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>): string {
  const computers = hosts.map(view => {
    const path = hostPath(view.host.hostId);
    return [entity(path, view.displayName, view.host.hostId), `Bridge ${escape(view.host.bridgeVersion)}<small>DSH ${escape(view.host.dshVersion)}</small>`,
      deviceStatus(view.host.approval, view.host.status), contactPill(view.contact), time(view.lastContactAt, '尚未联系', true), renameAction(path, view.displayName)];
  });
  const registrations = phones.map(phone => {
    const name = phoneName(phone);
    const path = phonePath(phone.registrationId);
    return [entity(path, name, phone.registrationId), accountCell(phone.accountId, accounts),
      versionNumber(appVersions.get(phone.registrationId)), deviceStatus(phone.approval, phone.status), time(phone.lastAppActivityAt, '尚未上报', true), renameAction(path, name)];
  });
  return page('设备', `<nav class="tabs" aria-label="设备类型"><a href="#computers">电脑 · ${hosts.length}</a><a href="#phones">手机 · ${phones.length}</a></nav>
    <section class="panel" id="computers" tabindex="-1"><h2>电脑</h2>${consoleTable('已登记电脑', ['电脑', '版本', '状态', '连接', '最近联系', '操作'], computers, '暂无已登记电脑。', '查找电脑')}</section>
    <section class="panel" id="phones" tabindex="-1"><h2>手机登记</h2>${consoleTable('已登记手机', ['手机', '关联账号', 'App 版本', '状态', '最近活动', '操作'], registrations, '暂无已登记手机。', '查找手机')}</section>`, context, routes.devices);
}

function select(name: string, label: string, options: [string, string][], selected?: string): string {
  return `<p><label>${escape(label)} <select name="${escape(name)}" required>
    <option value="">选择${escape(label)}</option>
    ${options.map(([value, text]) => `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(text)}</option>`).join('')}
    </select></label></p>`;
}

const accessOptions: [PlatformStatus, string][] = [['enabled', '已启用'], ['disabled', '已停用'], ['revoked', '已撤销']];
const approvals = (current: ConsoleHost['host']['approval']) => select('approval', '审核决定',
  ([['yes', '批准'], ['no', '拒绝']] as [string, string][]).filter(([value]) => current !== (value === 'yes' ? 'approved' : 'rejected')));
const accessStatus = (selected?: PlatformStatus, options = accessOptions) => select('status', '访问状态', options, selected);
const accountOptions = (accounts: readonly PlatformAccount[]): [string, string][] => accounts.map(account => [account.accountId, accountLabel(account)]);

export function reviewReceipt(view: ConsoleOperation | undefined): string {
  const op = view?.operation;
  if (!view || !op) return '';
  const waiting = view.deliveries.some(delivery => ['pending', 'unverified', 'unknown'].includes(delivery.state));
  const failed = view.deliveries.some(delivery => ['failed', 'blocked'].includes(delivery.state));
  const status = failed ? '部分 Bridge 回执需核实' : waiting ? '等待 Bridge 确认' : operationStatus(op, view.deliveries);
  const label = op.type.endsWith('.approval.set') ? '审核操作已提交' : '关联操作已提交';
  return `<div id="review-receipt" class="notice" role="status">${label} · ${escape(status)} <a href="${operationPath(op.operationId)}">查看操作与审计</a></div>`;
}

function reviewForms(context: ConsoleContext, kind: 'instance' | 'registration', id: string, revision: number,
  status: PlatformStatus, approval: ConsoleHost['host']['approval']): string {
  if (status === 'revoked') return '<p>该设备身份已撤销，审核和访问控制已关闭。</p>';
  const review = operationForm(context.csrf, `${kind}.approval.set`, id, revision, approvals(approval), '保存审核决定');
  return '<p id="review-unchanged" class="notice fragment-notice" role="status">该审核决定已记录。</p>'
    + (approval === 'pending' ? review : `<details><summary>更改审核决定 · ${stateLabel(approval)}</summary>${review}</details>`)
    + operationForm(context.csrf, `${kind}.status.set`, id, revision, accessStatus(status), '保存设备访问设置');
}

export function consolePhone(context: ConsoleContext, phone: ConsolePhone, peers: ConsolePhone[], accounts: readonly PlatformAccount[], instances: string,
  report: PlatformVersionInventoryItem | undefined, review?: ConsoleOperation): string {
  const related = peers.filter(peer => peer.registrationId !== phone.registrationId && peer.deviceId === phone.deviceId);
  const changed = related.some(peer => peer.accountId === phone.accountId && peer.deviceKeyFingerprint !== phone.deviceKeyFingerprint);
  const path = phonePath(phone.registrationId);
  const name = phoneName(phone);
  return page(name, `<div class="status-group">${statePill(phone.approval)}${statePill(phone.status)}<span class="muted">手机登记详情</span></div>
    <div class="detail-grid">
      ${section('登记资料', rows([['账号', accountCell(phone.accountId, accounts)], ['登记编号', code(phone.registrationId)],
        ['设备 ID', code(phone.deviceId)], ['密钥指纹', code(phone.deviceKeyFingerprint)], ['登记时间', time(phone.createdAt)], ['修订号', code(phone.revision)]]))}
      <section id="name-editor" class="name-editor" tabindex="-1"><h2>重命名手机</h2>
        <p id="name-saved" class="notice fragment-notice" tabindex="-1" role="status">手机显示名称已保存。</p>
        ${form(path, context.csrf, `<p><label for="phone-alias">手机显示名称</label><input id="phone-alias" name="alias" value="${escape(phone.alias ?? '')}" maxlength="${phoneAliasMaxLength}" aria-describedby="phone-name-hint"></p>
          <p id="phone-name-hint" class="muted">名称仅在管理端显示。清空后使用设备编号后八位。</p>`, '保存显示名称')}
      </section>
    </div>
    ${changed ? '<p role="alert"><strong>此账号的同一设备 ID 已更换密钥指纹。</strong> 批准前请核实新身份。</p>' : ''}
    ${section('审核与启用', reviewReceipt(review) + rows([['最近审核', time(phone.reviewedAt)], ['审核人', phone.reviewedBy ? userLink(phone.reviewedBy, accounts) : '尚未审核']])
      + `<div class="edit-grid">${reviewForms(context, 'registration', phone.registrationId, phone.revision, phone.status, phone.approval)}</div>`)}
    ${section('连接与版本', rows([['最近 App 活动', time(phone.lastAppActivityAt)],
      ['Overlay 状态', phone.overlayStatus ? { pending: '等待节点入网', enrolled: '已入网', revoke_pending: '节点待踢', revoked: '节点已撤销' }[phone.overlayStatus] : '尚未入网'],
      ['Overlay 主机名', phone.overlayHostname ? code(phone.overlayHostname) : '—'], ['已上报 App 版本', versionNumber(report)], ['最近版本上报', time(report?.lastReportedAt ?? null)]]))}
    ${related.length ? section('同一设备 ID 的其他登记', '<p>每条登记分别关联账号与审核决定。</p>' + list(related.map(peer => `${phoneLink(peer)} · ${userLink(peer.accountId, accounts)} · ${code(peer.deviceKeyFingerprint)} · ${stateLabel(peer.approval)} · ${stateLabel(peer.status)}`), '')) : ''}
    ${section('实例授权', instances)}`, context, routes.devices, '', renameAction(path, name)
      + `<a class="button button-quiet" href="${routes.audit}/${escape(phone.registrationId)}">查看审计</a>`);
}

export function consoleInstances(context: ConsoleContext, hosts: ConsoleHost[]): string {
  return page('DSH 实例', consoleTable('实例目录', ['实例', '连接', '模式', '同步状态', '修订', '操作'], hosts.map(view => {
    const { host, displayName } = view;
    const path = hostPath(host.hostId);
    return [entity(path, displayName, host.hostId), contactPill(view.contact), statePill(host.mode ?? 'unconfirmed'), syncLabels[view.sync],
      `期望 ${host.desiredRevision} / 生效 ${host.appliedRevision}`, renameAction(path, displayName)];
  }), '暂无已登记实例。', '查找实例'), context, routes.instances);
}

function hostFacts(view: ConsoleHost, owner: string): string {
  const { host } = view;
  return rows([['实例 ID', code(host.hostId)], ['审核状态', stateLabel(host.approval)], ['启用状态', stateLabel(host.status)], ['在线状态', contactLabels[view.contact]],
    ['最近签名联系', time(view.lastContactAt)], ['当前生效模式', stateLabel(host.mode ?? 'unconfirmed')], ['独享所有者', owner],
    ['同步状态', syncLabels[view.sync]], ['期望修订', code(host.desiredRevision)], ['生效修订', code(host.appliedRevision)],
    ['策略状态', stateLabel(view.policy)], ['策略签发时间', time(host.policyIssuedAt)], ['策略到期时间', time(host.policyExpiresAt)]]);
}

const authorization = (entry: { desired: PlatformStatus; applied: PlatformStatus | null; current: boolean }) =>
  `期望 ${stateLabel(entry.desired)} · 生效 ${entry.applied ? stateLabel(entry.applied) : '待确认'} · ${entry.current ? '策略授权有效' : '策略授权不可用'}`;

function hostAccess(context: ConsoleContext, view: ConsoleHost, access: ConsoleHostAccess, accounts: readonly PlatformAccount[], phones: ConsolePhone[]): string {
  const { host } = view;
  const form = (kind: string, fields: string, submit: string) => operationForm(context.csrf, kind, host.hostId, host.desiredRevision, fields, submit);
  const memberById = new Map(access.members.map(member => [member.accountId, member]));
  const selectable = accounts.filter(account => account.status === 'active' && (host.mode === 'shared' || host.exclusiveOwnerAccountId === account.accountId));
  const add = selectable.length && host.mode && host.status === 'enabled' && host.approval === 'approved'
    ? form('instance.member.set', select('accountId', '账号', accountOptions(selectable)) + hidden('status', 'enabled'), '启用成员') : '';
  const members = list(access.members.map(member => `${userLink(member.accountId, accounts)} · ${authorization(member)}
    ${form('instance.member.set', hidden('accountId', member.accountId) + accessStatus(undefined, accessOptions.slice(1)), '限制成员资格')}`), '暂无成员。');
  const registered = phones.filter(phone => memberById.has(phone.accountId));
  const grantsByPhone = new Map(access.grants.map(grant => [grant.registrationId, grant]));
  const grants = list(registered.map(phone => {
    const grant = grantsByPhone.get(phone.registrationId);
    const canEnable = phone.approval === 'approved' && phone.status === 'enabled' && host.approval === 'approved' && host.status === 'enabled'
      && memberById.get(phone.accountId)?.desired === 'enabled' && selectable.some(account => account.accountId === phone.accountId);
    const edit = (canEnable || grant) ? form('instance.phone-grant.set', hidden('registrationId', phone.registrationId)
      + accessStatus(undefined, canEnable ? accessOptions : accessOptions.slice(1)), '保存手机授权') : '';
    return `${phoneLink(phone)} · ${userLink(phone.accountId, accounts)} · ${stateLabel(phone.approval)} · ${stateLabel(phone.status)} · ${grant ? authorization(grant) : '尚无手机授权'}${edit}`;
  }), '实例成员尚未登记手机。');
  return section('实例成员', `${host.mode === 'exclusive' ? '<p>独享模式仅可启用所有者。如实例支持切换，添加其他成员前请先改为共享模式。</p>' : ''}${members}${add}`)
    + section('手机授权', grants);
}

function hostMode(context: ConsoleContext, view: ConsoleHost, mode: ReturnType<PlatformControl['consoleMode']>, accounts: readonly PlatformAccount[]): string {
  const { host } = view;
  const form = (kind: string, fields: string, submit: string) => operationForm(context.csrf, kind, host.hostId, host.desiredRevision, fields, submit);
  if (host.pendingModeOperationId) return `<p>${link(operationPath(host.pendingModeOperationId), '查看待处理模式变更')}</p>`;
  if (mode.claimed) return '<p>整个已上报桌面域均归该实例的固定所有者使用。</p>';
  if (host.approval !== 'approved' || host.status !== 'enabled') return '<p>申请模式前请先批准并启用实例。</p>';
  const active = accountOptions(accounts.filter(account => account.status === 'active'));
  const claim = host.mode === null && mode.domainId && active.length ? `<p>已上报桌面域 ${code(mode.domainId)}</p>
    ${form('fixed-owner.claim', hidden('domainId', mode.domainId) + select('accountId', '所有者账号', active)
      + `<p><label><input name="consent" type="checkbox" value="${wholeDomainConsent}" required> 我授权此账号访问该桌面域全部既有历史与未来桌面业务。</label></p>`, '确认固定所有者')}` : '';
  const coordinated = mode.coordinated ? [
    host.mode !== 'shared' ? form('instance.mode.set', hidden('mode', 'shared') + hidden('accountId', ''), '申请共享模式') : '',
    active.length ? form('instance.mode.set', hidden('mode', 'exclusive') + select('accountId', '独享所有者账号', active), '申请独享模式') : '',
  ].join('') : '';
  return claim + coordinated || '<p>此实例当前没有可申请的模式变更。</p>';
}

function inventoryForms(context: ConsoleContext, view: ConsoleHost, inventory: ConsoleInventory, owners: readonly PlatformAccount[]): string {
  const revision = inventory.policyRevision === null ? '待确认' : code(inventory.policyRevision);
  const facts = rows([['最近清单上报', time(inventory.observedAt)], ['上报策略修订', revision]]);
  const refresh = `<p>${link(`${hostPath(view.host.hostId)}#first-assignment`, '刷新实例清单')}</p>`;
  if (!inventory.supported) return `${facts}<p>首次分配需要已批准、已启用且支持此能力的共享实例。</p>${refresh}`;
  if (view.contact !== 'online' || !inventory.fresh) {
    const explanation = inventory.observedAt === null ? 'Gateway 启动后尚未收到签名清单。'
      : '清单已过期或 Bridge 已离线。请等待新的签名上报后再分配。';
    return `${facts}<p role="status">${explanation}</p>${refresh}`;
  }
  return `${facts}<p>签名清单有效</p>${list(inventory.sessions.map(session => {
    const assign = session.status === 'unassigned' && owners.length ? operationForm(context.csrf, 'session.owner.assign',
      view.host.hostId, view.host.desiredRevision, hidden('sessionId', session.sessionId) + hidden('aclRevision', session.aclRevision)
      + select('accountId', '所有者账号', accountOptions(owners)), '申请首次分配') : '';
    return `${rows([['会话 ID', code(session.sessionId)], ['工作区 ID', session.workspaceId === null ? '未上报' : code(session.workspaceId)],
      ['创建时间', time(session.createdAt)], ['归属状态', stateLabel(session.status)], ['ACL 修订', session.aclRevision === null ? '待确认' : code(session.aclRevision)]])}${assign}`;
  }), '尚未上报待首次分配的会话。')}${owners.length ? '' : '<p>暂无具有当前有效策略授权的活跃成员。</p>'}${refresh}`;
}

export type InstanceTab = 'overview' | 'members' | 'resources' | 'operations';
const tabs: [InstanceTab, string][] = [['overview', '概况'], ['members', '成员与手机'], ['resources', '扩展接入'], ['operations', '操作记录']];

export function consoleInstance(context: ConsoleContext, view: ConsoleHost, peers: ConsoleHost[], accounts: readonly PlatformAccount[], phones: ConsolePhone[],
  access: ConsoleHostAccess, mode: ReturnType<PlatformControl['consoleMode']>, inventory: ConsoleInventory, versionReportAt: number | null,
  tab: InstanceTab = 'overview', resourceContent = '', operations: ConsoleOperation[] = [], review?: ConsoleOperation): string {
  const { host } = view;
  const duplicates = peers.filter(peer => peer.host.hostId !== host.hostId && peer.displayName === view.displayName);
  const eligible = new Set(access.members.filter(member => member.current).map(member => member.accountId));
  const base = hostPath(host.hostId);
  const nav = `<nav class="tabs" aria-label="实例详情">${tabs.map(([key, label]) => `<a href="${escape(key === 'overview' ? base : `${base}/${key}`)}"${key === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const render = (content: string) => page(view.displayName, `${nav}${content}`, context, routes.instances,
    tab === 'resources' ? `<script>${RESOURCE_DRAWER_SCRIPT}</script>` : '', renameAction(base, view.displayName));
  if (tab === 'members') return render(hostAccess(context, view, access, accounts, phones));
  if (tab === 'resources') return render(resourceContent);
  if (tab === 'operations') return render(section('操作记录', list(operations.map(operationListItem), '暂无实例操作记录。')) + resourceContent);
  return render(`<div class="status-group">${contactPill(view.contact)}${statePill(host.approval)}${statePill(host.status)}</div>
    <div class="detail-grid">
      ${section('实例资料', rows([['Bridge 上报名称', escape(host.displayName)], ['密钥指纹', code(host.hostKeyFingerprint)], ['描述', escape(host.description)], ['系统版本', escape(host.osVersion)],
        ['DSH 版本', escape(host.dshVersion)], ['Bridge 版本', escape(host.bridgeVersion)], ['最近版本上报', time(versionReportAt)]]))}
      <section id="name-editor" class="name-editor" tabindex="-1"><h2>重命名电脑</h2>
        <p id="name-saved" class="notice fragment-notice" tabindex="-1" role="status">电脑显示名称已保存。</p>
        ${form(base, context.csrf, `<p><label for="host-alias">实例显示别名</label><input id="host-alias" name="alias" value="${escape(view.alias ?? '')}" maxlength="${hostAliasMaxLength}" aria-describedby="alias-hint"></p><p id="alias-hint" class="muted">留空后使用 Bridge 最近上报的名称。</p>`, '保存显示名称')}
      </section>
    </div>
    ${duplicates.length ? section('同名电脑', '<p><strong>请核实实例 ID 和密钥指纹。</strong> 每台电脑拥有独立身份。</p>'
      + list(duplicates.map(peer => `${hostLink(peer)} · ${code(peer.host.hostKeyFingerprint)}`), '')) : ''}
    ${section('连接与策略', hostFacts(view, host.exclusiveOwnerAccountId ? userLink(host.exclusiveOwnerAccountId, accounts) : '无'))}
    ${section('审核与启用', `${reviewReceipt(review)}<div class="edit-grid">${reviewForms(context, 'instance', host.hostId, host.desiredRevision, host.status, host.approval)}</div>`)}
    ${section('模式变更', hostMode(context, view, mode, accounts))}
    <section id="first-assignment"><h2>会话首次分配</h2>${inventoryForms(context, view, inventory, accounts.filter(account => eligible.has(account.accountId)))}</section>`);
}

export function relatedAccountAccess(phones: ConsolePhone[], instances: { view: ConsoleHost; access: ConsoleHostAccess }[]): string {
  return section('已登记手机', list(phones.map(phone => `${phoneLink(phone)} · ${stateLabel(phone.approval)} · ${stateLabel(phone.status)}`), '暂无已登记手机。'))
    + section('实例成员关系', list(instances.map(({ view, access }) => `${hostLink(view)} · ${authorization(access.members[0]!)}`), '暂无实例成员关系。'));
}

export function phoneAuthorizations(registrationId: string, hosts: { view: ConsoleHost; access: ConsoleHostAccess }[]): string {
  return list(hosts.flatMap(({ view, access }) => access.grants.filter(grant => grant.registrationId === registrationId)
    .map(grant => `${hostLink(view)} · ${authorization(grant)}`)), '此登记暂无实例授权。');
}

export function personalAccess(accountId: string, phones: ConsolePhone[], instances: { view: ConsoleHost; access: ConsoleHostAccess }[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>): string {
  return section('我的手机登记', '<p>登录 Cetus Mobile 后可申请登记手机。每条登记按账号独立审核。</p>'
    + list(phones.map(phone => {
      const report = appVersions.get(phone.registrationId);
      return rows([['登记编号', code(phone.registrationId)], ['设备 ID', code(phone.deviceId)],
        ['密钥指纹', code(phone.deviceKeyFingerprint)], ['审核状态', stateLabel(phone.approval)], ['启用状态', stateLabel(phone.status)],
        ['最近 App 活动', time(phone.lastAppActivityAt)], ['已上报 App 版本', versionNumber(report)], ['最近版本上报', time(report?.lastReportedAt ?? null)]]);
    }), '此账号尚未登记手机。'))
    + section('我的实例与授权', list(instances.flatMap(({ view, access }) => {
      const membership = access.members[0];
      if (!membership) return [];
      const membershipStatus = rows([['成员授权', authorization(membership)]]);
      if (membership.desired !== 'enabled') {
        return [`<h3>受限成员</h3>${membershipStatus}
          ${list(access.grants.map(grant => `${code(grant.registrationId)} · ${authorization(grant)}`), '暂无手机授权。')}`];
      }
      const owner = view.host.exclusiveOwnerAccountId === accountId ? '本账号' : view.host.mode === 'exclusive' ? '其他账号' : '无';
      return [`<h3>${escape(view.displayName)}</h3>${hostFacts(view, owner)}${membershipStatus}
        ${list(phones.map(phone => {
          const grant = access.grants.find(grant => grant.registrationId === phone.registrationId);
          return `${code(phone.registrationId)} · ${grant ? authorization(grant) : '尚无手机授权'}`;
        }), '暂无可授权手机。')}`];
    }), '此账号暂无实例成员关系。'));
}

const deliveryLabels: Record<ConsoleDelivery['state'], string> = {
  pending: '等待实例同步', unverified: '等待核实', unknown: '等待核实 · Bridge 上报结果未知',
  applied: '已生效', blocked: '已阻止', failed: '失败',
};

const operationTitles: Record<ControlOperation['type'], string> = {
  'user.profile.set': '重命名账号', 'user.status.set': '更改账号状态', 'user.role.set': '更改账号角色',
  'registration.approval.set': '审核手机登记', 'registration.status.set': '更改手机访问状态',
  'instance.approval.set': '审核实例登记', 'instance.status.set': '更改实例访问状态',
  'instance.member.set': '更改实例成员', 'instance.phone-grant.set': '更改手机授权', 'instance.mode.set': '切换实例模式',
  'session.owner.assign': '分配会话所有者',
};

function operationListItem(view: ConsoleOperation): string {
  const { operation, deliveries, deliveryTracking } = view;
  const counts = new Map<string, number>();
  for (const delivery of deliveries) {
    const label = deliveryLabels[delivery.state];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summary = [...counts].map(([label, count]) => `${label} (${count})`).join(', ');
  const bridge = summary ? ` · Bridge 投递 ${summary}` : deliveryTracking === 'historical' ? ' · 缺少 Bridge 投递历史' : '';
  const id = operation ? operation.operationId : view.revocation.operationId;
  const title = operation ? operationTitles[operation.type] : '登录撤销';
  const status = operation ? operationStatus(operation, deliveries) : 'Gateway 已撤销';
  return `<a class="entity" href="${operationPath(id)}">${escape(title)}</a> <span class="pill">${escape(status)}</span>
    <small class="operation-meta">${code(id)}${bridge}</small>`;
}

const deliveryKinds: Record<ConsoleDelivery['kind'], string> = {
  operation: '实例操作', policy: '策略投递', 'login-revocation': '登录撤销',
};

function operationStatus(operation: ControlOperation, deliveries: ConsoleDelivery[]): string {
  return operation.status === 'applied' && !deliveries.some(delivery => delivery.kind === 'operation')
    ? 'Gateway 已记录' : operationLabels[operation.status];
}

function exactDelivery(delivery: ConsoleDelivery): string {
  const { terminalAck, provisionalAck } = delivery;
  const ack = terminalAck ?? provisionalAck;
  const fields: [string, string][] = [['实例', link(hostPath(delivery.hostId), delivery.hostId)],
    ['Bridge 投递 ID', code(delivery.operationId)], ['投递类型', deliveryKinds[delivery.kind]],
    ['投递状态', deliveryLabels[delivery.state]], ['入队时间', time(delivery.queuedAt)],
    ['投递基础生效修订', code(delivery.baseAppliedRevision)], ['投递目标修订', code(delivery.desiredRevision)],
    ['投递游标', code(delivery.cursor)], ['实例当前期望修订', code(delivery.hostDesiredRevision)],
    ['实例当前生效修订', code(delivery.hostAppliedRevision)], ['实例当前联系状态', contactLabels[delivery.contact]]];
  const ackFacts: [string, string][] = ack ? [['确认的操作 ID', code(ack.operationId)], ['ACK 状态', code(ack.status)],
    ['控制游标', code(ack.controlCursor)], ['结果修订', ack.resultRevision === null ? '无' : code(ack.resultRevision)],
    ['结果摘要', code(ack.resultDigest)], ['原因', ack.error ? code(ack.error) : '无']] : [];
  if (terminalAck) ackFacts.push([terminalAck.status === 'applied' ? 'Gateway 确认生效时间' : '终态 ACK 记录时间', time(delivery.terminalAckAt)]);
  if (provisionalAck) ackFacts.push(['临时 ACK 记录时间', time(delivery.provisionalAckAt)]);
  return `<article><h3>投递 ${escape(delivery.operationId)}</h3>${rows(fields)}
    ${ack ? `<h4>${terminalAck ? 'Bridge 最终确认' : 'Bridge 临时确认'}</h4>${rows(ackFacts)}` : ''}
    ${terminalAck ? '' : '<p>等待 Bridge 对此投递 ID 的持久化终态确认。</p>'}</article>`;
}

function operationDeliveries({ deliveries, deliveryTracking }: ConsoleOperation): string {
  if (deliveries.length) return deliveries.map(exactDelivery).join('');
  if (deliveryTracking === 'historical') return '<p>此历史请求缺少逐实例投递记录。</p>';
  if (deliveryTracking === 'restricted') return '<p>逐实例投递历史仅管理员可查看。</p>';
  return '<p>此操作没有排队的 Bridge 投递。</p>';
}

export function consoleOperations(context: ConsoleContext, views: ConsoleOperation[], resources = ''): string {
  return page('控制操作', form(routes.operations, context.csrf,
    '<p><label>原操作 ID <input name="operationId" required maxlength="25" spellcheck="false" autocomplete="off"></label></p>', '查找操作')
    + section('最近操作', list(views.map(operationListItem), '暂无控制操作。')) + section('资源访问变更', resources), context, routes.operations);
}

export function consoleOperation(context: ConsoleContext, view: ConsoleOperation): string {
  const { operation, deliveries } = view;
  if (!operation) {
    const { operationId, accountId, revokedAt } = view.revocation;
    return page('登录撤销结果', `${rows([
      ['原投递 ID', code(operationId)], ['受影响账号', link(userPath(accountId), accountId)],
      ['Gateway 撤销登录时间', time(revokedAt)],
    ])}${section('Bridge 投递', operationDeliveries(view))}
    <p>${link(`${routes.audit}/${operationId}`, '查看审计事件')}</p>`, context, routes.operations);
  }
  const { payload } = operation;
  const admin = context.principal.account.role === 'admin';
  const status = operationStatus(operation, deliveries);
  const stopsIssuance = operation.status === 'applied' && (
    (operation.type === 'user.status.set' && operation.payload.status !== 'active')
    || (operation.type === 'registration.status.set' && operation.payload.status !== 'enabled')
    || (operation.type === 'registration.approval.set' && !operation.payload.approved)
  );
  const fields: [string, string][] = [['操作 ID', code(operation.operationId)], ['请求动作', code(operation.type)],
    ['提交人', admin ? link(userPath(operation.requestedBy), operation.requestedBy) : code(operation.requestedBy)], ['提交时间', time(operation.requestedAt)],
    ['操作状态', status], ['提交时的预期修订', code(operation.expectedRevision)],
    ['目标期望修订', code(operation.desiredRevision)], ['操作结果修订', operation.resultRevision === null ? '待确认' : code(operation.resultRevision)],
    ['结果记录时间', time(operation.updatedAt)], ['最近对账时间', time(operation.lastReconciledAt)],
    ...(stopsIssuance ? [['Gateway 租约签发', `已停止对此目标签发于 ${time(operation.updatedAt)}`] as [string, string]] : []),
    ['请求摘要', code(operation.payloadHash)], ['结果原因', operation.error ? code(operation.error) : '无']];
  const details = Object.entries(payload).map(([name, value]): [string, string] => [name, value === null ? '无' : code(String(value))]);
  const followUp = 'hostId' in payload ? `<p>${link(hostPath(payload.hostId), '查看当前实例详情')}
    ${operation.type === 'session.owner.assign' ? ` · ${link(`${hostPath(payload.hostId)}#first-assignment`, '刷新会话清单')}` : ''}</p>`
    : 'registrationId' in payload ? `<p>${link(phonePath(payload.registrationId), '查看当前手机登记')}</p>`
      : `<p>${link(userPath(payload.accountId), '查看当前账号')}</p>`;
  const auditLink = admin ? ` · ${link(`${routes.audit}/${operation.operationId}`, '查看审计事件')}` : '';
  return page('控制操作结果', `${rows(fields)}${section('请求目标', rows(details))}
    ${section('Bridge 投递', operationDeliveries(view))}
    <p>${link(operationPath(operation.operationId), '查询原操作 ID')}${auditLink}</p>${admin ? followUp : ''}`, context, routes.operations);
}
