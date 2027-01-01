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
function fixture(overrides = {}, observation = {}, options = {}) {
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
  let connections = 0, leases = 0, closed = 0;
  const service = new BotDshDispatch({
    canDispatch: options.canDispatch,
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      getAccountPolicy: () => ({ status: 'enabled', permissions: actor.scope.permissions, dshHosts: [{ ...host }] }) },
    ledger: { getDshDispatchSettings: () => settings }, nodeKeyPair: generateBotEd25519KeyPair(),
    issueLease: async (_body, leaseSignal) => {
      leases++;
      if (options.leaseDelayMs) await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, options.leaseDelayMs);
        leaseSignal.addEventListener('abort', () => { clearTimeout(timer); reject(leaseSignal.reason); }, { once: true });
      });
      return { payload: { hostPublicKey: key.publicKeyB64Url } };
    },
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
        async next() { return JSON.stringify(response); }, close() { closed++; },
      };
    },
  });
  return { service, calls, host, settings, connections: () => connections, counts: () => ({ leases, connections, closed }),
    read: (action = 'list_sessions', extra = {}) => service.read(actor, { hostId, action, ...extra }, signal) };
}

test('drain between session creation and send retains creation evidence and refuses the second write', async () => {
  let serving = true;
  const f = fixture({ 'session/create': () => { serving = false; return { sessionId: 'created', workspaceId: 'w' }; } },
    {}, { canDispatch: () => serving });
  const prepared = await f.service.prepare(actor, create, signal);
  const receipts = [];
  await assert.rejects(f.service.execute(actor, create, prepared, signal, () => {}, undefined, r => receipts.push(r)),
    { code: 'dsh/result-unknown' });
  assert.equal(receipts[0].sessionId, 'created');
  assert.equal(f.calls.includes('session/send'), false);
  assert.equal(f.service.hasActiveOperation, false);
  await assert.rejects(f.service.prepare(actor, create, signal), { code: 'turn/busy' });
});

test('host probe allows the lease request to finish beyond the old 2.5s window', async () => {
  const f = fixture({}, {}, { leaseDelayMs: 3_000 });
  const listed = await f.read('list_hosts');
  assert.equal(listed.hosts[0].online, true);
});

test('single-host preflight reads workspaces on the probe connection and never caches their contents', async () => {
  const w = { ...workspace };
  const f = fixture({ 'workspace/list': () => ({ items: [w] }) });
  const first = await f.read('preflight_dispatch');
  assert.equal(first.selectedHost.online, true);
  assert.deepEqual(first.selectedWorkspace, { workspaceId: 'w', title: '项目' });
  assert.equal(first.sessions[0].sessionId, 's');
  assert.deepEqual(first.warnings, ['catalog_unavailable']);
  assert.deepEqual(f.calls, ['workspace/list', 'session/list/page', 'pending/snapshot']);
  assert.deepEqual(f.counts(), { leases: 2, connections: 2, closed: 2 });
  w.title = 'Updated';
  assert.equal((await f.read('preflight_dispatch')).selectedWorkspace.title, 'Updated');
  assert.deepEqual(f.counts(), { leases: 4, connections: 4, closed: 4 });
  assert.equal(f.service.hasActiveOperation, false);
});

test('a failed preflight workspace read keeps the handshake result and does not redial', async () => {
  const f = fixture({ 'workspace/list': () => { throw Error('lost response'); } });
  const result = await f.read('preflight_dispatch');
  assert.equal(result.selectedHost.online, true);
  assert.deepEqual(result.warnings, ['workspaces_unavailable']);
  assert.deepEqual(f.calls, ['workspace/list']);
  assert.deepEqual(f.counts(), { leases: 1, connections: 1, closed: 1 });
});

test('single-host preflight drops the workspace response on cancellation or a changed scope or target', async () => {
  for (const change of ['cancel', 'scope', 'grant', 'pin', 'endpoint']) {
    const controller = new AbortController();
    const allowed = new Set([hostId]);
    const f = fixture({ 'workspace/list': () => {
      if (change === 'cancel') controller.abort();
      if (change === 'scope') allowed.clear();
      if (change === 'grant') f.host.grantEpoch++;
      if (change === 'pin') f.host.tlsSpkiSha256B64 = 'new-pin';
      if (change === 'endpoint') f.host.tailnetEndpoint = 'new-endpoint';
      f.service.enforcePolicy();
      return { items: [workspace] };
    } });
    await assert.rejects(f.service.read(actor, { action: 'preflight_dispatch' }, controller.signal, allowed),
      change === 'cancel' ? { name: 'AbortError' } : changed, change);
    assert.deepEqual(f.calls, ['workspace/list']);
    assert.deepEqual(f.counts(), { leases: 1, connections: 1, closed: 1 });
    assert.equal(f.service.hasActiveOperation, false);
  }
});

test('host probe stays fail-closed and logs safe handshake diagnostics on bridge rejection', async () => {
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const key = generateBotEd25519KeyPair();
    const service = new BotDshDispatch({
      admission: {
        checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
        getAccountPolicy: () => ({ status: 'enabled', permissions: actor.scope.permissions, dshHosts: [{ hostId, displayName: '电脑', grantEpoch: 1, tailnetEndpoint: 'wss://100.64.0.1:3780/mobile/bot-v1', tlsSpkiSha256B64: 'secret-spki-pin-value' }] }),
      },
      ledger: { getDshDispatchSettings: () => ({ enabled: true, revision: 1 }) },
      nodeKeyPair: generateBotEd25519KeyPair(),
      issueLease: async () => ({ payload: { hostPublicKey: key.publicKeyB64Url } }),
      dial: async () => ({
        send() {},
        async next() { return JSON.stringify({ t: 'platform/bot-rejected', schemaVersion: 1, code: 'permission/denied' }); },
        close() {},
      }),
    });
    const listed = await service.read(actor, { action: 'list_hosts' }, signal);
    assert.equal(listed.hosts[0].online, false);
    await assert.rejects(() => service.read(actor, { action: 'list_workspaces', hostId }, signal), { code: 'permission/denied' });
    const joined = warnings.join('\n');
    assert.match(joined, /"component":"bot-dsh-handshake"/);
    assert.match(joined, /"stage":"offer-challenge"/);
    assert.match(joined, /"rejectCode":"permission\/denied"/);
    assert.doesNotMatch(joined, /secret-spki-pin-value|100\.64\.0\.1/);
  } finally {
    console.warn = origWarn;
  }
});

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

test('W0 S124 a specific run cannot get a session stop preview or consume an earlier preview', async () => {
  const f = fixture();
  const request = { action: 'stop', sessionId: 's', hostId };
  for (const text of [undefined, '停掉正在跑的这一次打包，后面的计划别动。', '停止会话 sessionId=s 的运行 K1',
    '停止会话 sessionId=other', `停止会话 h_${'b'.repeat(32)} sessionId=s`]) {
    await assert.rejects(f.service.prepare(actor, request, signal, undefined, text), { code: 'capability/unavailable', message: /工作台/ });
  }
  await assert.rejects(f.service.prepare(actor, { ...request, runId: 'K1' }, signal, undefined, '停止会话 sessionId=s'),
    { code: 'capability/unavailable' });
  assert.equal(f.connections(), 0);
  const preview = await f.service.prepare(actor, request, signal, undefined, '停止会话 sessionId=s');
  await assert.rejects(f.service.execute(actor, request, structuredClone(preview), signal, assert.fail), { code: 'permission/denied' });
  await assert.rejects(f.service.execute({ ...actor }, request, preview, signal, assert.fail), { code: 'permission/denied' });
  await assert.rejects(f.service.execute(actor, request, preview, new AbortController().signal, assert.fail), { code: 'permission/denied' });
  assert.equal(f.calls.includes('session/stop'), false);
});

test('W0 S124 a K1 session preview is invalid when K2 is observed before approval consumption', async () => {
  const observed = [], stops = [];
  let active = 'K1', consumed = 0;
  const f = fixture({
    'session/list/page': () => {
      observed.push(active);
      return { items: [{ ...session, runId: active }], hasMore: false, total: 1 };
    },
    'session/stop': args => { stops.push({ active, args }); return { accepted: true }; },
  });
  const request = { action: 'stop', sessionId: 's', hostId };
  const preview = await f.service.prepare(actor, request, signal, undefined, '停止会话 sessionId=s 当前运行');
  assert.deepEqual(stops, []);
  active = 'K2';
  await assert.rejects(f.service.execute(actor, request, preview, signal, () => { consumed++; }), changed);
  assert.deepEqual(observed, ['K1', 'K2']);
  assert.equal(consumed, 0);
  assert.deepEqual(stops, []);
});

test('停止确认时没有运行号且会话已更新，旧预览不能停止新回合', async () => {
  let updatedAt = 1000;
  const f = fixture({ 'session/list/page': () => ({ items: [{ ...session, updatedAt }], hasMore: false, total: 1 }) });
  const request = { action: 'stop', sessionId: 's', hostId };
  const preview = await f.service.prepare(actor, request, signal, undefined, '请停止会话 sessionId=s 的当前回合');
  updatedAt++;
  await assert.rejects(f.service.execute(actor, request, preview, signal, assert.fail), changed);
  assert.ok(!f.calls.includes('session/stop'));
});

test('W0 an explicit current-session stop is approved once and acceptance does not prove termination', async () => {
  const stops = [];
  const f = fixture({ 'session/stop': args => { stops.push(args); return { accepted: true, stopped: true }; } });
  const request = { action: 'stop', sessionId: 's', hostId };
  const preview = await f.service.prepare(actor, request, signal, undefined, '请停止会话 sessionId=s 的当前回合');
  assert.deepEqual(stops, []);
  let consumed = 0;
  const execute = () => f.service.execute(actor, request, preview, signal, () => { consumed++; });
  const first = execute();
  await assert.rejects(execute(), { code: 'permission/denied' });
  assert.deepEqual(await first, { accepted: true, sessionId: 's' });
  assert.equal(consumed, 1);
  assert.deepEqual(stops, [{ sessionId: 's' }]);
});

test('W0 a lost session stop receipt is unknown and never replayed', async () => {
  const f = fixture({ 'session/stop': () => { throw new Error('lost response'); } });
  const request = { action: 'stop', sessionId: 's', hostId };
  const preview = await f.service.prepare(actor, request, signal, undefined, '请停止会话 sessionId=s');
  await assert.rejects(f.service.execute(actor, request, preview, signal, () => {}), { code: 'dsh/result-unknown' });
  await assert.rejects(f.service.execute(actor, request, preview, signal, assert.fail), { code: 'permission/denied' });
  assert.equal(f.calls.filter(method => method === 'session/stop').length, 1);
});

test('T05 wrong workspace on create never receives content, and stop needs positive acceptance', async () => {
  const f = fixture({ 'session/create': () => ({ sessionId: 'created', workspaceId: 'other' }), 'session/stop': () => ({ accepted: false }) });
  for (const request of [create, { action: 'stop', sessionId: 's', hostId }]) {
    const target = await f.service.prepare(actor, request, signal, undefined, request.action === 'stop' ? '停止会话 sessionId=s' : undefined);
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

test('A2A Timeline production wiring records independent task/attempt, locates real tree, registers projection, and stays fail-closed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-timeline-'));
  const ledger = new BotLedger(join(dir, 'ledger.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const key = generateBotEd25519KeyPair();
  const host = { hostId, displayName: 'Mac mini', grantEpoch: 1 };
  const timelineActor = {
    accountId: 'acc_owner',
    botId: 'personal_bot',
    nodeId: 'bn_node',
    context: { dshDispatch: true, managedSkillSpaceId: 'space_main' },
    scope: { threadId: 'main:personal_bot:acc_owner', permissions: { dshDispatch: true } },
  };
  ledger.setDshDispatchEnabled(timelineActor.botId, timelineActor.accountId, true);
  let leasePolicyRevision = undefined;
  let activeTreeId = null;
  let evidence;
  const calls = [];
  const service = new BotDshDispatch({
    admission: {
      checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      getAccountPolicy: () => ({ status: 'enabled', permissions: timelineActor.scope.permissions, dshHosts: [{ ...host }] }),
    },
    ledger,
    nodeKeyPair: generateBotEd25519KeyPair(),
    timelineProjection: (_session, req) => ledger.isTimelineProjectionRegistered(req),
    issueLease: async () => ({
      payload: {
        leaseId: 'lease_1',
        hostPublicKey: key.publicKeyB64Url,
        authEpoch: { account: 2, host: 5, membership: 1, node: 2 },
        ...(leasePolicyRevision !== undefined ? { policyRevision: leasePolicyRevision } : {}),
      },
    }),
    dial: async () => {
      let response;
      let timelineOffered = false;
      return {
        observeAdvertised: true,
        timelineAdvertised: true,
        send(text) {
          const frame = JSON.parse(text);
          if (frame.t === 'platform/bot-offer') {
            timelineOffered = Boolean(frame.timeline);
            const nonce = randomBytes(32).toString('base64url');
            const proof = botDshProofSigningBytes('host-proof', nodeSha256Hex(Buffer.from(text)), nonce);
            response = { t: 'platform/bot-challenge', schemaVersion: 1, nonce, hostProof: sign(null, proof, key.privateKey).toString('base64url') };
          } else if (frame.t === 'platform/bot-hello') {
            response = { t: 'platform/bot-accepted', schemaVersion: 1, ...(timelineOffered ? { timeline: 'bot/v1/dsh-timeline-read' } : {}) };
          } else {
            calls.push(frame.method);
            assert.equal(frame.args.binding.requestId, 'bot_req_2');
            if (frame.method === 'session/timeline/locate') {
              response = { t: 'res', id: frame.id, ok: true, value: { schemaVersion: 1, sessionId: 's_real', activeTreeId, treeIds: activeTreeId ? [activeTreeId] : [], evidence } };
            } else if (frame.method === 'session/timeline/summary') {
              const { taskId, attemptId, binding } = frame.args;
              if (binding.treeId !== activeTreeId) {
                response = { t: 'res', id: frame.id, ok: false, error: { code: 'timeline/not-found' } };
                return;
              }
              response = {
                t: 'res', id: frame.id, ok: true, value: {
                  schemaVersion: 1, taskId, attemptId, sessionId: binding.sessionId, treeId: binding.treeId,
                  title: 'Real DSH Tree', status: 'active', completedUnits: 2, totalUnits: 3, weightedProgress: 6667,
                  activeItems: ['step-3'], pendingItems: [], pausedItems: [], blockedItems: [], recentResults: ['verified'],
                  observedAt: Date.now(), snapshotDigest: 'c'.repeat(64), freshness: 'fresh', truncated: false, evidence,
                },
              };
            } else {
              response = { t: 'res', id: frame.id, ok: false, error: { code: 'protocol/unknown-method' } };
            }
          }
        },
        async next() { return JSON.stringify(response); },
        close() {},
      };
    },
  });

  // 1. Unbound session fails closed without forging task/attempt.
  await assert.rejects(
    () => service.read(timelineActor, { action: 'get_timeline_summary', hostId, sessionId: 's_real' }, signal),
    { code: 'permission/denied' },
  );

  // 2. Real dispatches create a stable taskId and distinct independent attemptIds.
  const target = { host, switchRevision: ledger.getDshDispatchSettings(timelineActor.botId, timelineActor.accountId).revision, targetDigest: 'd'.repeat(64), workspaceId: 'ws_real', workspaceName: 'Repo', sessionId: null, sessionName: null };
  const first = service.recordDispatchAttempt(timelineActor, target, 's_real', 'bot_req_1');
  const second = service.recordDispatchAttempt(timelineActor, target, 's_real', 'bot_req_2');
  assert.ok(first && second);
  assert.equal(first.taskId, second.taskId);
  assert.notEqual(first.attemptId, second.attemptId);
  assert.notEqual(second.attemptId, second.taskId);
  assert.notEqual(second.attemptId, second.requestId);
  assert.equal(second.bindingRevision, 2);

  // 3. Legacy Gateway lease omitting policyRevision fails closed without registering any projection.
  await assert.rejects(
    () => service.read(timelineActor, { action: 'get_timeline_summary', hostId, sessionId: 's_real' }, signal),
    { code: 'capability/unavailable' },
  );
  assert.equal(ledger.findTimelineProjectionForAttempt({ ...second }), null);

  // 4. Upgraded Gateway lease + DSH session with no active tree fails closed.
  leasePolicyRevision = 2864;
  await assert.rejects(
    () => service.read(timelineActor, { action: 'get_timeline_summary', hostId, sessionId: 's_real' }, signal),
    { code: 'timeline/not-found' },
  );
  assert.equal(ledger.findTimelineProjectionForAttempt({ ...second }), null);

  // A legacy active tree or an older request's receipt cannot register this attempt.
  activeTreeId = 'tree_dsh_real_1';
  const observe = () => service.observeSessionTimeline(timelineActor, hostId, 's_real', signal);
  await assert.rejects(observe, { code: 'timeline/not-found' });
  evidence = { requestId: first.requestId, runId: 'e'.repeat(64), revision: 22, completed: false };
  await assert.rejects(observe, { code: 'timeline/not-found' });
  assert.equal(ledger.findTimelineProjectionForAttempt(second), null);
  evidence.requestId = second.requestId;
  const obs = await service.read(timelineActor, { action: 'get_timeline_summary', hostId, sessionId: 's_real' }, signal);
  assert.equal(obs.taskId, second.taskId);
  assert.equal(obs.attemptId, second.attemptId);
  assert.equal(ledger.findTimelineProjectionForAttempt(first), null, 'S097 latest tree cannot establish the earlier attempt');
  assert.equal(obs.summary.treeId, 'tree_dsh_real_1');
  assert.equal(obs.summary.status, 'active');
  assert.equal(obs.freshness, 'fresh');
  const persisted = ledger.findTimelineProjectionForAttempt({ ...second });
  assert.ok(persisted);
  assert.equal(persisted.binding.treeId, 'tree_dsh_real_1');
  assert.equal(persisted.binding.policyRevision, 2864);
  assert.deepEqual(calls, [...Array(4).fill('session/timeline/locate'), 'session/timeline/summary']);
  // Every read rebinds the stored tree to the ledger's request and revalidates the host proof.
  assert.deepEqual((await observe()).summary.evidence, evidence);
  assert.equal(calls.at(-2), 'session/timeline/summary');
  ledger.registerTimelineProjection({ ...persisted, binding: { ...persisted.binding, treeId: 'stale_tree_before_upgrade' } });
  assert.equal((await observe()).summary.treeId, activeTreeId);
  assert.deepEqual(calls.slice(-3), ['session/timeline/summary', 'session/timeline/locate', 'session/timeline/summary']);
  assert.equal(ledger.findTimelineProjectionForAttempt(second).binding.treeId, activeTreeId);
  evidence.requestId = first.requestId;
  await assert.rejects(observe, { code: 'dsh/result-unknown' });
  evidence = undefined;
  await assert.rejects(observe, { code: 'dsh/result-unknown' });

  // 6. Grant revocation / epoch bump invalidates reads fail-closed.
  host.grantEpoch = 2;
  await assert.rejects(
    () => service.read(timelineActor, { action: 'get_timeline_summary', hostId, sessionId: 's_real' }, signal),
    { code: 'dsh/target-changed' },
  );
});

test('personal Bots without explicit managedSpaces derive isolated Timeline spaces only while DSH dispatch is approved and enabled', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'p3-personal-space-'));
  const ledger = new BotLedger(join(dir, 'ledger.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const key = generateBotEd25519KeyPair();
  let hosts = [{ hostId, displayName: 'Mac mini', grantEpoch: 1 }];
  const makeActor = botId => ({
    accountId: 'acc_owner',
    botId,
    nodeId: 'bn_node',
    context: { dshDispatch: true },
    scope: { threadId: `main:${botId}:acc_owner`, personalDefinitionRevision: 1, permissions: { dshDispatch: true } },
  });
  const botA = makeActor('personal_bot_a');
  const botB = makeActor('personal_bot_b');
  const evidence = { requestId: 'bot_req_cetus', runId: 'e'.repeat(64), revision: 8, completed: false };
  const service = new BotDshDispatch({
    admission: {
      checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      getAccountPolicy: () => ({ status: 'enabled', permissions: { dshDispatch: true }, dshHosts: hosts }),
    },
    ledger,
    nodeKeyPair: generateBotEd25519KeyPair(),
    timelineProjection: (_session, req) => ledger.isTimelineProjectionRegistered(req),
    issueLease: async () => ({
      payload: {
        leaseId: 'lease_auto',
        hostPublicKey: key.publicKeyB64Url,
        authEpoch: { account: 2, host: 5, membership: 1, node: 2 },
        policyRevision: 2864,
      },
    }),
    dial: async () => {
      let response;
      return {
        observeAdvertised: true,
        timelineAdvertised: true,
        send(text) {
          const frame = JSON.parse(text);
          if (frame.t === 'platform/bot-offer') {
            const nonce = randomBytes(32).toString('base64url');
            const proof = botDshProofSigningBytes('host-proof', nodeSha256Hex(Buffer.from(text)), nonce);
            response = { t: 'platform/bot-challenge', schemaVersion: 1, nonce, hostProof: sign(null, proof, key.privateKey).toString('base64url') };
          } else if (frame.t === 'platform/bot-hello') {
            response = { t: 'platform/bot-accepted', schemaVersion: 1, timeline: 'bot/v1/dsh-timeline-read' };
          } else if (frame.method === 'session/timeline/locate') {
            response = { t: 'res', id: frame.id, ok: true, value: { schemaVersion: 1, sessionId: 's_cetus', activeTreeId: 'tree_cetus_1', treeIds: ['tree_cetus_1'], evidence } };
          } else if (frame.method === 'session/timeline/summary') {
            const { taskId, attemptId, binding } = frame.args;
            response = {
              t: 'res', id: frame.id, ok: true, value: {
                schemaVersion: 1, taskId, attemptId, sessionId: binding.sessionId, treeId: binding.treeId,
                title: 'New Bot Tree', status: 'active', completedUnits: 1, totalUnits: 2, weightedProgress: 5000,
                activeItems: ['s2'], pendingItems: [], pausedItems: [], blockedItems: [], recentResults: ['ok'],
                observedAt: Date.now(), snapshotDigest: 'e'.repeat(64), freshness: 'fresh', truncated: false, evidence,
              },
            };
          }
        },
        async next() { return JSON.stringify(response); },
        close() {},
      };
    },
  });

  // Disabled DSH connection on botA => no Timeline space (fail-closed).
  assert.equal(service.resolveTimelineSpaceId(botA), undefined);
  ledger.setDshDispatchEnabled(botA.botId, botA.accountId, true);
  ledger.setDshDispatchEnabled(botB.botId, botB.accountId, true);

  const spaceA = service.resolveTimelineSpaceId(botA);
  const spaceB = service.resolveTimelineSpaceId(botB);
  assert.match(spaceA, /^space_[0-9a-f]{32}$/);
  assert.match(spaceB, /^space_[0-9a-f]{32}$/);
  assert.notEqual(spaceA, spaceB);

  // Without approved DSH hosts, space derivation fails closed even if switch is enabled.
  hosts = [];
  assert.equal(service.resolveTimelineSpaceId(botA), undefined);
  hosts = [{ hostId, displayName: 'Mac mini', grantEpoch: 1 }];

  // End-to-end attempt -> locate -> projection -> summary works on a newly created personal Bot without bots.json managedSpaces.
  const target = { host: hosts[0], switchRevision: ledger.getDshDispatchSettings(botA.botId, botA.accountId).revision, targetDigest: 'f'.repeat(64), workspaceId: 'ws_cetus', workspaceName: 'Repo', sessionId: null, sessionName: null };
  const attempt = service.recordDispatchAttempt(botA, target, 's_cetus', 'bot_req_cetus');
  assert.equal(attempt?.spaceId, spaceA);
  const obs = await service.read(botA, { action: 'get_timeline_summary', hostId, sessionId: 's_cetus' }, signal);
  assert.equal(obs.summary.treeId, 'tree_cetus_1');
  assert.equal(Object.hasOwn(obs.summary, 'evidence'), false);
  assert.equal(obs.freshness, 'fresh');
  // botB cannot read botA's session projection.
  await assert.rejects(
    () => service.read(botB, { action: 'get_timeline_summary', hostId, sessionId: 's_cetus' }, signal),
    { code: 'permission/denied' },
  );
});
