import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { reply } from './model.mjs';

export const evidence = {};
const digest = events => createHash('sha256').update(JSON.stringify(events)).digest('hex');

function checkInput(events, requestId) {
  const admitted = events.flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : []);
  const messages = events.filter(e => e.type === 'user/message');
  assert.equal(admitted.length, 1);
  assert.equal(messages.length, 1);
  const message = messages[0].data;
  assert.equal(message.id, admitted[0].id);
  assert.equal(message.source.rpcId, requestId);
  assert.deepEqual(message.content, [{ type: 'text', text: `marker ${requestId}` }]);
  return messages.length;
}

async function withScope(host, run) {
  const { allowedId, otherId } = host;
  return host.withBridge(async deps => {
    const domain = await deps.domain();
    const identity = await domain.checkSession(allowedId);
    const environment = await deps.workspaces.captureSessionEnvironment(allowedId);
    const authorize = () => {
      domain.recheckSession(allowedId, identity);
      assert.equal(deps.workspaces.environmentCurrent(allowedId, environment), true);
    };
    // Scope supplied by the fixture. Device authentication belongs to the personal transport probe.
    const page = await deps.sessions.listPage({ limit: 10 }, {
      key: 'test', authorizationRevision: 1, authorize, canRead: id => id === allowedId,
    });
    assert.equal(page.total, 1);
    assert.deepEqual(page.items.map(item => item.sessionId), [allowedId]);
    assert.ok(!JSON.stringify(page).includes(otherId));
    evidence.scopedSessions = page.total;
    return run({ ...host, sessions: deps.sessions, authorize });
  });
}

export const exercise = host => withScope(host, send);
export const recover = (host, state) => withScope(host, api => readBack(api, state));

async function send({ controller, allowedId: sessionId, otherId, signal, events, settle, model, sessions, authorize }) {
  const requestId = randomUUID();
  const other = digest(await events(otherId));
  const abort = new AbortController();
  const stream = controller.follow({ address: { kind: 'session', sessionId }, assistantStream: true },
    AbortSignal.any([signal, abort.signal]))[Symbol.asyncIterator]();
  const { value: opening } = await stream.next();
  assert.equal(opening.type, 'snapshot');
  const after = opening.cursor;
  const gate = model.hold();
  try {
    const ack = await sessions.prompt({ sessionId, requestId, mode: 'queue',
      content: [{ type: 'text', text: `marker ${requestId}` }] }, authorize);
    assert.equal(ack.accepted, true);
    await gate.started;
    const current = (await events(sessionId)).filter(e => e.seq > after);
    checkInput(current, requestId);
    assert.ok(!current.some(e => ['assistant/message', 'turn/end'].includes(e.type)));
    evidence.admittedBeforeReply = true;
    gate.release();
    let text = '';
    for await (const frame of stream) {
      if (frame.type === 'assistant-stream' && frame.frame.chunk?.type === 'text-delta') text += frame.frame.chunk.text;
      if (frame.type === 'event' && frame.event.type === 'turn/end') break;
    }
    assert.equal(text, reply);
    evidence.streamed = true;
    await settle(sessionId);
    return { requestId, after, other };
  } finally {
    gate.release();
    abort.abort();
    await stream.return?.();
  }
}

async function readBack({ ctx, allowedId, otherId, events, sessions, authorize }, { requestId, after, other }) {
  assert.equal(ctx.agents.get(allowedId), undefined);
  authorize();
  const reopened = await sessions.page({ sessionId: allowedId });
  authorize();
  const actual = (await events(allowedId)).filter(e => e.seq > after);
  assert.deepEqual(reopened.records.map(row => row.event).filter(e => e.seq > after), actual);
  evidence.recoveredInputs = checkInput(actual, requestId);
  const replies = actual.filter(e => e.type === 'assistant/message');
  assert.equal(replies.length, 1);
  assert.deepEqual(replies[0].data.message.content, [{ type: 'text', text: reply }]);
  assert.deepEqual(actual.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind), ['completed']);
  assert.equal(digest(await events(otherId)), other);
  assert.equal(ctx.agents.get(allowedId), undefined);
  evidence.recoveredReplies = replies.length;
  evidence.otherUnchanged = true;
}
