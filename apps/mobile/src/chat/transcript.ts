import type { PendingItem, RawSessionEvent, SessionPage } from "@dsh-mobile/protocol";
import { asRecord, asTime, extractTurnCoordinates, isHumanUserMessage, parseSurfaceOp } from "./parse.ts";
import type { ChatRowModel } from "./reducer.ts";

export interface TurnForkPoint {
  atSeq: number;
  turn?: number;
  time: number;
}

export interface TurnDiffMarker {
  eventSeq: number;
  /** The turn's closing boundary when it is loaded. */
  endSeq?: number;
}

export type TranscriptRow =
  | Exclude<ChatRowModel, { kind: "item" }>
  | (Extract<ChatRowModel, { kind: "item" }> & { forkPoint?: TurnForkPoint })
  | { kind: "date"; key: string; label: string }
  | { kind: "turnDiff"; key: string; eventSeq: number };

type ForkEvidence =
  | { kind: "reset" }
  | { kind: "start"; turn: number | undefined }
  | { kind: "reply"; turn: number | undefined; seq: number }
  | { kind: "end"; turn: number | undefined; seq: number; time: number }
  | { kind: "activity" };

/** Keep the small set of boundary facts needed across live events and older pages. */
export class TurnForkHistory {
  private evidence: ForkEvidence[] = [];
  private firstSeq: number | undefined;
  private lastSeq: number | undefined;

  append(event: RawSessionEvent): void {
    this.firstSeq ??= event.seq;
    if (this.lastSeq !== undefined && event.seq !== this.lastSeq + 1) this.evidence.push({ kind: "reset" });
    this.lastSeq = event.seq;
    switch (event.type) {
      case "turn/start":
        this.evidence.push({ kind: "start", turn: extractTurnCoordinates(event.data).turn });
        break;
      case "turn/end":
        if (asRecord(asRecord(event.data)?.reason)?.kind === "forked") {
          this.evidence.push({ kind: "reset" });
        } else {
          this.evidence.push({ kind: "end", turn: extractTurnCoordinates(event.data).turn, seq: event.seq, time: asTime(event.time) ?? 0 });
        }
        break;
      case "assistant/message":
        if (parseSurfaceOp(event.surfaceOp).kind === "replace") break;
        this.evidence.push({ kind: "reply", turn: extractTurnCoordinates(event.data).turn, seq: event.seq });
        break;
      case "session/end-seed":
        this.evidence.push({ kind: "reset" });
        break;
      case "user/message":
        if (parseSurfaceOp(event.surfaceOp).kind === "replace" || !isHumanUserMessage(event.data)) break;
        this.evidence.push({ kind: "activity" });
        break;
      case "tool/call":
      case "tool/result":
      case "assistant/attempt":
      case "llm/retry":
        this.evidence.push({ kind: "activity" });
        break;
    }
  }

  prepend(older: TurnForkHistory): void {
    if (older.lastSeq === undefined) return;
    const hasGap = this.firstSeq !== undefined && older.lastSeq + 1 !== this.firstSeq;
    this.evidence = older.evidence.concat(hasGap ? [{ kind: "reset" }] : [], this.evidence);
    this.firstSeq = older.firstSeq;
    this.lastSeq ??= older.lastSeq;
  }

  points(): ReadonlyMap<number, TurnForkPoint> {
    const points = new Map<number, TurnForkPoint>();
    let start: Extract<ForkEvidence, { kind: "start" }> | undefined;
    let reply: Extract<ForkEvidence, { kind: "reply" }> | undefined;
    for (const evidence of this.evidence) {
      switch (evidence.kind) {
        case "start":
          start = evidence;
          reply = undefined;
          break;
        case "reply":
          reply = evidence;
          break;
        case "activity":
          reply = undefined;
          break;
        case "end": {
          const turn = evidence.turn ?? start?.turn ?? reply?.turn;
          // A partial page can prove ownership with matching coordinates.
          // Coordinate-less records need both durable turn boundaries and a contiguous window.
          const knownTurn = start !== undefined || (evidence.turn !== undefined && reply?.turn === evidence.turn);
          if (reply && knownTurn && (reply.turn === undefined || reply.turn === turn) &&
            (start?.turn === undefined || start.turn === turn)) {
            points.set(reply.seq, { atSeq: evidence.seq, time: evidence.time, ...(turn === undefined ? {} : { turn }) });
          }
          start = undefined;
          reply = undefined;
          break;
        }
        case "reset":
          start = undefined;
          reply = undefined;
          break;
      }
    }
    return points;
  }
}

export function messageDate(time: number): Date | undefined {
  const date = new Date(time);
  return time > 0 && Number.isFinite(date.getTime()) ? date : undefined;
}

/** Render local-day boundaries oldest first, then return rows for the inverted list. */
export function transcriptRows(rows: readonly ChatRowModel[], turnForkPoints?: ReadonlyMap<number, TurnForkPoint>,
  turnDiffMarkers?: ReadonlyMap<number, TurnDiffMarker>): TranscriptRow[] {
  const timeline: TranscriptRow[] = [];
  const markers = [...(turnDiffMarkers?.entries() ?? [])].sort(([, a], [, b]) => (a.endSeq ?? a.eventSeq) - (b.endSeq ?? b.eventSeq));
  let markerIndex = 0;
  function appendDiffRows(beforeSeq: number) {
    while (markerIndex < markers.length) {
      const [turn, marker] = markers[markerIndex]!;
      if ((marker.endSeq ?? marker.eventSeq) >= beforeSeq) break;
      timeline.push({ kind: "turnDiff", key: `turnDiff:${turn}`, eventSeq: marker.eventSeq });
      markerIndex++;
    }
  }
  let previousDay: string | undefined;
  for (const row of [...rows].reverse()) {
    if (markers.length > 0) {
      appendDiffRows(row.kind === "item" ? row.item.seq : row.kind === "tool-group" ? row.items[0]?.seq ?? Infinity : Infinity);
    }
    if (row.kind === "item" && (row.item.kind === "user" || row.item.kind === "assistant")) {
      const date = messageDate(row.item.time);
      if (date) {
        const day = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
        if (day !== previousDay) {
          timeline.push({ kind: "date", key: `date:${row.key}`, label: day });
          previousDay = day;
        }
      }
    }
    if (row.kind === "item" && row.item.kind === "assistant") {
      const forkPoint = turnForkPoints?.get(row.item.seq);
      if (forkPoint !== undefined) {
        timeline.push({ ...row, forkPoint });
        continue;
      }
    }
    timeline.push(row);
  }
  appendDiffRows(Infinity);
  return timeline.reverse();
}

export function pendingMatches(item: PendingItem, focus: Pick<PendingItem, "sessionId" | "kind" | "pendingId"> | null): boolean {
  return focus !== null && item.sessionId === focus.sessionId && item.kind === focus.kind && item.pendingId === focus.pendingId;
}

/** The focused card is at the newest edge of the inverted transcript. */
export function orderPendingCards(items: readonly PendingItem[], focus: Pick<PendingItem, "sessionId" | "kind" | "pendingId"> | null): readonly PendingItem[] {
  const index = items.findIndex((item) => pendingMatches(item, focus));
  if (index < 0 || index === items.length - 1) return items;
  return [...items.slice(0, index), ...items.slice(index + 1), items[index]!];
}

/** A history-only page omits the cut. An empty clipped window can still have earlier events. */
export function historyCursor(page: SessionPage): number {
  return page.records.reduce((latest, { event }) => Math.max(latest, event.seq), page.hasMore ? 0 : -1);
}

/** Undefined means the loaded window carries no durable turn boundary. */
export function latestTurnRunning(history: SessionPage | null): boolean | undefined {
  const boundary = history?.records.findLast(({ event }) => event.type === "turn/start" || event.type === "turn/end");
  return boundary === undefined ? undefined : boundary.event.type === "turn/start";
}
