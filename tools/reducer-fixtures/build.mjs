/**
 * Fixture builders for the chat reducer (S29).
 *
 * These helpers produce wire-shaped values (raw durable events, records,
 * snapshots, assistant frames) so unit tests and `samples/*.json` fixtures use
 * exactly the same shapes the bridge sends. Field shapes follow
 * docs/shared/protocol.md §6.2/§6.3 and the DSH 0.2.1-rc.2 event payloads described in
 * docs/shared/implementation-facts.md §C1/§C2.
 */

/** Raw durable event. */
export function event(type, seq, time, data, extra = {}) {
  return { type, seq, time, data, ...extra };
}

/** `SessionRecord` wrapper used by snapshot/history records. */
export function record(rawEvent) {
  return { type: "event", event: rawEvent };
}

/** `user/message` append event with text content. */
export function userMessage(seq, time, text, extra = {}) {
  return event(
    "user/message",
    seq,
    time,
    {
      role: "user",
      id: "msg_" + String(seq),
      content: [{ type: "text", text }],
      source: { kind: "user" },
    },
    { surfaceOp: "append", ...extra },
  );
}

/** `assistant/message` append event with text content and a compact stream. */
export function assistantMessage(seq, time, text, options = {}) {
  const turn = options.turn ?? 1;
  const step = options.step ?? 1;
  const interrupted = options.interrupted === true;
  return event(
    "assistant/message",
    seq,
    time,
    {
      turn,
      step,
      message: {
        role: "assistant",
        id: options.messageId ?? "resp_" + String(seq),
        content: [{ type: "text", text }],
        source: { kind: "model", provider: "test-provider", model: "test-model" },
      },
      stream: [{ type: "text-chunks", time0: time, index: 0, dt: [], texts: [text] }],
      ...(interrupted ? { interrupted: true } : {}),
    },
    { surfaceOp: "append", ...(options.surfaceOp === undefined ? {} : { surfaceOp: options.surfaceOp }) },
  );
}

/** `tool/call` event. */
export function toolCall(seq, time, options = {}) {
  return event("tool/call", seq, time, {
    turn: options.turn ?? 1,
    step: options.step ?? 1,
    callId: options.callId ?? "call_" + String(seq),
    name: options.name ?? "bash",
    arguments: options.arguments ?? JSON.stringify({ command: "echo hi" }),
  });
}

/** `tool/result` event paired by `message.toolCallId`. */
export function toolResult(seq, time, options = {}) {
  const callId = options.callId ?? "call_" + String(seq);
  return event("tool/result", seq, time, {
    turn: options.turn ?? 1,
    step: options.step ?? 1,
    message: {
      role: "tool",
      id: "tr_" + String(seq),
      toolCallId: callId,
      content: options.content ?? [{ type: "text", text: options.text ?? "ok" }],
      source: { kind: "tool", callId },
      ...(options.isError === true ? { isError: true } : {}),
    },
    ...(options.error === undefined ? {} : { error: options.error }),
    ...(options.meta === undefined ? {} : { meta: options.meta }),
  });
}

export function turnStart(seq, time, turn) {
  return event("turn/start", seq, time, { turn });
}

/** `turn/end`; `reason` defaults to `{kind:'completed'}`. */
export function turnEnd(seq, time, turn, reason = { kind: "completed" }) {
  return event("turn/end", seq, time, { turn, reason });
}

export function stepStart(seq, time, turn, step) {
  return event("step/start", seq, time, { turn, step });
}

export function stepEnd(seq, time, turn, step) {
  return event("step/end", seq, time, { turn, step });
}

/** Compaction lifecycle metadata events (log-only). */
export function compactionSummary(seq, time, options = {}) {
  return event("compaction/summary", seq, time, {
    compactionId: options.compactionId ?? "cmp_1",
    summary: options.summaryContent ?? [{ type: "text", text: options.text ?? "Summary of earlier conversation" }],
    shadowedRange: options.shadowedRange ?? { start: 2, end: 10 },
    shadowedSeqs: options.shadowedSeqs ?? [],
    shadowedTokenCount: options.shadowedTokenCount ?? 1000,
    provider: "test-provider",
    model: "test-model",
  });
}

/**
 * Compaction replacement `user/message`: `surfaceOp.replace` shadows the compacted
 * range and the new node carries the framed summary
 * (`dsh-compaction-basic.commitCompactionBody`).
 */
export function compactionCheckpointMessage(seq, time, options = {}) {
  const compactionId = options.compactionId ?? "cmp_1";
  const startSeq = options.startSeq ?? 2;
  const endSeq = options.endSeq ?? 10;
  const shadowedSeqs = options.shadowedSeqs ?? [];
  const sourceEventSeqs = options.sourceEventSeqs ?? [startSeq - 2, startSeq - 1, ...shadowedSeqs];
  return event(
    "user/message",
    seq,
    time,
    {
      role: "user",
      id: "cmp_msg_" + String(seq),
      content: [{ type: "text", text: options.text ?? "[compacted context]\n\n<summary>" }],
      source: { kind: "compact-checkpoint", compactionId, ...(options.sourceCommandId === undefined ? {} : { sourceCommandId: options.sourceCommandId }) },
    },
    {
      surfaceOp: { op: "replace", startSeq, endSeq },
      sourceEventSeqs,
    },
  );
}

/** `SessionSnapshot` value. */
export function snapshot(options = {}) {
  return {
    header: options.header ?? {},
    cursor: options.cursor ?? 0,
    records: (options.records ?? []).map((rawEvent) => record(rawEvent)),
    hasMore: options.hasMore === true,
    projections: options.projections ?? {},
    ...(options.assistantStream === undefined ? {} : { assistantStream: options.assistantStream }),
  };
}

/** `SessionPage` value for `prependHistory`. */
export function page(records, hasMore = false) {
  return { records: (records ?? []).map((rawEvent) => record(rawEvent)), hasMore };
}

// ---------------------------------------------------------------------------
// assistant transient stream frames (protocol §6.3)
// ---------------------------------------------------------------------------

export function assistantStart(options = {}) {
  return {
    type: "start",
    attemptId: options.attemptId ?? "attempt_1",
    revision: options.revision ?? 1,
    startedAfterSeq: options.startedAfterSeq ?? 0,
    turn: options.turn ?? 1,
    step: options.step ?? 1,
  };
}

export function assistantChunk(options = {}) {
  const chunk = options.chunk ?? { type: "text-delta", index: 0, text: options.text ?? "" };
  return {
    type: "chunk",
    attemptId: options.attemptId ?? "attempt_1",
    revision: options.revision ?? 2,
    index: options.index ?? 0,
    time: options.time ?? 0,
    chunk,
  };
}

export function assistantEnd(options = {}) {
  return {
    type: "end",
    attemptId: options.attemptId ?? "attempt_1",
    revision: options.revision ?? 3,
    index: options.index ?? 0,
    outcome: options.outcome ?? { kind: "abandoned" },
  };
}

/** `snapshot.assistantStream` baseline value. */
export function assistantBaseline(revision, activeAttempt) {
  return {
    revision,
    ...(activeAttempt === undefined ? {} : { activeAttempt }),
  };
}

/** Compact stream record for one text run (snapshot baseline `activeAttempt.stream`). */
export function textRun(time0, index, texts) {
  return { type: "text-chunks", time0, index, dt: texts.map(() => 100), texts };
}
