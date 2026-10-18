#!/usr/bin/env node
/**
 * R1: streaming output interrupted by a socket drop, then reconnect.
 * Runs on the REAL App ProtocolConnection (the client owns handshake,
 * subscription bookkeeping, seq gap detection and assistant revision/index
 * validation; the harness asserts through its snapshot + onFrame tap).
 *
 * Assertions mirror P1 bridge-probe strength:
 *   - reconnect snapshot cursor >= pre-disconnect lastSeq;
 *   - durable live seq starts at cursor+1 and is gap-free (no duplicates);
 *   - snapshot records all <= cursor; live events all > cursor;
 *   - assistant frames: revision +1/帧, dense chunk index, end.index=chunk count;
 *   - assistant/message appears exactly once across snapshot+live and ends DONE.
 *
 * Also writes tools/reducer-fixtures/real/r1-reconnect-mid-stream.json for the
 * S29 reducer cross-check (real frames, seq untouched).
 */
import {
  FrameTap,
  newRequestId,
  createSession,
  sendPrompt,
  waitTurnEnd,
  validateAssistantFrames,
  validateEventSeq,
  assistantMessages,
  assistantMessageText,
  describeEvent,
  evidence,
} from '../lib/wire.mjs';
import { PROMPT_STREAM } from '../lib/prompts.mjs';

function framesToSteps(tap, fromMark = 0) {
  const steps = [];
  for (const frame of tap.since(fromMark)) {
    if (frame.t === 'event' && frame.event) {
      steps.push({ kind: 'event', event: frame.event, ...(frame.truncated === true ? { truncated: true } : {}) });
    } else if (frame.t === 'assistant' && frame.frame) {
      steps.push({ kind: 'assistant', frame: frame.frame });
    }
  }
  return steps;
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
  id: 'r1',
  name: 'R1 stream continuity across socket drop: snapshot/assistant baseline, seq gap-free, final message once',
  stage: 2,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const llmTimeout = ctx.options.llmTimeoutMs;
    const phone = await ctx.newPhone(0, 'phone-r1');
    const signals = { resync: [], rebaseline: [] };
    const tap1 = new FrameTap();
    const connection1 = ctx.openConnection(phone, {
      onFrame: tap1.onFrame,
      callbacks: {
        onResyncRequired: (sessionId, reason) => signals.resync.push({ phase: 'phase1', sessionId, reason }),
        onAssistantRebaseline: (sessionId, attemptId, reason) => signals.rebaseline.push({ phase: 'phase1', sessionId, attemptId, reason }),
      },
    });
    const hello1 = await connection1.connect();
    ctx.assertStep('r1/handshake', hello1 && hello1.host && hello1.host.hostId === phone.binding.hostId, 'App ProtocolConnection handshake ok (phase1)');
    const sessionId = await createSession(connection1, ctx.workspaceDir, 'r1');
    const sub1 = await connection1.subscribe(sessionId);
    ctx.assertStep('r1/subscribe', sub1 && sub1.snapshot && Number.isInteger(sub1.snapshot.cursor) && Array.isArray(sub1.snapshot.records), 'phase1 subscribe snapshot cursor=' + sub1.snapshot.cursor);

    const mark1 = tap1.mark();
    await sendPrompt(connection1, sessionId, PROMPT_STREAM, newRequestId('r1'));
    let firstChunkSeen = false;
    try {
      await tap1.waitAssistant((frame) => frame.type === 'chunk', llmTimeout, 'first assistant chunk', mark1);
      firstChunkSeen = true;
    } catch (error) {
      ctx.progress('r1: no assistant chunk before disconnect: ' + error.message);
    }
    const beforeSeq = connection1.lastSeqFor(sub1.subId) ?? sub1.snapshot.cursor;
    const phase1Assistant = tap1.assistantFrames();
    const phase1Baseline = sub1.snapshot.assistantStream && typeof sub1.snapshot.assistantStream.revision === 'number' ? sub1.snapshot.assistantStream.revision : 0;
    const phase1Validation = validateAssistantFrames(phase1Assistant, phase1Baseline, 'phase1', sub1.snapshot.assistantStream && sub1.snapshot.assistantStream.activeAttempt);
    evidence('r1: disconnecting mid-stream', { firstChunkSeen, beforeSeq, assistantFramesBeforeDisconnect: phase1Assistant.length, phase1Validation });

    connection1.close();
    const clientCloseInfo = await waitConnectionClose(connection1, 5000);
    ctx.assertStep('r1/client-close', clientCloseInfo !== undefined && clientCloseInfo.source === 'client', 'App ProtocolConnection.close() finalized as a client close (' + JSON.stringify(clientCloseInfo) + ')');
    tap1.close('phase1 tap closed');
    await ctx.sleep(900);

    const tap2 = new FrameTap();
    const connection2 = ctx.openConnection(phone, {
      onFrame: tap2.onFrame,
      callbacks: {
        onResyncRequired: (sessionId2, reason) => signals.resync.push({ phase: 'phase2', sessionId: sessionId2, reason }),
        onAssistantRebaseline: (sessionId2, attemptId, reason) => signals.rebaseline.push({ phase: 'phase2', sessionId: sessionId2, attemptId, reason }),
      },
    });
    await connection2.connect();
    const sub2 = await connection2.subscribe(sessionId);
    ctx.assertStep(
      'r1/reconnect-subscribe',
      sub2.snapshot.cursor >= beforeSeq,
      're-subscribe after disconnect: new cursor=' + sub2.snapshot.cursor + ' >= pre-disconnect lastSeq=' + beforeSeq,
    );

    const snapshotEvents = sub2.snapshot.records.map((record) => record && record.event).filter((event) => event && typeof event.seq === 'number');
    const snapshotAlreadyEnded = snapshotEvents.some((event) => event.type === 'turn/end');
    if (!snapshotAlreadyEnded) {
      try {
        await waitTurnEnd(tap2, 0, llmTimeout, 'r1 live turn/end');
      } catch (error) {
        ctx.progress('r1: turn/end not observed live within timeout; evaluating snapshot + received live frames: ' + error.message);
      }
    } else {
      ctx.progress('r1: turn already ended before reconnect snapshot; validating durable snapshot instead of live frames');
    }

    const liveFrames = tap2.eventFrames().filter((frame) => frame.event.seq > sub2.snapshot.cursor);
    const liveEvents = liveFrames.map((frame) => frame.event);
    const sequence = validateEventSeq(liveFrames, sub2.snapshot.cursor, 'r1/live');
    const uniqueLive = new Set(liveEvents.map((event) => event.seq)).size === liveEvents.length;
    const boundaryOk = snapshotEvents.every((event) => event.seq <= sub2.snapshot.cursor);
    const phase2Assistant = tap2.assistantFrames();
    const phase2Baseline = sub2.snapshot.assistantStream && typeof sub2.snapshot.assistantStream.revision === 'number' ? sub2.snapshot.assistantStream.revision : 0;
    const phase2Validation = validateAssistantFrames(phase2Assistant, phase2Baseline, 'phase2', sub2.snapshot.assistantStream && sub2.snapshot.assistantStream.activeAttempt);
    const durableAssistantMessages = assistantMessages(snapshotEvents).concat(assistantMessages(liveEvents));
    const finalMessage = durableAssistantMessages.length > 0 ? durableAssistantMessages[durableAssistantMessages.length - 1] : undefined;
    const finalText = finalMessage ? assistantMessageText(finalMessage) : '';

    ctx.assertStep('r1/seq-gap-free', sequence.ok === true, 'durable live seq starts at cursor+1 and is gap-free: ' + JSON.stringify(sequence));
    ctx.assertStep('r1/snapshot-live-boundary', boundaryOk, 'all snapshot records <= cursor and all live events > cursor; snapshot=' + snapshotEvents.length + ' live=' + liveEvents.length + ' cursor=' + sub2.snapshot.cursor);
    ctx.assertStep('r1/no-duplicate-live-events', uniqueLive, 'no duplicate live durable seq after reconnect (' + liveEvents.length + ' events)');
    ctx.assertStep('r1/assistant-phase1', phase1Validation.ok, 'pre-disconnect assistant frames valid: ' + JSON.stringify(phase1Validation));
    ctx.assertStep('r1/assistant-phase2', phase2Validation.ok, 'post-reconnect assistant frames valid: ' + JSON.stringify(phase2Validation));
    ctx.assertStep('r1/final-message-once', durableAssistantMessages.length === 1, 'assistant/message appears exactly once across snapshot+live (raw count, no pre-dedupe): ' + durableAssistantMessages.length);
    ctx.assertStep('r1/final-content', String(finalText).includes('DONE'), 'final assistant text contains DONE: ' + String(finalText).slice(0, 160));
    ctx.assertStep('r1/no-resync-signals', signals.resync.length === 0 && signals.rebaseline.length === 0, 'App client raised no resync/rebaseline signal during R1 (' + JSON.stringify(signals) + ')');

    evidence('r1: live durable events after reconnect', liveEvents.map(describeEvent));
    evidence('r1: assistant validation', { phase1: phase1Validation, phase2: phase2Validation, phase1Frames: phase1Assistant.length, phase2Frames: phase2Assistant.length });

    // --- real reducer fixture (S29 cross-check) -----------------------------
    const phase1Steps = framesToSteps(tap1);
    const phase2Steps = framesToSteps(tap2);
    const appliedEventSeqs = phase1Steps.concat(phase2Steps)
      .filter((step) => step.kind === 'event' && step.event && typeof step.event.seq === 'number')
      .map((step) => step.event.seq);
    ctx.writeReducerFixture({
      file: 'r1-reconnect-mid-stream.json',
      scenarioId: 'r1-reconnect-mid-stream',
      sessionId,
      notes: 'real dsh+bridge R1 run: pre-disconnect snapshot/frames, then post-reconnect snapshot/frames; captured through the App ProtocolConnection onFrame tap',
      steps: [
        { kind: 'snapshot', sessionId, snapshot: sub1.snapshot },
        ...phase1Steps,
        { kind: 'snapshot', sessionId, snapshot: sub2.snapshot },
        ...phase2Steps,
      ],
      expect: {
        appliedEventSeqs,
        duplicateSeqs: [],
        assistantMessages: durableAssistantMessages.length,
        toolCalls: { calls: 0, results: 0, paired: 0 },
        unknownEvents: 0,
        truncatedEvents: 0,
        resyncRequired: 0,
      },
    });

    await connection2.unsubscribe(sub2.subId).catch(() => undefined);
    connection2.close();
    return {
      beforeSeq,
      cursor: sub2.snapshot.cursor,
      snapshotEvents: snapshotEvents.length,
      liveEvents: liveEvents.length,
      firstChunkSeen,
      snapshotAlreadyEnded,
      assistantMessages: durableAssistantMessages.length,
      finalTextTail: String(finalText).slice(-80),
    };
  },
};
