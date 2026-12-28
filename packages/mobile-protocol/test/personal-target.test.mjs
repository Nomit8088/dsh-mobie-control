import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import * as p from '../lib/index.js';
import { PersonalTargetServer } from '../lib/personal-target.js';
import { PersonalStore } from '../lib/personal-store.js';

const random = n => randomBytes(n).toString('base64url');
const key = pair => pair.publicKey.export({ format: 'jwk' }).x;
const proof = (pair, text) => sign(null, Buffer.from(text), pair.privateKey).toString('base64url');
const endpoint = 'wss://192.168.1.24:3782/personal/pair/v1';
const scope = { rules: [{ type: 'session', id: 's1', actions: ['session.read', 'session.send'] }] };
const caps = ['personal/operation/get', 'session/list/page', 'session/send', 'personal/device/unbind'];
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'personal-target-'));
  const device = generateKeyPairSync('ed25519'), host = generateKeyPairSync('ed25519');
  const identity = { kind: 'workbench', targetId: random(16), signKey: key(host), pin: random(32) };
  const ownerRef = random(16);
  const state = { now: 0, calls: 0, active: true };
  let server;
  function boot(create = false) {
    server?.close();
    const store = new PersonalStore(dir, identity, create);
    server = new PersonalTargetServer({ identity, store, name: 'DSH', sign: text => proof(host, text),
      monotonic: () => state.now, caps, recheck: () => { if (!state.active) throw new Error('stale'); },
      context: () => ({ ...{ kind: 'workbench', targetId: identity.targetId, ownerRef }, limits: { maxFrameBytes: 1048576 }, workspaceIds: [] }),
      prepare: async () => 'witness',
      open: async peer => ({ close() {}, async checkOperation(op) { peer.recheck(); state.inspect?.(op); }, async request(req) {
        if (req.method === 'session/send') { state.calls++; state.dispatch?.(); return { accepted: true }; }
        return { items: [] };
      } }),
    });
    return server;
  }
  t.after(() => { server?.close(); rmSync(dir, { recursive: true, force: true }); });
  function channel(flow) {
    const frames = [];
    let closed;
    const c = server.attach(flow, { send: f => frames.push(f), close: code => { closed = code; } });
    return { async send(frame) { await c.receive(frame); return frames.shift(); }, frames,
      close: () => c.detach(), get closed() { return closed; } };
  }
  async function pair(ownerFirst = false) {
    const invite = await server.invite(endpoint, scope);
    const open = { t: 'pair/open', v: 1, kind: 'workbench', targetId: invite.targetId, inviteId: invite.inviteId,
      secret: invite.secret, deviceName: '手机', deviceKey: key(device), phoneNonce: random(32) };
    const c = channel('pair');
    const challenge = await c.send(open);
    assert.equal(challenge.t, 'pair/challenge');
    const transcript = p.personalPairTranscript(invite, open, challenge);
    assert.equal(server.pending()?.shortCode, p.personalShortCode(transcript));
    assert.ok(verify(null, Buffer.from(p.personalProofText(transcript)), host.publicKey, Buffer.from(challenge.proof, 'base64url')));
    const { bindingId } = challenge;
    assert.equal((await channel('pair').send({ ...open, deviceKey: random(32) })).code, 'pair/busy');
    const decision = { targetProof: challenge.proof, decision: 'allow' };
    const confirm = { t: 'pair/confirm', bindingId, decision: 'allow', proof: proof(device, p.personalProofText(transcript, decision)) };
    if (ownerFirst) await server.decide(invite.inviteId, bindingId, 'allow');
    assert.equal(server.devices().length, 0);
    const early = await c.send(confirm);
    if (!ownerFirst) {
      assert.equal(early, undefined);
      assert.equal(server.devices().length, 0);
      await server.decide(invite.inviteId, bindingId, 'allow');
    }
    const { proof: acceptedProof, ...result } = early ?? c.frames.shift();
    assert.equal(result.t, 'pair/accepted');
    assert.ok(verify(null, Buffer.from(p.personalProofText(transcript, decision, { deviceProof: confirm.proof, result })),
      host.publicKey, Buffer.from(acceptedProof, 'base64url')));
    assert.equal(server.devices().length, 1);
    assert.ok(c.closed);
    assert.notEqual((await channel('pair').send(open)).t, 'pair/challenge');
    return { bindingId, open, confirm };
  }
  async function connect(bindingId, replay) {
    const open = { t: 'connect/open', kind: 'workbench', v: 1, targetId: identity.targetId, bindingId, phoneNonce: random(32), caps };
    const c = channel('connect');
    const challenge = await c.send(open);
    const revocation = f => verify(null, Buffer.from(p.personalRevocationText(identity, bindingId, open.phoneNonce)),
      host.publicKey, Buffer.from(f.revokedProof, 'base64url'));
    if (challenge.t === 'connect/rejected') return { c, reply: challenge, revocation };
    const transcript = p.personalConnectTranscript(identity, key(device), open, challenge);
    const decision = { targetProof: challenge.proof, decision: 'allow' };
    const signature = replay ?? proof(device, p.personalProofText(transcript, decision));
    const reply = await c.send({ t: 'connect/prove', connectionId: challenge.connectionId, proof: signature });
    if (!replay) {
      const { proof: acceptedProof, ...result } = reply;
      assert.equal(result.t, 'connect/accepted');
      assert.ok(verify(null, Buffer.from(p.personalProofText(transcript, decision, { deviceProof: signature, result })),
        host.publicKey, Buffer.from(acceptedProof, 'base64url')));
    }
    return { c, signature, reply, revocation };
  }
  boot(true);
  return { get server() { return server; }, boot, channel, pair, connect, state };
}

for (const ownerFirst of [false, true]) test(`pair both ways, single claimant, no proof replay (owner first=${ownerFirst})`, async t => {
  const f = fixture(t);
  const { bindingId } = await f.pair(ownerFirst);
  const { c, signature } = await f.connect(bindingId);
  assert.equal((await f.connect(bindingId, signature)).reply.code, 'auth/invalid');
  assert.equal(c.closed, undefined);
  const next = await f.connect(bindingId);
  assert.equal(c.closed, 4005);
  f.server.revoke(bindingId, 1);
  assert.equal(next.c.closed, 4001);
  const notice = next.c.frames.shift();
  assert.deepEqual(p.parsePersonalHandshake(notice), notice);
  assert.ok(next.revocation(notice));
  assert.equal(p.parsePersonalHandshake({ ...notice, t: 'pair/rejected' }), null);
  assert.equal(p.parsePersonalHandshake({ ...notice, code: 'auth/invalid' }), null);
  f.boot();
  const late = await f.connect(bindingId);
  assert.equal(late.reply.code, 'auth/binding-revoked');
  assert.ok(late.revocation(late.reply));
  assert.ok(!late.revocation(notice));
  assert.ok(!next.revocation(late.reply));
  assert.equal((await f.connect(random(16))).reply.revokedProof, undefined);
});

test('grant replacement retires a socket without signing a permanent revocation', async t => {
  const f = fixture(t);
  const { bindingId } = await f.pair();
  const { c } = await f.connect(bindingId);
  await f.server.replace(bindingId, 1, { rules: [{ type: 'session', id: 's1', actions: ['session.read'] }] });
  assert.equal(c.closed, 4001);
  assert.deepEqual(c.frames, []);
  assert.equal((await f.connect(bindingId)).reply.grantRev, 2);
});

test('cancel, expiry, restart and cross-path rejection invalidate outstanding challenges', async t => {
  const f = fixture(t);
  const invite = await f.server.invite(endpoint, scope);
  const open = { t: 'pair/open', v: 1, kind: invite.kind, targetId: invite.targetId, inviteId: invite.inviteId,
    secret: invite.secret, phoneNonce: random(32), deviceName: 'phone', deviceKey: random(32) };
  assert.equal((await f.channel('connect').send(open)).t, 'connect/rejected');
  const c = f.channel('pair');
  const challenge = await c.send(open);
  f.state.now = 120000;
  assert.equal(f.server.pending(), undefined);
  await assert.rejects(f.server.decide(open.inviteId, challenge.bindingId, 'allow'));
  const other = await f.server.invite(endpoint, scope);
  f.server.cancel(other.inviteId);
  assert.equal((await f.channel('pair').send({ ...open, inviteId: other.inviteId, secret: other.secret })).t, 'pair/rejected');
  const last = await f.server.invite(endpoint, scope);
  f.boot();
  assert.equal((await f.channel('pair').send({ ...open, inviteId: last.inviteId, secret: last.secret })).t, 'pair/rejected');
});

test('self-removal has one terminal receipt and a lost receipt still leaves a durable revocation', async t => {
  const f = fixture(t);
  const { bindingId } = await f.pair();
  const { c } = await f.connect(bindingId);
  const unbind = { t: 'req', id: 'remove', method: 'personal/device/unbind', operationId: 'a'.repeat(32), args: { expectedRev: 1 } };
  assert.deepEqual(await c.send(unbind), { t: 'res', id: 'remove', ok: true, value: { state: 'revoked' } });
  assert.deepEqual(c.frames, []);
  assert.equal(c.closed, 4001);
  f.boot();
  const late = await f.connect(bindingId);
  assert.equal(late.reply.code, 'auth/binding-revoked');
  assert.ok(late.revocation(late.reply));
});

test('restart resolves the original receipt, cross-session and conflicting writes never reach the host', async t => {
  const f = fixture(t);
  const { bindingId } = await f.pair();
  const { c } = await f.connect(bindingId);
  const operationId = randomBytes(16).toString('hex');
  const req = { t: 'req', id: 'a', method: 'session/send', operationId,
    args: { sessionId: 's1', requestId: operationId, mode: 'queue', content: [{ type: 'text', text: 'test' }] } };
  assert.equal((await c.send({ ...req, args: { ...req.args, sessionId: 's2' } })).error.code, 'permission/denied');
  assert.equal(f.state.calls, 0);
  assert.deepEqual((await c.send(req)).value, { accepted: true });
  f.boot();
  const { c: recovered } = await f.connect(bindingId);
  const lookup = { t: 'req', id: 'b', method: 'personal/operation/get', args: { operationId } };
  assert.equal((await recovered.send(lookup)).value.status, 'accepted');
  assert.equal(f.server.messageReceipt(bindingId, 1, req.operationId), 'accepted');
  assert.equal(f.server.messageReceipt(bindingId, 1, 'c'.repeat(32)), 'unknown');
  assert.throws(() => f.server.messageReceipt(bindingId, 2, req.operationId));
  assert.equal((await recovered.send({ ...lookup, args: { operationId: 'f'.repeat(32) } })).value.status, 'unknown');
  await recovered.send(req);
  assert.equal((await recovered.send({ ...req, args: { ...req.args, content: [{ type: 'text', text: 'new' }] } })).error.code, 'operation/conflict');
  assert.equal(f.state.calls, 1);
});

test('distinguish failure before dispatch from lost evidence after dispatch', async t => {
  const f = fixture(t);
  const { bindingId } = await f.pair();
  const { c } = await f.connect(bindingId);
  const req = operationId => ({ t: 'req', id: 'submit', method: 'session/send', operationId,
    args: { sessionId: 's1', requestId: operationId, mode: 'queue', content: [{ type: 'text', text: 'test' }] } });
  const status = async operationId => (await c.send({ t: 'req', id: 'read', method: 'personal/operation/get', args: { operationId } })).value.status;
  const before = '1'.repeat(32), after = '2'.repeat(32);
  f.state.inspect = op => { if (op.status === 'intent') throw Object.assign(new Error('changed'), { code: 'permission/denied' }); };
  assert.equal((await c.send(req(before))).ok, false);
  assert.equal(await status(before), 'not_dispatched');
  assert.equal(f.state.calls, 0);
  f.state.inspect = undefined;
  f.state.dispatch = () => { throw new Error('unobserved'); };
  assert.equal((await c.send(req(after))).error.code, 'operation/unknown');
  assert.equal(await status(after), 'unknown');
  await c.send(req(after));
  assert.equal(f.state.calls, 1);
});

test('receipt semantics reject false completion, missing resources, and inappropriate result IDs', () => {
  const op = { operationId: '0'.repeat(32), method: 'session/send', resourceId: 's', status: 'accepted' };
  assert.deepEqual(p.parsePersonalOperation(op), op);
  for (const change of [{ status: 'completed' }, { resourceId: undefined }, { resultId: 'other' },
    { method: 'session/create', status: 'completed' }, { method: 'bot/turn/send', status: 'running' }]) {
    assert.equal(p.parsePersonalOperation({ ...op, ...change }), null);
  }
  for (const method of ['question/respond', 'approval/respond']) {
    assert.ok(p.parsePersonalOperation({ ...op, method, status: 'completed' }));
    assert.ok(p.parsePersonalOperation({ ...op, method, status: 'accepted' }));
  }
});
