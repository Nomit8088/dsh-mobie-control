import { isTailnetHost, parseIrohEndpointDescriptor, platformBindingIdFromDigest, platformBindingIdInput, platformCanonicalJson, } from '@dsh-mobile/protocol';
import { requirePlatform, sha256 } from "./platform-common.js";
export const wholeDomainConsent = 'all-existing-history-and-future-desktop-business';
export function validEndpoint(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return false;
    const keys = Object.keys(input);
    if (keys.length < 2 || keys.length > 3 || !keys.every(k => k === 'socketUrl' || k === 'tlsSpkiSha256B64' || k === 'iroh')) {
        return false;
    }
    const endpoint = input;
    if (typeof endpoint.socketUrl !== 'string' || typeof endpoint.tlsSpkiSha256B64 !== 'string')
        return false;
    const hasIroh = endpoint.iroh !== undefined;
    if (hasIroh && !parseIrohEndpointDescriptor(endpoint.iroh))
        return false;
    if (hasIroh && endpoint.socketUrl === '' && endpoint.tlsSpkiSha256B64 === '')
        return true;
    const pin = Buffer.from(endpoint.tlsSpkiSha256B64, 'base64');
    if (pin.length !== 32 || pin.toString('base64') !== endpoint.tlsSpkiSha256B64)
        return false;
    try {
        const url = new URL(endpoint.socketUrl);
        return url.protocol === 'wss:' && isTailnetHost(url.hostname) && url.pathname === '/mobile/v3'
            && !url.username && !url.password && !url.hash && !url.search;
    }
    catch {
        return false;
    }
}
/** The single protocol identity for a business binding: SHA-256 over the domain-separated tuple. */
export const businessBindingId = (subject) => platformBindingIdFromDigest(sha256(platformBindingIdInput(subject)));
export class FixedDomains {
    db;
    constructor(db) { this.db = db; }
    claim(host) {
        return this.db.prepare('SELECT domain_id,owner_id,operation_id,administrator FROM platform_fixed_claims WHERE host_id=?').get(host);
    }
    reported(host) {
        return this.db.prepare('SELECT domain_id,endpoint FROM platform_fixed_hosts WHERE host_id=?').get(host);
    }
    report(host, domain, endpoint) {
        const prior = this.reported(host);
        if (!domain) {
            requirePlatform(!prior && !endpoint, 'instance/mode-blocked');
            return;
        }
        requirePlatform(/^[0-9a-f]{64}$/.test(domain) && (!endpoint || validEndpoint(endpoint)));
        requirePlatform(!prior || prior.domain_id === domain, 'instance/mode-blocked');
        this.db.prepare(`INSERT INTO platform_fixed_hosts VALUES(?,?,?) ON CONFLICT(host_id) DO UPDATE SET endpoint=excluded.endpoint`)
            .run(host, domain, endpoint ? platformCanonicalJson(endpoint) : null);
    }
    reserve(host, domain, owner, operation, actor, now) {
        requirePlatform(this.reported(host)?.domain_id === domain, 'instance/mode-blocked');
        const taken = this.db.prepare('SELECT 1 FROM platform_fixed_claims WHERE host_id=? OR domain_id=? OR operation_id=?').get(host, domain, operation);
        requirePlatform(!taken, 'instance/mode-blocked');
        this.db.prepare('INSERT INTO platform_fixed_claims VALUES(?,?,?,?,?,?)').run(domain, host, owner, operation, actor, now);
    }
}
