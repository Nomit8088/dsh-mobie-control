import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isBotWorkPendingEntry, isDshWorkPendingList, PUSH_EVENT_LIFETIME_MS } from '@dsh-mobile/protocol';
import { PendingManager } from '../src/pending.ts';
import { PendingFreshness } from '../src/pending-freshness.ts';
import { traceTaskInput } from '../src/task-host-trace.ts';
import { workPending } from '../src/work-pending.ts';

const sessionId = 'root', workspaceId = 'workspace', now = 5000;
function fixture(t) {
  const events = [], handlers = new Map(), sent = [];
  const session = { id: sessionId, header: { id: sessionId }, get seq() { return events.length; } };
  const agent = { id: sessionId, session };
  const fresh = new PendingFreshness({ getPendingRemoteEvents: () => [] }, (name, listener) => handlers.set(name, listener));
  const manager = new PendingManager({ owner: { ready: true }, sessions: {}, activeAgent: () => agent,
    workspaceIdForSession: () => workspaceId, strictApprovalEvidence: true, now: () => now,
    claimFreshRequest: frame => fresh.claim(frame), onReminder() {}, log() {}, broadcast: e => sent.push(e) });
  fresh.beforeOpen(); fresh.onReady(); manager.onOwnerReady({ clientId: 'owner', generation: 1 });
  t.after(() => { fresh.disconnect(); manager.dispose(); });
  const append = (type, data) => {
    const e = { type, seq: events.length, data, time: 1000 + events.length };
    events.push(e);
    manager.onSessionEvent(sessionId, e);
    return e;
  };
  const user = { role: 'user', id: 'message', source: { kind: 'user', rpcId: 'original' }, content: [{ type: 'text', text: '执行' }] };
  append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [user] });
  append('turn/start', { turn: 1 });
  append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
  append('user/message', user);
  const trace = traceTaskInput(events, 'original', createHash('sha256').update('执行').digest('hex'));
  assert.equal(trace.status, 'running');
  function open(event, request, id) {
    const done = Promise.withResolvers();
    const signal = new AbortController();
    handlers.get(event)({ ...request, agent, signal: signal.signal }, () => done.promise);
    manager.onWaterfall({ type: 'waterfall', event, agentId: sessionId, eventId: id, request });
    t.after(() => done.resolve());
    return signal;
  }
  function approval() {
    append('tool/call', { turn: 1, name: 'bash', callId: 'a', arguments: '{"command":"原始机密命令"}' });
    append('approval/asked', { callId: 'a', toolName: 'bash', id: 'audit' });
    return open('approval/request', { callId: 'a', toolName: 'bash', reason: '原始理由', expiresAt: now + 5000 }, 'approval');
  }
  function question() {
    const questions = [{ id: 'q1', question: '未公开的版本号？' }];
    append('tool/call', { turn: 1, name: 'ask_user_question', callId: 'b', arguments: JSON.stringify({ questions }) });
    return open('user-questions/request', { wait: { callId: 'b' }, questions }, 'question');
  }
  const read = (time = now, scope = workspaceId) => workPending(manager, session, events, trace, scope, time);
  return { sent, manager, events, trace, read, approval, question, append };
}

test('同一原轮的两张卡只投影未决证据，原号重读不产生新通知、决定或正文', t => {
  const f = fixture(t);
  assert.deepEqual(f.read(), []);
  f.approval(); f.question();
  const before = [f.sent.length, f.manager.currentRevision];
  const cards = f.read();
  assert.deepEqual(cards.map(c => [c.kind, c.revision, c.expiresAt]), [
    ['approval', 6, now + 5000], ['question', 7, now + PUSH_EVENT_LIFETIME_MS],
  ]);
  assert.deepEqual(f.read(), cards);
  assert.deepEqual([f.sent.length, f.manager.currentRevision], before);
  assert.doesNotMatch(JSON.stringify(cards), /pendingId|audit|问题|版本号|理由|命令|工具|toolName|agentId|sessionId|callId/);
  assert.equal(isDshWorkPendingList(cards), true);
  assert.equal(isDshWorkPendingList([...cards, cards[0]]), false);
  const entry = { kind: 'workbench', hostId: 'computer', sessionId, interactionKey: cards[0].interactionKey };
  assert.equal(isBotWorkPendingEntry(entry), true);
  for (const key of ['pendingId', 'reason', 'answers']) {
    assert.equal(isBotWorkPendingEntry({ ...entry, [key]: 'secret' }), false);
    assert.equal(isDshWorkPendingList([{ ...cards[0], [key]: 'secret' }]), false);
  }
});

test('原轮、工作区、工具调用、原卡期限、当前 waterfall 与原决定缺一不可', t => {
  const f = fixture(t), signal = f.approval();
  assert.equal(f.read().length, 1);
  assert.equal(f.read(now, 'other'), undefined);
  assert.equal(f.read(now + 5000), undefined);
  f.events[4].data.turn = 2;
  assert.equal(f.read(), undefined);
  f.events[4].data.turn = 1;
  f.events[5].data.callId = 'other';
  assert.equal(f.read(), undefined);
  f.events[5].data.callId = 'a';
  signal.abort();
  assert.equal(f.read(), undefined);
  const g = fixture(t);
  g.approval();
  g.events.push({ type: 'approval/decided', data: { id: 'audit', outcome: 'allowed-once' }, seq: 6, time: now });
  assert.equal(g.read(), undefined);
});

test('拒绝换题、同名异参、回放、已答及无原调用的问题', t => {
  const f = fixture(t);
  f.question();
  assert.equal(f.read()[0].kind, 'question');
  const call = f.events[4].data, original = call.arguments;
  call.arguments = '{"questions":[{"id":"q1","question":"另一份"}]}';
  assert.equal(f.read(), undefined);
  call.arguments = original;
  f.append('user/message', { id: 'other' });
  assert.equal(f.read(), undefined);
  f.events.pop();
  f.manager.onOwnerDisconnect('offline');
  assert.equal(f.read(), undefined);
  const g = fixture(t);
  g.question();
  g.events.push({ type: 'tool/result', seq: 5, time: now, data: { message: { toolCallId: 'b' } } });
  assert.equal(g.read(), undefined);
  const h = fixture(t);
  h.question(); h.events.pop();
  assert.equal(h.read(), undefined);
});
