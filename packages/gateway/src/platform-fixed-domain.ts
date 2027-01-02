import type { DatabaseSync } from 'node:sqlite';
import {
  isTailnetHost,
  parseIrohEndpointDescriptor,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  platformCanonicalJson,
  type IrohEndpointDescriptor,
  type PlatformBindingSubject,
} from '@dsh-mobile/protocol';
import { requirePlatform, sha256 } from './platform-common.ts';

export const wholeDomainConsent = 'all-existing-history-and-future-desktop-business';
export type BusinessEndpoint = {
  socketUrl: string;
  tlsSpkiSha256B64: string;
  iroh?: IrohEndpointDescriptor;
};
export function validEndpoint(input: unknown): input is BusinessEndpoint {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const keys = Object.keys(input);
  if (keys.length < 2 || keys.length > 3 || !keys.every(k => k === 'socketUrl' || k === 'tlsSpkiSha256B64' || k === 'iroh')) {
    return false;
  }
  const endpoint = input as BusinessEndpoint;
  if (typeof endpoint.socketUrl !== 'string' || typeof endpoint.tlsSpkiSha256B64 !== 'string') return false;
  const hasIroh = endpoint.iroh !== undefined;
  if (hasIroh && !parseIrohEndpointDescriptor(endpoint.iroh)) return false;
  if (hasIroh && endpoint.socketUrl === '' && endpoint.tlsSpkiSha256B64 === '') return true;
  const pin = Buffer.from(endpoint.tlsSpkiSha256B64, 'base64');
  if (pin.length !== 32 || pin.toString('base64') !== endpoint.tlsSpkiSha256B64) return false;
  try {
    const url = new URL(endpoint.socketUrl);
    return url.protocol === 'wss:' && isTailnetHost(url.hostname) && url.pathname === '/mobile/v3'
      && !url.username && !url.password && !url.hash && !url.search;
  } catch { return false; }
}
/** The single protocol identity for a business binding: SHA-256 over the domain-separated tuple. */
export const businessBindingId = (subject: PlatformBindingSubject) =>
  platformBindingIdFromDigest(sha256(platformBindingIdInput(subject)));
export type DomainClaim = { domain_id: string; owner_id: string; operation_id: string; administrator: string };
export class FixedDomains {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }
  claim(host: string) {
    return this.db.prepare('SELECT domain_id,owner_id,operation_id,administrator FROM platform_fixed_claims WHERE host_id=?').get(host) as DomainClaim | undefined;
  }
  reported(host: string) {
    return this.db.prepare('SELECT domain_id,endpoint FROM platform_fixed_hosts WHERE host_id=?').get(host) as {domain_id: string; endpoint: string | null} | undefined;
  }
  report(host: string, domain?: string, endpoint?: BusinessEndpoint) {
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
  reserve(host: string, domain: string, owner: string, operation: string, actor: string, now: number) {
    requirePlatform(this.reported(host)?.domain_id === domain, 'instance/mode-blocked');
    const taken = this.db.prepare('SELECT 1 FROM platform_fixed_claims WHERE host_id=? OR domain_id=? OR operation_id=?').get(host, domain, operation);
    requirePlatform(!taken, 'instance/mode-blocked');
    this.db.prepare('INSERT INTO platform_fixed_claims VALUES(?,?,?,?,?,?)').run(domain, host, owner, operation, actor, now);
  }
}
