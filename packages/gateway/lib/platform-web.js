import { createHmac, randomBytes } from 'node:crypto';
import { BOT_MIN_APP_VERSION, isBotGroupId, isBotId, isBotNodeId, isUpgradeAgentId, isUpgradeOperationId, isNasDisplayName, isNasResourceId, isPlatformSessionId, isWebhookId, parseBotAccountPermissions, parseBotAccountQuotas, parseWebhookSaveRequest, platformCanonicalJson, PLATFORM_DISPLAY_NAME_MAX_LENGTH, PLATFORM_WEB_PROFILE_PATH, PLATFORM_WEB_WEBHOOKS_PATH, } from '@dsh-mobile/protocol';
import { consoleRelationships, relationshipControlPath, relationshipsPath } from "./platform-console-relationships.js";
import { consoleAccountBots } from "./platform-console-personal-bots.js";
import { consoleBots } from "./platform-console-bots.js";
import { consoleSkills } from "./platform-console-skills.js";
import { environmentPage, renderEnvironmentPage } from "./platform-environment-web.js";
import { consoleNasDirectory } from "./platform-console-nas.js";
import { PlatformBots } from "./platform-bots.js";
import { adminBotGroupDissolvePath, consoleBotGroupDissolvePath } from "./platform-bot-groups.js";
import { PlatformNas } from "./platform-nas.js";
import { code, CONSOLE_ROUTES, consoleAccount, consoleCredential, consoleLogin, consolePersonal, consoleTable, consoleUsers, page, rows, time } from "./platform-console.js";
import { consoleWebhooks, parseWebhookForm, webhookFailure, WEBHOOK_CONSOLE_ROUTES } from "./platform-console-webhooks.js";
import { PlatformResources, resourceIdCheck } from "./platform-resources.js";
import { accountResources, resourceChanges, resourcePanel, resourceResult } from "./platform-console-resources.js";
import { auditIdCheck, consoleAudit } from "./platform-console-audit.js";
import { accountBotsTab, accountHostsTab, accountNasSection, accountPhonesTab, consoleDevices, consoleInstance, consoleInstances, consoleOperation, consoleOperations, consoleOverview, consolePhone, hostPath, link, list, operationPath as consoleOperationPath, personalAccess, phoneAuthorizations, phonePath, reviewReceipt, section, userPath } from "./platform-console-control.js";
import { ControlSyncPendingError, phoneAliasMaxLength } from "./platform-control.js";
import { PlatformHttpError, requirePlatform, sha256 } from "./platform-common.js";
import { wholeDomainConsent } from "./platform-fixed-domain.js";
import { accountCheck, checkCsrf, cookie, emptyBody, exact, exactWithOptional, fingerprintCheck, formBody, header, hostIdCheck, htmlResponse, integerCheck, jsonBody, jsonResponse, literal, operationIdCheck, positiveCheck, publicKeyCheck, registrationCheck, roleCheck, textCheck } from "./platform-http-wire.js";
import { PlatformVersionInventory } from "./platform-version.js";
import { consoleUpgrades, queryUpgrades } from "./platform-upgrades.js";
import { releaseIdIsValid } from "./platform-release-contract.js";
import { PlatformWebhook } from "./platform-webhook.js";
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
const upgradesApi = '/api/v1/admin/upgrades';
const upgradeRoute = /^\/api\/v1\/admin\/upgrades(?:\/(preflight|agents|uop_[A-Za-z0-9_-]{22})(?:\/(approve|revoke|cancel|resolve))?)?$/;
const consolePages = new Set([CONSOLE_ROUTES.overview, CONSOLE_ROUTES.trust, CONSOLE_ROUTES.upgrades, CONSOLE_ROUTES.users, CONSOLE_ROUTES.devices,
    CONSOLE_ROUTES.instances, CONSOLE_ROUTES.bots, CONSOLE_ROUTES.skills, CONSOLE_ROUTES.nas, CONSOLE_ROUTES.operations, CONSOLE_ROUTES.audit]);
const instanceDetail = /^\/console\/instances\/(h_[0-9a-f]{32})\/(?:(members|operations)|(resources)(?:\/(res_[A-Za-z0-9_-]{22}))?)$/;
const instanceMembersReceipt = /^\/console\/instances\/(h_[0-9a-f]{32})\/members\/receipt\/(op_[A-Za-z0-9_-]{22})$/;
const consoleDetail = /^\/console\/(users|devices|instances|operations|audit)\/([A-Za-z0-9_-]+)$/;
const reviewDetail = /^\/console\/(devices|instances)\/([A-Za-z0-9_-]+)\/review\/(op_[A-Za-z0-9_-]{22})$/;
const entityReceiptDetail = /^\/console\/(users|devices|instances)\/([A-Za-z0-9_-]+)\/receipt\/(op_[A-Za-z0-9_-]{22})$/;
const sectionReceiptDetail = /^\/console(?:\/(devices))?\/receipt\/(op_[A-Za-z0-9_-]{22})$/;
const nasSavedPage = /^\/console\/nas\/saved$/;
const botsRouteDetail = /^\/console\/bots(?:\/(saved|saved-first)|\/list\/(all|acc_[A-Za-z0-9_-]{22}|bn_[a-f0-9]{32})\/([1-9]\d{0,7}))?$/;
const botAccountApiPath = /^\/api\/v1\/admin\/bot-accounts\/(acc_[A-Za-z0-9_-]{22})$/;
const dshConfigApiPath = /^\/api\/v1\/admin\/bot-accounts\/(acc_[A-Za-z0-9_-]{22})\/dsh-config-policies$/;
const relationshipDetail = /^\/console\/relationships(?:\/(acc_[A-Za-z0-9_-]{22})(?:\/(saved|bot-saved|bot-saved-first|review-unchanged|op_[A-Za-z0-9_-]{22}))?)?$/;
const webhookEditPage = /^\/me\/webhooks\/(?:(new|wh_[A-Za-z0-9_-]{22})|receipt\/([1-9]\d{0,15}))$/;
const webhookApiItem = /^\/api\/v1\/me\/webhooks\/(wh_[A-Za-z0-9_-]{22})(?:\/(delete|test))?$/;
const workspaceOperations = new Set(['instance.approval.set', 'registration.approval.set', 'instance.member.set', 'instance.phone-grant.set', 'resource.grant.set']);
function parseConsoleReturnTo(value) {
    if (typeof value !== 'string' || value.length > 256)
        return null;
    const hashIdx = value.indexOf('#');
    const base = hashIdx >= 0 ? value.slice(0, hashIdx) : value;
    const hash = hashIdx >= 0 ? value.slice(hashIdx) : '';
    if (hash && !/^#[A-Za-z0-9_-]{1,64}$/.test(hash))
        return null;
    if (base === CONSOLE_ROUTES.overview
        || base === CONSOLE_ROUTES.devices
        || base === CONSOLE_ROUTES.nas
        || base === CONSOLE_ROUTES.bots
        || (base.startsWith('/console/bots/list/') && botsRouteDetail.test(base))
        || /^\/console\/users\/acc_[A-Za-z0-9_-]{22}$/.test(base)
        || /^\/console\/devices\/reg_[A-Za-z0-9_-]{22}$/.test(base)
        || /^\/console\/instances\/h_[0-9a-f]{32}(?:\/members)?$/.test(base)) {
        return { base, hash };
    }
    return null;
}
function receiptRedirectLocation(parsed, operationId) {
    const hash = parsed.hash || '#review-receipt';
    return `${parsed.base}/receipt/${operationId}${hash}`;
}
export function platformWebSession(req) {
    const token = cookie(req, sessionCookie);
    return token ? { token, csrf: webCsrf(token) } : null;
}
import { consoleTrust, trustActionBanner, trustOverviewBanner } from "./platform-console-trust.js";
import { SigningUnavailableError } from "./trust-authority.js";
export class PlatformWeb {
    overlay;
    store;
    auth;
    control;
    resources;
    nas;
    versions;
    webhooks;
    bots;
    trust;
    releases;
    upgrades;
    /** Personal library mode shows the simplified skill console. Set by the API from the Gateway switch. */
    skillLibrary = false;
    constructor(store, auth, control, versions = new PlatformVersionInventory(store, control), overlay, webhooks = new PlatformWebhook(store, control), bots = new PlatformBots(store, control), trust, releases, upgrades) {
        this.upgrades = upgrades;
        this.releases = releases;
        this.trust = trust;
        this.overlay = overlay;
        this.store = store;
        this.auth = auth;
        this.control = control;
        this.versions = versions;
        this.resources = new PlatformResources(store, control);
        this.nas = new PlatformNas(store, control);
        this.webhooks = webhooks;
        this.bots = bots;
    }
    webhookFormKey = randomBytes(32);
    webhookOptions(context, now, editId) {
        const accountId = context.principal.account.accountId;
        const list = this.webhooks.list(accountId);
        const edit = list.webhooks.find(item => item.webhookId === editId);
        requirePlatform(!editId || editId === 'new' || edit, 'resource/not-found');
        const hosts = this.control.consoleHosts(accountId, now).map(({ host, displayName }) => ({
            hostId: host.hostId, displayName, eligible: !!this.control.webhookAccountEligibility(host.hostId, accountId, now),
        }));
        // Bind both stages to the session, original selection and current grants. Never echo a credential.
        const stamp = (at, payload) => createHmac('sha256', this.webhookFormKey)
            .update(JSON.stringify([context.csrf, at, editId, hosts.map(h => [h.hostId, h.eligible]), payload])).digest('base64url');
        return { ...list, now, edit, hosts, open: !!editId, revision: this.webhooks.consoleRevision(), stamp };
    }
    renderWebhooksPage(context, editId, receipt, state) {
        return this.store.transaction(now => {
            const options = this.webhookOptions(context, now, editId);
            if (receipt) {
                const entry = this.store.db.prepare(`SELECT event,subject,detail,at FROM platform_audit WHERE id=? AND actor=?
          AND event IN ('webhook.create','webhook.update','webhook.delete','webhook.test')`)
                    .get(Number(receipt), context.principal.account.accountId);
                requirePlatform(entry && isWebhookId(entry.subject), 'resource/not-found');
                state = { receipt: { event: String(entry.event), id: entry.subject, at: Number(entry.at),
                        detail: entry.detail ? JSON.parse(String(entry.detail)) : null } };
            }
            return consoleWebhooks(context, { ...options, ...state });
        });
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
    renderAccountPage(context, targetAccountId, now, options = {}) {
        const { principal } = context;
        const actorId = principal.account.accountId;
        const directory = this.auth.listAccounts(principal);
        const account = directory.find(item => item.accountId === targetAccountId);
        requirePlatform(account, 'resource/not-found');
        const hosts = this.control.consoleHosts(actorId, now, true);
        const phones = this.control.consolePhones(actorId, true);
        const instanceAccess = hosts.map(view => ({ view, access: this.control.consoleHostAccess(actorId, view, true) }));
        const accountPhones = phones.filter(phone => phone.accountId === account.accountId);
        const botNodes = this.bots.consoleBotNodes(actorId, now);
        const nasList = this.nas.console(actorId, now);
        const accountBotView = this.bots.accountBotView(account.accountId, now);
        const relevantHosts = instanceAccess.filter(({ view, access }) => view.host.exclusiveOwnerAccountId === account.accountId
            || access.members.some(m => m.accountId === account.accountId)
            || access.grants.some(g => g.accountId === account.accountId));
        const resourcesHtml = accountNasSection(context, account, nasList, instanceAccess, phones)
            + accountResources(account.accountId, this.resources.list(actorId, { accountId: account.accountId }), new Map(hosts.map(v => [v.host.hostId, v.displayName])), true);
        return consoleAccount(context, account, {
            disabledBeforeActivation: account.status === 'disabled' && !!this.store.db.prepare('SELECT 1 FROM platform_users WHERE account_id=? AND password_hash IS NULL').get(account.accountId),
            resourcesError: options.resourcesError,
            phonesHtml: accountPhonesTab(context, account, accountPhones),
            phoneCount: accountPhones.length,
            pendingPhoneCount: accountPhones.filter(p => p.approval === 'pending' && p.status !== 'revoked').length,
            hostsHtml: accountHostsTab(context, account, instanceAccess, accountPhones),
            hostCount: relevantHosts.length,
            botsHtml: accountBotsTab(context, account, botNodes, consoleAccountBots(context, account.accountId, accountBotView, {
                account, botNodes, isAdmin: account.role === 'admin', dshGrants: this.control.botDsh.activeForConsole(account.accountId, now),
            })),
            botCount: accountBotView.used,
            resourcesHtml,
            receiptBanner: reviewReceipt(options.receipt ?? undefined, userPath(account.accountId)),
            issue: options.issue,
        });
    }
    browserPage(context, path, profileError, relationshipError, issue) {
        const { principal } = context;
        const accountId = principal.account.accountId;
        return this.store.transaction(now => {
            if (path === CONSOLE_ROUTES.me || (path === '/' && principal.account.role !== 'admin')) {
                const sessions = this.store.db.prepare(`SELECT login_session_id,client_type,device_key_fingerprint,created_at,last_active_at,
          access_expires_at,absolute_expires_at,revoked_at FROM platform_login_sessions WHERE account_id=?
          ORDER BY login_session_id=? DESC, created_at DESC, login_session_id LIMIT 101`).all(accountId, principal.loginSessionId);
                const logins = `<p class="muted">置顶当前浏览器，另列最近 100 条其他登录。访问到期后能否续期，取决于客户端和最终到期时间。</p>`
                    + consoleTable('我的登录会话', ['客户端与会话 ID', '状态', '登录时间', '最近活动', '访问到期时间', '最终到期时间'], sessions.map(session => {
                        const current = session.login_session_id === principal.loginSessionId;
                        const status = session.revoked_at !== null ? '已撤销' : now >= session.absolute_expires_at ? '已到期'
                            : now >= session.access_expires_at ? '访问已到期' : '有效';
                        return [`<strong>${current ? '当前浏览器' : session.client_type === 'web' ? '浏览器' : 'App'}</strong><small>${code(session.login_session_id)}</small>`
                                + (session.device_key_fingerprint ? `<small>手机指纹 ${code(session.device_key_fingerprint)}</small>` : ''), status, time(session.created_at),
                            time(session.last_active_at), time(session.access_expires_at), time(session.absolute_expires_at)];
                    }), '暂无登录会话。', '查找当前列表中的登录');
                const instances = this.control.consoleHosts(accountId, now).map(view => ({ view, access: this.control.consoleHostAccess(accountId, view) }));
                return consolePersonal(context, logins, personalAccess(accountId, this.control.consolePhones(accountId), instances, this.appVersions(accountId)) + accountResources(accountId, this.resources.list(accountId), new Map(instances.map(({ view }) => [view.host.hostId, view.displayName])), false), profileError);
            }
            requirePlatform(principal.account.role === 'admin', 'permission/denied');
            const instance = instanceDetail.exec(path);
            const membersReceipt = instanceMembersReceipt.exec(path);
            const review = reviewDetail.exec(path);
            const entityReceipt = entityReceiptDetail.exec(path);
            const sectionReceipt = sectionReceiptDetail.exec(path);
            const botsMatch = botsRouteDetail.exec(path);
            const receiptOpId = review?.[3] ?? entityReceipt?.[3] ?? membersReceipt?.[2] ?? sectionReceipt?.[2];
            const receipt = receiptOpId ? this.control.consoleOperation(accountId, receiptOpId, now) : undefined;
            if (review) {
                const op = receipt?.operation;
                requirePlatform(op && (op.type === 'instance.approval.set' && review[1] === 'instances' && op.payload.hostId === review[2]
                    || op.type === 'registration.approval.set' && review[1] === 'devices' && op.payload.registrationId === review[2]), 'resource/not-found');
            }
            else if (receiptOpId) {
                requirePlatform(receipt, 'resource/not-found');
            }
            const [, group, id] = review
                ?? entityReceipt
                ?? (membersReceipt ? ['', 'instances', membersReceipt[1]] : null)
                ?? (instance ? ['', 'instances', instance[1]] : null)
                ?? consoleDetail.exec(path)
                ?? [];
            const operationViews = (attentionOnly = false) => this.control.consoleOperations(accountId, attentionOnly)
                .map(operation => this.control.consoleOperation(accountId, operation.operationId, now));
            const accounts = () => this.auth.listAccounts(principal);
            if (path === CONSOLE_ROUTES.audit || group === 'audit') {
                requirePlatform(id === undefined || auditIdCheck(id), 'resource/not-found');
                const hosts = this.control.consoleHosts(accountId, now, true);
                const phones = this.control.consolePhones(accountId, true);
                const nas = this.nas.console(accountId, now);
                return consoleAudit(context, this.store, id, { accounts: accounts(), hosts, phones, nas, nodes: this.bots.consoleBotNodes(accountId, now) });
            }
            if (path === CONSOLE_ROUTES.operations)
                return consoleOperations(context, operationViews(), resourceChanges(this.resources.operations(accountId), this.resources.list(accountId), accounts()));
            if (group === 'operations') {
                requirePlatform(operationIdCheck(id), 'resource/not-found');
                const resourceOp = this.resources.operation(accountId, id);
                if (resourceOp)
                    return resourceResult(context, resourceOp);
                const operation = this.control.consoleOperation(accountId, id, now);
                requirePlatform(operation, 'resource/not-found');
                return consoleOperation(context, operation);
            }
            const hosts = this.control.consoleHosts(accountId, now, true);
            const phones = this.control.consolePhones(accountId, true);
            // An operation may be readable in the ledger without belonging to this detail page.
            if (entityReceipt || membersReceipt || sectionReceipt) {
                const op = receipt?.operation;
                requirePlatform(op && op.operationId === receiptOpId, 'resource/not-found');
                const payload = op.payload;
                const registration = 'registrationId' in payload ? payload.registrationId : undefined;
                if (group === 'instances') {
                    if ('hostId' in payload)
                        requirePlatform(payload.hostId === id, 'resource/not-found');
                    else {
                        const owner = phones.find(p => p.registrationId === registration)?.accountId;
                        const host = hosts.find(view => view.host.hostId === id);
                        requirePlatform(op.type === 'registration.approval.set' && owner && host && this.control.consoleHostAccess(accountId, host, true)
                            .members.some(member => member.accountId === owner), 'resource/not-found');
                    }
                }
                if (group === 'devices')
                    requirePlatform(registration === id, 'resource/not-found');
                if (group === 'users')
                    requirePlatform('accountId' in payload ? payload.accountId === id
                        : registration ? phones.some(p => p.registrationId === registration && p.accountId === id)
                            : 'exclusiveOwnerAccountId' in payload && payload.exclusiveOwnerAccountId === id, 'resource/not-found');
                if (sectionReceipt?.[1] === 'devices')
                    requirePlatform(registration, 'resource/not-found');
            }
            if (path === CONSOLE_ROUTES.users) {
                const directory = accounts();
                const stats = new Map(directory.map(acc => [acc.accountId, {
                        phones: phones.filter(p => p.accountId === acc.accountId && p.status !== 'revoked').length,
                        hosts: hosts.filter(({ host }) => host.exclusiveOwnerAccountId === acc.accountId).length,
                        bots: this.bots.accountBotSummary(acc.accountId, now).used,
                    }]));
                return consoleUsers(context, directory, issue, stats);
            }
            if (path === CONSOLE_ROUTES.bots || botsMatch) {
                const directory = accounts();
                const botNodes = this.bots.consoleBotNodes(accountId, now);
                const accountSummaries = directory.map(account => ({
                    account,
                    view: this.bots.accountBotSummary(account.accountId, now),
                }));
                const scope = botsMatch?.[2];
                const userBots = this.bots.userBotPage(accountId, Number(botsMatch?.[3] ?? 1), scope === 'all' ? undefined : scope);
                const savedTag = botsMatch?.[1];
                const savedNotice = savedTag === 'saved-first' ? 'saved-first' : savedTag === 'saved' ? 'saved' : undefined;
                return consoleBots(context, botNodes, accountSummaries, userBots, {
                    sharedGroups: this.bots.groups.adminGroups(),
                    savedNotice,
                    errorMessage: relationshipError?.message,
                });
            }
            if (path === CONSOLE_ROUTES.nas || nasSavedPage.test(path)) {
                const hostViews = hosts.map(view => ({ view, access: this.control.consoleHostAccess(accountId, view, true) }));
                const banner = relationshipError
                    ? { kind: 'error', message: relationshipError.message, node: relationshipError.node }
                    : nasSavedPage.test(path) ? { kind: 'notice', message: 'NAS 共享目录设置已保存。' } : undefined;
                return consoleNasDirectory(context, this.nas.console(accountId, now), hostViews, accounts(), phones, banner);
            }
            if (path === CONSOLE_ROUTES.instances) {
                const accessByHost = new Map(hosts.map(view => [view.host.hostId, this.control.consoleHostAccess(accountId, view, true)]));
                return consoleInstances(context, hosts, accounts(), accessByHost);
            }
            const botSummaries = (directory) => new Map(directory.map(account => {
                const { policy, used } = this.bots.accountBotSummary(account.accountId, now);
                return [account.accountId, policy ? { enabled: policy.status === 'enabled', canCreate: policy.canCreate, used,
                        limit: policy.limit, nodeId: policy.nodeId, modelCount: policy.allowedModels.length } : null];
            }));
            const focus = relationshipDetail.exec(path);
            if (focus) {
                const directory = accounts();
                requirePlatform(!focus[1] || directory.some(account => account.accountId === focus[1]), 'resource/not-found');
                const tagOrId = focus[2];
                const operation = operationIdCheck(tagOrId) ? this.control.consoleOperation(accountId, tagOrId, now) ?? undefined : undefined;
                const resourceOp = operationIdCheck(tagOrId) && !operation ? this.resources.operation(accountId, tagOrId) : undefined;
                if (operationIdCheck(tagOrId)) {
                    const op = operation?.operation;
                    if (op) {
                        const { payload } = op;
                        requirePlatform(workspaceOperations.has(op.type) && (op.type === 'instance.approval.set'
                            || ('accountId' in payload && payload.accountId === focus[1])
                            || ('registrationId' in payload && phones.some(p => p.registrationId === payload.registrationId && p.accountId === focus[1]))), 'resource/not-found');
                    }
                    else
                        requirePlatform(resourceOp && resourceOp.accountId === focus[1], 'resource/not-found');
                }
                return consoleRelationships(context, directory, hosts.map(view => ({ view, access: this.control.consoleHostAccess(accountId, view, true),
                    settled: this.control.consoleHostSettled(view.host) })), phones, this.resources.list(accountId), this.nas.console(accountId, now), { accountId: focus[1], review: operation, saved: tagOrId === 'saved', botSaved: tagOrId === 'bot-saved' || tagOrId === 'bot-saved-first',
                    firstBotGrant: tagOrId === 'bot-saved-first', unchangedReview: tagOrId === 'review-unchanged',
                    resourceOperation: resourceOp ?? undefined, error: relationshipError }, this.bots.consoleBotNodes(accountId, now), botSummaries(directory));
            }
            // Admin root `/` now lands directly on the Actionable Overview Workbench.
            if (path === '/' || path === CONSOLE_ROUTES.overview || (sectionReceipt && !sectionReceipt[1])) {
                const directory = accounts();
                const resources = this.resources.list(accountId);
                const offline = resources.filter(r => r.status === 'offline').map(r => `${link(`${hostPath(r.hostId)}/resources/${r.resourceId}`, r.displayName)} · ${code(r.hostId)} · ${code(r.resourceId)} · 离线 · 最近上报 ${time(r.lastReportedAt)}`);
                const attention = offline.length || this.resources.operations(accountId).length
                    ? section('需要关注', list(offline, '暂无离线资源。'))
                        + section('最近资源访问变更', resourceChanges(this.resources.operations(accountId).slice(0, 3), resources, directory))
                    : '';
                return consoleOverview(context, hosts, phones, operationViews(true), this.versionItems(), attention, this.bots.consoleBotNodes(accountId, now), this.trust ? trustOverviewBanner(this.trust.status()) : '', directory, receipt ?? undefined, hosts.map(view => ({ view, access: this.control.consoleHostAccess(accountId, view, true) })), operationViews().slice(0, 3), botSummaries(directory));
            }
            if (path === CONSOLE_ROUTES.devices || sectionReceipt?.[1] === 'devices') {
                return consoleDevices(context, accounts(), hosts, phones, this.appVersions(), receipt ?? undefined);
            }
            if (group === 'instances') {
                const view = hosts.find(view => view.host.hostId === id);
                requirePlatform(view, 'resource/not-found');
                const report = this.versions.list({ product: 'bridge', hostId: view.host.hostId, limit: 1 }).items[0];
                const tab = membersReceipt || instance?.[2] === 'members' ? 'members' : instance?.[2] === 'operations' ? 'operations' : instance?.[3] ? 'resources' : 'overview';
                const access = this.control.consoleHostAccess(accountId, view, true);
                let content = '';
                if (tab === 'resources' || tab === 'operations') {
                    const resources = this.resources.list(accountId, { hostId: view.host.hostId });
                    const changes = this.resources.operations(accountId, { hostId: view.host.hostId });
                    const selected = resources.find(r => r.resourceId === instance?.[4]);
                    requirePlatform(!instance?.[4] || selected, 'resource/not-found');
                    content = tab === 'resources' ? resourcePanel(context, view.host.hostId, view.displayName, resources, changes, accounts(), access, selected, this.resources.emptyReportTime(accountId, view.host.hostId))
                        : section('资源访问变更', resourceChanges(changes, resources, accounts()));
                }
                const operations = tab === 'operations' ? operationViews().filter(v => v.deliveries.some(d => d.hostId === id)
                    || (v.operation && 'hostId' in v.operation.payload && v.operation.payload.hostId === id)) : [];
                return consoleInstance(context, view, hosts, accounts(), phones, access, this.control.consoleMode(accountId, view.host.hostId), this.control.consoleInventory(accountId, view.host.hostId), report?.lastReportedAt ?? null, tab, content, operations, receipt ?? undefined);
            }
            const instanceAccess = () => hosts.map(view => ({ view, access: this.control.consoleHostAccess(accountId, view, true) }));
            if (group === 'devices') {
                const phone = phones.find(phone => phone.registrationId === id);
                requirePlatform(phone, 'resource/not-found');
                const report = this.versions.list({ product: 'app', registrationId: phone.registrationId, limit: 1 }).items[0];
                return consolePhone(context, phone, phones, accounts(), phoneAuthorizations(phone.registrationId, instanceAccess()), report, receipt ?? undefined);
            }
            return this.renderAccountPage(context, id, now, { receipt, resourcesError: relationshipError?.message });
        });
    }
    saveNas(form, session) {
        const returnTo = form.returnTo !== undefined ? parseConsoleReturnTo(form.returnTo) : null;
        if (form.returnTo !== undefined) {
            requirePlatform(returnTo, 'request/invalid');
            delete form.returnTo;
        }
        const fields = { csrf: textCheck, workspaceAccount: accountCheck, resourceId: isNasResourceId };
        const resolveReturn = (fallback, tag) => {
            if (!returnTo)
                return fallback;
            if (tag && returnTo.base === CONSOLE_ROUTES.overview && isBotNodeId(form.nodeId))
                return `${CONSOLE_ROUTES.bots}/${tag}#node-${form.nodeId}`;
            if (returnTo.base === CONSOLE_ROUTES.nas)
                return `${CONSOLE_ROUTES.nas}/saved${returnTo.hash}`;
            if (returnTo.base === userPath(form.workspaceAccount) && returnTo.hash === '#tab-resources')
                return `${returnTo.base}#nas-saved`;
            if (returnTo.base === CONSOLE_ROUTES.bots || returnTo.base.startsWith(`${CONSOLE_ROUTES.bots}/`)) {
                return returnTo.base === CONSOLE_ROUTES.bots ? `${returnTo.base}/${tag ?? 'saved'}${returnTo.hash}` : `${returnTo.base}${returnTo.hash}`;
            }
            return `${returnTo.base}${returnTo.hash}`;
        };
        return this.store.transaction(() => {
            const current = this.auth.webPrincipal(session, false);
            requirePlatform(current?.account.role === 'admin', 'permission/denied');
            const accountId = current.account.accountId;
            requirePlatform(this.auth.listAccounts(current).some(account => account.accountId === form.workspaceAccount), 'resource/not-found');
            switch (form.type) {
                case 'nas.create': {
                    const input = exact(form, { ...fields, type: literal('nas.create'), displayName: isNasDisplayName });
                    this.nas.create(accountId, input.resourceId, input.displayName);
                    return resolveReturn(`${relationshipsPath}/${input.workspaceAccount}/saved#${input.resourceId}`);
                }
                case 'nas.path.set': {
                    const input = exact(form, { ...fields, type: literal('nas.path.set'), hostId: hostIdCheck, enabled: review, expectedRevision: revision });
                    this.nas.setPath(accountId, input.resourceId, input.hostId, input.enabled === 'yes', Number(input.expectedRevision));
                    return resolveReturn(`${relationshipsPath}/${input.workspaceAccount}/saved#${input.resourceId}`);
                }
                case 'nas.grant.set': {
                    const input = exact(form, { ...fields, type: literal('nas.grant.set'), accountId: accountCheck, granted: review, expectedRevision: revision });
                    this.nas.setGrant(accountId, input.resourceId, input.accountId, input.granted === 'yes', Number(input.expectedRevision));
                    return resolveReturn(`${relationshipsPath}/${input.workspaceAccount}/saved#${input.resourceId}`);
                }
                case 'bot.node.approval.set': {
                    const input = exact(form, {
                        csrf: textCheck, workspaceAccount: accountCheck, type: literal('bot.node.approval.set'),
                        nodeId: isBotNodeId, approval: review, expectedRevision: revision, operationId: operationIdCheck,
                    });
                    this.bots.approveNode(accountId, {
                        operationId: input.operationId, nodeId: input.nodeId,
                        approved: input.approval === 'yes', expectedRevision: Number(input.expectedRevision),
                    });
                    return resolveReturn(`${relationshipsPath}/${input.workspaceAccount}/bot-saved#${input.nodeId}`, 'saved');
                }
                case 'bot.node.status.set': {
                    const input = exactWithOptional(form, {
                        csrf: textCheck, workspaceAccount: accountCheck, type: literal('bot.node.status.set'),
                        nodeId: isBotNodeId, status: access, expectedRevision: revision, operationId: operationIdCheck,
                    }, { confirmNodeId: isBotNodeId });
                    requirePlatform(input.status === 'revoked' ? input.confirmNodeId === input.nodeId : input.confirmNodeId === undefined);
                    this.bots.setNodeStatus(accountId, {
                        operationId: input.operationId, nodeId: input.nodeId,
                        status: input.status, expectedRevision: Number(input.expectedRevision),
                    });
                    return resolveReturn(`${relationshipsPath}/${input.workspaceAccount}/bot-saved#${input.nodeId}`, 'saved');
                }
                default: throw new PlatformHttpError('request/invalid');
            }
        });
    }
    parseAccountBotPolicyForm(form) {
        const fixed = Object.create(null);
        const allowedModels = [];
        const seenModels = new Set();
        for (const [key, value] of Object.entries(form)) {
            if (/^model\d+(?:x\d+)?$/.test(key)) {
                const trimmed = value.trim();
                requirePlatform(trimmed.length > 0 && trimmed.length <= 128);
                if (!seenModels.has(trimmed)) {
                    seenModels.add(trimmed);
                    allowedModels.push(trimmed);
                }
            }
            else {
                fixed[key] = value;
            }
        }
        const policyStatus = (v) => v === 'enabled' || v === 'disabled';
        const fields = exactWithOptional(fixed, {
            csrf: textCheck,
            type: literal('policy'),
            nodeId: isBotNodeId,
            status: policyStatus,
            canCreate: review,
            limit: positiveRevision,
            expectedRevision: revision,
            defaultModel: textCheck,
            maxDailyTokens: positiveRevision,
            maxDailyTurns: positiveRevision,
            maxDailySearches: revision,
            maxDailyBrowserPages: revision,
            maxBrowserMinutesPerTurn: positiveRevision,
            maxActiveSchedules: revision,
            minScheduleIntervalSec: positiveRevision,
        }, {
            permSearch: literal('yes'),
            permBrowser: literal('yes'),
            permSchedules: literal('yes'),
            permConnectors: literal('yes'),
            permComputer: literal('yes'),
            permEnterpriseConnectors: literal('yes'),
            permIntranetConnectors: literal('yes'),
            permDshDispatch: literal('yes'),
            permMultiUserGroups: literal('yes'),
            returnTo: textCheck,
        });
        const returnTo = fields.returnTo !== undefined ? parseConsoleReturnTo(fields.returnTo) : null;
        if (fields.returnTo !== undefined)
            requirePlatform(returnTo, 'request/invalid');
        const rawDefault = fields.defaultModel.trim();
        const defaultModel = rawDefault === '' ? null : rawDefault;
        return {
            returnTo,
            input: {
                nodeId: fields.nodeId,
                status: fields.status,
                canCreate: fields.canCreate === 'yes',
                limit: Number(fields.limit),
                permissions: {
                    search: fields.permSearch === 'yes',
                    browser: fields.permBrowser === 'yes',
                    schedules: fields.permSchedules === 'yes',
                    connectors: fields.permConnectors === 'yes',
                    ...(fields.permComputer === 'yes' ? { computer: true } : {}),
                    ...(fields.permEnterpriseConnectors === 'yes' ? { enterpriseConnectors: true } : {}),
                    ...(fields.permIntranetConnectors === 'yes' ? { intranetConnectors: true } : {}),
                    ...(fields.permDshDispatch === 'yes' ? { dshDispatch: true } : {}),
                    ...(fields.permMultiUserGroups === 'yes' ? { multiUserGroups: true } : {}),
                },
                allowedModels,
                defaultModel,
                quotas: {
                    maxDailyTokens: Number(fields.maxDailyTokens),
                    maxDailyTurns: Number(fields.maxDailyTurns),
                    maxDailySearches: Number(fields.maxDailySearches),
                    maxDailyBrowserPages: Number(fields.maxDailyBrowserPages),
                    maxBrowserMinutesPerTurn: Number(fields.maxBrowserMinutesPerTurn),
                    maxActiveSchedules: Number(fields.maxActiveSchedules),
                    minScheduleIntervalSec: Number(fields.minScheduleIntervalSec),
                },
                expectedRevision: Number(fields.expectedRevision),
            },
        };
    }
    parseAccountBotPolicyJson(body) {
        const policyStatus = (v) => v === 'enabled' || v === 'disabled';
        const boolCheck = (v) => typeof v === 'boolean';
        const modelsCheck = (v) => Array.isArray(v) && v.every(item => typeof item === 'string' && item.length > 0 && item.length <= 128);
        const defaultModelCheck = (v) => v === null || (typeof v === 'string' && v.length > 0 && v.length <= 128);
        const permsCheck = (v) => parseBotAccountPermissions(v) !== null;
        const quotasCheck = (v) => parseBotAccountQuotas(v) !== null;
        return exact(body, {
            nodeId: isBotNodeId,
            status: policyStatus,
            canCreate: boolCheck,
            limit: positiveCheck,
            permissions: permsCheck,
            allowedModels: modelsCheck,
            defaultModel: defaultModelCheck,
            quotas: quotasCheck,
            expectedRevision: integerCheck,
        });
    }
    submitBotAdminOperation(actorId, body) {
        requirePlatform(body !== null && typeof body === 'object' && !Array.isArray(body));
        const type = body.type;
        const boolCheck = (v) => typeof v === 'boolean';
        switch (type) {
            case 'bot.node.approval.set': {
                const input = exact(body, {
                    type: literal('bot.node.approval.set'), operationId: operationIdCheck, nodeId: isBotNodeId,
                    approved: boolCheck, expectedRevision: integerCheck,
                });
                return { status: 202, body: { operation: this.bots.approveNode(actorId, input) } };
            }
            case 'bot.node.status.set': {
                const input = exact(body, {
                    type: literal('bot.node.status.set'), operationId: operationIdCheck, nodeId: isBotNodeId,
                    status: access, expectedRevision: integerCheck,
                });
                return { status: 202, body: { operation: this.bots.setNodeStatus(actorId, input) } };
            }
            case 'bot.node.key.rotate': {
                const input = exact(body, {
                    type: literal('bot.node.key.rotate'), operationId: operationIdCheck, nodeId: isBotNodeId,
                    publicKey: publicKeyCheck, expectedRevision: integerCheck,
                });
                return { status: 202, body: { operation: this.bots.rotateNodeKey(actorId, input) } };
            }
            case 'bot.node.alias.set': {
                const input = exact(body, {
                    type: literal('bot.node.alias.set'), nodeId: isBotNodeId, alias: textCheck,
                });
                this.bots.setNodeAlias(actorId, input.nodeId, input.alias);
                return { status: 200, body: { updated: true } };
            }
            default:
                throw new PlatformHttpError('request/invalid');
        }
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
                const { target, approval } = exactWithOptional(form, { ...phone, approval: review }, { verifiedFingerprint: fingerprintCheck });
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
    /**
     * Trust operator actions. Each calls the same TrustAuthority method as the planner
     * timer; emergency revocation additionally re-verifies the admin password.
     */
    async trustAction(res, context, actor, form, session) {
        const trust = this.trust;
        const who = `account:${actor.account.accountId}`;
        const done = (result) => {
            if (result.changed)
                this.webhooks.notifyTrustHealth(result.previousLevel, result.status);
            htmlResponse(res, 200, consoleTrust(context, result.status, trustActionBanner(result.status, form)));
        };
        try {
            this.store.rate(`trust:console:${actor.account.accountId}`, 10, 60_000);
            if (form.action === 'resign') {
                exact(form, { csrf: textCheck, action: literal('resign') });
                done(trust.resignNow(who));
            }
            else if (form.action === 'run') {
                exact(form, { csrf: textCheck, action: literal('run') });
                done(trust.run(who));
            }
            else if (form.action === 'rotate') {
                const fields = exact(form, { csrf: textCheck, action: literal('rotate'), domain: (v) => v === 'dsh' || v === 'bot', confirm: literal('yes') });
                done(trust.rotateNow(fields.domain, who));
            }
            else {
                const fields = exact(form, { csrf: textCheck, action: literal('revoke'), kid: (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v),
                    kidPrefix: textCheck, reason: textCheck, password: textCheck });
                requirePlatform(fields.kidPrefix === fields.kid.slice(0, 12) && fields.reason.trim() && fields.reason.length <= 200, 'request/invalid');
                await this.auth.confirmPassword(actor, fields.password, source);
                const current = this.auth.webPrincipal(session, false);
                requirePlatform(current?.account.role === 'admin' && current.account.accountId === actor.account.accountId, 'permission/denied');
                done(trust.revoke(fields.kid, fields.reason, who));
            }
        }
        catch (error) {
            if (!(error instanceof PlatformHttpError) || error.code === 'permission/denied' || error.status >= 500 && !(error instanceof SigningUnavailableError))
                throw error;
            if (this.auth.webPrincipal(session, false)?.account.role !== 'admin')
                throw new PlatformHttpError('permission/denied');
            const message = error.code === 'auth/invalid' ? '管理员密码不正确。' : error.code === 'operation/conflict' ? '已有待生效的密钥或该密钥已撤销。'
                : error.code === 'rate/limited' ? '操作过于频繁，请稍后再试。' : error instanceof SigningUnavailableError ? `签名不可用：${error.reason}` : '请核对输入后重试。';
            htmlResponse(res, error.status, consoleTrust(context, trust.status(), { kind: 'error', message }));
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
                    htmlResponse(res, 200, consoleLogin(this.anonymousCsrf(req, res), activation ? '账号已激活。' : '密码已更新。'));
                else
                    jsonResponse(res, 200, { completed: true });
            }
            return true;
        }
        const accountAction = /^\/(?:api\/v1\/)?admin\/users\/(acc_[A-Za-z0-9_-]{22})\/(reinvite|reset|invitations|password-resets)$/.exec(path);
        const personalBotAction = method === 'POST' ? /^\/admin\/users\/(acc_[A-Za-z0-9_-]{22})\/personal-bots$/.exec(path) : null;
        const botAccountApi = botAccountApiPath.exec(path);
        const botReviewApi = /^\/api\/v1\/admin\/bot-nodes\/(bn_[0-9a-f]{32})\/review$/.exec(path);
        if (botReviewApi) {
            requirePlatform(header(req, 'authorization') === undefined, 'permission/denied');
            if (header(req, 'origin') !== undefined)
                this.origin(req);
        }
        const dshConfigApi = dshConfigApiPath.exec(path);
        const operationPath = /^\/(?:api\/v1\/)?(?:admin\/)?operations\/(op_[A-Za-z0-9_-]{22})$/.exec(path);
        const receiptPath = method === 'GET' && /^\/api\/v1\/admin\/operations\/(op_[A-Za-z0-9_-]{22})\/receipt$/.exec(path);
        const sessionInventoryPath = /^\/api\/v1\/admin\/instances\/(h_[0-9a-f]{32})\/unassigned-sessions$/.exec(path);
        const webhookEdit = webhookEditPage.exec(path);
        const webhookApi = webhookApiItem.exec(path);
        const webhookPage = path === WEBHOOK_CONSOLE_ROUTES.list || webhookEdit !== null;
        const webhookFormAction = path === WEBHOOK_CONSOLE_ROUTES.save || path === WEBHOOK_CONSOLE_ROUTES.delete || path === WEBHOOK_CONSOLE_ROUTES.test;
        const adminPage = consolePages.has(path) || consoleDetail.test(path) || instanceDetail.test(path)
            || instanceMembersReceipt.test(path) || reviewDetail.test(path) || entityReceiptDetail.test(path)
            || sectionReceiptDetail.test(path) || nasSavedPage.test(path) || botsRouteDetail.test(path)
            || relationshipDetail.test(path);
        const groupDissolve = path === adminBotGroupDissolvePath || path === consoleBotGroupDissolvePath;
        const route = upgradeRoute.exec(path);
        const upgrades = path === CONSOLE_ROUTES.upgrades || route !== null;
        if (path === CONSOLE_ROUTES.upgrades && method !== 'GET')
            return false;
        if (upgrades)
            requirePlatform(header(req, 'authorization') === undefined, 'permission/denied');
        const known = upgrades || path === environmentPage || adminPage || groupDissolve || webhookPage || webhookFormAction || path === PLATFORM_WEB_WEBHOOKS_PATH || webhookApi !== null
            || path === CONSOLE_ROUTES.me || path === '/' || path === '/api/v1/me' || path === '/api/v1/me/instances' || path === '/api/v1/me/registrations'
            || path === CONSOLE_ROUTES.logout || path === '/api/v1/auth/logout' || path === CONSOLE_ROUTES.changePassword || path === '/api/v1/me/password'
            || path === CONSOLE_ROUTES.changeProfile || path === PLATFORM_WEB_PROFILE_PATH
            || path === CONSOLE_ROUTES.createAccount || path === '/api/v1/admin/users' || accountAction || personalBotAction || botAccountApi || operationPath || sessionInventoryPath
            || dshConfigApi || botReviewApi || receiptPath || path === CONSOLE_ROUTES.trustAction
            || ['/api/v1/admin/instances', '/api/v1/admin/registrations', '/api/v1/admin/bot-nodes', '/api/v1/admin/bot-operations', '/api/v1/admin/audit', '/admin/control', '/api/v1/admin/control-operations', relationshipControlPath].includes(path);
        if (!known)
            return false;
        const session = cookie(req, sessionCookie);
        if (method === 'GET' && (path === '/' || path === CONSOLE_ROUTES.me || path === environmentPage || webhookPage || adminPage)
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
        const adminPath = adminPage || groupDissolve || /^\/(?:api\/v1\/)?admin\//.test(path);
        if (adminPath)
            requirePlatform(actor.account.role === 'admin', 'permission/denied');
        if (botReviewApi) {
            const nodeId = botReviewApi[1];
            const input = method === 'POST' ? await jsonBody(req) : undefined;
            const result = this.store.transaction(now => {
                const current = this.auth.webPrincipal(session, false);
                requirePlatform(current?.account.accountId === accountId && current.account.role === 'admin', 'permission/denied');
                return method === 'POST' ? this.bots.setReview(accountId, nodeId, input) : this.bots.reviewDetails(accountId, nodeId, now);
            });
            jsonResponse(res, 200, result);
            return true;
        }
        if (route && (method === 'POST' || route[1])) {
            const ledger = this.upgrades;
            requirePlatform(ledger, 'resource/not-found');
            const [, item, action] = route;
            if (method === 'GET') {
                requirePlatform(!action && (item === 'agents' || isUpgradeOperationId(item)), 'resource/not-found');
                if (item === 'agents')
                    jsonResponse(res, 200, ledger.snapshot().agents);
                else {
                    const operation = ledger.detail(item);
                    const node = this.versions.list({ product: 'bot-runtime', nodeId: operation.targetId }).items[0] ?? null;
                    jsonResponse(res, 200, { ...operation, node });
                }
                return true;
            }
            const body = await jsonBody(req);
            const target = { targetProduct: literal('bot-runtime'), targetId: isBotNodeId, releaseId: releaseIdIsValid };
            const execute = async () => {
                if (!item) {
                    const { password, ...input } = exact(body, { ...target, operationId: isUpgradeOperationId, confirmationDigest: fingerprintCheck, password: textCheck });
                    await this.auth.confirmPassword(actor, password, source);
                    return () => ledger.confirm(accountId, input);
                }
                if (item === 'preflight' && !action) {
                    const input = exact(body, target);
                    return () => ledger.preflight(accountId, input);
                }
                if (item === 'agents' && (action === 'approve' || action === 'revoke')) {
                    const { password, ...input } = exact(body, { agentId: isUpgradeAgentId, nodeId: isBotNodeId, fingerprint: fingerprintCheck, password: textCheck });
                    await this.auth.confirmPassword(actor, password, source);
                    return () => ledger[action](accountId, input);
                }
                requirePlatform(isUpgradeOperationId(item), 'resource/not-found');
                if (action === 'cancel') {
                    exact(body, {});
                    return () => ledger.cancel(accountId, { operationId: item });
                }
                requirePlatform(action === 'resolve', 'resource/not-found');
                const { password, ...input } = exact(body, { observedVersion: textCheck, observedReference: textCheck,
                    evidenceDigest: fingerprintCheck, note: textCheck, password: textCheck });
                requirePlatform(input.note.trim().length > 0 && input.note.length <= 512 && /^sha256:[0-9a-f]{64}$/.test(input.observedReference));
                await this.auth.confirmPassword(actor, password, source);
                return () => ledger.resolve(accountId, { operationId: item, ...input });
            };
            const apply = await execute();
            const result = this.store.transaction(() => {
                const current = this.auth.webPrincipal(session, false);
                requirePlatform(current?.account.accountId === accountId && current.account.role === 'admin', 'permission/denied');
                return apply();
            });
            jsonResponse(res, 200, result);
            return true;
        }
        if (method === 'GET') {
            if (path === environmentPage)
                renderEnvironmentPage(res, context);
            else if (webhookPage)
                htmlResponse(res, 200, this.renderWebhooksPage(context, webhookEdit?.[1], webhookEdit?.[2]));
            else if (path === PLATFORM_WEB_WEBHOOKS_PATH)
                jsonResponse(res, 200, this.webhooks.list(accountId));
            else if (path === CONSOLE_ROUTES.skills) {
                const names = this.skillLibrary ? this.store.transaction(now => Object.fromEntries(this.control.consoleHosts(accountId, now).map(view => [view.host.hostId, view.displayName]))) : undefined;
                htmlResponse(res, 200, consoleSkills(context, this.skillLibrary, names));
            }
            else if (upgrades) {
                const snapshot = queryUpgrades(this.versionItems(), this.releases, this.trust?.status(), this.store.trustedNow(), this.upgrades?.snapshot());
                if (path === upgradesApi)
                    jsonResponse(res, 200, snapshot);
                else
                    htmlResponse(res, 200, consoleUpgrades(context, snapshot));
            }
            else if (path === CONSOLE_ROUTES.trust) {
                requirePlatform(this.trust, 'resource/not-found');
                htmlResponse(res, 200, consoleTrust(context, this.trust.status()));
            }
            else if (path === '/' || path === CONSOLE_ROUTES.me || adminPage)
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
            else if (path === '/api/v1/admin/bot-nodes')
                jsonResponse(res, 200, this.store.transaction(now => this.bots.consoleBotNodes(accountId, now)));
            else if (dshConfigApi) {
                const targetId = dshConfigApi[1];
                requirePlatform(this.auth.listAccounts(actor).some(acc => acc.accountId === targetId), 'resource/not-found');
                jsonResponse(res, 200, this.store.transaction(now => ({ grants: this.control.botDsh.activeForConsole(targetId, now) })));
            }
            else if (botAccountApi) {
                const targetId = botAccountApi[1];
                requirePlatform(this.auth.listAccounts(actor).some(acc => acc.accountId === targetId), 'resource/not-found');
                jsonResponse(res, 200, this.store.transaction(now => this.bots.accountBotView(targetId, now)));
            }
            else if (path === '/api/v1/admin/audit')
                jsonResponse(res, 200, this.store.db.prepare('SELECT id,at,event,actor,subject,detail FROM platform_audit ORDER BY id DESC LIMIT 100').all());
            else if (receiptPath) {
                const id = receiptPath[1];
                requirePlatform(operationIdCheck(id), 'resource/not-found');
                const view = this.store.transaction(now => this.control.consoleOperation(accountId, id, now));
                requirePlatform(view?.operation, 'resource/not-found');
                jsonResponse(res, 200, { operationId: id, status: view.operation.status, tracking: view.deliveryTracking,
                    deliveries: view.deliveries.map(delivery => delivery.state) });
            }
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
        if (path === CONSOLE_ROUTES.trustAction) {
            requirePlatform(form && this.trust, 'request/invalid');
            await this.trustAction(res, context, actor, form, session);
            return true;
        }
        const input = form ?? await jsonBody(req);
        if (groupDissolve) {
            if (form) {
                const fields = exact(form, { csrf: textCheck, groupId: isBotGroupId, expectedRevision: positiveRevision });
                try {
                    this.bots.groups.adminDissolve(accountId, { groupId: fields.groupId, expectedRevision: Number(fields.expectedRevision) });
                }
                catch (error) {
                    if (!(error instanceof PlatformHttpError) || error.code !== 'revision/conflict')
                        throw error;
                    htmlResponse(res, error.status, page('群聊状态已变化', `<p role="alert">${code(fields.groupId)} 未解散。请重新核对群成员与修订。</p>
            ${link(`${CONSOLE_ROUTES.bots}#shared-groups`, '返回跨账号群聊')}`, context, CONSOLE_ROUTES.bots));
                    return true;
                }
                this.redirect(res, `${CONSOLE_ROUTES.bots}#shared-groups`);
            }
            else
                jsonResponse(res, 200, this.bots.groups.adminDissolve(accountId, input));
            return true;
        }
        if (dshConfigApi) {
            const fields = exact(input, { nodeId: isBotNodeId, hostId: hostIdCheck, expectedRevision: integerCheck,
                expectedGrantRevision: positiveCheck, mandatory: (v) => typeof v === 'boolean' });
            jsonResponse(res, 200, this.control.botDsh.setConfigPolicy(accountId, { accountId: dshConfigApi[1], ...fields }));
            return true;
        }
        if (!html && botAccountApi) {
            const targetId = botAccountApi[1];
            requirePlatform(accountCheck(targetId));
            const parsed = this.parseAccountBotPolicyJson(input);
            const outcome = this.bots.setAccountBotPolicy(accountId, targetId, parsed);
            jsonResponse(res, 200, {
                policy: outcome.policy,
                isFirstEnableForAccount: outcome.isFirstEnableForAccount,
                minAppVersion: BOT_MIN_APP_VERSION,
            });
            return true;
        }
        if (personalBotAction && form) {
            const targetId = personalBotAction[1];
            requirePlatform(accountCheck(targetId));
            try {
                if (form.type === 'policy') {
                    const { input: policyInput, returnTo } = this.parseAccountBotPolicyForm(form);
                    const result = this.bots.setAccountBotPolicy(accountId, targetId, policyInput);
                    const dest = returnTo
                        ? (returnTo.base === CONSOLE_ROUTES.bots
                            ? `${CONSOLE_ROUTES.bots}/${result.isFirstEnableForAccount ? 'saved-first' : 'saved'}${returnTo.hash}`
                            : `${returnTo.base}${returnTo.hash}`)
                        : `${userPath(targetId)}#${result.isFirstEnableForAccount ? 'bot-saved-first' : 'bot-saved'}`;
                    this.redirect(res, dest);
                }
                else if (form.type === 'dsh-config') {
                    const fields = exact(form, { csrf: textCheck, type: literal('dsh-config'), nodeId: isBotNodeId,
                        hostId: hostIdCheck, expectedRevision: revision, expectedGrantRevision: positiveRevision, mandatory: review });
                    this.control.botDsh.setConfigPolicy(accountId, { accountId: targetId, nodeId: fields.nodeId, hostId: fields.hostId,
                        expectedRevision: Number(fields.expectedRevision), expectedGrantRevision: Number(fields.expectedGrantRevision),
                        mandatory: fields.mandatory === 'yes' });
                    this.redirect(res, `${userPath(targetId)}#dsh-saved`);
                }
                else if (form.type === 'dsh-revoke') {
                    const fields = exact(form, { csrf: textCheck, type: literal('dsh-revoke'),
                        nodeId: isBotNodeId, hostId: hostIdCheck, expectedRevision: positiveRevision });
                    this.control.botDsh.adminRevoke(accountId, targetId, fields.nodeId, fields.hostId, Number(fields.expectedRevision));
                    this.redirect(res, `${userPath(targetId)}#dsh-revoked`);
                }
                else if (form.type === 'disable' || form.type === 'enable') {
                    const fields = exactWithOptional(form, {
                        csrf: textCheck,
                        type: (v) => v === 'disable' || v === 'enable',
                        nodeId: isBotNodeId,
                        botId: isBotId,
                        expectedRevision: positiveRevision,
                        operationId: operationIdCheck,
                    }, {
                        returnTo: textCheck,
                    });
                    const returnTo = fields.returnTo !== undefined ? parseConsoleReturnTo(fields.returnTo) : null;
                    if (fields.returnTo !== undefined)
                        requirePlatform(returnTo, 'request/invalid');
                    if (fields.type === 'disable') {
                        this.bots.disablePersonalBot(accountId, targetId, fields.nodeId, fields.botId, Number(fields.expectedRevision), fields.operationId);
                    }
                    else {
                        this.bots.enablePersonalBot(accountId, targetId, fields.nodeId, fields.botId, Number(fields.expectedRevision), fields.operationId);
                    }
                    const dest = returnTo
                        ? (returnTo.base === CONSOLE_ROUTES.bots ? `${CONSOLE_ROUTES.bots}/saved${returnTo.hash}` : `${returnTo.base}${returnTo.hash}`)
                        : `${userPath(targetId)}#${form.type === 'enable' ? 'bot-enabled' : 'bot-disabled'}`;
                    this.redirect(res, dest);
                }
                else {
                    throw new PlatformHttpError('request/invalid');
                }
            }
            catch (error) {
                if (!(error instanceof PlatformHttpError) || (error.status >= 500 && error.code !== 'bot/personal-unavailable'))
                    throw error;
                const detail = form.type === 'dsh-config'
                    ? '派发策略未保存。请刷新页面，核对当前账号的电脑授权、所属节点和策略版本后重试。'
                    : form.type === 'dsh-revoke'
                        ? '撤销未完成。请刷新页面，核对工作台授权状态后重试。'
                        : form.type === 'enable' || form.type === 'disable'
                            ? `单个 Bot ${form.type === 'enable' ? '启用' : '停用'}未完成。请核对目标账号、原节点状态、Bot 登记和最新修订。`
                            : error.code === 'bot/personal-unavailable'
                                ? '所选 Bot 节点尚未启用、尚未上报模型目录或暂不可用。'
                                : error.code === 'permission/denied'
                                    ? '请核对管理权限和目标账号角色。仅管理员账号可开启电脑控制权限。'
                                    : error.code === 'revision/conflict'
                                        ? '策略或 Bot 状态已更新，请重读原账号。历史绑定仍会限制换节点，包括已删除或创建失败的记录。'
                                        : '请核对节点、权限、所选模型、默认模型与配额范围后重试。';
                htmlResponse(res, error.status, page('账号 Bot 设置未保存', `<p role="alert">${detail}</p><p>${link(`${userPath(targetId)}#tab-bots`, '返回账号 Bot 权限')}</p>`, context, CONSOLE_ROUTES.users));
            }
            return true;
        }
        if (path === PLATFORM_WEB_WEBHOOKS_PATH) {
            const payload = parseWebhookSaveRequest(input);
            requirePlatform(payload);
            jsonResponse(res, payload.webhookId === null ? 201 : 200, this.webhooks.save(accountId, payload));
            return true;
        }
        if (webhookApi) {
            const [, webhookId, action] = webhookApi;
            requirePlatform(isWebhookId(webhookId));
            if (action === 'delete') {
                exact(input, {});
                jsonResponse(res, 200, this.webhooks.remove(accountId, webhookId));
            }
            else if (action === 'test') {
                exact(input, {});
                jsonResponse(res, 200, await this.webhooks.test(accountId, webhookId));
            }
            else {
                requirePlatform(input !== null && typeof input === 'object' && !Array.isArray(input));
                const payload = parseWebhookSaveRequest({ ...input, webhookId });
                requirePlatform(payload);
                jsonResponse(res, 200, this.webhooks.save(accountId, payload));
            }
            return true;
        }
        if (form && webhookFormAction) {
            const saving = path === WEBHOOK_CONSOLE_ROUTES.save;
            const editing = isWebhookId(form.webhookId) ? form.webhookId : 'new';
            try {
                requirePlatform(revision(form.revision));
                const at = Number(form.revision);
                let subject;
                if (saving) {
                    const result = this.store.transaction(now => {
                        const options = this.webhookOptions(context, now, editing);
                        requirePlatform(options.enabled, 'authority/unavailable');
                        this.webhooks.checkConsoleRevision(accountId, options.edit?.webhookId ?? null, at);
                        requirePlatform(form.snapshot === options.stamp(at), 'revision/conflict');
                        const payload = parseWebhookForm(form, options.edit);
                        const intent = options.stamp(at, payload);
                        if (form.stage === 'preview') {
                            return { html: consoleWebhooks(context, { ...options, preview: { payload, intent, form } }) };
                        }
                        requirePlatform(form.stage === 'save' && form.intent === intent, 'revision/conflict');
                        const saved = this.webhooks.save(accountId, payload, { revision: at,
                            confirmScope: form.confirmScope === 'yes', confirmReuse: form.confirmReuse === 'yes' });
                        return { id: saved.webhook.webhookId };
                    });
                    if (result.html !== undefined) {
                        htmlResponse(res, 200, result.html);
                        return true;
                    }
                    subject = result.id;
                }
                else {
                    const { webhookId } = exact(form, { csrf: textCheck, webhookId: isWebhookId, revision });
                    subject = webhookId;
                    if (path === WEBHOOK_CONSOLE_ROUTES.delete)
                        this.webhooks.remove(accountId, webhookId, at);
                    else
                        await this.webhooks.test(accountId, webhookId, undefined, at);
                }
                const event = saving ? (form.webhookId ? 'webhook.update' : 'webhook.create')
                    : path === WEBHOOK_CONSOLE_ROUTES.delete ? 'webhook.delete' : 'webhook.test';
                const receipt = this.store.db.prepare(`SELECT id FROM platform_audit WHERE actor=? AND subject=? AND event=? AND id>? ORDER BY id DESC LIMIT 1`)
                    .get(accountId, subject, event, at);
                requirePlatform(receipt, 'authority/unavailable');
                const location = `${WEBHOOK_CONSOLE_ROUTES.list}/receipt/${receipt.id}#webhook-result`;
                if (header(req, 'accept') === 'application/json')
                    jsonResponse(res, 200, { location });
                else
                    this.redirect(res, location);
            }
            catch (error) {
                const status = error instanceof PlatformHttpError ? error.status : 503;
                const draft = saving && status === 400 ? form : undefined;
                htmlResponse(res, status, this.renderWebhooksPage(context, draft && editing, undefined, {
                    error: webhookFailure(error, saving, this.webhooks.enabled), draft,
                }));
            }
            return true;
        }
        if (!html && path === '/api/v1/admin/bot-operations') {
            const outcome = this.submitBotAdminOperation(accountId, input);
            jsonResponse(res, outcome.status, outcome.body);
            return true;
        }
        if (form && path === relationshipControlPath) {
            const parsedReturn = form.returnTo !== undefined ? parseConsoleReturnTo(form.returnTo) : null;
            try {
                this.redirect(res, this.saveNas(form, session));
            }
            catch (error) {
                if (!(error instanceof PlatformHttpError) || error.status >= 500)
                    throw error;
                const home = parsedReturn?.base === CONSOLE_ROUTES.nas || parsedReturn?.base === CONSOLE_ROUTES.bots || parsedReturn?.base.startsWith(`${CONSOLE_ROUTES.bots}/`)
                    || parsedReturn && accountCheck(form.workspaceAccount) && parsedReturn.base === userPath(form.workspaceAccount) && parsedReturn.hash === '#tab-resources'
                    ? parsedReturn.base
                    : accountCheck(form.workspaceAccount) ? `${relationshipsPath}/${form.workspaceAccount}` : relationshipsPath;
                const node = isNasResourceId(form.resourceId)
                    ? form.resourceId
                    : isBotNodeId(form.nodeId)
                        ? (isBotId(form.botId) ? `${form.nodeId}_${form.botId}` : form.nodeId)
                        : undefined;
                const message = form.type?.startsWith('bot.')
                    ? 'Bot 节点或授权设置未保存。请核对当前状态、版本号与权限条件后重试。'
                    : error.code === 'revision/conflict' ? '目录授权或路径已变化，旧设置未保存。请核对最新范围后重新确认。'
                        : '关联设置未保存。请刷新后核对当前账号、实例和共享目录。';
                htmlResponse(res, error.status, this.browserPage(context, home, undefined, { message, node,
                    operationId: operationIdCheck(form.operationId) ? form.operationId : undefined }));
            }
            return true;
        }
        const detail = consoleDetail.exec(path);
        if (form && detail?.[1] === 'instances') {
            const hostId = detail[2];
            requirePlatform(hostIdCheck(hostId));
            const { alias } = exact(form, { csrf: textCheck, alias: textCheck });
            this.control.setHostAlias(accountId, hostId, alias);
            this.redirect(res, `${hostPath(hostId)}#name-saved`);
            return true;
        }
        if (form && detail?.[1] === 'devices') {
            const registrationId = detail[2];
            requirePlatform(registrationCheck(registrationId), 'resource/not-found');
            const detailPath = phonePath(registrationId);
            try {
                const { alias } = exact(form, { csrf: textCheck, alias: textCheck });
                this.store.transaction(() => {
                    const current = this.auth.webPrincipal(session, false);
                    requirePlatform(current?.account.role === 'admin', 'permission/denied');
                    this.control.setPhoneAlias(current.account.accountId, registrationId, alias);
                });
                this.redirect(res, `${detailPath}#name-saved`);
            }
            catch (error) {
                if (!(error instanceof PlatformHttpError) || error.code !== 'request/invalid')
                    throw error;
                htmlResponse(res, error.status, page('无法保存手机显示名称', `<p tabindex="-1" autofocus>请输入最多 ${phoneAliasMaxLength} 个字符的单行名称，避免使用控制字符。留空可恢复默认名称。</p>
          <p>${link(detailPath, '返回设备详情')}</p>`, context, CONSOLE_ROUTES.devices));
            }
            return true;
        }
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
        if (path === CONSOLE_ROUTES.changeProfile || path === PLATFORM_WEB_PROFILE_PATH) {
            try {
                const patch = form ? { displayName: exact(form, { csrf: textCheck, displayName: textCheck }).displayName } : input;
                const profile = this.auth.changeDisplayName(actor, patch);
                if (html)
                    this.redirect(res, `${CONSOLE_ROUTES.me}#name-saved`);
                else
                    jsonResponse(res, 200, profile);
            }
            catch (error) {
                if (!form || !(error instanceof PlatformHttpError) || error.code !== 'request/invalid')
                    throw error;
                htmlResponse(res, error.status, this.browserPage(context, CONSOLE_ROUTES.me, `请输入 1 至 ${PLATFORM_DISPLAY_NAME_MAX_LENGTH} 个字符的单行显示名称，避免使用控制字符。`));
            }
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
        let issueTargetAccountId;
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
            issueTargetAccountId = target;
        }
        else if (path === CONSOLE_ROUTES.control || path === '/api/v1/admin/control-operations') {
            const workspace = form?.workspaceAccount;
            if (form && workspace !== undefined) {
                requirePlatform(accountCheck(workspace) && workspaceOperations.has(form.type ?? ''));
                delete form.workspaceAccount;
            }
            const returnTo = form?.returnTo !== undefined ? parseConsoleReturnTo(form.returnTo) : null;
            if (form && form.returnTo !== undefined) {
                requirePlatform(returnTo, 'request/invalid');
                delete form.returnTo;
            }
            try {
                const operation = this.store.transaction(() => {
                    const current = this.auth.webPrincipal(session, false);
                    requirePlatform(current?.account.role === 'admin', 'permission/denied');
                    const currentAccountId = current.account.accountId;
                    const accountPage = returnTo?.base.startsWith('/console/users/') ? returnTo.base.slice('/console/users/'.length) : undefined;
                    if (workspace)
                        requirePlatform(!returnTo && this.auth.listAccounts(current).some(account => account.accountId === workspace), 'resource/not-found');
                    const scopedAccount = workspace ?? accountPage;
                    if (form && scopedAccount && !(workspace && form.type === 'instance.approval.set')) {
                        const registrationId = form.type?.startsWith('registration.') ? form.target : form.registrationId;
                        const subject = registrationId ? this.control.registrations(currentAccountId, true).find(p => p.registrationId === registrationId)?.accountId
                            : form.type?.startsWith('user.') ? form.target : form.accountId;
                        requirePlatform(subject === scopedAccount, 'request/invalid');
                    }
                    if (form?.type === 'resource.grant.set') {
                        const { operationId, target, accountId, resourceId, granted, expectedRevision } = exact(form, { csrf: textCheck, type: literal('resource.grant.set'),
                            operationId: operationIdCheck, target: hostIdCheck, resourceId: resourceIdCheck, accountId: accountCheck, granted: review, expectedRevision: revision });
                        return this.resources.setGrant(currentAccountId, { operationId, hostId: target, accountId, resourceId, granted: granted === 'yes', expectedRevision: Number(expectedRevision) });
                    }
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
                    if (form && this.control.unchangedReview(intent))
                        return null;
                    return typeof intent.type === 'string' && intent.type.startsWith('user.')
                        ? this.auth.submitUserOperation(current, intent) : this.control.submit(currentAccountId, intent, form ? { verifiedFingerprint: form.verifiedFingerprint } : undefined);
                });
                if (!operation && form) {
                    const target = form.target;
                    const location = workspace ? `${relationshipsPath}/${workspace}/review-unchanged#${target}`
                        : returnTo ? `${returnTo.base}#review-unchanged`
                            : `${hostIdCheck(target) ? hostPath(target) : phonePath(target)}#review-unchanged`;
                    this.redirect(res, location);
                    return true;
                }
                requirePlatform(operation, 'authority/unavailable');
                if ('type' in operation && (operation.type === 'registration.status.set' || operation.type === 'registration.approval.set')) {
                    await this.overlay?.drain(operation.payload.registrationId);
                }
                else if ('type' in operation && operation.type === 'user.status.set')
                    await this.overlay?.drain();
                if (!html) {
                    jsonResponse(res, ['pending_sync', 'applying', 'submitted', 'unknown'].includes('status' in operation ? operation.status : operation.state) ? 202 : 200, operation);
                }
                else if (workspace) {
                    const node = 'type' in operation
                        ? 'hostId' in operation.payload ? operation.payload.hostId : 'registrationId' in operation.payload ? operation.payload.registrationId : workspace
                        : `${operation.hostId}_${operation.resourceId}`;
                    this.redirect(res, `${relationshipsPath}/${workspace}/${operation.operationId}#${node}`);
                }
                else if ('type' in operation && operation.type === 'user.profile.set' && operation.status === 'applied') {
                    this.redirect(res, `${userPath(operation.payload.accountId)}#name-saved`);
                }
                else if ('type' in operation && operation.type === 'instance.approval.set' && (!returnTo || returnTo.base === hostPath(operation.payload.hostId))) {
                    this.redirect(res, `${hostPath(operation.payload.hostId)}/review/${operation.operationId}#review-receipt`);
                }
                else if ('type' in operation && operation.type === 'registration.approval.set' && (!returnTo || returnTo.base === phonePath(operation.payload.registrationId))) {
                    this.redirect(res, `${phonePath(operation.payload.registrationId)}/review/${operation.operationId}#review-receipt`);
                }
                else if (returnTo) {
                    this.redirect(res, receiptRedirectLocation(returnTo, operation.operationId));
                }
                else
                    this.redirect(res, consoleOperationPath(operation.operationId));
            }
            catch (error) {
                if (!form || !(error instanceof PlatformHttpError) || !operationIdCheck(form.operationId) || error.status >= 500)
                    throw error;
                const { operationId, target } = form;
                const host = hostIdCheck(target);
                const firstAssignment = form.type === 'session.owner.assign';
                const reload = returnTo
                    ? `${returnTo.base}${returnTo.hash}`
                    : host ? `${hostPath(target)}${firstAssignment ? '#first-assignment' : form.type === 'resource.grant.set' && resourceIdCheck(form.resourceId) ? `/resources/${form.resourceId}` : ''}`
                        : registrationCheck(target) ? phonePath(target) : accountCheck(target) ? userPath(target) : CONSOLE_ROUTES.overview;
                this.store.transaction(now => {
                    const current = this.auth.webPrincipal(session, false);
                    requirePlatform(current?.account.role === 'admin', 'permission/denied');
                    this.store.audit(now, 'control.rejected', current.account.accountId, auditIdCheck(target) ? target : operationId, platformCanonicalJson({ operationId, reason: error.code }));
                });
                const reason = error instanceof ControlSyncPendingError ? '权限变更未提交。关联实例仍有操作等待 Bridge 回执，请先查看同步状态。'
                    : error.code === 'revision/conflict' ? workspace ? '权限变更未提交。页面已载入最新状态，请核对后再次确认。'
                        : '权限变更未提交。请查看当前详情，核对最新修订后再确认。'
                        : error.code === 'account/last-admin' ? '必须保留至少一名有效管理员。'
                            : error.code === 'operation/conflict' ? '此操作与已有请求冲突。请先核对原操作和当前状态。'
                                : error.code === 'instance/mode-blocked' ? '当前实例模式或支持的能力限制了此操作。'
                                    : form.type === 'instance.member.set' && error.code === 'permission/denied'
                                        ? '当前账号或实例状态限制了成员变更。独享实例需先切换到共享模式才能启用其他成员。'
                                        : '请求被拒绝。请核对当前详情后重新提交。';
                if (workspace) {
                    const work = this.auth.listAccounts(actor).some(account => account.accountId === workspace) ? `${relationshipsPath}/${workspace}` : relationshipsPath;
                    const node = host && form.type === 'resource.grant.set' && resourceIdCheck(form.resourceId) ? `${target}_${form.resourceId}`
                        : host || registrationCheck(target) ? target : undefined;
                    htmlResponse(res, error.status, this.browserPage(context, work, undefined, { message: reason, node, operationId }));
                    return true;
                }
                htmlResponse(res, error.status, page('控制请求被拒绝', `<p role="alert">${reason}</p>
          ${rows([['原操作 ID', code(operationId)], ['原因', code(error.code)]])}
          <p>${link(reload, '查看当前详情')} · ${link(`${CONSOLE_ROUTES.audit}/${operationId}`, '查看审计事件')}${error.code === 'operation/conflict'
                    ? ` · ${link(consoleOperationPath(operationId), '查询原操作 ID')}` : ''}</p>`, context, CONSOLE_ROUTES.operations));
            }
            return true;
        }
        else
            return false;
        if (html) {
            if (issueTargetAccountId && issue) {
                htmlResponse(res, 200, this.store.transaction(now => this.renderAccountPage(context, issueTargetAccountId, now, { issue })));
            }
            else {
                htmlResponse(res, 200, this.browserPage(context, CONSOLE_ROUTES.users, undefined, undefined, issue));
            }
        }
        else
            jsonResponse(res, issue?.replayed ? 200 : 201, issue);
        return true;
    }
}
