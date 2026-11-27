import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTailnetSocketUrl, resolveTailnetHost, tailnetWsUrl } from './lib/tailnet.mjs';

const interfaces = { tailscale0: [
  { address: '100.101.102.103', internal: false },
  { address: 'fd7a:115c:a1e0:0:0:0:0:7', internal: false },
] };

test('accepts an explicitly assigned local tailnet IP, including IPv6 canonicalization', () => {
  assert.equal(resolveTailnetHost('100.101.102.103', interfaces), '100.101.102.103');
  assert.equal(resolveTailnetHost('fd7a:115c:a1e0::7', interfaces), 'fd7a:115c:a1e0::7');
  assert.equal(resolveTailnetHost('[fd7a:115c:a1e0::7]', interfaces), 'fd7a:115c:a1e0::7');
});

test('fails closed without an explicit local system-tailnet address', () => {
  for (const value of [undefined, '', '127.0.0.1', '0.0.0.0', '192.168.1.5', '8.8.8.8', '::1', 'host.example', 'host.ts.net']) {
    assert.throws(() => resolveTailnetHost(value, interfaces), /tailnet|Tailscale/);
  }
  assert.throws(() => resolveTailnetHost('100.101.102.104', interfaces), /not assigned/);
  assert.throws(() => resolveTailnetHost('100.101.102.103', { lo: [{ address: '100.101.102.103', internal: true }] }), /not assigned/);
});

test('builds mobile/v3 tailnet WebSocket URLs for IPv4 and IPv6 without network access', () => {
  assert.equal(tailnetWsUrl('100.101.102.103', 3780), 'wss://100.101.102.103:3780/mobile/v3');
  assert.equal(tailnetWsUrl('fd7a:115c:a1e0::7', 3780), 'wss://[fd7a:115c:a1e0::7]:3780/mobile/v3');
  assert.equal(assertTailnetSocketUrl('wss://host.ts.net:3780/mobile/v3').href, 'wss://host.ts.net:3780/mobile/v3');
});

test('rejects stale v1/v2, loopback, LAN, public and ambiguous endpoints', () => {
  for (const endpoint of [
    'wss://100.101.102.103:3780/mobile/v1',
    'wss://100.101.102.103:3780/mobile/v2',
    'wss://127.0.0.1:3780/mobile/v3',
    'wss://192.168.1.5:3780/mobile/v3',
    'wss://example.com/mobile/v3',
    'ws://100.101.102.103/mobile/v3',
    'wss://host.ts.net/mobile/v3?relay=1',
    'wss://user@host.ts.net/mobile/v3',
  ]) assert.throws(() => assertTailnetSocketUrl(endpoint));
});
