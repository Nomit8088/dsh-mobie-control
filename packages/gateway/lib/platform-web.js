import { randomBytes } from 'node:crypto';
import { isPlatformSessionId, platformCanonicalJson } from '@dsh-mobile/protocol';
import { code, CONSOLE_ROUTES, consoleAccount, consoleCredential, consoleLogin, consolePersonal, consoleUsers, page, rows, time } from "./platform-console.js";
import { auditIdCheck, consoleAudit } from "./platform-console-audit.js";
import { consoleDevices, consoleInstance, consoleInstances, consoleOperation, consoleOperations, consoleOverview, consolePhone, hostPath, link, list, operationPath as consoleOperationPath, personalAccess, phoneAuthorizations, phonePath, relatedAccountAccess, section, userPath } from "./platform-console-control.js";
import { PlatformHttpError, requirePlatform, sha256 } from "./platform-common.js";
import { wholeDomainConsent } from "./platform-fixed-domain.js";
import { accountCheck, checkCsrf, cookie, emptyBody, exact, fingerprintCheck, formBody, header, hostIdCheck, htmlResponse, jsonBody, jsonResponse, literal, operationIdCheck, positiveCheck, registrationCheck, roleCheck, textCheck } from "./platform-http-wire.js";
import { PlatformVersionInventory } from "./platform-version.js";
const sessionCookie = '__Host-cetus-platform';
const preauthCookie = '__Host-cetus-csrf';
const flags = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const setCookie = (name, value, seconds) => `${name}=${value}; ${flags}; Max-Age=${seconds}`;
const webCsrf = (session) => Buffer.from(sha256(`cetus-web-csrf-v1:${session}`), 'hex').toString('base64url');
const browser = (path) => !path.startsWith('/api/');
const source = 'serve:loopback';
const state = (v) => v === 'active' || v === 'disabled';
const access = (v) => v === 'enabled' || v === 'disabled' || v === 'revoked';
const review = (v) => v === 'yes' || v === 'no';
const revision = (v) => typeof v === 'string' && Number.isSafeInteger(Number(v)) && Number(v) >= 0 && v === String(Number(v));
const positiveRevision = (v) => revision(v) && v !== '0';
const consolePages = new Set([CONSOLE_ROUTES.overview, CONSOLE_ROUTES.users, CONSOLE_ROUTES.devices,
    CONSOLE_ROUTES.instances, CONSOLE_ROUTES.operations, CONSOLE_ROUTES.audit]);
const consoleDetail = /^\/console\/(users|devices|instances|operations|audit)\/([A-Za-z0-9_-]+)$/;
export function platformWebSession(req) {
    const token = cookie(req, sessionCookie);
    return token ? { token, csrf: webCsrf(token) } : null;
}
export class PlatformWeb {
    store;
    auth;
    control;
    versions;
    constructor(store, auth, control, versions = new PlatformVersionInventory(store, control)) {
        this.store = store;
        this.auth = auth;
        this.control = control;
        this.versions = versions;
    }
    versionItems(query = {}) {
        const items = [];
        let cursor = null;
        do {
            const page = this.versions.list({ ...query, limit: 100, ...(cursor ? { cursor } : {}) });
            items.push(...page.items);
            cursor = page.nextCursor;
        } while (cursor);
        return items;
    }
    appVersions(accountId) {
        return new Map(this.versionItems({ product: 'app', accountId }).flatMap(item => item.registrationId ? [[item.registrationId, item]] : []));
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
    browserPage(context, path) {
        const { principal } = context;
        const accountId = principal.account.accountId;
        return this.store.transaction(now => {
            if (path === CONSOLE_ROUTES.me || (path === '/' && principal.account.role !== 'admin')) {
                const sessions = this.store.db.prepare(`SELECT login_session_id,client_type,device_key_fingerprint,created_at,last_active_at,
          access_expires_at,absolute_expires_at,revoked_at FROM platform_login_sessions WHERE account_id=? ORDER BY created_at DESC LIMIT 100`).all(accountId);
                const logins = section('My login sessions', list(sessions.map(session => {
                    const current = session.login_session_id === principal.loginSessionId;
                    const status = session.revoked_at !== null ? 'Revoked' : now >= session.absolute_expires_at ? 'Expired'
                        : now >= session.access_expires_at ? 'Access expired' : 'Active';
                    return rows([['Session ID', code(session.login_session_id)], ['Client', `${session.client_type}${current ? ' · current browser' : ''}`],
                        ['Status', status], ['Opened', time(session.created_at)], ['Last activity', time(session.last_active_at)], ['Access expires', time(session.access_expires_at)],
                        ['Absolute expiry', time(session.absolute_expires_at)], ...(session.device_key_fingerprint ? [['Phone fingerprint', code(session.device_key_fingerprint)]] : [])]);
                }), 'No login sessions.'));
                const instances = this.control.consoleHosts(accountId, now).map(view => ({ view, access: this.control.consoleHostAccess(accountId, view) }));
                return consolePersonal(context, logins + personalAccess(accountId, this.control.consolePhones(accountId), instances, this.appVersions(accountId)));
            }
            requirePlatform(principal.account.role === 'admin', 'permission/denied');
            const [, group, id] = consoleDetail.exec(path) ?? [];
            const operationViews = (attentionOnly = false) => this.control.consoleOperations(accountId, attentionOnly)
                .map(operation => this.control.consoleOperation(accountId, operation.operationId, now));
            if (path === CONSOLE_ROUTES.audit || group === 'audit') {
                requirePlatform(id === undefined || auditIdCheck(id), 'resource/not-found');
                return consoleAudit(context, this.store, id);
            }
            if (path === CONSOLE_ROUTES.operations)
                return consoleOperations(context, operationViews());
            if (group === 'operations') {
                requirePlatform(operationIdCheck(id), 'resource/not-found');
                const operation = this.control.consoleOperation(accountId, id, now);
                requirePlatform(operation, 'resource/not-found');
                return consoleOperation(context, operation);
            }
            const accounts = () => this.auth.listAccounts(principal);
            if (path === CONSOLE_ROUTES.users)
                return consoleUsers(context, accounts());
            const hosts = this.control.consoleHosts(accountId, now, true);
            if (path === CONSOLE_ROUTES.instances)
                return consoleInstances(context, hosts);
            const phones = this.control.consolePhones(accountId, true);
            if (path === '/' || path === CONSOLE_ROUTES.overview)
                return consoleOverview(context, hosts, phones, operationViews(true), this.versionItems());
            if (path === CONSOLE_ROUTES.devices)
                return consoleDevices(context, accounts(), hosts, phones, this.appVersions());
            if (group === 'instances') {
                const view = hosts.find(view => view.host.hostId === id);
                requirePlatform(view, 'resource/not-found');
                const report = this.versions.list({ product: 'bridge', hostId: view.host.hostId, limit: 1 }).items[0];
                return consoleInstance(context, view, hosts, accounts(), phones, this.control.consoleHostAccess(accountId, view, true), this.control.consoleMode(accountId, view.host.hostId), this.control.consoleInventory(accountId, view.host.hostId), report?.lastReportedAt ?? null);
            }
            const instanceAccess = () => hosts.map(view => ({ view, access: this.control.consoleHostAccess(accountId, view, true) }));
            if (group === 'devices') {
                const phone = phones.find(phone => phone.registrationId === id);
                requirePlatform(phone, 'resource/not-found');
                const report = this.versions.list({ product: 'app', registrationId: phone.registrationId, limit: 1 }).items[0];
                return consolePhone(context, phone, phones, accounts(), phoneAuthorizations(phone.registrationId, instanceAccess()), report);
            }
            const account = accounts().find(account => account.accountId === id);
            requirePlatform(account, 'resource/not-found');
            const memberships = instanceAccess().flatMap(({ view, access }) => {
                const members = access.members.filter(member => member.accountId === account.accountId);
                return members.length ? [{ view, access: { members, grants: [] } }] : [];
            });
            return consoleAccount(context, account, relatedAccountAccess(phones.filter(phone => phone.accountId === account.accountId), memberships));
        });
    }
    controlIntent(form, actor) {
        const { type, target, operationId } = form;
        const fields = { csrf: textCheck, type: textCheck, operationId: operationIdCheck, expectedRevision: revision };
        const baseFields = exact({ csrf: form.csrf, type, operationId, expectedRevision: form.expectedRevision }, fields);
        const base = { operationId: baseFields.operationId, expectedRevision: Number(baseFields.expectedRevision) };
        const user = { ...fields, target: accountCheck };
        const phone = { ...fields, target: registrationCheck };
        const host = { ...fields, target: hostIdCheck };
        switch (type) {
            case 'user.profile.set': {
                const { target, displayName } = exact(form, { ...user, displayName: textCheck });
                return { ...base, type, payload: { accountId: target, displayName } };
            }
            case 'user.role.set': {
                const { target, role } = exact(form, { ...user, role: roleCheck });
                return { ...base, type, payload: { accountId: target, role } };
            }
            case 'user.status.set': {
                const { target, status } = exact(form, { ...user, status: state });
                return { ...base, type, payload: { accountId: target, status } };
            }
            case 'registration.approval.set': {
                const { target, approval } = exact(form, { ...phone, approval: review });
                return { ...base, type, payload: { registrationId: target, approved: approval === 'yes' } };
            }
            case 'registration.status.set': {
                const { target, status } = exact(form, { ...phone, status: access });
                return { ...base, type, payload: { registrationId: target, status } };
            }
            case 'instance.approval.set': {
                const { target, approval } = exact(form, { ...host, approval: review });
                return { ...base, type, payload: { hostId: target, approved: approval === 'yes' } };
            }
            case 'instance.status.set': {
                const { target, status } = exact(form, { ...host, status: access });
                return { ...base, type, payload: { hostId: target, status } };
            }
            case 'instance.mode.set': {
                if (form.mode === 'shared') {
                    exact(form, { ...host, mode: literal('shared'), accountId: literal('') });
                    return { ...base, type, payload: { hostId: target, mode: 'shared', exclusiveOwnerAccountId: null } };
                }
                const { target: hostId, accountId } = exact(form, { ...host, mode: literal('exclusive'), accountId: accountCheck });
                return { ...base, type, payload: { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId } };
            }
            case 'instance.member.set': {
                const { target, accountId, status } = exact(form, { ...host, accountId: accountCheck, status: access });
                return { ...base, type, payload: { hostId: target, accountId, status } };
            }
            case 'instance.phone-grant.set': {
                const { target, registrationId, status } = exact(form, { ...host, registrationId: registrationCheck, status: access });
                const p = this.control.registrations(actor, true).find(p => p.registrationId === registrationId);
                requirePlatform(p, 'resource/not-found');
                return { ...base, type, payload: { hostId: target, status, accountId: p.accountId, deviceId: p.deviceId, registrationId } };
            }
            case 'session.owner.assign': {
                const { target, sessionId, accountId, aclRevision } = exact(form, { ...host, sessionId: isPlatformSessionId,
                    accountId: accountCheck, aclRevision: positiveRevision });
                return { ...base, type, payload: { hostId: target, sessionId, ownerAccountId: accountId, expectedAclRevision: Number(aclRevision) } };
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
        const adminPage = consolePages.has(path) || consoleDetail.test(path);
        const known = adminPage || path === CONSOLE_ROUTES.me || path === '/' || path === '/api/v1/me' || path === '/api/v1/me/instances' || path === '/api/v1/me/registrations'
            || path === CONSOLE_ROUTES.logout || path === '/api/v1/auth/logout' || path === CONSOLE_ROUTES.changePassword || path === '/api/v1/me/password'
            || path === CONSOLE_ROUTES.createAccount || path === '/api/v1/admin/users' || accountAction || operationPath || sessionInventoryPath
            || ['/api/v1/admin/instances', '/api/v1/admin/registrations', '/api/v1/admin/audit', '/admin/control', '/api/v1/admin/control-operations'].includes(path);
        if (!known)
            return false;
        const session = cookie(req, sessionCookie);
        if (method === 'GET' && (path === '/' || path === CONSOLE_ROUTES.me || adminPage)
            && (!session || !this.auth.webPrincipal(session, false))) {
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
        const context = { principal: actor, csrf };
        const adminPath = adminPage || /^\/(?:api\/v1\/)?admin\//.test(path);
        if (adminPath)
            requirePlatform(actor.account.role === 'admin', 'permission/denied');
        if (method === 'GET') {
            if (path === '/' || path === CONSOLE_ROUTES.me || adminPage)
                htmlResponse(res, 200, this.browserPage(context, path));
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
                const id = operationPath[1];
                if (html) {
                    const view = this.store.transaction(now => this.control.consoleOperation(accountId, id, now));
                    requirePlatform(view, 'resource/not-found');
                    htmlResponse(res, 200, consoleOperation(context, view));
                }
                else {
                    const operation = this.control.operation(accountId, id);
                    requirePlatform(operation, 'resource/not-found');
                    jsonResponse(res, 200, operation);
                }
            }
            else
                return false;
            return true;
        }
        const input = form ?? await jsonBody(req);
        if (form && path === CONSOLE_ROUTES.operations) {
            this.redirect(res, consoleOperationPath(exact(form, { csrf: textCheck, operationId: operationIdCheck }).operationId));
            return true;
        }
        if (form && path === CONSOLE_ROUTES.audit) {
            this.redirect(res, `${CONSOLE_ROUTES.audit}/${exact(form, { csrf: textCheck, subject: auditIdCheck }).subject}`);
            return true;
        }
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
        else if (path === CONSOLE_ROUTES.control || path === '/api/v1/admin/control-operations') {
            try {
                const operation = this.store.transaction(() => {
                    const current = this.auth.webPrincipal(session, false);
                    requirePlatform(current?.account.role === 'admin', 'permission/denied');
                    const currentAccountId = current.account.accountId;
                    if (input?.type === 'fixed-owner.claim') {
                        const shared = { type: literal('fixed-owner.claim'), operationId: operationIdCheck, domainId: fingerprintCheck,
                            consent: literal(wholeDomainConsent) };
                        if (form) {
                            const { target, accountId, expectedRevision, domainId, operationId, consent } = exact(form, {
                                ...shared, csrf: textCheck, target: hostIdCheck, accountId: accountCheck, expectedRevision: positiveRevision
                            });
                            return this.control.claimFixedOwner(currentAccountId, { hostId: target, ownerAccountId: accountId,
                                expectedRevision: Number(expectedRevision), domainId, operationId, consent });
                        }
                        const claim = exact(input, { ...shared, expectedRevision: positiveCheck, hostId: hostIdCheck, ownerAccountId: accountCheck });
                        return this.control.claimFixedOwner(currentAccountId, claim);
                    }
                    const intent = form ? this.controlIntent(form, currentAccountId) : input;
                    requirePlatform(intent && typeof intent === 'object');
                    return typeof intent.type === 'string' && intent.type.startsWith('user.')
                        ? this.auth.submitUserOperation(current, intent) : this.control.submit(currentAccountId, intent);
                });
                if (html)
                    this.redirect(res, consoleOperationPath(operation.operationId));
                else
                    jsonResponse(res, ['pending_sync', 'applying', 'submitted', 'unknown'].includes(operation.status) ? 202 : 200, operation);
            }
            catch (error) {
                if (!form || !(error instanceof PlatformHttpError) || !operationIdCheck(form.operationId) || error.status >= 500)
                    throw error;
                const { operationId, target } = form;
                const host = hostIdCheck(target);
                const firstAssignment = form.type === 'session.owner.assign';
                const reload = host ? `${hostPath(target)}${firstAssignment ? '#first-assignment' : ''}`
                    : registrationCheck(target) ? phonePath(target) : accountCheck(target) ? userPath(target) : CONSOLE_ROUTES.overview;
                this.store.transaction(now => {
                    const current = this.auth.webPrincipal(session, false);
                    requirePlatform(current?.account.role === 'admin', 'permission/denied');
                    this.store.audit(now, 'control.rejected', current.account.accountId, auditIdCheck(target) || registrationCheck(target) ? target : operationId, platformCanonicalJson({ operationId, reason: error.code }));
                });
                const reason = error.code === 'revision/conflict' ? 'The instance, account, registration or inventory revision has changed. Open the current details, review the revisions and submit again.'
                    : error.code === 'account/last-admin' ? 'The last active administrator must remain active and retain the administrator role.'
                        : error.code === 'operation/conflict' ? 'This operation ID already identifies a different request. Check the original operation before making another change.'
                            : error.code === 'instance/mode-blocked' ? 'The current instance mode or its supported capabilities block this action.'
                                : form.type === 'instance.member.set' && error.code === 'permission/denied'
                                    ? 'Membership is blocked by the current account or instance state. In exclusive mode, switch to shared mode before enabling a second member, when supported.'
                                    : 'The request was rejected. Review the current details before submitting another change.';
                htmlResponse(res, error.status, page('Control request rejected', `<p role="alert">${reason}</p>
          ${rows([['Original operation ID', code(operationId)], ['Reason', code(error.code)]])}
          <p>${link(reload, 'Open current details')} · ${link(`${CONSOLE_ROUTES.audit}/${operationId}`, 'Find audit events')}${error.code === 'operation/conflict'
                    ? ` · ${link(consoleOperationPath(operationId), 'Check the original operation ID')}` : ''}</p>`, context, CONSOLE_ROUTES.operations));
            }
            return true;
        }
        else
            return false;
        if (html)
            htmlResponse(res, 200, consoleUsers(context, this.auth.listAccounts(actor), issue));
        else
            jsonResponse(res, issue?.replayed ? 200 : 201, issue);
        return true;
    }
}
