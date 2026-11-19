import { randomBytes } from 'node:crypto';
import { CONSOLE_ROUTES, consoleCredential, consoleHome, consoleLogin } from "./platform-console.js";
import { PlatformHttpError, platformId, requirePlatform, sha256 } from "./platform-common.js";
import { wholeDomainConsent } from "./platform-fixed-domain.js";
import { accountCheck, checkCsrf, cookie, emptyBody, exact, fingerprintCheck, formBody, header, hostIdCheck, htmlResponse, jsonBody, jsonResponse, literal, operationIdCheck, positiveCheck, registrationCheck, roleCheck, textCheck } from "./platform-http-wire.js";
const sessionCookie = '__Host-cetus-platform';
const preauthCookie = '__Host-cetus-csrf';
const flags = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const setCookie = (name, value, seconds) => `${name}=${value}; ${flags}; Max-Age=${seconds}`;
const webCsrf = (session) => Buffer.from(sha256(`cetus-web-csrf-v1:${session}`), 'hex').toString('base64url');
const browser = (path) => !path.startsWith('/api/');
const source = 'serve:loopback';
const escape = (v) => String(v).replace(/[&<>"']/g, symbol => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[symbol]);
const state = (v) => v === 'active' || v === 'disabled';
export class PlatformWeb {
    store;
    auth;
    control;
    constructor(store, auth, control) {
        this.store = store;
        this.auth = auth;
        this.control = control;
    }
    origin(req) {
        requirePlatform(header(req, 'origin') === this.store.origin && header(req, 'authorization') === undefined, 'permission/denied');
    }
    anonymousCsrf(req, res) {
        const existing = cookie(req, preauthCookie);
        if (existing)
            return existing;
        const token = randomBytes(32).toString('base64url');
        res.setHeader('Set-Cookie', setCookie(preauthCookie, token, 600));
        return token;
    }
    redirect(res, to) { res.writeHead(303, { Location: to }); res.end(); }
    home(res, principal, csrf, issue, message) {
        const admin = principal.account.role === 'admin';
        const actor = principal.account.accountId;
        const accounts = admin ? this.auth.listAccounts(principal) : undefined;
        const panel = admin ? this.panel(actor, csrf) : '';
        htmlResponse(res, 200, consoleHome({ principal, csrf, accounts, issue, message }).replace('</main>', `${panel}</main>`));
    }
    panel(actor, csrf) {
        const hosts = this.control.instances(actor, true);
        const phones = this.control.registrations(actor, true);
        const form = (type, target, revision, fields, label) => `<form method="post" action="/admin/control">
      <input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="operationId" value="${platformId('op_')}">
      <input type="hidden" name="type" value="${type}"><input type="hidden" name="target" value="${escape(target)}">
      <input type="hidden" name="expectedRevision" value="${revision}">${fields}<button>${label}</button></form>`;
        const status = '<label>Access <select name="status"><option>enabled</option><option>disabled</option><option>revoked</option></select></label>';
        const approve = '<label>Review <select name="approval"><option value="yes">Approve</option><option value="no">Reject</option></select></label>';
        const account = '<label>Account ID <input name="accountId" required></label>';
        const hostCards = hosts.map(h => `<li><h3>${escape(h.displayName)}</h3><p><code>${h.hostId}</code> · ${h.approval} · ${h.status} · mode ${h.mode ?? 'unconfirmed'} · desired ${h.desiredRevision} / applied ${h.appliedRevision}</p>
      <p>Key fingerprint <code>${h.hostKeyFingerprint}</code></p>
      ${form('instance.approval.set', h.hostId, h.desiredRevision, approve, 'Review instance')}
      ${form('instance.status.set', h.hostId, h.desiredRevision, status, 'Set instance access')}
      ${form('instance.mode.set', h.hostId, h.desiredRevision, '<label>Mode <select name="mode"><option>exclusive</option><option>shared</option></select></label><label>Exclusive owner account ID <input name="accountId"></label>', 'Request mode')}
      ${form('instance.member.set', h.hostId, h.desiredRevision, account + status, 'Set membership')}
      ${form('instance.phone-grant.set', h.hostId, h.desiredRevision, '<label>Phone registration ID <input name="registrationId" required></label>' + status, 'Set phone grant')}</li>`).join('');
        const phoneCards = phones.map(p => `<li><p><code>${p.registrationId}</code> · ${p.accountId} · ${p.deviceId} · ${p.approval} · ${p.status}</p>
      <p>Key fingerprint <code>${p.deviceKeyFingerprint}</code></p>
      ${form('registration.approval.set', p.registrationId, p.revision, approve, 'Review phone')}
      ${form('registration.status.set', p.registrationId, p.revision, status, 'Set phone access')}</li>`).join('');
        const recent = this.store.db.prepare("SELECT json_extract(body,'$.operationId') AS operation_id, json_extract(body,'$.status') AS status FROM platform_control_operations ORDER BY rowid DESC LIMIT 30").all();
        return `<section><h2>Instances</h2><ul>${hostCards}</ul></section><section><h2>Phone registrations</h2><ul>${phoneCards}</ul></section>
      <section><h2>Control results</h2><ul>${recent.map(op => `<li><a href="/admin/operations/${escape(op.operation_id)}">${escape(op.operation_id)}</a> · ${escape(op.status)}</li>`).join('')}</ul></section>`;
    }
    controlIntent(form, actor) {
        const { type, target, operationId } = form;
        const expectedRevision = Number(form.expectedRevision);
        requirePlatform(operationIdCheck(operationId) && Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 && form.expectedRevision === String(expectedRevision));
        const base = { operationId, expectedRevision };
        const status = form.status;
        if (type === 'user.profile.set' || type === 'user.role.set' || type === 'user.status.set') {
            requirePlatform(accountCheck(target));
            if (type === 'user.profile.set') {
                requirePlatform(textCheck(form.displayName));
                return { ...base, type, payload: { accountId: target, displayName: form.displayName } };
            }
            if (type === 'user.role.set') {
                requirePlatform(roleCheck(form.role));
                return { ...base, type, payload: { accountId: target, role: form.role } };
            }
            requirePlatform(state(status));
            return { ...base, type, payload: { accountId: target, status } };
        }
        const access = status === 'enabled' || status === 'disabled' || status === 'revoked' ? status : null;
        if (type === 'registration.approval.set' || type === 'registration.status.set') {
            requirePlatform(registrationCheck(target));
            if (type === 'registration.approval.set') {
                requirePlatform(form.approval === 'yes' || form.approval === 'no');
                return { ...base, type, payload: { registrationId: target, approved: form.approval === 'yes' } };
            }
            requirePlatform(access);
            return { ...base, type, payload: { registrationId: target, status: access } };
        }
        requirePlatform(hostIdCheck(target));
        switch (type) {
            case 'instance.approval.set':
                requirePlatform(form.approval === 'yes' || form.approval === 'no');
                return { ...base, type, payload: { hostId: target, approved: form.approval === 'yes' } };
            case 'instance.status.set':
                requirePlatform(access);
                return { ...base, type, payload: { hostId: target, status: access } };
            case 'instance.mode.set': {
                if (form.mode === 'shared') {
                    requirePlatform(form.accountId === '');
                    return { ...base, type, payload: { hostId: target, mode: 'shared', exclusiveOwnerAccountId: null } };
                }
                requirePlatform(form.mode === 'exclusive' && accountCheck(form.accountId));
                return { ...base, type, payload: { hostId: target, mode: 'exclusive', exclusiveOwnerAccountId: form.accountId } };
            }
            case 'instance.member.set':
                requirePlatform(access && accountCheck(form.accountId));
                return { ...base, type, payload: { hostId: target, status: access, accountId: form.accountId } };
            case 'instance.phone-grant.set': {
                requirePlatform(access && registrationCheck(form.registrationId));
                const p = this.control.registrations(actor, true).find(p => p.registrationId === form.registrationId);
                requirePlatform(p, 'resource/not-found');
                return { ...base, type, payload: { hostId: target, status: access, accountId: p.accountId, deviceId: p.deviceId, registrationId: p.registrationId } };
            }
            default: throw new PlatformHttpError('request/invalid');
        }
    }
    async handle(req, res, path) {
        const method = req.method;
        const html = browser(path);
        const login = path === CONSOLE_ROUTES.login || path === '/api/v1/auth/login';
        const activation = path === CONSOLE_ROUTES.activate || path === '/api/v1/auth/activate';
        const reset = path === CONSOLE_ROUTES.reset || path === '/api/v1/auth/reset-password';
        if (method === 'GET' && ((html && (login || activation || reset)) || path === '/api/v1/auth/web-csrf')) {
            emptyBody(req);
            const session = cookie(req, sessionCookie);
            const csrf = session && path === '/api/v1/auth/web-csrf' ? webCsrf(session) : this.anonymousCsrf(req, res);
            if (html)
                htmlResponse(res, 200, login ? consoleLogin(csrf) : consoleCredential(csrf, activation ? 'activate' : 'reset'));
            else
                jsonResponse(res, 200, { csrf });
            return true;
        }
        if (method === 'POST' && (login || activation || reset)) {
            this.origin(req);
            const form = html ? await formBody(req) : null;
            checkCsrf(cookie(req, preauthCookie), form ? form.csrf : header(req, 'x-csrf-token'));
            if (login) {
                const input = html && form ? exact(form, { csrf: textCheck, username: textCheck, password: textCheck })
                    : exact(await jsonBody(req), { clientType: literal('web'), username: textCheck, password: textCheck });
                const authenticated = this.auth.openWeb(await this.auth.authenticate(input.username, input.password, source));
                res.setHeader('Set-Cookie', [setCookie(sessionCookie, authenticated.accessToken, 12 * 60 * 60), setCookie(preauthCookie, '', 0)]);
                if (html)
                    this.redirect(res, CONSOLE_ROUTES.home);
                else
                    jsonResponse(res, 200, authenticated.principal);
            }
            else {
                const fields = { token: textCheck, password: textCheck };
                const input = html && form ? exact(form, { csrf: textCheck, ...fields }) : exact(await jsonBody(req), fields);
                await this.auth.completeCredential(input.token, input.password, source, activation ? 'activate' : ['password-reset', 'local-recovery']);
                if (html)
                    htmlResponse(res, 200, consoleLogin(this.anonymousCsrf(req, res), activation ? 'Account activated.' : 'Password updated.'));
                else
                    jsonResponse(res, 200, { completed: true });
            }
            return true;
        }
        const accountAction = /^\/(?:api\/v1\/)?admin\/users\/(acc_[A-Za-z0-9_-]{22})\/(reinvite|reset|invitations|password-resets)$/.exec(path);
        const operationPath = /^\/(?:api\/v1\/)?(?:admin\/)?operations\/(op_[A-Za-z0-9_-]{22})$/.exec(path);
        const sessionInventoryPath = /^\/api\/v1\/admin\/instances\/(h_[0-9a-f]{32})\/unassigned-sessions$/.exec(path);
        const known = path === '/' || path === '/api/v1/me' || path === '/api/v1/me/instances' || path === '/api/v1/me/registrations'
            || path === CONSOLE_ROUTES.logout || path === '/api/v1/auth/logout' || path === CONSOLE_ROUTES.changePassword || path === '/api/v1/me/password'
            || path === CONSOLE_ROUTES.createAccount || path === '/api/v1/admin/users' || accountAction || operationPath || sessionInventoryPath
            || ['/api/v1/admin/instances', '/api/v1/admin/registrations', '/api/v1/admin/audit', '/admin/control', '/api/v1/admin/control-operations'].includes(path);
        if (!known)
            return false;
        const session = cookie(req, sessionCookie);
        if (method === 'GET' && path === '/' && (!session || !this.auth.webPrincipal(session, false))) {
            this.redirect(res, CONSOLE_ROUTES.login);
            return true;
        }
        requirePlatform(session, 'auth/invalid');
        const csrf = webCsrf(session);
        let form = null;
        if (method === 'POST') {
            this.origin(req);
            form = html ? await formBody(req) : null;
            checkCsrf(csrf, form ? form.csrf : header(req, 'x-csrf-token'));
        }
        else {
            requirePlatform(method === 'GET');
            emptyBody(req);
        }
        const actor = this.auth.webPrincipal(session);
        requirePlatform(actor, 'auth/invalid');
        const accountId = actor.account.accountId;
        const adminPath = /^\/(?:api\/v1\/)?admin\//.test(path);
        if (adminPath)
            requirePlatform(actor.account.role === 'admin', 'permission/denied');
        if (method === 'GET') {
            if (path === '/')
                this.home(res, actor, csrf);
            else if (path === '/api/v1/me')
                jsonResponse(res, 200, actor);
            else if (path === '/api/v1/admin/users')
                jsonResponse(res, 200, this.auth.listAccounts(actor));
            else if (sessionInventoryPath)
                jsonResponse(res, 200, this.control.unassignedSessions(accountId, sessionInventoryPath[1]));
            else if (path.endsWith('/instances'))
                jsonResponse(res, 200, this.control.instances(accountId, adminPath));
            else if (path.endsWith('/registrations'))
                jsonResponse(res, 200, this.control.registrations(accountId, adminPath));
            else if (path === '/api/v1/admin/audit')
                jsonResponse(res, 200, this.store.db.prepare('SELECT id,at,event,actor,subject,detail FROM platform_audit ORDER BY id DESC LIMIT 100').all());
            else if (operationPath) {
                const operation = this.control.operation(accountId, operationPath[1]);
                requirePlatform(operation, 'resource/not-found');
                if (html)
                    htmlResponse(res, 200, `<!doctype html><html lang="en"><meta charset="utf-8"><title>Control result</title><main><p><a href="/">Console</a></p><h1>Control result</h1><pre>${escape(JSON.stringify(operation, null, 2))}</pre></main></html>`);
                else
                    jsonResponse(res, 200, operation);
            }
            else
                return false;
            return true;
        }
        const input = form ?? await jsonBody(req);
        if (path === CONSOLE_ROUTES.logout || path === '/api/v1/auth/logout') {
            if (form)
                exact(form, { csrf: textCheck });
            else
                exact(input, { clientType: literal('web') });
            this.auth.logout(actor);
            res.setHeader('Set-Cookie', setCookie(sessionCookie, '', 0));
            if (html)
                this.redirect(res, CONSOLE_ROUTES.login);
            else
                jsonResponse(res, 200, { revoked: true });
            return true;
        }
        if (path === CONSOLE_ROUTES.changePassword || path === '/api/v1/me/password') {
            const fields = { currentPassword: textCheck, newPassword: textCheck };
            const payload = form ? exact(form, { csrf: textCheck, ...fields }) : exact(input, fields);
            await this.auth.changePassword(actor, payload.currentPassword, payload.newPassword, source);
            res.setHeader('Set-Cookie', setCookie(sessionCookie, '', 0));
            if (html)
                this.redirect(res, CONSOLE_ROUTES.login);
            else
                jsonResponse(res, 200, { changed: true });
            return true;
        }
        let issue;
        if (path === CONSOLE_ROUTES.createAccount || path === '/api/v1/admin/users') {
            const fields = { username: textCheck, displayName: textCheck, role: roleCheck };
            if (form) {
                const { csrf: ignored, ...rest } = exact(form, { csrf: textCheck, requestId: operationIdCheck, ...fields });
                issue = this.auth.createAccount(actor, rest);
            }
            else {
                const { operationId, ...rest } = exact(input, { operationId: operationIdCheck, ...fields });
                issue = this.auth.createAccount(actor, { requestId: operationId, ...rest });
            }
        }
        else if (accountAction) {
            const [, target, action] = accountAction;
            requirePlatform(accountCheck(target));
            const requestId = form ? exact(form, { csrf: textCheck, requestId: operationIdCheck }).requestId : exact(input, { operationId: operationIdCheck }).operationId;
            issue = action === 'reinvite' || action === 'invitations' ? this.auth.reinvite(actor, target, requestId) : this.auth.resetPassword(actor, target, requestId);
        }
        else if (path === '/admin/control' || path === '/api/v1/admin/control-operations') {
            const operation = this.store.transaction(() => {
                const current = this.auth.webPrincipal(session, false);
                requirePlatform(current?.account.role === 'admin', 'permission/denied');
                // The whole-domain consent claim needs its own copy of the consent literal; only the JSON
                // surface accepts it, the HTML form keeps its generic operation intents.
                if (!form && input.type === 'fixed-owner.claim') {
                    const claim = exact(input, { type: literal('fixed-owner.claim'), operationId: operationIdCheck,
                        expectedRevision: positiveCheck, hostId: hostIdCheck, domainId: fingerprintCheck,
                        ownerAccountId: accountCheck, consent: textCheck });
                    requirePlatform(claim.consent === wholeDomainConsent, 'request/invalid');
                    return this.control.claimFixedOwner(current.account.accountId, { hostId: claim.hostId,
                        domainId: claim.domainId, ownerAccountId: claim.ownerAccountId, operationId: claim.operationId,
                        expectedRevision: claim.expectedRevision, consent: claim.consent });
                }
                const intent = form ? this.controlIntent(form, accountId) : input;
                requirePlatform(intent && typeof intent === 'object');
                return typeof intent.type === 'string' && intent.type.startsWith('user.')
                    ? this.auth.submitUserOperation(current, intent) : this.control.submit(accountId, intent);
            });
            if (html)
                this.redirect(res, `/admin/operations/${operation.operationId}`);
            else
                jsonResponse(res, ['pending_sync', 'applying', 'submitted', 'unknown'].includes(operation.status) ? 202 : 200, operation);
            return true;
        }
        else
            return false;
        if (html)
            this.home(res, actor, csrf, issue);
        else
            jsonResponse(res, issue?.replayed ? 200 : 201, issue);
        return true;
    }
}
