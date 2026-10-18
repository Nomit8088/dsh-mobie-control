#!/usr/bin/env node
/**
 * R5: DSH restart semantics.
 *   bridge TLS identity + device binding persist across the dsh process restart,
 *   hostBootId rotates, the pre-restart pendingId becomes invalid (host-restarted
 *   semantics: pending/list no longer lists it, answering it is unknown-pending),
 *   and session/list still works after the restart.
 */
import { FrameTap, newRequestId, createSession, sendPrompt, evidence } from '../lib/wire.mjs';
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
  id: 'r5',
  name: 'R5 DSH restart: persisted TLS/device identity, hostBootId rotation, stale pending invalid, sessions usable',
  stage: 2,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-r5');
    const host = ctx.host(0);
    const oldTlsFp = host.adminInfo.tlsFp;
    const oldHostId = host.adminInfo.host.hostId;
    const tap1 = new FrameTap();
    const connection1 = ctx.openConnection(phone, { onFrame: tap1.onFrame });
    const hello1 = await connection1.connect();
    const oldBootId = hello1.hostBootId;
    const sessionId = await createSession(connection1, ctx.workspaceDir, 'r5');
    await connection1.subscribe(sessionId);
    const mark1 = tap1.mark();
    await sendPrompt(connection1, sessionId, PROMPT_APPROVAL, newRequestId('r5'));
    const approval = await waitApprovalWithRetry(ctx, tap1, connection1, sessionId, mark1, 'r5/approval');
    evidence('r5: pending before DSH restart', { pendingId: approval.pendingId, sessionId, oldBootId, oldTlsFp });
    connection1.close();
    tap1.close('r5 phase1 closed');

    await host.relaunch();
    const adminInfo2 = host.adminInfo;
    ctx.assertStep(
      'r5/tls-identity-persisted',
      adminInfo2.tlsFp === oldTlsFp && adminInfo2.host.hostId === oldHostId,
      'bridge TLS pin + hostId persisted across DSH restart (tlsFp unchanged)',
    );

    const tap2 = new FrameTap();
    const connection2 = ctx.openConnection(phone, { onFrame: tap2.onFrame });
    const hello2 = await connection2.connect();
    ctx.assertStep(
      'r5/host-boot-id-rotated',
      hello2.hostBootId !== oldBootId && hello2.host.hostId === oldHostId,
      'new connection after restart: hostBootId ' + oldBootId + ' -> ' + hello2.hostBootId,
    );
    ctx.assertStep('r5/generation', Number.isInteger(hello2.generation) && hello2.generation >= 1, 'new connection generation=' + hello2.generation);

    const pendingList = await connection2.pendingList();
    ctx.assertStep(
      'r5/stale-pending-absent',
      !pendingList.items.some((item) => item.pendingId === approval.pendingId),
      'old pendingId is gone after DSH restart (' + pendingList.items.length + ' live items)',
    );
    const staleAnswer = await connection2.respondApproval(approval.pendingId, 'allowed-once').then(() => ({ ok: true }), (error) => ({ code: error.code }));
    ctx.assertStep(
      'r5/stale-answer-invalid',
      staleAnswer && staleAnswer.code === 'interaction/unknown-pending',
      'answering the pre-restart pendingId failed with ' + JSON.stringify(staleAnswer),
    );
    const sessions = await connection2.listSessions();
    ctx.assertStep('r5/sessions-usable', Array.isArray(sessions), 'session/list works against the restarted DSH (' + sessions.length + ' sessions)');
    connection2.close();
    return { oldBootId, newBootId: hello2.hostBootId, oldPendingId: approval.pendingId, tlsFp: adminInfo2.tlsFp };
  },
};
