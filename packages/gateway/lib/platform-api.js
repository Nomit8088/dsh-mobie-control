import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isPlatformBase64url, parsePlatformSessionInventoryReport, parsePlatformSigned, parsePlatformTimeRequest, parseOverlayEnrollRequest, parseOverlayNodeRequest, parsePlatformAppVersionReport, parseSessionShareAuthorizationRequest, platformCanonicalJson, platformShareTargetBytes, PLATFORM_OVERLAY_ENROLL_PATH as enrollPath, PLATFORM_OVERLAY_NODES_PATH as nodePath, PLATFORM_APP_VERSION_REPORT_PATH, PLATFORM_BRIDGE_SESSION_REPORTS_PATH, PLATFORM_BUSINESS_BINDINGS_PATH, PLATFORM_BUSINESS_CONNECT_PATH, PLATFORM_INSTANCE_PRESENCE_HEADER, PLATFORM_INSTANCE_PRESENCE_VERSION, PLATFORM_APP_PROFILE_PATH, PLATFORM_APP_PROFILE_NAME_PATH, PLATFORM_APP_PROFILE_PASSWORD_PATH, PLATFORM_SHARE_AUTHORIZATIONS_PATH, PLATFORM_SHARE_RECEIPT_LIFETIME_MS, PLATFORM_NAS_REPORT_PATH, PLATFORM_NAS_AUTHORIZE_PATH, parseNasAuthorization, parseNasReport, PLATFORM_APP_PUSH_CHANNEL_PATH, PLATFORM_APP_PUSH_PREFERENCES_PATH, PLATFORM_APP_PUSH_RESOLVE_PATH, PLATFORM_APP_PUSH_STATUS_PATH, PLATFORM_APP_PUSH_WEBHOOKS_PATH, PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH, PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH, PLATFORM_BRIDGE_PUSH_EVENTS_PATH, PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH, PLATFORM_PUSH_CAPABILITIES_PATH, PLATFORM_PUSH_CAPABILITIES_VERSION, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER, parsePushChannelRequest, parsePushPreferencesRequest, parsePushResolveRequest, parsePushStatusRequest, parsePushEventRequest, parsePushRecipientsRequest, parseWebhookDeleteRequest, parseWebhookSaveRequest, parseWebhookTestRequest } from '@dsh-mobile/protocol';
import { PlatformOverlay } from "./platform-overlay.js";
import { PlatformAuth } from "./platform-auth.js";
import { PlatformControl } from "./platform-control.js";
import { validEndpoint } from "./platform-fixed-domain.js";
import { PlatformHttpError, platformId, requirePlatform, sha256 } from "./platform-common.js";
import { ed25519Fingerprint, PlatformSigning } from "./platform-signing.js";
import { PlatformProofs } from "./platform-proof.js";
import { accountCheck, deviceIdCheck, emptyBody, encodedHeader, exact, exactWithOptional, fingerprintCheck, header, hostIdCheck, integerCheck, jsonBody, jsonResponse, literal, nullable, operationIdCheck, parseCanonical, positiveCheck, publicKeyCheck, readBytes, registrationCheck, roleCheck, textCheck, tokenCheck } from "./platform-http-wire.js";
import { PlatformWeb } from "./platform-web.js";
import { PlatformReleaseWeb } from "./platform-release-web.js";
import { PlatformVersionInventory } from "./platform-version.js";
import { PlatformResources } from "./platform-resources.js";
import { PlatformNas } from "./platform-nas.js";
import { PlatformPush } from "./platform-push.js";
const resourceReport = '/api/v1/bridge/resources/report';
const resourcePoll = '/api/v1/bridge/resources/poll';
const resourceAck = '/api/v1/bridge/resources/ack';
const proofRoutes = {
    [enrollPath]: ['app-register', 'POST', false],
    [nodePath]: ['app-register', 'POST', false],
    [resourceReport]: ['host-control', 'POST', true],
    [resourcePoll]: ['host-control', 'POST', true],
    [resourceAck]: ['host-control-ack', 'POST', true],
    [PLATFORM_NAS_REPORT_PATH]: ['host-control', 'POST', true],
    [PLATFORM_NAS_AUTHORIZE_PATH]: ['host-control', 'POST', true],
    '/api/v1/auth/login': ['app-login', 'POST', false],
    '/api/v1/auth/refresh': ['app-refresh', 'POST', false],
    '/api/v1/auth/logout': ['app-refresh', 'POST', false],
    '/api/v1/registrations/phones': ['app-register', 'POST', false],
    '/api/v1/app/instances': ['app-register', 'GET', false],
    '/api/v1/app/registrations': ['app-register', 'GET', false],
    [PLATFORM_APP_PROFILE_PATH]: ['app-register', 'GET', false],
    [PLATFORM_APP_PROFILE_NAME_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PROFILE_PASSWORD_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_VERSION_REPORT_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_CHANNEL_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_PREFERENCES_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_RESOLVE_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_STATUS_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_WEBHOOKS_PATH]: ['app-register', 'GET', false],
    [PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH]: ['app-register', 'POST', false],
    [PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH]: ['app-register', 'POST', false],
    '/api/v1/business-leases': ['lease-request', 'POST', false],
    [PLATFORM_BUSINESS_BINDINGS_PATH]: ['lease-request', 'POST', false],
    [PLATFORM_BUSINESS_CONNECT_PATH]: ['lease-request', 'POST', false],
    '/api/v1/bridge/registrations': ['host-register', 'POST', true],
    '/api/v1/bridge/control': ['host-control', 'GET', true],
    '/api/v1/bridge/control-acks': ['host-control-ack', 'POST', true],
    [PLATFORM_SHARE_AUTHORIZATIONS_PATH]: ['session-share', 'POST', true],
    [PLATFORM_BRIDGE_SESSION_REPORTS_PATH]: ['host-control', 'POST', true],
    [PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH]: ['host-control', 'POST', true],
    [PLATFORM_BRIDGE_PUSH_EVENTS_PATH]: ['host-control', 'POST', true],
};
const pathCheck = (p) => typeof p === 'string' && Object.hasOwn(proofRoutes, p);
const jsonType = /^application\/json(?:;\s*charset=utf-8)?$/i;
const requestIdCheck = (v) => operationIdCheck(v) || isPlatformBase64url(v, 16);
const isAppPushPath = (path) => path === PLATFORM_APP_PUSH_CHANNEL_PATH || path === PLATFORM_APP_PUSH_PREFERENCES_PATH
    || path === PLATFORM_APP_PUSH_RESOLVE_PATH || path === PLATFORM_APP_PUSH_STATUS_PATH;
const isAppWebhookPath = (path) => path === PLATFORM_APP_PUSH_WEBHOOKS_PATH
    || path === PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH || path === PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH
    || path === PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH;
const targetFields = { deviceId: nullable(deviceIdCheck), publicKey: nullable(publicKeyCheck), hostId: nullable(hostIdCheck), registrationId: nullable(registrationCheck) };
function bearer(req) {
    const value = header(req, 'authorization');
    const token = value?.startsWith('Bearer ') ? value.slice(7) : undefined;
    requirePlatform(tokenCheck(token), 'auth/invalid');
    return token;
}
export class PlatformApi {
    overlay;
    resources;
    nas;
    proofs;
    web;
    versions;
    releaseWeb;
    polling = new Set();
    store;
    auth;
    control;
    signing;
    push;
    constructor(store, auth, control, signing, releases, overlay = new PlatformOverlay(store), push = new PlatformPush(store, control)) {
        this.push = push;
        this.overlay = overlay;
        this.store = store;
        this.auth = auth;
        this.control = control;
        this.signing = signing;
        this.resources = new PlatformResources(store, control);
        this.nas = new PlatformNas(store, control);
        this.proofs = new PlatformProofs(store);
        this.versions = new PlatformVersionInventory(store, control);
        this.web = new PlatformWeb(store, auth, control, this.versions, overlay, push.webhooks);
        this.releaseWeb = new PlatformReleaseWeb(store, auth, control, this.versions, releases);
    }
    identity(target, req) {
        const { path, deviceId, hostId, registrationId, publicKey } = target;
        const kind = proofRoutes[path][0];
        if (proofRoutes[path][2]) {
            requirePlatform(hostId && !deviceId && !registrationId);
            const metadataRoute = path === PLATFORM_SHARE_AUTHORIZATIONS_PATH || path === PLATFORM_BRIDGE_SESSION_REPORTS_PATH
                || path === resourceReport || path === resourcePoll || path === resourceAck
                || path === PLATFORM_NAS_REPORT_PATH || path === PLATFORM_NAS_AUTHORIZE_PATH
                || path === PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH || path === PLATFORM_BRIDGE_PUSH_EVENTS_PATH;
            if (metadataRoute)
                requirePlatform(header(req, 'authorization') === undefined && header(req, 'cookie') === undefined);
            const pinned = metadataRoute ? this.control.hostShareKey(hostId) : this.control.hostKey(hostId);
            if (kind === 'host-register') {
                requirePlatform(publicKey && (!pinned || pinned.publicKey === publicKey), 'auth/invalid');
                return { issuer: hostId, publicKey, keyFingerprint: ed25519Fingerprint(publicKey), loginSessionId: null, subject: null };
            }
            requirePlatform(pinned && publicKey === null, 'auth/invalid');
            return { issuer: hostId, ...pinned, loginSessionId: null, subject: null };
        }
        if (kind === 'app-login') {
            requirePlatform(deviceId && publicKey && !hostId && !registrationId);
            return { issuer: deviceId, publicKey, keyFingerprint: ed25519Fingerprint(publicKey), loginSessionId: null, subject: null };
        }
        requirePlatform(deviceId && publicKey === null);
        if (path === PLATFORM_APP_PROFILE_PATH || path === PLATFORM_APP_PROFILE_NAME_PATH || path === PLATFORM_APP_PROFILE_PASSWORD_PATH
            || isAppWebhookPath(path)) {
            requirePlatform(header(req, 'cookie') === undefined, 'auth/invalid');
        }
        const principal = path === '/api/v1/auth/refresh' ? this.auth.appRefreshPrincipal(bearer(req))
            : this.auth.appAccessPrincipal(bearer(req));
        requirePlatform(principal, 'auth/invalid');
        const row = this.store.db.prepare('SELECT device_id,public_key,key_fingerprint FROM platform_login_devices WHERE login_session_id=?')
            .get(principal.loginSessionId);
        requirePlatform(row?.device_id === deviceId && typeof row.public_key === 'string' && typeof row.key_fingerprint === 'string'
            && row.key_fingerprint === principal.deviceKeyFingerprint, 'auth/invalid');
        let subject = null;
        if (kind === 'lease-request') {
            requirePlatform(hostId && registrationId);
            const registration = this.control.phoneKey(principal.account.accountId, registrationId);
            requirePlatform(registration?.deviceId === deviceId && registration.keyFingerprint === row.key_fingerprint, 'device/not-approved');
            subject = { accountId: principal.account.accountId, deviceId, hostId, registrationId };
        }
        else if (isAppPushPath(path)) {
            requirePlatform(hostId === null && registrationId && header(req, 'cookie') === undefined, 'auth/invalid');
            const phone = this.control.overlayPhone(principal.account.accountId, registrationId);
            requirePlatform(phone?.deviceId === deviceId && phone.deviceKeyFingerprint === row.key_fingerprint
                && phone.status === 'enabled' && phone.approval === 'approved', 'device/not-approved');
        }
        else if (path === enrollPath || path === nodePath) {
            // Overlay calls are phone-scoped but keep the `app-register` purpose and carry no host, so a client may
            // bind its own registrationId into the proof identity (the App does). The registration itself is still
            // authorized against the caller's account in the enroll/report handler.
            requirePlatform(hostId === null);
        }
        else
            requirePlatform(hostId === null && registrationId === null);
        return { issuer: deviceId, publicKey: row.public_key, keyFingerprint: row.key_fingerprint, loginSessionId: principal.loginSessionId, subject };
    }
    signPolicy(snapshot) {
        return snapshot === null ? null : this.signing.issue({ schemaVersion: 1, purpose: 'host-policy', payload: snapshot }, { kind: 'host', hostId: snapshot.hostId }, `${snapshot.hostId}:${snapshot.policyRevision}`);
    }
    controlResult(hostId, result, now) {
        const delivery = result.ack.status === 'applied' && result.delivery.kind === 'operation'
            && result.delivery.operation.type === 'instance.mode.set'
            ? { ...result.delivery, snapshot: this.control.snapshot(hostId, result.delivery.desiredRevision) } : result.delivery;
        return { ...result, delivery: this.delivery(hostId, delivery, now) };
    }
    delivery(hostId, delivery, now) {
        const policy = delivery.snapshot;
        const snapshot = policy && policy.expiresAt <= now
            ? this.signing.cachedDelivery('host-policy', `${hostId}:${policy.policyRevision}`) : this.signPolicy(policy);
        if (delivery.kind !== 'login-revocation')
            return { ...delivery, snapshot };
        const { revocation, ...rest } = delivery;
        const cached = this.signing.cachedDelivery('login-revocation', revocation.operationId);
        return { ...rest, snapshot, revocation: cached ?? (revocation.retainUntil <= now ? null : this.signing.issue({
                schemaVersion: 1, purpose: 'login-revocation', payload: revocation,
            }, { kind: 'host', hostId }, revocation.operationId)) };
    }
    async poll(req, res, hostId, cursor, ids, wait) {
        requirePlatform(this.polling.size < 128 && !this.polling.has(hostId), 'rate/limited');
        this.polling.add(hostId);
        const deadline = performance.now() + wait;
        try {
            while (!res.destroyed && !req.socket.destroyed) {
                const response = this.store.transaction(now => {
                    requirePlatform(this.control.hostKey(hostId), 'auth/invalid');
                    const response = this.control.poll(hostId, cursor, 1, ids);
                    return {
                        ...response, deliveries: response.deliveries.map(d => this.delivery(hostId, d, now)),
                        reconciliation: response.reconciliation.map(result => this.controlResult(hostId, result, now)),
                    };
                });
                if (response.deliveries.length || response.reconciliation.length || response.restrictionPendingRevision !== null
                    || performance.now() >= deadline)
                    return response;
                await delay(Math.min(1_000, Math.max(1, deadline - performance.now())));
            }
            return null;
        }
        finally {
            this.polling.delete(hostId);
        }
    }
    async handle(req, res, path) {
        const method = req.method;
        if (path.startsWith('/api/v1/trust/'))
            requirePlatform(header(req, 'authorization') === undefined && header(req, 'cookie') === undefined);
        if (method === 'GET' && path === PLATFORM_PUSH_CAPABILITIES_PATH) {
            emptyBody(req);
            this.store.rate('trust:push', 600, 60_000);
            const v2 = header(req, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER) === PLATFORM_PUSH_CAPABILITIES_VERSION;
            jsonResponse(res, 200, this.push.capabilities(v2));
            return;
        }
        if (method === 'GET' && path === '/api/v1/trust/keys') {
            emptyBody(req);
            const value = header(req, 'x-platform-keyset-version');
            const version = value === undefined ? undefined : Number(value);
            requirePlatform(version === undefined || (String(version) === value && positiveCheck(version)));
            this.store.rate('trust:keys', 600, 60_000);
            jsonResponse(res, 200, this.signing.keyset(version));
            return;
        }
        if (method === 'POST' && path === '/api/v1/trust/time') {
            this.store.rate('trust:time', 600, 60_000);
            const body = parsePlatformTimeRequest(await jsonBody(req));
            requirePlatform(body && body.origin === this.store.origin && (body.audience.kind !== 'platform' || body.audience.platformId === this.store.issuer));
            jsonResponse(res, 200, this.signing.time(body));
            return;
        }
        if (method === 'POST' && path === '/api/v1/auth/challenges') {
            this.store.rate('proof:issue:ingress', 6_600, 60_000);
            const target = exact(await jsonBody(req), { path: pathCheck, bodyDigest: fingerprintCheck, ...targetFields });
            const [purpose, method, host] = proofRoutes[target.path];
            const subject = target.deviceId ?? target.hostId;
            if (target.path === PLATFORM_NAS_AUTHORIZE_PATH) {
                // Bounded file windows need independent quotas so an ordinary read cannot exhaust login and control proofs.
                this.store.rate('proof:nas:issue', 6_000, 60_000);
                if (subject)
                    this.store.rate(`proof:nas:issue:${subject}`, 1_200, 60_000);
            }
            else {
                this.store.rate('proof:issue', 600, 60_000);
                if (subject)
                    this.store.rate(`proof:issue:${subject}`, 120, 60_000);
            }
            jsonResponse(res, 201, this.proofs.create({ path: target.path, bodyDigest: target.bodyDigest, purpose, method, host }, () => this.identity(target, req)));
            return;
        }
        if (pathCheck(path) && method === proofRoutes[path][1] && header(req, 'x-platform-proof') !== undefined) {
            await this.proven(req, res, path);
            return;
        }
        if (await this.releaseWeb.handle(req, res, path) || await this.web.handle(req, res, path))
            return;
        if (pathCheck(path) && method === proofRoutes[path][1])
            throw new PlatformHttpError('auth/invalid');
        throw new PlatformHttpError('resource/not-found');
    }
    async proven(req, res, path) {
        if (path === PLATFORM_NAS_AUTHORIZE_PATH)
            this.store.rate('proof:nas:use', 6_000, 60_000);
        else
            this.store.rate('proof:use', 600, 60_000);
        const [purpose, method, host] = proofRoutes[path];
        const proof = parsePlatformSigned(encodedHeader(req, 'x-platform-proof'));
        requirePlatform(proof?.purpose === (host ? 'host-proof' : 'app-proof'), 'auth/invalid');
        const context = exact(encodedHeader(req, 'x-platform-identity'), targetFields);
        let body;
        let bodyDigest;
        if (method === 'GET') {
            emptyBody(req);
            body = path === '/api/v1/bridge/control' ? encodedHeader(req, 'x-platform-poll') : null;
            bodyDigest = sha256(body === null ? '' : platformCanonicalJson(body));
        }
        else {
            const bytes = await readBytes(req, jsonType);
            body = parseCanonical(bytes);
            bodyDigest = sha256(bytes);
        }
        const request = { path, method, purpose, host, bodyDigest };
        const identity = () => this.identity({ path, bodyDigest, ...context }, req);
        const id = proof.payload.challenge.challengeId;
        const consume = (fn) => this.proofs.consume(id, proof, request, identity, fn);
        const pushIdentity = (registrationId) => {
            const device = identity();
            const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
            requirePlatform(current && registrationId === context.registrationId && device.loginSessionId === current.loginSessionId, 'auth/invalid');
            return { accountId: current.account.accountId, loginId: current.loginSessionId, deviceId: device.issuer,
                keyFingerprint: device.keyFingerprint, registrationId };
        };
        switch (path) {
            case PLATFORM_APP_PROFILE_PATH:
            case PLATFORM_APP_PROFILE_NAME_PATH:
            case PLATFORM_APP_PROFILE_PASSWORD_PATH: {
                const authorize = () => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return current;
                };
                if (path === PLATFORM_APP_PROFILE_PASSWORD_PATH) {
                    const input = exact(body, { currentPassword: textCheck, newPassword: textCheck });
                    const principal = consume(authorize);
                    await this.auth.changePassword(principal, input.currentPassword, input.newPassword, 'serve:loopback');
                    jsonResponse(res, 200, { changed: true });
                }
                else {
                    const profile = consume(() => path === PLATFORM_APP_PROFILE_PATH ? this.auth.selfProfile(authorize())
                        : this.auth.changeDisplayName(authorize(), body));
                    jsonResponse(res, 200, profile);
                }
                return;
            }
            case PLATFORM_APP_PUSH_CHANNEL_PATH: {
                const input = parsePushChannelRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.writeChannel(pushIdentity(input.registrationId), input, now)));
                return;
            }
            case PLATFORM_APP_PUSH_PREFERENCES_PATH: {
                const input = parsePushPreferencesRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.writePreferences(pushIdentity(input.registrationId), input, now)));
                return;
            }
            case PLATFORM_APP_PUSH_STATUS_PATH: {
                const input = parsePushStatusRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.status(pushIdentity(input.registrationId), input.hostId, now)));
                return;
            }
            case PLATFORM_APP_PUSH_RESOLVE_PATH: {
                const input = parsePushResolveRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.resolve(pushIdentity(input.registrationId), input.deliveryId, now)));
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOKS_PATH: {
                const result = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return this.push.webhooks.list(current.account.accountId);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH: {
                const input = parseWebhookSaveRequest(body);
                requirePlatform(input);
                const result = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return this.push.webhooks.save(current.account.accountId, input);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH: {
                const input = parseWebhookDeleteRequest(body);
                requirePlatform(input);
                const result = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return this.push.webhooks.remove(current.account.accountId, input.webhookId);
                });
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH: {
                const input = parseWebhookTestRequest(body);
                requirePlatform(input);
                const accountId = consume(() => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    return current.account.accountId;
                });
                jsonResponse(res, 200, await this.push.webhooks.test(accountId, input.webhookId));
                return;
            }
            case PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH: {
                const input = parsePushRecipientsRequest(body);
                requirePlatform(input);
                const v2 = header(req, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER) === PLATFORM_PUSH_CAPABILITIES_VERSION;
                jsonResponse(res, 200, consume(now => this.push.recipients(identity().issuer, input.kind, now, v2)));
                return;
            }
            case PLATFORM_BRIDGE_PUSH_EVENTS_PATH: {
                const input = parsePushEventRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => this.push.writeEvent(identity().issuer, input, now)));
                return;
            }
            case '/api/v1/auth/login': {
                const input = exact(body, { clientType: literal('app'), username: textCheck, password: textCheck });
                this.proofs.check(id, proof, request, identity);
                let verified;
                try {
                    verified = await this.auth.authenticate(input.username, input.password, 'serve:loopback');
                }
                catch (error) {
                    if (error instanceof PlatformHttpError)
                        consume(() => undefined);
                    throw error;
                }
                jsonResponse(res, 200, consume(() => {
                    const { issuer, publicKey, keyFingerprint } = identity();
                    const login = this.auth.openApp(verified, keyFingerprint);
                    this.store.db.prepare('INSERT INTO platform_login_devices VALUES (?,?,?,?)').run(login.principal.loginSessionId, issuer, publicKey, keyFingerprint);
                    return login;
                }));
                return;
            }
            case '/api/v1/auth/refresh': {
                const { requestId } = exact(body, { requestId: requestIdCheck });
                jsonResponse(res, 200, consume(() => this.auth.refreshApp(bearer(req), identity().keyFingerprint, requestId, bodyDigest)));
                return;
            }
            case '/api/v1/auth/logout': {
                exact(body, { clientType: literal('app') });
                consume(() => { const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint); requirePlatform(current, 'auth/invalid'); this.auth.logout(current); });
                jsonResponse(res, 200, { revoked: true });
                return;
            }
            case '/api/v1/registrations/phones': {
                const input = exact(body, { deviceId: deviceIdCheck, publicKey: publicKeyCheck });
                jsonResponse(res, 202, consume(() => {
                    const device = identity();
                    const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
                    requirePlatform(current && input.deviceId === device.issuer && input.publicKey === device.publicKey, 'auth/invalid');
                    const registration = this.control.registerPhone(current.account.accountId, input);
                    this.versions.bindPhoneRegistration(registration);
                    return registration;
                }));
                return;
            }
            case enrollPath:
            case nodePath: {
                const input = path === nodePath ? parseOverlayNodeRequest(body) : parseOverlayEnrollRequest(body);
                requirePlatform(input);
                const authorize = () => {
                    const device = identity();
                    const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
                    requirePlatform(current && device.issuer === input.deviceId, 'auth/invalid');
                    const phone = this.control.overlayPhone(current.account.accountId, input.registrationId);
                    requirePlatform(phone && phone.deviceId === device.issuer && phone.deviceKeyFingerprint === device.keyFingerprint
                        && phone.status === 'enabled' && phone.approval === 'approved', 'device/not-approved');
                };
                consume(authorize);
                const node = path === nodePath && parseOverlayNodeRequest(body);
                jsonResponse(res, 200, node ? await this.overlay.report(node, authorize) : await this.overlay.enroll(input.registrationId, authorize));
                return;
            }
            case PLATFORM_APP_VERSION_REPORT_PATH: {
                const report = parsePlatformAppVersionReport(body);
                requirePlatform(report);
                jsonResponse(res, 200, consume(now => {
                    const device = identity();
                    const current = this.auth.appAccessPrincipal(bearer(req), device.keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    const lastReportedAt = this.versions.recordApp({ accountId: current.account.accountId,
                        deviceId: device.issuer, keyFingerprint: device.keyFingerprint }, report, now);
                    return { lastReportedAt };
                }));
                return;
            }
            case '/api/v1/app/instances':
            case '/api/v1/app/registrations': {
                jsonResponse(res, 200, consume(now => {
                    const current = this.auth.appAccessPrincipal(bearer(req), identity().keyFingerprint);
                    requirePlatform(current, 'auth/invalid');
                    const accountId = current.account.accountId;
                    if (path === '/api/v1/app/registrations')
                        return this.control.registrations(accountId);
                    return header(req, PLATFORM_INSTANCE_PRESENCE_HEADER) === PLATFORM_INSTANCE_PRESENCE_VERSION
                        ? this.control.appComputerDirectory(accountId, now) : this.control.instances(accountId);
                }));
                return;
            }
            case '/api/v1/business-leases': {
                const input = exact(body, { hostId: hostIdCheck, registrationId: registrationCheck });
                jsonResponse(res, 200, consume(() => {
                    const current = identity();
                    const subject = current.subject;
                    requirePlatform(subject && current.loginSessionId && input.hostId === subject.hostId && input.registrationId === subject.registrationId, 'auth/invalid');
                    const claims = this.control.leaseEligibility({ hostId: input.hostId, registrationId: input.registrationId,
                        accountId: subject.accountId, loginSessionId: current.loginSessionId });
                    requirePlatform(claims.deviceKeyFingerprint === current.keyFingerprint, 'auth/invalid');
                    const lease = { ...claims, leaseId: platformId('lease_') };
                    const signed = this.signing.issue({ schemaVersion: 1, purpose: 'business-lease', payload: lease }, { kind: 'host', hostId: input.hostId });
                    this.control.recordLease(lease);
                    return signed;
                }));
                return;
            }
            case PLATFORM_BUSINESS_BINDINGS_PATH: {
                const input = exact(body, { hostId: hostIdCheck, registrationId: registrationCheck });
                jsonResponse(res, 200, consume(now => {
                    const current = identity();
                    const subject = current.subject;
                    requirePlatform(subject && input.hostId === subject.hostId && input.registrationId === subject.registrationId
                        && subject.deviceId === current.issuer, 'auth/invalid');
                    return { binding: this.control.businessBinding({ accountId: subject.accountId, hostId: input.hostId,
                            registrationId: input.registrationId, deviceId: subject.deviceId, now, loginSessionId: current.loginSessionId ?? undefined }) };
                }));
                return;
            }
            case PLATFORM_BUSINESS_CONNECT_PATH: {
                const input = exact(body, { hostId: hostIdCheck, registrationId: registrationCheck });
                jsonResponse(res, 200, consume(now => {
                    const current = identity();
                    const subject = current.subject;
                    requirePlatform(subject && current.loginSessionId && input.hostId === subject.hostId
                        && input.registrationId === subject.registrationId && subject.deviceId === current.issuer, 'auth/invalid');
                    const claims = this.control.leaseEligibility({ hostId: input.hostId, registrationId: input.registrationId,
                        accountId: subject.accountId, loginSessionId: current.loginSessionId });
                    requirePlatform(claims.deviceKeyFingerprint === current.keyFingerprint, 'auth/invalid');
                    const binding = this.control.businessBinding({ accountId: subject.accountId, hostId: input.hostId,
                        registrationId: input.registrationId, deviceId: subject.deviceId, now, loginSessionId: current.loginSessionId });
                    const lease = { ...claims, leaseId: platformId('lease_') };
                    const signed = this.signing.issue({ schemaVersion: 1, purpose: 'business-lease', payload: lease }, { kind: 'host', hostId: input.hostId });
                    this.control.recordLease(lease);
                    const presence = this.control.hostPresence(input.hostId, now);
                    return { schemaVersion: 1, binding, lease: signed, presence };
                }));
                return;
            }
            case PLATFORM_SHARE_AUTHORIZATIONS_PATH: {
                const input = parseSessionShareAuthorizationRequest(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => {
                    const hostId = identity().issuer;
                    const lease = this.signing.verifyBusinessLease(input.ownerLease, hostId).payload;
                    const eligibilityEndsAt = this.control.shareAuthorization(hostId, lease, input.sharedWithAccountIds, now);
                    const sharedWithDigest = sha256(platformShareTargetBytes(input.sharedWithAccountIds));
                    const intent = { operationId: input.operationId, hostId, ownerAccountId: lease.accountId,
                        sessionId: input.sessionId, sharedWithDigest, expectedAclRevision: input.expectedAclRevision };
                    // Scope and reserve the business operation across fresh proofs and process restarts.
                    const stableId = `${hostId}:${lease.accountId}:${input.operationId}`;
                    const cached = this.signing.cachedDelivery('session-share-receipt', stableId);
                    if (cached) {
                        requirePlatform(cached.purpose === 'session-share-receipt', 'authority/unavailable');
                        const { nonce: _nonce, issuedAt: _issuedAt, expiresAt, schemaVersion: _schemaVersion, ...priorIntent } = cached.payload;
                        requirePlatform(platformCanonicalJson(priorIntent) === platformCanonicalJson(intent), 'operation/conflict');
                        requirePlatform(now < expiresAt && expiresAt <= eligibilityEndsAt, 'auth/expired');
                        return { receipt: cached };
                    }
                    const expiresAt = Math.min(now + PLATFORM_SHARE_RECEIPT_LIFETIME_MS, eligibilityEndsAt);
                    requirePlatform(Number.isSafeInteger(expiresAt) && now < expiresAt, 'auth/expired');
                    const receipt = this.signing.issue({ schemaVersion: 1, purpose: 'session-share-receipt', payload: {
                            schemaVersion: 1, ...intent, nonce: randomBytes(32).toString('base64url'), issuedAt: now, expiresAt,
                        } }, { kind: 'host', hostId }, stableId);
                    this.store.audit(now, 'session-share.issue', lease.accountId, hostId, input.operationId);
                    return { receipt };
                }));
                return;
            }
            case PLATFORM_NAS_REPORT_PATH: {
                const report = parseNasReport(body);
                requirePlatform(report);
                const { hostId, now, result } = consume(now => {
                    const hostId = identity().issuer;
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now, result: this.nas.report(hostId, report, now) };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_NAS_AUTHORIZE_PATH: {
                const input = parseNasAuthorization(body);
                requirePlatform(input);
                jsonResponse(res, 200, consume(now => {
                    const hostId = identity().issuer;
                    const lease = this.signing.verifyBusinessLease(input.lease, hostId).payload;
                    return this.nas.authorize(hostId, lease, input.resourceId, now);
                }));
                return;
            }
            case resourceReport:
            case resourcePoll:
            case resourceAck: {
                const { hostId, now, result } = consume(now => {
                    const hostId = identity().issuer;
                    if (path === resourcePoll)
                        exact(body, {});
                    const result = path === resourceReport ? this.resources.report(hostId, body)
                        : path === resourcePoll ? this.resources.poll(hostId) : this.resources.ack(hostId, body);
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now, result };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, result);
                return;
            }
            case PLATFORM_BRIDGE_SESSION_REPORTS_PATH: {
                const report = parsePlatformSessionInventoryReport(body);
                requirePlatform(report);
                const publish = consume(now => {
                    const hostId = identity().issuer;
                    const accept = this.control.prepareSessionInventory(hostId, report, now);
                    this.versions.recordHostContact(hostId, now);
                    return accept;
                });
                jsonResponse(res, 200, publish());
                return;
            }
            case '/api/v1/bridge/registrations': {
                const input = exactWithOptional(body, { hostId: hostIdCheck, publicKey: publicKeyCheck, displayName: textCheck, description: textCheck,
                    osVersion: textCheck, dshVersion: textCheck, bridgeVersion: textCheck }, {
                    fixedOwnerDomainId: fingerprintCheck,
                    endpoint: (v) => validEndpoint(v),
                });
                // An endpoint only has meaning for the domain the host declares; a lonely endpoint is a
                // malformed registration rather than a report that silently drops the domain.
                requirePlatform(input.endpoint === undefined || input.fixedOwnerDomainId !== undefined);
                const { registered, now } = consume(now => {
                    const host = identity();
                    requirePlatform(host.issuer === input.hostId && host.publicKey === input.publicKey, 'auth/invalid');
                    const registered = this.control.registerHost(input);
                    this.versions.recordHostRegistration(registered, now);
                    return { registered, now };
                });
                this.control.noteHostContact(registered.hostId, now);
                jsonResponse(res, 202, registered);
                return;
            }
            case '/api/v1/bridge/control': {
                const input = exact(body, { afterCursor: integerCheck, reconcileOperationIds: (v) => Array.isArray(v) && v.length <= 16 && v.every(operationIdCheck) && new Set(v).size === v.length,
                    waitMs: (v) => integerCheck(v) && v <= 25_000 });
                const { hostId, now } = consume(now => {
                    const hostId = identity().issuer;
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now };
                });
                this.control.noteHostContact(hostId, now);
                const result = await this.poll(req, res, hostId, input.afterCursor, input.reconcileOperationIds, input.waitMs);
                if (!res.destroyed)
                    jsonResponse(res, 200, result);
                return;
            }
            case '/api/v1/bridge/control-acks': {
                const { hostId, now, result } = consume(now => {
                    const hostId = identity().issuer;
                    const ack = this.control.ack(hostId, body);
                    this.versions.recordHostContact(hostId, now);
                    return { hostId, now, result: this.controlResult(hostId, ack, now) };
                });
                this.control.noteHostContact(hostId, now);
                jsonResponse(res, 200, result);
                return;
            }
        }
    }
}
