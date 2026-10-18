#!/usr/bin/env node
/**
 * Opt-in capture scenario (stage 3): reconnect while the assistant attempt is
 * STILL RUNNING, so the second subscribe snapshot carries a non-null
 * `assistantStream.activeAttempt` with nextIndex > 0. This exercises the
 * reducer's mid-attempt baseline rebuild path (the normal r1 fixture usually
 * reconnects after the attempt settled, activeAttempt=null).
 *
 * Only runs on demand: `--only r1-mid` (excluded from the default full matrix).
 * Writes tools/reducer-fixtures/real/r1-mid-attempt-reconnect.json.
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
  evidence,
} from '../lib/wire.mjs';
import { promptMidStream } from '../lib/prompts.mjs';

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

export default {
  id: 'r1-mid',
  name: 'opt-in fixture: reconnect mid-attempt -> second snapshot has assistantStream.activeAttempt(nextIndex>0)',
  stage: 3,
  defaultRun: false,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-r1-mid');
    let captured;
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts && captured === undefined; attempt += 1) {
      ctx.progress('r1-mid: capture attempt ' + attempt + '/' + maxAttempts);
      const tap1 = new FrameTap();
      const connection1 = ctx.openConnection(phone, { onFrame: tap1.onFrame });
      await connection1.connect();
      const sessionId = await createSession(connection1, ctx.workspaceDir, 'r1-mid-' + attempt);
      const sub1 = await connection1.subscribe(sessionId);
      const prompt = promptMidStream(attempt === 1 ? 300 : 500);
      await sendPrompt(connection1, sessionId, prompt, newRequestId('r1-mid'));
      let sawChunk = false;
      try {
        await tap1.waitAssistant((frame) => frame.type === 'chunk', ctx.options.llmTimeoutMs, 'first assistant chunk');
        sawChunk = true;
      } catch (error) {
        ctx.progress('r1-mid: no chunk before timeout, retrying: ' + error.message);
        connection1.close();
        tap1.close('retry');
        continue;
      }
      const beforeSeq = connection1.lastSeqFor(sub1.subId) ?? sub1.snapshot.cursor;
      const phase1Steps = framesToSteps(tap1);
      // Disconnect and reconnect immediately: no 900ms settle window this time.
      connection1.close();
      tap1.close('phase1 closed');
      const tap2 = new FrameTap();
      const connection2 = ctx.openConnection(phone, { onFrame: tap2.onFrame });
      await connection2.connect();
      const sub2 = await connection2.subscribe(sessionId);
      const baseline = sub2.snapshot.assistantStream;
      const activeAttempt = baseline && baseline.activeAttempt;
      evidence('r1-mid: reconnect snapshot', {
        attempt,
        sawChunk,
        beforeSeq,
        cursor: sub2.snapshot.cursor,
        baselineRevision: baseline && baseline.revision,
        activeAttempt: activeAttempt
          ? { attemptId: activeAttempt.attemptId, nextIndex: activeAttempt.nextIndex, startedAfterSeq: activeAttempt.startedAfterSeq, turn: activeAttempt.turn, step: activeAttempt.step }
          : null,
      });
      if (!activeAttempt || !(activeAttempt.nextIndex > 0)) {
        ctx.progress('r1-mid: reconnect snapshot has no mid-attempt baseline (nextIndex=' + (activeAttempt && activeAttempt.nextIndex) + '); retrying with longer prompt');
        connection2.close();
        tap2.close('retry2');
        await ctx.sleep(500);
        continue;
      }
      ctx.assertStep('r1-mid/mid-attempt-baseline', true, 'second subscribe snapshot has activeAttempt nextIndex=' + activeAttempt.nextIndex + ' (revision ' + baseline.revision + ')');
      try {
        await waitTurnEnd(tap2, 0, ctx.options.llmTimeoutMs, 'r1-mid turn/end');
      } catch (error) {
        ctx.progress('r1-mid: turn/end not observed: ' + error.message);
      }
      const snapshotEvents = sub2.snapshot.records.map((record) => record && record.event).filter((event) => event && typeof event.seq === 'number');
      const liveFrames = tap2.eventFrames();
      const liveEvents = liveFrames.map((frame) => frame.event);
      const sequence = validateEventSeq(liveFrames, sub2.snapshot.cursor, 'r1-mid/live');
      const uniqueLive = new Set(liveEvents.map((event) => event.seq)).size === liveEvents.length;
      const phase2Assistant = tap2.assistantFrames();
      const phase2Validation = validateAssistantFrames(phase2Assistant, baseline.revision, 'r1-mid/phase2', activeAttempt);
      const durableAssistantMessages = assistantMessages(snapshotEvents).concat(assistantMessages(liveEvents));
      const finalText = durableAssistantMessages.length > 0 ? assistantMessageText(durableAssistantMessages[durableAssistantMessages.length - 1]) : '';
      ctx.assertStep('r1-mid/seq-gap-free', sequence.ok === true, 'live seq starts at cursor+1 and is gap-free: ' + JSON.stringify(sequence));
      ctx.assertStep('r1-mid/no-duplicate-live', uniqueLive, 'no duplicate live durable seq after reconnect (' + liveEvents.length + ' events)');
      ctx.assertStep('r1-mid/assistant-continuity', phase2Validation.ok === true, 'post-reconnect assistant frames continue the baseline attempt: ' + JSON.stringify(phase2Validation));
      ctx.assertStep('r1-mid/final-message', durableAssistantMessages.length === 1, 'durable assistant/message appears exactly once (' + durableAssistantMessages.length + ')');
      ctx.assertStep('r1-mid/final-content', String(finalText).includes('DONE'), 'final assistant text contains DONE: ' + String(finalText).slice(0, 120));

      const appliedEventSeqs = phase1Steps.concat(framesToSteps(tap2))
        .filter((step) => step.kind === 'event' && step.event && typeof step.event.seq === 'number')
        .map((step) => step.event.seq);
      const fixturePath = ctx.writeReducerFixture({
        file: 'r1-mid-attempt-reconnect.json',
        scenarioId: 'r1-mid-attempt-reconnect',
        sessionId,
        notes: 'real dsh+bridge reconnect captured while the assistant attempt was still streaming: second snapshot has assistantStream.activeAttempt nextIndex>0; frames are raw wire order',
        steps: [
          { kind: 'snapshot', sessionId, snapshot: sub1.snapshot },
          ...phase1Steps,
          { kind: 'snapshot', sessionId, snapshot: sub2.snapshot },
          ...framesToSteps(tap2),
        ],
        expect: {
          appliedEventSeqs,
          duplicateSeqs: [],
          assistantMessages: durableAssistantMessages.length,
          toolCalls: { calls: 0, results: 0, paired: 0 },
          truncatedEvents: 0,
          resyncRequired: 0,
        },
      });
      captured = {
        attempt,
        beforeSeq,
        cursor: sub2.snapshot.cursor,
        baselineRevision: baseline.revision,
        activeAttempt: { attemptId: activeAttempt.attemptId, nextIndex: activeAttempt.nextIndex },
        liveEvents: liveEvents.length,
        phase2Assistant: phase2Assistant.length,
        fixture: 'tools/reducer-fixtures/real/r1-mid-attempt-reconnect.json',
      };
      evidence('r1-mid: fixture captured', captured);
      await connection2.unsubscribe(sub2.subId).catch(() => undefined);
      connection2.close();
    }
    ctx.assertStep('r1-mid/captured', captured !== undefined, 'captured a mid-attempt reconnect snapshot within ' + maxAttempts + ' attempts');
    return captured;
  },
};
