import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import * as p from '../lib/index.js';

const bytes = (n, fill = 1) => Buffer.alloc(n, fill).toString('base64url');
const invite = {
  v: 1, kind: 'workbench', name: '我的电脑', targetId: bytes(16), inviteId: bytes(16, 2),
  endpoint: 'wss://192.168.1.25:3782/personal/pair/v1', signKey: bytes(32), pin: bytes(32, 2),
  secret: bytes(32, 3), expiresAt: 120001, scopeHash: bytes(32, 4),
  scopeHint: { actions: ['session.read', 'session.send'], resources: 1 },
};
const qr = obj => 'cetus-pair:v1:' + Buffer.from(p.platformCanonicalJson(obj)).toString('base64url');

test('personal QR is canonical, kind-specific, time bounded and LAN only', () => {
  assert.equal(p.encodePersonalInvite(invite), qr(invite));
  assert.deepEqual(p.parsePersonalInvite(qr(invite), 'workbench', 1), invite);
  assert.equal(p.parsePersonalInvite(qr(invite), 'bot', 1), null);
  assert.equal(p.parsePersonalInvite(qr(invite), 'workbench', invite.expiresAt), null);
  for (const patch of [{ v: 2 }, { secret: bytes(16) }, { pin: 'A'.repeat(42) + 'B' }, { extra: 1 },
    { name: 'a\u202eb' }, { targetId: 'x' }, { scopeHint: { actions: ['bot.read'], resources: 1 } }]) {
    assert.equal(p.parsePersonalInvite(qr({ ...invite, ...patch }), 'workbench', 1), null);
  }
  for (const address of ['0.0.0.0', '127.0.0.1', '192.168.001.1', '169.254.169.254', '100.64.0.1',
    '11.0.0.1', '172.32.0.2', '10.0.0.256', '3232235801', 'foo@10.2.3.4', '10.2.3.4.example', '[::1]']) {
    assert.equal(p.parsePersonalEndpoint(`wss://${address}:443/personal/pair/v1`), null);
  }
  for (const url of [invite.endpoint + '?', invite.endpoint + '#x', invite.endpoint.replace('pair', 'x/../pair'),
    invite.endpoint.replace('3782', '0'), invite.endpoint.replace('3782', '65536'), 'ws://10.1.2.3:443/personal/pair/v1']) {
    assert.equal(p.parsePersonalEndpoint(url), null);
  }
  const duplicate = p.platformCanonicalJson(invite).replace('{', '{"v":1,');
  assert.equal(p.parsePersonalInvite('cetus-pair:v1:' + Buffer.from(duplicate).toString('base64url'), 'workbench', 1), null);
});

test('personal grants bind actions to exact typed resources without merging duplicates', () => {
  const read = { type: 'session', id: 's1', actions: ['session.read'] };
  const write = { ...read, id: 's2', actions: ['session.send', 'session.read'] };
  const scope = p.parsePersonalScope({ rules: [write, read] }, 'workbench');
  assert.deepEqual(scope.rules, [read, { ...write, actions: ['session.read', 'session.send'] }]);
  assert.equal(p.personalAllows(scope, 'session', 's1', 'session.send'), false);
  assert.equal(p.personalAllows(scope, 'session', 's2', 'session.send'), true);
  for (const rules of [[read, read], [{ ...read, id: '*' }], [{ ...read, actions: ['session.send'] }],
    [{ ...read, actions: ['bot.read'] }], [{ ...read, actions: ['session.read', 'session.read'] }]]) {
    assert.equal(p.parsePersonalScope({ rules }, 'workbench'), null);
  }
  assert.equal(p.parsePersonalScope(scope, 'bot'), null);
  assert.equal(p.personalAllows({ ...scope, validUntil: 1 }, 'session', 's1', 'session.read', 1), false);
});

const open = { t: 'pair/open', v: 1, kind: invite.kind, targetId: invite.targetId, inviteId: invite.inviteId,
  secret: invite.secret, deviceKey: bytes(32, 5), deviceName: '手机', phoneNonce: bytes(32, 6) };
const challenge = { t: 'pair/challenge', bindingId: bytes(16, 5), bootId: bytes(16, 4), targetNonce: bytes(32, 7),
  scopeHash: invite.scopeHash, expiresAt: invite.expiresAt };

test('personal handshake rejects getters and mixed platform, pair and reconnect fields', () => {
  assert.deepEqual(p.parsePersonalHandshake(open), open);
  assert.equal(p.parsePlatformBusinessHandshake(open), null);
  let accessed = false;
  for (const input of [{ ...open, get secret() { accessed = true; } }, { ...open, lease: {} }, { ...open, t: 'platform/offer' },
    { ...challenge }, { ...challenge, proof: bytes(64), grantRev: 1 }, { ...open, phoneNonce: bytes(31) }]) {
    assert.equal(p.parsePersonalHandshake(input), null);
  }
  assert.equal(accessed, false);
});

test('Ed25519 pair transcript binds the QR, both peers, challenges, decision and prior proofs', () => {
  const keys = generateKeyPairSync('ed25519');
  const transcript = p.personalPairTranscript(invite, open, challenge);
  const text = p.personalProofText(transcript);
  assert.ok(text.startsWith('cetus/personal/v1/pair/target\n'));
  assert.ok(!text.includes(invite.secret));
  const signature = sign(null, Buffer.from(text), keys.privateKey);
  const check = input => verify(null, Buffer.from(input), keys.publicKey, signature);
  assert.ok(check(text));
  const digest = createHash('sha256').update(text).digest();
  assert.equal(p.personalShortCode(transcript), String(digest.readUInt32BE() % 1000000).padStart(6, '0'));
  for (const key of Object.keys(transcript)) assert.ok(!check(p.personalProofText({ ...transcript, [key]: 'other' })));
  for (const key of Object.keys(invite)) {
    const other = { ...invite, [key]: 'other' };
    assert.notEqual(p.personalHash(other), transcript.inviteHash);
  }
  const targetProof = signature.toString('base64url');
  const decision = { targetProof, decision: 'allow' };
  const deviceText = p.personalProofText(transcript, decision);
  assert.ok(!check(deviceText));
  assert.notEqual(deviceText, p.personalProofText(transcript, { ...decision, decision: 'deny' }));
  const result = { t: 'pair/accepted', bindingId: challenge.bindingId, grantRev: 1, scopeHash: invite.scopeHash };
  const accepted = p.personalProofText(transcript, decision, { deviceProof: bytes(64), result });
  assert.notEqual(accepted, p.personalProofText(transcript, decision, { deviceProof: bytes(64, 2), result }));
  assert.ok(!check(accepted));
});

test('personal RPC writes require matching operation id and forbid unrelated authority', () => {
  const operationId = '2ca4' + '0'.repeat(28);
  const req = { t: 'req', id: '1', method: 'session/send', operationId,
    args: { sessionId: 's1', requestId: operationId, mode: 'queue', content: [{ type: 'text', text: '继续' }] } };
  assert.deepEqual(p.parsePersonalRpc(req, 'workbench'), req);
  assert.equal(p.parsePersonalRpc(req, 'bot'), null);
  for (const invalid of [{ ...req, operationId: '0'.repeat(32) }, { ...req, method: 'device/fs/read' },
    { ...req, bindingId: bytes(16) }, { ...req, args: { ...req.args, mode: 'steer' } },
    { ...req, args: { ...req.args, content: [{ type: 'text', text: '  ' }] } }]) {
    assert.equal(p.parsePersonalRpc(invalid, 'workbench'), null);
  }
  const query = { t: 'req', id: '2', method: 'personal/operation/get', args: { operationId } };
  assert.deepEqual(p.parsePersonalRpc(query, 'workbench'), query);
  assert.equal(p.parsePersonalRpc({ ...query, operationId }, 'workbench'), null);
  assert.equal(p.parsePersonalRpc({ ...query, args: { operationId, accountId: 'other' } }, 'workbench'), null);
});
