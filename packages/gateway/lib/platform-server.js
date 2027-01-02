import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { APP_EVENT_STREAM_PATH, CONTROL_STREAM_PATH, PLATFORM_BUSINESS_CONNECT_PATH, PLATFORM_IROH_ALLOW_INTERNAL_PATH, isIrohEndpointId, parseBotTailnetRoute } from '@dsh-mobile/protocol';
import { PlatformReleaseCatalog, PlatformReleaseError } from "./platform-release.js";
import { releaseIdIsValid, requireRelease } from "./platform-release-contract.js";
import { MAX_ARTIFACT_BYTES } from "./updates.js";
import { PlatformOverlay } from "./platform-overlay.js";
import { PlatformApi } from "./platform-api.js";
import { PlatformAppEvents } from "./platform-app-events.js";
import { createControlStreamHandler } from "./platform-control-stream.js";
import { PlatformBots } from "./platform-bots.js";
import { PlatformBotPush } from "./platform-bot-push.js";
import { PlatformPush } from "./platform-push.js";
import { PlatformWebhook } from "./platform-webhook.js";
import { PlatformAuth } from "./platform-auth.js";
import { LeasePermissionError, PlatformHttpError, requirePlatform } from "./platform-common.js";
import { PlatformControl } from "./platform-control.js";
import { code, page } from "./platform-console.js";
import { handleConsoleBrandAsset } from "./platform-console-brand.js";
import { exact, header, htmlResponse, jsonBody, jsonResponse, operationIdCheck, originCheck, safeHeaders, tokenCheck } from "./platform-http-wire.js";
import { PlatformSigning } from "./platform-signing.js";
import { PlatformStore } from "./platform-store.js";
import { platformServiceLock, scheduleControlMaintenance } from "./platform-maintenance.js";
import { SigningUnavailableError } from "./trust-authority.js";
/** Planner cadence; each run is idempotent and cheap. */
export const TRUST_PLANNER_INTERVAL_MS = 10 * 60_000;
export function platformServices(store, fixture, signing, hooks) {
    let bots;
    const control = new PlatformControl(store, fixture, signing && (() => signing.hostPolicySigningDeadline()), (now, accountId, registrationId, restrictive, parentOperationId) => {
        bots?.projectPhoneChange(now, accountId, registrationId, restrictive, parentOperationId);
        if (restrictive)
            hooks?.onPhoneRevoked?.(registrationId);
    });
    bots = new PlatformBots(store, control, signing);
    const activeBots = bots;
    const auth = new PlatformAuth(store, (loginId, accountId, now, parentOperationId) => {
        control.projectLoginRevocation(now, accountId, loginId, now, parentOperationId);
        activeBots.projectLoginRevocation(now, accountId, loginId, now, parentOperationId);
        hooks?.onLoginRevoked?.(loginId);
        if (!signing)
            return;
        for (const revocation of control.loginRevocations(loginId)) {
            try {
                signing.issue({ schemaVersion: 1, purpose: 'login-revocation', payload: revocation }, { kind: 'host', hostId: revocation.hostId }, revocation.operationId);
            }
            catch (error) {
                if (!(error instanceof PlatformHttpError) || (error.code !== 'authority/unavailable' && error.code !== 'authority/signing-unavailable'))
                    throw error;
                // Local denial and a durable outbox take precedence when operator signing is unavailable.
                store.audit(now, 'revocation.signing-pending', 'local:signer', revocation.operationId);
            }
        }
        for (const revocation of activeBots.loginRevocations(loginId)) {
            try {
                signing.signBotLoginRevocation(revocation, revocation.operationId);
            }
            catch (error) {
                if (!(error instanceof PlatformHttpError) || (error.code !== 'authority/unavailable' && error.code !== 'authority/signing-unavailable'))
                    throw error;
                store.audit(now, 'bot.revocation.signing-pending', 'local:signer', revocation.operationId);
            }
        }
    }, (accountId, now, parentOperationId) => {
        control.projectAccountPolicy(now, accountId, parentOperationId);
        activeBots.projectAccountPolicy(now, accountId, parentOperationId);
        hooks?.onAccountChanged?.(accountId);
    }, (accountId, now) => activeBots.projectGroupDisplayName(accountId, now));
    return { control, auth, bots: activeBots };
}
const validDistributionPath = (path) => /^\/v1\/updates\/(?:[A-Za-z0-9_-]+\/){0,2}[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(path);
export const DEFAULT_PLATFORM_TIMEOUTS = { headersMs: 10_000, requestMs: 35_000, uploadMs: 600_000, downloadMs: 600_000 };
function timeoutValue(label, value, fallback) {
    if (value === undefined)
        return fallback;
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new TypeError(`platform ${label} timeout must be a positive integer of milliseconds`);
    }
    return value;
}
const releaseUploadPath = (path) => /^\/console\/releases\/items\/[A-Za-z0-9_-]{1,128}\/(?:apk|manifest)$/.test(path);
const apkUploadPath = /^\/api\/v1\/releases\/items\/([A-Za-z0-9_-]{1,128})\/apk$/;
const appManifestUploadPath = /^\/api\/v1\/releases\/items\/([A-Za-z0-9_-]{1,128})\/manifest$/;
const appOperationStatusPath = /^\/api\/v1\/releases\/app\/operations\/(op_[A-Za-z0-9_-]{22})$/;
const stageAppApkPath = '/api/v1/releases/app/apk';
const publishAppPath = '/api/v1/releases/app/publish';
// The server-level requestTimeout admits the largest upload, so the shorter
// control-plane budget is enforced per request: a client that has not delivered
// the full request body within requestMs loses the connection.
function limitRequestBody(req, res, ms) {
    const timer = setTimeout(() => { if (!req.complete)
        req.destroy(); }, ms);
    timer.unref();
    const clear = () => clearTimeout(timer);
    req.once('end', clear);
    req.once('close', clear);
    res.once('finish', clear);
    res.once('close', clear);
}
// Bound how long a download response may stay open, independent of the request budget.
function limitResponseStream(res, ms) {
    const timer = setTimeout(() => { if (!res.writableEnded)
        res.destroy(); }, ms);
    timer.unref();
    const clear = () => clearTimeout(timer);
    res.once('finish', clear);
    res.once('close', clear);
}
async function listen(server, port, host) {
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(); });
    });
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('platform listener unavailable');
    return address.port;
}
function stop(server) {
    return new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
    });
}
export function parseBotTailnetRoutes(value) {
    const routes = new Map();
    if (!value?.trim())
        return routes;
    const invalid = new TypeError('CETUS_BOT_TAILNET_ROUTES must contain a JSON array of valid, unique Bot node routes');
    let entries;
    try {
        entries = JSON.parse(value);
    }
    catch {
        throw invalid;
    }
    if (!Array.isArray(entries))
        throw invalid;
    for (const entry of entries) {
        const route = parseBotTailnetRoute(entry);
        if (!route || routes.has(route.nodeId))
            throw invalid;
        routes.set(route.nodeId, route);
    }
    return routes;
}
export async function startPlatform(options) {
    if (!originCheck(options.origin))
        throw new TypeError('platform origin must be a canonical public HTTPS DNS origin');
    const botTailnetRoutes = parseBotTailnetRoutes(options.botTailnetRoutes);
    const uploadKey = options.distribution?.apkUploadKey;
    if (uploadKey !== undefined && !tokenCheck(uploadKey)) {
        throw new TypeError('APK upload key must be a base64url-encoded 32-byte token');
    }
    const appReleaseKey = options.distribution?.appReleaseKey;
    if (appReleaseKey !== undefined && !tokenCheck(appReleaseKey)) {
        throw new TypeError('App release key must be a base64url-encoded 32-byte token');
    }
    if (uploadKey !== undefined && appReleaseKey !== undefined && uploadKey === appReleaseKey) {
        throw new TypeError('App release key must differ from the APK upload key');
    }
    const expectedUploadKey = uploadKey === undefined ? undefined : Buffer.from(uploadKey, 'ascii');
    const expectedAppReleaseKey = appReleaseKey === undefined ? undefined : Buffer.from(appReleaseKey, 'ascii');
    const timeouts = {
        headersMs: timeoutValue('headers', options.timeouts?.headersMs, DEFAULT_PLATFORM_TIMEOUTS.headersMs),
        requestMs: timeoutValue('request', options.timeouts?.requestMs, DEFAULT_PLATFORM_TIMEOUTS.requestMs),
        uploadMs: timeoutValue('upload', options.timeouts?.uploadMs, DEFAULT_PLATFORM_TIMEOUTS.uploadMs),
        downloadMs: timeoutValue('download', options.timeouts?.downloadMs, DEFAULT_PLATFORM_TIMEOUTS.downloadMs),
    };
    const store = new PlatformStore(options);
    const overlay = new PlatformOverlay(store, options.overlayCloud);
    const listeners = [];
    let stopStreams;
    let appEvents;
    let releases;
    let serviceLock;
    try {
        serviceLock = platformServiceLock(options.dbPath);
        const signing = new PlatformSigning(store, options.signingKey);
        // Fails closed only when the root itself is unusable; key generation and re-signing are automatic.
        signing.initialize();
        const { control, auth, bots } = platformServices(store, options.fixture, signing, {
            onLoginRevoked: loginSessionId => appEvents?.disconnectLogin(loginSessionId),
            onAccountChanged: accountId => appEvents?.disconnectAccount(accountId),
            onPhoneRevoked: registrationId => appEvents?.disconnectRegistration(registrationId),
        });
        if (options.distribution) {
            releases = new PlatformReleaseCatalog(store, options.distribution.root, options.distribution.updatePublicKey, { apkSignature: options.distribution.apkSignature, releasePublicKey: options.distribution.releasePublicKey,
                botRepositories: options.distribution.botRepositories });
            releases.recover();
        }
        const expectedHost = new URL(options.origin).host;
        const localAppEvents = appEvents = new PlatformAppEvents(store, auth, control, bots, { expectedHost });
        bots.groups.onMembershipRevoked = (groupId, accountIds, now) => localAppEvents.revokeGroupMembers(groupId, accountIds, now);
        const webhooks = new PlatformWebhook(store, control, {
            ...options.webhookPush,
            hasOnlineAppStream: accountId => localAppEvents.hasOnlineAppStream(accountId),
        });
        const push = new PlatformPush(store, control, options.pushProvider, webhooks, localAppEvents);
        const botPush = new PlatformBotPush(store, control, bots, options.pushProvider, webhooks, localAppEvents);
        const api = new PlatformApi(store, auth, control, signing, releases, overlay, push, bots, botPush, {
            skillLibrary: options.skillLibrary === true,
            botTailnetRoutes,
            appEvents: localAppEvents,
        });
        api.upgrades.recover();
        const serverOptions = { maxHeaderSize: 16 * 1024, headersTimeout: timeouts.headersMs,
            requestTimeout: Math.max(timeouts.requestMs, timeouts.uploadMs) };
        const listener = createServer(serverOptions, (req, res) => {
            safeHeaders(res);
            const path = req.url ?? '';
            const apkUpload = apkUploadPath.exec(path);
            const appManifestUpload = appManifestUploadPath.exec(path);
            const appOperationStatus = appOperationStatusPath.exec(path);
            const stageAppApk = path === stageAppApkPath;
            if (releases !== undefined && validDistributionPath(path))
                limitResponseStream(res, timeouts.downloadMs);
            else if (releaseUploadPath(path)
                || ((expectedUploadKey || expectedAppReleaseKey) && (apkUpload || stageAppApk) && req.method === 'POST')
                || (expectedAppReleaseKey && appManifestUpload && req.method === 'POST')) {
                req.setTimeout(timeouts.uploadMs, () => req.destroy());
            }
            else
                limitRequestBody(req, res, timeouts.requestMs);
            void (async () => {
                // Loopback-only internal allowlist check for same-host `cetus-iroh-relay` (never exposed via Caddy).
                if (req.method === 'GET' && path.startsWith(`${PLATFORM_IROH_ALLOW_INTERNAL_PATH}?`)
                    && (req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1' || req.socket.remoteAddress === '::ffff:127.0.0.1')) {
                    const expectedRelayToken = process.env.CETUS_IROH_RELAY_TOKEN?.trim();
                    if (expectedRelayToken) {
                        const supplied = header(req, 'x-cetus-relay-token') ?? '';
                        const a = Buffer.from(expectedRelayToken, 'utf8');
                        const b = Buffer.from(supplied, 'utf8');
                        if (a.length !== b.length || !timingSafeEqual(a, b)) {
                            jsonResponse(res, 403, { allowed: false });
                            return;
                        }
                    }
                    const parsedUrl = new URL(path, 'http://127.0.0.1');
                    const endpointId = parsedUrl.searchParams.get('endpointId') ?? '';
                    const allowed = isIrohEndpointId(endpointId) && api.isIrohEndpointAllowed(endpointId);
                    jsonResponse(res, 200, { allowed });
                    return;
                }
                // The reverse proxy must preserve the configured Host. Forwarded headers are never authority.
                if (req.socket.remoteAddress !== '127.0.0.1' || header(req, 'host') !== expectedHost)
                    throw new PlatformHttpError('permission/denied');
                if (await handleConsoleBrandAsset(req, res, path))
                    return;
                if (releases && validDistributionPath(path) && releases.handlePublic(req, res, path, 'platform'))
                    return;
                if (path.includes('//') || !/^\/(?:[A-Za-z0-9_/-]*[A-Za-z0-9_-])?$/.test(path))
                    throw new PlatformHttpError('request/invalid');
                if (apkUpload || stageAppApk) {
                    requirePlatform(releases && (stageAppApk ? (expectedUploadKey || expectedAppReleaseKey) : expectedUploadKey) && req.method === 'POST', 'resource/not-found');
                    const authorize = () => {
                        const supplied = /^Bearer (\S+)$/i.exec(header(req, 'authorization') ?? '')?.[1];
                        const matchesUpload = Boolean(expectedUploadKey && tokenCheck(supplied) && timingSafeEqual(expectedUploadKey, Buffer.from(supplied, 'ascii')));
                        const matchesRelease = Boolean(expectedAppReleaseKey && tokenCheck(supplied) && timingSafeEqual(expectedAppReleaseKey, Buffer.from(supplied, 'ascii')));
                        requirePlatform(apkUpload ? matchesUpload : matchesUpload || matchesRelease, 'auth/invalid');
                    };
                    const supplied = /^Bearer (\S+)$/i.exec(header(req, 'authorization') ?? '')?.[1];
                    const matchesUpload = Boolean(expectedUploadKey && tokenCheck(supplied) && timingSafeEqual(expectedUploadKey, Buffer.from(supplied, 'ascii')));
                    const matchesRelease = Boolean(expectedAppReleaseKey && stageAppApk && tokenCheck(supplied) && timingSafeEqual(expectedAppReleaseKey, Buffer.from(supplied, 'ascii')));
                    requirePlatform(matchesUpload || matchesRelease, 'auth/invalid');
                    const actor = matchesRelease ? 'service:app-release-key' : 'service:apk-upload-key';
                    if (apkUpload) {
                        await releases.upload(apkUpload[1], 'apk', req, actor, authorize);
                        jsonResponse(res, 200, { stored: true });
                    }
                    else {
                        authorize();
                        requireRelease(header(req, 'content-type') === 'application/vnd.android.package-archive', 'release/upload-content-type', 415);
                        const length = header(req, 'content-length');
                        requireRelease(length !== undefined, 'release/upload-length-required', 411);
                        const sizeBytes = Number(length);
                        requireRelease(sizeBytes <= MAX_ARTIFACT_BYTES, 'release/upload-too-large', 413);
                        requireRelease(Number.isSafeInteger(sizeBytes) && sizeBytes > 0, 'release/upload-invalid');
                        const sha256 = header(req, 'x-cetus-apk-sha256');
                        requireRelease(sha256 && /^[0-9a-f]{64}$/.test(sha256), 'release/upload-invalid-digest');
                        const versionCode = header(req, 'x-cetus-version-code');
                        requireRelease(versionCode && /^[1-9]\d*$/.test(versionCode), 'release/invalid-version-code');
                        const receipt = await releases.stageAppApk(header(req, 'x-cetus-version'), Number(versionCode), { sha256, sizeBytes }, req, actor, authorize);
                        jsonResponse(res, 200, receipt);
                    }
                    return;
                }
                if (appManifestUpload) {
                    requirePlatform(releases && expectedAppReleaseKey && req.method === 'POST', 'resource/not-found');
                    const authorize = () => {
                        const supplied = /^Bearer (\S+)$/i.exec(header(req, 'authorization') ?? '')?.[1];
                        requirePlatform(tokenCheck(supplied) && timingSafeEqual(expectedAppReleaseKey, Buffer.from(supplied, 'ascii')), 'auth/invalid');
                    };
                    authorize();
                    requireRelease(header(req, 'content-type') === 'application/octet-stream', 'release/upload-content-type', 415);
                    await releases.upload(appManifestUpload[1], 'manifest', req, 'service:app-release-key', authorize);
                    jsonResponse(res, 200, { stored: true });
                    return;
                }
                if (path === publishAppPath) {
                    requirePlatform(releases && expectedAppReleaseKey && req.method === 'POST', 'resource/not-found');
                    const authorize = () => {
                        const supplied = /^Bearer (\S+)$/i.exec(header(req, 'authorization') ?? '')?.[1];
                        requirePlatform(tokenCheck(supplied) && timingSafeEqual(expectedAppReleaseKey, Buffer.from(supplied, 'ascii')), 'auth/invalid');
                    };
                    authorize();
                    const input = exact(await jsonBody(req), { releaseId: (value) => releaseIdIsValid(value), operationId: operationIdCheck });
                    try {
                        const operation = await releases.publishApp(input.releaseId, input.operationId, 'service:app-release-key', authorize);
                        jsonResponse(res, 200, operation);
                    }
                    catch (error) {
                        if (error instanceof PlatformReleaseError && error.code === 'release/unknown') {
                            const operation = releases.getOperation(input.operationId);
                            requireRelease(operation.product === 'app' && operation.actor === 'service:app-release-key', 'release/operation-not-found', 404);
                            jsonResponse(res, 503, { error: error.code, operationId: operation.operationId, phase: operation.phase });
                            return;
                        }
                        throw error;
                    }
                    return;
                }
                if (appOperationStatus) {
                    requirePlatform(releases && expectedAppReleaseKey && req.method === 'GET', 'resource/not-found');
                    const authorize = () => {
                        const supplied = /^Bearer (\S+)$/i.exec(header(req, 'authorization') ?? '')?.[1];
                        requirePlatform(tokenCheck(supplied) && timingSafeEqual(expectedAppReleaseKey, Buffer.from(supplied, 'ascii')), 'auth/invalid');
                    };
                    authorize();
                    const operation = releases.getOperation(appOperationStatus[1]);
                    requireRelease(operation.product === 'app' && operation.actor === 'service:app-release-key', 'release/operation-not-found', 404);
                    jsonResponse(res, 200, operation);
                    return;
                }
                await api.handle(req, res, path);
            })().catch((error) => {
                if (res.destroyed)
                    return;
                if (res.headersSent) {
                    res.destroy();
                    return;
                }
                const failure = error instanceof PlatformHttpError || error instanceof PlatformReleaseError
                    ? error : new PlatformHttpError('authority/unavailable');
                if (!req.complete)
                    res.setHeader('Connection', 'close');
                if (failure.status === 429)
                    res.setHeader('Retry-After', '60');
                if (failure instanceof SigningUnavailableError)
                    res.setHeader('Retry-After', '300');
                if (path.startsWith('/api/') || !/^\/[A-Za-z0-9_/-]*$/.test(path)) {
                    const detail = (path === '/api/v1/business-leases' || path === PLATFORM_BUSINESS_CONNECT_PATH) && failure instanceof LeasePermissionError
                        ? { reason: failure.reason } : failure instanceof SigningUnavailableError ? { reason: failure.reason } : {};
                    jsonResponse(res, failure.status, { error: failure.code, ...detail });
                }
                else {
                    const retry = path === '/login' || path === '/activate' || path === '/reset' ? path
                        : path === '/me/password' ? '/me#change-password' : null;
                    const help = failure.status === 429 ? '操作过于频繁，请至少等 60 秒再试。'
                        : failure.status >= 500 && req.method === 'POST' ? '未能确认操作结果。请先重新登录并查询原记录，避免重复提交。'
                            : path === '/login' ? '请核对用户名和密码。首次登录请先激活账号。'
                                : path === '/activate' || path === '/reset' ? '请核对一次性凭据的用途、有效期和新密码长度。已使用的凭据不能重复使用。'
                                    : path === '/me/password' ? '请重新验证当前登录、原密码和新密码长度。'
                                        : failure.status === 403 ? '当前身份或表单已失效，请核对权限并重新打开原页面。'
                                            : failure.status === 401 ? '登录已失效，请重新登录。' : '请核对对象和当前状态。';
                    htmlResponse(res, failure.status, page('请求未完成', `<p role="alert" tabindex="-1" autofocus>${help} ${code(failure.code)}</p>
            <div class="actions">${retry ? `<a href="${retry}">返回重填</a>` : ''}${retry !== '/login' ? '<a href="/login">重新登录</a>' : ''}<a href="/">返回管理台</a></div>`));
                }
            });
        });
        listener.maxConnections = 256;
        const controlStream = createControlStreamHandler(api, expectedHost);
        listener.on('upgrade', (req, socket, head) => {
            if (req.url === CONTROL_STREAM_PATH) {
                controlStream.handleUpgrade(req, socket, head);
            }
            else if (req.url === APP_EVENT_STREAM_PATH) {
                localAppEvents.handleUpgrade(req, socket, head);
            }
            else {
                socket.on('error', () => socket.destroy());
                socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
            }
        });
        stopStreams = () => {
            controlStream.close();
            localAppEvents.close();
        };
        listeners.push(listener);
        const port = await listen(listener, options.port, '127.0.0.1');
        let distributionPort;
        const https = options.distribution?.https;
        if (https && releases) {
            const catalog = releases;
            const distributionHandler = (req, res) => {
                safeHeaders(res);
                limitResponseStream(res, timeouts.downloadMs);
                const path = req.url ?? '';
                void (async () => {
                    if (validDistributionPath(path) && catalog.handlePublic(req, res, path, 'distribution'))
                        return;
                    jsonResponse(res, 404, { error: 'not-published' });
                })().catch(error => {
                    if (res.destroyed)
                        return;
                    if (res.headersSent) {
                        res.destroy();
                        return;
                    }
                    const failure = error instanceof PlatformReleaseError ? error : new PlatformHttpError('authority/unavailable');
                    jsonResponse(res, failure.status, { error: failure.code });
                });
            };
            const publicServer = createHttpsServer({ ...serverOptions, ...https.tls }, distributionHandler);
            publicServer.maxConnections = 256;
            listeners.push(publicServer);
            distributionPort = await listen(publicServer, https.port, https.host);
        }
        overlay.start();
        push.start();
        botPush.start();
        localAppEvents.start();
        const plannerInterval = options.trustPlannerIntervalMs ?? TRUST_PLANNER_INTERVAL_MS;
        const runPlanner = () => {
            try {
                const result = signing.trust.run();
                if (result.changed)
                    webhooks.notifyTrustHealth(result.previousLevel, result.status);
            }
            catch { /* recorded by the authority; the next round retries */ }
        };
        const maintenance = scheduleControlMaintenance(options);
        const upgradeTimer = setInterval(() => {
            try {
                api.upgrades.recover();
            }
            catch { /* Retry when trusted storage and time are available. */ }
        }, 30_000);
        upgradeTimer.unref();
        const plannerTimer = plannerInterval > 0 ? setInterval(runPlanner, plannerInterval) : undefined;
        plannerTimer?.unref();
        let closing;
        return { port, distributionPort, timeouts, close() {
                stopStreams?.();
                clearInterval(maintenance);
                clearInterval(upgradeTimer);
                if (plannerTimer)
                    clearInterval(plannerTimer);
                closing ??= Promise.all([...listeners.map(stop), push.close(), botPush.close(), overlay.close()]).then(() => {
                    try {
                        releases?.close();
                    }
                    finally {
                        store.close();
                        serviceLock?.close();
                    }
                });
                return closing;
            } };
    }
    catch (error) {
        stopStreams?.();
        await Promise.all(listeners.map(stop));
        try {
            releases?.close();
        }
        finally {
            store.close();
            serviceLock?.close();
        }
        throw error;
    }
}
