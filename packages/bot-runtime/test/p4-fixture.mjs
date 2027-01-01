import assert from 'node:assert/strict';
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_PENDING_DISPATCH,
  BOT_CAP_BROWSER, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_COORD_VIEW, BOT_CAP_COORD_PLAN, BOT_CAP_TASK_PUSH, BotError, parseBotCoordResult } from '@dsh-mobile/protocol';
import { MastraEngine } from '../lib/index.js';
import { createTaskServerFixture, appClientFor, connectWs } from './p456-transport-fixture.mjs';
import { scriptedModel } from './p2-engine-fixture.mjs';

export async function coord(client, method, args) {
  const result = await client.rpc(method, args);
  assert.equal(result.ok, true, `${method} ${JSON.stringify(result.error)}`);
  assert.deepEqual(parseBotCoordResult(method, result.value), result.value);
  return result.value;
}

export function decision(threadId, card, approved, operationId = 'op_approve_1') {
  const { confirmId, turnId, toolCallId, argsDigest, revision } = card;
  return { threadId, confirmId, turnId, toolCallId, argsDigest, approved, operationId, expectedRevision: revision };
}

export async function setup(t, { enabled = true, p2, coordPublisher, browserTools, installDispatch, identity, secondHost } = {}) {
  const f = await createTaskServerFixture(t, { coordPublisher, browser: !!browserTools, installDispatch, identity, secondHost });
  const { config, ledger, hostId, threadId, dshDispatch } = f;
  Object.assign(config.dshDispatch, { pendingDispatch: enabled, coordView: enabled, taskPush: enabled });
  const model = scriptedModel();
  const creates = [];
  const sends = [];
  const reads = [];
  const session = { workspaceId: 'ws', sessionId: 's1', title: '首页', running: false };
  const host = { kind: 'running', revision: 1, loseReceipt: false };
  // Keep real discovery, binding checks, dispatch and observation. Only the Bridge replies are scripted.
  dshDispatch.withHost = async (_, target, revision, signal, run) => {
    signal.throwIfAborted();
    assert.ok(target.hostId === hostId || secondHost && target.hostId === f.secondHostId);
    return run({ observe: true, async request(method, args) {
      switch (method) {
        case 'workspace/list': return { items: [{ workspaceId: 'ws', title: 'Cetus', path: '/private/demo' }] };
        case 'session/list/page':
          if (host.holdList) await host.holdList(args);
          return { items: host.create ? [] : [session], hasMore: false, total: host.create ? 0 : 1 };
        case 'pending/snapshot': return { items: [] };
        case 'session/create':
          creates.push(args);
          if (host.holdCreate) await host.holdCreate(args);
          return { sessionId: 'created', workspaceId: args.workspaceId };
        case 'session/send':
          sends.push(args);
          if (host.holdSend) await host.holdSend(args);
          if (host.loseReceipt) throw new BotError('dsh/result-unknown');
          return { accepted: true };
        case 'coord/observe':
          reads.push(args);
          if (host.holdObserve) await host.holdObserve(args, target.hostId);
          if (host.offline) throw new BotError('dsh/host-offline');
          return { records: [{ sourceId: 'a'.repeat(64), runId: 'b'.repeat(64), at: f.now,
            revision: host.revision, kind: host.kind, requestId: host.requestId ?? args.requestId }], resetRequired: false };
        default: assert.fail(`unexpected Bridge method ${method}`);
      }
    } });
  };
  if (p2?.dynamic) config.providers = { ...(config.providers ?? {}), mock: { api: 'chat' } };
  // Preview, coordinator and scripted host share the signed fixture's trusted time.
  const engine = new MastraEngine({ config, ledger, dshDispatch, now: () => f.now, modelResolver: () => model, ...(p2 ? { p2 } : {}),
    ...(browserTools && { sandbox: f.sandbox, browserToolsProvider: browserTools(f) }) });
  f.cleanup.defer(() => engine.stop());
  await engine.start();
  for (const method of ['sendTurnStream', 'respondConfirmation', 'createThread', 'clearThread', 'deleteThread', 'listHistory', 'readTaskText', 'readDispatchOriginMessage',
    ...(browserTools || installDispatch ? ['privateDetails', 'decidePrivate'] : [])]) {
    f.engine[method] = engine[method].bind(engine);
  }
  async function connect(modern = true, plan = false) {
    const client = connectWs(f.url);
    f.cleanup.defer(() => client.close());
    await client.waitOpen();
    const frames = [];
    client.ws.on('message', raw => frames.push(JSON.parse(raw.toString())));
    const accepted = await client.handshake(appClientFor(f), [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH,
      ...(browserTools ? [BOT_CAP_BROWSER, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL] : []),
      ...(modern ? [BOT_CAP_PENDING_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_TASK_PUSH] : []),
      ...(plan ? [BOT_CAP_COORD_PLAN] : [])]);
    assert.equal(accepted.t, 'bot/accepted', JSON.stringify(accepted.error));
    if (plan) assert.equal(accepted.context.coordPlan, true);
    for (const flag of ['pendingDispatch', 'coordView', 'taskPush']) {
      assert.equal(accepted.context[flag], modern && enabled ? true : undefined, flag);
    }
    if (modern && enabled) await coord(client, 'bot/coord/watch', { threadId, enabled: true });
    return Object.assign(client, { frames, context: accepted.context });
  }
  let seq = 0;
  async function send(client, text, topic = threadId) {
    const result = await client.rpc('bot/turn/send', { threadId: topic, requestId: `req_p4_${++seq}`, text });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return result.value.turnId;
  }
  async function terminal(client, turnId) {
    const frame = await client.waitForFrame(x => x.t === 'bot/turn/terminal' && x.turnId === turnId);
    assert.equal(frame.status, 'completed', JSON.stringify(frame));
    return frame;
  }
  async function dispatch(client, topic = threadId) {
    const target = host.create ? { action: 'create_and_send', workspaceId: session.workspaceId }
      : { action: 'send_to_session', sessionId: session.sessionId };
    model.plan = [['bot_dsh_dispatch', { ...target, hostId, instruction: '修复首页' }]];
    const turnId = await send(client, host.create ? '新建会话，修复 Cetus 首页' : '帮我把 Cetus 首页改好', topic);
    return client.waitForFrame(x => x.turnId === turnId && ['bot/turn/terminal', 'bot/confirm/request'].includes(x.t));
  }
  async function pending(client, topic = threadId) {
    return (await coord(client, 'bot/dispatch/pending', { threadId: topic })).items;
  }
  async function detach(client, topic = threadId) {
    const frame = await dispatch(client, topic);
    assert.equal(frame.t, 'bot/turn/terminal', JSON.stringify(frame));
    assert.equal(frame.dshDispatches, undefined);
    const cards = await pending(client, topic);
    assert.equal(cards.length, 1, JSON.stringify(frame));
    assert.equal(cards[0].turnId, frame.turnId);
    assert.equal(cards[0].preview.sessionId, host.create ? undefined : session.sessionId);
    assert.deepEqual(creates, []);
    assert.deepEqual(sends, []);
    return cards[0];
  }
  return { ...f, engine, model, sends, creates, reads, host, session, connect, send, terminal, dispatch, pending, detach };
}
