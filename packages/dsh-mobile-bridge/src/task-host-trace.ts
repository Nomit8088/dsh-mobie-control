import { createHash } from "node:crypto";
import type { CordisEventTrace, CordisSessionEventLike, CordisUserMessageLike, TaskSessionLike } from "./task-cordis-host.ts";

export function snapshotTaskSession(session: TaskSessionLike, sessionId: string) {
  const { seq, inheritedEventCount } = session;
  if (session.id !== sessionId) return undefined;
  const events = session.snapshotEvents?.(0);
  return events && events.length === seq && session.seq === seq && session.id === sessionId
    && session.inheritedEventCount === inheritedEventCount ? events : undefined;
}

interface ExpectedFile { digest: string; bytes: number }

export function matchesTaskInput(message: CordisUserMessageLike, requestId: string, textDigest: string,
  files: readonly ExpectedFile[] = []): boolean {
  const parts = message.content;
  return message.role === "user" && message.source?.kind === "user" && message.source.rpcId === requestId
    && Array.isArray(parts) && parts.length === files.length + 1 && parts[0]?.type === "text"
    && typeof parts[0].text === "string" && createHash("sha256").update(parts[0].text).digest("hex") === textDigest
    && files.every((file, i) => {
      const part = parts[i + 1];
      return part?.type === "file" && part.attachment?.attachmentId === `sha256:${file.digest}`
        && part.attachment.bytes === file.bytes;
    });
}

/** A claim by itself is not a recording. Only a unique queue → claim → user/message chain can finish. */
export function traceTaskInput(events: readonly CordisSessionEventLike[], requestId: string, textDigest: string,
  inherited?: number, files?: readonly ExpectedFile[]): CordisEventTrace;
export function traceTaskInput(events: readonly CordisSessionEventLike[], requestId: string, textDigest: string,
  inherited: number | undefined, files: readonly ExpectedFile[], channel: 'personal'): CordisEventTrace | {status:'claimed'};
export function traceTaskInput(events: readonly CordisSessionEventLike[], requestId: string, textDigest: string,
  inherited = 0, files: readonly ExpectedFile[] = [], channel: 'task' | 'personal' = 'task'): CordisEventTrace | {status:'claimed'} {
  const invalid = { status: "corrupted" } as const;
  if (!requestId || !Number.isSafeInteger(inherited) || inherited < 0 || inherited > events.length) return invalid;
  const lanes: Record<"next-turn" | "next-step", string[]> = { "next-turn": [], "next-step": [] };
  const ids = new Set<string>();
  let lastTurn = 0;
  let claimedNextTurn = false;
  let openTurn: number | null = null;
  let target: { messageId: string; insertSeq: number } | undefined;
  let turnId: string | undefined;
  let enteredStep = false;
  let recorded: number | undefined;
  let ended: CordisEventTrace | undefined;
  for (let seq = 0; seq < events.length; seq++) {
    const event = events[seq];
    if (!event || event.seq !== seq || typeof event.type !== "string" || !event.data || typeof event.data !== "object") return invalid;
    const { type, data } = event;
    if (type === "session/end-seed" && data.inherited === true && seq > inherited) return invalid;
    if (type === "turn/start") {
      const turn = data.turn;
      if (openTurn !== null || typeof turn !== "number" || !Number.isSafeInteger(turn) || turn <= lastTurn) return invalid;
      lastTurn = turn;
      claimedNextTurn = false;
      enteredStep = false;
      openTurn = turn;
    } else if (type === 'step/start') {
      enteredStep = true;
    } else if (type === "agent/inbox/spliced") {
      const { target: lane, start, inserted, outcome } = data;
      const count = data.removedCount === undefined ? 0 : data.removedCount;
      if ((lane !== "next-turn" && lane !== "next-step") || typeof start !== "number" || !Number.isSafeInteger(start) || start < 0
        || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 || start + count > lanes[lane].length
        || !Array.isArray(inserted) || (outcome !== undefined && (outcome !== "canceled" || !count))) return invalid;
      // DSH claims at most one next-turn head per turn, even when it belongs to another caller.
      if (lane === "next-turn" && count && outcome === undefined) {
        if (openTurn === null || claimedNextTurn || start !== 0 || count !== 1 || inserted.length) return invalid;
        claimedNextTurn = true;
      }
      const removed = lanes[lane].splice(start, count);
      if (target && removed.includes(target.messageId)) {
        if (ended || turnId !== undefined) return invalid;
        if (outcome === "canceled") ended = { ...target, status: "cancelled", sourceSeq: seq };
        else turnId = String(openTurn);
      }
      let index = start;
      for (const message of inserted as CordisUserMessageLike[]) {
        if (typeof message?.id !== "string" || !message.id) return invalid;
        if (message.id === target?.messageId) {
          // ReactLoopInbox.returnClaims prepends the unopened batch just before the failed turn closes.
          const next = events[seq + 1];
          const kind = (next?.data?.reason as {kind?: unknown})?.kind;
          if (channel !== 'personal' || openTurn === null || turnId !== String(openTurn) || enteredStep || ended
            || recorded !== undefined || lane !== 'next-turn' || start !== 0 || count
            || next?.type !== 'turn/end' || next.data.turn !== openTurn || (kind !== 'aborted' && kind !== 'error')
            || !matchesTaskInput(message, requestId, textDigest, files)) return invalid;
          turnId = undefined;
        } else if (message.source?.rpcId === requestId) {
          if (seq < inherited || target || ids.has(message.id) || lane !== "next-turn"
            || !matchesTaskInput(message, requestId, textDigest, files)) return invalid;
          target = { messageId: message.id, insertSeq: seq };
        }
        ids.add(message.id);
        lanes[lane].splice(index++, 0, message.id);
      }
    } else if (type === "user/message") {
      const message = data as unknown as CordisUserMessageLike;
      if (message.source?.rpcId === requestId || (target && message.id === target.messageId)) {
        if (!target || message.id !== target.messageId || ended || recorded !== undefined || String(openTurn) !== turnId
          || !matchesTaskInput(message, requestId, textDigest, files)) return invalid;
        recorded = seq;
      }
      ids.add(message.id);
    } else if (type === "turn/end") {
      if (openTurn === null || data.turn !== openTurn) return invalid;
      if (target && String(openTurn) === turnId) {
        const kind = (data.reason as { kind?: unknown } | undefined)?.kind;
        if (recorded === undefined || typeof kind !== "string" || (!["completed", "aborted", "error", "blocked", "interrupted"].includes(kind)
          && !(channel === 'personal' && kind === 'max-tokens'))) return invalid;
        ended = { ...target, turnId, sourceSeq: seq, status: kind === "completed" ? "completed" : kind === "aborted" ? "cancelled" : "failed" };
      }
      openTurn = null;
    }
  }
  if (!target) return { status: "missing", openTurn };
  if (ended) return { ...ended, openTurn };
  // preStep and prepareRequest await plugins before the first user/message is recorded.
  if (channel === 'personal' && turnId !== undefined && String(openTurn) === turnId && recorded === undefined) {
    return {status:'claimed'};
  }
  if (turnId !== undefined) return recorded === undefined ? invalid : { ...target, status: "running", turnId, sourceSeq: recorded, openTurn };
  const inboxIndex = lanes["next-turn"].indexOf(target.messageId);
  return inboxIndex < 0 ? invalid : { ...target, status: "queued", inboxTarget: "next-turn", inboxIndex, sourceSeq: target.insertSeq, openTurn };
}
