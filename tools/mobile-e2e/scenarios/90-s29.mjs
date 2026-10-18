#!/usr/bin/env node
/**
 * S29 real fixture capture: one real DSH turn that calls a tool and produces a
 * long assistant message. Captures, through the REAL App ProtocolConnection:
 *   - the opening subscribe snapshot (assistantStream baseline),
 *   - every durable event frame (RawSessionEvent, seq untouched),
 *   - every transient assistant frame (revision/index untouched),
 *   - a final re-subscribe snapshot (durable window after turn/end).
 *
 * Writes tools/reducer-fixtures/real/s29-tool-long-text.json in the schema agreed
 * with reducer-dev, and asserts what the fixture must contain:
 *   seq gap-free from the snapshot cursor, assistant revision/index rules,
 *   >=1 tool/call+tool/result pair, one durable assistant/message, long text.
 */
import {
  FrameTap,
  newRequestId,
  createSession,
  sendPrompt,
  validateAssistantFrames,
  validateEventSeq,
  assistantMessages,
  assistantMessageText,
  waitTurnEndAutoApprove,
  describeEvent,
  evidence,
} from '../lib/wire.mjs';
import { PROMPT_S29_TOOL_LONG, PROMPT_S29_TOOL_LONG_RETRY } from '../lib/prompts.mjs';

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

function toolStats(events) {
  const callIds = new Set();
  const resultIds = new Set();
  let calls = 0;
  let results = 0;
  for (const event of events) {
    if (!event || !event.data) continue;
    if (event.type === 'tool/call') {
      calls += 1;
      const callId = event.data.callId;
      if (typeof callId === 'string') callIds.add(callId);
    } else if (event.type === 'tool/result') {
      results += 1;
      const callId = event.data.message && event.data.message.toolCallId;
      if (typeof callId === 'string') resultIds.add(callId);
    }
  }
  let paired = 0;
  for (const callId of callIds) if (resultIds.has(callId)) paired += 1;
  return { calls, results, paired, callIds: [...callIds], resultIds: [...resultIds] };
}

export default {
  id: 's29',
  name: 'S29 real-event fixture: tool call + long assistant text -> snapshot/event/assistant frames for reducer cross-check',
  stage: 2,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const llmTimeout = ctx.options.llmTimeoutMs;
    const phone = await ctx.newPhone(0, 'phone-s29');
    const tap = new FrameTap();
    const connection = ctx.openConnection(phone, { onFrame: tap.onFrame });
    await connection.connect();
    const sessionId = await createSession(connection, ctx.workspaceDir, 's29');

    const opening = await connection.subscribe(sessionId);
    const initialSnapshot = opening.snapshot;
    let baselineRevision = initialSnapshot.assistantStream && typeof initialSnapshot.assistantStream.revision === 'number' ? initialSnapshot.assistantStream.revision : 0;
    let assistantMark = tap.mark();
    let durableEvents = [];
    let toolEvents = [];

    const drivePrompt = async (prompt, label) => {
      const eventMark = tap.mark();
      await sendPrompt(connection, sessionId, prompt, newRequestId(label));
      const result = await waitTurnEndAutoApprove(tap, connection, eventMark, llmTimeout, label);
      ctx.assertStep(label + '/turn-end', result.ended === true, label + ': turn/end observed' + (result.timedOut ? ' (TIMED OUT)' : '') + ' approvalsAnswered=' + result.approvalsAnswered);
      durableEvents = durableEvents.concat(tap.events(eventMark));
      toolEvents = toolEvents.concat(tap.events(eventMark).filter((event) => event.type === 'tool/call' || event.type === 'tool/result'));
    };

    await drivePrompt(PROMPT_S29_TOOL_LONG, 's29/turn1');
    let stats = toolStats(durableEvents);
    if (stats.calls === 0) {
      // One retry with a fresh subscription (fresh assistant baseline) so the
      // fixture still contains a tool call; revisions restart from the snapshot.
      ctx.progress('s29: first turn produced no tool/call; re-subscribing and retrying once');
      const resubscribed = await connection.subscribe(sessionId);
      baselineRevision = resubscribed.snapshot.assistantStream && typeof resubscribed.snapshot.assistantStream.revision === 'number' ? resubscribed.snapshot.assistantStream.revision : 0;
      assistantMark = tap.mark();
      await drivePrompt(PROMPT_S29_TOOL_LONG_RETRY, 's29/turn2');
      stats = toolStats(durableEvents);
    }
    ctx.assertStep('s29/tool-call', stats.calls >= 1 && stats.results >= 1, 'real turn produced durable tool/call + tool/result events: ' + JSON.stringify(stats));
    ctx.assertStep('s29/tool-pairing', stats.paired >= 1, 'tool call/result pair by callId: ' + JSON.stringify({ calls: stats.callIds, results: stats.resultIds, paired: stats.paired }));

    const liveEventFrames = tap.eventFrames().filter((frame) => frame.event.seq > initialSnapshot.cursor);
    const sequence = validateEventSeq(liveEventFrames, initialSnapshot.cursor, 's29/live');
    ctx.assertStep('s29/seq-gap-free', sequence.ok === true, 'durable event seq is gap-free from the opening cursor: ' + JSON.stringify(sequence));

    const assistantFrames = tap.assistantFrames(assistantMark);
    const assistantValidation = validateAssistantFrames(assistantFrames, baselineRevision, 's29/assistant', undefined);
    ctx.assertStep('s29/assistant-frames', assistantValidation.ok === true, 'assistant frames obey revision+dense index rules: ' + JSON.stringify(assistantValidation));

    // Final durable snapshot after turn end (re-subscribe replaces the window).
    const finalSub = await connection.subscribe(sessionId);
    const finalSnapshot = finalSub.snapshot;
    const finalRecords = finalSnapshot.records;
    const finalEvents = finalRecords.map((record) => record && record.event).filter((event) => event && typeof event.seq === 'number');
    const finalAssistantMessages = assistantMessages(finalEvents);
    // One real agent turn with a tool call produces two durable assistant/message
    // events (the tool-call message and the final answer message); the fixture
    // keeps both raw events and expects exactly that durable count.
    ctx.assertStep('s29/final-assistant-message', finalAssistantMessages.length >= 1, 'final durable snapshot contains durable assistant/message events (' + finalAssistantMessages.length + ')');
    const finalText = finalAssistantMessages.length > 0 ? assistantMessageText(finalAssistantMessages[finalAssistantMessages.length - 1]) : '';
    ctx.assertStep('s29/long-text', String(finalText).length >= 100, 'final assistant message is long text (' + String(finalText).length + ' chars): ' + String(finalText).slice(0, 120));
    ctx.assertStep('s29/final-content', String(finalText).includes('ENDFIXTURE'), 'final assistant message ends with the requested ENDFIXTURE marker: ' + String(finalText).slice(-100));
    const finalToolStats = toolStats(finalEvents);
    ctx.assertStep('s29/final-snapshot-tools', finalToolStats.calls >= 1 && finalToolStats.results >= 1, 'durable final snapshot carries the tool call/result events: ' + JSON.stringify(finalToolStats));

    evidence('s29: captured frames', {
      openingCursor: initialSnapshot.cursor,
      finalCursor: finalSnapshot.cursor,
      liveEventFrames: liveEventFrames.length,
      assistantFrames: assistantFrames.length,
      durableEvents: durableEvents.length,
      finalRecords: finalRecords.length,
      events: durableEvents.map(describeEvent),
    });

    // --- reducer fixture (real network frames, order preserved) -------------
    const phaseSteps = framesToSteps(tap);
    const appliedEventSeqs = phaseSteps
      .filter((step) => step.kind === 'event' && step.event && typeof step.event.seq === 'number')
      .map((step) => step.event.seq);
    const truncatedEvents = phaseSteps.filter((step) => step.kind === 'event' && step.truncated === true).length;
    ctx.writeReducerFixture({
      file: 's29-tool-long-text.json',
      scenarioId: 's29-tool-long-text',
      sessionId,
      notes: 'real dsh+bridge S29 turn: shell tool call/result + long assistant text; captured through the App ProtocolConnection onFrame tap, then a final durable snapshot',
      steps: [
        { kind: 'snapshot', sessionId, snapshot: initialSnapshot },
        ...phaseSteps,
        { kind: 'snapshot', sessionId, snapshot: finalSnapshot },
      ],
      expect: {
        appliedEventSeqs,
        duplicateSeqs: [],
        assistantMessages: finalAssistantMessages.length,
        toolCalls: { calls: finalToolStats.calls, results: finalToolStats.results, paired: finalToolStats.paired },
        truncatedEvents,
        resyncRequired: 0,
      },
    });

    connection.close();
    return {
      sessionId,
      openingCursor: initialSnapshot.cursor,
      finalCursor: finalSnapshot.cursor,
      liveEvents: liveEventFrames.length,
      assistantFrames: assistantFrames.length,
      toolCalls: finalToolStats,
      finalTextLength: String(finalText).length,
      fixture: 'tools/reducer-fixtures/real/s29-tool-long-text.json',
    };
  },
};
