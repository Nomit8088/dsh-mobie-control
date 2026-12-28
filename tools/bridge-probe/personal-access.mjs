import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mock } from 'node:test';
import { connectPersonal, listPersonal, pairPersonal } from '../../apps/mobile/src/personal/access.ts';
import { PersonalOperations } from '../../apps/mobile/src/personal/operations.ts';
import { PersonalWorkbench } from '../../apps/mobile/src/personal/workbench.ts';
import { createWorkbench, prepareWorkbench, WORKBENCH_CAPS } from '../../packages/dsh-mobile-bridge/src/personal-workbench.ts';
import { captureWrite } from '../../packages/dsh-mobile-bridge/src/personal-session.ts';
import { encodePersonalInvite } from '../../packages/mobile-protocol/lib/index.js';
import { PersonalStore } from '../../packages/mobile-protocol/lib/personal-store.js';
import { PersonalTargetServer } from '../../packages/mobile-protocol/lib/personal-target.js';
import { reply } from './personal-rc1/model.mjs';
import { endpoint, phone, random, testKey } from './personal-phone.mjs';

export const evidence = {};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const history = (client, sessionId) => client.read('session/history', { sessionId, throughSeq: Number.MAX_SAFE_INTEGER });

function checkProjection(host, value, hostRequestId) {
  const wire = JSON.stringify(value);
  for (const item of [hostRequestId, host.otherId, host.cwd, host.home]) assert.ok(!wire.includes(JSON.stringify(item).slice(1, -1)));
}

async function withTarget(host, saved, run) {
  return host.withBridge(async deps => {
    // This in-memory peer is independent of the Bridge listener's enrolled identity and admission markers.
    const dir = join(dirname(host.home), 'in-memory-target');
    const key = testKey(dir, !saved);
    const identity = saved?.identity ?? { kind: 'workbench', targetId: random(16), signKey: key.publicKey, pin: random(32) };
    assert.equal(key.publicKey, identity.signKey);
    const ownerRef = saved?.ownerRef ?? random(16);
    const domain = await deps.domain();
    const write = await captureWrite(deps, host.allowedId);
    assert.equal(write.proof.permission, 'read-only / ask');
    write.check();
    const dispatches = [];
    const store = new PersonalStore(dir, identity, !saved);
    const server = new PersonalTargetServer({ identity, store, name: 'RC1', caps: WORKBENCH_CAPS,
      sign: key.sign, recheck: domain.recheck, prepare: scope => prepareWorkbench(deps, scope),
      context: () => ({ kind: identity.kind, targetId: identity.targetId, ownerRef, workspaceIds: [], limits: { maxFrameBytes: 1048576 } }),
      async open(peer) {
        const business = await createWorkbench(deps, peer);
        return { ...business, async request(req, hostRequestId) {
          if (req.method === 'session/send') dispatches.push({ operationId: req.operationId, hostRequestId });
          return business.request(req, hostRequestId);
        } };
      },
    });
    // Call through to the installed controller. Count prompts separately from model calls and inbox events.
    const prompt = mock.method(deps.ctx.reflect._getImpl('sessionController', true).value, 'prompt');
    try {
      const handset = phone(server, identity, join(dirname(host.home), 'handset'), !saved);
      const result = await run({ server, store, identity, handset, dispatches });
      handset.assertClosed();
      assert.equal(dispatches.length, saved ? 0 : 1);
      assert.equal(prompt.mock.callCount(), dispatches.length);
      evidence[saved ? 'recoveryPrompts' : 'controllerCalls'] = prompt.mock.callCount();
      if (!saved) return { identity, ownerRef, ...result };
    } finally { prompt.mock.restore(); server.close(); }
  });
}

async function pair({ server, identity, handset }, host) {
  const scope = { rules: [{ type: 'session', id: host.allowedId, actions: ['session.read', 'session.send'] }] };
  const invite = await server.invite(endpoint, scope);
  const qr = encodePersonalInvite(invite);
  const rival = phone(server, identity, join(dirname(host.home), 'second-applicant'));
  const binding = await pairPersonal(handset.native, qr, async ({ bindingId, shortCode }) => {
    assert.equal(shortCode, server.pending().shortCode);
    assert.equal(bindingId, server.pending().bindingId);
    await assert.rejects(pairPersonal(rival.native, qr, async () => 'allow', host.signal), /pair\/busy/);
    rival.assertClosed();
    evidence.busyRejected = true;
    await server.decide(invite.inviteId, bindingId, 'allow');
    assert.equal(server.devices().length, 0);
    return 'allow';
  }, host.signal);
  assert.deepEqual(server.devices().map(d => d.bindingId), [binding.bindingId]);
  const repeat = phone(server, identity, join(dirname(host.home), 'replay'));
  await assert.rejects(pairPersonal(repeat.native, qr, async () => 'allow', host.signal), /pair\/expired/);
  repeat.assertClosed();
  evidence.usedInviteRejected = true;
  evidence.paired = true;
  return binding;
}

async function revokeOffline({ server, identity }, host) {
  const offline = phone(server, identity, join(dirname(host.home), 'offline'));
  const invite = await server.invite(endpoint, { rules: [{ type: 'session', id: host.allowedId, actions: ['session.read'] }] });
  const binding = await pairPersonal(offline.native, encodePersonalInvite(invite), async ({ bindingId, shortCode }) => {
    assert.equal(server.pending().shortCode, shortCode);
    await server.decide(invite.inviteId, bindingId, 'allow');
    return 'allow';
  }, host.signal);
  const client = await connectPersonal(offline.native, offline.keyRef, { signal: host.signal });
  const page = await client.read('session/list/page', { limit: 10 });
  assert.deepEqual(page.actionsBySession[host.allowedId], ['session.read']);
  await client.close();
  offline.assertClosed();
  server.revoke(binding.bindingId, binding.grantRev);
}

async function denyOther(open, otherId) {
  const reader = await open();
  await assert.rejects(history(reader, otherId), /permission\/denied/);
  await reader.close();
  evidence.deniedReads = 1;
  // A malicious client can craft a syntactically valid request outside the grant.
  const writer = await open();
  const operationId = randomBytes(16).toString('hex');
  await assert.rejects(writer.dispatch({ t: 'req', id: operationId, method: 'session/send', operationId,
    args: { sessionId: otherId, requestId: operationId, mode: 'queue', content: [{ type: 'text', text: 'denied' }] },
  }), /permission\/denied/);
  await writer.close();
  evidence.deniedWrites = 1;
}

async function loadWorkbench(open, onClosed) {
  let view;
  const client = await open({ onEvent: frame => view.receive(frame), onClosed: code => { view?.dispose(); onClosed?.(code); } });
  view = new PersonalWorkbench(client);
  await view.load();
  return view;
}

export async function exercise(host) {
  const { signal, allowedId, otherId, events, model } = host;
  return withTarget(host, undefined, async target => {
    const { handset, store, dispatches } = target;
    const binding = await pair(target, host);
    await revokeOffline(target, host);
    const open = callbacks => connectPersonal(handset.native, handset.keyRef, { signal, ...callbacks });
    const other = digest(await events(otherId));
    const after = (await events(allowedId)).at(-1).seq;
    await denyOther(open, otherId);
    assert.equal(dispatches.length, 0);
    const app = await loadWorkbench(open);
    const { sessions, chat } = app.getSnapshot();
    assert.deepEqual(sessions.map(s => [s.sessionId, s.canSend]), [[allowedId, true]]);
    assert.equal(chat.sessionId, allowedId);
    evidence.visibleSessions = sessions.length;
    const marker = `RC1-${random(16)}`;
    const gate = model.hold();
    try {
      handset.dropNextAck();
      await assert.rejects(app.send(marker), /ERR_PERSONAL_NETWORK/);
      assert.equal(handset.dropped, 1);
      evidence.droppedAccepted = handset.dropped;
      const { operationId, hostRequestId } = dispatches[0];
      assert.match(hostRequestId, /^[a-f0-9]{32}$/);
      assert.notEqual(hostRequestId, operationId);
      assert.equal(store.lookup(binding.bindingId, binding.grantRev, operationId).status, 'accepted');
      await gate.started;
      const admitted = (await events(allowedId)).filter(e => e.seq > after);
      assert.deepEqual(admitted.filter(e => e.type === 'user/message').map(e => e.data.source.rpcId), [hostRequestId]);
      assert.ok(!admitted.some(e => e.type === 'assistant/message' || e.type === 'turn/end'));
      // Reconnect to the live stream without asking for the lost receipt until the cold start.
      const frames = [];
      const done = Promise.withResolvers();
      const client = await open({ onEvent(frame) {
        frames.push(frame);
        if (frame.event?.type === 'turn/end') done.resolve();
      } });
      const pending = await new PersonalOperations(client).list();
      assert.deepEqual(pending.map(r => [r.operationId, r.status]), [[operationId, 'unknown']]);
      assert.ok(!JSON.stringify(pending).includes(marker));
      evidence.pendingBeforeRestart = pending.length;
      const { subId, snapshot } = await client.read('session/subscribe', { sessionId: allowedId, assistantStream: true });
      assert.ok(JSON.stringify(snapshot).includes(marker));
      gate.release();
      await host.settle(allowedId);
      await done.promise;
      assert.ok(frames.every(frame => frame.subId === subId && frame.sessionId === allowedId));
      const deltas = frames.filter(f => f.t === 'assistant' && f.frame.chunk?.type === 'text-delta');
      assert.equal(deltas.map(f => f.frame.chunk.text).join(''), reply);
      checkProjection(host, [snapshot, frames], hostRequestId);
      evidence.liveText = true;
      await client.close();
      evidence.hostDispatches = dispatches.length;
      return { after, other, operationId, hostRequestId, markerHash: digest(marker) };
    } finally { gate.release(); }
  });
}

export async function recover(host, saved) {
  const { signal, allowedId, otherId, events } = host;
  const { after, other, operationId, hostRequestId, markerHash } = saved;
  return withTarget(host, saved, async ({ handset, server, identity }) => {
    const offline = phone(server, identity, join(dirname(host.home), 'offline'), false);
    await assert.rejects(connectPersonal(offline.native, offline.keyRef, { signal }), /auth\/binding-revoked/);
    offline.assertClosed();
    evidence.offlineRevoked = true;
    const { bindings, unavailable } = await listPersonal(handset.native, 'workbench');
    assert.equal(unavailable, 0);
    assert.equal(bindings.length, 1);
    const [{ keyRef, bindingId, grantRev }] = bindings;
    const open = callbacks => connectPersonal(handset.native, keyRef, { signal, ...callbacks });
    const closed = Promise.withResolvers();
    const app = await loadWorkbench(open, closed.resolve);
    await app.recover();
    const { operations, chat } = app.getSnapshot();
    assert.deepEqual(operations.map(r => [r.operationId, r.status]), [[operationId, 'accepted']]);
    evidence.recoveredAccepted = operations.length;
    const queries = handset.requests.filter(req => req.method === 'personal/operation/get');
    assert.deepEqual(queries.map(q => q.operationId), [operationId]);
    evidence.lookups = queries.length;
    const actual = (await events(allowedId)).filter(e => e.seq > after);
    const inputs = actual.flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : []);
    assert.deepEqual(inputs.map(m => m.source.rpcId), [hostRequestId]);
    assert.deepEqual(actual.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind), ['completed']);
    const visible = chat.items.filter(i => i.seq > after && ['user', 'assistant'].includes(i.kind));
    assert.deepEqual(visible.map(i => i.kind), ['user', 'assistant']);
    assert.equal(digest(visible[0].text), markerHash);
    assert.equal(visible[1].text, reply);
    const page = await history(app.client, allowedId);
    checkProjection(host, page, hostRequestId);
    const replies = page.records.filter(r => r.event.seq > after && r.event.type === 'assistant/message');
    assert.deepEqual(replies.map(r => r.event.data.message.content[0].text), [reply]);
    evidence.recoveredReplies = replies.length;
    assert.equal(digest(await events(otherId)), other);
    evidence.otherUnchanged = true;
    server.revoke(bindingId, grantRev);
    assert.equal(await closed.promise, 'auth/binding-revoked');
    assert.equal(app.getSnapshot().chat, undefined);
    await assert.rejects(history(app.client, allowedId), /auth\/binding-revoked/);
    await assert.rejects(open(), /auth\/binding-revoked/);
    evidence.revoked = true;
    evidence.recoveryWrites = handset.requests.filter(r => r.method === 'session/send').length;
  });
}
