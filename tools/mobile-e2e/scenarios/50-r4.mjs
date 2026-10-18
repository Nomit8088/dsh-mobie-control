#!/usr/bin/env node
/**
 * R4: approval arbitration between the real App connection and a desktop-like
 * official owner client (same $events broadcast race as the desktop browser).
 *
 *   desktop-first: desktop answers the waterfall -> mobile must receive a
 *     DURABLE settled outcome (not a guessed close), eventId mapping asserted
 *     through /admin/debug;
 *   mobile-first: mobile answers -> desktop owner receives cancel for the same
 *     eventId -> mobile settled; duplicate same-value answer is idempotent and a
 *     different-value answer is rejected with interaction/conflict.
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

/**
 * Wait for a desktop-owner frame that arrived AFTER `fromMark`, matching
 * predicate. DesktopOwner.waitFor scans the whole frame list, which would match
 * the previous approval round's waterfall (same session/agentId); R4 needs the
 * round-scoped variant.
 */
async function waitDesktopFrameAfter(desktop, fromMark, predicate, timeoutMs, label) {
  const scan = () => desktop.frames.find((frame) => frame.__idx >= fromMark && predicate(frame));
  const existing = scan();
  if (existing !== undefined) return existing;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (desktop.closed !== undefined) throw new Error('desktop owner WS closed (code=' + desktop.closed.code + ') while waiting for ' + label);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const found = scan();
    if (found !== undefined) return found;
  }
  throw new Error('timeout ' + timeoutMs + 'ms waiting for ' + label + '; frames since mark=' + JSON.stringify(desktop.frames.filter((frame) => frame.__idx >= fromMark).slice(-6).map((frame) => ({ type: frame.type, event: frame.event, eventId: frame.eventId }))).slice(0, 700));
}

async function waitDesktopWaterfall(desktop, fromMark, sessionId, timeoutMs, label) {
  // Filter by agentId: a failed earlier scenario may have left a live pending in
  // another session, and the gateway re-delivers live pendings to a new owner.
  return waitDesktopFrameAfter(
    desktop,
    fromMark,
    (frame) => frame.type === 'waterfall' && frame.event === 'approval/request' && frame.agentId === sessionId,
    timeoutMs,
    label,
  );
}

export default {
  id: 'r4',
  name: 'R4 approval arbitration: desktop-first -> durable settled; mobile-first -> desktop cancel + settled; duplicate/conflict',
  stage: 2,
  needs: { hosts: 1, app: true, desktop: true, llm: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-r4');
    const desktop = await ctx.ensureDesktop(0);
    const tap = new FrameTap();
    const connection = ctx.openConnection(phone, { onFrame: tap.onFrame });
    await connection.connect();
    const sessionId = await createSession(connection, ctx.workspaceDir, 'r4');
    const sub = await connection.subscribe(sessionId);

    // ===== round 1: desktop answers first ===================================
    const mobileMark1 = tap.mark();
    const desktopMark1 = desktop.frames.length;
    await sendPrompt(connection, sessionId, PROMPT_APPROVAL, newRequestId('r4-desktop-first'));
    const approvalA = await waitApprovalWithRetry(ctx, tap, connection, sessionId, mobileMark1, 'r4/approval-a');
    const waterfallA = await waitDesktopWaterfall(desktop, desktopMark1, sessionId, 60000, 'desktop approval waterfall A');
    const debugA = await ctx.adminDebug(0);
    const liveA = (debugA.pending && Array.isArray(debugA.pending.live) ? debugA.pending.live : []).find((entry) => entry.pendingId === approvalA.pendingId);
    ctx.assertStep(
      'r4/event-id-mapping',
      liveA !== undefined && liveA.eventId === waterfallA.eventId,
      'mobile pendingId=' + approvalA.pendingId + ' maps to gateway eventId=' + (liveA && liveA.eventId) + '; desktop waterfall eventId=' + waterfallA.eventId,
    );
    const desktopAnswerA = await desktop.answer(waterfallA.eventId, 'allowed-once');
    evidence('r4: desktop answered first', { eventId: waterfallA.eventId, desktopHttp: desktopAnswerA });
    ctx.assertStep('r4/desktop-answer-http', desktopAnswerA.status === 200, 'desktop $events/result accepted (HTTP ' + desktopAnswerA.status + ')');
    const closedA = await tap
      .waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approvalA.pendingId, 30000, 'mobile interaction/closed A')
      .catch(() => undefined);
    ctx.assertStep(
      'r4/desktop-first-settled',
      closedA !== undefined && closedA.reason === 'settled',
      'desktop answered first: mobile must get a durable settled, not a guessed outcome; reason=' + (closedA && closedA.reason),
    );
    ctx.assertStep('r4/desktop-first-durable-value', closedA !== undefined && closedA.outcome && closedA.outcome.value === 'allowed-once', 'settled outcome=' + JSON.stringify(closedA && closedA.outcome));
    try { await waitTurnEnd(tap, tap.mark(), ctx.options.llmTimeoutMs, 'r4 first turn/end'); } catch (error) { ctx.progress('r4: first turn/end not observed: ' + error.message); }

    // ===== round 2: mobile answers first ====================================
    const mobileMark2 = tap.mark();
    const desktopMark2 = desktop.frames.length;
    await sendPrompt(connection, sessionId, PROMPT_APPROVAL, newRequestId('r4-mobile-first'));
    const approvalB = await waitApprovalWithRetry(ctx, tap, connection, sessionId, mobileMark2, 'r4/approval-b');
    const waterfallB = await waitDesktopWaterfall(desktop, desktopMark2, sessionId, 60000, 'desktop approval waterfall B');
    const debugBeforeB = await ctx.adminDebug(0);
    const liveBeforeB = (debugBeforeB.pending && Array.isArray(debugBeforeB.pending.live) ? debugBeforeB.pending.live : []).find((entry) => entry.pendingId === approvalB.pendingId);
    ctx.assertStep(
      'r4/event-id-mapping-b',
      liveBeforeB !== undefined && liveBeforeB.eventId === waterfallB.eventId,
      'round 2 mobile pendingId=' + approvalB.pendingId + ' maps to gateway eventId=' + (liveBeforeB && liveBeforeB.eventId) + '; desktop waterfall eventId=' + waterfallB.eventId,
    );
    const respondB = await connection.respondApproval(approvalB.pendingId, 'allowed-once');
    ctx.assertStep('r4/mobile-first-submitted', respondB && respondB.submitted === true, 'mobile answered first: ' + JSON.stringify(respondB));
    const debugB = await ctx.adminDebug(0);
    const liveB = (debugB.pending && Array.isArray(debugB.pending.live) ? debugB.pending.live : []).find((entry) => entry.pendingId === approvalB.pendingId);
    evidence('r4: mobile-first round state', { pendingIdB: approvalB.pendingId, gatewayEventIdB: liveB && liveB.eventId, desktopWaterfallEventIdB: waterfallB.eventId, desktopFramesSinceRound2: desktop.frames.slice(desktopMark2).map((frame) => ({ type: frame.type, event: frame.event, eventId: frame.eventId })) });
    const desktopCancel = await waitDesktopFrameAfter(
      desktop,
      desktopMark2,
      (frame) => frame.type === 'cancel' && frame.eventId === waterfallB.eventId,
      20000,
      'desktop cancel frame',
    ).catch(() => undefined);
    if (desktopCancel === undefined) {
      evidence('r4: desktop frames after mobile-first answer (cancel missing)', {
        desktopClosed: desktop.closed,
        gatewayEventIdB: liveB && liveB.eventId,
        waterfallEventIdB: waterfallB.eventId,
        framesSinceRound2: desktop.frames.slice(desktopMark2).map((frame) => ({ type: frame.type, event: frame.event, eventId: frame.eventId })),
      });
    }
    ctx.assertStep('r4/desktop-receives-cancel', desktopCancel !== undefined, 'desktop owner received cancel for the winning eventId=' + waterfallB.eventId);
    const closedB = await tap
      .waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approvalB.pendingId, 30000, 'mobile interaction/closed B')
      .catch(() => undefined);
    ctx.assertStep(
      'r4/mobile-first-settled',
      closedB !== undefined && closedB.reason === 'settled' && closedB.outcome && closedB.outcome.value === 'allowed-once',
      'mobile-first final outcome: reason=' + (closedB && closedB.reason) + ' outcome=' + JSON.stringify(closedB && closedB.outcome),
    );
    const duplicate = await connection.respondApproval(approvalB.pendingId, 'allowed-once').catch((error) => ({ error: error.code }));
    ctx.assertStep('r4/duplicate-idempotent', duplicate && duplicate.submitted === true && duplicate.duplicate === true, 'duplicate same-value answer: ' + JSON.stringify(duplicate));
    const conflict = await connection.respondApproval(approvalB.pendingId, 'rejected').then(() => ({ ok: true }), (error) => ({ code: error.code }));
    ctx.assertStep('r4/different-value-conflict', conflict && conflict.code === 'interaction/conflict', 'different-value answer rejected: ' + JSON.stringify(conflict));

    // durable approval audit pair in the subscription stream
    const auditEvents = tap.events().filter((event) => event.type === 'approval/asked' || event.type === 'approval/decided');
    const asked = auditEvents.filter((event) => event.type === 'approval/asked').length;
    const decided = auditEvents.filter((event) => event.type === 'approval/decided').length;
    evidence('r4: durable approval audit events', { asked, decided, audit: auditEvents.map((event) => ({ seq: event.seq, type: event.type, data: event.data })) });
    ctx.assertStep('r4/durable-audit', asked >= 2 && decided >= 2, 'both approval rounds produced durable approval/asked+approval/decided audit pairs (asked=' + asked + ', decided=' + decided + ')');
    try { await waitTurnEnd(tap, tap.mark(), ctx.options.llmTimeoutMs, 'r4 second turn/end'); } catch (error) { ctx.progress('r4: second turn/end not observed: ' + error.message); }

    await connection.unsubscribe(sub.subId).catch(() => undefined);
    connection.close();
    return {
      eventIdA: waterfallA.eventId,
      eventIdB: waterfallB.eventId,
      closedAReason: closedA && closedA.reason,
      closedBReason: closedB && closedB.reason,
      asked,
      decided,
    };
  },
};
