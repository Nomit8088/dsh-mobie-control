#!/usr/bin/env node
/**
 * basic: real App client facade over a real dsh+bridge.
 *   admin /pair/new -> App client pairOverTransport (pinned TLS claim) ->
 *   createAppClient().connectHost() -> challenge/hello_ok ->
 *   host/info -> session/list -> createSession -> subscribe snapshot -> RPC history.
 *
 * The pairing/claim/handshake/RPC all execute inside apps/mobile/src/protocol;
 * this scenario only orchestrates and asserts.
 */
import { createClientEventSink, waitUntil } from '../lib/wire.mjs';

export default {
  id: 'basic',
  name: 'pairing + AppClient handshake + host/info + session/list + subscribe snapshot + RPC history',
  stage: 2,
  needs: { hosts: 1, app: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-basic');
    const { sink, events } = createClientEventSink();
    const client = ctx.createAppClientImpl(phone, events);

    const hello = await client.connectHost(phone.binding);
    ctx.assertStep(
      'basic/hello-ok',
      hello && hello.t === 'hello_ok' && hello.host && hello.host.hostId === phone.binding.hostId && hello.binding && hello.binding.bindingId === phone.binding.bindingId && hello.binding.authEpoch === phone.binding.authEpoch,
      'App client handshake hello_ok matches the paired binding (hostId=' + (hello && hello.host && hello.host.hostId) + ' bindingId=' + (hello && hello.binding && hello.binding.bindingId) + ')',
    );
    ctx.assertStep(
      'basic/hello-caps',
      hello && Array.isArray(hello.caps) && ['host/info', 'session/list', 'session/subscribe', 'session/send', 'pending/list', 'approval', 'question'].every((cap) => hello.caps.includes(cap)),
      'negotiated caps include the required P2 set: ' + (hello && hello.caps ? hello.caps.length : '?') + ' caps',
    );
    ctx.assertStep(
      'basic/hello-boot',
      hello && typeof hello.hostBootId === 'string' && hello.hostBootId.length > 0 && Number.isInteger(hello.generation) && hello.generation >= 1,
      'hello_ok carries hostBootId+generation (generation=' + (hello && hello.generation) + ')',
    );
    ctx.assertStep(
      'basic/limits',
      hello && hello.limits && Number.isInteger(hello.limits.maxFrameBytes) && hello.limits.maxFrameBytes > 0,
      'hello_ok limits.maxFrameBytes=' + (hello && hello.limits && hello.limits.maxFrameBytes),
    );

    const readyPhases = await waitUntil(() => sink.phases, (phases) => phases.some((phase) => phase.kind === 'ready'), 5000, 'phase ready');
    const ready = readyPhases.find((phase) => phase.kind === 'ready');
    ctx.assertStep(
      'basic/phase-ready',
      ready && ready.generation === hello.generation && ready.hostBootId === hello.hostBootId,
      'AppClient onPhase(ready) carries the same generation/hostBootId',
    );

    const info = await client.hostInfo();
    ctx.assertStep(
      'basic/host-info',
      info && info.host && info.host.hostId === phone.binding.hostId && Array.isArray(info.caps),
      'host/info over the App connection returns the paired hostId + caps',
    );

    const sessions = await client.refreshSessions();
    ctx.assertStep('basic/session-list', Array.isArray(sessions), 'session/list returned ' + sessions.length + ' sessions via the AppClient facade');

    const created = await client.createSession({ cwd: ctx.workspaceDir });
    ctx.assertStep('basic/session-create', created && typeof created.sessionId === 'string' && created.sessionId.length > 0, 'session/create returned ' + (created && created.sessionId));
    const sessionId = created.sessionId;

    const { subId, snapshot } = await client.openSession(sessionId);
    ctx.assertStep(
      'basic/subscribe-snapshot',
      typeof subId === 'string' && snapshot && Number.isInteger(snapshot.cursor) && Array.isArray(snapshot.records) && typeof snapshot.hasMore === 'boolean' && typeof snapshot.projections === 'object',
      'session/subscribe via AppClient returned subId=' + subId + ' cursor=' + (snapshot && snapshot.cursor) + ' records=' + (snapshot && snapshot.records.length) + ' hasMore=' + (snapshot && snapshot.hasMore),
    );
    ctx.assertStep('basic/active-session', client.activeSessionId === sessionId, 'AppClient tracks the active session');

    const history = await client.rpc('session/history', { sessionId, throughSeq: snapshot.cursor, maxMessages: 20 }, 30000);
    ctx.assertStep(
      'basic/history-rpc',
      history && Array.isArray(history.records) && typeof history.hasMore === 'boolean' && history.records.length === snapshot.records.length,
      'session/history at the snapshot cursor returned ' + (history && history.records.length) + ' records (matches snapshot window)',
    );

    await client.closeSession(sessionId);
    ctx.assertStep('basic/close-session', client.activeSessionId === null, 'AppClient.activeSessionId cleared after closeSession');
    await client.disconnect({ stopReconnect: true });
    ctx.assertStep('basic/disconnect', client.phase.kind === 'offline', 'AppClient.disconnect({stopReconnect:true}) -> phase offline');

    return {
      hostId: phone.binding.hostId,
      bindingId: phone.binding.bindingId,
      generation: hello.generation,
      hostBootId: hello.hostBootId,
      caps: hello.caps.length,
      sessions: sessions.length,
      sessionId,
      cursor: snapshot.cursor,
      historyRecords: history.records.length,
    };
  },
};
