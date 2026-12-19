import assert from 'node:assert/strict';
import { randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { botDshProofSigningBytes, parseBotDshDispatches } from '@dsh-mobile/protocol';
import { generateBotEd25519KeyPair, nodeSha256Hex } from '../lib/admission.js';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';
import { BotLedger } from '../lib/ledger.js';

const hostId = `h_${'a'.repeat(32)}`;
const actor = { accountId: 'owner', botId: 'bot', nodeId: 'node', context: { dshDispatch: true }, scope: { permissions: { dshDispatch: true } } };
const signal = new AbortController().signal;
const create = { action: 'create_and_send', hostId, workspaceId: 'w', instruction: '测试' };
const send = { action: 'send_to_session', hostId, sessionId: 's', instruction: '测试' };
const session = { sessionId: 's', title: '会话', workspaceId: 'w', running: true };
const workspace = { workspaceId: 'w', title: '项目', path: '/private/project' };
const changed = { code: 'dsh/target-changed' };

// Exercise the real client, including the host proof and per-connection cursors, without network access.
function fixture(overrides = {}, observation = {}) {
  const key = generateBotEd25519KeyPair();
  const host = { hostId, displayName: '电脑', grantEpoch: 1 };
  const settings = { enabled: true, revision: 1 };
  const calls = [];
  const replies = {
    'workspace/list': () => ({ items: [workspace] }),
    'session/list/page': () => ({ items: [session], hasMore: false, total: 1 }),
    'session/history': () => ({ records: [], hasMore: false }),
    'pending/snapshot': () => ({ items: [] }),
    'session/create': () => ({ sessionId: 'created', workspaceId: 'w' }),
    'session/send': () => ({ accepted: true }),
    ...overrides,
  };
  let connections = 0;
  const service = new BotDshDispatch({
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      getAccountPolicy: () => ({ status: 'enabled', permissions: actor.scope.permissions, dshHosts: [{ ...host }] }) },
    ledger: { getDshDispatchSettings: () => settings }, nodeKeyPair: generateBotEd25519KeyPair(),
    issueLease: () => ({ payload: { hostPublicKey: key.publicKeyB64Url } }),
    dial: async () => {
      connections++;
      let response;
      return {
        observeAdvertised:observation.advertised,
        send(text) {
          const frame = JSON.parse(text);
          if (frame.t === 'platform/bot-offer') {
            observation.offer = frame.observe;
            const nonce = randomBytes(32).toString('base64url');
            const proof = botDshProofSigningBytes('host-proof', nodeSha256Hex(Buffer.from(text)), nonce);
            response = { t: 'platform/bot-challenge', schemaVersion: 1, nonce, hostProof: sign(null, proof, key.privateKey).toString('base64url') };
          } else if (frame.t === 'platform/bot-hello') response = { t: 'platform/bot-accepted', schemaVersion: 1,
            ...(observation.offer && !observation.downgrade ? {observe:observation.offer.capability} : {}) };
          else {
            calls.push(frame.method);
            const value = replies[frame.method](frame.args);
            response = { t: 'res', id: frame.id, ...(value.error ? { ok: false, error: value.error } : { ok: true, value }) };
          }
        },
        async next() { return JSON.stringify(response); }, close() {},
      };
    },
  });
  return { service, calls, host, settings, connections: () => connections,
    read: (action = 'list_sessions', extra = {}) => service.read(actor, { hostId, action, ...extra }, signal) };
}

test('P4 observe binds the exact send and thread, and never probes a legacy host with a new RPC',async()=>{
  const requestId = 'bot_'+'c'.repeat(32);
  const owner = {...actor,scope:{...actor.scope,threadId:'topic',botGrantEpoch:2}};
  const target = {hostId,grantEpoch:1,switchRevision:1,sessionId:'s',requestId};
  const observation = {};
  const record = {sourceId:'a'.repeat(64),runId:'b'.repeat(64),revision:8,kind:'turn_end',requestId,at:123};
  let sent;
  const f = fixture({'coord/observe':()=>({records:[record],resetRequired:false}),
    'session/send':args=>{sent=args;return {accepted:true};}},observation);
  assert.equal(await f.service.observe(owner,target,signal),null);
  assert.deepEqual(f.calls,[]);assert.equal(observation.offer,undefined);
  observation.advertised=true;
  const prepared = await f.service.prepare(owner,send,signal);
  await f.service.execute(owner,send,prepared,signal,()=>{},undefined,undefined,requestId);
  assert.equal(sent.requestId,requestId);
  const scope = observation.offer.scopeDigest;
  assert.deepEqual(await f.service.observe(owner,target,signal),record);
  assert.equal(observation.offer.scopeDigest,scope);
  record.requestId='bot_'+'d'.repeat(32);
  await assert.rejects(f.service.observe(owner,target,signal),{code:'dsh/result-unknown'});
  observation.downgrade=true;
  await assert.rejects(f.service.observe({...owner,scope:{...owner.scope,threadId:'other'}},target,signal));
  assert.notEqual(observation.offer.scopeDigest,scope);
  await assert.rejects(f.service.observe(owner,{...target,grantEpoch:2},signal),changed);
  await assert.rejects(f.service.observe(owner,target,signal,new Set()),{code:'permission/denied'});
  assert.equal(f.calls.filter(m=>m==='coord/observe').length,2);
  assert.equal(f.calls.filter(m=>m==='session/send').length,1);
});

test('T04 exact lookup continues within the same connection and preserves filters', async () => {
  const pages = [];
  const f = fixture({ 'session/list/page': args => {
    pages.push(args);
    return args.cursor ? { items: [session], total: 2, hasMore: false }
      : { items: [{ ...session, sessionId: 's2' }], total: 2, hasMore: true, nextCursor: 'next' };
  } });
  assert.equal((await f.read('get_session_summary', { sessionId: 's' })).session.sessionId, 's');
  assert.equal(f.connections(), 1);
  assert.deepEqual(pages[1], { ...pages[0], cursor: 'next' });
  assert.equal(pages[0].query, 's');
});

test('T04 reject lost rows, repeated cursors, duplicates and mismatched filters', async () => {
  for (const page of [
    { items: [session], hasMore: false, total: 2 },
    { items: [session], hasMore: true },
    { items: [session], hasMore: false, nextCursor: 'extra' },
    { items: [session, session], hasMore: false },
    { items: [{ ...session, workspaceId: 'other' }], hasMore: false },
    { items: Array.from({ length: 51 }, (_, i) => ({ ...session, sessionId: `s${i}` })), hasMore: false },
  ]) await assert.rejects(fixture({ 'session/list/page': () => page }).read('list_sessions', { workspaceId: 'w' }), changed);
  const f = fixture({ 'session/list/page': ({ cursor }) => ({ items: [{ ...session, sessionId: cursor ?? 's' }], hasMore: true, nextCursor: 'again' }) });
  await assert.rejects(f.read(), changed);
  assert.equal(f.calls.length, 2);
});

test('T28 bounded pages, pending titles and incomplete workspace inventory are never complete', async () => {
  let n = 0;
  const f = fixture({ 'session/list/page': () => ({ items: [{ ...session, sessionId: `s${++n}` }], hasMore: true, nextCursor: `c${n}` }) });
  assert.equal((await f.read()).hasMore, true);
  assert.equal(n, 20);
  const pending = fixture({ 'session/list/page': () => ({ items: [session], hasMore: false, titlesPending: true }) });
  assert.equal((await pending.read()).truncated, true);
  await assert.rejects(pending.service.prepare(actor, send, signal), changed);
  const partial = fixture({ 'workspace/list': () => ({ items: [workspace], truncated: true }) });
  assert.equal((await partial.read('list_workspaces')).truncated, true);
  await assert.rejects(partial.service.prepare(actor, create, signal), changed);
  const missing = fixture({ 'workspace/list': () => ({ items: [workspace, {}] }) });
  await assert.rejects(missing.read('list_workspaces'), changed);
});

test('T28 truncated summaries are flagged and workspace paths stay private', async () => {
  const f = fixture({ 'session/history': () => ({ records: [{ truncated: true, event: { type: 'user/message', data: { content: '方案' } } }] }) });
  assert.equal((await f.read('get_session_summary', { sessionId: 's' })).truncated, true);
  assert.doesNotMatch(JSON.stringify(await f.read('list_workspaces')), /private/);
});

test('T04 only the internal catalog sees the workspace digest, which changes if the path changes', async () => {
  const w = { ...workspace };
  const f = fixture({ 'workspace/list': () => ({ items: [w] }) });
  const internal = () => f.service.read(actor, { action: 'list_workspaces', hostId }, signal, new Set([hostId]), true);
  const before = await internal();
  assert.match(before.workspaces[0].directoryDigest, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(before), /private/);
  w.path += '-other';
  assert.notEqual((await internal()).workspaces[0].directoryDigest, before.workspaces[0].directoryDigest);
  assert.deepEqual((await f.read('list_workspaces')).workspaces, [{ workspaceId: 'w', title: '项目' }]);
});

test('T14 losing access while paging drops late data and prevents further reads', async () => {
  const allowed = new Set([hostId]);
  const f = fixture({ 'session/list/page': () => {
    allowed.clear();
    return { items: [session], hasMore: true, nextCursor: 'more' };
  } });
  await assert.rejects(f.service.read(actor, { action: 'list_sessions', hostId }, signal, allowed), { code: 'permission/denied' });
  assert.deepEqual(f.calls, ['session/list/page']);
});

test('T13/T14 empty space intersection prevents preparation and execution before dial', async () => {
  const f = fixture();
  await assert.rejects(f.service.prepare(actor, send, signal, new Set()), { code: 'permission/denied' });
  assert.equal(f.connections(), 0);
  const target = await f.service.prepare(actor, send, signal);
  await assert.rejects(f.service.execute(actor, send, target, signal, assert.fail, new Set()), { code: 'permission/denied' });
  assert.equal(f.connections(), 1);
});

test('T04/T14 changed path, host label, grant, switch or hidden title suffix invalidate approval before consumption', async () => {
  for (const change of ['path', 'host', 'grant', 'switch', 'title']) {
    const w = { ...workspace };
    const s = { ...session, title: 'x'.repeat(161) };
    const f = fixture({ 'workspace/list': () => ({ items: [w] }), 'session/list/page': () => ({ items: [s], hasMore: false }) });
    const target = await f.service.prepare(actor, send, signal);
    if (change === 'path') w.path += '-other';
    if (change === 'host') f.host.displayName += '2';
    if (change === 'grant') f.host.grantEpoch++;
    if (change === 'switch') f.settings.revision++;
    if (change === 'title') s.title += '2';
    await assert.rejects(f.service.execute(actor, send, target, signal, assert.fail), changed);
    assert.ok(!f.calls.includes('session/send'));
  }
});

test('T05 creation evidence precedes the only send even if the response is lost', async () => {
  const events = [];
  const f = fixture({ 'session/send': () => { events.push('send'); throw new Error('timeout'); } });
  const target = await f.service.prepare(actor, create, signal);
  await assert.rejects(f.service.execute(actor, create, target, signal, () => events.push('approved'), undefined,
    receipt => events.push(parseBotDshDispatches([receipt])?.[0])), { code: 'dsh/result-unknown' });
  assert.deepEqual(events, ['approved', { hostId, hostName: '电脑', workspaceName: '项目', sessionId: 'created' }, 'send']);
  assert.deepEqual(f.calls.filter(m => m !== 'workspace/list'), ['session/create', 'session/send']);
});

test('T05 wrong workspace on create never receives content, and stop needs positive acceptance', async () => {
  const f = fixture({ 'session/create': () => ({ sessionId: 'created', workspaceId: 'other' }), 'session/stop': () => ({ accepted: false }) });
  for (const request of [create, { action: 'stop', sessionId: 's', hostId }]) {
    const target = await f.service.prepare(actor, request, signal);
    await assert.rejects(f.service.execute(actor, request, target, signal, () => {}), { code: 'dsh/result-unknown' });
  }
  assert.ok(!f.calls.includes('session/send'));
});

test('T05 title failure after creation retains only the confirmed session ID for lookup', async () => {
  const f = fixture({ 'session/create': () => ({ error: { code: 'operation/unknown', details: { sessionId: 'created', path: '/private' } } }) });
  const request = { ...create, title: '新会话' };
  const target = await f.service.prepare(actor, request, signal);
  const receipts = [];
  await assert.rejects(f.service.execute(actor, request, target, signal, () => {}, undefined, r => receipts.push(r)), { code: 'dsh/result-unknown' });
  assert.deepEqual(receipts, [{ hostId, hostName: '电脑', workspaceName: '项目', sessionId: 'created' }]);
  assert.ok(!f.calls.includes('session/send'));
});

test('T05 concurrent approvals and two reconnects after crash leave one durable association and no replay', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-dispatch-'));
  const db = join(dir, 'ledger.sqlite');
  let ledger = new BotLedger(db);
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const f = fixture({ 'session/send': () => { throw new Error('lost'); } });
  const target = await f.service.prepare(actor, create, signal);
  const { botId, accountId, nodeId } = actor;
  const turn = { botId, accountId, turnId: 'turn', requestId: 'request', threadId: 'main', argsDigest: 'a'.repeat(64) };
  assert.equal(ledger.beginTurnIntent(turn).kind, 'created');
  ledger.markTurnDispatched(turn.turnId);
  const binding = { botId, accountId, nodeId, turnId: turn.turnId, confirmId: 'approval', toolCallId: 'call', argsDigest: target.targetDigest };
  ledger.createConfirmation({ ...binding, toolName: 'bot_dsh_dispatch', title: '确认', summary: '创建', argsPreview: { hostId } });
  const attempt = () => f.service.execute(actor, create, target, signal,
    () => ledger.consumeConfirmation({ ...binding, approved: true }), undefined,
    receipt => ledger.recordTurnEvidence(turn.turnId, 'user:turn', { dshDispatches: [receipt] }));
  const outcomes = await Promise.allSettled([attempt(), attempt()]);
  assert.deepEqual(outcomes.map(r => r.reason?.code).sort(), ['confirm/already-consumed', 'dsh/result-unknown']);
  ledger.close();
  ledger = new BotLedger(db);
  assert.deepEqual(ledger.reconcileCrashedTurns().unknownTurnIds, ['turn']);
  for (const turnId of ['phone1', 'phone2']) {
    assert.equal(ledger.beginTurnIntent({ ...turn, turnId }).kind, 'unknown');
    const evidence = ledger.readTurnEvidence(botId, accountId, turn.threadId, ['user:turn']);
    assert.equal(evidence.get('user:turn').dshDispatches[0].sessionId, 'created');
  }
  assert.equal(ledger.readTurnEvidence(botId, 'other', turn.threadId, ['user:turn']).size, 0);
  assert.deepEqual(f.calls.filter(m => m !== 'workspace/list'), ['session/create', 'session/send']);
});
