import type { ControlOperation, PlatformStatus } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView } from './platform-bots.ts';
import { platformId } from './platform-common.ts';
import {
  accountLabel, code, consoleTable, CONSOLE_ROUTES as routes, copyButton, escape, form, hidden, icon, mascot,
  operationForm, page, renameAction, rows, time, type ConsoleContext,
} from './platform-console.ts';
import { hostAliasMaxLength, phoneAliasMaxLength } from './platform-control.ts';
import type { ConsoleDelivery, ConsoleHost, ConsoleHostAccess, ConsoleInventory, ConsoleOperation, ConsolePhone, PlatformControl } from './platform-control.ts';
import { RESOURCE_DRAWER_SCRIPT } from './platform-console-resource-script.ts';
import { relationshipControlPath } from './platform-console-relationships.ts';
import { wholeDomainConsent } from './platform-fixed-domain.ts';
import type { ConsoleNas } from './platform-nas.ts';
import { diagnoseNasAccount } from './platform-console-nas.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';

export const hostPath = (id: string) => `${routes.instances}/${id}`;
export const phonePath = (id: string) => `${routes.devices}/${id}`;
export const userPath = (id: string) => `${routes.users}/${id}`;
export const operationPath = (id: string) => `${routes.operations}/${id}`;

export function section(title: string, body: string): string {
  return `<section><h2>${escape(title)}</h2>${body}</section>`;
}

export function list(items: string[], empty: string): string {
  return items.length ? `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>` : `<p class="muted">${escape(empty)}</p>`;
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

export function unifiedDeviceState(approval: ConsoleHost['host']['approval'], status: PlatformStatus): {
  code: 'revoked' | 'pending' | 'rejected' | 'disabled' | 'active';
  label: string;
  tone: 'active' | 'pending' | 'off' | '';
} {
  if (status === 'revoked') return { code: 'revoked', label: '已永久吊销', tone: 'off' };
  if (approval === 'pending') return { code: 'pending', label: '待审核', tone: 'pending' };
  if (approval === 'rejected') return { code: 'rejected', label: '已拒绝', tone: 'off' };
  if (status === 'disabled') return { code: 'disabled', label: '已暂停', tone: '' };
  return { code: 'active', label: '正常使用', tone: 'active' };
}

export function unifiedDevicePill(approval: ConsoleHost['host']['approval'], status: PlatformStatus): string {
  const st = unifiedDeviceState(approval, status);
  return `<span class="pill${st.tone ? ` ${st.tone}` : ''}">${escape(st.label)}</span>`;
}

export function overlayPill(status: ConsolePhone['overlayStatus']): string {
  if (status === 'enrolled') return '<span class="pill active">Tailnet 已入网</span>';
  if (status === 'pending') return '<span class="pill syncing">等待入网</span>';
  if (status === 'revoke_pending') return '<span class="pill pending">节点待清理</span>';
  if (status === 'revoked') return '<span class="pill">节点已清理</span>';
  return '<span class="pill">尚未入网</span>';
}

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
const userLink = (id: string, accounts: readonly PlatformAccount[]) => {
  const account = accounts.find(account => account.accountId === id);
  return link(userPath(id), account ? accountLabel(account) : id);
};

const versionProduct: Record<PlatformVersionInventoryItem['product'], string> = { app: 'App', bridge: 'Bridge', dsh: 'DSH', gateway: 'Gateway' };
const versionNumber = (report: PlatformVersionInventoryItem | undefined) => report?.version
  ? escape(report.version) + (report.versionCode === null ? '' : ` · 构建 ${report.versionCode}`) : '未上报';

function select(name: string, label: string, options: [string, string][], selected?: string): string {
  return `<p><label>${escape(label)} <select name="${escape(name)}" required>
    <option value="">选择${escape(label)}</option>
    ${options.map(([value, text]) => `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(text)}</option>`).join('')}
    </select></label></p>`;
}

const accountOptions = (accounts: readonly PlatformAccount[]): [string, string][] => accounts.map(account => [account.accountId, accountLabel(account)]);

/** Single-track 1-click device lifecycle actions (with explicit irreversible revoke confirmation). */
export function unifiedDeviceActions(
  csrf: string,
  kind: 'instance' | 'registration',
  id: string,
  revision: number,
  approval: ConsoleHost['host']['approval'],
  status: PlatformStatus,
  returnTo: string,
  compact = false,
): string {
  const st = unifiedDeviceState(approval, status);
  if (st.code === 'revoked') return '<span class="muted">该设备身份已永久吊销。</span>';
  const subjectLabel = kind === 'registration' ? '手机' : '电脑实例';
  const revokeFold = `<details class="danger-fold"><summary>${compact ? '吊销' : '永久吊销'}</summary><div class="confirm">
    <p><strong>此操作不可逆。</strong>永久吊销后该${subjectLabel}身份将彻底失效并清理关联入网凭据，如需再用须重新登记。</p>
    ${operationForm(csrf, `${kind}.status.set`, id, revision, hidden('status', 'revoked'), '确认永久吊销', { returnTo, buttonClass: 'button-danger-solid' })}
  </div></details>`;

  if (st.code === 'pending') {
    return `<div class="actions">
      ${operationForm(csrf, `${kind}.approval.set`, id, revision, hidden('approval', 'yes'), '批准接入', { returnTo, buttonClass: 'button-primary' })}
      ${operationForm(csrf, `${kind}.approval.set`, id, revision, hidden('approval', 'no'), '拒绝', { returnTo })}
      ${compact ? '' : revokeFold}
    </div>`;
  }
  if (st.code === 'rejected') {
    return `<div class="actions">
      ${operationForm(csrf, `${kind}.approval.set`, id, revision, hidden('approval', 'yes'), '重新批准', { returnTo, buttonClass: 'button-primary' })}
      ${revokeFold}
    </div>`;
  }
  if (st.code === 'disabled') {
    return `<div class="actions">
      ${operationForm(csrf, `${kind}.status.set`, id, revision, hidden('status', 'enabled'), '恢复使用', { returnTo, buttonClass: 'button-primary' })}
      ${revokeFold}
    </div>`;
  }
  return `<div class="actions">
    ${operationForm(csrf, `${kind}.status.set`, id, revision, hidden('status', 'disabled'), '暂停访问', { returnTo })}
    ${revokeFold}
  </div>`;
}

export function reviewReceipt(view: ConsoleOperation | undefined, reloadUrl?: string): string {
  const op = view?.operation;
  if (!view || !op) return '';
  const waiting = ['submitted', 'pending_sync', 'applying'].includes(op.status)
    || view.deliveries.some(delivery => ['pending', 'unverified', 'unknown'].includes(delivery.state));
  const failed = ['failed', 'blocked'].includes(op.status)
    || view.deliveries.some(delivery => ['failed', 'blocked'].includes(delivery.state));
  const status = failed ? '部分回执需核实' : waiting ? '等待电脑同步确认…' : operationStatus(op, view.deliveries);
  const label = op.type.endsWith('.approval.set') ? '审核操作已提交' : '关联操作已提交';
  const pollAttrs = waiting
    ? ` data-poll-op="${escape(op.operationId)}"${reloadUrl ? ` data-poll-reload="${escape(reloadUrl)}"` : ''}`
    : '';
  return `<div id="review-receipt" class="notice${waiting ? ' is-syncing' : ''}" role="status"${pollAttrs}><span data-poll-status>${label} · ${escape(status)}</span> <a href="${operationPath(op.operationId)}">查看操作与审计</a></div>`;
}

/** Diagnostic checklist explaining why a phone can or cannot connect to a DSH host. */
export function hostDiagnosticStrip(
  view: ConsoleHost,
  access: ConsoleHostAccess,
  account: PlatformAccount | undefined,
  accountPhones: readonly ConsolePhone[],
): string {
  const { host } = view;
  const items: { ok: boolean; text: string }[] = [];
  if (account) {
    items.push({ ok: account.status === 'active', text: account.status === 'active' ? `账号「${account.displayName}」已启用` : '账号未激活或已停用' });
  }
  const st = unifiedDeviceState(host.approval, host.status);
  items.push({
    ok: st.code === 'active' && view.contact === 'online',
    text: st.code !== 'active' ? `电脑状态：${st.label}` : view.contact === 'online' ? '电脑已批准且在线' : view.contact === 'offline' ? '电脑当前离线' : '等待电脑首次联系',
  });
  const modeOk = host.mode !== null && host.pendingModeOperationId === null;
  items.push({
    ok: modeOk,
    text: host.pendingModeOperationId ? '正在等待电脑确认归属模式' : host.mode === 'exclusive' ? '已绑定固定所有者' : host.mode === 'shared' ? '共享模式已就绪' : '尚未绑定归属账号',
  });
  const synced = view.sync === 'synced' && view.policy === 'current';
  items.push({
    ok: synced,
    text: synced ? `策略已同步（版本 ${host.appliedRevision}）` : `${syncLabels[view.sync]} · 策略${stateLabel(view.policy)}`,
  });
  if (account) {
    const member = access.members.find(m => m.accountId === account.accountId);
    items.push({
      ok: !!member?.current,
      text: member?.current ? '实例成员资格已生效' : member?.desired === 'enabled' ? '成员资格待电脑同步' : '尚未启用实例成员资格',
    });
    const readyPhones = accountPhones.filter(phone =>
      phone.approval === 'approved' && phone.status === 'enabled' && phone.overlayStatus === 'enrolled'
      && access.grants.some(g => g.registrationId === phone.registrationId && g.current),
    );
    items.push({
      ok: readyPhones.length > 0,
      text: readyPhones.length > 0 ? `${readyPhones.length} 台手机已授权且入网，可直接连接` : '尚无同时满足「已批准 + 已入网 + 已授权」的手机',
    });
  }
  return `<div class="diag-strip" aria-label="连通性自检">${items.map(item =>
    `<div class="diag-item ${item.ok ? 'ok' : 'warn'}"><span><span class="diag-mark">${item.ok ? '✓' : '!'}</span>${escape(item.text)}</span></div>`).join('')}</div>`;
}

export function consoleOverview(
  context: ConsoleContext,
  hosts: ConsoleHost[],
  phones: ConsolePhone[],
  operations: ConsoleOperation[],
  versions: PlatformVersionInventoryItem[],
  resourceAttention = '',
  botNodes: readonly ConsoleBotNodeView[] = [],
  trustBanner = '',
  accounts: readonly PlatformAccount[] = [],
  receipt?: ConsoleOperation,
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
  const versionCounts = new Map<string, number>();
  for (const report of versions) {
    const label = `${versionProduct[report.product]} ${versionNumber(report)}`;
    versionCounts.set(label, (versionCounts.get(label) ?? 0) + 1);
  }

  const inboxRows: string[] = [];
  for (const phone of phones.filter(p => p.approval === 'pending' && p.status !== 'revoked')) {
    const owner = accounts.find(a => a.accountId === phone.accountId);
    inboxRows.push(`<div class="inbox-row">
      <div class="inbox-info">
        <div class="status-group"><span class="pill pending">待审核手机</span><strong>${phoneLink(phone)}</strong></div>
        <small>所属账号：${owner ? escape(`${owner.displayName} (@${owner.username})`) : escape(phone.accountId)} · 登记于 ${time(phone.createdAt, '—', true)}</small>
      </div>
      <div class="inbox-actions">
        ${operationForm(csrf, 'registration.approval.set', phone.registrationId, phone.revision, hidden('approval', 'yes'), '批准接入', { returnTo: routes.overview, buttonClass: 'button-primary' })}
        ${operationForm(csrf, 'registration.approval.set', phone.registrationId, phone.revision, hidden('approval', 'no'), '拒绝', { returnTo: routes.overview })}
      </div>
    </div>`);
  }
  for (const view of hosts.filter(({ host }) => host.approval === 'pending' && host.status !== 'revoked')) {
    const { host } = view;
    inboxRows.push(`<div class="inbox-row">
      <div class="inbox-info">
        <div class="status-group"><span class="pill pending">待审核电脑</span><strong>${link(hostPath(host.hostId), view.displayName)}</strong></div>
        <small>Bridge ${escape(host.bridgeVersion)} · DSH ${escape(host.dshVersion)} · ${escape(host.osVersion)}</small>
      </div>
      <div class="inbox-actions">
        ${operationForm(csrf, 'instance.approval.set', host.hostId, host.desiredRevision, hidden('approval', 'yes'), '批准并进入向导', { returnTo: hostPath(host.hostId), buttonClass: 'button-primary' })}
        <a class="button" href="${hostPath(host.hostId)}">查看详情</a>
      </div>
    </div>`);
  }
  for (const view of hosts.filter(({ host }) => host.approval === 'approved' && host.status === 'enabled' && host.mode === null)) {
    inboxRows.push(`<div class="inbox-row">
      <div class="inbox-info">
        <div class="status-group"><span class="pill pending">待绑定归属</span><strong>${link(hostPath(view.host.hostId), view.displayName)}</strong></div>
        <small>电脑已批准，还需绑定固定所有者账号并勾选手机。</small>
      </div>
      <div class="inbox-actions">
        <a class="button button-primary" href="${hostPath(view.host.hostId)}">去完成 4 步绑定 ${icon('arrow')}</a>
      </div>
    </div>`);
  }
  for (const node of botNodes.filter(n => n.approval === 'pending' && n.status !== 'revoked')) {
    inboxRows.push(`<div class="inbox-row">
      <div class="inbox-info">
        <div class="status-group"><span class="pill pending">待审核 Bot 节点</span><strong>${escape(node.displayName)}</strong></div>
        <small>运行时 ${escape(node.runtimeVersion)} · 传输 ${escape(node.transport)}</small>
      </div>
      <div class="inbox-actions">
        ${form(relationshipControlPath, csrf, hidden('workspaceAccount', actorId) + hidden('returnTo', routes.overview)
          + hidden('type', 'bot.node.approval.set') + hidden('nodeId', node.nodeId) + hidden('approval', 'yes')
          + hidden('expectedRevision', node.desiredRevision) + hidden('operationId', platformId('op_')), '批准节点', { buttonClass: 'button-primary' })}
        <a class="button" href="${routes.bots}">查看节点</a>
      </div>
    </div>`);
  }

  const step1Done = accounts.some(a => a.status === 'active');
  const step2Done = phones.some(p => p.approval === 'approved' && p.status === 'enabled')
    || hosts.some(({ host }) => host.approval === 'approved' && host.status === 'enabled');
  const step3Done = hosts.some(({ host }) => host.mode !== null) || botNodes.some(n => n.bots.some(b => b.grants.some(g => g.status === 'enabled')));
  const onboarding = `<details class="fold"${!step3Done ? ' open' : ''}>
    <summary>新手快速上手指南（3 步打通手机与电脑 / Bot）</summary>
    <div class="onboarding-grid">
      <div class="onboarding-step">
        <span class="pill ${step1Done ? 'active' : 'pending'}">${step1Done ? '已完成' : '步骤 1'}</span>
        <strong>1. 创建并激活账号</strong>
        <p>在<a href="${routes.users}">账号目录</a>签发一次性激活码，用户在 App 或浏览器激活登录。</p>
      </div>
      <div class="onboarding-step">
        <span class="pill ${step2Done ? 'active' : 'pending'}">${step2Done ? '已完成' : '步骤 2'}</span>
        <strong>2. 批准手机 / 电脑 / Bot 节点</strong>
        <p>在下方待办中心一键点「批准接入」，手机将自动完成 Tailscale 入网。</p>
      </div>
      <div class="onboarding-step">
        <span class="pill ${step3Done ? 'active' : 'pending'}">${step3Done ? '已配置' : '步骤 3'}</span>
        <strong>3. 绑定电脑与授权手机 / Bot</strong>
        <p>在<a href="${routes.instances}">DSH 电脑</a>走 4 步向导，或在<a href="${routes.users}">账号详情</a>一页勾选电脑、Bot 与 NAS 权限。</p>
      </div>
    </div>
  </details>`;

  const enrolledPhones = phones.filter(p => p.overlayStatus === 'enrolled' && p.approval === 'approved' && p.status === 'enabled').length;
  const stats = [
    ['computer', '在线 DSH 电脑', `${hosts.filter(({ contact }) => contact === 'online').length} / ${hosts.length}`, routes.instances, false],
    ['phone', '已入网手机', `${enrolledPhones} / ${phones.length}`, routes.devices, false],
    ['bot', 'Bot 节点', String(botNodes.length), routes.bots, false],
    ['operations', '待处理事项', String(inboxRows.length), '#pending-devices', inboxRows.length > 0],
  ] as const;

  const inboxHtml = inboxRows.length
    ? `<div class="inbox-list">${inboxRows.join('')}</div>`
    : '<p class="muted">暂无待审核设备、待审核 Bot 节点或未绑定归属的电脑。</p>';

  return page('运行概览', `${trustBanner}${reviewReceipt(receipt, routes.overview)}
    <div class="hero"><div class="hero-copy">${mascot('hero-mascot', 48)}<div><h2>你好，${escape(principal.account.displayName)}</h2>
      <p>待办审核、电脑绑定与核心运行状态汇总于此。</p></div></div>
      <div class="actions"><a class="button button-primary" href="${routes.users}#create-account">创建账号</a><a class="button" href="${routes.relationships}">拓扑关系 ${icon('arrow')}</a></div></div>
    ${onboarding}
    <nav class="stats" aria-label="管理概况">${stats.map(([glyph, label, count, path, alert]) => `<a class="stat${alert ? ' is-alert' : ''}" href="${path}">${icon(glyph)}<strong>${escape(count)}</strong><span>${label}</span></a>`).join('')}</nav>
    <section class="panel" id="pending-devices" tabindex="-1"><h2>待办中心（待审核与待绑定）</h2>${inboxHtml}</section>
    ${section('DSH 电脑运行状态', consoleTable('最近签名联系', ['电脑', '状态', '连接', '同步', '最近联系', '操作'], hosts.map(view => [
      entity(hostPath(view.host.hostId), view.displayName, view.host.hostId),
      unifiedDevicePill(view.host.approval, view.host.status),
      contactPill(view.contact),
      syncLabels[view.sync],
      time(view.lastContactAt, '尚未联系', true),
      `<a class="button button-quiet" href="${hostPath(view.host.hostId)}">${view.host.mode === null ? '去绑定' : '管理'}</a>`,
    ]), '暂无已登记电脑。'))}
    <div class="cards">
      ${section('待确认操作', list(operations.map(operationListItem), '暂无待确认操作。'))}
      ${section('已上报版本', list([...versionCounts].map(([label, count]) => `${label} · ${count}`), '暂无版本上报。') + `<p>${link(routes.versions, '查看版本清单')}</p>`)}
    </div>
    ${resourceAttention ? `<div class="cards">${resourceAttention}</div>` : ''}`, context, routes.overview);
}

/** Focused Phone Registration page (computers now live solely under DSH 电脑). */
export function consoleDevices(
  context: ConsoleContext,
  accounts: readonly PlatformAccount[],
  _hosts: ConsoleHost[],
  phones: ConsolePhone[],
  appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>,
  receipt?: ConsoleOperation,
): string {
  const { csrf } = context;
  const registrations = phones.map(phone => {
    const name = phoneName(phone);
    const path = phonePath(phone.registrationId);
    const quickActions = unifiedDeviceActions(csrf, 'registration', phone.registrationId, phone.revision, phone.approval, phone.status, routes.devices, true);
    return [
      entity(path, name, phone.registrationId),
      accountCell(phone.accountId, accounts),
      unifiedDevicePill(phone.approval, phone.status),
      `${overlayPill(phone.overlayStatus)}${phone.overlayHostname ? `<small class="identifier">${code(phone.overlayHostname)}</small>` : ''}`,
      `${versionNumber(appVersions.get(phone.registrationId))}<small class="identifier">${time(phone.lastAppActivityAt, '尚未上报', true)}</small>`,
      `<div class="actions">${quickActions}${renameAction(path, name)}</div>`,
    ];
  });
  return page(
    '手机登记',
    `${reviewReceipt(receipt, routes.devices)}<p class="muted">专注管理手机登记审核、Tailnet Overlay 入网状态与停用/吊销。电脑管理已统一收拢至<a href="${routes.instances}">DSH 电脑</a>。</p>
    ${consoleTable('已登记手机', ['手机', '所属账号', '状态', 'Overlay 入网', 'App 版本与活动', '操作'], registrations, '暂无已登记手机。在 Cetus App 登录后将自动发起登记。', '查找手机')}`,
    context,
    routes.devices,
    '',
    `<a class="button button-quiet" href="${routes.instances}">前往 DSH 电脑 ${icon('arrow')}</a>`,
  );
}

export function consolePhone(
  context: ConsoleContext,
  phone: ConsolePhone,
  peers: ConsolePhone[],
  accounts: readonly PlatformAccount[],
  instances: string,
  report: PlatformVersionInventoryItem | undefined,
  review?: ConsoleOperation,
): string {
  const related = peers.filter(peer => peer.registrationId !== phone.registrationId && peer.deviceId === phone.deviceId);
  const changed = related.some(peer => peer.accountId === phone.accountId && peer.deviceKeyFingerprint !== phone.deviceKeyFingerprint);
  const path = phonePath(phone.registrationId);
  const name = phoneName(phone);
  const owner = accounts.find(a => a.accountId === phone.accountId);
  const hero = `<div class="entity-hero">
    <div class="entity-hero-row">
      <div class="entity-hero-id">
        <span class="entity-avatar" aria-hidden="true">${icon('phone')}</span>
        <div>
          <div class="status-group">
            <h2>${escape(name)}</h2>
            ${unifiedDevicePill(phone.approval, phone.status)}
            ${overlayPill(phone.overlayStatus)}
          </div>
          <div class="entity-meta">
            <span>所属账号：${owner ? link(`${userPath(owner.accountId)}#tab-phones`, `${owner.displayName} (@${owner.username})`) : escape(phone.accountId)}</span>
            <span>·</span>
            ${code(phone.registrationId)}
            ${copyButton(phone.registrationId, '登记编号已复制', '复制编号')}
          </div>
        </div>
      </div>
      <div class="actions">
        <a class="button button-quiet" href="${routes.audit}/${escape(phone.registrationId)}">查看审计</a>
        <a class="button button-quiet" href="${routes.devices}">返回手机列表</a>
      </div>
    </div>
    <p id="name-saved" class="notice fragment-notice" tabindex="-1" role="status">手机显示名称已保存。</p>
    <details class="compact-rename" id="name-editor" tabindex="-1">
      <summary>${icon('edit')}<span>修改手机显示名称</span></summary>
      ${form(path, context.csrf, `<p><label for="phone-alias">手机显示名称</label><input id="phone-alias" name="alias" value="${escape(phone.alias ?? '')}" maxlength="${phoneAliasMaxLength}" aria-describedby="phone-name-hint"></p>
        <p id="phone-name-hint" class="muted">名称仅在管理端显示。清空后使用设备编号后八位。</p>`, '保存显示名称', { buttonClass: 'button-primary' })}
    </details>
  </div>`;

  return page(name, `${reviewReceipt(review, path)}${hero}
    ${changed ? '<p role="alert"><strong>此账号的同一设备 ID 已更换密钥指纹。</strong> 批准前请核实新身份。</p>' : ''}
    <p id="review-unchanged" class="notice fragment-notice" role="status">该审核决定已记录。</p>
    <div class="detail-grid">
      ${section('设备审核与状态控制', `<p class="muted">最近审核：${time(phone.reviewedAt)} · 审核人：${phone.reviewedBy ? userLink(phone.reviewedBy, accounts) : '尚未审核'}</p>
        ${unifiedDeviceActions(context.csrf, 'registration', phone.registrationId, phone.revision, phone.approval, phone.status, path)}`)}
      ${section('入网与版本状态', rows([
        ['最近 App 活动', time(phone.lastAppActivityAt)],
        ['Overlay 状态', overlayPill(phone.overlayStatus)],
        ['Overlay 主机名', phone.overlayHostname ? code(phone.overlayHostname) : '—'],
        ['已上报 App 版本', versionNumber(report)],
        ['最近版本上报', time(report?.lastReportedAt ?? null)],
      ]))}
    </div>
    ${section('已授权的 DSH 电脑', instances)}
    ${related.length ? section('同一设备 ID 的其他登记', '<p class="muted">每条登记分别关联账号与审核决定。</p>' + list(related.map(peer => `${phoneLink(peer)} · ${userLink(peer.accountId, accounts)} · ${code(peer.deviceKeyFingerprint)} · ${stateLabel(peer.approval)} · ${stateLabel(peer.status)}`), '')) : ''}
    <details class="fold"><summary>技术元数据（设备 ID / 公钥指纹 / 修订号）</summary>
      ${rows([['登记编号', code(phone.registrationId)], ['设备 ID', code(phone.deviceId)],
        ['密钥指纹', code(phone.deviceKeyFingerprint)], ['登记时间', time(phone.createdAt)], ['修订号', code(phone.revision)]])}
    </details>`, context, routes.devices);
}

export function consoleInstances(
  context: ConsoleContext,
  hosts: ConsoleHost[],
  accounts: readonly PlatformAccount[] = [],
  accessByHost?: ReadonlyMap<string, ConsoleHostAccess>,
): string {
  const accountById = new Map(accounts.map(a => [a.accountId, a]));
  return page('DSH 电脑', `<p class="muted">统一管理每台 DSH 电脑的接入向导、归属账号、逐台手机授权与扩展接入资源。</p>
    ${consoleTable('电脑实例目录', ['电脑', '状态', '连接', '归属模式与授权', '同步状态', '操作'], hosts.map(view => {
      const { host, displayName } = view;
      const path = hostPath(host.hostId);
      const owner = host.exclusiveOwnerAccountId ? accountById.get(host.exclusiveOwnerAccountId) : undefined;
      const access = accessByHost?.get(host.hostId);
      const grantedPhones = access ? access.grants.filter(g => g.current).length : null;
      const modeDesc = host.mode === 'exclusive'
        ? `<span class="pill owner">独享 · ${escape(owner?.displayName ?? host.exclusiveOwnerAccountId ?? '未知')}</span>${grantedPhones !== null ? `<small class="identifier">已生效手机授权 ${grantedPhones} 台</small>` : ''}`
        : host.mode === 'shared'
          ? '<span class="pill">共享模式</span>'
          : '<span class="pill pending">尚未绑定归属</span>';
      const cta = host.mode === null || host.approval === 'pending'
        ? `<a class="button button-primary" href="${path}">开始接入向导</a>`
        : `<a class="button" href="${path}">管理授权</a>`;
      return [
        `${entity(path, displayName, host.hostId)}<small class="identifier">Bridge ${escape(host.bridgeVersion)} · DSH ${escape(host.dshVersion)}</small>`,
        unifiedDevicePill(host.approval, host.status),
        contactPill(view.contact),
        modeDesc,
        `${escape(syncLabels[view.sync])}<small class="identifier">修订 ${host.appliedRevision} / ${host.desiredRevision}</small>`,
        `<div class="actions">${cta}${renameAction(path, displayName)}</div>`,
      ];
    }), '暂无已登记电脑。在目标电脑配置并启动 Bridge 后将自动出现在此处。', '查找电脑')}`, context, routes.instances);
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

const authorizationPill = (entry: { desired: PlatformStatus; applied: PlatformStatus | null; current: boolean } | undefined) => {
  if (!entry) return '<span class="pill">未授权</span>';
  if (entry.current) return '<span class="pill active">已生效</span>';
  if (entry.desired === 'enabled') return '<span class="pill syncing">等待电脑同步</span>';
  return `<span class="pill off">${escape(stateLabel(entry.desired))}</span>`;
};

function hostAccess(
  context: ConsoleContext,
  view: ConsoleHost,
  access: ConsoleHostAccess,
  accounts: readonly PlatformAccount[],
  phones: ConsolePhone[],
  returnTo: string,
): string {
  const { host } = view;
  const ctrl = (kind: string, fields: string, submit: string, buttonClass?: string) =>
    operationForm(context.csrf, kind, host.hostId, host.desiredRevision, fields, submit, { returnTo, buttonClass });
  const memberById = new Map(access.members.map(member => [member.accountId, member]));
  const selectable = accounts.filter(account => account.status === 'active' && (host.mode === 'shared' || host.exclusiveOwnerAccountId === account.accountId));
  const addable = selectable.filter(account => memberById.get(account.accountId)?.desired !== 'enabled');
  const add = addable.length && host.mode && host.status === 'enabled' && host.approval === 'approved'
    ? (addable.length === 1
      ? ctrl('instance.member.set', hidden('accountId', addable[0]!.accountId) + hidden('status', 'enabled'), `启用成员：${addable[0]!.displayName}`, 'button-primary')
      : ctrl('instance.member.set', select('accountId', '账号', accountOptions(addable)) + hidden('status', 'enabled'), '启用成员', 'button-primary'))
    : '';

  const memberRows = access.members.map(member => {
    const account = accounts.find(a => a.accountId === member.accountId);
    const label = account ? `${link(userPath(account.accountId), account.displayName)} <small>@${escape(account.username)}</small>` : code(member.accountId);
    const actions: string[] = [];
    if (member.desired !== 'enabled' && selectable.some(a => a.accountId === member.accountId) && host.approval === 'approved' && host.status === 'enabled') {
      actions.push(ctrl('instance.member.set', hidden('accountId', member.accountId) + hidden('status', 'enabled'), '恢复成员', 'button-primary'));
    }
    if (member.desired === 'enabled') {
      actions.push(ctrl('instance.member.set', hidden('accountId', member.accountId) + hidden('status', 'disabled'), '暂停成员'));
    }
    if (member.desired !== 'revoked') {
      actions.push(`<details class="danger-fold"><summary>撤销成员</summary><div class="confirm"><p>撤销后该账号及其手机将无法继续连接此电脑。</p>${ctrl('instance.member.set', hidden('accountId', member.accountId) + hidden('status', 'revoked'), '确认撤销', 'button-danger-solid')}</div></details>`);
    }
    return `<div class="perm-row">
      <div class="perm-info">
        <div class="status-group"><strong>${label}</strong>${authorizationPill(member)}</div>
        <small>期望 ${stateLabel(member.desired)} · 生效 ${member.applied ? stateLabel(member.applied) : '待确认'}</small>
      </div>
      <div class="perm-actions">${actions.join('')}</div>
    </div>`;
  });

  const registered = phones.filter(phone => memberById.has(phone.accountId) && phone.status !== 'revoked');
  const grantsByPhone = new Map(access.grants.map(grant => [grant.registrationId, grant]));
  const grantRows = registered.map(phone => {
    const grant = grantsByPhone.get(phone.registrationId);
    const member = memberById.get(phone.accountId);
    const phoneReady = phone.approval === 'approved' && phone.status === 'enabled';
    const hostReady = host.approval === 'approved' && host.status === 'enabled' && host.mode !== null;
    const canEnable = phoneReady && hostReady && member?.desired === 'enabled' && selectable.some(account => account.accountId === phone.accountId);
    const actions: string[] = [];
    let blocker = '';
    if (!phoneReady) {
      blocker = phone.approval === 'pending' ? '需先批准此手机' : '手机当前未启用';
      if (phone.approval === 'pending') {
        actions.push(operationForm(context.csrf, 'registration.approval.set', phone.registrationId, phone.revision, hidden('approval', 'yes'), '立即批准手机', { returnTo, buttonClass: 'button-primary' }));
      }
    } else if (!member?.current) {
      blocker = member?.desired === 'enabled' ? '等待成员资格同步生效后即可授权' : '账号成员资格未启用';
    }
    if (canEnable && grant?.desired !== 'enabled') {
      actions.push(ctrl('instance.phone-grant.set', hidden('registrationId', phone.registrationId) + hidden('status', 'enabled'), '授权此手机', 'button-primary'));
    }
    if (grant?.desired === 'enabled') {
      actions.push(ctrl('instance.phone-grant.set', hidden('registrationId', phone.registrationId) + hidden('status', 'disabled'), '暂停手机授权'));
    }
    if (grant && grant.desired !== 'revoked') {
      actions.push(`<details class="danger-fold"><summary>撤销授权</summary><div class="confirm"><p>撤销手机「${escape(phoneName(phone))}」对该电脑的连接授权？</p>${ctrl('instance.phone-grant.set', hidden('registrationId', phone.registrationId) + hidden('status', 'revoked'), '确认撤销', 'button-danger-solid')}</div></details>`);
    }
    const owner = accounts.find(a => a.accountId === phone.accountId);
    return `<div class="perm-row">
      <div class="perm-info">
        <div class="status-group">
          <strong>${phoneLink(phone)}</strong>
          ${unifiedDevicePill(phone.approval, phone.status)}
          ${overlayPill(phone.overlayStatus)}
          ${authorizationPill(grant)}
        </div>
        <small>归属：${owner ? escape(owner.displayName) : escape(phone.accountId)}${blocker ? ` · <span style="color:var(--warn)">${escape(blocker)}</span>` : ''}</small>
      </div>
      <div class="perm-actions">${actions.join('')}</div>
    </div>`;
  });

  const membersBody = memberRows.length ? `<div class="perm-list">${memberRows.join('')}</div>` : '<p class="muted">暂无实例成员。</p>';
  const grantsBody = grantRows.length ? `<div class="perm-list">${grantRows.join('')}</div>` : '<p class="muted">实例成员尚未登记手机。</p>';
  return section('实例成员', `${host.mode === 'exclusive' ? '<p class="muted">当前为固定所有者独享模式，仅归属账号可作为成员。</p>' : ''}${membersBody}${add ? `<div style="margin-top:12px">${add}</div>` : ''}`)
    + section('手机授权', `<p class="muted">每台手机需分别授权，并完成批准与 Tailnet 入网后方可直连此电脑。</p>${grantsBody}`);
}

function hostOnboardingWizard(
  context: ConsoleContext,
  view: ConsoleHost,
  mode: ReturnType<PlatformControl['consoleMode']>,
  access: ConsoleHostAccess,
  accounts: readonly PlatformAccount[],
  phones: ConsolePhone[],
): string {
  const { host } = view;
  if (host.status === 'revoked') return '';
  const owner = host.exclusiveOwnerAccountId ? accounts.find(a => a.accountId === host.exclusiveOwnerAccountId) : undefined;
  const ownerMember = host.exclusiveOwnerAccountId ? access.members.find(m => m.accountId === host.exclusiveOwnerAccountId) : undefined;
  const ownerPhones = host.exclusiveOwnerAccountId
    ? phones.filter(p => p.accountId === host.exclusiveOwnerAccountId && p.status !== 'revoked')
    : [];
  const hasAnyGrantedPhone = ownerPhones.some(p => access.grants.some(g => g.registrationId === p.registrationId && g.current));

  // Show wizard while setup is incomplete (pending approval, unclaimed, mode syncing, owner not yet active member, or zero phones granted yet)
  const needsWizard = host.approval === 'pending'
    || host.mode === null
    || host.pendingModeOperationId !== null
    || (host.mode === 'exclusive' && (!ownerMember?.current || !hasAnyGrantedPhone));
  if (!needsWizard) return '';

  const base = hostPath(host.hostId);
  const step = host.approval !== 'approved' || host.status !== 'enabled'
    ? 1
    : host.mode === null && !host.pendingModeOperationId
      ? 2
      : (host.pendingModeOperationId !== null || (host.mode === 'exclusive' && !ownerMember?.current))
        ? 3
        : 4;

  const stepItem = (num: number, title: string) => {
    const cls = step > num ? 'done' : step === num ? 'current' : '';
    return `<div class="wizard-step ${cls}"><span class="wizard-step-num">${step > num ? '✓' : num}</span><span>${escape(title)}</span></div>`;
  };

  let body = '';
  if (step === 1) {
    body = `<p>请核对上报名称 <strong>${escape(host.displayName)}</strong> 与密钥指纹 ${code(host.hostKeyFingerprint)}，确认后点击批准接入。</p>
      ${unifiedDeviceActions(context.csrf, 'instance', host.hostId, host.desiredRevision, host.approval, host.status, base)}`;
  } else if (step === 2) {
    const active = accountOptions(accounts.filter(a => a.status === 'active'));
    if (mode.domainId && active.length) {
      body = `<p>已上报物理桌面域 ${code(mode.domainId)}。绑定固定所有者并经电脑回执后，系统将自动衔接启用该账号的实例成员资格。</p>
        ${operationForm(
          context.csrf,
          'fixed-owner.claim',
          host.hostId,
          host.desiredRevision,
          hidden('domainId', mode.domainId)
            + select('accountId', '归属账号（固定所有者）', active)
            + `<p><label><input name="consent" type="checkbox" value="${wholeDomainConsent}" required> 我授权此账号访问该桌面域全部既有历史与未来桌面业务。</label></p>`,
          '确认绑定固定所有者',
          { returnTo: `${base}#auto-member`, buttonClass: 'button-primary' },
        )}`;
    } else if (mode.coordinated) {
      body = `<p>此测试夹具实例支持独享或共享模式：</p><div class="actions">
        ${operationForm(context.csrf, 'instance.mode.set', host.hostId, host.desiredRevision, hidden('mode', 'shared') + hidden('accountId', ''), '申请共享模式', { returnTo: base })}
        ${active.length ? operationForm(context.csrf, 'instance.mode.set', host.hostId, host.desiredRevision, hidden('mode', 'exclusive') + select('accountId', '独享所有者账号', active), '申请独享模式', { returnTo: base }) : ''}
      </div>`;
    } else {
      body = '<p class="muted">等待 Bridge 上报物理桌面域信息（请确认 Bridge 已开启 <code>platformProviderEnabled</code> 并配置 <code>platformHistoryRoot</code>）。</p>';
    }
  } else if (step === 3) {
    if (host.pendingModeOperationId) {
      body = `<div class="notice is-syncing" data-poll-op="${escape(host.pendingModeOperationId)}" data-poll-reload="${escape(`${base}#auto-member`)}">
        <span data-poll-status>正在等待电脑 Bridge 确认固定所有者策略…</span> · ${link(operationPath(host.pendingModeOperationId), '查看同步详情')}
      </div>`;
    } else if (host.mode === 'exclusive' && host.exclusiveOwnerAccountId) {
      if (ownerMember?.desired === 'enabled' && !ownerMember.current) {
        body = `<p class="notice is-syncing">归属账号 <strong>${escape(owner?.displayName ?? host.exclusiveOwnerAccountId)}</strong> 的成员资格已提交，等待电脑 Bridge 确认策略生效（确认后自动进入第 4 步）。${link(`${base}/operations`, '查看同步记录')}</p>`;
      } else {
        body = `<p>固定所有者 <strong>${escape(owner?.displayName ?? host.exclusiveOwnerAccountId)}</strong> 已由电脑确认。点击下方按钮启用该账号成员资格，完成后即可勾选放行手机：</p>
          <form method="post" action="${routes.control}" data-auto-submit="owner-member">
            ${hidden('csrf', context.csrf)}${hidden('operationId', platformId('op_'))}${hidden('type', 'instance.member.set')}
            ${hidden('target', host.hostId)}${hidden('expectedRevision', host.desiredRevision)}${hidden('returnTo', base)}
            ${hidden('accountId', host.exclusiveOwnerAccountId)}${hidden('status', 'enabled')}
            <button type="submit" class="button-primary">启用归属账号成员资格并继续</button>
          </form>`;
      }
    }
  } else {
    // Step 4: grant owner's phones right in place
    if (!ownerPhones.length) {
      body = `<p class="muted">归属账号 <strong>${escape(owner?.displayName ?? '')}</strong> 尚未登记手机。请用该账号在 Cetus App 登录发起登记，然后刷新此页勾选放行。</p>`;
    } else {
      body = `<p>电脑与归属成员已就绪！点击下方按钮即可放行该账号名下的手机：</p><div class="perm-list">${ownerPhones.map(phone => {
        const grant = access.grants.find(g => g.registrationId === phone.registrationId);
        const ready = phone.approval === 'approved' && phone.status === 'enabled';
        const btn = !ready
          ? (phone.approval === 'pending'
            ? operationForm(context.csrf, 'registration.approval.set', phone.registrationId, phone.revision, hidden('approval', 'yes'), '先批准此手机', { returnTo: base, buttonClass: 'button-primary' })
            : '<span class="muted">手机已停用</span>')
          : grant?.desired === 'enabled'
            ? '<span class="pill active">已提交授权</span>'
            : operationForm(context.csrf, 'instance.phone-grant.set', host.hostId, host.desiredRevision, hidden('registrationId', phone.registrationId) + hidden('status', 'enabled'), '授权此手机', { returnTo: base, buttonClass: 'button-primary' });
        return `<div class="perm-row">
          <div class="perm-info">
            <div class="status-group"><strong>${phoneLink(phone)}</strong>${unifiedDevicePill(phone.approval, phone.status)}${overlayPill(phone.overlayStatus)}${authorizationPill(grant)}</div>
          </div>
          <div class="perm-actions">${btn}</div>
        </div>`;
      }).join('')}</div>`;
    }
  }

  return `<section class="panel wizard-panel">
    <h2>DSH 电脑接入向导</h2>
    <div class="wizard-steps">${stepItem(1, '批准电脑接入')}${stepItem(2, '绑定固定所有者')}${stepItem(3, '同步策略与成员')}${stepItem(4, '放行名下手机')}</div>
    ${body}
  </section>`;
}

function hostMode(context: ConsoleContext, view: ConsoleHost, mode: ReturnType<PlatformControl['consoleMode']>, accounts: readonly PlatformAccount[]): string {
  const { host } = view;
  const base = hostPath(host.hostId);
  const ctrl = (kind: string, fields: string, submit: string) => operationForm(context.csrf, kind, host.hostId, host.desiredRevision, fields, submit, { returnTo: base });
  if (host.pendingModeOperationId) return `<p>${link(operationPath(host.pendingModeOperationId), '查看待处理模式变更')}</p>`;
  if (mode.claimed) return '<p>整个已上报桌面域均归该实例的固定所有者使用。</p>';
  if (host.approval !== 'approved' || host.status !== 'enabled') return '<p>申请模式前请先批准并启用实例。</p>';
  const active = accountOptions(accounts.filter(account => account.status === 'active'));
  const coordinated = mode.coordinated ? [
    host.mode !== 'shared' ? ctrl('instance.mode.set', hidden('mode', 'shared') + hidden('accountId', ''), '申请共享模式') : '',
    active.length ? ctrl('instance.mode.set', hidden('mode', 'exclusive') + select('accountId', '独享所有者账号', active), '申请独享模式') : '',
  ].join('') : '';
  return coordinated || '<p class="muted">此实例当前没有其他模式变更选项。</p>';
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
const tabs: [InstanceTab, string][] = [['overview', '授权与概况'], ['members', '成员与手机'], ['resources', '扩展接入'], ['operations', '同步与操作']];

export function consoleInstance(
  context: ConsoleContext,
  view: ConsoleHost,
  peers: ConsoleHost[],
  accounts: readonly PlatformAccount[],
  phones: ConsolePhone[],
  access: ConsoleHostAccess,
  mode: ReturnType<PlatformControl['consoleMode']>,
  inventory: ConsoleInventory,
  versionReportAt: number | null,
  tab: InstanceTab = 'overview',
  resourceContent = '',
  operations: ConsoleOperation[] = [],
  review?: ConsoleOperation,
): string {
  const { host } = view;
  const duplicates = peers.filter(peer => peer.host.hostId !== host.hostId && peer.displayName === view.displayName);
  const eligible = new Set(access.members.filter(member => member.current).map(member => member.accountId));
  const base = hostPath(host.hostId);
  const nav = `<nav class="tabs" aria-label="实例详情">${tabs.map(([key, label]) => `<a href="${escape(key === 'overview' ? base : `${base}/${key}`)}"${key === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const owner = host.exclusiveOwnerAccountId ? accounts.find(a => a.accountId === host.exclusiveOwnerAccountId) : undefined;
  const ownerPhones = owner ? phones.filter(p => p.accountId === owner.accountId && p.status !== 'revoked') : [];
  const reloadTarget = host.pendingModeOperationId ? `${base}#auto-member` : base;

  const hero = `<div class="entity-hero">
    <div class="entity-hero-row">
      <div class="entity-hero-id">
        <span class="entity-avatar" aria-hidden="true">${icon('computer')}</span>
        <div>
          <div class="status-group">
            <h2>${escape(view.displayName)}</h2>
            ${unifiedDevicePill(host.approval, host.status)}
            ${contactPill(view.contact)}
            ${owner ? `<span class="pill owner">归属 ${escape(owner.displayName)}</span>` : ''}
          </div>
          <div class="entity-meta">
            <span>${escape(host.osVersion)}</span>
            <span>·</span>
            <span>Bridge ${escape(host.bridgeVersion)} / DSH ${escape(host.dshVersion)}</span>
            <span>·</span>
            ${code(host.hostId)}
            ${copyButton(host.hostId, '实例 ID 已复制', '复制 ID')}
          </div>
        </div>
      </div>
      <div class="actions">
        <a class="button button-quiet" href="${routes.audit}/${escape(host.hostId)}">查看审计</a>
        <a class="button button-quiet" href="${routes.instances}">返回列表</a>
      </div>
    </div>
    <p id="name-saved" class="notice fragment-notice" tabindex="-1" role="status">电脑显示名称已保存。</p>
    <details class="compact-rename" id="name-editor" tabindex="-1">
      <summary>${icon('edit')}<span>修改电脑显示名称</span></summary>
      ${form(base, context.csrf, `<p><label for="host-alias">实例显示别名</label><input id="host-alias" name="alias" value="${escape(view.alias ?? '')}" maxlength="${hostAliasMaxLength}" aria-describedby="alias-hint"></p><p id="alias-hint" class="muted">留空后使用 Bridge 最近上报的名称。</p>`, '保存显示名称', { buttonClass: 'button-primary' })}
    </details>
  </div>`;

  const render = (content: string) => page(
    view.displayName,
    `${reviewReceipt(review, reloadTarget)}${hero}${nav}${content}`,
    context,
    routes.instances,
    tab === 'resources' ? `<script>${RESOURCE_DRAWER_SCRIPT}</script>` : '',
  );

  if (tab === 'members') return render(hostAccess(context, view, access, accounts, phones, `${base}/members`));
  if (tab === 'resources') return render(resourceContent);
  if (tab === 'operations') return render(section('操作记录', list(operations.map(operationListItem), '暂无实例操作记录。')) + resourceContent);

  const wizardHtml = hostOnboardingWizard(context, view, mode, access, accounts, phones);
  const showSharedBlocks = mode.coordinated || inventory.supported || host.mode === 'shared';
  const showQuickAccess = host.mode !== null && !wizardHtml;

  return render(`
    <p id="review-unchanged" class="notice fragment-notice" role="status">该审核决定已记录。</p>
    ${duplicates.length ? section('同名电脑提醒', '<p><strong>请核实实例 ID 和密钥指纹。</strong> 每台电脑拥有独立身份。</p>'
      + list(duplicates.map(peer => `${hostLink(peer)} · ${code(peer.host.hostKeyFingerprint)}`), '')) : ''}
    ${wizardHtml}
    ${section('连通性自检', hostDiagnosticStrip(view, access, owner, ownerPhones))}
    ${showQuickAccess ? hostAccess(context, view, access, accounts, phones, base) : ''}
    ${section('实例状态控制', `<p class="muted">暂停可随时恢复；永久吊销不可逆并会立即阻断全部连接。</p>${unifiedDeviceActions(context.csrf, 'instance', host.hostId, host.desiredRevision, host.approval, host.status, base)}`)}
    ${showSharedBlocks ? section('模式变更', hostMode(context, view, mode, accounts)) : ''}
    ${showSharedBlocks ? `<section id="first-assignment"><h2>会话首次分配</h2>${inventoryForms(context, view, inventory, accounts.filter(account => eligible.has(account.accountId)))}</section>` : ''}
    <details class="fold">
      <summary>技术与策略同步详情（实例资料 / 修订号 / 策略期限）</summary>
      <div class="detail-grid">
        <div><h3>实例资料</h3>${rows([['Bridge 上报名称', escape(host.displayName)], ['密钥指纹', code(host.hostKeyFingerprint)], ['描述', escape(host.description)], ['系统版本', escape(host.osVersion)], ['DSH 版本', escape(host.dshVersion)], ['Bridge 版本', escape(host.bridgeVersion)], ['最近版本上报', time(versionReportAt)]])}</div>
        <div><h3>连接与策略</h3>${hostFacts(view, host.exclusiveOwnerAccountId ? userLink(host.exclusiveOwnerAccountId, accounts) : '无')}</div>
      </div>
    </details>`);
}

// ---------- Account Detail Interactive 5-Tab Builders ----------

export function accountPhonesTab(context: ConsoleContext, account: PlatformAccount, phones: readonly ConsolePhone[]): string {
  const target = `${userPath(account.accountId)}#tab-phones`;
  if (!phones.length) {
    return section('已登记手机', '<p class="muted">该账号尚未登记手机。使用此账号登录 Cetus App 后将自动发起登记。</p>');
  }
  const rowsHtml = phones.map(phone => `<div class="perm-row">
    <div class="perm-info">
      <div class="status-group">
        <strong>${phoneLink(phone)}</strong>
        ${unifiedDevicePill(phone.approval, phone.status)}
        ${overlayPill(phone.overlayStatus)}
      </div>
      <small>登记编号 ${code(phone.registrationId)} · 最近活动 ${time(phone.lastAppActivityAt, '尚未上报', true)}${phone.overlayHostname ? ` · 节点 ${code(phone.overlayHostname)}` : ''}</small>
    </div>
    <div class="perm-actions">
      ${unifiedDeviceActions(context.csrf, 'registration', phone.registrationId, phone.revision, phone.approval, phone.status, target, true)}
      <a class="button button-quiet" href="${phonePath(phone.registrationId)}">详情</a>
    </div>
  </div>`).join('');
  return section(`已登记手机（${phones.length}）`, `<p class="muted">在此可直接批准、暂停或永久吊销该账号名下的手机登记。</p><div class="perm-list">${rowsHtml}</div>`);
}

export function accountHostsTab(
  context: ConsoleContext,
  account: PlatformAccount,
  hosts: readonly { view: ConsoleHost; access: ConsoleHostAccess }[],
  accountPhones: readonly ConsolePhone[],
): string {
  const target = `${userPath(account.accountId)}#tab-hosts`;
  const relevant = hosts.filter(({ view, access }) =>
    view.host.exclusiveOwnerAccountId === account.accountId
    || access.members.some(m => m.accountId === account.accountId)
    || access.grants.some(g => g.accountId === account.accountId),
  );
  if (!relevant.length) {
    return section('DSH 电脑权限', `<p class="muted">该账号暂未绑定任何 DSH 电脑。可在<a href="${routes.instances}">DSH 电脑</a>页面中为未认领电脑绑定此账号。</p>`);
  }
  const activePhones = accountPhones.filter(p => p.status !== 'revoked');
  const cards = relevant.map(({ view, access }) => {
    const { host } = view;
    const member = access.members.find(m => m.accountId === account.accountId);
    const isOwner = host.exclusiveOwnerAccountId === account.accountId;
    const memberAction = (!member || member.desired !== 'enabled') && account.status === 'active' && host.approval === 'approved' && host.status === 'enabled' && host.mode !== null && (host.mode === 'shared' || isOwner)
      ? operationForm(context.csrf, 'instance.member.set', host.hostId, host.desiredRevision, hidden('accountId', account.accountId) + hidden('status', 'enabled'), '启用实例成员', { returnTo: target, buttonClass: 'button-primary' })
      : member?.desired === 'enabled'
        ? operationForm(context.csrf, 'instance.member.set', host.hostId, host.desiredRevision, hidden('accountId', account.accountId) + hidden('status', 'disabled'), '暂停成员资格', { returnTo: target })
        : '';

    const phoneRows = activePhones.map(phone => {
      const grant = access.grants.find(g => g.registrationId === phone.registrationId);
      const phoneReady = phone.approval === 'approved' && phone.status === 'enabled';
      const canEnable = account.status === 'active' && phoneReady && host.approval === 'approved' && host.status === 'enabled' && member?.current;
      let actionHtml = '';
      let hint = '';
      if (!phoneReady) {
        hint = phone.approval === 'pending' ? '需先批准此手机' : '手机未启用';
        if (phone.approval === 'pending') {
          actionHtml = operationForm(context.csrf, 'registration.approval.set', phone.registrationId, phone.revision, hidden('approval', 'yes'), '立即批准', { returnTo: target, buttonClass: 'button-primary' });
        }
      } else if (!member?.current) {
        hint = member?.desired === 'enabled' ? '等待成员资格同步生效' : '需先启用实例成员资格';
      } else if (grant?.desired === 'enabled') {
        actionHtml = operationForm(context.csrf, 'instance.phone-grant.set', host.hostId, host.desiredRevision, hidden('registrationId', phone.registrationId) + hidden('status', 'disabled'), '暂停授权', { returnTo: target });
      } else if (canEnable) {
        actionHtml = operationForm(context.csrf, 'instance.phone-grant.set', host.hostId, host.desiredRevision, hidden('registrationId', phone.registrationId) + hidden('status', 'enabled'), '授权此手机', { returnTo: target, buttonClass: 'button-primary' });
      }
      return `<div class="perm-row">
        <div class="perm-info">
          <div class="status-group">
            <strong>${phoneLink(phone)}</strong>
            ${unifiedDevicePill(phone.approval, phone.status)}
            ${overlayPill(phone.overlayStatus)}
            ${authorizationPill(grant)}
          </div>
          ${hint ? `<small style="color:var(--warn)">${escape(hint)}</small>` : ''}
        </div>
        <div class="perm-actions">${actionHtml}</div>
      </div>`;
    }).join('');

    return `<section class="panel">
      <div class="entity-hero-row">
        <div>
          <div class="status-group">
            <h3>${link(hostPath(host.hostId), view.displayName)}</h3>
            ${isOwner ? '<span class="pill owner">固定所有者</span>' : ''}
            ${contactPill(view.contact)}
            ${authorizationPill(member)}
          </div>
          <small class="muted">${escape(host.osVersion)} · ${escape(syncLabels[view.sync])}</small>
        </div>
        <div class="actions">${memberAction}<a class="button button-quiet" href="${hostPath(host.hostId)}">电脑详情</a></div>
      </div>
      ${hostDiagnosticStrip(view, access, account, activePhones)}
      <h4>名下手机连接授权</h4>
      ${activePhones.length ? `<div class="perm-list">${phoneRows}</div>` : '<p class="muted">该账号尚未登记手机。</p>'}
    </section>`;
  }).join('');

  return `<p class="muted">DSH 电脑采用「固定所有者 / 实例成员 + 逐台手机授权」机制，手机另需已批准并完成 Tailnet 入网。</p>${cards}`;
}

export function accountBotsTab(
  context: ConsoleContext,
  account: PlatformAccount,
  botNodes: readonly ConsoleBotNodeView[],
  personalBotHtml: string,
): string {
  const target = `${userPath(account.accountId)}#tab-bots`;
  const allBots = botNodes.flatMap(node => node.bots.map(bot => ({ node, bot })));
  const rowsHtml = allBots.map(({ node, bot }) => {
    const nodeReady = node.approval === 'approved' && node.status === 'enabled';
    const grant = bot.grants.find(g => g.accountId === account.accountId);
    const enabled = grant?.status === 'enabled';
    let actionHtml = '';
    if (!nodeReady) {
      actionHtml = node.approval === 'pending'
        ? form(relationshipControlPath, context.csrf, hidden('workspaceAccount', account.accountId) + hidden('returnTo', target)
          + hidden('type', 'bot.node.approval.set') + hidden('nodeId', node.nodeId) + hidden('approval', 'yes')
          + hidden('expectedRevision', node.desiredRevision) + hidden('operationId', platformId('op_')), '先批准节点', { buttonClass: 'button-primary' })
        : '<span class="muted">所属节点未启用</span>';
    } else if (account.status !== 'active') {
      actionHtml = '<span class="muted">账号未启用</span>';
    } else if (enabled) {
      actionHtml = `<details class="danger-fold"><summary>撤销授权</summary><div class="confirm"><p>撤销后该账号将立即失去「${escape(bot.displayName)}」访问权。</p>${form(relationshipControlPath, context.csrf,
        hidden('workspaceAccount', account.accountId) + hidden('returnTo', target) + hidden('type', 'bot.grant.set')
        + hidden('nodeId', node.nodeId) + hidden('botId', bot.botId) + hidden('accountId', account.accountId)
        + hidden('status', 'revoked') + hidden('role', grant?.role ?? 'user') + hidden('operationId', platformId('op_')), '确认撤销', { buttonClass: 'button-danger-solid' })}</div></details>`;
    } else {
      actionHtml = form(relationshipControlPath, context.csrf,
        hidden('workspaceAccount', account.accountId) + hidden('returnTo', target) + hidden('type', 'bot.grant.set')
        + hidden('nodeId', node.nodeId) + hidden('botId', bot.botId) + hidden('accountId', account.accountId)
        + hidden('status', 'enabled') + hidden('role', 'user') + hidden('operationId', platformId('op_')), '授予访问', { buttonClass: 'button-primary' });
    }
    const statusBadge = enabled
      ? `<span class="pill ${grant?.applied ? 'active' : 'syncing'}">${grant?.applied ? '已生效' : '等待节点同步'}</span>`
      : '<span class="pill">未授权</span>';
    return `<div class="perm-row">
      <div class="perm-info">
        <div class="status-group"><strong>${escape(bot.displayName)}</strong>${code(bot.botId)}${statusBadge}</div>
        <small>节点：${escape(node.displayName)}${bot.description ? ` · ${escape(bot.description)}` : ''}</small>
      </div>
      <div class="perm-actions">${actionHtml}</div>
    </div>`;
  }).join('');

  const officialSection = section(
    `官方 Bot 授权（共 ${allBots.length} 只）`,
    `<p class="muted">按<strong>账号级</strong>生效：授权后该账号下所有已批准手机均可直连公网 Bot 节点，<strong>无需 Tailscale</strong>。</p>`
      + (allBots.length ? `<div class="perm-list">${rowsHtml}</div>` : '<p class="muted">暂无已上报的官方 Bot。</p>'),
  );
  return officialSection + personalBotHtml;
}

export function accountNasSection(
  context: ConsoleContext,
  account: PlatformAccount,
  nasList: readonly ConsoleNas[],
  hosts: readonly { view: ConsoleHost; access: ConsoleHostAccess }[],
  phones: readonly ConsolePhone[],
): string {
  const target = `${userPath(account.accountId)}#tab-resources`;
  if (!nasList.length) {
    return section('NAS 共享目录', `<p class="muted">尚未登记任何 NAS 共享目录。可前往<a href="${routes.nas}">NAS 共享目录</a>登记并配置读取电脑。</p>`);
  }
  const rowsHtml = nasList.map(nas => {
    const diag = diagnoseNasAccount(nas, account.accountId, hosts, phones);
    const toggle = account.status === 'active'
      ? form(relationshipControlPath, context.csrf, hidden('workspaceAccount', account.accountId) + hidden('returnTo', target)
        + hidden('type', 'nas.grant.set') + hidden('resourceId', nas.resourceId) + hidden('accountId', account.accountId)
        + hidden('granted', diag.hasGrant ? 'no' : 'yes'), diag.hasGrant ? '撤销读取' : '授予读取', { buttonClass: diag.hasGrant ? undefined : 'button-primary' })
      : '<span class="muted">账号未启用</span>';
    return `<div class="perm-row">
      <div class="perm-info">
        <div class="status-group">
          <strong>${escape(nas.displayName)}</strong>
          ${code(nas.resourceId)}
          <span class="pill ${diag.tone}">${escape(diag.summary)}</span>
        </div>
        <small>已配置读取电脑 ${nas.paths.length} 台 · ${link(`${routes.nas}#${nas.resourceId}`, '配置读取路径')}</small>
      </div>
      <div class="perm-actions">${toggle}</div>
    </div>`;
  }).join('');
  return section('NAS 共享目录', `<p class="muted">App 读取 NAS 同时要求：账号有读取权 + 电脑挂载可读 + 账号手机可连该电脑。</p><div class="perm-list">${rowsHtml}</div>`);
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
