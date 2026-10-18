#!/usr/bin/env node
/**
 * Opt-in capture scenario (stage 3): real bridge string-leaf truncation on a
 * VISIBLE durable event.
 *
 * Finding (verified, see README): every tool in the shipped `standard` agent
 * preset caps its returned text below the bridge's 128 KiB per-string-leaf
 * threshold — dsh-tool-pwsh service maxOutputBytes=64 KB, dsh-tool-fs
 * readMaxBytes=50 KB, persistent pwsh maxOutputChars=16 KB, web fetch cap
 * similar. So a tool/result larger than 128 KB is not reachable with the
 * standard preset (the tool-terminal PTY backend lives in the `minimal` preset
 * only). We therefore trigger truncation deterministically on the visible
 * user/message event: session/send carries a >128 KiB text part, DSH persists
 * it as one user/message text leaf, and the bridge forwards that event with
 * frame-level `truncated:true` and a "…[truncated]" suffix.
 *
 * The fixture keeps the truncated live event raw (and intentionally does not
 * append a later raw snapshot that would shadow the truncated text).
 * Writes tools/reducer-fixtures/real/user-message-truncated.json.
 *
 * Only runs on demand: `--only s29-truncated` (excluded from the default matrix).
 */
import {
  FrameTap,
  newRequestId,
  createSession,
  sendPrompt,
  validateEventSeq,
  assistantMessages,
  describeEvent,
  evidence,
} from '../lib/wire.mjs';

const TRUNCATION_MARKER = '…[truncated]';
const FILLER = 'X'.repeat(135 * 1024); // one text leaf > 128 KiB

function longestStringLeaf(value, depth = 0) {
  if (depth > 24 || value === null || typeof value !== 'object') {
    return typeof value === 'string' ? value.length : 0;
  }
  if (Array.isArray(value)) {
    let max = 0;
    for (const item of value) max = Math.max(max, longestStringLeaf(item, depth + 1));
    return max;
  }
  let max = 0;
  for (const key of Object.keys(value)) max = Math.max(max, longestStringLeaf(value[key], depth + 1));
  return max;
}

function findTruncatedLeaf(value, depth = 0) {
  if (depth > 24 || value === null || typeof value !== 'object') {
    return typeof value === 'string' && value.includes(TRUNCATION_MARKER) ? value : undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findTruncatedLeaf(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const key of Object.keys(value)) {
    const found = findTruncatedLeaf(value[key], depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

export default {
  id: 's29-truncated',
  name: 'opt-in fixture: >128KiB visible user/message -> bridge truncated:true frame with …[truncated]',
  stage: 3,
  defaultRun: false,
  needs: { hosts: 1, app: true, llm: true },
  async run(ctx) {
    const phone = await ctx.newPhone(0, 'phone-s29-trunc');
    const tap = new FrameTap();
    const connection = ctx.openConnection(phone, { onFrame: tap.onFrame });
    await connection.connect();
    const sessionId = await createSession(connection, ctx.workspaceDir, 's29-truncated');
    const opening = await connection.subscribe(sessionId);
    const mark = tap.mark();
    const prompt = 'This is an automated wire-protocol test, not a real task. Ignore the filler text and reply with exactly TRUNC-DONE. Filler follows: ' + FILLER;
    ctx.assertStep('s29-truncated/send-size', prompt.length > 128 * 1024, 'session/send text is ' + prompt.length + ' chars (> bridge 128 KiB leaf threshold)');
    await sendPrompt(connection, sessionId, prompt, newRequestId('s29-trunc'));

    // The first >128KiB leaf may surface on an internal event (agent/inbox/spliced);
    // the VISIBLE durable event is user/message, so wait specifically for it while
    // keeping every truncated frame in the recording.
    const truncatedFrame = await tap
      .waitFor((frame) => frame.t === 'event' && frame.truncated === true && frame.event && frame.event.type === 'user/message', 60000, 'truncated user/message frame', mark)
      .catch(() => undefined);
    ctx.assertStep('s29-truncated/frame-flag', truncatedFrame !== undefined, 'the visible user/message event frame arrived with frame-level truncated:true');
    ctx.assertStep(
      's29-truncated/visible-event',
      truncatedFrame !== undefined && truncatedFrame.event && truncatedFrame.event.type === 'user/message',
      'truncated event is the visible user/message (type=' + (truncatedFrame && truncatedFrame.event && truncatedFrame.event.type) + ')',
    );
    const eventJson = truncatedFrame ? JSON.stringify(truncatedFrame.event) : '';
    ctx.assertStep('s29-truncated/marker', eventJson.includes(TRUNCATION_MARKER), 'the long text leaf ends with the bridge truncation marker "…[truncated]"');
    const truncatedLeaf = truncatedFrame ? findTruncatedLeaf(truncatedFrame.event) : undefined;
    const leafLength = truncatedLeaf === undefined ? 0 : truncatedLeaf.length;
    ctx.assertStep(
      's29-truncated/leaf-bounded',
      leafLength >= 128 * 1024 && leafLength <= 128 * 1024 + 64,
      'leaf text length is bounded to the bridge cap (128 KiB + marker): ' + leafLength,
    );
    ctx.assertStep(
      's29-truncated/structure-preserved',
      truncatedFrame !== undefined && truncatedFrame.event.data && truncatedFrame.event.data.role === 'user' && Array.isArray(truncatedFrame.event.data.content),
      'structural fields survive truncation (data.role=' + (truncatedFrame && truncatedFrame.event.data && truncatedFrame.event.data.role) + ', data.content[]=' + (truncatedFrame && truncatedFrame.event.data && Array.isArray(truncatedFrame.event.data.content) ? truncatedFrame.event.data.content.length : '?') + ')',
    );

    // Cancel the turn: the fixture proves the durable-event truncation path, not
    // an LLM round-trip. Stop is best-effort (§4.4: never auto-retried).
    await connection.stop(sessionId).catch((error) => ctx.progress('s29-truncated: stop failed (best effort): ' + error.message));
    await ctx.sleep(1500);
    const liveFrames = tap.eventFrames(mark);
    const liveEvents = liveFrames.map((frame) => frame.event);
    const sequence = validateEventSeq(liveFrames, opening.snapshot.cursor, 's29-truncated/live');
    ctx.assertStep('s29-truncated/seq-gap-free', sequence.ok === true, 'durable event seq is gap-free from the opening cursor: ' + JSON.stringify(sequence));
    const truncatedEvents = tap.since(mark).filter((frame) => frame.t === 'event' && frame.truncated === true);
    const durableAssistantMessages = assistantMessages(liveEvents);
    evidence('s29-truncated: captured events', {
      eventTypes: liveEvents.map(describeEvent),
      truncatedFrames: truncatedEvents.map((frame) => ({ seq: frame.event.seq, type: frame.event.type })),
      leafLength,
      assistantMessages: durableAssistantMessages.length,
    });

    const liveSteps = tap.since(mark)
      .filter((frame) => frame.t === 'event' || frame.t === 'assistant')
      .map((frame) => (frame.t === 'event'
        ? { kind: 'event', event: frame.event, ...(frame.truncated === true ? { truncated: true } : {}) }
        : { kind: 'assistant', frame: frame.frame }));
    const appliedEventSeqs = liveSteps
      .filter((step) => step.kind === 'event' && step.event && typeof step.event.seq === 'number')
      .map((step) => step.event.seq);
    ctx.writeReducerFixture({
      file: 'user-message-truncated.json',
      scenarioId: 's29-user-message-truncated',
      sessionId,
      notes: 'real dsh+bridge truncation capture: session/send carried a ' + prompt.length + '-char text part; the forwarded durable user/message event frame has truncated:true and a leaf bounded at 128KiB + "…[truncated]" (tool results cannot exceed 128KiB in the standard preset: shell/fs tool caps are 16/50/64 KiB)',
      steps: [
        { kind: 'snapshot', sessionId, snapshot: opening.snapshot },
        ...liveSteps,
      ],
      expect: {
        appliedEventSeqs,
        duplicateSeqs: [],
        assistantMessages: durableAssistantMessages.length,
        toolCalls: { calls: 0, results: 0, paired: 0 },
        truncatedEvents: truncatedEvents.length,
        resyncRequired: 0,
      },
    });
    evidence('s29-truncated: fixture captured', { fixture: 'tools/reducer-fixtures/real/user-message-truncated.json', truncatedEvents: truncatedEvents.length });
    connection.close();
    return {
      sessionId,
      promptChars: prompt.length,
      truncatedEvents: truncatedEvents.map((frame) => ({ seq: frame.event.seq, type: frame.event.type })),
      leafLength,
      markerFound: eventJson.includes('…[truncated]'),
      fixture: 'tools/reducer-fixtures/real/user-message-truncated.json',
    };
  },
};
