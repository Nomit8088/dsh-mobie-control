import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, X509Certificate, createHash } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { generateTlsMaterial } from '../lib/tls.js';
import { PERSONAL_PATH, personalPairTranscript, personalProofText, verifyText, b64urlDecode } from '@dsh-mobile/protocol';
import { PersonalTargetServer } from '@dsh-mobile/protocol/personal-target';
import { personalKeys, personalInterfaces, listenPersonal } from '@dsh-mobile/protocol/personal-network';

const random = n => randomBytes(n).toString('base64url');
async function setup(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cetus-network-')));
  const dir = join(root, 'personal');
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    rmSync(root, { force: true, recursive: true, maxRetries: 3 });
  });
  const init = async () => {
    const keys = await personalKeys(dir, 'workbench', async () => (await generateTlsMaterial('test', [])).material);
    cleanup.push(() => keys.store.close());
    return keys;
  };
  const keys = await init();
  return { keys, dir, init, cleanup };
}

test('personal signing and TLS keys persist, missing or altered key material blocks identity reuse', async t => {
  const { keys, dir, init } = await setup(t);
  keys.store.close();
  const reopened = await init();
  assert.deepEqual(reopened.identity, keys.identity);
  assert.equal(reopened.ownerRef, keys.ownerRef);
  reopened.store.close();
  await assert.rejects(personalKeys(dir, 'bot', () => assert.fail('no regeneration')));
  const file = join(dir, 'identity.json');
  const value = JSON.parse(readFileSync(file, 'utf8'));
  value.identity.pin = random(32);
  writeFileSync(file, JSON.stringify(value));
  await assert.rejects(init());
  rmSync(file);
  await assert.rejects(init());
});

test('unselected interfaces, wildcard, loopback and public hosts cannot start a personal listener', async t => {
  const { keys } = await setup(t);
  for (const host of ['0.0.0.0', '::', '127.0.0.1', '203.0.113.5', '169.254.169.254', '100.64.0.10']) {
    await assert.rejects(listenPersonal({ keys, target: {}, host, port: 0, WebSocketServer }));
  }
});

// Explicit opt-in, ephemeral test identity, one selected interface, no production data or host services.
test('real LAN WSS pins before pair/open, rejects other paths and disconnects on cancel',
  { skip: !process.env.CETUS_TEST_LAN_INTERFACE, timeout: 15000 }, async t => {
    const host = personalInterfaces()[Number(process.env.CETUS_TEST_LAN_INTERFACE)].host;
    const { keys, cleanup } = await setup(t);
    const target = new PersonalTargetServer({ ...keys, name: 'test', caps: [], prepare: async () => 'test',
      recheck() {}, context: () => assert.fail(), open: () => assert.fail() });
    const bound = await listenPersonal({ keys, target, host, port: 0, WebSocketServer });
    cleanup.push(() => target.close(), () => bound.close());
    const invite = await target.invite(bound.endpoint, { rules: [{ type: 'session', id: 's', actions: ['session.read'] }] });
    const dial = (path, pin) => {
      const ws = new WebSocket(`wss://${host}:${bound.port}${path}`, {
        ca: keys.tls.certPem, handshakeTimeout: 3000, perMessageDeflate: false,
        checkServerIdentity(_, cert) {
          const spki = new X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' });
          if (createHash('sha256').update(spki).digest('base64url') !== pin) return new Error('pin mismatch');
        },
      });
      ws.on('error', () => {});
      cleanup.push(() => ws.terminate());
      return ws;
    };
    await assert.rejects(once(dial(PERSONAL_PATH.pair, random(32)), 'open'), /pin mismatch/);
    for (const path of ['/mobile/v3', '/mobile/v2', '/personal/bot/v1', '/admin', '/personal/pair/v1?bad']) {
      await assert.rejects(once(dial(path, invite.pin), 'open'), /404/);
    }
    const ws = dial(PERSONAL_PATH.pair, invite.pin);
    await once(ws, 'open');
    const open = { t: 'pair/open', v: 1, kind: invite.kind, targetId: invite.targetId, inviteId: invite.inviteId,
      secret: invite.secret, deviceKey: random(32), deviceName: 'phone', phoneNonce: random(32) };
    ws.send(JSON.stringify(open));
    const challenge = JSON.parse(String((await once(ws, 'message'))[0]));
    assert.equal(challenge.t, 'pair/challenge');
    assert.ok(await verifyText(b64urlDecode(invite.signKey), personalProofText(personalPairTranscript(invite, open, challenge)), challenge.proof));
    target.cancel(invite.inviteId);
    assert.equal((await once(ws, 'close'))[0], 4003);
    assert.equal(target.devices().length, 0);
  });

test('secondary private listener accepts only business, retires its channels before close resolves',
  { skip: !process.env.CETUS_TEST_LAN_INTERFACE, timeout: 15000 }, async t => {
    const host = personalInterfaces()[Number(process.env.CETUS_TEST_LAN_INTERFACE)].host;
    const { keys, cleanup } = await setup(t);
    const attached = [];
    const target = { attach(flow) { attached.push(flow); return { detach: () => attached.pop() }; } };
    const vpn = await listenPersonal({ keys, target, host, port: 0, kind: 'systemVpn', WebSocketServer });
    cleanup.push(() => vpn.close());
    const connect = path => {
      const ws = new WebSocket(`wss://${host}:${vpn.port}${path}`, { ca: keys.tls.certPem,
        checkServerIdentity: (_, cert) => {
          const spki = new X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' });
          if (createHash('sha256').update(spki).digest('base64url') !== keys.identity.pin) return new Error('pin mismatch');
        } });
      ws.on('error', () => {});
      cleanup.push(() => ws.terminate());
      return once(ws, 'open');
    };
    await assert.rejects(connect(PERSONAL_PATH.pair), /404/);
    await connect(PERSONAL_PATH.workbench);
    assert.deepEqual(attached, ['connect']);
    const closing = vpn.close();
    assert.deepEqual(attached, []);
    await closing;
  });
