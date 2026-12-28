import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as p from '../lib/index.js';

const bytes = (n, fill) => Buffer.alloc(n, fill).toString('base64url');
// Public fixtures for interop only. These repeat-byte seeds must never identify a real device.
function fixtureKey(fill) {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, fill)]),
    format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(key);
  return { publicKey, id: publicKey.export({ format: 'jwk' }).x,
    sign: text => sign(null, Buffer.from(text), key).toString('base64url') };
}

const target = fixtureKey(7), device = fixtureKey(8);
export function vectors() {
  const signKey = target.id, deviceKey = device.id, bindingId = bytes(16, 3), pin = bytes(32, 4), targetId = bytes(16, 1);
  const scopeHash = p.personalHash({ rules: [{ type: 'session', id: 's1', actions: ['session.read'] }] });
  const identity = { kind: 'workbench', signKey, pin, targetId };
  const invite = { ...identity, name: '我的电脑', v: 1, inviteId: bytes(16, 2), secret: bytes(32, 5), scopeHash,
    endpoint: 'wss://192.168.1.25:3782/personal/pair/v1', expiresAt: 120001, scopeHint: { actions: ['session.read'], resources: 1 } };
  const opening = { v: 1, kind: identity.kind, targetId, phoneNonce: bytes(32, 6) };
  const challenge = { bootId: bytes(16, 9), targetNonce: bytes(32, 10) };
  const pair = p.personalPairTranscript(invite, { ...opening, t: 'pair/open', deviceKey, deviceName: '手机',
    secret: invite.secret, inviteId: invite.inviteId }, { ...challenge, t: 'pair/challenge', bindingId, scopeHash, expiresAt: invite.expiresAt });
  const caps = ['session/list/page', 'personal/operation/get'];
  const connectionId = bytes(16, 11);
  const connect = p.personalConnectTranscript(identity, deviceKey, { ...opening, t: 'connect/open', bindingId,
    phoneNonce: bytes(32, 12), caps: [...caps, 'session/send'] }, { ...challenge, t: 'connect/challenge',
    connectionId, grantRev: 1, targetNonce: bytes(32, 13), caps });
  function trio(transcript, result) {
    const first = p.personalProofText(transcript), targetProof = target.sign(first);
    const decision = { targetProof, decision: 'allow' };
    const second = p.personalProofText(transcript, decision), deviceProof = device.sign(second);
    const third = p.personalProofText(transcript, decision, { deviceProof, result });
    return [{ text: first, proof: targetProof }, { text: second, proof: deviceProof }, { text: third, proof: target.sign(third) }];
  }
  const proofs = [...trio(pair, { t: 'pair/accepted', bindingId, grantRev: 1, scopeHash }),
    ...trio(connect, { t: 'connect/accepted', connectionId, grantRev: 1, caps, scopeHash,
      context: { kind: 'workbench', targetId, ownerRef: bytes(16, 14), limits: { maxFrameBytes: 1048576 }, workspaceIds: [] } })];
  const text = p.personalRevocationText(identity, bindingId, connect.phoneNonce);
  return { signKey, deviceKey, bindingId, pin, targetId, scopeHash, shortCode: p.personalShortCode(pair), proofs,
    revocation: { text, proof: target.sign(text) } };
}

test('fixed Android/Node signatures bind all six roles, every challenge field and the final authorization context', () => {
  const saved = JSON.parse(readFileSync(new URL('./personal-vectors.json', import.meta.url), 'utf8'));
  assert.deepEqual(vectors(), saved);
  for (const [index, { text, proof }] of [...saved.proofs, saved.revocation].entries()) {
    const [domain, json] = text.split('\n');
    const key = index % 3 === 1 ? device.publicKey : target.publicKey;
    const check = data => verify(null, Buffer.from(data), key, Buffer.from(proof, 'base64url'));
    assert.ok(check(text));
    for (const other of saved.proofs) if (text !== other.text) assert.ok(!check(other.text));
    const body = JSON.parse(json);
    function tamper(value) {
      for (const [k, original] of Object.entries(value)) {
        value[k] = null;
        assert.ok(!check(`${domain}\n${p.platformCanonicalJson(body)}`), k);
        value[k] = original;
        if (original && typeof original === 'object') tamper(original);
      }
    }
    tamper(body);
  }
});
