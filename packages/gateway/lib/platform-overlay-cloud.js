import { readFileSync } from 'node:fs';
import { PlatformHttpError, requirePlatform } from "./platform-common.js";
const api = 'https://api.tailscale.com/api/v2';
const attribute = 'custom:cetusEnrollment';
const safeId = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,512}$/.test(v);
const record = (v) => {
    requirePlatform(v && typeof v === 'object' && !Array.isArray(v), 'overlay/unavailable');
    return v;
};
export class TailscaleCloud {
    token;
    refreshing;
    clientId;
    secret;
    tailnet;
    request;
    constructor(clientId, secret, tailnet = '-', request = fetch) {
        this.clientId = clientId;
        this.secret = secret;
        this.tailnet = tailnet;
        this.request = request;
    }
    async send(path, init) {
        try {
            return await this.request(api + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000) });
        }
        catch {
            throw new PlatformHttpError('overlay/unavailable');
        }
    }
    async renew() {
        const result = await this.send('/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.secret }) });
        requirePlatform(result.ok, 'overlay/unavailable');
        const token = record(await result.json().catch(() => null));
        requirePlatform(typeof token.access_token === 'string' && token.access_token && typeof token.expires_in === 'number', 'overlay/unavailable');
        this.token = { value: token.access_token, expires: Date.now() + (token.expires_in - 30) * 1000 };
        return token.access_token;
    }
    async call(path, method = 'GET', body, missingOk = false) {
        const token = this.token && this.token.expires > Date.now() ? this.token.value
            : await (this.refreshing ??= this.renew().finally(() => { this.refreshing = undefined; }));
        const result = await this.send(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
        if (result.status === 401 && this.token?.value === token)
            this.token = undefined;
        if (missingOk && result.status === 404)
            return {};
        requirePlatform(result.ok, 'overlay/unavailable');
        return method === 'DELETE' ? {} : record(await result.json().catch(() => null));
    }
    get network() { return `/tailnet/${encodeURIComponent(this.tailnet)}`; }
    async mint(marker) {
        const key = await this.call(this.network + '/keys', 'POST', { description: 'Cetus phone ' + marker, expirySeconds: 300,
            capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true, tags: ['tag:phone'], nodeAttributes: { [attribute]: marker } } } } });
        requirePlatform(safeId(key.id) && safeId(key.key) && key.key.startsWith('tskey-auth-') && typeof key.expires === 'string' && Number.isFinite(Date.parse(key.expires)), 'overlay/unavailable');
        return { keyId: key.id, authKey: key.key, expiresAt: Date.parse(key.expires) };
    }
    async owned(marker, filter) {
        const { devices } = await this.call(this.network + '/devices?fields=all');
        requirePlatform(Array.isArray(devices), 'overlay/unavailable');
        const matches = [];
        for (const entry of devices) {
            const d = record(entry);
            if (filter && filter !== d.nodeId && filter !== d.id)
                continue;
            if (d.isExternal !== false || !Array.isArray(d.tags) || !d.tags.includes('tag:phone')) {
                requirePlatform(!filter, 'overlay/mismatch');
                continue;
            }
            requirePlatform(safeId(d.nodeId) && typeof d.hostname === 'string', 'overlay/unavailable');
            const result = await this.call(`/device/${d.nodeId}/attributes`);
            if (record(result.attributes)[attribute] !== marker) {
                requirePlatform(!filter, 'overlay/mismatch');
                continue;
            }
            requirePlatform(d.tags.length === 1, 'overlay/mismatch');
            matches.push({ id: d.nodeId, hostname: d.hostname });
        }
        return matches;
    }
    async revokeKey(id) { await this.call(`${this.network}/keys/${encodeURIComponent(id)}`, 'DELETE', undefined, true); }
    async remove(id) { await this.call(`/device/${encodeURIComponent(id)}`, 'DELETE', undefined, true); }
}
export function overlayCloudFromEnv(env = process.env) {
    const { CETUS_TAILSCALE_CLIENT_ID: id, CETUS_TAILSCALE_CLIENT_SECRET: raw, CETUS_TAILSCALE_CLIENT_SECRET_FILE: file, CETUS_TAILSCALE_TAILNET: tailnet } = env;
    if (!id && !raw && !file && !tailnet)
        return undefined;
    if (!id || Boolean(raw) === Boolean(file))
        throw new Error('configure the Tailscale client ID and one client secret source');
    const secret = (file ? readFileSync(file, 'utf8') : raw)?.trim();
    if (!secret || (tailnet && !/^[a-zA-Z0-9@._-]+$/.test(tailnet)))
        throw new Error('invalid Tailscale OAuth configuration');
    return new TailscaleCloud(id, secret, tailnet);
}
