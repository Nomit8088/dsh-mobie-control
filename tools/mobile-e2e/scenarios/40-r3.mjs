#!/usr/bin/env node
/**
 * R3: a pending approval survives a phone disconnect.
 *   approval/request -> close socket -> reconnect -> pending/list still lists it
 *   -> re-delivery on the new connection -> answer -> durable settled.
 */
import { FrameTap, newRequestId, createSession, sendPrompt, waitTurnEnd, evidence } from '../lib/wire.mjs';
import { PROMPT_APPROVAL, PROMPT_APPROVAL_RETRY } from '../lib/prompts.mjs';

async function waitApprovalWithRetry(ctx, tap, connection, sessionId, fromMark, label) {
  try {
    return await tap.waitFor((frame) => frame.t === 'approval/request', ctx.options.llmTimeoutMs, label, fromMark);
  } catch (error) {
    ctx.progress(label + ': no approval within timeout, sending retry prompt (' + error.message + ')');
    const retryMark = tap.mark();
    await sendPrompt(connection, sessionId, PROMPT_APPROVAL_RETRY, newRequestId(label + '-retry'));
    return tap.waitFor((frame) => frame.t === 'approval/request', ctx.options.llmTimeoutMs, label + ' (retry)', retryMark);
  }
}

export default {
  id: 'r3',
  name: 'R3 pending survives phone disconnect: pending/list + re-delivery, answer settles from durable evidence',
  stage: 2,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-r3');
    const tap1 = new FrameTap();
    const connection1 = ctx.openConnection(phone, { onFrame: tap1.onFrame });
    await connection1.connect();
    const sessionId = await createSession(connection1, ctx.workspaceDir, 'r3');
    const sub1 = await connection1.subscribe(sessionId);
    const mark1 = tap1.mark();
    await sendPrompt(connection1, sessionId, PROMPT_APPROVAL, newRequestId('r3'));
    const approval = await waitApprovalWithRetry(ctx, tap1, connection1, sessionId, mark1, 'r3/approval');
    ctx.assertStep(
      'r3/approval-request',
      approval && typeof approval.pendingId === 'string' && typeof approval.toolName === 'string' && approval.sessionId === sessionId,
      'approval/request received before disconnect (pendingId=' + approval.pendingId + ' toolName=' + approval.toolName + ')',
    );
    evidence('r3: pending before disconnect', { pendingId: approval.pendingId, toolName: approval.toolName, sessionId });
    await connection1.unsubscribe(sub1.subId).catch(() => undefined);
    connection1.close();
    tap1.close('r3 phase1 closed');
    await ctx.sleep(600);

    const tap2 = new FrameTap();
    const connection2 = ctx.openConnection(phone, { onFrame: tap2.onFrame });
    await connection2.connect();
    const sub2 = await connection2.subscribe(sessionId);
    ctx.assertStep('r3/reconnect', sub2.snapshot.cursor >= sub1.snapshot.cursor, 'reconnected and re-subscribed (cursor ' + sub1.snapshot.cursor + ' -> ' + sub2.snapshot.cursor + ')');
    const pendingList = await connection2.pendingList();
    const listed = pendingList.items.some((item) => item.pendingId === approval.pendingId);
    ctx.assertStep('r3/pending-list', listed, 'pending/list after reconnect contains the still-live pending (' + pendingList.items.length + ' items)');

    const redelivered = await tap2
      .waitFor((frame) => frame.t === 'approval/request' && frame.pendingId === approval.pendingId, 15000, 'redelivered approval')
      .then(() => true, () => false);
    ctx.assertStep('r3/redelivered-frame', redelivered === true, 'approval/request for the still-live pending re-delivered on the new connection');

    const respond = await connection2.respondApproval(approval.pendingId, 'allowed-once');
    ctx.assertStep(
      'r3/respond-submitted',
      respond && respond.submitted === true && (respond.settleState === 'submitted' || respond.settleState === 'settled'),
      'approval/respond after reconnect: ' + JSON.stringify(respond),
    );
    const closed = await tap2
      .waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approval.pendingId, 30000, 'interaction/closed settled')
      .catch(() => undefined);
    ctx.assertStep(
      'r3/settled-by-durable-evidence',
      closed !== undefined && closed.reason === 'settled',
      'interaction/closed reason=' + (closed && closed.reason) + ' outcome=' + JSON.stringify(closed && closed.outcome),
    );
    ctx.assertStep(
      'r3/durable-outcome',
      closed !== undefined && closed.outcome && closed.outcome.value === 'allowed-once',
      'settled outcome carries the durable approval value: ' + JSON.stringify(closed && closed.outcome),
    );
    try { await waitTurnEnd(tap2, tap2.mark(), ctx.options.llmTimeoutMs, 'r3 turn/end'); } catch (error) { ctx.progress('r3: turn/end not observed: ' + error.message); }
    const pendingAfter = await connection2.pendingList();
    ctx.assertStep('r3/pending-cleared', !pendingAfter.items.some((item) => item.pendingId === approval.pendingId), 'settled pending removed from pending/list');

    await connection2.unsubscribe(sub2.subId).catch(() => undefined);
    connection2.close();
    return { pendingId: approval.pendingId, redelivered, closedReason: closed && closed.reason, settleState: respond.settleState };
  },
};
