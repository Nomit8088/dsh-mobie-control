import { PLATFORM_DISPLAY_NAME_MAX_LENGTH } from '@dsh-mobile/protocol';
import { platformId } from './platform-common.ts';
import { CONSOLE_STYLE } from './platform-console-style.ts';
import { CONSOLE_UI_SCRIPT } from './platform-console-ui-script.ts';
import { CONSOLE_WHALE_MAID_PATH } from './platform-console-brand.ts';
import type { CredentialIssue, PlatformAccount, PlatformPrincipal } from './platform-auth.ts';

export const CONSOLE_ROUTES = {
  home: '/', login: '/login', activate: '/activate', reset: '/reset', logout: '/logout',
  overview: '/console', users: '/console/users', devices: '/console/devices', instances: '/console/instances',
  bots: '/console/bots', operations: '/console/operations', audit: '/console/audit', me: '/me', releases: '/console/releases',
  versions: '/console/versions', myVersions: '/me/versions', myWebhooks: '/me/webhooks', control: '/admin/control',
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
  releases: '<path d="m3 7 9-4 9 4v10l-9 4-9-4Zm0 0 9 4 9-4m-9 4v10M7.5 5l9 4"/>',
  operations: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2m6 2V2m-6 8h6m-6 4h6m-6 4h4"/>',
  edit: '<path d="m14.5 5.5 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16 7l2.5 2.5M14 9l2 2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
} as const;

export function icon(name: keyof typeof icons): string {
  return `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

export function mascot(className: string, size: number): string {
  return `<img class="${className}" src="${CONSOLE_WHALE_MAID_PATH}" alt="" width="${size}" height="${size}">`;
}

type NavEntry = readonly [path: string, label: string, glyph: keyof typeof icons];
type NavGroup = readonly [title: string, items: readonly NavEntry[]];

const adminNavGroups: readonly NavGroup[] = [
  ['控制中心', [
    ['/console/relationships', '账号关系', 'relationships'],
    [routes.overview, '运行概览', 'overview'],
    [routes.trust, '签名与信任', 'key'],
  ]],
  ['资产目录', [
    [routes.users, '账号', 'users'],
    [routes.devices, '设备', 'computer'],
    [routes.instances, 'DSH 实例', 'instances'],
    [routes.bots, 'Bot 与节点', 'bot'],
  ]],
  ['分发与追溯', [
    [routes.releases, '版本管理', 'releases'],
    [routes.operations, '操作与审计', 'operations'],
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
    : group === routes.releases ? [[routes.releases, '发布目录'], [routes.versions, '版本清单']]
    : group === routes.me || group === routes.myVersions || group === routes.myWebhooks
      ? [[routes.me, '个人中心'], [routes.myWebhooks, '通知通道'], [routes.myVersions, '我的版本']] : [];
  const navHtml = account ? renderNavGroups(navGroups, current, group) : '';
  const personCard = account ? `<div class="person"><a class="person-link" href="${routes.me}"><span class="avatar" aria-hidden="true">${escape(Array.from(account.displayName)[0] ?? '我')}</span><span class="person-name">${escape(account.displayName)}<small>${accountRoles[account.role]}</small></span></a></div>` : '';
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
      : `<div class="auth"><div class="auth-layout"><div><div class="auth-brand">${brand}</div>${main}</div><div class="auth-art" aria-hidden="true">${mascot('auth-mascot', 220)}<strong>Cetus 统一控制面</strong><p class="muted">管理设备登记、DSH 实例、独立 Bot 授权与离线通知通道。</p></div></div></div>`}
    ${uiScript}${script}</body></html>`;
}

export function consoleTable(title: string, headings: string[], records: string[][], empty = '暂无记录。', filterLabel?: string): string {
  if (!records.length) return `<div class="empty"><strong>${escape(title)}</strong><p>${escape(empty)}</p></div>`;
  const filter = filterLabel ? `<div class="table-tools" hidden><label>${escape(filterLabel)}<span class="search-field">${icon('search')}<input type="search" autocomplete="off"></span></label><span role="status"></span></div>` : '';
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

export function form(action: string, csrf: string, fields: string, submit: string, options?: { idempotent?: boolean }): string {
  return `<form method="post" action="${escape(action)}">
    <input type="hidden" name="csrf" value="${escape(csrf)}">
    ${options?.idempotent ? `<input type="hidden" name="requestId" value="${platformId('op_')}">` : ''}
    ${fields}
    <button type="submit">${escape(submit)}</button>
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

export function operationForm(csrf: string, type: string, target: string, revision: number, fields: string, submit: string): string {
  return form(CONSOLE_ROUTES.control, csrf, hidden('operationId', platformId('op_')) + hidden('type', type)
    + hidden('target', target) + hidden('expectedRevision', revision) + fields, submit);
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

export function consoleAccount(context: ConsoleContext, account: PlatformAccount, related: string): string {
  const { csrf } = context;
  const id = escape(account.accountId);
  // Leaving status absent keeps pending accounts invited until the recipient sets a password.
  const status = account.status === 'invited' ? '' : `<p><label for="status-${id}">账号访问状态</label>
    <select id="status-${id}" name="status">${statusOption('active', account.status)}${statusOption('disabled', account.status)}</select></p>`;
  const update = (type: string, fields: string, label: string) => operationForm(csrf, type, account.accountId, account.accountRevision, fields, label);
  const rename = update('user.profile.set', `<p><label for="name-${id}">显示名称</label><input id="name-${id}" name="displayName" value="${escape(account.displayName)}" maxlength="160" aria-describedby="account-name-hint" required></p>
    <p class="muted" id="account-name-hint">用于控制台和账号资料，最多 80 个字符。登录时使用用户名。</p>`, '保存显示名称');
  const updates = [
    update('user.role.set', `<p><label for="role-${id}">角色</label><select id="role-${id}" name="role">${roleOption('user', account.role)}${roleOption('admin', account.role)}</select></p>`, '保存角色'),
    update('user.status.set', status || '<input type="hidden" name="status" value="disabled">', account.status === 'invited' ? '停用待激活账号' : '保存账号状态'),
  ].join('');
  const issue = account.status === 'invited' ? form(CONSOLE_ROUTES.account(account.accountId, 'reinvite'), csrf, '', '重新签发激活码', { idempotent: true })
    : account.status === 'active' ? form(CONSOLE_ROUTES.account(account.accountId, 'reset'), csrf, '', '签发密码重置码', { idempotent: true }) : '';
  const accountPath = `${routes.users}/${encodeURIComponent(account.accountId)}`;
  return page(account.displayName, `<div class="detail-grid">
    <section><h2>账号资料</h2>${rows([['用户名', escape(account.username)], ['账号 ID', code(account.accountId)],
    ['角色', accountRoles[account.role]], ['账号状态', accountStates[account.status]], ['修订号', code(account.accountRevision)]])}</section>
    <section class="name-editor" id="name-editor" tabindex="-1"><h2>重命名账号</h2>
      <p id="name-saved" class="notice fragment-notice" tabindex="-1" role="status">账号显示名称已保存。</p>${rename}</section></div>
    <section><h2>权限与凭据</h2><div class="edit-grid">${updates}${issue}</div></section>${related}`, context, routes.users, '', renameAction(accountPath, account.displayName));
}

function issuedCredential(issue: CredentialIssue): string {
  if (!issue.token) return '<p role="status">该请求已处理。如需新的凭据，请重新提交。</p>';
  const activation = issue.purpose === 'activate';
  const action = activation ? CONSOLE_ROUTES.activate : CONSOLE_ROUTES.reset;
  const label = activation ? '激活码' : '密码重置码';
  return `<section class="secret-box" aria-labelledby="issued-credential">
    <h2 id="issued-credential">${label}</h2>
    <p>请通过私密渠道将此一次性凭据交给 <strong>${escape(issue.account.username)}</strong>。凭据仅在此处显示一次。</p>
    <div class="secret-code-row"><code>${escape(issue.token)}</code>
      <button type="button" class="button-primary copy-btn" data-copy="${escape(issue.token)}" data-copy-label="${label}已复制" hidden>${icon('copy')}<span>复制${label}</span></button>
    </div>
    <p>有效期至 ${new Date(issue.expiresAt).toISOString()}。请在<a href="${action}">${activation ? '激活页面' : '密码重置页面'}</a>输入凭据。</p>
  </section>`;
}

export function consoleUsers(context: ConsoleContext, accounts: readonly PlatformAccount[], issue?: CredentialIssue): string {
  const { csrf } = context;
  return page('账号', `
    ${issue ? issuedCredential(issue) : ''}
    ${consoleTable('账号目录', ['账号', '用户名', '角色', '状态', '操作'], accounts.map(account => {
      const path = `${routes.users}/${encodeURIComponent(account.accountId)}`;
      return [`<a class="entity" href="${path}">${escape(account.displayName)}</a><small class="identifier">${code(account.accountId)}</small>`,
        `@${escape(account.username)}`, accountRoles[account.role], `<span class="pill ${account.status === 'active' ? 'active' : account.status === 'invited' ? 'pending' : 'off'}">${accountStates[account.status]}</span>`,
        renameAction(path, account.displayName)];
    }), '暂无账号。', '查找账号')}
    <section class="panel" id="create-account" tabindex="-1">
      <h2>创建账号</h2>
      ${form(CONSOLE_ROUTES.createAccount, csrf, `
        <p><label for="new-account-username">用户名</label>
          <input id="new-account-username" name="username" autocomplete="off" autocapitalize="none" spellcheck="false"
            required pattern="[a-z0-9][a-z0-9._\\-]{2,63}" minlength="3" maxlength="64" aria-describedby="username-format">
          <small id="username-format">用户名限 3 至 64 个字符，以小写字母或数字开头，其余字符可用小写字母、数字、点、下划线或短横线。</small></p>
        <p><label for="new-account-name">显示名称</label>
          <input id="new-account-name" name="displayName" maxlength="160" required></p>
        <p><label for="new-account-role">角色</label><select id="new-account-role" name="role">
          ${roleOption('user', 'user')}${roleOption('admin', 'user')}</select></p>`, '创建账号并签发激活码', { idempotent: true })}
    </section>`, context, CONSOLE_ROUTES.users, '', '<a class="button button-primary" href="#create-account">创建账号</a>');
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
        <input id="profile-display-name" name="displayName" value="${escape(account.displayName)}" maxlength="${2 * PLATFORM_DISPLAY_NAME_MAX_LENGTH}" autocomplete="nickname" required></p>`, '保存显示名称')}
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
