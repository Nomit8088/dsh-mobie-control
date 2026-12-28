import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dispatchPersonal } from '../lib/personal-dispatch.js';
import { personalHash } from '../lib/personal-access.js';
import { PERSONAL_WRITES, parsePersonalOperation, parsePersonalRpc } from '../lib/personal-rpc.js';
import { PersonalStore } from '../lib/personal-store.js';

const operationId = 'a'.repeat(32);
const query = { t: 'req', id: 'lookup', method: 'personal/operation/get', args: { operationId } };
const unbind = { t: 'req', id: 'remove', method: 'personal/device/unbind', operationId, args: { expectedRev: 1 } };
const revoked = { code: 'auth/binding-revoked' };
const pending = { sessionId: 's1', pendingId: 'pending1', interactionKey: 'call1' };
const cases = [
  { method: 'session/send', resourceId: 's1', status: 'accepted', ack: { accepted: true },
    args: { sessionId: 's1', requestId: operationId, mode: 'queue', content: [{ type: 'text', text: 'first' }] },
    change: { content: [{ type: 'text', text: 'second' }] } },
  { method: 'session/create', resourceId: 'w1', status: 'completed', resultId: 'new-session',
    args: { workspaceId: 'w1' }, change: { workspaceId: 'w2' }, ack: { workspaceId: 'w1', sessionId: 'new-session' } },
  { method: 'approval/respond', resourceId: 's1', status: 'completed', ack: { submitted: true, settleState: 'settled' },
    args: { ...pending, value: 'allowed-once' }, change: { value: 'rejected' } },
  { method: 'question/respond', resourceId: 's1', status: 'accepted', ack: { submitted: true, settleState: 'queued' },
    args: { ...pending, answers: [{ id: 'q1', selected: ['a'] }] }, change: { interactionKey: 'call2' } },
  { method: 'bot/thread/create', resourceId: 'bot1', status: 'completed', resultId: 'thread2',
    args: { title: 'one' }, change: { title: 'two' }, ack: { thread: { threadId: 'thread2' } } },
  { method: 'bot/turn/send', resourceId: 'thread1', status: 'running', resultId: 'turn1',
    args: { threadId: 'thread1', requestId: operationId, text: 'first' }, change: { text: 'second' },
    ack: { status: 'started', turnId: 'turn1', threadId: 'thread1', requestId: operationId, model: 'local/one' } },
  { method: 'bot/model/set', resourceId: 'bot1', status: 'completed', ack: { model: 'local/one' },
    args: { model: 'local/one' }, change: { model: 'local/two' } },
];
assert.deepEqual([...cases.map(c => c.method), unbind.method].sort(), [...PERSONAL_WRITES].sort());

function fixture(t, kind) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'personal-interruption-')));
  const bytes = (length, n) => Buffer.alloc(length, n).toString('base64url');
  const identity = { kind, targetId: bytes(16, 1), signKey: bytes(32, 2), pin: bytes(32, 3) };
  const rules = kind === 'bot' ? [{ type: 'bot', id: 'bot1', actions: ['bot.read', 'bot.chat', 'bot.model'] }] : [
    { type: 'session', id: 's1', actions: ['session.read', 'session.send', 'pending.approval', 'pending.question'] },
    ...['w1', 'w2'].map(id => ({ type: 'workspace', id, actions: ['session.create'] })),
  ];
  let store = new PersonalStore(dir, identity, true);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const bind = n => store.bind({ bindingId: bytes(16, n), deviceKey: bytes(32, n), deviceName: 'phone',
    scope: { rules }, witness: 'local-only' });
  const first = bind(4), other = bind(5);
  const effects = [];
  function connect(binding = first) {
    // In-flight callbacks must retain the old store even once another generation has opened the same files.
    const current = store;
    const { bindingId, grantRev } = binding;
    const peer = { ...binding,
      recheck() { assert.equal(current.get(bindingId)?.grantRev, grantRev); },
      commitCreated(id, result, witness) { current.mark(bindingId, grantRev, id, 'completed', result, witness); },
      settleTurn(id, turn, status) { current.mark(bindingId, grantRev, id, status, turn); },
    };
    const service = {
      async checkOperation() {},
      async request(req) {
        effects.push(req.method);
        assert.fail('a lookup, replay or revoked request reached the backend');
      },
    };
    return { store: current, service, peer, call(frame) {
      const req = parsePersonalRpc(frame, kind);
      assert.ok(req, `invalid test request for ${frame.method}`);
      return dispatchPersonal(current, peer, service, req);
    } };
  }
  function restart() {
    store.close();
    store = new PersonalStore(dir, identity);
    return connect();
  }
  async function verifyRevoked(write) {
    const next = restart();
    assert.ok(store.isRevoked(first.bindingId));
    await assert.rejects(next.call(query), revoked);
    await assert.rejects(next.call(write), revoked);
    assert.deepEqual(await connect(other).call(query), { operationId, status: 'unknown' });
  }
  return { connect, restart, effects, verifyRevoked };
}

for (const { method, args, change, resourceId, ack, status, resultId } of cases) {
  const write = { t: 'req', id: 'write', method, operationId, args };
  const replay = { ...write, id: 'different-frame' };
  const conflict = { ...replay, args: { ...args, ...change } };
  const receipt = (phase, result) => ({ method, operationId, resourceId, status: phase, ...(result ? { resultId: result } : {}) });

  for (const cut of ['intent', 'dispatching', 'recorded', 'revoked in flight']) {
    test(`${method} interrupted at ${cut} never repeats a business effect`, async t => {
      const f = fixture(t, method.startsWith('bot/') ? 'bot' : 'workbench');
      const original = f.connect();
      const { store, peer, service } = original;
      const { bindingId, grantRev } = peer;
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      const pause = () => { entered.resolve(); return resume.promise; };
      service.checkOperation = async (operation, req) => {
        if (!req) return;
        assert.deepEqual(operation, receipt('intent'));
        if (cut === 'intent') await pause();
      };
      service.request = async (req, hostId) => {
        assert.deepEqual(store.lookup(bindingId, grantRev, operationId), receipt('dispatching'));
        assert.match(hostId, /^[0-9a-f]{32}$/);
        assert.notEqual(hostId, operationId);
        f.effects.push(req.method);
        if (cut !== 'recorded') await pause();
        if (method === 'session/create') peer.commitCreated(operationId, resultId, 'private-witness');
        return ack;
      };

      const outbound = original.call(write);
      if (cut === 'recorded') {
        // Drop the transport response after dispatch has durably recorded its evidence.
        await outbound;
      } else {
        await Promise.race([entered.promise, outbound.then(() => assert.fail('missed interruption point'))]);
        const live = receipt(cut === 'intent' ? 'intent' : 'dispatching');
        assert.deepEqual(await original.call(query), live);
        assert.deepEqual(await original.call(replay), live);
        await assert.rejects(original.call(conflict), { code: 'operation/conflict' });
      }

      if (cut === 'revoked in flight') {
        store.revoke(bindingId, grantRev);
        resume.resolve();
        await assert.rejects(outbound, revoked);
      } else {
        const fresh = f.restart();
        if (cut !== 'recorded') {
          resume.resolve();
          await assert.rejects(outbound, { code: 'storage/unavailable' });
        }
        const expected = cut === 'recorded' ? receipt(status, resultId)
          : receipt(cut === 'intent' ? 'not_dispatched' : 'unknown');
        const recovered = await fresh.call(query);
        assert.deepEqual(recovered, expected);
        assert.deepEqual(parsePersonalOperation(recovered), expected);
        assert.deepEqual(await fresh.call(replay), expected);
        await assert.rejects(fresh.call(conflict), { code: 'operation/conflict' });
        if (method === 'session/create') {
          assert.deepEqual(fresh.store.created(bindingId, grantRev), cut === 'recorded'
            ? [{ operationId, resourceId, resultId, resultWitness: 'private-witness' }] : []);
        }
        if (method === 'bot/turn/send' && cut === 'recorded') {
          fresh.service.checkOperation = async op => {
            assert.deepEqual(op, expected);
            fresh.peer.settleTurn(op.operationId, op.resultId, 'completed');
          };
          assert.deepEqual(await fresh.call(query), receipt('completed', resultId));
        }
        fresh.store.revoke(bindingId, grantRev);
      }
      await f.verifyRevoked(replay);
      assert.deepEqual(f.effects, cut === 'intent' ? [] : [method]);
    });
  }
}

for (const { method, args, resourceId, change } of cases.filter(c => c.method.endsWith('/respond'))) {
  test(`${method} only explicit lookups with matching accepted decision evidence can complete`, async t => {
    const f = fixture(t, 'workbench');
    const { store, peer, service, call } = f.connect();
    const { bindingId, grantRev } = peer;
    const write = { t: 'req', id: 'answer', method, args, operationId };
    const digest = fields => personalHash({ v: 1, method, resourceId, args: fields });
    const confirm = fields => store.confirmDecision(bindingId, grantRev, operationId, digest(fields));
    const conflict = { code: 'operation/conflict' };
    service.request = async () => {
      f.effects.push(method);
      assert.throws(() => confirm(args), conflict);
      return { submitted: true, settleState: 'submitted' };
    };
    await call(write);
    assert.throws(() => confirm({ ...args, ...change }), conflict);
    assert.throws(() => store.mark(bindingId, grantRev, operationId, 'completed'), conflict);
    assert.throws(() => store.confirmDecision(bindingId, grantRev + 1, operationId, digest(args)), { code: 'permission/denied' });
    let checks = 0;
    service.checkOperation = async (_op, request, settle) => {
      assert.equal(request, undefined);
      if (settle) { checks++; settle(digest(args)); }
    };
    assert.equal((await call(write)).status, 'accepted');
    assert.equal(checks, 0);
    const lookups = await Promise.all([call(query), call(query)]);
    assert.ok(lookups.every(r => r.status === 'completed'));
    assert.equal(checks, 1);
    assert.equal((await f.restart().call(query)).status, 'completed');
    assert.deepEqual(f.effects, [method]);
  });
}

test('a terminal message acknowledgement or an unknown decision cannot be upgraded by late evidence', async t => {
  for (const { method, args, resourceId } of cases.filter(c => ['session/send', 'question/respond'].includes(c.method))) {
    const f = fixture(t, 'workbench');
    const { store, peer, call } = f.connect();
    const { bindingId, grantRev } = peer;
    store.begin(bindingId, grantRev, { t: 'req', id: 'write', method, args, operationId }, resourceId);
    store.mark(bindingId, grantRev, operationId, 'dispatching');
    const status = method === 'session/send' ? 'accepted' : 'unknown';
    store.mark(bindingId, grantRev, operationId, status);
    assert.throws(() => store.confirmDecision(bindingId, grantRev, operationId, personalHash({ v: 1, method, resourceId, args })),
      { code: 'operation/conflict' });
    assert.equal((await call(query)).status, status);
    assert.deepEqual(f.effects, []);
  }
});

test('self-unbind records a failed peer recheck as not dispatched before returning the error', async t => {
  const f = fixture(t, 'bot');
  const { peer, call } = f.connect();
  peer.recheck = () => { throw Object.assign(new Error('offline'), { code: 'auth/invalid' }); };
  await assert.rejects(call(unbind), { code: 'auth/invalid' });
  const expected = { operationId, method: unbind.method, resourceId: peer.bindingId, status: 'not_dispatched' };
  assert.deepEqual(await f.connect().call(query), expected);
  assert.deepEqual(await f.restart().call(query), expected);
  await assert.rejects(f.connect().call(unbind), { code: 'operation/unknown' });
  assert.deepEqual(f.effects, []);
});

for (const cut of ['intent', 'dispatching', 'revoked']) {
  test(`self-unbind interrupted at ${cut} never reissues the revocation`, async t => {
    const f = fixture(t, 'workbench');
    const { store, peer, call } = f.connect();
    const { bindingId, grantRev } = peer;
    // Unbinding has no async adapter. Interrupt at its two synchronous boundaries without mocking writes.
    if (cut === 'intent') peer.recheck = () => store.close();
    if (cut === 'dispatching') {
      const revoke = store.revoke.bind(store);
      store.revoke = (...args) => {
        assert.equal(store.lookup(bindingId, grantRev, operationId).status, 'dispatching');
        store.close();
        revoke(...args);
      };
    }
    if (cut === 'revoked') {
      await call(unbind);
    } else {
      await assert.rejects(call(unbind), { code: 'storage/unavailable' });
      const fresh = f.restart();
      const expected = { operationId, method: unbind.method, resourceId: bindingId,
        status: cut === 'intent' ? 'not_dispatched' : 'unknown' };
      assert.deepEqual(await fresh.call(query), expected);
      await assert.rejects(fresh.call({ ...unbind, id: 'again' }), { code: 'operation/unknown' });
      assert.equal(fresh.store.get(bindingId).grantRev, grantRev);
      fresh.store.revoke(bindingId, grantRev);
    }
    await f.verifyRevoked(unbind);
    assert.deepEqual(f.effects, []);
  });
}
