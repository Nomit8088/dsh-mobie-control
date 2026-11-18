import { createServer } from 'node:http';
import { PlatformApi } from "./platform-api.js";
import { PlatformAuth } from "./platform-auth.js";
import { LeasePermissionError, PlatformHttpError } from "./platform-common.js";
import { PlatformControl } from "./platform-control.js";
import { header, htmlResponse, jsonResponse, originCheck, safeHeaders } from "./platform-http-wire.js";
import { PlatformSigning } from "./platform-signing.js";
import { PlatformStore } from "./platform-store.js";
export function platformServices(store, fixture, signing) {
    const control = new PlatformControl(store, fixture);
    const auth = new PlatformAuth(store, (loginId, accountId, now) => {
        control.projectLoginRevocation(now, accountId, loginId);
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
    }, (accountId, now) => control.projectAccountPolicy(now, accountId));
    return { control, auth };
}
export async function startPlatform(options) {
    if (!originCheck(options.origin))
        throw new TypeError('platform origin must be a canonical Serve HTTPS origin');
    const store = new PlatformStore(options);
    let server;
    try {
        const signing = new PlatformSigning(store, options.signingKey);
        signing.assertActive();
        const { control, auth } = platformServices(store, options.fixture, signing);
        const api = new PlatformApi(store, auth, control, signing);
        const expectedHost = new URL(options.origin).host;
        const listener = server = createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 10_000, requestTimeout: 35_000 }, (req, res) => {
            safeHeaders(res);
            const path = req.url ?? '';
            void (async () => {
                // Serve must preserve the configured Host. Forwarded headers are never authority.
                if (req.socket.remoteAddress !== '127.0.0.1' || header(req, 'host') !== expectedHost)
                    throw new PlatformHttpError('permission/denied');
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
                const failure = error instanceof PlatformHttpError ? error : new PlatformHttpError('authority/unavailable');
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
                    htmlResponse(res, failure.status, `<!doctype html><html lang="en"><meta charset="utf-8"><title>Request failed</title><main><h1>Request failed</h1><p>${failure.code}</p><p><a href="/">Back to console</a></p></main></html>`);
            });
        });
        listener.maxConnections = 256;
        await new Promise((resolve, reject) => {
            listener.once('error', reject);
            listener.listen(options.port, '127.0.0.1', () => { listener.off('error', reject); resolve(); });
        });
        const address = listener.address();
        if (!address || typeof address === 'string')
            throw new Error('platform loopback listener unavailable');
        let closing;
        return { port: address.port, close() {
                closing ??= new Promise(resolve => {
                    listener.close(() => { try {
                        store.close();
                    }
                    finally {
                        resolve();
                    } });
                    listener.closeAllConnections();
                });
                return closing;
            } };
    }
    catch (error) {
        server?.close();
        store.close();
        throw error;
    }
}
