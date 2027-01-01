import assert from 'node:assert/strict';
import { randomBytes, randomUUID, sign } from 'node:crypto';
import { BOT_WORK_READ } from '@dsh-mobile/protocol';
import { setup } from '../../../../packages/bot-runtime/test/p4-fixture.mjs';
import { WorkConnection } from '../../../../packages/bot-runtime/lib/work-query.js';
import { BotCache } from '../../src/store/bot-cache.ts';
import { BotStore } from '../../src/store/bot-store.ts';
import { createNodePublicWssTransport } from '../../src/transport/public-wss-node.ts';
import { PrivateDrafts } from '../../src/chat/private-draft.ts';
import { mount } from '../p5-loop-ui.mjs';
import { createMemoryStore, sampleTrustedTime, waitFor } from './bot-task-harness.mjs';

// Signed loopback with the real mobile sender, Runtime transport and scripted Mastra engine.
export async function phone(t, simulated = true, workTimer, toolTrace, browserTools, installDispatch, { secondHost } = {}) {
  const f = await setup(t, { p2: { dynamic: true }, browserTools, installDispatch, secondHost });
  f.config.skills.managedSpaces = [];
  delete f.config.dshDispatch.coordView;
  delete f.config.dshDispatch.taskPush;
  f.config.dshDispatch.coordTopics = true;
  const { binding, signedLease: lease, deviceKey } = f;
  const { nodeId, botId, registrationId, grantEpoch, accountId } = binding;
  const session = { ...binding, loginSessionId: lease.payload.loginSessionId, role: 'user',
    accessExpiresAt: binding.expiresAt, absoluteExpiresAt: lease.payload.loginAbsoluteExpiresAt };
  const account = {
    getAuthorizedSession: () => session,
    currentGeneration: () => ({ bootId: 'boot', connectionGeneration: 1, taskGeneration: 1 }),
    sampleTrustedTime, ensureBusinessTime: async () => ({ ok: true, value: sampleTrustedTime() }),
    connectBot: async () => ({ ok: true, value: { schemaVersion: 1, binding, lease } }),
    listBots: async () => ({ ok: true, value: { supported: true, bots: [{ nodeId, nodeDisplayName: '节点', grantEpoch,
      role: 'user', presence: 'online', presenceValidForMs: 30_000, bot: { botId, displayName: '小鲸',
        description: '', avatar: null, capabilityPacks: f.capabilityPacks, allowedModels: ['mock/a'] } }] } }),
  };
  const crypto = { randomBytes, signText: async text => sign(null, Buffer.from(text), deviceKey.privateKey).toString('base64url') };
  const storage = createMemoryStore(), cache = new BotCache(storage);
  await cache.init(session);
  const publicTransport = createNodePublicWssTransport({ resolveTestUrl: () => f.url });
  const store = new BotStore({ account, crypto, publicTransport, cache, now: () => f.now, workTimer, toolTrace });
  t.after(() => { store.setForeground(false); store.closeBot(); });
  const calls = [], frames = [], rows = [], inspections = [];
  let now = f.now;
  const hosts = [f.hostId, `h_${'b'.repeat(32)}`].map((hostId, i) => ({ hostId, grantEpoch: 5, label: ['Mac','Windows'][i],
    actions: ['status','recap','artifact','content','pending','blocker'] }));
  const source = { nodeId, botId, accountId, id: 'fixture', projection: 'coord', page: () => ({ rows }),
    async inspect(b) { inspections.push(b); return []; } };
  // Replace only the fixture's grant inventory and factual source. Keep the authenticated access checks and wire delivery.
  if (simulated) {
    const grant = f.dshDispatch.turnGrant.bind(f.dshDispatch);
    t.mock.method(f.dshDispatch, 'turnGrant', (...args) => {
      const g = grant(...args);
      return g && { ...g, hosts: [...g.hosts, { ...g.hosts[0], hostId: hosts[1].hostId }] };
    });
    const create = f.server.workConnection.bind(f.server);
    t.mock.method(f.server, 'workConnection', (conn, s, id) => {
      if (conn.work?.threadId === id) return conn.work;
      const base = create(conn, s, id);
      return conn.work = new WorkConnection(id, () => {
        const granted = base.live();
        return granted && { access: granted.access, hosts, completeSources: [source.id] };
      }, [source], () => now, base.send, conn.workRequests);
    });
  }
  // Establish the complete grant before the first watch. Changing it afterwards must trigger a reset.
  store.syncSession(); store.confirmRegistration({ registrationId, epoch: 1 }); store.setForeground(true);
  await store.openBot(nodeId, botId);
  const active = () => store.getSnapshot().active;
  assert.equal(active().connectionState, 'connected', active().lastError);
  assert.equal(active().context.workLookup, true);
  await store.dshConnection(active().context, { action: 'list' });
  await waitFor(() => store.coord.getSnapshot()?.busy === false && !active().threadsLoading);
  const rpc = store.connection.rpc.bind(store.connection);
  t.mock.method(store.connection, 'rpc', (method, args, options) => {
    if (installDispatch || method === 'bot/work/lookup' || method === 'bot/turn/send' || method === 'bot/private/toolTrace') calls.push({method,args});
    return rpc(method,args,options);
  });
  const frame = store.work.frame.bind(store.work);
  t.mock.method(store.work, 'frame', (conn, v) => { frames.push(v); frame(conn, v); });
  const drafts = new PrivateDrafts(store, {});
  t.after(drafts.mount());
  const ui = mount({store, active, account, variant: true});
  const send = async (text, query, reply = '尚未核实。') => {
    const scope = store.privateDraftScope();
    f.model.plan = query ? [[BOT_WORK_READ, query]] : [];
    f.model.reply = reply;
    drafts.edit(scope, text);
    const error = await drafts.send(scope);
    assert.equal(error, undefined);
    assert.equal(drafts.current().text, '');
    await waitFor(() => !active().inFlightRequest && !active().streaming, 10000);
    assert.doesNotMatch(JSON.stringify(f.model.calls), /\b[SH]\d{2,3}\b|合成事实与时序|预期动作|评分答案|预置上下文|评审提示|DEVICE_ONLY/);
    assert.equal(f.creates.length + f.sends.length, 0);
  };
  const record = (title, host = 0, threadId = f.threadId) => {
    const binding = { nodeId, accountId, botId, threadId, authority: 'jobs', originalId: randomUUID(),
      hostId: hosts[host].hostId, grantEpoch: 5, spaceId: null, requirement: 1, requestId: randomUUID(),
      sessionId: 'session', attemptId: randomUUID(), runId: randomUUID() };
    const row = { binding, title, sequence: 1, assignedAt: now - 86400000, observedAt: now, events: [], activity: [now],
      freshness: 'current', canonical: true, pending: false };
    rows.push(row); return row;
  };
  const event = (r, kind, data = {}) => ({ binding: { ...r.binding }, kind, id: kind, at: now, observedAt: now, ...data });
  const finish = r => {
    r.required = { deliveries: [], checks: ['check'] };
    r.events.push(event(r,'run',{state:'ended'}), event(r,'result',{success:true}), event(r,'check',{passed:true}),
      event(r,'final',{...r.required, resultId:'result'}));
  };
  const display = () => {
    assert.ok(store.work.getSnapshot(), '已发送查询应有临时视图');
    const nodes = ui.view('WorkView'); return ui.text(nodes) + nodes.map(n => n.props.label).join(' ');
  };
  return { ...f, store, account, active, storage, drafts, ui, calls, frames, rows, inspections, source, send, record, event, finish,
    display, state: store.work.getSnapshot, advance: ms => { now += ms; } };
}

export function sales(f) {
  const east = f.record('华东销售表'), national = f.record('全国销售表', 1);
  east.relation = national.relation = 'sales';
  const file = { seq: 1, index: 0, version: 'v1' };
  f.finish(east); east.events.push(f.event(east, 'declared', {file})); east.required.deliveries.push('declared');
  national.events.push(f.event(national, 'run', {state:'running'}), f.event(national, 'step',{text:'正在查重'}));
  f.source.inspect = async (b, need) => {
    f.inspections.push(b);
    return b.originalId === east.binding.originalId ? [f.event(east,'opened',{declarationId:'declared', file}),
      ...(need === 'content' ? [f.event(east,'content',{declarationId:'declared', file, complete:true, text:'华东总额 128 万'})] : [])] : [];
  };
  return {east, national, file};
}
