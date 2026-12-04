import type { PlatformAccount } from './platform-auth.ts';
import { code, CONSOLE_ROUTES as routes, escape, form, hidden, icon, notice, page, type ConsoleContext } from './platform-console.ts';
import { hostPath, link, userPath } from './platform-console-control.ts';
import { relationshipControlPath } from './platform-console-relationships.ts';
import type { ConsoleHost, ConsoleHostAccess, ConsolePhone } from './platform-control.ts';
import { newNasId, type ConsoleNas } from './platform-nas.ts';

export interface NasHostView {
  readonly view: ConsoleHost;
  readonly access: ConsoleHostAccess;
}

const pathStates: Record<ConsoleNas['paths'][number]['state'], string> = {
  waiting: '等待 Bridge 上报',
  ready: '可读取',
  unavailable: '共享目录不可读',
  stale: '读取上报已过期',
};

export function nasHostReadability(
  path: ConsoleNas['paths'][number],
  host: ConsoleHost | undefined,
): { ready: boolean; label: string; tone: 'active' | 'pending' | 'off' } {
  if (!host || host.host.approval !== 'approved' || host.host.status !== 'enabled') {
    return { ready: false, label: '实例未启用', tone: 'off' };
  }
  if (path.state !== 'ready') {
    return { ready: false, label: pathStates[path.state], tone: path.state === 'waiting' ? 'pending' : 'off' };
  }
  if (host.contact === 'offline') return { ready: false, label: '电脑离线', tone: 'off' };
  if (host.contact === 'unobserved') return { ready: false, label: '尚未联系', tone: 'pending' };
  return { ready: true, label: '可读取', tone: 'active' };
}

export function diagnoseNasAccount(
  nas: ConsoleNas,
  accountId: string,
  hosts: readonly NasHostView[],
  phones: readonly ConsolePhone[],
): { hasGrant: boolean; hasReadyHost: boolean; appReachable: boolean; summary: string; tone: 'active' | 'pending' | '' } {
  const hasGrant = nas.accounts.includes(accountId);
  const hostById = new Map(hosts.map(item => [item.view.host.hostId, item]));
  const readyHosts = nas.paths.flatMap(path => {
    const item = hostById.get(path.hostId);
    if (!item || !nasHostReadability(path, item.view).ready) return [];
    return [item];
  });
  const accountPhones = phones.filter(phone =>
    phone.accountId === accountId && phone.approval === 'approved' && phone.status === 'enabled' && phone.overlayStatus === 'enrolled',
  );
  const appReachable = hasGrant && readyHosts.some(({ access }) => {
    const memberOk = access.members.some(member => member.accountId === accountId && member.current);
    const phoneOk = accountPhones.some(phone => access.grants.some(grant => grant.registrationId === phone.registrationId && grant.current));
    return memberOk && phoneOk;
  });
  if (!hasGrant) return { hasGrant, hasReadyHost: readyHosts.length > 0, appReachable: false, summary: '未授权', tone: '' };
  if (appReachable) return { hasGrant, hasReadyHost: true, appReachable: true, summary: 'App 可直接读取', tone: 'active' };
  if (!readyHosts.length) return { hasGrant, hasReadyHost: false, appReachable: false, summary: '缺少可读挂载电脑', tone: 'pending' };
  return { hasGrant, hasReadyHost: true, appReachable: false, summary: '缺可连该电脑的已授权入网手机', tone: 'pending' };
}

export function consoleNasDirectory(
  context: ConsoleContext,
  nasList: readonly ConsoleNas[],
  hosts: readonly NasHostView[],
  accounts: readonly PlatformAccount[],
  phones: readonly ConsolePhone[],
  banner?: { kind: 'notice' | 'error'; message: string },
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
  const hostById = new Map(hosts.map(item => [item.view.host.hostId, item]));
  const approvedHosts = hosts.filter(({ view }) => view.host.approval === 'approved' && view.host.status === 'enabled');
  const activeAccounts = accounts.filter(account => account.status === 'active');

  const bannerHtml = banner
    ? (banner.kind === 'error'
      ? `<p role="alert" tabindex="-1" autofocus>${escape(banner.message)}</p>`
      : notice(banner.message))
    : '';

  const createPanel = `<details class="fold" id="create-nas"${nasList.length === 0 ? ' open' : ''}>
    <summary>登记新的 NAS 共享目录</summary>
    <p class="muted">登记后将生成全局唯一的 <code>nas_</code> 资源 ID。随后在下方选择挂载该共享目录的电脑，并把资源 ID 与只读挂载绝对路径写入对应 Bridge 的 <code>platformNasRoots</code> 配置。</p>
    ${form(relationshipControlPath, csrf, hidden('type', 'nas.create') + hidden('resourceId', newNasId())
      + hidden('workspaceAccount', actorId) + hidden('returnTo', routes.nas)
      + '<p><label for="nas-create-name">共享目录名称</label><input id="nas-create-name" name="displayName" required maxlength="128" placeholder="例如：团队资料归档"></p>',
    '登记 NAS 共享目录')}
  </details>`;

  const cards = nasList.length === 0
    ? '<div class="empty"><strong>尚未登记 NAS 共享目录</strong><p>展开上方「登记新的 NAS 共享目录」创建首个共享目录资源。</p></div>'
    : nasList.map(nas => {
      const pathByHost = new Map(nas.paths.map(path => [path.hostId, path]));
      const readyCount = nas.paths.filter(path => nasHostReadability(path, hostById.get(path.hostId)?.view).ready).length;

      const hostRows = approvedHosts.length === 0
        ? '<p class="muted">暂无已批准且启用的 DSH 电脑。</p>'
        : `<div class="perm-list">${approvedHosts.map(({ view }) => {
          const hostId = view.host.hostId;
          const existing = pathByHost.get(hostId);
          const state = existing ? nasHostReadability(existing, view) : null;
          const toggle = form(relationshipControlPath, csrf, hidden('type', 'nas.path.set')
            + hidden('workspaceAccount', actorId) + hidden('returnTo', `${routes.nas}#${nas.resourceId}`)
            + hidden('resourceId', nas.resourceId) + hidden('hostId', hostId)
            + hidden('enabled', existing ? 'no' : 'yes'), existing ? '移除路径' : '添加为读取电脑');
          return `<div class="perm-row">
            <div class="perm-info">
              <strong>${link(hostPath(hostId), view.displayName)}</strong>
              <div class="status-group">
                ${state ? `<span class="pill ${state.tone}">${escape(state.label)}</span>` : '<span class="muted">未配置读取路径</span>'}
              </div>
            </div>
            <div class="perm-actions">${toggle}</div>
          </div>`;
        }).join('')}</div>`;

      const accountRows = activeAccounts.length === 0
        ? '<p class="muted">暂无已启用账号。</p>'
        : `<div class="perm-list">${activeAccounts.map(account => {
          const diag = diagnoseNasAccount(nas, account.accountId, hosts, phones);
          const toggle = form(relationshipControlPath, csrf, hidden('type', 'nas.grant.set')
            + hidden('workspaceAccount', actorId) + hidden('returnTo', `${routes.nas}#${nas.resourceId}`)
            + hidden('resourceId', nas.resourceId) + hidden('accountId', account.accountId)
            + hidden('granted', diag.hasGrant ? 'no' : 'yes'), diag.hasGrant ? '撤销读取' : '授予读取');
          return `<div class="perm-row">
            <div class="perm-info">
              <strong>${link(`${userPath(account.accountId)}#tab-resources`, account.displayName)}</strong>
              <small>@${escape(account.username)}</small>
              <div class="status-group">
                <span class="pill ${diag.tone}">${escape(diag.summary)}</span>
              </div>
            </div>
            <div class="perm-actions">${toggle}</div>
          </div>`;
        }).join('')}</div>`;

      return `<section class="panel" id="${escape(nas.resourceId)}" tabindex="-1">
        <div class="entity-hero-row">
          <div>
            <h2>${escape(nas.displayName)}</h2>
            <div class="status-group">
              ${code(nas.resourceId)}
              <button type="button" class="button button-quiet copy-btn" data-copy="${escape(nas.resourceId)}" data-copy-label="NAS 资源 ID 已复制" hidden>${icon('copy')}<span>复制 ID</span></button>
              <span class="pill ${readyCount > 0 && nas.accounts.length > 0 ? 'active' : 'pending'}">${readyCount} 台可读电脑 · ${nas.accounts.length} 个授权账号</span>
            </div>
          </div>
          <a class="button button-quiet" href="${routes.audit}/${escape(nas.resourceId)}">查看审计</a>
        </div>
        <div class="nas-grid">
          <div class="nas-col">
            <h3>① 提供只读挂载的电脑实例</h3>
            <p class="muted">选定电脑需在 Bridge 配置 <code>platformNasRoots</code> 并上报可读状态。</p>
            ${hostRows}
          </div>
          <div class="nas-col">
            <h3>② 获授权读取的账号（含可达性自检）</h3>
            <p class="muted">App 读取同时需要：账号读取权限 + 电脑挂载可读 + 账号手机可连该电脑。</p>
            ${accountRows}
          </div>
        </div>
      </section>`;
    }).join('');

  return page(
    'NAS 共享目录',
    `${bannerHtml}<p class="muted">统一维护 NAS 共享目录的读取电脑路径与账号权限，实时展示 App 可达性三项自检状态。</p>${createPanel}${cards}`,
    context,
    routes.nas,
    '',
    '<a class="button button-primary" href="#create-nas">登记 NAS 共享目录</a>',
  );
}
