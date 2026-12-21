import { PLATFORM_DISPLAY_NAME_MAX_LENGTH } from '@dsh-mobile/protocol';
import { platformId } from './platform-common.ts';
import { CONSOLE_STYLE } from './platform-console-style.ts';
import { CONSOLE_UI_SCRIPT } from './platform-console-ui-script.ts';
import { CONSOLE_WHALE_MAID_PATH } from './platform-console-brand.ts';
import type { CredentialIssue, PlatformAccount, PlatformPrincipal } from './platform-auth.ts';

export const CONSOLE_ROUTES = {
  home: '/', login: '/login', activate: '/activate', reset: '/reset', logout: '/logout',
  overview: '/console', relationships: '/console/relationships', users: '/console/users', devices: '/console/devices',
  instances: '/console/instances', bots: '/console/bots', skills: '/console/skills', nas: '/console/nas', operations: '/console/operations',
  audit: '/console/audit', me: '/me', releases: '/console/releases', versions: '/console/versions', upgrades: '/console/upgrades',
  myVersions: '/me/versions', myWebhooks: '/me/webhooks', control: '/admin/control',
  changeProfile: '/me/profile', changePassword: '/me/password', createAccount: '/admin/users/create',
  trust: '/console/trust', trustAction: '/admin/trust',
  account: (accountId: string, action: 'reinvite' | 'reset') => `/admin/users/${encodeURIComponent(accountId)}/${action}`,
} as const;

export type ConsoleContext = { principal: PlatformPrincipal; csrf: string };

type CredentialPage = 'activate' | 'reset' | 'password-reset' | 'local-recovery';

export function escape(value: string | number): string {
  return String(value).replace(/[&<>"']/g, character => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

const routes = CONSOLE_ROUTES;
const icons = {
  relationships: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.3 11 15.7 7.1M8.3 13 15.7 16.9"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.3"/><rect x="14" y="3" width="7" height="7" rx="1.3"/><rect x="3" y="14" width="7" height="7" rx="1.3"/><rect x="14" y="14" width="7" height="7" rx="1.3"/>',
  users: '<circle cx="10" cy="8" r="3"/><path d="M4 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M17 5a3 3 0 0 1 0 6m2 3a4 4 0 0 1 2 4v2"/>',
  computer: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4m-4 0h8"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18h2"/>',
  instances: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 17.5h.01m4-10h6m-6 10h6"/>',
  bot: '<rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9 16h6"/>',
  nas: '<ellipse cx="12" cy="5.5" rx="8" ry="2.8"/><path d="M4 5.5v13c0 1.55 3.58 2.8 8 2.8s8-1.25 8-2.8v-13M4 12c0 1.55 3.58 2.8 8 2.8s8-1.25 8-2.8"/>',
  releases: '<path d="m3 7 9-4 9 4v10l-9 4-9-4Zm0 0 9 4 9-4m-9 4v10M7.5 5l9 4"/>',
  operations: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2m6 2V2m-6 8h6m-6 4h6m-6 4h4"/>',
  edit: '<path d="m14.5 5.5 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16 7l2.5 2.5M14 9l2 2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="M5 12.5 9.5 17 19 7.5"/>',
} as const;

export function icon(name: keyof typeof icons): string {
  return `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

export function mascot(className: string, size: number): string {
  return `<img class="${className}" src="${CONSOLE_WHALE_MAID_PATH}" alt="" width="${size}" height="${size}">`;
}

export function copyButton(value: string, label = '已复制', text = '复制'): string {
  return `<button type="button" class="button button-quiet copy-btn" data-copy="${escape(value)}" data-copy-label="${escape(label)}" hidden>${icon('copy')}<span>${escape(text)}</span></button>`;
}

type NavEntry = readonly [path: string, label: string, glyph: keyof typeof icons];
type NavGroup = readonly [title: string, items: readonly NavEntry[]];

const adminNavGroups: readonly NavGroup[] = [
  ['工作台', [
    [routes.overview, '运行概览', 'overview'],
    [routes.relationships, '拓扑关系', 'relationships'],
  ]],
  ['用户与终端', [
    [routes.users, '账号', 'users'],
    [routes.devices, '手机登记', 'phone'],
  ]],
  ['电脑与 AI 资产', [
    [routes.instances, 'DSH 电脑', 'computer'],
    [routes.bots, 'Bot 与节点', 'bot'],
    [routes.skills, '技能中心', 'releases'],
    [routes.nas, 'NAS 共享目录', 'nas'],
  ]],
  ['系统运维', [
    [routes.releases, '版本管理', 'releases'],
    [routes.upgrades, '升级中心', 'instances'],
    [routes.operations, '操作与审计', 'operations'],
    [routes.trust, '签名与信任', 'key'],
  ]],
  ['个人空间', [
    [routes.myWebhooks, '通知通道', 'bell'],
  ]],
];
const personalNavGroups: readonly NavGroup[] = [
  ['个人空间', [
    [routes.me, '个人中心', 'users'],
    [routes.myWebhooks, '通知通道', 'bell'],
    [routes.myVersions, '我的版本', 'releases'],
  ]],
];
const accountRoles = { admin: '管理员', user: '普通用户' };
const accountStates = { active: '已启用', disabled: '已停用', invited: '待激活' };

function renderNavGroups(groups: readonly NavGroup[], current: string | undefined, group: string | undefined): string {
  return groups.map(([title, items]) => `<div class="nav-group"><div class="nav-group-title">${title}</div>${items.map(([path, label, glyph]) =>
    `<a href="${path}"${path === current ? ' aria-current="page"' : path === group ? ' class="selected"' : ''}>${icon(glyph)}<span>${label}</span></a>`).join('')}</div>`).join('');
}

export function page(title: string, content: string, context?: ConsoleContext, current?: string, script = '', headingActions = ''): string {
  const escapedTitle = escape(title);
  const brand = `<a class="brand" href="${routes.home}" aria-label="Cetus Gateway 首页">${mascot('mark', 34)}<span>Cetus<small>GATEWAY</small></span></a>`;
  const account = context?.principal.account;
  const group = current === routes.audit ? routes.operations : current === routes.versions ? routes.releases : current;
  const navGroups = account?.role === 'admin' ? adminNavGroups : personalNavGroups;
  const flatMenu = navGroups.flatMap(([, items]) => items);
  const section = flatMenu.find(([path]) => path === group)?.[1] ?? '个人中心';
  const tabs = group === routes.operations ? [[routes.operations, '操作记录'], [routes.audit, '审计日志']]
    : group === routes.releases || group === routes.upgrades ? [[routes.releases, '发布目录'], [routes.versions, '版本清单'], [routes.upgrades, '升级中心']]
    : group === routes.me || group === routes.myVersions || group === routes.myWebhooks
      ? [[routes.me, '个人中心'], [routes.myWebhooks, '通知通道'], [routes.myVersions, '我的版本']] : [];
  const navHtml = account ? renderNavGroups(navGroups, current, group) : '';
  const personCard = account ? `<div class="person"><a class="person-link" href="${routes.me}"><span class="avatar" aria-hidden="true">${escape(Array.from(account.displayName)[0] ?? '我')}</span><span class="person-name">${escape(account.displayName)}<small>${accountRoles[account.role]} · 个人中心</small></span></a></div>` : '';
  const sidebar = account ? `<aside class="sidebar">${brand}<nav class="side" aria-label="主导航">${navHtml}</nav>${personCard}</aside>
    <dialog class="nav-drawer" id="console-nav-drawer" aria-label="主导航"><div class="nav-drawer-head">${brand}<button type="button" class="button-quiet" id="console-nav-close">关闭</button></div><nav class="side" aria-label="主导航">${navHtml}</nav>${personCard}</dialog>` : '';
  const heading = `<div class="page-heading"><h1>${escapedTitle}</h1>${headingActions ? `<div class="actions">${headingActions}</div>` : ''}</div>`;
  const tabNav = tabs.length ? `<nav class="tabs" aria-label="${section}">${tabs.map(([path, label]) => `<a href="${path}"${path === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>` : '';
  const main = `<main id="main" tabindex="-1">${heading}${tabNav}${content}</main>`;
  const nonceMatch = /nonce="([^"]+)"/.exec(script);
  const uiScript = nonceMatch
    ? `<script nonce="${nonceMatch[1]}">${CONSOLE_UI_SCRIPT}</script>`
    : `<script>${CONSOLE_UI_SCRIPT}</script>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapedTitle} · Cetus Gateway</title><link rel="icon" type="image/svg+xml" href="${CONSOLE_WHALE_MAID_PATH}"><style>${CONSOLE_STYLE}</style></head><body>
    <a class="skip" href="#main">跳到主要内容</a>${sidebar}${account ? `<div class="shell">
      <header class="top"><div class="top-left"><button type="button" class="mobile-nav-btn" id="console-nav-open" aria-label="打开导航菜单">${icon('menu')}</button><nav aria-label="面包屑"><a href="${routes.home}">${account.role === 'admin' ? '控制台' : '个人空间'}</a><span aria-hidden="true">/</span>
      ${group && section !== title ? `<a href="${group}">${section}</a><span aria-hidden="true">/</span>` : ''}<span aria-current="page">${escapedTitle}</span></nav></div>
      <div class="top-right"><button type="button" class="button-quiet" id="console-theme-toggle" hidden>深色</button></div></header>${main}</div>`
      : `<div class="auth"><div class="auth-layout"><div><div class="auth-brand">${brand}</div>${main}</div><div class="auth-art" aria-hidden="true">${mascot('auth-mascot', 220)}<strong>Cetus 统一控制面</strong><p class="muted">管理设备登记、DSH 电脑、独立 Bot 授权与离线通知通道。</p></div></div></div>`}
    ${uiScript}${script}</body></html>`;
}

export function consoleTable(title: string, headings: string[], records: string[][], empty = '暂无记录。', filterLabel?: string): string {
  if (!records.length) return `<div class="empty"><strong>${escape(title)}</strong><p>${escape(empty)}</p></div>`;
  const filter = filterLabel ? `<div class="table-tools" hidden><span class="search-field">${icon('search')}<input type="search" aria-label="${escape(filterLabel)}" placeholder="${escape(filterLabel)}" autocomplete="off"></span><span role="status"></span></div>` : '';
  return `<div class="table-card"${filterLabel ? ' data-table-filter' : ''}>
    <div class="table-heading"><h3>${escape(title)}</h3>${filter}</div>
    <div class="frame" role="region" aria-label="${escape(title)}" tabindex="0"><table><thead><tr>${headings.map(label => `<th scope="col">${escape(label)}</th>`).join('')}</tr></thead><tbody>${records.map(record => `<tr>${record.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    ${filterLabel ? '<p class="empty filter-empty" hidden>没有匹配的记录。</p>' : ''}</div>`;
}

export function notice(message?: string): string {
  return message ? `<p class="notice" role="status">${escape(message)}</p>` : '';
}

export function renameAction(path: string, name: string): string {
  return `<a class="button button-quiet" href="${escape(path)}#name-editor" aria-label="重命名 ${escape(name)}">${icon('edit')}<span>重命名</span></a>`;
}

export function form(action: string, csrf: string, fields: string, submit: string, options?: { idempotent?: boolean; buttonClass?: string }): string {
  const cls = options?.buttonClass ? ` class="${escape(options.buttonClass)}"` : '';
  return `<form method="post" action="${escape(action)}">
    <input type="hidden" name="csrf" value="${escape(csrf)}">
    ${options?.idempotent ? `<input type="hidden" name="requestId" value="${platformId('op_')}">` : ''}
    ${fields}
    <button type="submit"${cls}>${escape(submit)}</button>
  </form>`;
}

export function consoleLogin(csrf: string, message?: string): string {
  return page('登录', `${notice(message)}
    ${form(CONSOLE_ROUTES.login, csrf, `
      <p><label for="sign-in-username">用户名</label>
        <input id="sign-in-username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="64"></p>
      <p><label for="sign-in-password">密码</label>
        <input id="sign-in-password" name="password" type="password" autocomplete="current-password" required></p>`, '登录')}
    <nav aria-label="账号帮助">
      <ul><li><a href="${CONSOLE_ROUTES.activate}">激活账号</a></li>
      <li><a href="${CONSOLE_ROUTES.reset}">重置密码</a></li></ul>
    </nav>`);
}

export function consoleCredential(csrf: string, purpose: CredentialPage, message?: string): string {
  const activate = purpose === 'activate';
  const action = activate ? CONSOLE_ROUTES.activate : CONSOLE_ROUTES.reset;
  const heading = activate ? '激活账号' : '重置密码';
  const tokenLabel = activate ? '激活码' : '重置码或恢复码';
  return page(heading, `${notice(message)}
    ${form(action, csrf, `
      <p><label for="credential-token">${tokenLabel}</label>
        <input id="credential-token" name="token" type="password" autocomplete="off" required maxlength="43"></p>
      <p><label for="credential-password">新密码</label>
        <input id="credential-password" name="password" type="password" autocomplete="new-password" required></p>`, activate ? '激活账号' : '保存新密码')}
    <p><a href="${CONSOLE_ROUTES.login}">返回登录</a></p>`);
}

function roleOption(role: PlatformAccount['role'], selected: PlatformAccount['role']): string {
  return `<option value="${role}"${role === selected ? ' selected' : ''}>${role === 'admin' ? '管理员' : '普通用户'}</option>`;
}

function statusOption(status: 'active' | 'disabled', selected: PlatformAccount['status']): string {
  return `<option value="${status}"${status === selected ? ' selected' : ''}>${status === 'active' ? '已启用' : '已停用'}</option>`;
}

export function hidden(name: string, value: string | number): string {
  return `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`;
}

export function operationForm(
  csrf: string,
  type: string,
  target: string,
  revision: number,
  fields: string,
  submit: string,
  options?: { returnTo?: string; buttonClass?: string },
): string {
  const ret = options?.returnTo ? hidden('returnTo', options.returnTo) : '';
  return form(CONSOLE_ROUTES.control, csrf, hidden('operationId', platformId('op_')) + hidden('type', type)
    + hidden('target', target) + hidden('expectedRevision', revision) + ret + fields, submit, { buttonClass: options?.buttonClass });
}

export function time(value: number | null, missing = '尚未上报', compact = false): string {
  if (value === null) return escape(missing);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return code(value);
  const iso = date.toISOString();
  return compact
    ? `<time datetime="${iso}" title="${iso}">${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC</time>`
    : `<time datetime="${iso}">${iso}</time>`;
}

export function rows(fields: [string, string][]): string {
  return `<dl>${fields.map(([name, value]) => `<dt>${escape(name)}</dt><dd>${value}</dd>`).join('')}</dl>`;
}

export const code = (value: string | number) => `<code>${escape(value)}</code>`;
export const accountLabel = (account: PlatformAccount) => `${account.displayName} (@${account.username}) · ${account.accountId}`;

export function issuedCredential(issue: CredentialIssue, showAccountLink = false): string {
  if (!issue.token) return '<p role="status">该请求已处理。如需新的凭据，请重新提交。</p>';
  const activation = issue.purpose === 'activate';
  const action = activation ? CONSOLE_ROUTES.activate : CONSOLE_ROUTES.reset;
  const label = activation ? '激活码' : '密码重置码';
  const accountLink = showAccountLink
    ? ` · <a href="${routes.users}/${encodeURIComponent(issue.account.accountId)}">打开该账号配置权限 →</a>`
    : '';
  return `<section class="secret-box" aria-labelledby="issued-credential">
    <h2 id="issued-credential">${label}已签发（仅展示一次）</h2>
    <p>请通过私密渠道将此一次性凭据交给 <strong>${escape(issue.account.displayName)} (@${escape(issue.account.username)})</strong>。刷新页面后将不再显示。</p>
    <div class="secret-code-row"><code>${escape(issue.token)}</code>
      <button type="button" class="button-primary copy-btn" data-copy="${escape(issue.token)}" data-copy-label="${label}已复制" hidden>${icon('copy')}<span>复制${label}</span></button>
    </div>
    <p>有效期至 ${time(issue.expiresAt)}。请在<a href="${action}">${activation ? '激活页面' : '密码重置页面'}</a>输入凭据${accountLink}。</p>
  </section>`;
}

export interface AccountTabContent {
  readonly phonesHtml: string;
  readonly phoneCount: number;
  readonly pendingPhoneCount: number;
  readonly hostsHtml: string;
  readonly hostCount: number;
  readonly botsHtml: string;
  readonly botCount: number;
  readonly resourcesHtml: string;
  readonly receiptBanner?: string;
  readonly issue?: CredentialIssue;
}

export function consoleAccount(context: ConsoleContext, account: PlatformAccount, tabs: AccountTabContent): string {
  const { csrf } = context;
  const id = escape(account.accountId);
  const accountPath = `${routes.users}/${encodeURIComponent(account.accountId)}`;
  const statusPillClass = account.status === 'active' ? 'active' : account.status === 'invited' ? 'pending' : 'off';
  const rolePillClass = account.role === 'admin' ? 'owner' : '';

  const renameForm = operationForm(
    csrf,
    'user.profile.set',
    account.accountId,
    account.accountRevision,
    `<p><label for="name-${id}">新显示名称</label><input id="name-${id}" name="displayName" value="${escape(account.displayName)}" maxlength="160" aria-describedby="account-name-hint" required></p>
     <p class="muted" id="account-name-hint">用于控制台和账号资料，最多 80 个字符。登录仍使用原用户名。</p>`,
    '保存显示名称',
    { buttonClass: 'button-primary' },
  );

  const roleForm = operationForm(
    csrf,
    'user.role.set',
    account.accountId,
    account.accountRevision,
    `<p><label for="role-${id}">控制面角色</label><select id="role-${id}" name="role">${roleOption('user', account.role)}${roleOption('admin', account.role)}</select></p>`,
    '保存角色',
    { returnTo: accountPath },
  );

  const statusForm = account.status === 'invited'
    ? `<details class="danger-fold"><summary>停用待激活账号</summary><div class="confirm"><p>停用后该账号将无法使用激活码完成激活。</p>${operationForm(csrf, 'user.status.set', account.accountId, account.accountRevision, '<input type="hidden" name="status" value="disabled">', '确认停用', { returnTo: accountPath, buttonClass: 'button-danger-solid' })}</div></details>`
    : operationForm(
      csrf,
      'user.status.set',
      account.accountId,
      account.accountRevision,
      `<p><label for="status-${id}">账号访问状态</label><select id="status-${id}" name="status">${statusOption('active', account.status)}${statusOption('disabled', account.status)}</select></p>`,
      '保存账号状态',
      { returnTo: accountPath },
    );

  const credentialCard = account.status === 'invited'
    ? `<div class="perm-row">
        <div class="perm-info"><strong>账号激活码</strong><small>重新签发将使之前未使用的激活码立即失效，并直接在本页顶部展示新凭据。</small></div>
        <div class="perm-actions"><details class="danger-fold"><summary>重新签发激活码</summary><div class="confirm"><p>确认重新为 ${escape(account.displayName)} 签发一次性激活码？</p>${form(CONSOLE_ROUTES.account(account.accountId, 'reinvite'), csrf, '', '确认签发', { idempotent: true, buttonClass: 'button-primary' })}</div></details></div>
      </div>`
    : account.status === 'active'
      ? `<div class="perm-row">
          <div class="perm-info"><strong>密码重置码</strong><small>用户凭重置码修改密码后，所有浏览器与 App 登录都会立即失效。新码将直接展示在本页顶部。</small></div>
          <div class="perm-actions"><details class="danger-fold"><summary>签发密码重置码</summary><div class="confirm"><p>确认向 ${escape(account.displayName)} (@${escape(account.username)}) 签发一次性密码重置码？此前未使用的重置码将作废。</p>${form(CONSOLE_ROUTES.account(account.accountId, 'reset'), csrf, '', '确认签发重置码', { idempotent: true, buttonClass: 'button-primary' })}</div></details></div>
        </div>`
      : '<p class="muted">已停用账号不可签发一次性凭据，请先恢复启用状态。</p>';

  const hero = `<div class="entity-hero">
    <div class="entity-hero-row">
      <div class="entity-hero-id">
        <span class="entity-avatar" aria-hidden="true">${escape(Array.from(account.displayName)[0] ?? '用')}</span>
        <div>
          <div class="status-group">
            <h2>${escape(account.displayName)}</h2>
            <span class="pill ${rolePillClass}">${accountRoles[account.role]}</span>
            <span class="pill ${statusPillClass}">${accountStates[account.status]}</span>
          </div>
          <div class="entity-meta">
            <span>@${escape(account.username)}</span>
            <span>·</span>
            ${code(account.accountId)}
            ${copyButton(account.accountId, '账号 ID 已复制', '复制 ID')}
          </div>
        </div>
      </div>
      <div class="actions">
        <a class="button button-quiet" href="${routes.relationships}/${encodeURIComponent(account.accountId)}">拓扑视图</a>
        <a class="button button-quiet" href="${routes.audit}/${encodeURIComponent(account.accountId)}">查看审计</a>
      </div>
    </div>
    <p id="name-saved" class="notice fragment-notice" tabindex="-1" role="status">账号显示名称已保存。</p>
    <details class="compact-rename" id="name-editor" tabindex="-1">
      <summary>${icon('edit')}<span>修改显示名称</span></summary>
      ${renameForm}
    </details>
  </div>`;

  const profilePanel = `<div data-tab-panel="profile">
    <div class="detail-grid">
      <section>
        <h2>角色与账号状态</h2>
        <p class="muted">管理员角色仅授予控制台管理权限，使用 DSH 电脑与 Bot 业务仍需在对应标签页配置授权。</p>
        <div class="edit-grid">${roleForm}${statusForm}</div>
      </section>
      <section>
        <h2>安全与一次性凭据</h2>
        ${credentialCard}
        <details class="fold">
          <summary>技术元数据（账号 ID / 修订号 / 创建时间）</summary>
          ${rows([['用户名', escape(account.username)], ['账号 ID', code(account.accountId)],
            ['创建时间', time(account.createdAt)], ['修订号', code(account.accountRevision)]])}
        </details>
      </section>
    </div>
  </div>`;

  const pendingBadge = tabs.pendingPhoneCount > 0 ? ` <span class="pill pending">${tabs.pendingPhoneCount} 待审</span>` : '';
  const body = `${tabs.issue ? issuedCredential(tabs.issue) : ''}${tabs.receiptBanner ?? ''}${hero}
    <div data-tab-group>
      <nav class="tabs" role="tablist" aria-label="账号管理分区">
        <button type="button" role="tab" aria-selected="true" data-tab-target="profile">资料与安全</button>
        <button type="button" role="tab" aria-selected="false" data-tab-target="phones">手机登记 <span class="tab-count">${tabs.phoneCount}</span>${pendingBadge}</button>
        <button type="button" role="tab" aria-selected="false" data-tab-target="hosts">DSH 电脑 <span class="tab-count">${tabs.hostCount}</span></button>
        <button type="button" role="tab" aria-selected="false" data-tab-target="bots">Bot 权限 <span class="tab-count">${tabs.botCount}</span></button>
        <button type="button" role="tab" aria-selected="false" data-tab-target="resources">NAS 与资源</button>
      </nav>
      <div class="tab-panels">
        ${profilePanel}
        <div data-tab-panel="phones">${tabs.phonesHtml}</div>
        <div data-tab-panel="hosts">${tabs.hostsHtml}</div>
        <div data-tab-panel="bots">${tabs.botsHtml}</div>
        <div data-tab-panel="resources">${tabs.resourcesHtml}</div>
      </div>
    </div>`;

  return page(account.displayName, body, context, routes.users);
}

export interface AccountDirectoryStats {
  readonly phones: number;
  readonly hosts: number;
  readonly bots: number;
}

export function consoleUsers(
  context: ConsoleContext,
  accounts: readonly PlatformAccount[],
  issue?: CredentialIssue,
  statsByAccount?: ReadonlyMap<string, AccountDirectoryStats>,
): string {
  const { csrf } = context;
  const headings = statsByAccount ? ['账号', '用户名', '角色', '状态', '已关联资产', '操作'] : ['账号', '用户名', '角色', '状态', '操作'];
  return page('账号', `
    ${issue ? issuedCredential(issue, true) : ''}
    ${consoleTable('账号目录', headings, accounts.map(account => {
      const path = `${routes.users}/${encodeURIComponent(account.accountId)}`;
      const stats = statsByAccount?.get(account.accountId);
      const summaryCell = stats
        ? `<small>手机 ${stats.phones} · 电脑 ${stats.hosts} · Bot ${stats.bots}</small>`
        : null;
      const cells = [
        `<a class="entity" href="${path}">${escape(account.displayName)}</a><small class="identifier">${code(account.accountId)}</small>`,
        `@${escape(account.username)}`,
        `<span class="pill ${account.role === 'admin' ? 'owner' : ''}">${accountRoles[account.role]}</span>`,
        `<span class="pill ${account.status === 'active' ? 'active' : account.status === 'invited' ? 'pending' : 'off'}">${accountStates[account.status]}</span>`,
        ...(summaryCell !== null ? [summaryCell] : []),
        `<div class="actions"><a class="button" href="${path}">管理权限</a>${renameAction(path, account.displayName)}</div>`,
      ];
      return cells;
    }), '暂无账号。', '查找账号')}
    <details class="fold panel" id="create-account" tabindex="-1"${accounts.length <= 1 ? ' open' : ''}>
      <summary>创建新账号并签发激活码</summary>
      ${form(CONSOLE_ROUTES.createAccount, csrf, `
        <p><label for="new-account-username">用户名（用于登录）</label>
          <input id="new-account-username" name="username" autocomplete="off" autocapitalize="none" spellcheck="false"
            required pattern="[a-z0-9][a-z0-9._\\-]{2,63}" minlength="3" maxlength="64" aria-describedby="username-format">
          <small id="username-format">用户名限 3 至 64 个字符，以小写字母或数字开头，其余字符可用小写字母、数字、点、下划线或短横线。</small></p>
        <p><label for="new-account-name">显示名称</label>
          <input id="new-account-name" name="displayName" maxlength="160" required></p>
        <p><label for="new-account-role">角色</label><select id="new-account-role" name="role">
          ${roleOption('user', 'user')}${roleOption('admin', 'user')}</select></p>`, '创建账号并签发激活码', { idempotent: true, buttonClass: 'button-primary' })}
    </details>`, context, CONSOLE_ROUTES.users, '', '<a class="button button-primary" href="#create-account">创建账号</a>');
}

export function consolePersonal(context: ConsoleContext, details: string, profileError?: string): string {
  const { csrf, principal } = context;
  const account = principal.account;
  const logoutForm = `<form class="inline-form" method="post" action="${routes.logout}">${hidden('csrf', csrf)}<button type="submit" class="button-quiet">退出登录</button></form>`;
  return page('个人中心', `<div class="detail-grid">
    <section aria-labelledby="account-profile">
      <h2 id="account-profile">账号资料</h2>
      ${rows([['用户名', escape(account.username)], ['账号 ID', code(account.accountId)], ['角色', accountRoles[account.role]],
        ['账号状态', accountStates[account.status]], ['创建时间', time(account.createdAt)]])}
      <p id="name-saved" class="notice fragment-notice" tabindex="-1" role="status">显示名称已保存。</p>
      ${profileError ? `<p role="alert" tabindex="-1" autofocus>${escape(profileError)}</p>` : ''}
      ${form(routes.changeProfile, csrf, `<p><label for="profile-display-name">显示名称</label>
        <input id="profile-display-name" name="displayName" value="${escape(account.displayName)}" maxlength="${2 * PLATFORM_DISPLAY_NAME_MAX_LENGTH}" autocomplete="nickname" required></p>`, '保存显示名称', { buttonClass: 'button-primary' })}
    </section>
    <section aria-labelledby="change-password">
      <h2 id="change-password">修改密码</h2>
      <p class="muted">修改密码后，所有浏览器和 App 登录会失效。</p>
      ${form(routes.changePassword, csrf, `
        <p><label for="change-password-username">用户名</label>
          <input id="change-password-username" autocomplete="username" value="${escape(account.username)}" readonly></p>
        <p><label for="current-password">当前密码</label>
          <input id="current-password" name="currentPassword" type="password" autocomplete="current-password" required></p>
        <p><label for="new-password">新密码</label>
          <input id="new-password" name="newPassword" type="password" autocomplete="new-password" required></p>`, '修改密码')}
    </section></div>
    ${details}`, context, routes.me, '', logoutForm);
}
