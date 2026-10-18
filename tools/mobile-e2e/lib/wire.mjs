#!/usr/bin/env node
/**
 * Wire-level assertion helpers for the P2 e2e scenarios.
 *
 * These are generic helpers over server frames captured through the REAL App
 * client's `onFrame` tap (apps/mobile/src/protocol/connection.ts) or the
 * AppClient event sink. They deliberately re-implement the P1 bridge-probe
 * assertion strength (seq continuity, assistant revision/index, snapshot/live
 * boundary, durable settlement) without copying the probe's fake-phone client.
 */
import { randomUUID } from 'node:crypto';
import { evidence, progress, sleep } from './evidence.mjs';

export const nowMs = () => Date.now();
/** URL-safe requestId (bridge validates 8..128 URL-safe chars, protocol §4.4). */
export const newRequestId = (prefix = 'e2e') => {
  const safePrefix = String(prefix).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) || 'e2e';
  return safePrefix + '-' + randomUUID();
};

// ---------------------------------------------------------------------------
// Raw frame tap (attached through ConnectionOptions.callbacks.onFrame)
// ---------------------------------------------------------------------------
export class FrameTap {
  constructor({ limit = 20000 } = {}) {
    this.frames = [];
    this.waiters = [];
    this.limit = limit;
    this.onFrame = (frame) => this.push(frame);
  }

  push(frame) {
    frame.__at = Date.now();
    frame.__idx = this.frames.length;
    this.frames.push(frame);
    if (this.frames.length > this.limit) this.frames.shift();
    for (const waiter of this.waiters.slice()) {
      if (frame.__idx < waiter.fromMark) continue;
      if (waiter.predicate(frame)) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
      }
    }
  }

  mark() {
    return this.frames.length;
  }

  since(mark) {
    return this.frames.filter((frame) => frame.__idx >= mark);
  }

  eventFrames(mark = 0) {
    return this.since(mark).filter((frame) => frame.t === 'event' && frame.event && typeof frame.event.seq === 'number');
  }

  events(mark = 0) {
    return this.eventFrames(mark).map((frame) => frame.event);
  }

  assistantFrames(mark = 0) {
    return this.since(mark).filter((frame) => frame.t === 'assistant' && frame.frame);
  }

  /** Wait for a frame matching predicate (scans recorded frames first). */
  waitFor(predicate, timeoutMs, label, fromMark = 0) {
    for (const frame of this.frames) {
      if (frame.__idx < fromMark) continue;
      if (predicate(frame)) return Promise.resolve(frame);
    }
    return new Promise((resolve, reject) => {
      const waiter = { predicate, fromMark, resolve, timer: undefined };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error('timeout ' + timeoutMs + 'ms waiting for ' + (label || 'frame') + '; recent=' + JSON.stringify(this.frames.slice(-6).map(describeFrame)).slice(0, 700)));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  waitEvent(predicate, timeoutMs, label, fromMark = 0) {
    return this.waitFor((frame) => frame.t === 'event' && frame.event && predicate(frame.event), timeoutMs, label, fromMark);
  }

  waitAssistant(predicate, timeoutMs, label, fromMark = 0) {
    return this.waitFor((frame) => frame.t === 'assistant' && frame.frame && predicate(frame.frame), timeoutMs, label, fromMark);
  }

  close(reason = 'tap closed') {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
  }
}

export function describeFrame(frame) {
  if (!frame || typeof frame !== 'object') return { raw: String(frame).slice(0, 80) };
  if (frame.t === 'event') {
    return { t: frame.t, seq: frame.event && frame.event.seq, type: frame.event && frame.event.type, surfaceOp: frame.event && frame.event.surfaceOp };
  }
  if (frame.t === 'assistant') {
    const inner = frame.frame || {};
    return { t: frame.t, type: inner.type, attemptId: inner.attemptId, revision: inner.revision, index: inner.index };
  }
  return { t: frame.t, ...(frame.t === 'res' ? { id: frame.id, ok: frame.ok } : {}), ...(frame.error ? { code: frame.error.code } : {}) };
}

// ---------------------------------------------------------------------------
// Durable event stream helpers
// ---------------------------------------------------------------------------
export function turnEnded(events) {
  return events.some((event) => event && event.type === 'turn/end');
}

export function waitTurnEnd(tap, fromMark, timeoutMs = 240000, label = 'turn/end') {
  return tap.waitEvent((event) => event.type === 'turn/end', timeoutMs, label, fromMark);
}

/** seq list of durable event frames; checks duplicates/continuity from a base cursor. */
export function validateEventSeq(eventFrames, cursor, label) {
  const seqs = eventFrames.map((frame) => frame.event.seq);
  const duplicates = seqs.filter((seq, index) => index > 0 && seq === seqs[index - 1]);
  const gaps = [];
  for (let index = 1; index < seqs.length; index += 1) {
    if (seqs[index] !== seqs[index - 1] + 1) gaps.push({ at: index, expected: seqs[index - 1] + 1, got: seqs[index] });
  }
  const startsAtCursor = seqs.length === 0 || seqs[0] === cursor + 1;
  return {
    ok: duplicates.length === 0 && gaps.length === 0 && startsAtCursor,
    label,
    cursor,
    count: seqs.length,
    first: seqs.length > 0 ? seqs[0] : undefined,
    last: seqs.length > 0 ? seqs[seqs.length - 1] : undefined,
    duplicates,
    gaps,
    startsAtCursor,
  };
}

export function describeEvent(event) {
  return {
    seq: event && event.seq,
    type: event && event.type,
    surfaceOp: event && event.surfaceOp,
    sourceSeqCount: event && Array.isArray(event.sourceEventSeqs) ? event.sourceEventSeqs.length : undefined,
    dataKeys: event && event.data && typeof event.data === 'object' ? Object.keys(event.data).slice(0, 14) : undefined,
    truncated: event && event.truncated === true ? true : undefined,
  };
}

/**
 * Durable assistant/message text (best effort, mirrors the P1 probe assertion).
 */
export function assistantMessageText(event) {
  const message = event && event.data && event.data.message;
  if (message && Array.isArray(message.content)) {
    const parts = message.content.filter((part) => part && part.type === 'text').map((part) => part.text);
    if (parts.length > 0) return parts.join(' ');
  }
  try { return JSON.stringify(event && event.data).slice(0, 500); } catch { return ''; }
}

export function assistantMessages(recordsOrEvents) {
  return recordsOrEvents
    .map((entry) => (entry && entry.event ? entry.event : entry))
    .filter((event) => event && event.type === 'assistant/message');
}

// ---------------------------------------------------------------------------
// assistant transient stream validation (§C2/§6.3): revision +1 per frame,
// dense chunk index per attempt, end.index === chunk count.
// ---------------------------------------------------------------------------
export function validateAssistantFrames(assistantFrames, baselineRevision, label, baselineAttempt) {
  let expected = (baselineRevision || 0) + 1;
  const chunkCounts = new Map();
  if (baselineAttempt && typeof baselineAttempt.attemptId === 'string') {
    chunkCounts.set(baselineAttempt.attemptId, baselineAttempt.nextIndex || 0);
  }
  let sawEnd = false;
  let starts = 0;
  let chunks = 0;
  let maxRevision = baselineRevision || 0;
  for (const entry of assistantFrames) {
    const frame = entry.frame !== undefined ? entry.frame : entry;
    if (typeof frame.revision !== 'number') return { ok: false, reason: label + ': assistant frame without numeric revision', frame: describeFrame(entry) };
    if (frame.revision !== expected) {
      return { ok: false, reason: label + ': revision expected ' + expected + ' got ' + frame.revision + ' (attempt ' + frame.attemptId + ')', frame: describeFrame(entry) };
    }
    expected += 1;
    maxRevision = frame.revision;
    if (frame.type === 'start') {
      starts += 1;
      if (!(chunkCounts.has(frame.attemptId) && chunkCounts.get(frame.attemptId) > 0)) chunkCounts.set(frame.attemptId, 0);
    } else if (frame.type === 'chunk') {
      chunks += 1;
      const current = chunkCounts.get(frame.attemptId);
      if (current === undefined) return { ok: false, reason: label + ': chunk before start for ' + frame.attemptId };
      if (frame.index !== current) return { ok: false, reason: label + ': dense index expected ' + current + ' got ' + frame.index + ' for ' + frame.attemptId };
      chunkCounts.set(frame.attemptId, current + 1);
    } else if (frame.type === 'end') {
      const count = chunkCounts.get(frame.attemptId);
      if (count === undefined) return { ok: false, reason: label + ': end before start for ' + frame.attemptId };
      if (frame.index !== count) return { ok: false, reason: label + ': end.index should equal chunk count ' + count + ' got ' + frame.index };
      sawEnd = true;
    } else {
      return { ok: false, reason: label + ': unknown assistant frame type ' + frame.type };
    }
  }
  return { ok: true, label, frames: assistantFrames.length, starts, chunks, sawEnd, lastRevision: maxRevision };
}

// ---------------------------------------------------------------------------
// AppClient event sink (contracts/client.ts ClientEvents)
// ---------------------------------------------------------------------------
export function createClientEventSink() {
  const sink = {
    phases: [],
    events: [],
    assistants: [],
    subEnds: [],
    approvals: [],
    questions: [],
    closed: [],
    revoked: [],
    byes: [],
    resyncs: [],
    rebaselines: [],
  };
  const events = {
    onPhase(phase) { sink.phases.push(phase); },
    onEvent(frame) { sink.events.push(frame); },
    onAssistant(frame) { sink.assistants.push(frame); },
    onSubEnd(frame) { sink.subEnds.push(frame); },
    onApproval(frame) { sink.approvals.push(frame); },
    onQuestion(frame) { sink.questions.push(frame); },
    onInteractionClosed(frame) { sink.closed.push(frame); },
    onBindingRevoked(frame) { sink.revoked.push(frame); },
    onBye(frame) { sink.byes.push(frame); },
    onResyncRequired(sessionId, reason) { sink.resyncs.push({ sessionId, reason }); },
    onAssistantRebaseline(sessionId, attemptId, reason) { sink.rebaselines.push({ sessionId, attemptId, reason }); },
  };
  return { sink, events };
}

/** Poll an array getter until predicate holds; returns the matched item/state. */
export async function waitUntil(getter, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = getter();
    if (predicate(last)) return last;
    await sleep(50);
  }
  throw new Error('timeout ' + timeoutMs + 'ms waiting for ' + (label || 'condition') + (last === undefined ? '' : '; last=' + JSON.stringify(last).slice(0, 600)));
}

export function lastPhase(sink) {
  return sink.phases.length > 0 ? sink.phases[sink.phases.length - 1] : undefined;
}

// ---------------------------------------------------------------------------
// Session / prompt helpers on a real ProtocolConnection
// ---------------------------------------------------------------------------
export async function createSession(connection, cwd, label) {
  const value = await connection.rpc('session/create', { cwd }, 60000);
  evidence('session/create (' + label + ')', value);
  if (!value || typeof value.sessionId !== 'string') throw new Error('session/create returned no sessionId');
  return value.sessionId;
}

export async function sendPrompt(connection, sessionId, text, requestId, mode = 'queue') {
  return connection.send(sessionId, requestId || newRequestId('send'), [{ type: 'text', text }], mode);
}

export async function getHistory(connection, sessionId, throughSeq, beforeSeq) {
  const args = { sessionId, throughSeq };
  if (beforeSeq !== undefined) args.beforeSeq = beforeSeq;
  args.maxMessages = 100;
  return connection.history(args);
}

/** Count durable user/message events whose source.rpcId matches (R2 idempotency). */
export function countUserMessagesByRpcId(records, rpcId) {
  return records
    .map((record) => (record && record.event ? record.event : record))
    .filter((event) => event && event.type === 'user/message' && event.data && event.data.source && event.data.source.rpcId === rpcId).length;
}

/** Evidence: compacts an arbitrary frame/event list for the evidence log. */
export function evidenceFrames(label, frames) {
  evidence(label, frames.slice(0, 120).map((frame) => (frame && frame.t ? describeFrame(frame) : describeEvent(frame))));
}

/**
 * Drive one LLM turn while auto-approving tool approvals that need a device
 * answer (S29 fixture prompt calls the shell tool). Waits for turn/end.
 * Returns { ended, approvalsAnswered, timedOut }.
 */
export async function waitTurnEndAutoApprove(tap, connection, fromMark, timeoutMs, label = 'turn') {
  const deadline = Date.now() + timeoutMs;
  const answered = new Set();
  let approvalsAnswered = 0;
  while (Date.now() < deadline) {
    for (const frame of tap.since(fromMark)) {
      if (frame.t !== 'approval/request') continue;
      const pendingId = frame.pendingId;
      if (answered.has(pendingId)) continue;
      answered.add(pendingId);
      try {
        const responded = await connection.respondApproval(pendingId, 'allowed-once');
        approvalsAnswered += 1;
        evidence(label + ': auto-approved tool approval', { pendingId, respond: responded });
      } catch (error) {
        progress(label + ': approval respond failed for ' + pendingId + ': ' + String(error && error.message ? error.message : error));
      }
    }
    const ended = tap.since(fromMark).some((frame) => frame.t === 'event' && frame.event && frame.event.type === 'turn/end');
    if (ended) return { ended: true, approvalsAnswered, timedOut: false };
    await sleep(200);
  }
  return { ended: false, approvalsAnswered, timedOut: true };
}

export { evidence, progress, sleep };
