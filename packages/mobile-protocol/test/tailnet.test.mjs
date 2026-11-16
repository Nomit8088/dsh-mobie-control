import test from 'node:test';
import assert from 'node:assert/strict';
import { isTailnetHost, assertTailnetEndpoint } from '../src/tailnet.ts';
import { encodePairingUri, parsePairingUri } from '../src/qr.ts';
import { PROTOCOL_VERSION } from '../src/constants.ts';
import { generateEd25519Identity, authProofContext, verifyText, signText } from '../src/sign.ts';
import { signBindingCertificate, verifyBindingCertificate } from '../src/cert.ts';

const pairing = { v: PROTOCOL_VERSION, u: 'wss://100.108.51.18:3780/mobile/v2', h: 'h_new', hn: 'computer',
  hk: Buffer.alloc(32, 1).toString('base64url'), fp: Buffer.alloc(32, 2).toString('base64url'), c: 'ABCD-EFGH', exp: Date.now() + 60000 };

test('business addresses accept tailnet ranges and names and reject LAN, public and malformed hosts', () => {
  for (const host of ['100.64.0.0', '100.127.255.255', '[fd7a:115c:a1e0::1]', 'fd7a:115c:a1e0:0:1:2:3:4', 'pc.user.ts.net']) assert.equal(isTailnetHost(host), true, host);
  for (const host of ['100.63.255.255', '100.128.0.0', '100.108.999.1', '0100.108.51.18', '127.0.0.1', '192.168.1.1', '8.8.8.8', 'fd7a:115c:a1e1::1', 'fd7a:115c:a1e0::bad::1', 'pc.ts.net.evil.test', 'pc..ts.net', '-bad.ts.net', 'https://pc.ts.net', '[100.108.51.18]', '[pc.ts.net]', '[fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::1]']) assert.equal(isTailnetHost(host), false, host);
});

test('pairing roundtrip carries only a private endpoint and host-issued trust material', () => {
  assert.deepEqual(parsePairingUri(encodePairingUri(pairing)), pairing);
  for (const endpoint of ['ws://100.108.51.18:3780/mobile/v2', 'wss://192.168.1.5/mobile/v2', 'wss://100.108.51.18/mobile/v1', 'wss://user:secret@pc.ts.net/mobile/v2', 'wss://pc.ts.net/mobile/v2?redirect=1']) {
    assert.throws(() => assertTailnetEndpoint(endpoint));
    assert.throws(() => encodePairingUri({ ...pairing, u: endpoint }));
  }
});

test('old QR versions, gateway fields and duplicate endpoint parameters cannot enter a new binding', () => {
  const uri = encodePairingUri(pairing);
  for (const bad of [uri.replace('/v2?', '/v1?'), uri.replace('mobile%2Fv2', 'mobile%2Fv1'), uri + '&gu=wss%3A%2F%2Fold.test', uri + '&u=wss%3A%2F%2Fpc.ts.net%2Fmobile%2Fv2']) {
    assert.throws(() => parsePairingUri(bad));
  }
});

test('old hello proof does not authenticate under the new signing context', async () => {
  const identity = await generateEd25519Identity();
  const previous = ['DSHMOBILE-AUTH-V1', 'n', 'h', 'd', 'b', '1'].join('\n');
  const signature = await signText(identity.privateKey, previous);
  assert.equal(await verifyText(identity.publicKey, authProofContext('n', 'h', 'd', 'b', 1), signature), false);
});

test('an old host-signed binding is rejected even with the same identity and a valid time window', async () => {
  const identity = await generateEd25519Identity();
  const body = { v: 'mobile/v1', kind: 'binding-certificate', hostId: 'h', hostName: 'host', hostPubKey: Buffer.from(identity.publicKey).toString('base64url'), deviceId: 'd', devicePubKey: pairing.hk, bindingId: 'b', role: 'operator', authEpoch: 1, tlsFp: pairing.fp, issuedAt: Date.now()-1000, expiresAt: Date.now()+60000 };
  const certificate = await signBindingCertificate(identity, body);
  assert.deepEqual(await verifyBindingCertificate(identity.publicKey, certificate), { ok: false, reason: 'malformed' });
});
