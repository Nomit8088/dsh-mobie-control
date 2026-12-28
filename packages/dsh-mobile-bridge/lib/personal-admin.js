import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isPersonalError } from '@dsh-mobile/protocol';
import { isLoopback } from "./admin.js";
const path = '/api/cetus/personal';
const commands = new Set(['enable', 'disable', 'vpnEnable', 'vpnDisable', 'invite', 'watch', 'cancel', 'decide', 'revoke', 'replace', 'release', 'receipt']);
const maxBytes = 128 * 1024;
const pageLifetime = 5 * 60_000;
function local(request, origin) {
    const { headers, socket, rawHeaders } = request;
    if (request.method !== 'POST' || request.url !== path || socket.destroyed
        || !isLoopback(socket.remoteAddress) || !isLoopback(socket.localAddress)
        || (socket.localAddress === '::1' ? '[::1]' : '127.0.0.1') !== origin.hostname
        || socket.localPort !== Number(origin.port || (origin.protocol === 'https:' ? 443 : 80))
        || headers.host !== origin.host || headers.origin !== origin.origin || headers['sec-fetch-site'] !== 'same-origin'
        || headers['sec-fetch-mode'] !== 'same-origin' || headers['content-type'] !== 'application/json'
        || headers['x-cetus-panel'] !== 'personal-v1' || headers['transfer-encoding'] || headers['content-encoding'])
        return false;
    const seen = new Set();
    for (let i = 0; i < rawHeaders.length; i += 2) {
        const name = rawHeaders[i].toLowerCase();
        if (/^(?:forwarded|via|proxy-|x-forwarded|x-real-ip|x-original-|x-rewrite-|x-proxy-|x-cetus-dev-|upgrade)/.test(name))
            return false;
        if (seen.has(name))
            return false;
        seen.add(name);
    }
    return true;
}
async function body(request) {
    const length = Number(request.headers['content-length']);
    if (!Number.isSafeInteger(length) || length < 2 || length > maxBytes)
        return;
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > length)
            return;
        chunks.push(chunk);
    }
    if (size !== length)
        return;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    const input = JSON.parse(text);
    // The client sends compact JSON. A second spelling, including repeated action or revision keys, is ambiguous.
    if (JSON.stringify(input) === text && typeof input?.action === 'string')
        return input;
}
/** RC1 admits an authenticated Peer before invoking a WebRoute handler. Fetch routes lack the raw socket. */
export function createPersonalAdmin(ctx, service) {
    const web = ctx.webServer;
    if (!web?.register)
        return () => { };
    let origin;
    try {
        origin = new URL(web.getOrigin());
    }
    catch {
        return () => { };
    }
    if (!['http:', 'https:'].includes(origin.protocol) || !['127.0.0.1', '[::1]'].includes(origin.hostname)
        || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
        return () => { };
    const now = service.now ?? (() => performance.now());
    const pages = new Map();
    let active = true;
    const dispose = web.register({ kind: 'exact', path, auth: 'required', async handler(req, res, peer) {
            const reply = (status, payload) => {
                if (res.destroyed || res.writableEnded)
                    return;
                const text = JSON.stringify(payload);
                res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
                res.end(text);
            };
            const forbidden = () => reply(403, { code: 'auth/invalid' });
            const invalid = () => reply(400, { code: 'protocol/args-invalid' });
            // A successful owner-first decision can outlive this HTTP exchange while waiting for the phone's proof.
            const owner = () => active && (res.writableFinished || (!res.destroyed && !req.socket.destroyed)) && peer?.principal?.kind === 'owner'
                && !!peer.id && peer.signal?.aborted === false && new URL(web.getOrigin()).origin === origin.origin;
            try {
                if (!peer || !owner() || !local(req, origin))
                    return forbidden();
                const input = await body(req);
                if (!owner())
                    return forbidden();
                if (!input)
                    return invalid();
                const id = req.headers['x-cetus-page'];
                const proof = req.headers['x-cetus-csrf'];
                const single = Object.keys(input).length === 1;
                if (input.action === 'open') {
                    if (!single || id !== undefined || proof !== undefined)
                        return invalid();
                    for (const [key, entry] of pages)
                        if (entry.peer.signal.aborted || entry.expires <= now())
                            pages.delete(key);
                    if (pages.size >= 32)
                        return reply(429, { code: 'rate/limited' });
                    const pageId = randomBytes(16).toString('base64url');
                    const csrf = randomBytes(32).toString('base64url');
                    pages.set(pageId, { csrf: Buffer.from(csrf), peer, expires: now() + pageLifetime });
                    return reply(200, { pageId, csrf });
                }
                if (typeof id !== 'string' || typeof proof !== 'string' || !/^[\w-]{43}$/.test(proof))
                    return forbidden();
                const page = pages.get(id);
                const live = () => owner() && page && pages.get(id) === page && page.peer === peer && now() < page.expires;
                if (!page || !live() || !timingSafeEqual(page.csrf, Buffer.from(proof)))
                    return forbidden();
                if (input.action === 'close' && single) {
                    pages.delete(id);
                    return reply(200, { closed: true });
                }
                if (input.action === 'status' ? !single : !commands.has(input.action) || !Number.isSafeInteger(input.revision) || Number(input.revision) < 1)
                    return invalid();
                try {
                    const value = await service.execute(input, () => {
                        if (!live())
                            throw Object.assign(new Error('auth/invalid'), { code: 'auth/invalid' });
                    });
                    return live() ? reply(200, value) : forbidden();
                }
                catch (error) {
                    if (!live())
                        return forbidden();
                    const code = error?.code;
                    return reply(code === 'operation/conflict' ? 409 : 400, { code: isPersonalError(code) ? code : 'operation/unknown' });
                }
            }
            catch {
                return invalid();
            }
        } });
    return () => {
        if (!active)
            return;
        active = false;
        pages.clear();
        dispose();
    };
}
