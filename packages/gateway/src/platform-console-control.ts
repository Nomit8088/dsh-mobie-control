import type { ControlOperation, PlatformStatus } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView } from './platform-bots.ts';
import { platformId } from './platform-common.ts';
import {
  accountLabel, code, consoleTable, CONSOLE_ROUTES as routes, copyButton, escape, form, hidden, icon,
  operationForm, page, renameAction, rows, time, type ConsoleContext,
} from './platform-console.ts';
import { changedPhoneKeys, hostAliasMaxLength, phoneAliasMaxLength } from './platform-control.ts';
import type { ConsoleDelivery, ConsoleHost, ConsoleHostAccess, ConsoleInventory, ConsoleOperation, ConsolePhone, PlatformControl } from './platform-control.ts';
import { RESOURCE_DRAWER_SCRIPT } from './platform-console-resource-script.ts';
import { relationshipControlPath, type RelationshipPersonalBotSummary } from './platform-console-relationships.ts';
import { wholeDomainConsent } from './platform-fixed-domain.ts';
import type { ConsoleNas } from './platform-nas.ts';
import { accountNasContent } from './platform-console-nas.ts';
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
const userLink = (id: string, accounts: readonly PlatformAccount[]) => {
  const account = accounts.find(account => account.accountId === id);
  return link(userPath(id), account ? accountLabel(account) : id);
};

const versionProduct: Record<PlatformVersionInventoryItem['product'], string> = { app: 'App', bridge: 'Bridge', 'bot-runtime': 'Bot Runtime', dsh: 'DSH', gateway: 'Gateway' };
const versionNumber = (report: PlatformVersionInventoryItem | undefined) => report?.version
  ? escape(report.version) + (report.versionCode === null ? '' : ` · 构建 ${report.versionCode}`) : '未上报';

function select(name: string, label: string, options: [string, string][], selected?: string): string {
  return `<p><label>${escape(label)} <select name="${escape(name)}" required data-confirm-subject>
    <option value="">选择${escape(label)}</option>
    ${options.map(([value, text]) => `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(text)}</option>`).join('')}
    </select></label></p>`;
}

const accountOptions = (accounts: readonly PlatformAccount[]): [string, string][] => accounts.map(account => [account.accountId, accountLabel(account)]);

const reviewUnchanged = '<p id="review-unchanged" class="notice fragment-notice" role="status">该审核决定已记录，未重复修改。请核对当前状态与审计。</p>';
const registerHint = '请本人登录 Cetus App，点击「登记此手机」。';
const phoneReady = (phone: ConsolePhone) => phone.approval === 'approved' && phone.status === 'enabled';
const hostEnabled = (view: ConsoleHost) => view.host.approval === 'approved' && view.host.status === 'enabled';
const hostSettled = (view: ConsoleHost) => !view.host.pendingModeOperationId && !['pending', 'unverified'].includes(view.sync);

function phoneKeyWarning(phone: ConsolePhone, peers: readonly ConsolePhone[]): string {
  const prior = changedPhoneKeys(phone, peers);
  if (!prior.length) return '';
  const historical = phone.status === 'revoked';
  return `<div class="notice is-syncing"><strong>此账号的同一设备 ID 已更换密钥指纹。</strong>
    <div>账号 ${code(phone.accountId)} · 设备 ${code(phone.deviceId)}</div>
    ${prior.map(peer => `<div>${historical ? '其他登记' : '原登记'} ${link(phonePath(peer.registrationId), peer.registrationId)} · ${stateLabel(peer.status)}<br>${historical ? '指纹' : '原指纹'} ${code(peer.deviceKeyFingerprint)}</div>`).join('')}
    <div>${historical ? '本条历史登记' : '新登记'} ${code(phone.registrationId)}<br>${historical ? '指纹' : '新指纹'} ${code(phone.deviceKeyFingerprint)}</div>
    请向本人核实身份。新登记不会继承原登记的逐机授权。</div>`;
}

function phoneApproval(csrf: string, phone: ConsolePhone, peers: readonly ConsolePhone[], returnTo: string, label: string): string {
  const warning = phoneKeyWarning(phone, peers);
  if (warning && returnTo !== phonePath(phone.registrationId)) {
    return `${warning}<a class="button button-primary" href="${phonePath(phone.registrationId)}#key-review">核对登记与指纹</a>`;
  }
  const check = warning ? `<p><label><input type="checkbox" name="verifiedFingerprint" value="${escape(phone.deviceKeyFingerprint)}" required> 我已向本人核实原登记和新登记的指纹，确认批准这条新登记。</label></p>` : '';
  return operationForm(csrf, 'registration.approval.set', phone.registrationId, phone.revision,
    hidden('approval', 'yes') + check, label, { returnTo, buttonClass: 'button-primary',
      confirm: `批准手机「${phoneName(phone)}」的登记 ${phone.registrationId}？账号 ${phone.accountId}。指纹 ${phone.deviceKeyFingerprint}。审核对整个登记有效，入网和每台电脑的授权另行核对。` });
}

function deviceActions(csrf: string, device: ConsolePhone | ConsoleHost, returnTo: string,
  options: { peers: readonly ConsolePhone[]; compact?: boolean } | { access: ConsoleHostAccess }): string {
  const phone = 'registrationId' in device;
  const kind = phone ? 'registration' : 'instance';
  const id = phone ? device.registrationId : device.host.hostId;
  const revision = phone ? device.revision : device.host.desiredRevision;
  const { approval, status } = phone ? device : device.host;
  const compact = 'compact' in options && options.compact;
  const st = unifiedDeviceState(approval, status);
  if (st.code === 'revoked') return '<span class="muted">该设备身份已永久吊销。</span>';
  const target = phone ? `手机「${phoneName(device)}」 ${id} · 账号 ${device.accountId}` : `电脑「${device.displayName}」 ${id}`;
  const impact = 'access' in options
    ? `涉及 ${options.access.members.filter(m => m.desired === 'enabled').length} 个启用成员和 ${options.access.grants.filter(g => g.desired === 'enabled').length} 条启用手机授权。Bot 逐机调度授权将重新核对，已撤销的授权需本人在 App 重授。离线电脑仍待 Bridge 确认。`
    : '影响该登记在全部电脑上的访问，并触发网络节点清理。清理完成前，已有网络路径可能仍可用。';
  const review = (label: string) => phone && 'peers' in options
    ? phoneApproval(csrf, device, options.peers, returnTo, label)
    : !phone && hostSettled(device) ? approveHost(csrf, device, label) : '请先核对未决投递。';
  const revokeFold = `<details class="danger-fold"><summary>${compact ? '吊销' : '永久吊销'}</summary><div class="confirm">
    <p><strong>此操作不可逆。</strong>${escape(target)} 将永久失效，如需再用须重新登记。${escape(impact)}</p>
    ${operationForm(csrf, `${kind}.status.set`, id, revision, hidden('status', 'revoked'), '确认永久吊销', { returnTo, buttonClass: 'button-danger-solid' })}
  </div></details>`;

  if (st.code === 'pending') {
    return `<div class="actions">
      ${review('批准接入')}
      ${operationForm(csrf, `${kind}.approval.set`, id, revision, hidden('approval', 'no'), '拒绝', { returnTo, confirm: `拒绝${target}的接入申请？后续可在详情重新批准。` })}
      ${compact ? '' : revokeFold}
    </div>`;
  }
  if (st.code === 'rejected') {
    return `<div class="actions">${review('重新批准')}${revokeFold}</div>`;
  }
  if (st.code === 'disabled') {
    const hint = phone ? '恢复登记后仍需核对节点清理、重新入网与逐机授权。' : '恢复不会重授已撤销的 Bot 调度权限，仍需等待电脑确认策略。';
    return `<div class="actions">
      ${phone || hostSettled(device) ? operationForm(csrf, `${kind}.status.set`, id, revision, hidden('status', 'enabled'), '恢复使用', { returnTo, buttonClass: 'button-primary', confirm: `恢复${target}？${hint}` }) : '请先核对未决投递。'}
      ${revokeFold}
    </div>`;
  }
  return `<div class="actions">
    ${operationForm(csrf, `${kind}.status.set`, id, revision, hidden('status', 'disabled'), '暂停访问', { returnTo, confirm: `暂停${target}？${impact}` })}
    ${revokeFold}
  </div>`;
}

function approveHost(csrf: string, view: ConsoleHost, label: string): string {
  const { host } = view;
  return operationForm(csrf, 'instance.approval.set', host.hostId, host.desiredRevision, hidden('approval', 'yes'), label,
    { returnTo: hostPath(host.hostId), buttonClass: 'button-primary',
      confirm: `请与目标主机核对实例 ${hostLabel(view)} 和密钥指纹 ${host.hostKeyFingerprint}。确认批准？仍需核对归属、成员与手机授权。` });
}

export function reviewReceipt(view: ConsoleOperation | undefined, reloadUrl?: string): string {
  const op = view?.operation;
  if (!view || !op) return '';
  const unresolved = view.deliveries.filter(delivery => ['pending', 'unverified', 'unknown'].includes(delivery.state)).length;
  const waiting = ['submitted', 'pending_sync', 'applying', 'unknown'].includes(op.status) || unresolved > 0;
  const failed = ['failed', 'blocked'].includes(op.status)
    || view.deliveries.some(delivery => ['failed', 'blocked'].includes(delivery.state));
  const status = operationStatus(op, view.deliveries);
  const label = op.type.endsWith('.approval.set') ? '审核操作已提交' : '关联操作已提交';
  const pollAttrs = waiting
    ? ` data-poll-op="${escape(op.operationId)}"${reloadUrl ? ` data-poll-reload="${escape(reloadUrl)}"` : ''}`
    : '';
  const parent = op.type === 'instance.mode.set' && reloadUrl?.endsWith('#auto-member') ? ` data-auto-parent="${escape(op.operationId)}"` : '';
  const deliveries = view.deliveries.map(d => `<li>${link(hostPath(d.hostId), d.hostId)} · ${deliveryLabels[d.state]} · 目标修订 ${code(d.desiredRevision)}</li>`);
  return `<div id="review-receipt" class="notice${waiting || failed ? ' is-syncing' : ''}" role="status"${pollAttrs}${parent}>
    <strong>${label} · ${escape(status)}</strong> · ${operationTitles[op.type]} ${operationTarget(op)}
    <div>原操作 ID ${code(op.operationId)} · ${link(operationPath(op.operationId), '查看操作与审计')} · ${link(`${routes.audit}/${op.operationId}`, '查审计事件')}</div>
    ${deliveries.length ? `<div>保留的 Bridge 投递 ${deliveries.length} 条，待核实 ${unresolved} 条</div><ul>${deliveries.join('')}</ul>` : view.deliveryTracking === 'historical' ? '<p>缺少 Bridge 投递历史，请查原操作审计。</p>' : ''}
    ${failed ? '<p>存在失败或已阻止的操作，请核对原因。</p>' : ''}
    ${waiting ? `<span data-poll-status>等待电脑同步确认，请勿重复提交。</span> ${link(operationPath(op.operationId), '按原号重新查询')}` : ''}</div>`;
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
      text: member?.current ? '实例成员资格已生效' : member?.desired === 'enabled' ? `成员资格暂不可用 · ${syncLabels[view.sync]} · 策略${stateLabel(view.policy)}` : '尚未启用实例成员资格',
    });
    const readyPhones = accountPhones.filter(phone =>
      phone.approval === 'approved' && phone.status === 'enabled' && phone.overlayStatus === 'enrolled'
      && access.grants.some(g => g.registrationId === phone.registrationId && g.current),
    );
    items.push({
      ok: readyPhones.length > 0,
      text: readyPhones.length > 0 ? `${readyPhones.length} 台手机满足授权与入网条件` : '尚无同时满足「已批准 + 已入网 + 已授权」的手机',
    });
  }
  return `<div class="diag-strip" aria-label="连通性自检">${items.map(item =>
    `<div class="diag-item ${item.ok ? 'ok' : 'warn'}"><span><span class="diag-mark">${item.ok ? '✓' : '!'}</span>${escape(item.text)}</span></div>`).join('')}</div>
    <p class="muted">在线只表示收到 Bridge 签名联系。业务连接待本人在 App 实测，请刷新实例并打开会话。</p>`;
}

type InstanceAccess = { view: ConsoleHost; access: ConsoleHostAccess };
type AccountBots = ReadonlyMap<string, RelationshipPersonalBotSummary | null>;

function hostNextStep(view: ConsoleHost, access?: ConsoleHostAccess): string {
  const { host } = view;
  if (host.status === 'revoked' || host.approval === 'rejected') return '';
  if (host.approval === 'pending') return '待审核电脑';
  if (!hostEnabled(view)) return '';
  if (host.pendingModeOperationId) return '待确认归属';
  if (host.mode === null) return '待绑定归属';
  if (!access || host.mode === 'shared') return '';
  if (!hostSettled(view)) return '待确认策略';
  if (view.policy !== 'current') return '待核实策略';
  const owner = access.members.find(m => m.accountId === host.exclusiveOwnerAccountId);
  if (!owner) return '待核对成员';
  if (owner.desired !== 'enabled') return '';
  if (!owner.current) return '待核对成员';
  const grants = access.grants.filter(g => g.accountId === owner.accountId);
  if (!grants.length) return '待放行手机';
  return !grants.some(g => g.current) && grants.some(g => g.desired === 'enabled') ? '待核对授权' : '';
}

function accountGuide(accounts: readonly PlatformAccount[], phones: readonly ConsolePhone[], instances: readonly InstanceAccess[],
  bots: AccountBots, nodes: readonly ConsoleBotNodeView[]): string {
  const records = accounts.map(account => {
    const id = account.accountId;
    const path = userPath(id);
    const active = phones.filter(p => p.accountId === id && p.status !== 'revoked');
    const approved = active.filter(phoneReady);
    const enrolled = new Set(approved.filter(p => p.overlayStatus === 'enrolled').map(p => p.registrationId));
    const related = instances.filter(({ view, access }) => view.host.exclusiveOwnerAccountId === id || access.members.some(m => m.accountId === id));
    const matches = related.filter(({ view, access }) => account.status === 'active' && hostEnabled(view)
      && view.contact === 'online' && view.sync === 'synced' && view.policy === 'current'
      && access.members.some(m => m.accountId === id && m.current)
      && access.grants.some(g => g.accountId === id && g.current && enrolled.has(g.registrationId)));
    const bot = bots.get(id);
    const node = nodes.find(n => n.nodeId === bot?.nodeId);
    const progress = !related.length ? link(routes.instances, '绑定电脑') : !matches.length ? link(`${path}#tab-hosts`, '核对成员、策略与逐机放行')
      : `${link(`${path}#tab-hosts`, `${matches.length} 台满足前置条件`)}<small>仍需本人实测</small>`;
    return [entity(path, account.displayName, `@${account.username} · ${id}`),
      account.status === 'active' ? '已启用' : link(path, account.status === 'invited' ? '待激活' : '已停用'),
      link(`${path}#tab-phones`, active.length ? `批准启用 ${approved.length} · 已入网 ${enrolled.size}` : '待本人登记'), progress,
      link(`${path}#tab-bots`, bot ? `${bot.enabled ? '已启用' : '已停用'} · 模型 ${bot.modelCount} · 已用 ${bot.used} / ${bot.limit}` : '配置 Bot 权限')
        + (bot ? `<small>${node ? link(`${routes.bots}#node-${bot.nodeId}`, `${node.displayName} · 已应用 r${node.appliedRevision} / 期望 r${node.desiredRevision}`) : '待核实节点'}</small>` : '')];
  });
  return `<details id="access-guide" class="fold" data-filter-key="access-guide" data-page-size="10"><summary>接入指南 · 按账号核对三步进度</summary>
    <ol><li>${link(`${routes.users}#create-account`, '创建账号')}，将激活码交给本人。</li><li>${registerHint} 管理员在 ${link(routes.devices, '手机登记')} 核实身份后审核。</li>
    <li>工作台需绑定电脑、启用成员并逐台放行手机。公网 Bot 无需入网，另查模型、配额和节点同步。</li></ol>
    <p>管理员也需单独授权。最后请本人在 App 刷新状态，实测连接或试聊。</p>
    ${consoleTable('选择目标账号', ['账号', '1. 激活', '2. 手机登记', '3. DSH 工作台', '3. 公网 Bot'], records, '暂无账号。', '查找目标账号、用户名或 ID')}
  </details>`;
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
  instances: readonly InstanceAccess[] = [],
  recent: readonly ConsoleOperation[] = [],
  accountBots: AccountBots = new Map(),
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
  const versionCounts = new Map<string, number>();
  for (const report of versions) {
    const label = `${versionProduct[report.product]} ${versionNumber(report)}`;
    versionCounts.set(label, (versionCounts.get(label) ?? 0) + 1);
  }

  const accessByHost = new Map(instances.map(({ view, access }) => [view.host.hostId, access]));
  const inboxRows: string[] = [];
  for (const phone of phones.filter(p => p.approval === 'pending' && p.status !== 'revoked')) {
    const owner = accounts.find(a => a.accountId === phone.accountId);
    inboxRows.push(`<div class="inbox-row">
      ${icon('phone')}
      <div class="inbox-info">
        <div class="status-group"><span class="pill pending">待审核手机</span><strong>${phoneLink(phone)}</strong></div>
        <small>${owner ? link(`${userPath(owner.accountId)}#tab-phones`, `${owner.displayName} (@${owner.username})`) : escape(phone.accountId)} · 登记于 ${time(phone.createdAt, '—', true)}</small>
        <small>${code(phone.registrationId)}</small>
      </div>
      <div class="inbox-actions">
        ${phoneReview(context, phone, phones, routes.overview)}
      </div>
    </div>`);
  }
  for (const view of hosts) {
    const { host } = view;
    const next = hostNextStep(view, accessByHost.get(host.hostId));
    if (!next) continue;
    inboxRows.push(`<div class="inbox-row">
      ${icon('computer')}
      <div class="inbox-info">
        <div class="status-group"><span class="pill pending">${next}</span><strong>${link(hostPath(host.hostId), view.displayName)}</strong></div>
        <small>${code(host.hostId)} · ${contactPill(view.contact)}</small>
        <small>Bridge ${escape(host.bridgeVersion)} · DSH ${escape(host.dshVersion)} · ${escape(host.osVersion)}</small>
        ${host.approval === 'pending' ? `<small>主机指纹 ${code(host.hostKeyFingerprint)}</small>` : ''}
      </div>
      <div class="inbox-actions">
        ${host.approval === 'pending' && hostSettled(view) ? approveHost(csrf, view, '批准并进入向导') : ''}
        <a class="button" href="${hostPath(host.hostId)}">${host.approval === 'pending' ? '查看详情或拒绝' : '接入向导'} ${icon('arrow')}</a>
      </div>
    </div>`);
  }
  for (const node of botNodes.filter(n => n.approval === 'pending' && n.status !== 'revoked')) {
    inboxRows.push(`<div class="inbox-row">
      ${icon('bot')}<div class="inbox-info">
        <div class="status-group"><span class="pill pending">待审核 Bot 节点</span><strong>${escape(node.displayName)}</strong></div>
        <small>${code(node.nodeId)} · 运行时 ${escape(node.runtimeVersion)} · ${escape(node.transport)}</small>
        <small>已应用 r${node.appliedRevision} / 期望 r${node.desiredRevision} · 批准后仍需节点确认</small>
      </div>
      <div class="inbox-actions">
        ${form(relationshipControlPath, csrf, hidden('workspaceAccount', actorId) + hidden('returnTo', routes.overview)
          + hidden('type', 'bot.node.approval.set') + hidden('nodeId', node.nodeId) + hidden('approval', 'yes')
          + hidden('expectedRevision', node.desiredRevision) + hidden('operationId', platformId('op_')), '批准节点', { buttonClass: 'button-primary',
            confirm: `批准 Bot 节点「${node.displayName}」 ${node.nodeId}？请先核实指纹 ${node.keyFingerprint}，批准后需等待节点同步。` })}
        <a class="button" href="${routes.bots}#node-${escape(node.nodeId)}">核对节点或拒绝</a>
      </div>
    </div>`);
  }

  const enrolledPhones = phones.filter(p => p.overlayStatus === 'enrolled' && p.approval === 'approved' && p.status === 'enabled').length;
  const stats = [
    ['operations', '待处理事项', String(inboxRows.length), '#pending-devices', '审核与接入', inboxRows.length > 0],
    ['computer', '在线 DSH 电脑', `${hosts.filter(({ contact }) => contact === 'online').length} / ${hosts.length}`, routes.instances, '按最近签名联系'],
    ['phone', '已入网手机', `${enrolledPhones} / ${phones.length}`, routes.devices, '批准启用并入网 / 全部登记含历史'],
    ['bot', 'Bot 节点', String(botNodes.length), routes.bots, `在线 ${botNodes.filter(n => n.contact === 'online').length} · 已批准 ${botNodes.filter(n => n.approval === 'approved').length}`],
  ] as const;

  const inboxHtml = inboxRows.length
    ? `<div class="inbox-list">${inboxRows.join('')}</div>`
    : '<p class="muted">当前没有待审核或待接入的对象。未决投递请查待确认操作。</p>';

  return page('运行概览', `${trustBanner}${reviewUnchanged}${reviewReceipt(receipt, routes.overview)}
    <nav class="stats" aria-label="管理概况">${stats.map(([glyph, label, count, path, hint, alert]) => `<a class="stat${alert ? ' is-alert' : ''}" href="${path}"><span class="status-group">${icon(glyph)}${label}</span><strong>${escape(count)}</strong><small>${hint}</small></a>`).join('')}</nav>
    ${accountGuide(accounts, phones, instances, accountBots, botNodes)}
    <div class="cards overview-queue">
      <section class="panel" id="pending-devices" tabindex="-1"><h2>待办中心 <span class="pill">${inboxRows.length}</span></h2>${inboxHtml}</section>
      ${section('最近操作', list(recent.slice(0, 3).map(operationListItem), '暂无控制操作。') + `<p>${link(routes.operations, '查看操作记录')} · ${link(routes.audit, '审计日志')}</p>`)}
    </div>
    ${section('DSH 电脑运行状态', consoleTable('最近签名联系', ['电脑', '状态', '连接', '同步', '最近联系', '操作'], hosts.map(view => [
      entity(hostPath(view.host.hostId), view.displayName, view.host.hostId),
      unifiedDevicePill(view.host.approval, view.host.status),
      contactPill(view.contact),
      `${syncLabels[view.sync]}<small class="identifier">策略${stateLabel(view.policy)} · r${view.host.appliedRevision} / r${view.host.desiredRevision}</small>`,
      time(view.lastContactAt, '尚未联系', true),
      `<a class="button button-quiet" href="${hostPath(view.host.hostId)}">${hostNextStep(view, accessByHost.get(view.host.hostId)) || '详情'}</a>`,
    ]), '暂无已登记电脑。'))}
    <div class="cards">
      ${section('待确认操作', '<p class="muted">最近 100 条待确认记录，含结果未知和投递未完成的操作。</p>' + list(operations.map(operationListItem), '暂无待确认操作。'))}
      ${section('已上报版本', list([...versionCounts].map(([label, count]) => `${label} · ${count} 条上报`), '暂无版本上报。') + `<p>${link(routes.versions, '查看版本清单')}</p>`)}
    </div>
    ${resourceAttention ? `<div class="cards">${resourceAttention}</div>` : ''}
    ${section('运行核查', `<div class="actions">${link(routes.instances, '电脑与扩展接入')} ${link(routes.operations, '全部资源变更')} ${link(routes.trust, '签名与信任')} ${link(`${routes.upgrades}#upgrade-history`, '升级记录')}</div>`)}`,
  context, routes.overview, '', `<a class="button button-primary" href="${routes.users}#create-account">创建账号</a><a class="button" href="${routes.relationships}">拓扑关系 ${icon('arrow')}</a>`);
}

function phoneReview(context: ConsoleContext, phone: ConsolePhone, peers: readonly ConsolePhone[], returnTo: string): string {
  const path = phonePath(phone.registrationId);
  const actions = deviceActions(context.csrf, phone, returnTo, { peers, compact: true });
  if (phone.status === 'revoked') return link(path, '查看历史');
  if (phone.approval !== 'approved' && changedPhoneKeys(phone, peers).length) return actions;
  return `<details data-drawer="手机登记 · ${escape(phoneName(phone))}"><summary class="button">${phone.approval === 'pending' ? '核对登记' : '管理登记'}</summary>
      ${rows([['登记编号', code(phone.registrationId)], ['账号', link(`${userPath(phone.accountId)}#tab-phones`, phone.accountId)],
        ['设备 ID', code(phone.deviceId)], ['公钥指纹', code(phone.deviceKeyFingerprint)], ['登记时间', time(phone.createdAt)],
        ['登记状态', unifiedDevicePill(phone.approval, phone.status)], ['入网', overlayPill(phone.overlayStatus)]])}
      <p>批准只改变审核决定。手机需单独入网并逐台获权，暂停或吊销会限制该登记在所有电脑上的访问。</p>
      ${actions}<p>${link(path, '查看完整登记与电脑授权')} · ${link(`${routes.audit}/${phone.registrationId}`, '查看审计')}</p>
    </details>`;
}

const pendingPhone = (p: ConsolePhone) => p.approval === 'pending' && p.status !== 'revoked';

function phoneDirectory(context: ConsoleContext, accounts: readonly PlatformAccount[], phones: readonly ConsolePhone[],
  returnTo: string, versions?: ReadonlyMap<string, PlatformVersionInventoryItem>): string {
  const registrations = [...phones].sort((a, b) => Number(pendingPhone(b)) - Number(pendingPhone(a))).map(phone => {
    const name = phoneName(phone);
    const path = phonePath(phone.registrationId);
    const owner = accounts.find(a => a.accountId === phone.accountId);
    return [entity(path, name, phone.registrationId),
      entity(`${userPath(phone.accountId)}#tab-phones`, owner?.displayName ?? phone.accountId, owner ? `@${owner.username}` : phone.accountId),
      unifiedDevicePill(phone.approval, phone.status),
      `${overlayPill(phone.overlayStatus)}${phone.overlayHostname ? `<small class="identifier">${code(phone.overlayHostname)}</small>` : ''}`,
      `${versions ? versionNumber(versions.get(phone.registrationId)) : ''}<small class="identifier">${time(phone.lastAppActivityAt, '尚未上报', true)}</small>`,
      `<div class="actions">${phoneReview(context, phone, phones, returnTo)}${versions ? renameAction(path, name) : link(path, '详情')}</div>`];
  });
  return `<div data-page-size="25" data-filter-key="${escape(returnTo)}">${consoleTable(`已登记手机（${phones.length}）`,
    ['手机与登记', '所属账号', '访问状态', 'Overlay 入网', versions ? 'App 版本与活动' : '最近活动', '操作'],
    registrations, `暂无已登记手机。${registerHint}`, '查找手机、账号或登记 ID')}</div>`;
}

export function consoleDevices(
  context: ConsoleContext,
  accounts: readonly PlatformAccount[],
  _hosts: ConsoleHost[],
  phones: ConsolePhone[],
  appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>,
  receipt?: ConsoleOperation,
): string {
  return page(
    '手机登记',
    `${reviewUnchanged}${reviewReceipt(receipt, routes.devices)}
    <p class="muted">待审核 ${phones.filter(pendingPhone).length} 条。含历史登记，待审优先。批准后请本人在 App 刷新状态。工作台另需入网、成员资格和逐机授权。</p>
    ${phoneDirectory(context, accounts, phones, routes.devices, appVersions)}`,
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
  const warning = phoneKeyWarning(phone, related);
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
    <details class="compact-rename" id="name-editor" data-drawer="修改手机显示名称" tabindex="-1">
      <summary>${icon('edit')}<span>修改手机显示名称</span></summary>
      ${form(path, context.csrf, `<p><label for="phone-alias">手机显示名称</label><input id="phone-alias" name="alias" value="${escape(phone.alias ?? '')}" maxlength="${phoneAliasMaxLength}" aria-describedby="phone-name-hint"></p>
        <p id="phone-name-hint" class="muted">名称仅在管理端显示。清空后使用设备编号后八位。</p>`, '保存显示名称', { buttonClass: 'button-primary' })}
    </details>
  </div>`;

  const network = phone.overlayStatus === 'revoke_pending' ? '正在清理网络节点。完成前旧网络路径可能仍可用，暂不能重新领取入网凭据。'
    : phone.overlayStatus === 'pending' ? '等待入网及云端核验。如未收到签发响应，请先刷新状态，待凭据过期且等待满 330 秒后再试。'
      : '工作台按需启动 Tailnet。仅用公网 Bot 时无需入网。';
  return page(name, `${reviewReceipt(review, path)}${hero}${reviewUnchanged}
    <div id="key-review" tabindex="-1">${warning || `<p>请与本人核实公钥指纹 ${code(phone.deviceKeyFingerprint)}</p>`}</div>
    <div class="detail-grid">
      ${section('设备审核与状态控制', `<p class="muted">最近审核 ${time(phone.reviewedAt, '尚未审核')} · 审核人 ${phone.reviewedBy ? userLink(phone.reviewedBy, accounts) : '尚未审核'}</p>
        <p>审核 ${statePill(phone.approval)} · 访问 ${statePill(phone.status)}。批准后请本人在 App 刷新状态。暂停或吊销影响此登记的全部电脑。</p>
        ${deviceActions(context.csrf, phone, path, { peers })}`)}
      ${section('入网与版本状态', rows([
        ['最近 App 活动', time(phone.lastAppActivityAt)],
        ['Overlay 状态', overlayPill(phone.overlayStatus)],
        ['Overlay 主机名', phone.overlayHostname ? code(phone.overlayHostname) : '—'],
        ['已上报 App 版本', versionNumber(report)],
        ['最近版本上报', time(report?.lastReportedAt ?? null)],
      ]) + `<p class="muted">${network} 活动和版本上报仅供核对，实际连接需在 App 验证。</p>`)}
    </div>
    ${section('DSH 电脑授权记录', instances + `<p>${link(`${userPath(phone.accountId)}#tab-hosts`, '按账号管理逐机授权')} · ${link(routes.instances, '电脑目录')}</p>`)}
    ${related.length ? section('同一设备 ID 的其他登记', '<p class="muted">每条登记分别关联账号与审核决定。</p>' + list(related.map(peer => `${phoneLink(peer)} · ${code(peer.registrationId)} · ${userLink(peer.accountId, accounts)} · ${code(peer.deviceKeyFingerprint)} · ${stateLabel(peer.approval)} · ${stateLabel(peer.status)}`), '')) : ''}
    <details class="fold"${warning ? ' open' : ''}><summary>技术元数据（设备 ID / 公钥指纹 / 修订号）</summary>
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
  return page('DSH 电脑', `<p class="muted">在线按近期签名联系统计。查看详情可核对接入进度、逐机手机授权和扩展接入。</p>
    <div data-page-size="25" data-filter-key="hosts">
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
      const next = hostNextStep(view, access);
      const cta = next ? `<a class="button button-primary" href="${path}">接入向导</a><small>${next}</small>`
        : `<a class="button" href="${path}">详情</a>${link(`${path}/members`, '成员与手机')}`;
      return [
        `${entity(path, displayName, host.hostId)}<small class="identifier">Bridge ${escape(host.bridgeVersion)} · DSH ${escape(host.dshVersion)}</small>`,
        unifiedDevicePill(host.approval, host.status),
        `${contactPill(view.contact)}<small class="identifier">${time(view.lastContactAt, '尚未联系', true)}</small>`,
        modeDesc,
        `${escape(syncLabels[view.sync])} · 策略${stateLabel(view.policy)}<small class="identifier">已应用 r${host.appliedRevision} / 期望 r${host.desiredRevision}</small>`,
        `<div class="actions">${cta}${renameAction(path, displayName)}</div>`,
      ];
    }), '暂无已登记电脑。在目标电脑配置并启动 Bridge 后将自动出现在此处。', '查找电脑、实例 ID 或所有者')}</div>`, context, routes.instances);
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

const authorizationPill = (entry: { desired: PlatformStatus; applied: PlatformStatus | null; current: boolean } | undefined, view: ConsoleHost) => {
  if (!entry) return '<span class="pill">未授权</span>';
  if (entry.current) return '<span class="pill active">已生效</span>';
  if (entry.desired === 'enabled') {
    const reason = !hostEnabled(view) ? '电脑未启用' : view.policy === 'expired' ? '策略已过期'
      : !hostSettled(view) ? syncLabels[view.sync] : '当前不可用';
    return `<span class="pill pending">${reason}</span>`;
  }
  return `<span class="pill off">${escape(stateLabel(entry.desired))}</span>`;
};

function grantTable(context: ConsoleContext, { view, access }: InstanceAccess, accounts: readonly PlatformAccount[],
  phones: readonly ConsolePhone[], returnTo: string, scope: 'account' | 'members' | 'wizard'): string {
  const { host } = view;
  const registered = phones.filter(p => p.status !== 'revoked' && (scope === 'account'
    || (scope === 'wizard' ? p.accountId === host.exclusiveOwnerAccountId : access.members.some(m => m.accountId === p.accountId))));
  const records = registered.map(phone => {
    const account = accounts.find(a => a.accountId === phone.accountId);
    const member = access.members.find(m => m.accountId === phone.accountId);
    const grant = access.grants.find(g => g.registrationId === phone.registrationId);
    const permitted = hostEnabled(view) && hostSettled(view) && account?.status === 'active' && member?.current
      && (host.mode === 'shared' || host.exclusiveOwnerAccountId === phone.accountId) && view.policy === 'current';
    const action = (status: PlatformStatus, label: string) => operationForm(context.csrf, 'instance.phone-grant.set', host.hostId,
      host.desiredRevision, hidden('registrationId', phone.registrationId) + hidden('status', status), label,
      { returnTo, buttonClass: status === 'enabled' ? 'button-primary' : status === 'revoked' ? 'button-danger-solid' : undefined,
        confirm: status === 'revoked' ? undefined : `${label}？${hostLabel(view)}\n${phoneName(phone)} · ${phone.registrationId}\n账号 ${phone.accountId}。只影响此电脑与该手机，登记与其他电脑不变。需等待 Bridge 确认。` });
    const actions: string[] = [];
    if (pendingPhone(phone)) {
      actions.push(phoneApproval(context.csrf, phone, phones, returnTo, scope === 'wizard' ? '先批准此手机' : '立即批准手机'));
    } else if (!phoneReady(phone)) {
      actions.push(link(phonePath(phone.registrationId), '核对审核与访问状态'));
    } else if (!permitted) {
      actions.push(!hostSettled(view) ? link(`${hostPath(host.hostId)}/operations`, '查未决投递')
        : view.policy === 'expired' ? '策略已过期' : '先核实账号、电脑与生效成员资格');
    } else if (grant?.desired !== 'enabled') {
      actions.push(action('enabled', '授权此手机'));
    }
    if (grant?.desired === 'enabled' && scope !== 'wizard' && (scope === 'members' || (phoneReady(phone) && member?.current))) {
      actions.push(action('disabled', '暂停手机授权'));
    }
    if (grant && grant.desired !== 'revoked' && scope === 'members') {
      actions.push(`<details class="danger-fold"><summary>撤销授权</summary><div class="confirm"><p>仅撤销 ${code(phone.registrationId)} 对 ${code(host.hostId)} 的访问，保留手机登记和其他电脑授权。符合条件后可重新授权。</p>${action('revoked', '确认撤销')}</div></details>`);
    }
    return [entity(phonePath(phone.registrationId), phoneName(phone), phone.registrationId),
      account ? link(`${userPath(account.accountId)}#tab-phones`, `${account.displayName} (@${account.username})`) : code(phone.accountId),
      unifiedDevicePill(phone.approval, phone.status), overlayPill(phone.overlayStatus),
      `${authorizationPill(grant, view)}${grant ? `<small class="identifier">期望 ${stateLabel(grant.desired)} · 已应用 ${grant.applied ? stateLabel(grant.applied) : '待确认'}</small>` : ''}`,
      `<div class="actions">${actions.join('')}</div>`];
  });
  return `<p class="muted">批准适用于整个手机登记。逐机授权只涉及这台电脑，入网和实际连接另查。</p>`
    + consoleTable('手机授权', ['手机与登记', '所属账号', '登记状态', '入网', '本机授权', '操作'], records,
      `暂无可选手机。${registerHint}`, '查找登记、账号或授权状态');
}

function memberImpact(view: ConsoleHost, access: ConsoleHostAccess, accountId: string): string {
  const affected = access.grants.filter(g => g.accountId === accountId && g.desired === 'enabled');
  return `${hostLabel(view)} · 账号 ${accountId}。该账号在此电脑的 ${affected.length} 条手机授权将受限，其他电脑和既有归属不变。Bot 调度权限将重新核对，已撤销的授权需本人在 App 重授。`;
}

function hostAccess(
  context: ConsoleContext,
  view: ConsoleHost,
  access: ConsoleHostAccess,
  accounts: readonly PlatformAccount[],
  phones: ConsolePhone[],
  returnTo: string,
): string {
  const { host } = view;
  const ctrl = (kind: string, fields: string, submit: string, buttonClass?: string, confirm?: string) =>
    operationForm(context.csrf, kind, host.hostId, host.desiredRevision, fields, submit, { returnTo, buttonClass, confirm });
  const memberById = new Map(access.members.map(member => [member.accountId, member]));
  const selectable = accounts.filter(account => account.status === 'active' && (host.mode === 'shared' || host.exclusiveOwnerAccountId === account.accountId));
  const addable = selectable.filter(account => !memberById.has(account.accountId));
  const canAdd = hostEnabled(view) && hostSettled(view) && host.mode !== null;
  const add = addable.length && canAdd
    ? (addable.length === 1
      ? ctrl('instance.member.set', hidden('accountId', addable[0]!.accountId) + hidden('status', 'enabled'), `启用成员 ${accountLabel(addable[0]!)}`, 'button-primary', `为 ${hostLabel(view)} 启用成员 ${accountLabel(addable[0]!)}？手机仍需单独授权。`)
      : ctrl('instance.member.set', select('accountId', '账号', accountOptions(addable)) + hidden('status', 'enabled'), '启用成员', 'button-primary', `确认在 ${hostLabel(view)} 启用所选成员？手机仍需单独授权。`))
    : !hostSettled(view) ? link(`${hostPath(host.hostId)}/operations`, '先核对未决投递') : '';

  const memberRows = access.members.map(member => {
    const account = accounts.find(a => a.accountId === member.accountId);
    const label = account ? link(`${userPath(account.accountId)}#tab-hosts`, accountLabel(account)) : code(member.accountId);
    const impact = memberImpact(view, access, member.accountId);
    const actions: string[] = [];
    if (member.desired !== 'enabled' && selectable.some(a => a.accountId === member.accountId) && canAdd) {
      actions.push(ctrl('instance.member.set', hidden('accountId', member.accountId) + hidden('status', 'enabled'), '恢复成员', 'button-primary', `恢复 ${member.accountId} 在 ${hostLabel(view)} 的成员资格？请重新核对手机授权。`));
    }
    if (member.desired === 'enabled') {
      actions.push(ctrl('instance.member.set', hidden('accountId', member.accountId) + hidden('status', 'disabled'), '暂停成员', undefined, `暂停成员？${impact}`));
    }
    if (member.desired !== 'revoked') {
      actions.push(`<details class="danger-fold"><summary>撤销成员</summary><div class="confirm"><p>${escape(impact)}</p>${ctrl('instance.member.set', hidden('accountId', member.accountId) + hidden('status', 'revoked'), '确认撤销', 'button-danger-solid')}</div></details>`);
    }
    return [label, stateLabel(member.desired), member.applied ? stateLabel(member.applied) : '待确认',
      authorizationPill(member, view), `<div class="actions">${actions.join('')}</div>`];
  });
  return `${host.mode === 'exclusive' ? '<p class="muted">当前为固定所有者独享模式，仅归属账号可作为成员。</p>' : ''}${add}`
    + consoleTable('实例成员', ['账号', '期望', '已应用', '当前资格', '操作'], memberRows, '暂无实例成员。')
    + grantTable(context, { view, access }, accounts, phones, returnTo, 'members');
}

function hostOnboardingWizard(
  context: ConsoleContext,
  view: ConsoleHost,
  mode: ReturnType<PlatformControl['consoleMode']>,
  access: ConsoleHostAccess,
  accounts: readonly PlatformAccount[],
  phones: ConsolePhone[],
  review?: ConsoleOperation,
): string {
  const { host } = view;
  if (host.status === 'revoked') return '';
  const owner = host.exclusiveOwnerAccountId ? accounts.find(a => a.accountId === host.exclusiveOwnerAccountId) : undefined;
  const ownerMember = host.exclusiveOwnerAccountId ? access.members.find(m => m.accountId === host.exclusiveOwnerAccountId) : undefined;
  if (!hostNextStep(view, access)) return '';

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
    return `<div class="wizard-step ${cls}"${step === num ? ' aria-current="step"' : ''}><span class="wizard-step-num">${step > num ? '✓' : num}</span><span>${escape(title)}</span></div>`;
  };

  let body = '';
  if (step === 1) {
    body = `<p>请核对上报名称 <strong>${escape(host.displayName)}</strong> 与密钥指纹 ${code(host.hostKeyFingerprint)}，确认后点击批准接入。</p>
      ${deviceActions(context.csrf, view, base, { access })}`;
  } else if (step === 2) {
    const active = accountOptions(accounts.filter(a => a.status === 'active'));
    if (!hostSettled(view) || mode.claimed) {
      body = `<p>请先核查现有归属和未决回执。${link(`${base}/operations`, '查看同步与操作')}</p>`;
    } else if (mode.domainId && active.length) {
      body = `<p>实例 ${code(host.hostId)} · 物理桌面域 ${code(mode.domainId)}。确认后等待电脑回执，再衔接启用该账号的成员资格。手机须另行授权。</p>
        ${operationForm(
          context.csrf,
          'fixed-owner.claim',
          host.hostId,
          host.desiredRevision,
          hidden('domainId', mode.domainId)
            + select('accountId', '归属账号（固定所有者）', active)
            + `<p><label><input name="consent" type="checkbox" value="${wholeDomainConsent}" required> 我授权此账号访问该桌面域全部既有历史与未来桌面业务。</label></p>`,
          '确认绑定固定所有者',
          { returnTo: `${base}#auto-member`, buttonClass: 'button-primary',
            confirm: `确认将 ${hostLabel(view)} 的整个物理域 ${mode.domainId} 绑定给所选账号？授权包括既有历史和未来桌面会话，主机确认后继续启用该成员。` },
        )}`;
    } else if (mode.coordinated) {
      body = `<p>该实例支持协调模式。请核对会话访问范围。</p>${hostMode(context, view, mode, accounts)}`;
    } else if (mode.domainId) {
      body = `<p>已收到物理桌面域 ${code(mode.domainId)}。暂无已启用账号，请先在${link(routes.users, '账号目录')}核对激活状态。</p>`;
    } else {
      body = '<p class="muted">等待 Bridge 上报物理桌面域信息（请确认 Bridge 已开启 <code>platformProviderEnabled</code> 并配置 <code>platformHistoryRoot</code>）。</p>';
    }
  } else if (step === 3) {
    if (host.pendingModeOperationId) {
      body = `<p>等待 Bridge 确认归属。原操作 ID ${code(host.pendingModeOperationId)} · ${link(operationPath(host.pendingModeOperationId), '查看同步详情')}</p>`;
    } else if (host.mode === 'exclusive' && host.exclusiveOwnerAccountId) {
      if (!owner || owner.status !== 'active') {
        body = `<p>归属账号未启用。${link(userPath(host.exclusiveOwnerAccountId), '核对账号状态')}</p>`;
      } else if (!hostSettled(view) || ownerMember?.desired === 'enabled') {
        body = `<p>成员资格尚未生效。${syncLabels[view.sync]} · 策略${stateLabel(view.policy)}。${link(`${base}/operations`, '查看同步记录')}</p>`;
      } else {
        const op = review?.operation;
        const continuation = !ownerMember && op?.type === 'instance.mode.set' && op.operationId === mode.claimOperationId
          && op.requestedBy === context.principal.account.accountId && op.payload.hostId === host.hostId
          && op.payload.exclusiveOwnerAccountId === owner.accountId && op.status === 'applied'
          && op.desiredRevision === host.appliedRevision && op.desiredRevision === host.desiredRevision
          && view.policy === 'current' && review?.deliveries.some(d => d.operationId === op.operationId && d.state === 'applied');
        body = `<p>已确认归属 ${userLink(owner.accountId, accounts)}。启用成员后需等待电脑回执，再单独放行手机。</p>
          <form method="post" action="${routes.control}"${continuation ? ` data-auto-submit="owner-member" data-auto-parent="${escape(op.operationId)}"` : ''}>
            ${hidden('csrf', context.csrf)}${hidden('operationId', platformId('op_'))}${hidden('type', 'instance.member.set')}
            ${hidden('target', host.hostId)}${hidden('expectedRevision', host.desiredRevision)}${hidden('returnTo', base)}
            ${hidden('accountId', host.exclusiveOwnerAccountId)}${hidden('status', 'enabled')}
            <button type="submit" class="button-primary">启用归属账号成员资格并继续</button>
          </form>`;
      }
    }
  } else {
    body = grantTable(context, { view, access }, accounts, phones, base, 'wizard');
  }

  return `<section class="panel wizard-panel">
    <h2>DSH 电脑接入向导</h2>
    <p>${contactPill(view.contact)} · 已应用 r${host.appliedRevision} / 期望 r${host.desiredRevision} · 策略${stateLabel(view.policy)}
      ${view.contact !== 'online' ? '。尚无近期签名联系，请核对 Bridge。' : ''}</p>
    <div class="wizard-steps">${stepItem(1, '批准电脑接入')}${stepItem(2, '绑定固定所有者')}${stepItem(3, '同步策略与成员')}${stepItem(4, '放行名下手机')}</div>
    ${body}
  </section>`;
}

function hostMode(context: ConsoleContext, view: ConsoleHost, mode: ReturnType<PlatformControl['consoleMode']>, accounts: readonly PlatformAccount[]): string {
  const { host } = view;
  const base = hostPath(host.hostId);
  const ctrl = (fields: string, submit: string) => operationForm(context.csrf, 'instance.mode.set', host.hostId, host.desiredRevision, fields, submit,
    { returnTo: base, confirm: `${submit}？${hostLabel(view)} 的成员范围和会话访问可能变化。请等待原操作回执。` });
  if (host.pendingModeOperationId) return `<p>${link(operationPath(host.pendingModeOperationId), '查看待处理模式变更')}</p>`;
  if (mode.claimed) return '<p>整个已上报桌面域均归该实例的固定所有者使用。</p>';
  if (!hostSettled(view)) return '<p>请先核对待处理的投递记录。</p>';
  if (host.approval !== 'approved' || host.status !== 'enabled') return '<p>申请模式前请先批准并启用实例。</p>';
  const active = accountOptions(accounts.filter(account => account.status === 'active'));
  const coordinated = mode.coordinated ? [
    host.mode !== 'shared' ? ctrl(hidden('mode', 'shared') + hidden('accountId', ''), '申请共享模式') : '',
    active.length ? ctrl(hidden('mode', 'exclusive') + select('accountId', '独享所有者账号', active), '申请独享模式') : '',
  ].join('') : '';
  return coordinated || '<p class="muted">此实例当前没有其他模式变更选项。</p>';
}

function inventoryForms(context: ConsoleContext, view: ConsoleHost, inventory: ConsoleInventory, owners: readonly PlatformAccount[]): string {
  const revision = inventory.policyRevision === null ? '待确认' : code(inventory.policyRevision);
  const facts = rows([['最近清单上报', time(inventory.observedAt)], ['上报策略修订', revision]]);
  const refresh = `<form method="get" action="${hostPath(view.host.hostId)}#first-assignment"><button type="submit">刷新实例清单</button></form>`;
  if (!inventory.supported) return `${facts}<p>首次分配需要已批准、已启用且支持此能力的共享实例。</p>${refresh}`;
  if (view.contact !== 'online' || !inventory.fresh) {
    const explanation = inventory.observedAt === null ? 'Gateway 启动后尚未收到签名清单。'
      : '清单已过期或 Bridge 已离线。请等待新的签名上报后再分配。';
    return `${facts}<p role="status">${explanation}</p>${refresh}`;
  }
  return `${facts}<p>签名清单有效</p>${list(inventory.sessions.map(session => {
    const assign = session.status === 'unassigned' && owners.length && hostSettled(view) ? operationForm(context.csrf, 'session.owner.assign',
      view.host.hostId, view.host.desiredRevision, hidden('sessionId', session.sessionId) + hidden('aclRevision', session.aclRevision)
      + select('accountId', '所有者账号', accountOptions(owners)), '申请首次分配',
      { confirm: `确认将 ${hostLabel(view)} 的会话 ${session.sessionId} 首次分配给所选账号？提交后请按原号核对电脑回执。` }) : '';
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
  const hasClaim = review?.operation?.type === 'instance.mode.set' && review.operation.operationId === mode.claimOperationId;
  const reloadTarget = hasClaim ? `${base}/receipt/${mode.claimOperationId}#auto-member` : tab === 'overview' ? base : `${base}/${tab}`;
  const pending = host.pendingModeOperationId ?? mode.pendingOperationId;
  const pendingNotice = pending && pending !== review?.operation?.operationId ? `<div class="notice is-syncing" role="status" data-poll-op="${escape(pending)}">
    <span data-poll-status>存在未决投递。请先查看原操作。</span> ${code(pending)} · ${link(operationPath(pending), '按原号重新查询')}</div>` : '';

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
    <details class="compact-rename" id="name-editor" data-drawer="修改电脑显示名称" tabindex="-1">
      <summary>${icon('edit')}<span>修改电脑显示名称</span></summary>
      ${form(base, context.csrf, `<p><label for="host-alias">实例显示别名</label><input id="host-alias" name="alias" value="${escape(view.alias ?? '')}" maxlength="${hostAliasMaxLength}" aria-describedby="alias-hint"></p><p id="alias-hint" class="muted">留空后使用 Bridge 最近上报的名称。</p>`, '保存显示名称', { buttonClass: 'button-primary' })}
    </details>
  </div>`;

  const render = (content: string) => page(
    view.displayName,
    `${reviewUnchanged}${reviewReceipt(review, reloadTarget)}${pendingNotice}${hero}${nav}${content}`,
    context,
    routes.instances,
    tab === 'resources' ? `<script>${RESOURCE_DRAWER_SCRIPT}</script>` : '',
  );

  if (tab === 'members') return render(hostAccess(context, view, access, accounts, phones, `${base}/members`));
  if (tab === 'resources') return render(resourceContent);
  if (tab === 'operations') return render(`<p>从全站最近 100 条控制操作中筛选本机目标与投递。${link(routes.operations, '按原操作 ID 查找')}</p>`
    + operationTable(operations, '本机操作记录', host.hostId) + resourceContent);

  const wizardHtml = hostOnboardingWizard(context, view, mode, access, accounts, phones, review);
  const showSharedBlocks = mode.coordinated || inventory.supported || host.mode === 'shared';
  const showQuickAccess = host.mode !== null && !wizardHtml;
  const allowed = ownerPhones.filter(p => phoneReady(p) && access.grants.some(g => g.registrationId === p.registrationId && g.current));
  const next = !allowed.length || wizardHtml ? '' : allowed.some(p => p.overlayStatus === 'enrolled')
    ? '<p class="notice">已核实逐机放行和入网。请本人在 App 刷新实例并实际连接，另查电脑签名联系与租约。</p>'
    : '<p class="notice is-syncing">逐机放行已生效，手机尚未入网。请本人在 App 刷新工作台并核对网络状态。</p>';

  return render(`
    ${duplicates.length ? section('同名电脑提醒', '<p><strong>请核实实例 ID 和密钥指纹。</strong> 每台电脑拥有独立身份。</p>'
      + `<p>当前 ${code(host.hostId)} · ${code(host.hostKeyFingerprint)}</p>`
      + list(duplicates.map(peer => `${hostLink(peer)} · ${code(peer.host.hostKeyFingerprint)}`), '')) : ''}
    ${wizardHtml}${next}
    ${section('连通性自检', hostDiagnosticStrip(view, access, owner, ownerPhones))}
    ${showQuickAccess ? hostAccess(context, view, access, accounts, phones, base) : ''}
    ${host.approval === 'pending' && wizardHtml ? '' : section('实例状态控制', `<p class="muted">暂停可恢复，永久吊销不可逆。限制提交后请核对逐机回执，离线电脑可能尚未收到策略。</p>${deviceActions(context.csrf, view, base, { access })}`)}
    ${showSharedBlocks && (host.mode || mode.domainId) ? section('模式变更', hostMode(context, view, mode, accounts)) : ''}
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
  return `<p class="muted">含历史登记，待审核 ${phones.filter(pendingPhone).length} 条。暂停或吊销影响该登记在全部电脑上的访问。</p>`
    + phoneDirectory(context, [account], phones, target);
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
    const memberAction = (!member || member.desired !== 'enabled') && account.status === 'active' && hostEnabled(view) && hostSettled(view) && host.mode !== null && (host.mode === 'shared' || isOwner)
      ? operationForm(context.csrf, 'instance.member.set', host.hostId, host.desiredRevision, hidden('accountId', account.accountId) + hidden('status', 'enabled'), '启用实例成员', { returnTo: target, buttonClass: 'button-primary', confirm: `确认在 ${hostLabel(view)} 启用成员 ${accountLabel(account)}？仍需核对逐机手机授权。` })
      : member?.desired === 'enabled'
        ? operationForm(context.csrf, 'instance.member.set', host.hostId, host.desiredRevision, hidden('accountId', account.accountId) + hidden('status', 'disabled'), '暂停成员资格', { returnTo: target, confirm: `暂停成员？${memberImpact(view, access, account.accountId)}` })
        : '';

    return `<section class="panel">
      <div class="entity-hero-row">
        <div>
          <div class="status-group">
            <h3>${link(hostPath(host.hostId), view.displayName)}</h3>
            ${isOwner ? '<span class="pill owner">固定所有者</span>' : `<span class="pill">${host.mode === 'shared' ? '共享' : '非本账号所有'}</span>`}
            ${contactPill(view.contact)}
            ${authorizationPill(member, view)}
          </div>
          <small class="muted">${code(host.hostId)} · ${escape(host.osVersion)} · ${escape(syncLabels[view.sync])} · ${time(view.lastContactAt, '尚未联系', true)}</small>
        </div>
        <div class="actions">${memberAction}<a class="button button-quiet" href="${hostPath(host.hostId)}">电脑详情</a></div>
      </div>
      ${hostDiagnosticStrip(view, access, account, activePhones)}
      ${grantTable(context, { view, access }, [account], accountPhones, target, 'account')}
    </section>`;
  }).join('');

  return `<p class="muted">DSH 电脑采用「固定所有者 / 实例成员 + 逐台手机授权」机制，手机另需已批准并完成 Tailnet 入网。</p>${cards}`;
}

export function accountBotsTab(
  _context: ConsoleContext,
  _account: PlatformAccount,
  _botNodes: readonly ConsoleBotNodeView[],
  accountBotsHtml: string,
): string {
  return accountBotsHtml;
}

export function accountNasSection(
  context: ConsoleContext,
  account: PlatformAccount,
  nasList: readonly ConsoleNas[],
  hosts: readonly { view: ConsoleHost; access: ConsoleHostAccess }[],
  phones: readonly ConsolePhone[],
): string {
  return accountNasContent(context, account, nasList, hosts, phones);
}

export function relatedAccountAccess(phones: ConsolePhone[], instances: { view: ConsoleHost; access: ConsoleHostAccess }[]): string {
  return section('已登记手机', list(phones.map(phone => `${phoneLink(phone)} · ${stateLabel(phone.approval)} · ${stateLabel(phone.status)}`), '暂无已登记手机。'))
    + section('实例成员关系', list(instances.map(({ view, access }) => `${hostLink(view)} · ${authorization(access.members[0]!)}`), '暂无实例成员关系。'));
}

export function phoneAuthorizations(registrationId: string, hosts: { view: ConsoleHost; access: ConsoleHostAccess }[]): string {
  const records = hosts.flatMap(({ view, access }) => access.grants.filter(grant => grant.registrationId === registrationId)
    .map(grant => [hostLink(view), contactPill(view.contact), stateLabel(grant.desired), grant.applied ? stateLabel(grant.applied) : '待确认',
      `${authorizationPill(grant, view)} · 策略${stateLabel(view.policy)}`, link(`${hostPath(view.host.hostId)}/members`, '查看成员与手机')]));
  return consoleTable('逐机授权与生效状态', ['电脑', '签名联系', '期望', '已应用', '当前授权', '管理'], records, '此登记暂无实例授权。');
}

export function personalAccess(accountId: string, phones: ConsolePhone[], instances: { view: ConsoleHost; access: ConsoleHostAccess }[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>): string {
  return section('我的手机登记', `<p>${registerHint} 每条登记按账号独立审核。批准后请在 App 刷新状态，使用工作台时再核对入网。</p>`
    + list(phones.map(phone => {
      const report = appVersions.get(phone.registrationId);
      return rows([['登记编号', code(phone.registrationId)], ['设备 ID', code(phone.deviceId)],
        ['密钥指纹', code(phone.deviceKeyFingerprint)], ['审核状态', stateLabel(phone.approval)], ['启用状态', stateLabel(phone.status)],
        ['入网状态', overlayPill(phone.overlayStatus)], ['最近 App 活动', time(phone.lastAppActivityAt)], ['已上报 App 版本', versionNumber(report)], ['最近版本上报', time(report?.lastReportedAt ?? null)]]);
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

function operationTarget(operation: ControlOperation): string {
  return Object.entries(operation.payload).filter(([key]) => key.endsWith('Id') && key !== 'deviceId')
    .map(([, value]) => value && code(value)).filter(Boolean).join(' · ');
}

function deliverySummary({ deliveries, deliveryTracking }: ConsoleOperation): string {
  const counts = new Map<string, number>();
  for (const delivery of deliveries) {
    const label = deliveryLabels[delivery.state];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summary = [...counts].map(([label, count]) => `${label} × ${count}`).join(' · ');
  return summary || (deliveryTracking === 'historical' ? '缺少 Bridge 投递历史' : deliveryTracking === 'restricted' ? '无权查看' : '未查到保留记录');
}

function operationListItem(view: ConsoleOperation): string {
  const { operation, deliveries } = view;
  const id = operation ? operation.operationId : view.revocation.operationId;
  const title = operation ? operationTitles[operation.type] : '登录撤销';
  const status = operation ? operationStatus(operation, deliveries) : 'Gateway 已撤销';
  return `<a class="entity" href="${operationPath(id)}">${escape(title)}</a> <span class="pill">${escape(status)}</span>
    <small class="operation-meta">${code(id)} · ${deliverySummary(view)}</small>
    <small class="identifier">${operation ? operationTarget(operation) : code(view.revocation.accountId)} · ${time(operation?.requestedAt ?? null, '尚未上报', true)}</small>`;
}

function operationTable(views: ConsoleOperation[], title: string, key: string): string {
  const records = views.map(view => {
    const { operation, deliveries } = view;
    const id = operation ? operation.operationId : view.revocation.operationId;
    return [entity(operationPath(id), operation ? operationTitles[operation.type] : '登录撤销', id),
      operation ? operationTarget(operation) : code(view.revocation.accountId),
      operation ? operationStatus(operation, deliveries) : 'Gateway 已撤销', deliverySummary(view),
      time(operation ? operation.requestedAt : view.revocation.revokedAt, '尚未上报', true), link(`${routes.audit}/${id}`, '查看审计')];
  });
  return `<div data-page-size="25" data-filter-key="operations-${escape(key)}">${consoleTable(title,
    ['请求与原 ID', '对象', '控制面', '逐机投递', '时间', '审计'], records, '当前范围内暂无匹配记录。', '查找动作、ID 或投递状态')}</div>`;
}

const deliveryKinds: Record<ConsoleDelivery['kind'], string> = {
  operation: '实例操作', policy: '策略投递', 'login-revocation': '登录撤销',
};

function operationStatus(operation: ControlOperation, deliveries: ConsoleDelivery[]): string {
  if (operation.status !== 'applied') return operationLabels[operation.status];
  return deliveries.some(delivery => delivery.kind === 'operation' && delivery.operationId === operation.operationId)
    && deliveries.every(delivery => delivery.state === 'applied') ? '已生效' : 'Gateway 已记录';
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
  return `<details class="fold"${terminalAck?.status === 'applied' ? '' : ' open'}>
    <summary>${code(delivery.hostId)} · ${deliveryLabels[delivery.state]} · 游标 ${delivery.cursor}</summary>
    <article><h3>投递 ${escape(delivery.operationId)}</h3>${rows(fields)}
    ${ack ? `<h4>${terminalAck ? 'Bridge 最终确认' : 'Bridge 临时确认'}</h4>${rows(ackFacts)}` : ''}
    ${terminalAck ? '' : '<p>等待 Bridge 对此投递 ID 的持久化终态确认。</p>'}</article></details>`;
}

function operationDeliveries({ deliveries, deliveryTracking }: ConsoleOperation): string {
  if (deliveries.length) return '<p>仅列出仍保留的投递记录。</p>' + deliveries.map(exactDelivery).join('');
  if (deliveryTracking === 'historical') return '<p>此历史请求缺少逐实例投递记录。</p>';
  if (deliveryTracking === 'restricted') return '<p>逐实例投递历史仅管理员可查看。</p>';
  return '<p>未找到保留的 Bridge 投递记录，请按操作 ID 核对审计事件。</p>';
}

export function consoleOperations(context: ConsoleContext, views: ConsoleOperation[], resources = ''): string {
  return page('控制操作', `<p>控制操作列表仅覆盖全站最近 100 条。使用原号可查询仍保留的控制、登录撤销或资源操作。</p>
    <details data-drawer="查询原操作 ID"><summary class="button">查找操作</summary>
    ${form(routes.operations, context.csrf,
    '<p><label>原操作 ID <input name="operationId" required maxlength="25" pattern="op_[A-Za-z0-9_\\-]{22}" placeholder="op_ 开头" spellcheck="false" autocomplete="off"></label></p>', '按原号查找')}
    <p>如投递明细已清理，请查看${link(routes.audit, '审计日志')}。</p></details>`
    + operationTable(views, '最近控制操作', 'global') + section('资源访问变更', resources), context, routes.operations, '',
  `<div class="actions">${link(`${routes.releases}/operations`, '发布回执')} ${link(`${routes.upgrades}#upgrade-history`, '升级记录（uop_）')}</div>`);
}

export function consoleOperation(context: ConsoleContext, view: ConsoleOperation): string {
  const { operation, deliveries } = view;
  if (!operation) {
    const { operationId, accountId, revokedAt } = view.revocation;
    return page('登录撤销结果', `${rows([
      ['原投递 ID', code(operationId)], ['受影响账号', link(userPath(accountId), accountId)],
      ['Gateway 撤销登录时间', time(revokedAt)],
    ])}${section('Bridge 投递', operationDeliveries(view))}
    <p>${link(operationPath(operationId), '按原投递 ID 重新查询')} · ${link(`${routes.audit}/${operationId}`, '查看审计事件')}</p>`, context, routes.operations);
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
  return page('控制操作结果', `<p class="notice">${operationTitles[operation.type]} · ${status} · Bridge 投递 ${deliverySummary(view)}</p>
    <div class="detail-grid">${section('原操作', rows(fields))}${section('请求目标', rows(details))}</div>
    ${section('Bridge 投递', operationDeliveries(view))}
    <p>${link(operationPath(operation.operationId), '查询原操作 ID')}${auditLink}</p>${admin ? followUp : ''}`, context, routes.operations);
}
