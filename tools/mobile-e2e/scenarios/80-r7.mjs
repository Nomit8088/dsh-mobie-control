#!/usr/bin/env node
/**
 * R7: two real bridges (two separate dsh processes) paired by one App.
 *   - credentials are distinct per host (hostId/tlsFp/hostPubKey/bindingId) and
 *     each bridge's binding store only contains its own device;
 *   - AppClient.switchHost(A -> B -> A) connects to the right host and the
 *     §6.6 recovery order runs per host;
 *   - per-host pending state is isolated: A's pending never appears in B's
 *     pending/list; after switching back it is still answerable on A;
 *   - assistant/event frames from the inactive host are never delivered.
 *
 * Note: both temporary dsh processes share the machine's DSH_HOME in this
 * harness (credentials/model config reuse), so session lists are NOT asserted
 * disjoint; the isolation asserted here is device credentials + pending +
 * assistant/event routing, which is what the App partitions by hostId.
 */
import { createClientEventSink, waitUntil, newRequestId, evidence } from '../lib/wire.mjs';
import { PROMPT_APPROVAL, PROMPT_APPROVAL_RETRY } from '../lib/prompts.mjs';
import { createPhone, pairPhone, closePhone } from '../lib/app.mjs';

export default {
  id: 'r7',
  name: 'R7 two real bridges: per-host credentials, switchHost A->B->A, pending/assistant isolation',
  stage: 2,
  needs: { hosts: 2, app: true, llm: true },
  async run(ctx) {
    const hostA = ctx.host(0);
    const hostB = ctx.host(1);
    // A real phone has ONE device identity, paired with several computers. Both
    // host bindings must therefore be issued to the same device key so a single
    // AppClient can switchHost() without a device-mismatch certificate failure.
    const phoneA = createPhone(ctx.appRuntime, 'phone-r7-a');
    await pairPhone(ctx.appRuntime, phoneA, hostA.adminBase, { platform: ctx.options.platform, appVersion: ctx.options.appVersion });
    ctx.onScenarioCleanup(async () => closePhone(phoneA));
    const phoneB = createPhone(ctx.appRuntime, 'phone-r7-b');
    phoneB.device = phoneA.device;
    await pairPhone(ctx.appRuntime, phoneB, hostB.adminBase, { platform: ctx.options.platform, appVersion: ctx.options.appVersion });
    ctx.onScenarioCleanup(async () => closePhone(phoneB));

    ctx.assertStep(
      'r7/distinct-hosts',
      phoneA.binding.hostId !== phoneB.binding.hostId && phoneA.binding.tlsFp !== phoneB.binding.tlsFp && phoneA.binding.hostPubKey !== phoneB.binding.hostPubKey && phoneA.binding.bindingId !== phoneB.binding.bindingId,
      'two hosts produced distinct hostId/tlsFp/hostPubKey/bindingId',
    );
    const bindingsA = await ctx.adminBindings(0);
    const bindingsB = await ctx.adminBindings(1);
    ctx.assertStep(
      'r7/binding-store-isolation',
      bindingsA.items.some((item) => item.bindingId === phoneA.binding.bindingId) && !bindingsA.items.some((item) => item.bindingId === phoneB.binding.bindingId) && bindingsB.items.some((item) => item.bindingId === phoneB.binding.bindingId) && !bindingsB.items.some((item) => item.bindingId === phoneA.binding.bindingId),
      'each bridge binding store contains only its own paired device (A=' + bindingsA.items.length + ', B=' + bindingsB.items.length + ')',
    );
    evidence('r7: host credentials', {
      hostA: { hostId: phoneA.binding.hostId, wsUrl: phoneA.binding.wsUrl, tlsFp: phoneA.binding.tlsFp, bindingId: phoneA.binding.bindingId },
      hostB: { hostId: phoneB.binding.hostId, wsUrl: phoneB.binding.wsUrl, tlsFp: phoneB.binding.tlsFp, bindingId: phoneB.binding.bindingId },
    });

    const { sink, events } = createClientEventSink();
    const client = ctx.createAppClientImpl(phoneA, events);
    const helloA = await client.connectHost(phoneA.binding);
    ctx.assertStep('r7/connect-a', helloA && helloA.host.hostId === phoneA.binding.hostId && client.currentHost.hostId === phoneA.binding.hostId, 'connected to host A (' + phoneA.binding.hostId + ')');
    const infoA = await client.hostInfo();
    ctx.assertStep('r7/host-info-a', infoA && infoA.host.hostId === phoneA.binding.hostId, 'host/info on A returns A hostId');
    const sessionsA = await client.refreshSessions();
    ctx.assertStep('r7/session-list-a', Array.isArray(sessionsA), 'session/list works on A (' + sessionsA.length + ')');

    const created = await client.createSession({ cwd: ctx.workspaceDir });
    const sessionA = created.sessionId;
    await client.openSession(sessionA);
    const approvalMark = sink.approvals.length;
    await client.sendMessage(sessionA, PROMPT_APPROVAL, 'queue', newRequestId('r7-a'));
    let approvalA;
    try {
      approvalA = await waitUntil(() => sink.approvals.find((frame) => frame.sessionId === sessionA), (found) => found !== undefined && found.pendingId !== undefined, ctx.options.llmTimeoutMs, 'host A approval');
    } catch (error) {
      ctx.progress('r7: no approval on A yet, sending retry prompt: ' + error.message);
      await client.sendMessage(sessionA, PROMPT_APPROVAL_RETRY, 'queue', newRequestId('r7-a-retry'));
      approvalA = await waitUntil(() => sink.approvals.find((frame) => frame.sessionId === sessionA), (found) => found !== undefined && found.pendingId !== undefined, ctx.options.llmTimeoutMs, 'host A approval (retry)');
    }
    ctx.assertStep('r7/pending-on-a', approvalA && typeof approvalA.pendingId === 'string', 'host A produced a live pending (pendingId=' + approvalA.pendingId + ')');
    // The turn pauses while the approval is pending, so streaming chunks may all
    // have arrived before this point: assert on the whole sink, not on new frames.
    await waitUntil(() => sink.assistants, (frames) => frames.some((frame) => frame.sessionId === sessionA), 120000, 'host A assistant stream')
      .then(() => ctx.assertStep('r7/assistant-on-a', true, 'host A assistant stream frames observed before the approval paused the turn'))
      .catch((error) => ctx.assertStep('r7/assistant-on-a', false, 'host A assistant stream not observed: ' + error.message));

    // ===== switch to host B =================================================
    const switchEventMark = sink.events.length;
    const switchAssistantMark = sink.assistants.length;
    await client.switchHost(phoneB.binding);
    ctx.assertStep('r7/switch-to-b', client.currentHost.hostId === phoneB.binding.hostId, 'AppClient.switchHost(B) currentHost=' + client.currentHost.hostId);
    const infoB = await client.hostInfo();
    ctx.assertStep('r7/host-info-b', infoB && infoB.host.hostId === phoneB.binding.hostId, 'host/info on B returns B hostId (the active connection really moved)');
    const sessionsB = await client.refreshSessions();
    ctx.assertStep('r7/session-list-b', Array.isArray(sessionsB), 'session/list works on B (' + sessionsB.length + '; shared DSH_HOME, list not asserted disjoint)');
    const pendingB = await client.refreshPending();
    ctx.assertStep('r7/pending-isolation', !pendingB.items.some((item) => item.pendingId === approvalA.pendingId), 'host A pending never appears in host B pending/list (' + pendingB.items.length + ' items on B)');
    await ctx.sleep(1500);
    const leakedEvents = sink.events.slice(switchEventMark).filter((frame) => frame.sessionId === sessionA);
    const leakedAssistants = sink.assistants.slice(switchAssistantMark).filter((frame) => frame.sessionId === sessionA);
    ctx.assertStep(
      'r7/assistant-isolation',
      leakedEvents.length === 0 && leakedAssistants.length === 0,
      'no host A event/assistant frame was delivered while host B was active (events=' + leakedEvents.length + ', assistants=' + leakedAssistants.length + ')',
    );

    // ===== switch back to host A ============================================
    await client.switchHost(phoneA.binding);
    ctx.assertStep('r7/switch-back-a', client.currentHost.hostId === phoneA.binding.hostId, 'AppClient.switchHost(A) currentHost=' + client.currentHost.hostId);
    const infoA2 = await client.hostInfo();
    ctx.assertStep('r7/host-info-a2', infoA2 && infoA2.host.hostId === phoneA.binding.hostId, 'host/info after switching back returns A hostId');
    const reopened = await client.openSession(sessionA);
    ctx.assertStep(
      'r7/resubscribe-a',
      reopened && reopened.snapshot && Number.isInteger(reopened.snapshot.cursor) && reopened.snapshot.cursor >= 0,
      'reopened host A session after switch-back (cursor=' + (reopened && reopened.snapshot.cursor) + ')',
    );
    const pendingA2 = await client.refreshPending();
    ctx.assertStep('r7/pending-recovered-on-a', pendingA2.items.some((item) => item.pendingId === approvalA.pendingId), 'the still-live host A pending is listed again after switching back');
    const debugBeforeAnswer = await ctx.adminDebug(0);
    const liveBeforeAnswer = (debugBeforeAnswer.pending && Array.isArray(debugBeforeAnswer.pending.live) ? debugBeforeAnswer.pending.live : []).find((entry) => entry.pendingId === approvalA.pendingId);
    evidence('r7: pending before answer after switch-back', { pendingId: approvalA.pendingId, live: liveBeforeAnswer, pendingItems: pendingA2.items.length });
    const answer = await client.answerApproval(approvalA.pendingId, 'allowed-once');
    ctx.assertStep('r7/answer-a', answer && answer.submitted === true, 'host A pending answered through the AppClient: ' + JSON.stringify(answer));
    const closedA = await waitUntil(() => sink.closed, (frames) => frames.some((frame) => frame.pendingId === approvalA.pendingId), 60000, 'host A interaction/closed').catch(() => undefined);
    const closedFrameA = closedA === undefined ? undefined : closedA.find((frame) => frame.pendingId === approvalA.pendingId);
    if (closedA === undefined || closedFrameA.reason !== 'settled') {
      const debugAfterAnswer = await ctx.adminDebug(0);
      evidence('r7: pending state when durable settled was missing', {
        pendingId: approvalA.pendingId,
        closedFrame: closedFrameA,
        allClosed: sink.closed,
        liveBeforeAnswer,
        pendingDebug: debugAfterAnswer.pending,
        ownerDebug: debugAfterAnswer.owner,
        sinkApprovals: sink.approvals.filter((frame) => frame.sessionId === sessionA),
      });
    }
    ctx.assertStep(
      'r7/settled-a',
      closedFrameA !== undefined && closedFrameA.reason === 'settled',
      'host A pending settled with durable evidence after switch-back (reason=' + (closedFrameA && closedFrameA.reason) + ', outcome=' + JSON.stringify(closedFrameA && closedFrameA.outcome) + ')',
    );
    await client.disconnect({ stopReconnect: true });
    return {
      hostA: { hostId: phoneA.binding.hostId, bindingId: phoneA.binding.bindingId },
      hostB: { hostId: phoneB.binding.hostId, bindingId: phoneB.binding.bindingId },
      pendingIdA: approvalA.pendingId,
      pendingIsolation: true,
      assistantIsolation: true,
      sessionsA: sessionsA.length,
      sessionsB: sessionsB.length,
      approvalEvents: sink.approvals.length - approvalMark,
      hostBPorts: hostB.ports,
    };
  },
};
