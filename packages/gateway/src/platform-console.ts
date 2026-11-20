import { platformId } from './platform-common.ts';
import { CONSOLE_STYLE } from './platform-console-style.ts';
import type { CredentialIssue, PlatformAccount, PlatformPrincipal } from './platform-auth.ts';

export const CONSOLE_ROUTES = {
  home: '/', login: '/login', activate: '/activate', reset: '/reset', logout: '/logout',
  overview: '/console', users: '/console/users', devices: '/console/devices', instances: '/console/instances',
  operations: '/console/operations', audit: '/console/audit', me: '/me', releases: '/console/releases',
  versions: '/console/versions', myVersions: '/me/versions', control: '/admin/control',
  changePassword: '/me/password', createAccount: '/admin/users/create',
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
const sections = [
  [routes.overview, '概览', '◫'], [routes.users, '账号', '◎'], [routes.devices, '设备', '▣'],
  [routes.instances, 'DSH 实例', '▦'], [routes.releases, '版本管理', '◇'], [routes.operations, '操作与审计', '≡'],
] as const;
const personalSections = [[routes.me, '个人中心', '◎'], [routes.myVersions, '我的版本', '◇']] as const;
const accountRoles = { admin: '管理员', user: '普通用户' };
const accountStates = { active: '已启用', disabled: '已停用', invited: '待激活' };

export function page(title: string, content: string, context?: ConsoleContext, current?: string, script = ''): string {
  const escapedTitle = escape(title);
  const brand = `<a class="brand" href="${routes.home}" aria-label="Cetus Gateway 首页"><span class="mark" aria-hidden="true">C</span><span>Cetus<small>GATEWAY</small></span></a>`;
  const account = context?.principal.account;
  const group = current === routes.audit ? routes.operations : current === routes.versions ? routes.releases : current;
  const menu = account?.role === 'admin' ? sections : personalSections;
  const section = menu.find(([path]) => path === group)?.[1] ?? '个人中心';
  const tabs = group === routes.operations ? [[routes.operations, '操作记录'], [routes.audit, '审计日志']]
    : group === routes.releases ? [[routes.releases, '发布目录'], [routes.versions, '版本清单']]
    : group === routes.me || group === routes.myVersions ? [[routes.me, '个人中心'], [routes.myVersions, '我的版本']] : [];
  const sidebar = account ? `<aside class="sidebar">${brand}<nav class="side" aria-label="主导航">${menu.map(([path, label, icon]) =>
    `<a href="${path}"${path === current ? ' aria-current="page"' : path === group ? ' class="selected"' : ''}><i aria-hidden="true">${icon}</i>${label}</a>`).join('')}</nav>
    <a class="person" href="${routes.me}"><span class="avatar" aria-hidden="true">${escape(Array.from(account.displayName)[0] ?? '我')}</span><span>${escape(account.displayName)}<small>${accountRoles[account.role]}</small></span></a></aside>` : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapedTitle} · Cetus Gateway</title><style>${CONSOLE_STYLE}</style></head><body>
    <a class="skip" href="#main">跳到主要内容</a>${sidebar}<div class="${account ? 'shell' : 'auth'}">
    <header class="top">${account ? `控制台　/　${section}${section === title ? '' : `　/　${escapedTitle}`}` : brand}</header>
    <main id="main" tabindex="-1"><h1>${escapedTitle}</h1>${tabs.length ? `<nav class="tabs" aria-label="${section}">${tabs.map(([path, label]) => `<a href="${path}"${path === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>` : ''}${content}</main></div>${script}</body></html>`;
}

export function consoleTable(title: string, headings: string[], records: string[][], empty = '暂无记录。'): string {
  if (!records.length) return `<p>${escape(empty)}</p>`;
  return `<div class="frame" role="region" aria-label="${escape(title)}" tabindex="0"><table><caption>${escape(title)}</caption><thead><tr>${headings.map(label => `<th scope="col">${escape(label)}</th>`).join('')}</tr></thead><tbody>${records.map(record => `<tr>${record.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function notice(message?: string): string {
  return message ? `<p role="status">${escape(message)}</p>` : '';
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

export function time(value: number | null, missing = '尚未上报'): string {
  if (value === null) return escape(missing);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return code(value);
  const text = date.toISOString();
  return `<time datetime="${text}">${text}</time>`;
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
  const updates = [
    update('user.profile.set', `<p><label for="name-${id}">显示名称</label><input id="name-${id}" name="displayName" value="${escape(account.displayName)}" required></p>`, '保存显示名称'),
    update('user.role.set', `<p><label for="role-${id}">角色</label><select id="role-${id}" name="role">${roleOption('user', account.role)}${roleOption('admin', account.role)}</select></p>`, '保存角色'),
    update('user.status.set', status || '<input type="hidden" name="status" value="disabled">', account.status === 'invited' ? '停用待激活账号' : '保存账号状态'),
  ].join('');
  const issue = account.status === 'invited' ? form(CONSOLE_ROUTES.account(account.accountId, 'reinvite'), csrf, '', '重新签发激活码', { idempotent: true })
    : account.status === 'active' ? form(CONSOLE_ROUTES.account(account.accountId, 'reset'), csrf, '', '签发密码重置码', { idempotent: true }) : '';
  return page(account.displayName, `${rows([['用户名', escape(account.username)], ['账号 ID', code(account.accountId)],
    ['角色', accountRoles[account.role]], ['账号状态', accountStates[account.status]], ['修订号', code(account.accountRevision)]])}
    <section><h2>管理账号</h2>${updates}${issue}</section>${related}`, context, CONSOLE_ROUTES.users);
}

function issuedCredential(issue: CredentialIssue): string {
  if (!issue.token) return '<p role="status">该请求已处理。如需新的凭据，请重新提交。</p>';
  const activation = issue.purpose === 'activate';
  const action = activation ? CONSOLE_ROUTES.activate : CONSOLE_ROUTES.reset;
  return `<section aria-labelledby="issued-credential">
    <h2 id="issued-credential">${activation ? '激活码' : '密码重置码'}</h2>
    <p>请通过私密渠道将此一次性凭据交给 <strong>${escape(issue.account.username)}</strong>。凭据仅在此处显示一次。</p>
    <p><code>${escape(issue.token)}</code></p>
    <p>有效期至 ${new Date(issue.expiresAt).toISOString()}。请在<a href="${action}">${activation ? '激活页面' : '密码重置页面'}</a>输入凭据。</p>
  </section>`;
}

export function consoleUsers(context: ConsoleContext, accounts: readonly PlatformAccount[], issue?: CredentialIssue): string {
  const { csrf } = context;
  return page('账号', `
    ${issue ? issuedCredential(issue) : ''}
    <section>${consoleTable('账号目录', ['账号', '用户名', '角色', '状态'], accounts.map(account => [
      `<a href="${routes.users}/${encodeURIComponent(account.accountId)}">${escape(account.displayName)}</a><small>${code(account.accountId)}</small>`,
      escape(account.username), accountRoles[account.role], `<span class="pill ${account.status === 'active' ? 'active' : 'off'}">${accountStates[account.status]}</span>`,
    ]), '暂无账号。')}</section>
    <section>
      <details><summary>创建账号</summary>
      ${form(CONSOLE_ROUTES.createAccount, csrf, `
        <p><label for="new-account-username">用户名</label>
          <input id="new-account-username" name="username" autocomplete="off" autocapitalize="none" spellcheck="false"
            required pattern="[a-z0-9][a-z0-9._\\-]{2,63}" minlength="3" maxlength="64" aria-describedby="username-format">
          <small id="username-format">用户名限 3 至 64 个字符，以小写字母或数字开头，其余字符可用小写字母、数字、点、下划线或短横线。</small></p>
        <p><label for="new-account-name">显示名称</label>
          <input id="new-account-name" name="displayName" required></p>
        <p><label for="new-account-role">角色</label><select id="new-account-role" name="role">
          ${roleOption('user', 'user')}${roleOption('admin', 'user')}</select></p>`, '创建账号并签发激活码', { idempotent: true })}
      </details>
    </section>`, context, CONSOLE_ROUTES.users);
}

export function consolePersonal(context: ConsoleContext, details: string): string {
  const { csrf, principal } = context;
  const account = principal.account;
  return page('个人中心', `${rows([['显示名称', escape(account.displayName)], ['用户名', escape(account.username)],
    ['账号 ID', code(account.accountId)], ['角色', accountRoles[account.role]], ['账号状态', accountStates[account.status]]])}
    ${details}
    ${form(CONSOLE_ROUTES.logout, csrf, '', '退出登录')}
    <section aria-labelledby="change-password">
      <h2 id="change-password">修改密码</h2>
      ${form(CONSOLE_ROUTES.changePassword, csrf, `
        <p><label for="change-password-username">用户名</label>
          <input id="change-password-username" autocomplete="username" value="${escape(account.username)}" readonly></p>
        <p><label for="current-password">当前密码</label>
          <input id="current-password" name="currentPassword" type="password" autocomplete="current-password" required></p>
        <p><label for="new-password">新密码</label>
          <input id="new-password" name="newPassword" type="password" autocomplete="new-password" required></p>`, '修改密码')}
    </section>`, context, CONSOLE_ROUTES.me);
}
