import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { PlatformReleaseCatalog, PlatformReleaseError } from "./platform-release.js";
import { PlatformOverlay } from "./platform-overlay.js";
import { PlatformApi } from "./platform-api.js";
import { PlatformAuth } from "./platform-auth.js";
import { LeasePermissionError, PlatformHttpError } from "./platform-common.js";
import { PlatformControl } from "./platform-control.js";
import { code, page } from "./platform-console.js";
import { handleConsoleBrandAsset } from "./platform-console-brand.js";
import { header, htmlResponse, jsonResponse, originCheck, safeHeaders } from "./platform-http-wire.js";
import { PlatformSigning } from "./platform-signing.js";
import { PlatformStore } from "./platform-store.js";
export function platformServices(store, fixture, signing) {
    const control = new PlatformControl(store, fixture);
    const auth = new PlatformAuth(store, (loginId, accountId, now, parentOperationId) => {
        control.projectLoginRevocation(now, accountId, loginId, now, parentOperationId);
        if (!signing)
            return;
        for (const revocation of control.loginRevocations(loginId)) {
            try {
                signing.issue({ schemaVersion: 1, purpose: 'login-revocation', payload: revocation }, { kind: 'host', hostId: revocation.hostId }, revocation.operationId);
            }
            catch (error) {
                if (!(error instanceof PlatformHttpError) || error.code !== 'authority/unavailable')
                    throw error;
                // Local denial and a durable outbox take precedence when operator signing is unavailable.
                store.audit(now, 'revocation.signing-pending', 'local:signer', revocation.operationId);
            }
        }
    }, (accountId, now, parentOperationId) => control.projectAccountPolicy(now, accountId, parentOperationId));
    return { control, auth };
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
export async function startPlatform(options) {
    if (!originCheck(options.origin))
        throw new TypeError('platform origin must be a canonical public HTTPS DNS origin');
    const timeouts = {
        headersMs: timeoutValue('headers', options.timeouts?.headersMs, DEFAULT_PLATFORM_TIMEOUTS.headersMs),
        requestMs: timeoutValue('request', options.timeouts?.requestMs, DEFAULT_PLATFORM_TIMEOUTS.requestMs),
        uploadMs: timeoutValue('upload', options.timeouts?.uploadMs, DEFAULT_PLATFORM_TIMEOUTS.uploadMs),
        downloadMs: timeoutValue('download', options.timeouts?.downloadMs, DEFAULT_PLATFORM_TIMEOUTS.downloadMs),
    };
    const store = new PlatformStore(options);
    const overlay = new PlatformOverlay(store, options.overlayCloud);
    const listeners = [];
    let releases;
    try {
        const signing = new PlatformSigning(store, options.signingKey);
        signing.assertActive();
        const { control, auth } = platformServices(store, options.fixture, signing);
        if (options.distribution) {
            releases = new PlatformReleaseCatalog(store, options.distribution.root, options.distribution.updatePublicKey, { apkSignature: options.distribution.apkSignature });
            releases.recover();
        }
        const api = new PlatformApi(store, auth, control, signing, releases, overlay);
        const expectedHost = new URL(options.origin).host;
        const serverOptions = { maxHeaderSize: 16 * 1024, headersTimeout: timeouts.headersMs,
            requestTimeout: Math.max(timeouts.requestMs, timeouts.uploadMs) };
        const listener = createServer(serverOptions, (req, res) => {
            safeHeaders(res);
            const path = req.url ?? '';
            if (releases !== undefined && validDistributionPath(path))
                limitResponseStream(res, timeouts.downloadMs);
            else if (releaseUploadPath(path))
                req.setTimeout(timeouts.uploadMs, () => req.destroy());
            else
                limitRequestBody(req, res, timeouts.requestMs);
            void (async () => {
                // The reverse proxy must preserve the configured Host. Forwarded headers are never authority.
                if (req.socket.remoteAddress !== '127.0.0.1' || header(req, 'host') !== expectedHost)
                    throw new PlatformHttpError('permission/denied');
                if (await handleConsoleBrandAsset(req, res, path))
                    return;
                if (releases && validDistributionPath(path) && await releases.handlePublic(req, res, path))
                    return;
                if (path.includes('//') || !/^\/(?:[A-Za-z0-9_/-]*[A-Za-z0-9_-])?$/.test(path))
                    throw new PlatformHttpError('request/invalid');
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
                if (path.startsWith('/api/') || !/^\/[A-Za-z0-9_/-]*$/.test(path)) {
                    const detail = path === '/api/v1/business-leases' && failure instanceof LeasePermissionError
                        ? { reason: failure.reason } : {};
                    jsonResponse(res, failure.status, { error: failure.code, ...detail });
                }
                else
                    htmlResponse(res, failure.status, page('请求未完成', `<p>${code(failure.code)}</p><p><a href="/">返回管理台</a></p>`));
            });
        });
        listener.maxConnections = 256;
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
                    if (validDistributionPath(path) && await catalog.handlePublic(req, res, path))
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
        let closing;
        return { port, distributionPort, timeouts, close() {
                closing ??= Promise.all(listeners.map(stop)).then(async () => {
                    await overlay.close();
                    try {
                        releases?.close();
                    }
                    finally {
                        store.close();
                    }
                });
                return closing;
            } };
    }
    catch (error) {
        await Promise.all(listeners.map(stop));
        try {
            releases?.close();
        }
        finally {
            store.close();
        }
        throw error;
    }
}
