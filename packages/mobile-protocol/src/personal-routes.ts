import { isPersonalId, isPersonalLanHost, type PersonalIdentity } from './personal-access.ts';
import { positiveInt } from './bot-fields.ts';
import { platformParseData } from './platform-data.ts';
import { isPlatformBase64url, platformExact } from './platform.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { isTailnetHost } from './tailnet.ts';

export interface PersonalRoute { routeId: string; kind: 'lan' | 'systemVpn'; host: string; port: number }
export interface PersonalRoutes { targetId: string; routeRev: number; routes: PersonalRoute[] }
export interface PersonalRoutePeer extends PersonalIdentity { bindingId: string; grantRev: number; connectionId: string }

/** Numeric IPv4 only. No DNS, exit nodes, fallback to the managed SOCKS proxy or activation by address. */
export const isPersonalVpnHost = (host: string) => isPersonalLanHost(host) || (/^[0-9.]+$/.test(host) && isTailnetHost(host));
function validRoute(v: unknown): boolean {
  const route = v as PersonalRoute;
  return platformExact(route, { routeId: isPersonalId, kind: k => k === 'lan' || k === 'systemVpn',
    host: h => typeof h === 'string', port: p => positiveInt(p) && p <= 65535 })
    && (route.kind === 'lan' ? isPersonalLanHost(route.host) : isPersonalVpnHost(route.host));
}

export function parsePersonalRoutes(value: unknown, targetId: string, minRevision: number): (PersonalRoutes & { proof: string }) | null {
  if (!isPersonalId(targetId) || !Number.isSafeInteger(minRevision) || minRevision < 0) return null;
  return platformParseData(value, v => platformExact(v, {
    targetId: id => id === targetId, routeRev: n => positiveInt(n) && n >= minRevision,
    routes: rows => Array.isArray(rows) && rows.length <= 8 && rows.every(validRoute)
      && new Set(rows.map(r => r.routeId)).size === rows.length
      && new Set(rows.map(r => JSON.stringify([r.kind, r.host, r.port]))).size === rows.length,
    proof: s => isPlatformBase64url(s, 64),
  }));
}

export function personalRoutesText(peer: PersonalRoutePeer, result: PersonalRoutes): string {
  const { kind, targetId, signKey, pin, bindingId, grantRev, connectionId } = peer;
  const { routeRev, routes } = result;
  if (targetId !== result.targetId) throw new TypeError('auth/invalid');
  return 'cetus/personal/v1/routes\n' + platformCanonicalJson({ kind, targetId, signKey, pin, bindingId, grantRev, connectionId, routeRev, routes });
}
