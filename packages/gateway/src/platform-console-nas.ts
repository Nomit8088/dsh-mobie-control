import { NAS_LIMITS } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import { accountLabel, code, consoleTable, CONSOLE_ROUTES as routes, copyButton, escape, form, hidden, notice, page, time, type ConsoleContext } from './platform-console.ts';
import { hostPath, link, phonePath, section, userPath } from './platform-console-control.ts';
import { relationshipControlPath } from './platform-console-relationships.ts';
import { NAS_DIRECTORY_SCRIPT } from './platform-console-resource-script.ts';
import type { ConsoleHost, ConsoleHostAccess, ConsolePhone } from './platform-control.ts';
import { newNasId, reportLifetimeMs, type ConsoleNas } from './platform-nas.ts';

export interface NasHostView {
  readonly view: ConsoleHost;
  readonly access: ConsoleHostAccess;
}

const pathStates = {
  waiting: '等待 Bridge 上报', ready: '已上报可读', unavailable: '共享目录不可读', stale: '读取上报已过期',
};

export function nasHostReadability(path: ConsoleNas['paths'][number], view: ConsoleHost | undefined) {
  if (!view || view.host.approval !== 'approved' || view.host.status !== 'enabled') return { ready: false, label: '电脑未获批或未启用' };
  if (path.state !== 'ready') return { ready: false, label: pathStates[path.state] };
  if (view.contact !== 'online') return { ready: false, label: view.contact === 'offline' ? '电脑离线' : '尚未联系' };
  return { ready: true, label: pathStates.ready };
}

// The directory, user tab and graph describe the same snapshot, including disabled hosts and accounts.
export function nasOverview(nas: ConsoleNas, hosts: readonly NasHostView[]) {
  const byHost = new Map(hosts.map(h => [h.view.host.hostId, h.view]));
  const paths = nas.paths.map(path => {
    const view = byHost.get(path.hostId);
    return { ...path, ...nasHostReadability(path, view), name: view?.displayName ?? path.hostId };
  });
  const readyCount = paths.filter(path => path.ready).length;
  const scope = paths.map(path => `${path.name} · ${path.hostId}`).join('、') || '尚未配置';
  const grantImpact = `授予此目录的读取权，覆盖所有读取电脑（${scope}）。成员、手机与挂载仍需分别核对。`;
  const revokeImpact = `撤销后该账号将无法经所有读取电脑（${scope}）读取此目录。其他账号和读取路径保留。`;
  return { readyCount, grantImpact, revokeImpact, paths: paths.map(path => {
    const remaining = readyCount - Number(path.ready);
    const warning = paths.length === 1 ? '这是最后一条读取路径。' : path.ready && !remaining ? '这是最后一台可读电脑。' : '';
    return { ...path, removeImpact: `${warning}移除后 ${nas.accounts.length} 个获权账号都无法再经此机读取。另有 ${remaining} 台电脑上报可读。保留账号授权和本机挂载，再次添加需重新上报。` };
  }) };
}

export const addPathImpact = '添加后请在此电脑的 Bridge 配置本机只读挂载。等待签名上报，再核对账号与手机授权。';

export function diagnoseNasAccount(nas: ConsoleNas, accountId: string, hosts: readonly NasHostView[], phones: readonly ConsolePhone[], active = true) {
  const hasGrant = nas.accounts.includes(accountId);
  const byHost = new Map(hosts.map(item => [item.view.host.hostId, item]));
  const eligible = phones.filter(p => p.accountId === accountId && p.approval === 'approved' && p.status === 'enabled' && p.overlayStatus === 'enrolled');
  const paths = nas.paths.map(path => {
    const item = byHost.get(path.hostId);
    const member = active && !!item?.access.members.some(m => m.accountId === accountId && m.current);
    const matching = eligible.filter(p => item?.access.grants.some(g => g.registrationId === p.registrationId && g.current));
    return { ...path, ...nasHostReadability(path, item?.view), name: item?.view.displayName ?? path.hostId, member, matching };
  });
  const hasReadyHost = paths.some(p => p.ready);
  const appReachable = hasGrant && paths.some(p => p.ready && p.member && p.matching.length > 0);
  const summary = !active ? '账号未启用' : !hasGrant ? '未授权' : appReachable ? '发现符合条件的路径，待手机实测'
    : !hasReadyHost ? '缺少可读挂载电脑' : '可读电脑缺少有效成员或获权入网手机';
  return { hasGrant, hasReadyHost, appReachable, paths, summary, tone: appReachable ? 'active' : hasGrant ? 'pending' : '' };
}

type Overview = ReturnType<typeof nasOverview>;
type Diagnosis = ReturnType<typeof diagnoseNasAccount>;
const identity = (nas: ConsoleNas) => `${nas.displayName} · ${nas.resourceId}`;
const copyId = (nas: ConsoleNas) => copyButton(nas.resourceId, 'NAS 资源 ID 已复制', '复制 ID');
const directoryPath = (nas: ConsoleNas) => `${routes.nas}#${nas.resourceId}`;
const pathCount = (nas: ConsoleNas, overview: Overview) => `${overview.readyCount} 台可读 / ${nas.paths.length} 台已配置`;

function diagnostic(diag: Diagnosis, account: PlatformAccount, nas: ConsoleNas) {
  const paths = diag.paths.map(p => {
    const phones = p.matching.map(phone => link(phonePath(phone.registrationId), `${phone.alias || '手机'} · ${phone.registrationId}`));
    return `<div class="relationship-route"><strong>${link(`${hostPath(p.hostId)}/members`, p.name)}</strong> ${code(p.hostId)}
      <p>${escape(p.label)} · ${time(p.reportedAt)}<br>成员${p.member ? '当前有效' : '未生效'} · 已入网并获本机授权的手机 ${phones.join('、') || '无匹配登记'}</p></div>`;
  }).join('');
  return `<span class="pill ${diag.tone}">${escape(diag.summary)}</span>
    <details data-drawer="逐机核对 · ${escape(nas.displayName)}"><summary>逐机核对</summary>
      <p>${code(nas.resourceId)} · ${escape(accountLabel(account))}</p><p>目录${diag.hasGrant ? '已授权' : '未授权'} · ${diag.hasReadyHost ? '有可读挂载' : '暂无可读挂载'}</p>
      ${paths || '<p>尚未添加读取电脑。</p>'}${link(`${userPath(account.accountId)}#tab-phones`, '查看手机登记')}
      <p class="muted">请在目标手机连接对应电脑，打开「NAS 文件」验证读取。实际访问还会复核租约和挂载。</p></details>`;
}

function change(context: ConsoleContext, nas: ConsoleNas, workspace: string, returnTo: string, fields: string, action: string, impact: string, removing: boolean) {
  return form(relationshipControlPath, context.csrf, hidden('resourceId', nas.resourceId) + hidden('expectedRevision', nas.revision)
    + hidden('workspaceAccount', workspace) + hidden('returnTo', returnTo) + fields
    + `<noscript><p>${escape(impact)}</p><label><input type="checkbox" required>已核对目标和影响范围</label></noscript>`, action,
  { buttonClass: removing ? 'button-danger' : 'button-quiet', confirm: impact });
}

function grant(context: ConsoleContext, account: PlatformAccount, nas: ConsoleNas, overview: Overview, fromAccount: boolean) {
  if (account.status !== 'active') return '账号未启用，仅供核对';
  const hasGrant = nas.accounts.includes(account.accountId);
  const impact = `${identity(nas)}\n${accountLabel(account)}\n${hasGrant ? overview.revokeImpact : overview.grantImpact}`;
  return change(context, nas, fromAccount ? account.accountId : context.principal.account.accountId,
    fromAccount ? `${userPath(account.accountId)}#tab-resources` : directoryPath(nas),
    hidden('type', 'nas.grant.set') + hidden('accountId', account.accountId) + hidden('granted', hasGrant ? 'no' : 'yes'),
    hasGrant ? '撤销读取' : '授予读取', impact, hasGrant);
}

export function accountNasContent(context: ConsoleContext, account: PlatformAccount, nasList: readonly ConsoleNas[],
  hosts: readonly NasHostView[], phones: readonly ConsolePhone[]) {
  if (!nasList.length) return section('NAS 共享目录', `<p>尚未登记任何目录。${link(routes.nas, '登记 NAS 共享目录')}</p>`);
  const records = nasList.map(nas => {
    const overview = nasOverview(nas, hosts);
    const diag = diagnoseNasAccount(nas, account.accountId, hosts, phones, account.status === 'active');
    return [`${link(directoryPath(nas), nas.displayName)}<small>${code(nas.resourceId)}</small>`,
      `${pathCount(nas, overview)}<small>${link(`${routes.nas}#paths-${nas.resourceId}`, '配置读取路径')}</small>`,
      diagnostic(diag, account, nas), grant(context, account, nas, overview, true)];
  });
  return consoleTable('NAS 共享目录', ['目录与 ID', '读取电脑', '可达性自检', '账号授权'], records, '', '搜索目录或资源 ID');
}

export function consoleNasDirectory(context: ConsoleContext, nasList: readonly ConsoleNas[], hosts: readonly NasHostView[],
  accounts: readonly PlatformAccount[], phones: readonly ConsolePhone[], banner?: { kind: 'notice' | 'error'; message: string; node?: string }): string {
  const actorId = context.principal.account.accountId;
  const newId = newNasId();
  const create = `<details class="fold" data-drawer="登记 NAS 共享目录" id="create-nas"${nasList.length ? '' : ' open'}><summary>登记新的 NAS 共享目录</summary>
    <p>同一共享目录在各台电脑复用一个资源 ID。名称可重复，登记后请分别配置读取电脑和账号授权。</p>
    ${form(relationshipControlPath, context.csrf, hidden('type', 'nas.create') + hidden('resourceId', newId)
      + hidden('workspaceAccount', actorId) + hidden('returnTo', `${routes.nas}#${newId}`)
      + '<p><label for="nas-create-name">共享目录名称</label><input id="nas-create-name" name="displayName" required maxlength="128"></p>', '登记 NAS 共享目录')}</details>`;
  const usage = new Map<string, number>();
  for (const nas of nasList) for (const path of nas.paths) usage.set(path.hostId, (usage.get(path.hostId) ?? 0) + 1);
  const records: string[][] = [];
  const panels = nasList.map(nas => {
    const overview = nasOverview(nas, hosts);
    const id = nas.resourceId;
    const audit = link(`${routes.audit}/${id}`, '查看审计');
    const links = `${link(`#paths-${id}`, '读取路径')} ${link(`#grants-${id}`, '账号授权')} ${link(`#check-${id}`, '可达性自检')}`;
    const hostRows = hosts.flatMap(({ view }) => {
      const hostId = view.host.hostId;
      const path = overview.paths.find(p => p.hostId === hostId);
      if (!path && (view.host.approval !== 'approved' || view.host.status !== 'enabled')) return [];
      const free = NAS_LIMITS.resources - (usage.get(hostId) ?? 0);
      const impact = `${identity(nas)}\n${view.displayName} · ${hostId}\n${path?.removeImpact ?? addPathImpact}`;
      const action = !path && free <= 0 ? '目录名额已满' : change(context, nas, actorId, directoryPath(nas),
        hidden('type', 'nas.path.set') + hidden('hostId', hostId) + hidden('enabled', path ? 'no' : 'yes'),
        path ? '移除路径' : '添加为读取电脑', impact, !!path);
      const contact = { online: '在线', offline: '离线', unobserved: '尚未联系' }[view.contact];
      const report = path ? `<span class="pill ${path.ready ? 'active' : 'pending'}">${pathStates[path.state]}</span><small>${time(path.reportedAt)}</small>` : '未配置读取路径';
      return [[`${link(hostPath(hostId), view.displayName)}<small>${code(hostId)}</small><small>${contact} · 余 ${free} 个名额</small>`,
        `${report}${path && path.label !== pathStates[path.state] ? `<small>${escape(path.label)}</small>` : ''}`, action]];
    });
    let matched = 0;
    const accountRows = accounts.flatMap(account => {
      if (account.status !== 'active' && !nas.accounts.includes(account.accountId)) return [];
      const diag = diagnoseNasAccount(nas, account.accountId, hosts, phones, account.status === 'active');
      if (diag.appReachable) matched++;
      const status = `<small data-check-state hidden>${diag.hasReadyHost ? '有可读挂载' : '暂无可读挂载'} · 同机准入${diag.paths.some(p => p.ready && p.member && p.matching.length > 0) ? '已匹配' : '未匹配'}</small>`;
      return [[`${link(`${userPath(account.accountId)}#tab-resources`, account.displayName)}<small>@${escape(account.username)} · ${code(account.accountId)}</small><small>${diag.hasGrant ? '已授权' : '未授权'}</small>`,
        status + diagnostic(diag, account, nas), grant(context, account, nas, overview, false)]];
    });
    records.push([`${link('#' + id, nas.displayName)}<small>${code(id)}</small>`, pathCount(nas, overview),
      `${nas.accounts.length} 个已授权 · ${matched} 个匹配`, `<div class="actions">${links} ${copyId(nas)} ${audit}</div>`]);
    return `<section class="panel" data-nas-directory id="${id}" tabindex="-1"${banner?.node === id ? ' data-nas-error' : ''}>
      <span id="paths-${id}" data-nas-tab="paths"></span><span id="grants-${id}" data-nas-tab="grants"></span><span id="check-${id}" data-nas-tab="check"></span>
      <nav class="tabs" aria-label="共享目录视图">${link('#nas-index', '切换目录')}${link('#' + id, '并排核对')}${links}</nav>
      <div class="entity-hero-row"><div><h2>${escape(nas.displayName)}</h2>${code(id)} ${copyId(nas)}
        <p>${pathCount(nas, overview)} · ${nas.accounts.length} 个授权账号 · ${matched} 个账号匹配 · 修订 ${nas.revision}</p></div>
        <div class="actions"><a data-refresh href="${directoryPath(nas)}">刷新状态</a> ${audit}</div></div>
      <p class="muted">逐机核对目录授权、挂载和同一台电脑的成员及手机资格。请用目标手机实测。</p>
      <div class="nas-grid"><div data-paths>
        ${consoleTable('读取路径', ['电脑实例', '挂载证据与上报时间', '操作'], hostRows, '暂无已批准且启用的 DSH 电脑。', '搜索电脑或状态')}
        <details class="fold"><summary>如何让 Bridge 上报可读</summary><p>在 Linux 或 macOS 上只读挂载目录。把同一资源 ID 和各机绝对路径写入本机 <code>platformNasRoots</code>，重启对应 Bridge。路径和凭据留在本机。上报满 ${reportLifetimeMs / 1000} 秒即过期。</p></details></div>
        <div data-grants>
        ${consoleTable('账号授权与自检', ['账号', '可达性自检', '操作'], accountRows, '暂无已启用账号。', '搜索账号或自检结果')}</div></div>
    </section>`;
  }).join('');
  const index = consoleTable('共享目录', ['目录与 ID', '读取电脑', '账号授权与同机匹配', '操作'], records,
    '尚未登记 NAS 共享目录。登记后分别配置电脑和账号。', '搜索共享目录或资源 ID');
  const message = banner?.kind === 'error' ? `<p role="alert" tabindex="-1" autofocus>${escape(banner.message)} 请按最新状态重新核对。 ${link(routes.nas, '刷新目录')}</p>` : notice(banner?.message);
  return page('NAS 共享目录', `${message}<div id="nas-index" tabindex="-1">${create}${index}<p class="muted">按页面加载时统计。授权账号数含已停用账号。可读电脑需已获批、已启用、最近有联系且有有效挂载上报。</p></div>${panels}`,
    context, routes.nas, `<script>${NAS_DIRECTORY_SCRIPT}</script>`, '<a class="button button-primary" href="#create-nas">登记 NAS 共享目录</a>');
}
