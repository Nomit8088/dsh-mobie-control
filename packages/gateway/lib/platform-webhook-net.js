import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { WEBHOOK_MAX_URL_LENGTH } from '@dsh-mobile/protocol';
const MAX_RESPONSE_BYTES = 8 * 1024;
export const WEBHOOK_REQUEST_TIMEOUT_MS = 8_000;
const BLOCKED_HOSTNAME_SUFFIXES = [
    '.localhost',
    '.local',
    '.internal',
    '.lan',
    '.home',
    '.arpa',
    '.ts.net',
    '.localdomain',
    '.corp',
    '.intranet',
    '.private',
];
const BLOCKED_HIGH_PORTS = new Set([
    1080, // SOCKS
    1433, // MSSQL
    1521, // Oracle
    2049, // NFS
    2375, // Docker
    2376, // Docker TLS
    3306, // MySQL
    3389, // RDP
    5432, // PostgreSQL
    5900, // VNC
    6379, // Redis
    6380, // Redis TLS
    9200, // Elasticsearch
    9300, // Elasticsearch transport
    11211, // Memcached
    27017, // MongoDB
    27018, // MongoDB
    27019, // MongoDB
]);
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f-\u009f\ud800-\udfff]/u;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PUBLIC_TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
export function isAllowedWebhookPort(port) {
    if (!Number.isInteger(port))
        return false;
    if (port === 443)
        return true;
    return port >= 1024 && port <= 65535 && !BLOCKED_HIGH_PORTS.has(port);
}
export function isPublicDnsHostname(hostname) {
    const lower = hostname.toLowerCase();
    if (!lower || lower.length > 253 || lower.endsWith('.') || lower.startsWith('.'))
        return false;
    if (lower.startsWith('[') || lower.endsWith(']') || isIP(lower) !== 0)
        return false;
    if (lower === 'localhost' || BLOCKED_HOSTNAME_SUFFIXES.some(suffix => lower.endsWith(suffix)))
        return false;
    const labels = lower.split('.');
    if (labels.length < 2)
        return false;
    if (!labels.every(label => DNS_LABEL.test(label)))
        return false;
    const tld = labels[labels.length - 1];
    return PUBLIC_TLD.test(tld);
}
/** Strict static URL validation: HTTPS only, public DNS hostname, allowed port, no credentials/fragment. */
export function parseWebhookUrl(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > WEBHOOK_MAX_URL_LENGTH)
        return null;
    if (raw !== raw.trim() || CONTROL_OR_SPACE.test(raw))
        return null;
    let parsed;
    try {
        parsed = new URL(raw);
    }
    catch {
        return null;
    }
    if (parsed.protocol !== 'https:')
        return null;
    if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '')
        return null;
    if (!isPublicDnsHostname(parsed.hostname))
        return null;
    const port = parsed.port === '' ? 443 : Number(parsed.port);
    if (!isAllowedWebhookPort(port))
        return null;
    return parsed;
}
function parseIpv4Parts(ip) {
    const parts = ip.split('.');
    if (parts.length !== 4)
        return null;
    const nums = [];
    for (const part of parts) {
        if (!/^(?:0|[1-9]\d{0,2})$/.test(part))
            return null;
        const n = Number(part);
        if (n < 0 || n > 255)
            return null;
        nums.push(n);
    }
    return [nums[0], nums[1], nums[2], nums[3]];
}
function isPublicIpv4(ip) {
    const parts = parseIpv4Parts(ip);
    if (!parts)
        return false;
    const [a, b, c] = parts;
    if (a === 0)
        return false; // 0.0.0.0/8
    if (a === 10)
        return false; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127)
        return false; // 100.64.0.0/10 (CGNAT / Tailscale)
    if (a === 127)
        return false; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254)
        return false; // 169.254.0.0/16 link-local / IMDS
    if (a === 172 && b >= 16 && b <= 31)
        return false; // 172.16.0.0/12
    if (a === 192 && b === 0 && c === 0)
        return false; // 192.0.0.0/24
    if (a === 192 && b === 0 && c === 2)
        return false; // 192.0.2.0/24 TEST-NET-1
    if (a === 192 && b === 88 && c === 99)
        return false; // 192.88.99.0/24 6to4 relay
    if (a === 192 && b === 168)
        return false; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19))
        return false; // 198.18.0.0/15 benchmarking
    if (a === 198 && b === 51 && c === 100)
        return false; // 198.51.100.0/24 TEST-NET-2
    if (a === 203 && b === 0 && c === 113)
        return false; // 203.0.113.0/24 TEST-NET-3
    if (a >= 224)
        return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved & broadcast
    return true;
}
function expandIpv6(raw) {
    const zoneIndex = raw.indexOf('%');
    const ip = zoneIndex === -1 ? raw.toLowerCase() : raw.slice(0, zoneIndex).toLowerCase();
    const doubleColon = ip.split('::');
    if (doubleColon.length > 2)
        return null;
    const parseSide = (side) => {
        if (!side)
            return [];
        const tokens = side.split(':');
        const out = [];
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.includes('.')) {
                if (i !== tokens.length - 1)
                    return null;
                const v4 = parseIpv4Parts(token);
                if (!v4)
                    return null;
                out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
            }
            else {
                if (!/^[0-9a-f]{1,4}$/.test(token))
                    return null;
                out.push(Number.parseInt(token, 16));
            }
        }
        return out;
    };
    const left = parseSide(doubleColon[0]);
    const right = doubleColon.length === 2 ? parseSide(doubleColon[1]) : [];
    if (!left || !right)
        return null;
    if (doubleColon.length === 1)
        return left.length === 8 ? left : null;
    const missing = 8 - left.length - right.length;
    if (missing < 1)
        return null;
    return [...left, ...new Array(missing).fill(0), ...right];
}
function isPublicIpv6(ip) {
    const groups = expandIpv6(ip);
    if (!groups)
        return false;
    const [g0, g1] = groups;
    // Fail-closed: only Global Unicast 2000::/3 is eligible.
    // This automatically excludes ::, ::1, ::ffff:0:0/96 (IPv4-mapped), 64:ff9b::/96 (NAT64),
    // 100::/64, fc00::/7 (ULA including Tailscale fd7a:115c:a1e0::/48), fe80::/10, and ff00::/8.
    if ((g0 & 0xe000) !== 0x2000)
        return false;
    if (g0 === 0x2001 && g1 === 0x0db8)
        return false; // 2001:db8::/32 documentation
    if (g0 === 0x2001 && g1 === 0x0000)
        return false; // 2001::/32 Teredo
    if (g0 === 0x2001 && g1 === 0x0002 && groups[2] === 0)
        return false; // 2001:2::/48 benchmarking
    if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0010)
        return false; // 2001:10::/28 ORCHID
    if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0020)
        return false; // 2001:20::/28 ORCHIDv2
    if (g0 === 0x2002)
        return false; // 2002::/16 6to4
    return true;
}
/** Returns true only for globally routable public unicast IPv4/IPv6 addresses. */
export function isPublicUnicastIp(ip) {
    const family = isIP(ip);
    if (family === 4)
        return isPublicIpv4(ip);
    if (family === 6)
        return isPublicIpv6(ip);
    return false;
}
/** Redact tokens in path segments and query parameter values for UI display and safe logging. */
export function maskWebhookUrl(raw) {
    const parsed = parseWebhookUrl(raw);
    if (!parsed)
        return 'https://invalid';
    const segments = parsed.pathname.split('/').map((segment, index, arr) => {
        if (!segment)
            return '';
        const isLast = index === arr.length - 1;
        // Mask long opaque segments (hook IDs, Bark keys, tokens)
        if (segment.length >= 12 || (isLast && segment.length >= 6 && !/^(?:send|push|hook|message|webhook|notify)$/i.test(segment))) {
            const tail = segment.length >= 8 ? segment.slice(-4) : '';
            return `****${tail}`;
        }
        return segment;
    });
    const maskedPath = segments.join('/') || '/';
    const keys = [...new Set([...parsed.searchParams.keys()])];
    const maskedQuery = keys.length ? `?${keys.map(k => `${encodeURIComponent(k)}=****`).join('&')}` : '';
    return `${parsed.origin}${maskedPath}${maskedQuery}`;
}
function parseRetryAfter(value) {
    const single = Array.isArray(value) ? value[0] : value;
    if (!single)
        return undefined;
    const trimmed = single.trim();
    const ms = /^\d{1,10}$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - Date.now();
    return Number.isFinite(ms) ? Math.max(0, Math.trunc(ms)) : undefined;
}
function classifyNetworkError(error) {
    if (error instanceof Error) {
        if (error.name === 'AbortError' || error.name === 'TimeoutError')
            return 'timeout';
        const code = error.code ?? '';
        if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT')
            return 'timeout';
        if (code.startsWith('ERR_TLS_') || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN'
            || code === 'CERT_HAS_EXPIRED' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
            || code === 'ERR_TLS_CERT_ALTNAME_INVALID')
            return 'tls_error';
    }
    return 'network_error';
}
const defaultResolver = async (hostname) => {
    const records = await dnsLookup(hostname, { all: true, verbatim: true });
    return records.filter((r) => r.family === 4 || r.family === 6);
};
/**
 * SSRF-hardened HTTPS transport:
 * 1. Re-validates URL statically on every send.
 * 2. Resolves all DNS A/AAAA records and verifies EVERY resolved IP is public unicast.
 * 3. Pins the verified IP in the TLS connection lookup while preserving SNI and cert hostname check (no DNS rebinding).
 * 4. Never follows 3xx redirects; enforces bounded timeout and 8 KiB response cap.
 */
export function createSecureWebhookTransport(options = {}) {
    const resolveHost = options.resolve ?? defaultResolver;
    const timeoutMs = options.timeoutMs ?? WEBHOOK_REQUEST_TIMEOUT_MS;
    return {
        async send(req, outerSignal) {
            const parsed = parseWebhookUrl(req.url);
            if (!parsed)
                return { ok: false, errorCode: 'ssrf_blocked' };
            const signal = AbortSignal.any([outerSignal, AbortSignal.timeout(timeoutMs)]);
            if (signal.aborted)
                return { ok: false, errorCode: 'timeout' };
            let records;
            try {
                records = await resolveHost(parsed.hostname);
            }
            catch {
                return { ok: false, errorCode: signal.aborted ? 'timeout' : 'ssrf_blocked' };
            }
            if (records.length === 0 || !records.every(record => isPublicUnicastIp(record.address))) {
                return { ok: false, errorCode: 'ssrf_blocked' };
            }
            const chosen = records[0];
            return await new Promise(resolvePromise => {
                let settled = false;
                const finish = (result) => {
                    if (settled)
                        return;
                    settled = true;
                    signal.removeEventListener('abort', onAbort);
                    resolvePromise(result);
                };
                const bodyBuf = Buffer.from(req.body, 'utf8');
                const port = parsed.port === '' ? 443 : Number(parsed.port);
                const clientReq = httpsRequest({
                    hostname: parsed.hostname,
                    port,
                    path: `${parsed.pathname}${parsed.search}`,
                    method: 'POST',
                    servername: parsed.hostname,
                    rejectUnauthorized: true,
                    lookup: ((_host, opts, callback) => {
                        const wantAll = typeof opts === 'object' && opts !== null && opts.all === true;
                        if (wantAll)
                            callback(null, [{ address: chosen.address, family: chosen.family }]);
                        else
                            callback(null, chosen.address, chosen.family);
                    }),
                    headers: {
                        'user-agent': 'Cetus-Gateway-Webhook/1',
                        'content-length': String(bodyBuf.byteLength),
                        ...req.headers,
                        host: parsed.host,
                    },
                }, res => {
                    const status = res.statusCode ?? 0;
                    const retryAfterMs = parseRetryAfter(res.headers['retry-after']);
                    if (status >= 300 && status < 400) {
                        res.destroy();
                        finish({ ok: false, errorCode: 'redirect_blocked', status });
                        return;
                    }
                    const chunks = [];
                    let total = 0;
                    res.on('data', (chunk) => {
                        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                        if (total + buf.byteLength > MAX_RESPONSE_BYTES) {
                            const remaining = MAX_RESPONSE_BYTES - total;
                            if (remaining > 0)
                                chunks.push(buf.subarray(0, remaining));
                            total = MAX_RESPONSE_BYTES;
                            res.destroy();
                            const text = Buffer.concat(chunks, total).toString('utf8');
                            finish({ ok: true, status, body: text, retryAfterMs });
                            return;
                        }
                        chunks.push(buf);
                        total += buf.byteLength;
                    });
                    res.on('end', () => {
                        finish({ ok: true, status, body: Buffer.concat(chunks, total).toString('utf8'), retryAfterMs });
                    });
                    res.on('error', err => {
                        finish({ ok: false, errorCode: classifyNetworkError(err) });
                    });
                });
                const onAbort = () => {
                    clientReq.destroy(new Error('timeout'));
                    finish({ ok: false, errorCode: 'timeout' });
                };
                signal.addEventListener('abort', onAbort, { once: true });
                clientReq.setTimeout(timeoutMs, () => {
                    clientReq.destroy(new Error('timeout'));
                    finish({ ok: false, errorCode: 'timeout' });
                });
                clientReq.on('error', err => {
                    finish({ ok: false, errorCode: classifyNetworkError(err) });
                });
                clientReq.end(bodyBuf);
            });
        },
    };
}
