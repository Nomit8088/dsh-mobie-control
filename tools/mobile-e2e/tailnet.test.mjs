import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTailnetHost, tailnetWsUrl, pairClaimUrl } from './lib/tailnet.mjs';
import { pairingFixture } from '../bridge-probe/pairing-fixture.mjs';
import { parsePairingUri, PROTOCOL_VERSION } from '../../packages/mobile-protocol/src/index.ts';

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

test('builds v2 pairing URLs for tailnet IPv4, IPv6 and DNS without network access', () => {
  assert.equal(tailnetWsUrl('100.101.102.103', 3780), 'wss://100.101.102.103:3780/mobile/v2');
  assert.equal(tailnetWsUrl('fd7a:115c:a1e0::7', 3780), 'wss://[fd7a:115c:a1e0::7]:3780/mobile/v2');
  assert.equal(pairClaimUrl('wss://host.ts.net:3780/mobile/v2'), 'https://host.ts.net:3780/mobile/v2/pair/claim');
  assert.equal(pairClaimUrl(tailnetWsUrl('fd7a:115c:a1e0::7', 3780)), 'https://[fd7a:115c:a1e0::7]:3780/mobile/v2/pair/claim');
});

test('admin render fixture passes the strict production v2 QR parser without a listener', () => {
  const fixture = pairingFixture();
  const parsed = parsePairingUri(fixture.pairingUri);
  assert.equal(parsed.v, PROTOCOL_VERSION);
  assert.equal(parsed.u, fixture.wsUrl);
  assert.deepEqual(fixture.tailnetAddresses, [new URL(parsed.u).hostname]);
  assert.equal(Buffer.from(parsed.hk, 'base64url').length, 32);
  assert.equal(Buffer.from(parsed.fp, 'base64url').length, 32);
});

test('rejects stale, loopback, LAN, public and ambiguous pairing endpoints', () => {
  for (const endpoint of [
    'wss://100.101.102.103:3780/mobile/v1', 'wss://127.0.0.1:3780/mobile/v2',
    'wss://192.168.1.5:3780/mobile/v2', 'wss://example.com/mobile/v2',
    'ws://100.101.102.103/mobile/v2', 'wss://host.ts.net/mobile/v2?relay=1',
    'wss://user@host.ts.net/mobile/v2',
  ]) assert.throws(() => pairClaimUrl(endpoint));
});
