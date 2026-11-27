import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { isTailnetHost, PLATFORM_BUSINESS_PATH } from '../../../packages/mobile-protocol/src/index.ts';

/** Resolve an explicit local bind address without DNS lookups or network traffic. */
export function resolveTailnetHost(value, interfaces = networkInterfaces()) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Set --tailnet-host or CETUS_TAILNET_HOST to this machine\'s Tailscale IP; a running system tailnet is required.');
  }
  const host = value.replace(/^\[|\]$/g, '');
  if (!isIP(host) || !isTailnetHost(host)) {
    throw new Error('--tailnet-host / CETUS_TAILNET_HOST must be a local tailnet IP (100.64.0.0/10 or fd7a:115c:a1e0::/48), got ' + value);
  }
  const canonical = (address) => isIP(address) === 6 ? new URL('http://[' + address + ']/').hostname : address;
  const assigned = Object.values(interfaces).flatMap((entries) => entries ?? [])
    .some((entry) => !entry.internal && canonical(entry.address.split('%')[0]) === canonical(host));
  if (!assigned) throw new Error('Tailnet IP ' + host + ' is not assigned to a local interface. Start/authenticate system Tailscale before running acceptance; no loopback fallback is available.');
  return host;
}

export function assertTailnetSocketUrl(value) {
  const endpoint = new URL(value);
  if (endpoint.protocol !== 'wss:' || !isTailnetHost(endpoint.hostname)
    || endpoint.pathname !== PLATFORM_BUSINESS_PATH
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('invalid tailnet mobile/v3 WebSocket URL: ' + value);
  }
  return endpoint;
}

export function tailnetWsUrl(host, port) {
  const endpoint = 'wss://' + (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port + PLATFORM_BUSINESS_PATH;
  assertTailnetSocketUrl(endpoint);
  return endpoint;
}
