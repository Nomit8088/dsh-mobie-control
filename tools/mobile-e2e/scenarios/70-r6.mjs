#!/usr/bin/env node
/**
 * R6-LAN: admin revokes a device binding while its socket is still open.
 *   binding/revoked{authEpoch} -> per-request denial interaction/revoked ->
 *   server closes 4001 -> reconnect rejected auth/binding-revoked ->
 *   store record revoked+epoch incremented -> the other device keeps its pending
 *   and can still settle it.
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

async function waitConnectionClose(connection, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = connection.closeInfo;
    if (info !== undefined) return info;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return undefined;
}

export default {
  id: 'r6',
  name: 'R6 LAN revocation: binding/revoked+epoch, per-request denial, 4001 close, reconnect rejected, other device unaffected',
  stage: 2,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const phoneA = await ctx.newPhone(0, 'phone-r6-a');
    const tapA = new FrameTap();
    const connectionA = ctx.openConnection(phoneA, { onFrame: tapA.onFrame });
    await connectionA.connect();
    const sessionId = await createSession(connectionA, ctx.workspaceDir, 'r6');
    const subA = await connectionA.subscribe(sessionId);
    const markA = tapA.mark();
    await sendPrompt(connectionA, sessionId, PROMPT_APPROVAL, newRequestId('r6'));
    const approval = await waitApprovalWithRetry(ctx, tapA, connectionA, sessionId, markA, 'r6/approval');
    ctx.assertStep('r6/pending-created', approval && typeof approval.pendingId === 'string', 'live pending created on device A (pendingId=' + approval.pendingId + ')');

    // Device B pairs while the pending is live; the bridge re-delivers live pending.
    const phoneB = await ctx.newPhone(0, 'phone-r6-b');
    const tapB = new FrameTap();
    const connectionB = ctx.openConnection(phoneB, { onFrame: tapB.onFrame });
    await connectionB.connect();
    const pendingOnB = await tapB
      .waitFor((frame) => frame.t === 'approval/request' && frame.pendingId === approval.pendingId, 20000, 'phone-B pending')
      .catch(() => undefined);
    ctx.assertStep('r6/pending-broadcast', pendingOnB !== undefined, 'live pending re-delivered to the second device on connect');

    const before = await ctx.adminBindings(0);
    const beforeBinding = before.items.find((item) => item.bindingId === phoneB.binding.bindingId);
    ctx.assertStep(
      'r6/binding-live-before',
      beforeBinding !== undefined && beforeBinding.revokedAt === null && beforeBinding.authEpoch === 1,
      'binding B live before revoke: ' + JSON.stringify(beforeBinding),
    );

    const revoked = await ctx.adminPost(0, '/revoke', { bindingId: phoneB.binding.bindingId, closeConnections: false });
    evidence('r6: admin revoke response', revoked);
    const revokedFrame = await tapB
      .waitFor((frame) => frame.t === 'binding/revoked', 15000, 'binding/revoked frame')
      .catch(() => undefined);
    ctx.assertStep('r6/binding-revoked-frame', revokedFrame !== undefined && revokedFrame.bindingId === phoneB.binding.bindingId, 'revoked phone received binding/revoked');
    ctx.assertStep(
      'r6/frame-auth-epoch',
      revokedFrame !== undefined && revokedFrame.authEpoch === beforeBinding.authEpoch + 1,
      'binding/revoked carries the new authEpoch=' + (revokedFrame && revokedFrame.authEpoch) + ' (was ' + beforeBinding.authEpoch + ')',
    );

    const answerAfterRevoke = await connectionB.respondApproval(approval.pendingId, 'allowed-once').then((value) => ({ ok: true, value }), (error) => ({ code: error.code }));
    ctx.assertStep('r6/revoked-answer-interaction-revoked', answerAfterRevoke.code === 'interaction/revoked', 'answer attempt after revocation: ' + JSON.stringify(answerAfterRevoke));
    const closeInfoB = await waitConnectionClose(connectionB, 15000);
    ctx.assertStep(
      'r6/per-request-check-closes-4001',
      closeInfoB !== undefined && closeInfoB.code === 4001 && closeInfoB.source === 'server',
      'revoked still-open socket was closed by the server with 4001: ' + JSON.stringify(closeInfoB),
    );

    const reconnectError = await ctx
      .openConnection(phoneB, {})
      .connect()
      .then(() => undefined, (error) => error);
    ctx.assertStep(
      'r6/reconnect-rejected',
      reconnectError !== undefined && reconnectError.code === 'auth/binding-revoked',
      'reconnect rejected with auth/binding-revoked (got ' + (reconnectError && reconnectError.code) + ')',
    );

    const after = await ctx.adminBindings(0);
    const afterBinding = after.items.find((item) => item.bindingId === phoneB.binding.bindingId);
    ctx.assertStep(
      'r6/binding-record-updated',
      afterBinding !== undefined && afterBinding.revokedAt !== null && afterBinding.authEpoch === beforeBinding.authEpoch + 1,
      'binding record after revoke: ' + JSON.stringify(afterBinding),
    );

    const pendingA = await connectionA.pendingList();
    ctx.assertStep('r6/other-device-pending-kept', pendingA.items.some((item) => item.pendingId === approval.pendingId), 'pending remains live for device A');
    const answerA = await connectionA.respondApproval(approval.pendingId, 'allowed-once');
    ctx.assertStep('r6/other-device-answer', answerA && answerA.submitted === true, 'device A answer submitted: ' + JSON.stringify(answerA));
    const closedA = await tapA
      .waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approval.pendingId, 30000, 'device A interaction/closed')
      .catch(() => undefined);
    ctx.assertStep('r6/other-device-settled', closedA !== undefined && closedA.reason === 'settled', 'device A got the durable settled outcome (reason=' + (closedA && closedA.reason) + ')');
    try { await waitTurnEnd(tapA, tapA.mark(), ctx.options.llmTimeoutMs, 'r6 turn/end'); } catch (error) { ctx.progress('r6: turn/end not observed: ' + error.message); }

    const evidenceTable = {
      condition1_record_revoked_epoch_incremented: { revokedAt: afterBinding && afterBinding.revokedAt, authEpoch: afterBinding && afterBinding.authEpoch },
      condition2_reconnect_rejected: reconnectError && reconnectError.code,
      condition3_active_ws_closed: closeInfoB,
      condition4_per_request_denied: { answerCode: answerAfterRevoke.code, closeCode: closeInfoB && closeInfoB.code },
      condition5_pending_revoked_notice: 'binding/revoked + interaction/revoked observed on device B',
      other_device_unaffected: { pendingLive: true, settled: closedA && closedA.reason },
    };
    evidence('r6: protocol §8.5 P1 evidence table', evidenceTable);

    await connectionA.unsubscribe(subA.subId).catch(() => undefined);
    connectionA.close();
    connectionB.close();
    return evidenceTable;
  },
};
