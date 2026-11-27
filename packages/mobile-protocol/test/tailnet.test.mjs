import test from 'node:test';
import assert from 'node:assert/strict';
import { isTailnetHost } from '../src/tailnet.ts';

test('business addresses accept tailnet ranges and names and reject LAN, public and malformed hosts', () => {
  for (const host of ['100.64.0.0', '100.127.255.255', '[fd7a:115c:a1e0::1]', 'fd7a:115c:a1e0:0:1:2:3:4', 'pc.user.ts.net']) assert.equal(isTailnetHost(host), true, host);
  for (const host of ['100.63.255.255', '100.128.0.0', '100.108.999.1', '0100.108.51.18', '127.0.0.1', '192.168.1.1', '8.8.8.8', 'fd7a:115c:a1e1::1', 'fd7a:115c:a1e0::bad::1', 'pc.ts.net.evil.test', 'pc..ts.net', '-bad.ts.net', 'https://pc.ts.net', '[100.108.51.18]', '[pc.ts.net]', '[fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::1]']) assert.equal(isTailnetHost(host), false, host);
});
