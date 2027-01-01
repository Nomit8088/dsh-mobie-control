import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { connectBotSession, workDraft } from '../src/transport/bot-connection.ts';
import { createTaskHarness, sampleTrustedTime } from './support/bot-task-harness.mjs';
import { access, reader, source } from '../../../packages/bot-runtime/test/cet080-fixture.mjs';

const lookup = (a, scope = 'current') => ({ schemaVersion: 1, requestId: 'Q', threadId: a.threadId, timeZone: 'Asia/Shanghai',
  query: { need: 'status', scope } });

// A single initiating socket and draft. No subscription, history, cache or automatic retry interface.
function phone(owner, args, { turn = false, otherBot = false } = {}) {
  const start = structuredClone(owner);
  const draft = '  我说的是刚才那份。';
  let view, closed = false, initial = !turn, live = owner, now = 1100;
  function valid() {
    if (closed || p.checkBotWorkAccess(start, live, args.query.scope, now) !== 'ok') {
      view = undefined; closed = true; return false;
    }
    return true;
  }
  function accept(v) {
    if (!v || !valid() || v.threadId !== start.threadId || v.requestId !== args.requestId || v.seq !== (view?.seq ?? 0) + 1) return false;
    if (v.phase === 'clear') { closed = true; view = undefined; return true; }
    if (view && (view.phase === 'final' || view.viewRef !== v.viewRef)) return false;
    view = v;
    return true;
  }
  return {
    update(next, time = now) { live = next; now = time; valid(); },
    current() { return valid() ? view : undefined; },
    event(frame, socket = start) {
      return !initial && p.checkBotWorkAccess(start, socket, args.query.scope, now) === 'ok' && accept(p.parseBotWorkViewFrame(frame));
    },
    first(raw, nextId, send) {
      const v = p.parseBotWorkLookupResult(raw);
      if (!initial || !v || v.requestId !== args.requestId || !valid()) return false;
      if (v.outcome !== 'needs_context') {
        if (!accept(v)) return false;
        initial = false;
        return true;
      }
      closed = true;
      if (otherBot || nextId === args.requestId) return false;
      const { timeZone, viewRef, ordinal } = args;
      send(p.parseBotRpcArgs('bot/turn/send', { threadId: start.threadId, requestId: nextId, text: draft,
        workContext: { timeZone, ...(viewRef && { viewRef }), ...(ordinal && { ordinal }) } }));
      return true;
    },
  };
}

test('未装配临时接收器的连接不提议工作扩展，丢弃意外事件且不发新字段', async t => {
  const h = await createTaskHarness(t);
  const { value } = await h.account.connectBot(h), pushed = [];
  const conn = await connectBotSession({ ...value, generation: h.account.currentGeneration(), isCurrent: () => true,
    publicTransport: h.publicTransport, crypto: h.crypto, time: sampleTrustedTime, onPush: frame => pushed.push(frame), onClosed() {} });
  t.after(() => conn.close());
  const args = lookup(access());
  assert.ok(!JSON.stringify(h.observedOffers).includes(p.BOT_CAP_WORK_LOOKUP));
  await assert.rejects(conn.rpc('bot/work/lookup', args), { code: 'capability/unavailable' });
  await assert.rejects(conn.rpc('bot/turn/send', { text: '查询', requestId: 'R', threadId: args.threadId,
    workContext: { timeZone: 'UTC' } }), { code: 'capability/unavailable' });
  assert.equal(h.activeSockets.size, 1);
  for (const socket of h.activeSockets) socket.send(JSON.stringify({ t: 'bot/work/view', schemaVersion: 1, requestId: 'Q',
    threadId: args.threadId, seq: 1, phase: 'final', viewRef: 'L', outcome: 'choose', coverage: 'unknown', prompt: 'restricted' }));
  await conn.rpc('bot/history', {});
  assert.deepEqual(h.rpcCalls, [{ method: 'bot/history', args: {} }]);
  assert.deepEqual(pushed, []);
});

test('W3 协商回环，快查未命中只提交一次原文，未知回执仅查回合原号，展示及其他 Bot 不接投', async t => {
  const h = await createTaskHarness(t);
  const threadId = p.botMainThreadId(h.botId,h.accountId);
  h.setCaps([p.BOT_CAP_CORE,p.BOT_CAP_THREADS,p.BOT_CAP_WORK_LOOKUP,p.BOT_CAP_DSH_DISPATCH,p.BOT_CAP_COORD_VIEW,p.BOT_CAP_TURN_STATUS]);
  h.setMarkers({ threadId, threadsSummary: { activeThreadId: threadId, totalCount: 1 }, dshDispatch:true,coordView:true,workLookup:true,turnStatus:true });
  const pushed = [], views = [];
  const { value } = await h.account.connectBot(h);
  const conn = await connectBotSession({ ...value, generation:h.account.currentGeneration(), isCurrent:()=>true,
    publicTransport:h.publicTransport, crypto:h.crypto, time:sampleTrustedTime, onPush:v=>pushed.push(v), onWorkView:v=>views.push(v), onClosed(){} });
  t.after(()=>conn.close());
  const draft = '  核对昨天那笔。 ', zone = 'Asia/Shanghai';
  const first = { schemaVersion:1, requestId:'Q', threadId, timeZone:zone, query:{need:'status'} };
  let pending = true;
  const make = (id,route='current') => workDraft(conn,{...first,requestId:id},draft,()=>pending,route);
  h.setHandler(({method,args}, ok, fail, socket)=>{
    const {requestId} = args;
    if (method === 'bot/work/lookup') {
      if (requestId === 'view') {
        const view = {schemaVersion:1,threadId,requestId,seq:1,phase:'partial',viewRef:'V',coverage:'partial',outcome:'choose',prompt:'选哪份？'};
        ok(view);
        for (const patch of [{requestId:'foreign'},{seq:4},{},{seq:3}]) socket.send(JSON.stringify({...view,t:'bot/work/view',seq:2,phase:'final',...patch}));
      } else if (requestId === 'lost') fail('transport/idle-timeout','lost');
      else {
        if (requestId === 'changed') pending = false;
        ok({ schemaVersion:1, requestId, outcome:'needs_context' });
      }
    } else if (method === 'bot/turn/send') fail('turn/result-unknown','unknown');
    else if (method === 'bot/turn/status') ok({requestId,status:'unknown'});
    else return false;
    return true;
  });
  const submit = make('Q');
  assert.deepEqual(await submit('R'),{requestId:'R',status:'unknown'});
  await assert.rejects(submit('R2'));
  await assert.rejects(make('Q')('R2'),{code:'turn/cancelled'});
  assert.equal((await make('view')('R3')).phase,'partial');
  await make('other','other-bot')('R4');
  await assert.rejects(make('same')('same'));
  await assert.rejects(make('lost')('R5'));
  await assert.rejects(make('changed')('R6'));
  assert.deepEqual(h.rpcCalls.filter(x=>x.method.startsWith('bot/turn/')), [
    {method:'bot/turn/send',args:{threadId,requestId:'R',text:draft,workContext:{timeZone:zone}}},
    {method:'bot/turn/status',args:{threadId,requestId:'R'}},
  ]);
  assert.deepEqual(pushed,[]); assert.deepEqual(views.map(v=>v.seq),[2]);
});

test('W1 only needs_context can hand off once with a fresh ID and unmodified draft', () => {
  const a = access(), args = lookup(a), r = reader(a), client = phone(a, args), sent = [];
  const response = r.lookup(args, [], { needsContext: true });
  const send = v => sent.push(v);
  assert.equal(client.first({ ...response, requestId: 'wrong' }, 'R', send), false);
  assert.ok(client.first(response, 'R', send));
  assert.equal(client.first(response, 'R2', send), false);
  assert.deepEqual(sent, [{ requestId: 'R', threadId: a.threadId, text: '  我说的是刚才那份。', workContext: { timeZone: args.timeZone } }]);
  assert.equal(phone(a, args).first(response, 'Q', send), false);
  const lost = phone(a, args);
  lost.update(null); lost.update(a);
  assert.equal(lost.first(response, 'R', send), false);
  const answered = phone(a, args);
  assert.ok(answered.first(reader(a).lookup(args, [source(a, '甲')])));
  assert.equal(answered.first(response, 'R', send), false);
  assert.equal(sent.length, 1);
});

test('W1 temporary snapshots replace in order, final can only clear and invalidated devices cannot resume', () => {
  const a = access(), args = lookup(a), client = phone(a, args);
  const first = reader(a).lookup(args, [source(a, '旧值')], { partial: true });
  const last = { ...first, t: 'bot/work/view', phase: 'final', items: [{ ...first.items[0], label: '新值' }], seq: 2 };
  assert.equal(client.event(last), false);
  assert.ok(client.first(first));
  for (const patch of [{ seq: 1 }, { seq: 3 }, { requestId: 'other' }, { viewRef: 'other' }, { threadId: 'main:demo:other' }]) {
    assert.equal(client.event({ ...last, ...patch }), false);
  }
  assert.ok(client.event(last));
  assert.equal(client.current().coverage, 'partial'); assert.equal(client.current().items[0].label, '新值');
  assert.equal(client.event({ ...last, seq: 3 }), false);
  assert.ok(client.event({ t: 'bot/work/view', schemaVersion: 1, threadId: a.threadId, requestId: 'Q', phase: 'clear', seq: 3 }));
  assert.equal(client.current(), undefined);
  assert.equal(client.event({ ...last, seq: 1 }), false);
  const echo = structuredClone(a); delete echo.context.workLookup;
  for (const [live, now] of [[null], [echo], [a, 2000], [{ ...a, allowed: false }], [{ ...a, generation: 2 }],
    [{ ...a, threadId: 'main:demo:other' }], [access()], [{ ...a, context: { ...a.context, deviceId: 'second' } }]]) {
    const screen = phone(a, args);
    assert.ok(screen.first(first)); screen.update(live, now); screen.update(a);
    assert.equal(screen.current(), undefined); assert.equal(screen.event(last), false);
  }
});

test('W1 restricted same-topic and other-topic views reach only the initiating device, never the model', () => {
  const a = access(), r = reader(a);
  const remote = source(a, 'other-topic-marker', { origin: `t:demo:${a.context.accountId}:abcdefgh` });
  const local = source(a, 'device-only-marker'); local.audience = 'device';
  assert.deepEqual(r.bot_work_read('Q', { need: 'status' }, [remote]), { outcome: 'unavailable', coverage: 'unknown' });
  for (const [row, scope] of [[remote, 'visible'], [local, 'current']]) {
    const args = lookup(a, scope), current = phone(a, args, { turn: true }), second = phone(access(), args, { turn: true });
    const model = [], replay = [], history = [], cache = [], diagnostics = [];
    assert.deepEqual(r.bot_work_read(args.requestId, args.query, [row], second.event), { outcome: 'unavailable', coverage: 'unknown' });
    const result = r.bot_work_read(args.requestId, args.query, [row], current.event);
    model.push(result);
    if (result.outcome !== 'shown_in_app') {
      for (const sink of [replay, history, cache, diagnostics]) sink.push(result);
    }
    assert.deepEqual(model, [{ outcome: 'shown_in_app' }]);
    assert.equal(current.current().items[0].label, row.proof.label);
    assert.equal(second.current(), undefined);
    assert.deepEqual([replay, history, cache, diagnostics], [[], [], [], []]);
    assert.equal(r.verifies('Q', current.current().items[0], row), false);
    current.update(null);
    assert.deepEqual(r.bot_work_read('Q', args.query, [row], current.event), { outcome: 'unavailable', coverage: 'unknown' });
  }
});

test('W1 named Bot is local App routing only, missing source grants never fall back to current Bot', () => {
  const a = access(), b = access('other'), row = source(b, 'source-only');
  const args = lookup(b), display = phone(b, args, { otherBot: true });
  assert.equal(reader(a).bot_work_read('T', { need: 'status', scope: 'visible' }, [row]).outcome, 'unavailable');
  assert.throws(() => reader(a).lookup(args, [row]), { code: 'permission/denied' });
  assert.ok(display.first(reader(b).lookup(args, [row])));
  assert.equal(display.current().items[0].label, 'source-only');
  const revoked = { ...b, allowed: false };
  display.update(revoked);
  assert.equal(display.current(), undefined);
  assert.throws(() => reader(revoked).lookup(args, [row]), { code: 'permission/denied' });
  assert.equal(phone(b, args, { otherBot: true }).first(reader(b).lookup(args, [], { needsContext: true }), 'R', assert.fail), false);
});

test('W2 partial and final use the same W1 view, device continuation starts a fresh request', async () => {
  const { WorkReader } = await import('../../../packages/bot-runtime/lib/work-read.js');
  for (const scope of ['current', 'visible']) {
    const a = access(), { accountId, botId, nodeId } = a.context;
    const threadId = scope === 'visible' ? `t:${botId}:${accountId}:otherone` : a.threadId;
    const rows = Array.from({ length: 21 }, (_, i) => ({ title: `临时项目${i}`, observedAt: 1000,
      binding: { accountId, botId, nodeId, threadId: i === 19 ? a.threadId : threadId, spaceId: null, authority: 'jobs', originalId: `j${i}`,
        hostId: 'mac', grantEpoch: 1, requestId: `r${i}` }, assignedAt: 900, activity: [900], sequence: 1,
      freshness: 'current', canonical: true, events: [] }));
    const grants = { access: a, hosts: [{ hostId: 'mac', grantEpoch: 1, label: 'Mac', actions: ['status'] }] };
    const probes = [];
    const projection = { accountId, botId, nodeId, id: 'local', projection: 'coord', page: () => ({ rows }),
      inspect: async binding => { probes.push(binding.threadId); return []; } };
    let receiver;
    const accepted = [];
    const service = new WorkReader(() => grants, [projection], () => 1100, (connection, device, frame) => {
      const ok = connection === a.connectionId && device === a.context.deviceId && receiver.event(frame);
      accepted.push(ok); return ok;
    });
    const page = async (requestId, cursor) => {
      const args = { ...lookup(a, scope), requestId };
      if (cursor) args.query.cursor = cursor;
      assert.ok(p.parseBotWorkLookupArgs(args));
      receiver = phone(a, args, { turn: true });
      const turn = service.begin(requestId, { timeZone: args.timeZone }, { collection: true });
      assert.deepEqual(await turn.display(args.query, new AbortController().signal), { outcome: 'shown_in_app' });
      await assert.rejects(turn.display(args.query, new AbortController().signal));
      turn.end(); return receiver.current();
    };
    const first = await page('first');
    assert.deepEqual(accepted, [true, true]); assert.equal(first.phase, 'final'); assert.equal(first.items.length, 20);
    const last = await page('next', first.nextCursor);
    assert.equal(last.seq, 1); assert.equal(last.items.length, 1); assert.match(last.items[0].label, /项目20$/);
    assert.equal(last.nextCursor, undefined); assert.deepEqual(accepted, [true, true, true]);
    assert.ok(probes.every(thread => thread === a.threadId));
  }
});
