import { platformId } from './platform-common.ts';
import type { CredentialIssue, PlatformAccount, PlatformPrincipal } from './platform-auth.ts';

export const CONSOLE_ROUTES = {
  home: '/', login: '/login', activate: '/activate', reset: '/reset', logout: '/logout',
  changePassword: '/me/password', createAccount: '/admin/users/create',
  account: (accountId: string, action: 'reinvite' | 'reset') => `/admin/users/${encodeURIComponent(accountId)}/${action}`,
} as const;

type ConsoleHomeOptions = {
  principal: PlatformPrincipal; csrf: string; accounts?: readonly PlatformAccount[];
  issue?: CredentialIssue; message?: string;
};

type CredentialPage = 'activate' | 'reset' | 'password-reset' | 'local-recovery';

function escape(value: string): string {
  return value.replace(/[&<>"']/g, character => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

function page(title: string, content: string): string {
  const escapedTitle = escape(title);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapedTitle} | Cetus Gateway</title>
</head>
<body>
  <header><a href="${CONSOLE_ROUTES.home}">Cetus Gateway</a></header>
  <main>
    <h1>${escapedTitle}</h1>
    ${content}
  </main>
</body>
</html>`;
}

function notice(message?: string): string {
  return message ? `<p role="status">${escape(message)}</p>` : '';
}

function form(action: string, csrf: string, fields: string, submit: string, options?: {
  idempotent?: boolean; secondaryButton?: string;
}): string {
  return `<form method="post" action="${escape(action)}">
    <input type="hidden" name="csrf" value="${escape(csrf)}">
    ${options?.idempotent ? `<input type="hidden" name="requestId" value="${platformId('op_')}">` : ''}
    ${fields}
    <button type="submit">${escape(submit)}</button>
    ${options?.secondaryButton ?? ''}
  </form>`;
}

export function consoleLogin(csrf: string, message?: string): string {
  return page('Sign in', `${notice(message)}
    ${form(CONSOLE_ROUTES.login, csrf, `
      <p><label for="sign-in-username">Username</label>
        <input id="sign-in-username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="64"></p>
      <p><label for="sign-in-password">Password</label>
        <input id="sign-in-password" name="password" type="password" autocomplete="current-password" required></p>`, 'Sign in')}
    <nav aria-label="Account help">
      <ul><li><a href="${CONSOLE_ROUTES.activate}">Activate your account</a></li>
      <li><a href="${CONSOLE_ROUTES.reset}">Reset your password</a></li></ul>
    </nav>`);
}

export function consoleCredential(csrf: string, purpose: CredentialPage, message?: string): string {
  const activate = purpose === 'activate';
  const action = activate ? CONSOLE_ROUTES.activate : CONSOLE_ROUTES.reset;
  const heading = activate ? 'Activate your account' : 'Reset your password';
  const tokenLabel = activate ? 'Activation code' : 'Reset or recovery code';
  return page(heading, `${notice(message)}
    ${form(action, csrf, `
      <p><label for="credential-token">${tokenLabel}</label>
        <input id="credential-token" name="token" type="password" autocomplete="off" required maxlength="43"></p>
      <p><label for="credential-password">New password</label>
        <input id="credential-password" name="password" type="password" autocomplete="new-password" required></p>`, activate ? 'Activate account' : 'Save new password')}
    <p><a href="${CONSOLE_ROUTES.login}">Return to sign in</a></p>`);
}

function roleOption(role: PlatformAccount['role'], selected: PlatformAccount['role']): string {
  return `<option value="${role}"${role === selected ? ' selected' : ''}>${role === 'admin' ? 'Administrator' : 'User'}</option>`;
}

function statusOption(status: 'active' | 'disabled', selected: PlatformAccount['status']): string {
  return `<option value="${status}"${status === selected ? ' selected' : ''}>${status === 'active' ? 'Enabled' : 'Disabled'}</option>`;
}

function consoleAccount(account: PlatformAccount, csrf: string): string {
  const id = escape(account.accountId);
  // Leaving status absent keeps pending accounts invited until the recipient sets a password.
  const status = account.status === 'invited' ? '' : `<p><label for="status-${id}">Account access</label>
    <select id="status-${id}" name="status">${statusOption('active', account.status)}${statusOption('disabled', account.status)}</select></p>`;
  const update = (type: string, fields: string, label: string) => form('/admin/control', csrf, `
    <input type="hidden" name="operationId" value="${platformId('op_')}">
    <input type="hidden" name="type" value="${type}">
    <input type="hidden" name="target" value="${id}">
    <input type="hidden" name="expectedRevision" value="${account.accountRevision}">
    ${fields}`, label);
  const updates = [
    update('user.profile.set', `<p><label for="name-${id}">Display name</label><input id="name-${id}" name="displayName" value="${escape(account.displayName)}" required></p>`, 'Save display name'),
    update('user.role.set', `<p><label for="role-${id}">Role</label><select id="role-${id}" name="role">${roleOption('user', account.role)}${roleOption('admin', account.role)}</select></p>`, 'Save role'),
    update('user.status.set', status || '<input type="hidden" name="status" value="disabled">', account.status === 'invited' ? 'Disable invitation' : 'Save account access'),
  ].join('');
  const issue = account.status === 'invited' ? form(CONSOLE_ROUTES.account(account.accountId, 'reinvite'), csrf, '', 'Issue new activation code', { idempotent: true })
    : account.status === 'active' ? form(CONSOLE_ROUTES.account(account.accountId, 'reset'), csrf, '', 'Issue password reset code', { idempotent: true }) : '';
  return `<li><section aria-labelledby="account-${id}">
    <h3 id="account-${id}">${escape(account.username)}</h3>
    <p>Status: ${account.status}</p>
    ${updates}
    ${issue}
  </section></li>`;
}

function issuedCredential(issue: CredentialIssue): string {
  if (!issue.token) return '<p role="status">This request was already processed. To get a new code, submit a new request.</p>';
  const activation = issue.purpose === 'activate';
  const action = activation ? CONSOLE_ROUTES.activate : CONSOLE_ROUTES.reset;
  return `<section aria-labelledby="issued-credential">
    <h2 id="issued-credential">${activation ? 'Activation code' : 'Password reset code'}</h2>
    <p>Share this one-time code privately with <strong>${escape(issue.account.username)}</strong>. It is shown only here.</p>
    <p><code>${escape(issue.token)}</code></p>
    <p>Expires at ${new Date(issue.expiresAt).toISOString()}. Enter the code on the <a href="${action}">${activation ? 'activation page' : 'password reset page'}</a>.</p>
  </section>`;
}

export function consoleHome({ principal, csrf, accounts = [], issue, message }: ConsoleHomeOptions): string {
  const account = principal.account;
  const admin = account.role === 'admin' ? `
    ${issue ? issuedCredential(issue) : ''}
    <section aria-labelledby="manage-accounts">
      <h2 id="manage-accounts">Accounts</h2>
      <h3>Create an account</h3>
      ${form(CONSOLE_ROUTES.createAccount, csrf, `
        <p><label for="new-account-username">Username</label>
          <input id="new-account-username" name="username" autocomplete="off" autocapitalize="none" spellcheck="false"
            required pattern="[a-z0-9][a-z0-9._\\-]{2,63}" minlength="3" maxlength="64" aria-describedby="username-format">
          <small id="username-format">Use 3 to 64 characters. Start with a lowercase letter or number. You may also use dots, underscores and hyphens after the first character.</small></p>
        <p><label for="new-account-name">Display name</label>
          <input id="new-account-name" name="displayName" required></p>
        <p><label for="new-account-role">Role</label><select id="new-account-role" name="role">
          ${roleOption('user', 'user')}${roleOption('admin', 'user')}</select></p>`, 'Create account and issue code', { idempotent: true })}
      ${accounts.length ? `<ul>${accounts.map(user => consoleAccount(user, csrf)).join('\n')}</ul>` : ''}
    </section>` : '';
  return page('Account console', `${notice(message)}
    <p>Signed in as <strong>${escape(account.displayName)}</strong> (${escape(account.username)}).</p>
    ${form(CONSOLE_ROUTES.logout, csrf, '', 'Sign out')}
    <section aria-labelledby="change-password">
      <h2 id="change-password">Change your password</h2>
      ${form(CONSOLE_ROUTES.changePassword, csrf, `
        <input type="hidden" autocomplete="username" value="${escape(account.username)}">
        <p><label for="current-password">Current password</label>
          <input id="current-password" name="currentPassword" type="password" autocomplete="current-password" required></p>
        <p><label for="new-password">New password</label>
          <input id="new-password" name="newPassword" type="password" autocomplete="new-password" required></p>`, 'Change password')}
    </section>
    ${admin}`);
}
