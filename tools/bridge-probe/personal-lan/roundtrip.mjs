import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { connectPersonal, listPersonal, pairPersonal } from '../../../apps/mobile/src/personal/access.ts';
import { PersonalWorkbench } from '../../../apps/mobile/src/personal/workbench.ts';
import { isPersonalWrite, parsePersonalInvite } from '../../../packages/mobile-protocol/lib/index.js';
import { phone, random } from '../personal-phone.mjs';
import { reply } from '../personal-rc1/model.mjs';
import { checkColdFiles, checkFileBounds, checkFiles, seedFiles } from './files.mjs';
import { readInvite } from './qr.mjs';
import { transport } from './wss.mjs';

export const evidence = {};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function device(host, status, identity, create) {
  assert.equal(status.host, host.lan.host);
  assert.ok(status.enabled && status.port > 1023);
  // Supply only the public certificate of this throwaway listener to the Node TLS client.
  const ca = JSON.parse(readFileSync(join(host.dataDir, 'personal', 'identity.json'), 'utf8')).tls.certPem;
  if (create) {
    await assert.rejects(transport(status.host, status.port, ca, random(32)).attach('pair', {}), /pin mismatch/);
    evidence.pinRejected = true;
  }
  return phone(transport(status.host, status.port, ca, identity.pin), identity, join(dirname(host.home), 'client'), create);
}

async function openApp(handset, host) {
  const { native, keyRef } = handset;
  const ended = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const deltas = [];
  let view;
  const client = await connectPersonal(native, keyRef, { signal: host.signal,
    onClosed(code) { view?.dispose(); closed.resolve(code); },
    onEvent(frame) {
      view.receive(frame);
      if (frame.t === 'assistant' && frame.frame.chunk?.type === 'text-delta') deltas.push(frame.frame.chunk.text);
      if (frame.event?.type === 'turn/end') ended.resolve();
    },
  });
  view = new PersonalWorkbench(client);
  await view.load();
  const { sessions, chat } = view.getSnapshot();
  assert.deepEqual(sessions.map(item => [item.sessionId, item.canSend]), [[host.allowedId, true]]);
  assert.equal(chat.sessionId, host.allowedId);
  evidence.visibleSessions = sessions.length;
  return { view, client, ended: ended.promise, closed: closed.promise, deltas };
}

function checkChat(view, after, markerHash) {
  const { chat } = view.getSnapshot();
  assert.equal(chat.resyncRequired, 0);
  const items = chat.items.filter(i => i.seq > after && ['user', 'assistant'].includes(i.kind));
  assert.deepEqual(items.map(i => i.kind), ['user', 'assistant']);
  assert.equal(digest(items[0].text), markerHash);
  assert.equal(items[1].text, reply);
}

export function exercise(host) {
  return host.withBridge(async (_, bridge) => {
    await seedFiles(host);
    const service = bridge.direct;
    const initial = await service.execute({ action: 'status' });
    assert.ok(!initial.enabled && !initial.blocked && !initial.devices.length);
    assert.deepEqual(initial.addresses, [host.lan.host]);
    assert.ok(initial.sessions.some(s => s.sessionId === host.allowedId && s.canSend));
    assert.ok(initial.sessions.some(s => s.sessionId === host.allowedId && s.canReadFiles));
    const scope = { rules: [{ type: 'session', id: host.allowedId, actions: ['session.read', 'session.send', 'file.read'] }] };
    const issued = await service.execute({ action: 'invite', revision: initial.revision, host: host.lan.host, scope });
    const qr = await readInvite(issued.invite.svg);
    const parsed = parsePersonalInvite(qr, 'workbench');
    assert.ok(parsed && parsed.inviteId === issued.invite.inviteId);
    evidence.qrDecoded = true;
    const { targetId, kind, pin, signKey } = parsed;
    const identity = { targetId, kind, pin, signKey };
    const handset = await device(host, issued, identity, true);
    const binding = await pairPersonal(handset.native, qr, async ({ bindingId, shortCode }) => {
      const { pending, revision, invite } = await service.execute({ action: 'status' });
      assert.equal(invite.svg, undefined);
      assert.equal(pending.bindingId, bindingId);
      assert.equal(pending.shortCode, shortCode);
      await service.execute({ action: 'decide', revision, inviteId: pending.inviteId, bindingId, decision: 'allow' });
      return 'allow';
    }, host.signal);
    assert.equal((await service.execute({ action: 'status' })).devices[0].bindingId, binding.bindingId);
    evidence.paired = true;
    const other = digest(await host.events(host.otherId));
    await checkFileBounds(host, () => openApp(handset, host));
    evidence.fileBoundsChecked = true;
    const { view, client, ended, deltas } = await openApp(handset, host);
    const after = view.getSnapshot().chat.cursor;
    const marker = `temporary-${random(16)}`;
    const gate = host.model.hold();
    try {
      await checkFiles(host, view, evidence);
      evidence.fileWindows = handset.requests.filter(r => r.method === 'file/read').length;
      assert.equal(evidence.fileWindows, 3);
      const { status, operationId } = await view.send(marker);
      assert.equal(status, 'accepted');
      await gate.started;
      assert.equal(deltas.length, 0);
      gate.release();
      await host.settle(host.allowedId);
      await ended;
      assert.equal(deltas.join(''), reply);
      checkChat(view, after, digest(marker));
      evidence.liveText = true;
      return { port: issued.port, identity, after, other, markerHash: digest(marker), operationId };
    } finally {
      gate.release();
      await client.close();
      handset.assertClosed();
    }
  });
}

export function recover(host, saved) {
  return host.withBridge(async (_, bridge) => {
    const service = bridge.direct;
    const restored = await service.execute({ action: 'status' });
    assert.equal(restored.port, saved.port);
    assert.equal(restored.invite, undefined);
    assert.equal(restored.devices.length, 1);
    const handset = await device(host, restored, saved.identity, false);
    const { bindings, unavailable } = await listPersonal(handset.native, 'workbench');
    assert.equal(unavailable, 0);
    assert.equal(bindings.length, 1);
    const [binding] = bindings;
    assert.equal(binding.bindingId, restored.devices[0].bindingId);
    const { view, client, closed } = await openApp(handset, host);
    evidence.restoredListener = true;
    const receipt = await client.read('personal/operation/get', { operationId: saved.operationId });
    assert.deepEqual(receipt, { operationId: saved.operationId, method: 'session/send', resourceId: host.allowedId, status: 'accepted' });
    const query = { action: 'receipt', bindingId: binding.bindingId, expectedRev: binding.grantRev,
      operationId: saved.operationId, revision: restored.revision };
    assert.deepEqual(await service.execute(query), { receipt: 'accepted' });
    await assert.rejects(service.execute({ ...query, operationId: saved.operationId.slice(0, 8) }));
    await assert.rejects(service.execute({ ...query, expectedRev: binding.grantRev + 1 }));
    evidence.recoveredAccepted = 1;
    checkChat(view, saved.after, saved.markerHash);
    evidence.recoveredReplies = 1;
    await checkColdFiles(host, view, evidence);
    evidence.recoveryWrites = handset.requests.filter(r => isPersonalWrite(r.method)).length;
    assert.equal(evidence.recoveryWrites, 0);
    assert.equal(digest(await host.events(host.otherId)), saved.other);
    evidence.otherUnchanged = true;
    const revoked = await service.execute({ action: 'revoke', revision: restored.revision,
      bindingId: binding.bindingId, expectedRev: binding.grantRev });
    assert.equal(await closed, 'auth/binding-revoked');
    assert.equal(view.getSnapshot().chat, undefined);
    await assert.rejects(connectPersonal(handset.native, handset.keyRef, { signal: host.signal }), /auth\/binding-revoked/);
    handset.assertClosed();
    evidence.revoked = true;
    const stopped = await service.execute({ action: 'disable', revision: revoked.revision });
    assert.ok(!stopped.enabled && !stopped.devices.length);
    assert.equal(stopped.transition, 'ready');
    const release = { action: 'release', revision: stopped.revision, confirm: 'retire-personal' };
    await assert.rejects(service.execute({ ...release, confirm: true }));
    const retired = await service.execute(release);
    assert.equal(retired.transition, 'released');
    assert.equal(retired.blocked, true);
    await assert.rejects(service.execute({ action: 'enable', revision: retired.revision, host: host.lan.host }));
    await assert.rejects(service.execute({ action: 'disable', revision: retired.revision }));
  });
}
