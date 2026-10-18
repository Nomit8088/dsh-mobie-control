#!/usr/bin/env node
/**
 * R2: session/send idempotency through the real App ProtocolConnection.
 *   - two concurrent sends with the SAME requestId+content: bridge must accept
 *     both responses but persist exactly one durable user/message;
 *   - two concurrent sends with the SAME requestId but DIFFERENT content:
 *     exactly one accepted, the other rejected with session/request-id-conflict,
 *     and only the accepted variant is persisted.
 */
import {
  FrameTap,
  newRequestId,
  createSession,
  sendPrompt,
  getHistory,
  countUserMessagesByRpcId,
  waitTurnEnd,
  evidence,
} from '../lib/wire.mjs';

const TEXT = 'This is an automated wire-protocol test, not a real task. Reply with exactly R2-OK and nothing else. Do not call any tools.';

export default {
  id: 'r2',
  name: 'R2 send idempotency: concurrent same requestId persisted once; same id + different content rejected',
  stage: 2,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-r2');
    const tap = new FrameTap();
    const connection = ctx.openConnection(phone, { onFrame: tap.onFrame });
    const hello = await connection.connect();
    ctx.assertStep('r2/handshake', hello && hello.host && hello.host.hostId === phone.binding.hostId, 'App ProtocolConnection handshake ok');

    // --- same requestId, same content, concurrent ---------------------------
    const sessionA = await createSession(connection, ctx.workspaceDir, 'r2-a');
    const subA = await connection.subscribe(sessionA);
    const markA = tap.mark();
    const requestIdA = newRequestId('r2-a');
    const settledA = await Promise.allSettled([
      sendPrompt(connection, sessionA, TEXT, requestIdA),
      sendPrompt(connection, sessionA, TEXT, requestIdA),
    ]);
    const acceptedA = settledA.filter((entry) => entry.status === 'fulfilled').length;
    ctx.assertStep('r2/concurrent-same-id', acceptedA === 2, 'both concurrent sends with the same requestId returned ok (' + acceptedA + '/2); results=' + JSON.stringify(settledA.map((entry) => entry.status === 'fulfilled' ? entry.value : String(entry.reason))).slice(0, 600));
    try { await waitTurnEnd(tap, markA, ctx.options.llmTimeoutMs, 'r2 first turn/end'); } catch (error) { ctx.progress('r2: first turn/end not observed: ' + error.message); }
    const throughSeqA = tap.eventFrames(markA).reduce((max, frame) => Math.max(max, frame.event.seq), subA.snapshot.cursor);
    const historyA = await getHistory(connection, sessionA, throughSeqA);
    const countA = countUserMessagesByRpcId(historyA.records, requestIdA);
    ctx.assertStep('r2/persisted-once', countA === 1, 'durable user/message count for the concurrent same requestId=' + countA + ' (must be 1)');
    await connection.unsubscribe(subA.subId);

    // --- same requestId, different content ----------------------------------
    const sessionB = await createSession(connection, ctx.workspaceDir, 'r2-b');
    const subB = await connection.subscribe(sessionB);
    const markB = tap.mark();
    const requestIdB = newRequestId('r2-b');
    const resultsB = await Promise.all([
      sendPrompt(connection, sessionB, TEXT + ' Variant A.', requestIdB).then((value) => ({ ok: true, value }), (error) => ({ ok: false, code: error.code, message: error.message })),
      sendPrompt(connection, sessionB, TEXT + ' Variant B.', requestIdB).then((value) => ({ ok: true, value }), (error) => ({ ok: false, code: error.code, message: error.message })),
    ]);
    const acceptedB = resultsB.filter((entry) => entry.ok).length;
    const conflicts = resultsB.filter((entry) => !entry.ok && entry.code === 'session/request-id-conflict').length;
    ctx.assertStep('r2/request-id-conflict', acceptedB === 1 && conflicts === 1, 'different content on the same requestId: ok=' + acceptedB + ' conflict=' + conflicts + ' results=' + JSON.stringify(resultsB).slice(0, 600));
    try { await waitTurnEnd(tap, markB, ctx.options.llmTimeoutMs, 'r2 second turn/end'); } catch (error) { ctx.progress('r2: second turn/end not observed: ' + error.message); }
    const throughSeqB = tap.eventFrames(markB).reduce((max, frame) => Math.max(max, frame.event.seq), subB.snapshot.cursor);
    const historyB = await getHistory(connection, sessionB, throughSeqB);
    const countB = countUserMessagesByRpcId(historyB.records, requestIdB);
    ctx.assertStep('r2/conflict-not-enqueued', countB === 1, 'durable user/message count for the conflicting requestId=' + countB + ' (only the accepted variant persisted)');

    evidence('r2: summary', { requestIdA, countA, requestIdB, countB, acceptedA, acceptedB, conflicts });
    await connection.unsubscribe(subB.subId);
    connection.close();
    return { requestIdA, countA, requestIdB, countB, acceptedA, acceptedB, conflicts };
  },
};
