/**
 * Chat event reducer (feature S29, docs/shared/protocol.md §6.2/§6.2.1/§6.3/§6.4,
 * docs/shared/implementation-facts.md §C1/§C2).
 *
 * Responsibilities:
 * - fold raw durable session events into `ChatViewState.items` (append/replace
 *   surface semantics, tool pairing, unknown placeholders, truncation marks);
 * - fold the transient assistant stream (`start/chunk/end`) into one
 *   `StreamingRow`, implementing the official settlement state machine:
 *   committed settlement is matched to its durable `assistant/message` /
 *   `assistant/attempt` event by `{type, surfaceOp:'append', seq >
 *   startedAfterSeq, data.turn, data.step}`; a successful row stays retained
 *   until the owning `step/end`, interrupted/failed/attempt settlements and
 *   `abandoned` retire immediately; any protocol violation marks
 *   `resyncRequired` and drops transient state (never guesses ahead);
 * - rebuild the whole window from `SessionSnapshot` (protocol §6.5/§6.6) and
 *   prepend history pages without duplicating seqs.
 *
 * Inputs are the raw wire values (`RawSessionEvent`, `AssistantInnerFrame`,
 * `SessionSnapshot`, `SessionPage`) plus parsers in `./parse.ts`: field shapes
 * are verified against DSH 0.2.1-rc.2 sources but every parser is defensive so
 * an unknown future event shape can never crash the chat screen.
 *
 * Truncation metadata lives on the `event` *frame* (protocol §6.2), not on the
 * raw event. `ChatReducer.applyEvent` therefore accepts an optional second
 * argument for clients that forward `EventFrame.truncated`/`originalBytes`
 * (see `ChatEventMeta`); it also tolerates `truncated`/`__truncated`/
 * `originalBytes` markers placed on the event object, and the bridge's
 * long-leaf `…[truncated]` suffix as a defensive hint. Truncated rows are kept
 * with `truncated: true` and are never shown as complete content.
 */
import type {
  AssistantInnerFrame,
  RawSessionEvent,
  SessionPage,
  SessionSnapshot,
} from "@dsh-mobile/protocol";
import type {
  ChatItem,
  ChatReducer,
  ChatToolItem,
  ChatViewState,
  GoalProgressView,
  StreamingRow,
  TodoItemView,
} from "../contracts/chat.ts";
import {
  normalizeSessionMetrics,
  sessionProjectionAsOfSeq,
  unwrapSessionProjections,
} from "../ui/codex/session-metrics.ts";
import { applyInboxSplice, parseInboxProjection, rawInbox, type RawInbox } from "./queue.ts";
import { goalHasRef, parseGoalChange, parseGoalProjection } from "./goal.ts";
import {
  applyChunkToBuffers,
  asArray,
  asNonNegativeInt,
  asRecord,
  asString,
  asTime,
  baselineTextBuffers,
  createTextBuffers,
  extractAssistantText,
  extractCommandDone,
  extractCommandRun,
  extractCompactionSummary,
  extractPresentedFiles,
  extractToolCall,
  extractToolResult,
  extractTurnCoordinates,
  extractTurnEndNotice,
  extractUserAttachments,
  extractUserText,
  hasTruncationFlag,
  hasTruncationMarker,
  isCompactCheckpointMessage,
  isHumanUserMessage,
  isSilentEventType,
  parseSurfaceOp,
  readSourceEventSeqs,
  type CompactionSummaryInfo,
  type TextBuffers,
} from "./parse.ts";
import { TurnForkHistory } from "./transcript.ts";

/**
 * Extra per-event metadata supplied by the protocol client. The `ChatReducer`
 * contract only types `applyEvent(event)`, so implementations accept this as an
 * optional second argument and also read the same markers off the event object.
 */
export interface ChatEventMeta {
  /** Mirrors `EventFrame.truncated` (protocol §6.2). */
  truncated?: boolean;
  /** Mirrors `EventFrame.originalBytes`. */
  originalBytes?: number;
}

/** Stable resync reason strings recorded in `ChatViewState.lastError`. */
export const CHAT_RESYNC_REASONS = {
  badSnapshot: "bad-snapshot",
  badEvent: "bad-event",
  eventBeforeSnapshot: "event-before-snapshot",
  seqGap: "seq-gap",
  assistantRevision: "assistant-revision-mismatch",
  assistantStartConflict: "assistant-start-conflict",
  assistantDuplicateStart: "assistant-duplicate-start",
  assistantIndexGap: "assistant-index-gap",
  assistantEndIndex: "assistant-end-index-mismatch",
  assistantChunkAfterEnd: "assistant-chunk-after-end",
  assistantEndTwice: "assistant-end-twice",
  assistantEndWithoutStart: "assistant-end-without-start",
  assistantAbandonedWithSettlement: "assistant-abandoned-with-settlement",
  settlementTypeMismatch: "assistant-settlement-type-mismatch",
  settlementAssociation: "assistant-settlement-association-mismatch",
  settlementUnaligned: "assistant-settlement-unaligned",
  settlementSeqMissed: "assistant-settlement-seq-missed",
  stepEndedWithoutSettlement: "step-ended-without-settlement",
} as const;

export type ChatResyncReason = (typeof CHAT_RESYNC_REASONS)[keyof typeof CHAT_RESYNC_REASONS];

interface StagedSettlement {
  eventType: string;
  event: RawSessionEvent;
}

const MAX_ENDED_ATTEMPTS = 16;
const MAX_SETTLEMENTS = 64;
const MAX_COMPACTION_SUMMARIES = 8;

/** Empty reducer state (exported for store bootstrap/tests). */
export function createEmptyChatState(sessionId: string): ChatViewState {
  return {
    sessionId,
    metrics: null,
    items: [],
    lastSeq: null,
    cursor: 0,
    hasMore: false,
    loadingHistory: false,
    resyncRequired: 0,
    truncatedEvents: 0,
    unknownEvents: 0,
  };
}

/**
 * Whether the transient assistant row should currently be rendered. A
 * successfully committed row is retained until its owning `step/end` but is
 * already replaced visually by the durable assistant message, so the UI must
 * not render it again (`contracts/chat.ts` `retainedUntilStepEnd`).
 */
export function isStreamingVisible(state: ChatViewState): boolean {
  const row = state.streaming;
  return row !== undefined && row.retainedUntilStepEnd !== true;
}

/** Text to append to the visible stream bubble, undefined when already settled. */
export function streamingDisplayText(state: ChatViewState): string | undefined {
  const row = state.streaming;
  if (row === undefined || row.retainedUntilStepEnd === true) return undefined;
  return row.text;
}

/** Reasoning text of the live stream bubble (same visibility rules as text). */
export function streamingDisplayReasoning(state: ChatViewState): string | undefined {
  const row = state.streaming;
  if (row === undefined || row.retainedUntilStepEnd === true) return undefined;
  return row.reasoningText;
}

/**
 * True while the app still owns a live turn for this view: either a transient
 * assistant attempt exists (live, retained until step/end, or awaiting its
 * settlement) or a tool card is still running. The stop affordance must not
 * depend on the streaming row being *visible* (A10): after a reconnect or a
 * session reopen the tool card is the only sign that a turn is in flight.
 */
export function chatTurnActive(state: ChatViewState | null | undefined): boolean {
  if (state === null || state === undefined) return false;
  if (state.streaming !== undefined) return true;
  return state.items.some((item) => item.kind === "tool" && item.status === "running");
}

/** Minimal shape needed to key an inline pending (approval/question) card row. */
export interface ChatRowPendingCard {
  pendingId: string;
}

/**
 * One rendered chat row: the transient streaming bubble, an inline pending
 * card, or a durable item. Ordered newest first because the list is rendered
 * `inverted`.
 */
export type ChatRowModel<Card extends ChatRowPendingCard = ChatRowPendingCard> =
  | { key: string; kind: "streaming"; text: string; reasoningText?: string }
  | { key: string; kind: "pending"; card: Card }
  | { key: string; kind: "tool-group"; items: ChatToolItem[] }
  | { key: string; kind: "item"; item: ChatItem };

/**
 * Pure UI projection of the reducer state into chat rows (exported so the
 * display rules stay testable without a React renderer). The streaming row is
 * inserted only while `isStreamingVisible(state)` is true: a row retained
 * until its `step/end` is already replaced by the durable assistant message,
 * and rendering it again would duplicate the assistant text (protocol §5.3).
 */
export function buildChatRows<Card extends ChatRowPendingCard>(
  state: ChatViewState | null | undefined,
  pendingCards: readonly Card[],
): ChatRowModel<Card>[] {
  return buildChatTransientRows(state, pendingCards).concat(buildChatHistoryRows<Card>(state?.items ?? []));
}

/** Transient prefix, separate so streaming updates need not visit history. */
export function buildChatTransientRows<Card extends ChatRowPendingCard>(
  state: ChatViewState | null | undefined,
  pendingCards: readonly Card[],
): ChatRowModel<Card>[] {
  const rows: ChatRowModel<Card>[] = [];
  if (state !== null && state !== undefined && isStreamingVisible(state)) {
    const text = streamingDisplayText(state) ?? "";
    const reasoningText = streamingDisplayReasoning(state);
    rows.push({
      key: "streaming",
      kind: "streaming",
      text,
      ...(reasoningText === undefined ? {} : { reasoningText }),
    });
  }
  for (const card of pendingCards) rows.push({ key: "pending:" + card.pendingId, kind: "pending", card });
  return rows;
}

/** Durable projection, invalidated by the reducer's immutable items array. */
export function buildChatHistoryRows<Card extends ChatRowPendingCard>(items: readonly ChatItem[]): ChatRowModel<Card>[] {
  const rows: ChatRowModel<Card>[] = [];
  const foldedCommandSeqs = new Set<number>();
  const completedCommandIds = new Set<string>();
  for (const item of items) {
    if (item.kind !== "notice" || item.compaction === undefined) continue;
    const { sourceSeq, completedCommandId } = item.compaction;
    if (sourceSeq !== undefined) foldedCommandSeqs.add(sourceSeq);
    if (completedCommandId !== undefined) completedCommandIds.add(completedCommandId);
  }
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) continue;
    if (item.kind === "command" && item.status !== "error" && (completedCommandIds.has(item.commandId)
      || item.status === "success" && item.sourceSeq !== undefined && foldedCommandSeqs.has(item.sourceSeq))) continue;
    if (item.kind === "tool") {
      const tools: ChatToolItem[] = [item];
      while (index > 0) {
        const previous = items[index - 1];
        if (previous?.kind !== "tool") break;
        tools.push(previous);
        index -= 1;
      }
      tools.reverse();
      if (tools.length > 1) {
        // Anchor to the oldest call so appending calls/results never resets expansion.
        rows.push({ key: "tool-group:" + tools[0]!.id, kind: "tool-group", items: tools });
        continue;
      }
    }
    rows.push({ key: "item:" + item.kind + ":" + item.id, kind: "item", item });
  }
  return rows;
}

/** Find the durable row for a pending compact request when the history identifies it. */
export function findCompactionCommand(items: readonly ChatItem[], afterSeq: number | null, commandId?: string):
  Extract<ChatItem, { kind: "command" }> | undefined {
  let match: Extract<ChatItem, { kind: "command" }> | undefined;
  for (const item of items) {
    if (item.kind !== "command") continue;
    if (commandId === item.commandId || commandId === undefined && afterSeq !== null && item.seq > afterSeq && item.name === "compact") {
      if (match !== undefined) return undefined;
      match = item;
    }
  }
  if (match !== undefined && match.status !== "running") return match;
  const id = commandId ?? match?.commandId;
  if (id === undefined) return match;
  // A closed checkpoint can outlive its command/done event.
  for (const item of items) {
    if (item.kind !== "notice" || item.compaction?.completedCommandId !== id) continue;
    const sourceSeq = item.compaction.sourceSeq;
    return { kind: "command", id: "command_" + id, name: "compact", status: "success", commandId: id,
      seq: match?.seq ?? item.seq, time: match?.time ?? item.time, ...(sourceSeq === undefined ? {} : { sourceSeq }) };
  }
  return match;
}

/** Build one reducer for a session (Lead/UI integration factory). */
export function createChatReducer(sessionId: string): ChatReducer {
  return new ChatReducerImpl(sessionId);
}

class ChatReducerImpl implements ChatReducer {
  private state: ChatViewState;
  private listeners = new Set<(state: ChatViewState) => void>();
  /** Last accepted assistant revision (snapshot baseline or frame revision). */
  private assistantRevision = 0;
  /** Lowest seq covered by the loaded window; history pages must be older. */
  private minAppliedSeq: number | null = null;
  private turnForkHistory = new TurnForkHistory();
  private readonly turnDiffEnds = new Map<number, number>();
  /** Durable settlements seen before their `end` frame (official pending map). */
  private readonly staged = new Map<number, StagedSettlement>();
  /** Recently ended attempt ids (detects duplicate/chunk-after-end violations). */
  private endedAttemptIds: string[] = [];
  /** Settlement keys (`type#seq`) that have been released to a durable row. */
  private readonly settledKeys = new Set<string>();
  private settledKeyOrder: string[] = [];
  private buffers: TextBuffers = createTextBuffers();
  private readonly compactionSummaries = new Map<string, CompactionSummaryInfo>();
  private compactionSummaryOrder: string[] = [];
  /** Permission commands stay on the settings capsule, not in the transcript. */
  private readonly hiddenCommandIds = new Set<string>();
  private hiddenCommandOrder: string[] = [];
  private currentTurn: number | null = null;
  private currentStep: number | null = null;
  /** True while the current event is already counted in `truncatedEvents`. */
  private truncatedCounted = true;
  /** Raw `inbox` projection the live `agent/inbox/spliced` events fold into; undefined is unknown. */
  private inbox: RawInbox | undefined;
  /** Event seq the raw inbox reflects: the projection cut or the last folded splice. */
  private inboxAsOfSeq: number | undefined;

  constructor(sessionId: string) {
    this.state = createEmptyChatState(sessionId);
  }

  getState(): ChatViewState {
    return this.state;
  }

  getHistoryBeforeSeq(): number | null {
    return this.minAppliedSeq;
  }

  subscribe(listener: (state: ChatViewState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  hasSettlement(eventType: string, seq: number): boolean {
    const key = settlementKey(eventType, seq);
    if (this.settledKeys.has(key)) return true;
    const staged = this.staged.get(seq);
    if (staged !== undefined && staged.eventType === eventType) return true;
    const row = this.state.streaming;
    return row?.pendingSettlement !== undefined
      && row.pendingSettlement.eventType === eventType
      && row.pendingSettlement.seq === seq;
  }

  markResyncRequired(reason: string): void {
    this.clearTransientState();
    this.state = {
      ...this.state,
      resyncRequired: this.state.resyncRequired + 1,
      lastError: reason,
    };
    this.emit();
  }

  noteStopAccepted(): void {
    this.clearTransientState();
    this.emit();
  }

  applyProjections(value: Record<string, unknown>): void {
    const projections = unwrapSessionProjections(value);
    if (projections === undefined) return;
    const asOfSeq = sessionProjectionAsOfSeq(value);
    // Compare only projection watermarks, never the chat window's cursor:
    // a poll can legitimately trail newly delivered durable events.
    if (asOfSeq !== undefined && this.state.projectionAsOfSeq !== undefined && asOfSeq < this.state.projectionAsOfSeq) return;
    const progress = readProgressProjections(projections);
    const acceptsGoal = this.state.goalAsOfSeq === undefined || asOfSeq !== undefined && asOfSeq >= this.state.goalAsOfSeq;
    // Live splices may already have moved the inbox past this read's cut; an
    // older read must not resurrect a queued item the follow stream retired.
    const acceptsInbox = asOfSeq === undefined || this.inboxAsOfSeq === undefined || asOfSeq >= this.inboxAsOfSeq;
    if (acceptsInbox) {
      this.inbox = rawInbox(projections.inbox);
      this.inboxAsOfSeq = asOfSeq ?? this.inboxAsOfSeq;
    }
    this.state = {
      ...this.state,
      projections: { ...projections },
      projectionAsOfSeq: asOfSeq,
      metrics: normalizeSessionMetrics(value),
      // The queue is derived, never accumulated: every accepted projection block
      // REPLACES it. A transition to `unknown` (the host detached the agent, so
      // the inbox left the projection set) therefore clears the rows instead of
      // leaving earlier poll results on screen as if they were still queued.
      queue: acceptsInbox ? parseInboxProjection(projections.inbox) : this.state.queue,
      ...progress,
      ...(acceptsGoal ? { goalAsOfSeq: asOfSeq } : { goal: this.state.goal }),
    };
    this.emit();
  }

  /** UI may flag an in-flight history request; `prependHistory` clears it. */
  setLoadingHistory(loading: boolean): void {
    if (this.state.loadingHistory === loading) return;
    this.state = { ...this.state, loadingHistory: loading };
    this.emit();
  }

  // -------------------------------------------------------------------------
  // snapshot / history
  // -------------------------------------------------------------------------

  applySnapshot(snapshot: SessionSnapshot, sessionId: string): void {
    const record = asRecord(snapshot);
    if (record === undefined) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.badSnapshot);
      return;
    }
    this.state = createEmptyChatState(sessionId);
    this.turnForkHistory = new TurnForkHistory();
    this.turnDiffEnds.clear();
    this.resetTransientState();

    const events = collectRecords(record.records);
    let maxSeq = -1;
    for (const event of events) {
      this.turnForkHistory.append(event);
      this.beginEvent(hasTruncationFlag(event));
      this.applyDurable(event, true);
      maxSeq = Math.max(maxSeq, event.seq as number);
    }
    this.updateTurnForkPoints();

    // RC1 uses -1 for the cut immediately before the first durable event (seq 0).
    const cursor = record.cursor === -1 && record.hasMore === false && asArray(record.records)?.length === 0
      ? -1 : asNonNegativeInt(record.cursor) ?? Math.max(0, maxSeq);
    const firstSeq = events.length > 0 ? (events[0]?.seq as number) : cursor + 1;
    this.minAppliedSeq = Math.min(firstSeq, cursor + 1);

    const baseline = asRecord(record.assistantStream);
    this.assistantRevision = baseline === undefined ? 0 : (asNonNegativeInt(baseline.revision) ?? 0);
    let streaming: StreamingRow | undefined;
    const opening = baseline === undefined ? undefined : asRecord(baseline.activeAttempt);
    if (opening !== undefined) {
      const nextIndex = asNonNegativeInt(opening.nextIndex) ?? 0;
      this.buffers = baselineTextBuffers(opening.stream, nextIndex);
      streaming = {
        attemptId: asString(opening.attemptId) ?? "",
        startedAfterSeq: asNonNegativeInt(opening.startedAfterSeq) ?? 0,
        turn: asNonNegativeInt(opening.turn) ?? 0,
        step: asNonNegativeInt(opening.step) ?? 0,
        revision: this.assistantRevision,
        nextIndex,
        text: this.buffers.text,
        ...(this.buffers.reasoning === "" ? {} : { reasoningText: this.buffers.reasoning }),
      };
    } else {
      this.buffers = createTextBuffers();
    }

    const projections = unwrapSessionProjections(record.projections);
    this.inbox = rawInbox(projections?.inbox);
    this.inboxAsOfSeq = sessionProjectionAsOfSeq(record.projections) ?? cursor;
    this.state = {
      ...this.state,
      sessionId,
      lastSeq: cursor,
      cursor,
      hasMore: asRecord(snapshot)?.hasMore === true,
      loadingHistory: false,
      streaming,
      resyncRequired: 0,
      lastError: undefined,
      projectionAsOfSeq: sessionProjectionAsOfSeq(record.projections),
      projections: projections === undefined ? undefined : { ...projections },
      metrics: normalizeSessionMetrics(record.projections),
      // A fresh snapshot is a new baseline: the queue is re-derived from ITS
      // projections, never carried over from the pre-resync window.
      queue: parseInboxProjection(projections?.inbox),
      ...readProgressProjections(projections),
      goal: projections !== undefined && "goal" in projections && (this.state.goalAsOfSeq === undefined ||
        sessionProjectionAsOfSeq(record.projections) !== undefined && sessionProjectionAsOfSeq(record.projections)! >= this.state.goalAsOfSeq)
        ? parseGoalProjection(projections.goal) : this.state.goal ?? null,
      goalAsOfSeq: sessionProjectionAsOfSeq(record.projections) === undefined ? this.state.goalAsOfSeq
        : Math.max(this.state.goalAsOfSeq ?? -1, sessionProjectionAsOfSeq(record.projections)!),
    };
    this.emit();
  }

  prependHistory(page: SessionPage): void {
    const record = asRecord(page);
    if (record === undefined) {
      this.state = { ...this.state, loadingHistory: false };
      this.emit();
      return;
    }
    const events = collectRecords(record.records);
    const threshold = this.minAppliedSeq ?? this.state.cursor + 1;
    const olderForkHistory = new TurnForkHistory();
    let floor = threshold;
    for (const event of events) {
      const seq = event.seq as number;
      // Whole-page prepend: keep only seqs older than the loaded window.
      if (seq >= threshold) continue;
      olderForkHistory.append(event);
      this.beginEvent(hasTruncationFlag(event));
      this.applyDurable(event, true);
      floor = Math.min(floor, seq);
    }
    this.minAppliedSeq = floor;
    this.turnForkHistory.prepend(olderForkHistory);
    this.updateTurnForkPoints();
    this.state = {
      ...this.state,
      hasMore: asRecord(page)?.hasMore === true,
      loadingHistory: false,
    };
    this.emit();
  }

  // -------------------------------------------------------------------------
  // durable events
  // -------------------------------------------------------------------------

  /**
   * Apply one durable event. `meta` carries `EventFrame.truncated` from clients
   * that forward frame metadata; see `ChatEventMeta`.
   */
  applyEvent(event: RawSessionEvent, meta?: ChatEventMeta): void {
    if (asRecord(event) === undefined) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.badEvent);
      return;
    }
    const type = asString(event.type);
    const seq = asNonNegativeInt(event.seq);
    if (type === undefined || seq === undefined) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.badEvent);
      return;
    }
    if (this.state.lastSeq === null) {
      // The client must apply a snapshot before live events (protocol §6.6).
      this.markResyncRequired(CHAT_RESYNC_REASONS.eventBeforeSnapshot);
      return;
    }
    if (seq <= this.state.lastSeq) {
      // Duplicate or backward seq: ignore (client guarantees continuity; §6.2).
      return;
    }
    if (seq !== this.state.lastSeq + 1) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.seqGap);
      return;
    }
    this.turnForkHistory.append(event);
    this.beginEvent(hasTruncationFlag(event, meta?.truncated));
    this.applyDurable(event, false);
    this.state = { ...this.state, lastSeq: seq };
    if (type === "turn/end") this.updateTurnForkPoints();
    this.checkSettlementProgress();
    this.emit();
  }

  private updateTurnForkPoints(): void {
    const points = this.turnForkHistory.points();
    if (points.size > 0 || this.state.turnForkPoints !== undefined) this.state = { ...this.state, turnForkPoints: points };
  }

  // -------------------------------------------------------------------------
  // assistant transient stream
  // -------------------------------------------------------------------------

  applyAssistant(frame: AssistantInnerFrame): void {
    const record = asRecord(frame);
    if (record === undefined) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantRevision);
      return;
    }
    const revision = asNonNegativeInt(record.revision);
    const type = asString(record.type);
    if (revision === undefined || type === undefined) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantRevision);
      return;
    }
    // A `start` with revision 1 after any earlier revision is the attached
    // Agent lifecycle replacement (docs/shared/protocol.md §6.3 rule 2, §C2): drop the
    // old transient row and rebuild from this start instead of rebaselining.
    if (type === "start" && revision === 1 && this.assistantRevision !== 0) {
      this.clearTransientState();
      this.assistantRevision = 0;
    }
    const expected = this.assistantRevision + 1;
    if (revision !== expected) {
      this.assistantRevision = revision;
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantRevision);
      return;
    }
    this.assistantRevision = revision;
    switch (type) {
      case "start":
        this.acceptAssistantStart(record, revision);
        return;
      case "chunk":
        this.acceptAssistantChunk(record, revision);
        return;
      case "end":
        this.acceptAssistantEnd(record, revision);
        return;
      default:
        this.markResyncRequired(CHAT_RESYNC_REASONS.assistantRevision);
        return;
    }
  }

  private acceptAssistantStart(record: Record<string, unknown>, revision: number): void {
    const attemptId = asString(record.attemptId) ?? "";
    if (this.state.streaming !== undefined || this.staged.size > 0) {
      // No parallel attempts: protocol §6.4/§C2 requires a rebaseline.
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantStartConflict);
      return;
    }
    if (this.endedAttemptIds.includes(attemptId)) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantDuplicateStart);
      return;
    }
    this.buffers = createTextBuffers();
    const row: StreamingRow = {
      attemptId,
      startedAfterSeq: asNonNegativeInt(record.startedAfterSeq) ?? 0,
      turn: asNonNegativeInt(record.turn) ?? 0,
      step: asNonNegativeInt(record.step) ?? 0,
      revision,
      nextIndex: 0,
      text: "",
    };
    this.state = { ...this.state, streaming: row };
    this.emit();
  }

  private acceptAssistantChunk(record: Record<string, unknown>, revision: number): void {
    const attemptId = asString(record.attemptId) ?? "";
    const index = asNonNegativeInt(record.index);
    const row = this.state.streaming;
    if (row === undefined) {
      if (this.endedAttemptIds.includes(attemptId)) {
        // Chunk after `end` is a protocol error (protocol §6.4).
        this.markResyncRequired(CHAT_RESYNC_REASONS.assistantChunkAfterEnd);
      }
      // A controller mounted after the Host saw this attempt has no start frame:
      // ignore its transient suffix (official client behaviour, §C2).
      return;
    }
    if (row.attemptId !== attemptId) {
      if (this.endedAttemptIds.includes(attemptId)) {
        this.markResyncRequired(CHAT_RESYNC_REASONS.assistantChunkAfterEnd);
      }
      return;
    }
    if (row.pendingSettlement !== undefined || row.retainedUntilStepEnd === true) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantChunkAfterEnd);
      return;
    }
    if (index === undefined || index !== row.nextIndex) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantIndexGap);
      return;
    }
    applyChunkToBuffers(this.buffers, record.chunk);
    this.state = {
      ...this.state,
      streaming: {
        ...row,
        revision,
        nextIndex: row.nextIndex + 1,
        text: this.buffers.text,
        ...(this.buffers.reasoning === "" ? {} : { reasoningText: this.buffers.reasoning }),
      },
    };
    this.emit();
  }

  private acceptAssistantEnd(record: Record<string, unknown>, revision: number): void {
    const attemptId = asString(record.attemptId) ?? "";
    const index = asNonNegativeInt(record.index);
    const row = this.state.streaming;
    if (row === undefined) {
      if (this.endedAttemptIds.includes(attemptId)) {
        // A second settlement for the same attempt is a protocol error (§6.4).
        this.markResyncRequired(CHAT_RESYNC_REASONS.assistantEndTwice);
      }
      return;
    }
    if (row.attemptId !== attemptId) {
      if (this.endedAttemptIds.includes(attemptId)) {
        this.markResyncRequired(CHAT_RESYNC_REASONS.assistantEndTwice);
      }
      return;
    }
    if (row.pendingSettlement !== undefined) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantEndTwice);
      return;
    }
    if (index === undefined || index !== row.nextIndex) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantEndIndex);
      return;
    }
    const outcome = asRecord(record.outcome);
    const kind = outcome === undefined ? undefined : asString(outcome.kind);
    if (kind === "abandoned") {
      if (this.staged.size > 0) {
        this.markResyncRequired(CHAT_RESYNC_REASONS.assistantAbandonedWithSettlement);
        return;
      }
      this.retireStreaming();
      this.recordEndedAttempt(attemptId, revision);
      this.emit();
      return;
    }
    if (kind !== "committed") {
      this.markResyncRequired(CHAT_RESYNC_REASONS.assistantEndWithoutStart);
      return;
    }
    const eventType = asString(outcome?.eventType);
    const settlementSeq = asNonNegativeInt(outcome?.seq);
    if (eventType === undefined || settlementSeq === undefined
      || (eventType !== "assistant/message" && eventType !== "assistant/attempt")) {
      this.markResyncRequired(CHAT_RESYNC_REASONS.settlementTypeMismatch);
      return;
    }
    const staged = this.staged.get(settlementSeq);
    if (staged !== undefined) {
      this.staged.delete(settlementSeq);
      if (staged.eventType !== eventType) {
        this.markResyncRequired(CHAT_RESYNC_REASONS.settlementTypeMismatch);
        return;
      }
      if (!this.matchesSettlementAssociation(staged.event, row)) {
        this.markResyncRequired(CHAT_RESYNC_REASONS.settlementAssociation);
        return;
      }
      this.releaseSettlement(staged.event, row);
      this.recordEndedAttempt(attemptId, revision);
      this.emit();
      return;
    }
    if (this.hasSettlement(eventType, settlementSeq)) {
      // The durable settlement was already published; dropping the transient
      // row cannot duplicate it.
      this.retireStreaming();
      this.recordEndedAttempt(attemptId, revision);
      this.emit();
      return;
    }
    if (settlementSeq <= (this.state.lastSeq ?? -1)) {
      // A committed durable event must have arrived before its `end`; if its
      // seq already passed without matching this attempt the streams disagree.
      this.markResyncRequired(CHAT_RESYNC_REASONS.settlementUnaligned);
      return;
    }
    // end-before-durable: keep the row and wait for the matching durable event
    // (protocol §6.4 table row 1; `StreamingRow.pendingSettlement`).
    this.state = {
      ...this.state,
      streaming: {
        ...row,
        revision,
        pendingSettlement: { eventType, seq: settlementSeq },
      },
    };
    this.emit();
  }

  // -------------------------------------------------------------------------
  // internal: durable event folding
  // -------------------------------------------------------------------------

  /**
   * Fold one durable event into the view. `rebuild` means the event comes from a
   * snapshot/history page: no settlement staging, no resync decisions.
   */
  private applyDurable(event: RawSessionEvent, rebuild: boolean): void {
    const type: string = event.type;
    const seq: number = event.seq;
    const time = asTime(event.time) ?? 0;
    if (seq > (this.state.goalAsOfSeq ?? -1)) {
      if (type === "goal/change") {
        const goal = parseGoalChange(event.data);
        if (goal !== undefined) this.state = { ...this.state, goal, goalAsOfSeq: seq };
      } else if (type === "user/message") {
        const source = asRecord(asRecord(event.data)?.source);
        const goal = this.state.goal;
        const round = asNonNegativeInt(source?.round);
        if (source?.kind === "goal" && goalHasRef(goal) && source.goalId === goal.id && source.revision === goal.revision &&
          round !== undefined && round === (goal.roundsStarted ?? 0) + 1) {
          this.state = { ...this.state, goal: { ...goal, roundsStarted: round }, goalAsOfSeq: seq };
        }
      }
    }

    if (!rebuild && (type === "assistant/message" || type === "assistant/attempt")) {
      if (this.trySettlementEvent(event)) return;
    }

    if (isSurfaceEventType(type)) this.applyReplace(event);
    switch (type) {
      case "user/message":
        this.handleUserMessage(event, seq, time);
        return;
      case "assistant/message":
        this.handleAssistantMessage(event, seq, time);
        return;
      case "tool/call":
        this.handleToolCall(event, seq);
        return;
      case "tool/result":
        this.handleToolResult(event, seq);
        return;
      case "turn/start": {
        if (seq > (this.state.turnBoundary?.seq ?? -1)) {
          this.state = { ...this.state, turnBoundary: { seq, running: true } };
        }
        const coords = extractTurnCoordinates(event.data);
        this.currentTurn = coords.turn ?? this.currentTurn;
        this.currentStep = null;
        return;
      }
      case "workspace/changes": {
        const turn = asNonNegativeInt(asRecord(event.data)?.turn);
        if (turn === undefined || seq <= (this.state.turnDiffMarkers?.get(turn)?.eventSeq ?? -1)) return;
        const endSeq = this.turnDiffEnds.get(turn);
        this.state = { ...this.state, turnDiffMarkers: new Map(this.state.turnDiffMarkers).set(turn,
          { eventSeq: seq, ...(endSeq === undefined ? {} : { endSeq }) }) };
        return;
      }
      case "turn/end": {
        const turn = extractTurnCoordinates(event.data).turn;
        if (turn !== undefined && seq > (this.turnDiffEnds.get(turn) ?? -1)) {
          this.turnDiffEnds.set(turn, seq);
          const marker = this.state.turnDiffMarkers?.get(turn);
          if (marker !== undefined) {
            this.state = { ...this.state, turnDiffMarkers: new Map(this.state.turnDiffMarkers).set(turn,
              { eventSeq: marker.eventSeq, endSeq: seq }) };
          }
        }
        if (seq > (this.state.turnBoundary?.seq ?? -1)) {
          const reason = asRecord(event.data)?.reason;
          this.state = { ...this.state, turnBoundary: { seq, running: false, ...(reason === undefined ? {} : { reason }) } };
        }
        this.handleTurnEnd(event, seq, time);
        return;
      }
      case "step/start": {
        const coords = extractTurnCoordinates(event.data);
        if (coords.turn !== undefined) this.currentTurn = coords.turn;
        this.currentStep = coords.step ?? this.currentStep;
        return;
      }
      case "step/end": {
        this.handleStepEnd(event);
        return;
      }
      case "compaction/summary": {
        this.rememberCompactionSummary(event);
        return;
      }
      case "compaction/end": {
        this.completeCompactionNotice(event);
        return;
      }
      case "command/run": {
        this.handleCommandRun(event, seq, time);
        return;
      }
      case "command/done": {
        this.handleCommandDone(event, seq, time);
        return;
      }
      case "agent/inbox/spliced": {
        // Snapshot/history records are already folded into the baseline projection.
        if (!rebuild) this.applyInboxSplice(event.data, seq);
        return;
      }
      case "deliverables/presented": {
        // DSH `present` tool output (protocol §5.11): agent-declared files the
        // user can open. Rendered as one deliverable card row per event.
        const files = extractPresentedFiles(event.data, seq);
        if (files.length > 0) {
          this.upsertItem({ kind: "deliverable", id: "deliverable_" + seq, seq, time, files });
        }
        return;
      }
      default: {
        if (isSilentEventType(type)) return;
        this.unknownEventsCounted();
        this.upsertItem({
          kind: "unknown",
          id: "unknown_" + seq,
          seq,
          time,
          eventType: type,
        });
        return;
      }
    }
  }

  /** Keep the queue view current from the follow stream (protocol §5.13). */
  private applyInboxSplice(data: unknown, seq: number): void {
    if (this.inboxAsOfSeq !== undefined && seq <= this.inboxAsOfSeq) return;
    this.inboxAsOfSeq = seq;
    if (this.inbox === undefined) return;
    this.inbox = applyInboxSplice(this.inbox, data);
    this.state = {
      ...this.state,
      queue: this.inbox === undefined ? { status: "unknown", reason: "malformed" } : parseInboxProjection(this.inbox),
    };
  }

  /**
   * Official settlement fold (`ClientAssistantStream.acceptDurable`):
   * stage a durable settlement while its attempt is open, otherwise publish it
   * as a normal durable row. Returns true when the event was consumed.
   */
  private trySettlementEvent(event: RawSessionEvent): boolean {
    const row = this.state.streaming;
    if (row === undefined) return false;
    const seq = event.seq as number;
    const type = event.type as string;
    const pending = row.pendingSettlement;
    if (pending !== undefined) {
      if (pending.seq !== seq) return false;
      if (pending.eventType !== type) {
        this.markResyncRequired(CHAT_RESYNC_REASONS.settlementTypeMismatch);
        return true;
      }
      if (!this.matchesSettlementAssociation(event, row)) {
        this.markResyncRequired(CHAT_RESYNC_REASONS.settlementAssociation);
        return true;
      }
      this.releaseSettlement(event, row);
      return true;
    }
    if (row.retainedUntilStepEnd === true) return false;
    if (!this.matchesSettlementAssociation(event, row)) return false;
    // Durable settlement arrives before its `end`: hold it until `end` verifies
    // `{eventType, seq}` (protocol §6.4, §10.2).
    this.staged.set(seq, { eventType: type, event });
    return true;
  }

  /** Official association rules for a durable settlement (§6.4, §C2). */
  private matchesSettlementAssociation(event: RawSessionEvent, row: StreamingRow): boolean {
    const seq = event.seq;
    if (typeof seq !== "number" || seq <= row.startedAfterSeq) return false;
    const coords = extractTurnCoordinates(event.data);
    if (coords.turn !== row.turn || coords.step !== row.step) return false;
    if (event.type === "assistant/message") {
      return parseSurfaceOp(event.surfaceOp).kind === "append";
    }
    if (event.type === "assistant/attempt") {
      return parseSurfaceOp(event.surfaceOp).kind !== "replace";
    }
    return false;
  }

  /**
   * Release one verified settlement into the durable view:
   * - `assistant/attempt` retires the transient row immediately;
   * - interrupted/failed `assistant/message` retires it immediately;
   * - successful `assistant/message` is published and retained until `step/end`.
   */
  private releaseSettlement(event: RawSessionEvent, row: StreamingRow): void {
    const seq = event.seq as number;
    const time = asTime(event.time) ?? 0;
    this.markSettled(event.type as string, seq);
    this.recordEndedAttempt(row.attemptId, this.assistantRevision);
    if (event.type === "assistant/attempt") {
      this.retireStreaming();
      return;
    }
    const data = asRecord(event.data);
    const interrupted = data !== undefined && data.interrupted === true;
    this.handleAssistantMessage(event, seq, time);
    if (interrupted) {
      this.retireStreaming();
      return;
    }
    this.state = {
      ...this.state,
      streaming: {
        ...row,
        revision: this.assistantRevision,
        pendingSettlement: undefined,
        retainedUntilStepEnd: true,
      },
    };
  }

  private checkSettlementProgress(): void {
    const row = this.state.streaming;
    const pending = row?.pendingSettlement;
    const lastSeq = this.state.lastSeq;
    if (pending === undefined || lastSeq === null) return;
    if (pending.seq <= lastSeq) {
      // The committed seq passed without the matching durable event (protocol
      // §6.4: a missing settlement seq means resync, never "promote" the row).
      this.markResyncRequired(CHAT_RESYNC_REASONS.settlementSeqMissed);
    }
  }

  // -------------------------------------------------------------------------
  // internal: render-row handlers
  // -------------------------------------------------------------------------

  private handleUserMessage(event: RawSessionEvent, seq: number, time: number): void {
    const userText = extractUserText(event.data);
    const truncated = this.itemTruncatedFlag(userText);
    if (isCompactCheckpointMessage(event.data)) {
      const data = asRecord(event.data);
      const source = asRecord((asRecord(data?.message) ?? data)?.source);
      const compactionId = asString(source?.compactionId);
      const info = compactionId === undefined ? undefined : this.compactionSummaries.get(compactionId);
      // An older page may omit compaction/summary but still include the framed checkpoint.
      const openTag = "<compacted-summary>";
      const closeTag = "</compacted-summary>";
      const start = userText.indexOf(openTag);
      const framedSummary = start < 0 ? undefined : userText.slice(start + openTag.length,
        userText.endsWith(closeTag) ? -closeTag.length : undefined);
      const text = info?.text || (framedSummary ?? userText);
      this.upsertItem({
        kind: "notice",
        id: "notice_" + seq,
        seq,
        time,
        text: text === "" ? "Context compacted" : text,
        severity: "info",
        compaction: {
          ...(compactionId === undefined ? {} : { compactionId }),
          ...(info?.recordCount === undefined ? {} : { recordCount: info.recordCount }),
          ...(info?.tokenCount === undefined ? {} : { tokenCount: info.tokenCount }),
          ...(info?.seq === undefined ? {} : { sourceSeq: info.seq }),
        },
        ...(truncated || this.itemTruncatedFlag(text) ? { truncated: true } : {}),
      });
      return;
    }
    // Model-visible injected context (agent instructions, runtime context,
    // skill catalog, time context, session recall, …) is not a chat message
    // (docs/shared/protocol.md §6.2.1 rule 6: never present model context as chat).
    // A replacement node is different: protocol §6.2.1 rule 3 requires it to be
    // inserted after its shadowed range was removed, whatever produced it.
    const replacement = parseSurfaceOp(event.surfaceOp).kind === "replace";
    if (!replacement && !isHumanUserMessage(event.data)) return;
    const text = extractUserText(event.data);
    const attachments = extractUserAttachments(event.data);
    this.upsertItem({
      kind: "user",
      id: "user_" + seq,
      seq,
      time,
      text,
      ...(truncated ? { truncated: true } : {}),
      ...(attachments.length === 0 ? {} : { attachments }),
    });
  }

  private handleAssistantMessage(event: RawSessionEvent, seq: number, time: number): void {
    const text = extractAssistantText(event.data);
    if (text === "") {
      // Reasoning-only / tool-call-only assistant steps carry no displayable
      // text under the P2 chat contract; the tool card comes from `tool/call`.
      // No empty assistant bubble is emitted (raw count may exceed chat rows).
      return;
    }
    const truncated = this.itemTruncatedFlag(text);
    const { turn } = extractTurnCoordinates(event.data);
    this.upsertItem({
      kind: "assistant",
      id: "assistant_" + seq,
      ...(turn !== undefined && { turn }),
      seq,
      time,
      text,
      ...(truncated ? { truncated: true } : {}),
    });
  }

  private handleToolCall(event: RawSessionEvent, seq: number): void {
    const info = extractToolCall(event.data);
    const argsText = info.argsText;
    const truncated = argsText === undefined ? false : this.itemTruncatedFlag(argsText);
    // A page boundary may have delivered the result first: a completed
    // placeholder for this callId is already in the window (A14). Complete it
    // in place instead of adding a second, forever-running card for the same
    // call. `seq` order is preserved either way (the placeholder keeps its own).
    const existingIndex = info.callId === "" ? -1 : this.findToolItemIndex(info.callId);
    if (existingIndex >= 0) {
      // One callId owns exactly one card: fill in what the placeholder could
      // not know and keep its settlement (done/error) and result text.
      const previous = this.state.items[existingIndex] as ChatToolItem;
      const items = this.state.items.slice();
      items[existingIndex] = {
        ...previous,
        ...(previous.toolName === "" && info.toolName !== "" ? { toolName: info.toolName } : {}),
        ...(previous.argsText === undefined && argsText !== undefined && argsText !== "" ? { argsText } : {}),
        ...(truncated || previous.truncated === true ? { truncated: true } : {}),
      };
      this.state = { ...this.state, items };
      return;
    }
    const item: ChatToolItem = {
      kind: "tool",
      id: "tool_" + (info.callId === "" ? seq : info.callId),
      seq,
      callId: info.callId,
      toolName: info.toolName,
      status: "running",
      ...(argsText === undefined || argsText === "" ? {} : { argsText }),
      ...(truncated ? { truncated: true } : {}),
    };
    this.upsertItem(item);
  }

  private handleToolResult(event: RawSessionEvent, seq: number): void {
    const info = extractToolResult(event.data);
    if (info.callId === "") {
      this.upsertItem({
        kind: "tool",
        id: "tool_" + seq,
        seq,
        callId: "",
        toolName: "",
        status: info.isError ? "error" : "done",
        ...(info.resultText === "" ? {} : { resultText: info.resultText }),
        ...(info.view === undefined ? {} : { view: info.view }),
      });
      return;
    }
    const index = this.findToolItemIndex(info.callId);
    const truncated = info.resultText === "" ? false : this.itemTruncatedFlag(info.resultText);
    if (index >= 0) {
      const previous = this.state.items[index] as ChatToolItem;
      const items = this.state.items.slice();
      items[index] = {
        ...previous,
        status: info.isError ? "error" : "done",
        ...(info.resultText === "" ? {} : { resultText: info.resultText }),
        ...(truncated || previous.truncated === true ? { truncated: true } : {}),
        ...(info.view === undefined ? {} : { view: info.view }),
      };
      this.state = { ...this.state, items };
      return;
    }
    // The matching tool/call is outside the loaded window (page boundary):
    // keep the result visible as a placeholder row (never drop a durable event).
    this.upsertItem({
      kind: "tool",
      id: "tool_" + seq,
      seq,
      callId: info.callId,
      toolName: "",
      status: info.isError ? "error" : "done",
      ...(info.resultText === "" ? {} : { resultText: info.resultText }),
      ...(truncated ? { truncated: true } : {}),
      ...(info.view === undefined ? {} : { view: info.view }),
    });
  }

  private handleTurnEnd(event: RawSessionEvent, seq: number, time: number): void {
    const coords = extractTurnCoordinates(event.data);
    const streaming = this.state.streaming;
    if (streaming !== undefined && streaming.pendingSettlement === undefined) {
      // Nothing can settle an attempt after its turn closed; drop a retained
      // row whose step/end never arrived instead of leaving a stuck live row.
      if (coords.turn === undefined || streaming.turn === coords.turn) this.retireStreaming();
    }
    this.currentTurn = null;
    this.currentStep = null;
    const notice = extractTurnEndNotice(event.data);
    if (notice !== undefined) {
      this.upsertItem({
        kind: "notice",
        id: "notice_" + seq,
        seq,
        time,
        text: notice.text,
        severity: notice.severity,
      });
    }
  }

  private handleStepEnd(event: RawSessionEvent): void {
    const coords = extractTurnCoordinates(event.data);
    const streaming = this.state.streaming;
    if (streaming === undefined) {
      this.currentStep = null;
      return;
    }
    const sameStep = coords.turn === streaming.turn && coords.step === streaming.step;
    if (sameStep && streaming.retainedUntilStepEnd === true) {
      // Successful transient row is retired by the owning step/end (§6.4).
      this.retireStreaming();
    } else if (sameStep && streaming.pendingSettlement === undefined) {
      // The attempt never settled before its step ended: the assistant stream
      // and durable stream disagree → rebaseline (§6.4/§6.5).
      this.markResyncRequired(CHAT_RESYNC_REASONS.stepEndedWithoutSettlement);
    }
    this.currentStep = null;
  }

  // -------------------------------------------------------------------------
  // internal: surface replace / compaction
  // -------------------------------------------------------------------------

  /**
   * Apply `surfaceOp.replace` (protocol §6.2.1 rule 3): remove the replaced
   * range before inserting the new node. The authoritative shadowed set is the
   * replacement node's `sourceEventSeqs` (compaction `commitCompactionBody`);
   * the numeric `startSeq..endSeq` span is also honoured for protocol clients
   * that did not track the surface position order.
   */
  private applyReplace(event: RawSessionEvent): Set<number> | undefined {
    const surface = parseSurfaceOp(event.surfaceOp);
    if (surface.kind !== "replace") return undefined;
    const shadowed = new Set<number>(readSourceEventSeqs(event));
    shadowed.add(surface.startSeq);
    shadowed.add(surface.endSeq);
    const min = Math.min(surface.startSeq, surface.endSeq);
    const max = Math.max(surface.startSeq, surface.endSeq);
    const remaining: ChatItem[] = [];
    for (const item of this.state.items) {
      if (shadowed.has(item.seq) || (item.seq >= min && item.seq <= max)) continue;
      remaining.push(item);
    }
    if (remaining.length !== this.state.items.length) {
      this.state = { ...this.state, items: remaining };
    }
    for (const seq of [...this.staged.keys()]) {
      if (shadowed.has(seq) || (seq >= min && seq <= max)) this.staged.delete(seq);
    }
    return shadowed;
  }

  private rememberCompactionSummary(event: RawSessionEvent): void {
    const data = asRecord(event.data);
    if (data === undefined) return;
    const compactionId = asString(data.compactionId);
    if (compactionId === undefined) return;
    const seq = asNonNegativeInt(event.seq);
    this.compactionSummaries.set(compactionId, {
      ...extractCompactionSummary(data),
      ...(seq === undefined ? {} : { seq }),
    });
    this.compactionSummaryOrder.push(compactionId);
    while (this.compactionSummaryOrder.length > MAX_COMPACTION_SUMMARIES) {
      const oldest = this.compactionSummaryOrder.shift();
      if (oldest !== undefined) this.compactionSummaries.delete(oldest);
    }
  }

  private handleCommandRun(event: RawSessionEvent, seq: number, time: number): void {
    const info = extractCommandRun(event.data);
    if (info === undefined) return;
    if (info.name === "permission") {
      this.hideCommand(info.commandId);
      return;
    }
    if (this.findCommandIndex(info.commandId) >= 0) return;
    this.upsertItem({
      kind: "command",
      id: "command_" + info.commandId,
      seq,
      time,
      commandId: info.commandId,
      name: info.name,
      status: "running",
    });
  }

  private handleCommandDone(event: RawSessionEvent, seq: number, time: number): void {
    const info = extractCommandDone(event.data);
    if (info === undefined || this.hiddenCommandIds.has(info.commandId)) return;
    const index = this.findCommandIndex(info.commandId);
    if (index >= 0) {
      const current = this.state.items[index];
      if (current === undefined || current.kind !== "command" || current.status !== "running") return;
      const items = this.state.items.slice();
      items[index] = {
        ...current,
        status: info.kind,
        ...(info.text === undefined ? {} : { text: info.text }),
        ...(info.sourceSeq === undefined ? {} : { sourceSeq: info.sourceSeq }),
      };
      this.state = { ...this.state, items };
      return;
    }
    this.upsertItem({
      kind: "command",
      id: "command_" + info.commandId,
      seq,
      time,
      commandId: info.commandId,
      name: "指令",
      status: info.kind,
      ...(info.text === undefined ? {} : { text: info.text }),
      ...(info.sourceSeq === undefined ? {} : { sourceSeq: info.sourceSeq }),
    });
  }

  private hideCommand(commandId: string): void {
    if (this.hiddenCommandIds.has(commandId)) return;
    this.hiddenCommandIds.add(commandId);
    this.hiddenCommandOrder.push(commandId);
    while (this.hiddenCommandOrder.length > MAX_SETTLEMENTS) {
      const oldest = this.hiddenCommandOrder.shift();
      if (oldest !== undefined) this.hiddenCommandIds.delete(oldest);
    }
  }

  private findCommandIndex(commandId: string): number {
    for (let index = this.state.items.length - 1; index >= 0; index -= 1) {
      const item = this.state.items[index];
      if (item !== undefined && item.kind === "command" && item.commandId === commandId) return index;
    }
    return -1;
  }

  private completeCompactionNotice(event: RawSessionEvent): void {
    const data = asRecord(event.data);
    const compactionId = asString(data?.compactionId);
    const completedCommandId = asString(data?.sourceCommandId);
    if (compactionId === undefined || !completedCommandId || data?.error !== undefined) return;
    const notice = this.state.items.find((item) => item.kind === "notice" && item.compaction?.compactionId === compactionId);
    if (notice?.kind !== "notice" || notice.compaction === undefined) return;
    this.upsertItem({ ...notice, compaction: { ...notice.compaction, completedCommandId } });
  }

  // -------------------------------------------------------------------------
  // internal: state primitives
  // -------------------------------------------------------------------------

  private upsertItem(item: ChatItem): void {
    const items = this.state.items.slice();
    const existing = items.findIndex((candidate) => candidate.seq === item.seq);
    if (existing >= 0) {
      items[existing] = item;
      this.state = { ...this.state, items };
      return;
    }
    let low = 0;
    let high = items.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const pivot = items[middle];
      if (pivot !== undefined && pivot.seq < item.seq) low = middle + 1;
      else high = middle;
    }
    items.splice(low, 0, item);
    this.state = { ...this.state, items };
  }

  private findToolItemIndex(callId: string): number {
    for (let index = this.state.items.length - 1; index >= 0; index -= 1) {
      const item = this.state.items[index];
      if (item !== undefined && item.kind === "tool" && item.callId === callId) return index;
    }
    return -1;
  }

  /** Mark the current event truncated at most once, including bridge suffix hints. */
  private itemTruncatedFlag(text: string): boolean {
    const marked = hasTruncationMarker(text);
    if (marked && !this.truncatedCounted) {
      this.truncatedCounted = true;
      this.state = { ...this.state, truncatedEvents: this.state.truncatedEvents + 1 };
    }
    return marked;
  }

  private beginEvent(frameTruncated: boolean): void {
    this.truncatedCounted = frameTruncated;
    if (!frameTruncated) return;
    this.state = { ...this.state, truncatedEvents: this.state.truncatedEvents + 1 };
  }

  private unknownEventsCounted(): void {
    this.state = { ...this.state, unknownEvents: this.state.unknownEvents + 1 };
  }

  private markSettled(eventType: string, seq: number): void {
    const key = settlementKey(eventType, seq);
    if (this.settledKeys.has(key)) return;
    this.settledKeys.add(key);
    this.settledKeyOrder.push(key);
    while (this.settledKeyOrder.length > MAX_SETTLEMENTS) {
      const oldest = this.settledKeyOrder.shift();
      if (oldest !== undefined) this.settledKeys.delete(oldest);
    }
  }

  private recordEndedAttempt(attemptId: string, revision: number): void {
    void revision;
    if (this.endedAttemptIds.includes(attemptId)) return;
    this.endedAttemptIds.push(attemptId);
    while (this.endedAttemptIds.length > MAX_ENDED_ATTEMPTS) this.endedAttemptIds.shift();
  }

  private retireStreaming(): void {
    this.buffers = createTextBuffers();
    if (this.state.streaming === undefined) return;
    this.state = { ...this.state, streaming: undefined };
  }

  private clearTransientState(): void {
    this.buffers = createTextBuffers();
    this.staged.clear();
    this.state = { ...this.state, streaming: undefined };
  }

  private resetTransientState(): void {
    this.clearTransientState();
    this.assistantRevision = 0;
    this.minAppliedSeq = null;
    this.endedAttemptIds = [];
    this.settledKeys.clear();
    this.settledKeyOrder = [];
    this.compactionSummaries.clear();
    this.compactionSummaryOrder = [];
    this.hiddenCommandIds.clear();
    this.hiddenCommandOrder = [];
    this.currentTurn = null;
    this.currentStep = null;
    this.truncatedCounted = true;
  }

  private emit(): void {
    const state = this.state;
    for (const listener of [...this.listeners]) {
      try {
        listener(state);
      } catch {
        // A listener error must never corrupt reducer state or other listeners.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// module helpers
// ---------------------------------------------------------------------------

/**
 * Read the standing `todos` / `goal` projections (S11) out of a snapshot.
 *
 * Both are opaque upstream values (protocol §5.7 keeps projections untyped for
 * the phone), so this stays defensive: anything that does not look like a list
 * or goal object is reported as `null` instead of being committed to state, so
 * a future upstream shape cannot silently blank the checklist.
 */
function readProgressProjections(projections: Record<string, unknown> | undefined): {
  todos?: TodoItemView[] | null;
  goal?: GoalProgressView | null;
} {
  if (projections === undefined) return {};
  const out: { todos?: TodoItemView[] | null; goal?: GoalProgressView | null } = {};

  const rawTodos = projections["todos"];
  if (rawTodos === undefined) {
    out.todos = null;
  } else if (rawTodos === null) {
    out.todos = [];
  } else {
    const list = Array.isArray(rawTodos) ? rawTodos : asRecord(rawTodos)?.items;
    if (Array.isArray(list)) {
      const items: TodoItemView[] = [];
      for (const entry of list) {
        const record = asRecord(entry);
        const content = record?.content ?? record?.text ?? record?.title;
        if (typeof content !== "string") continue;
        items.push({
          content,
          status: typeof record?.status === "string" ? record.status : "pending",
        });
      }
      out.todos = items;
    } else {
      out.todos = null;
    }
  }

  const rawGoal = projections["goal"];
  if (rawGoal === undefined || rawGoal === null) {
    out.goal = null;
  } else {
    out.goal = parseGoalProjection(rawGoal);
  }

  return out;
}

function settlementKey(eventType: string, seq: number): string {
  return eventType + "#" + String(seq);
}

const SURFACE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "system/message",
  "developer/message",
  "user/message",
  "assistant/message",
  "tool/result",
]);

function isSurfaceEventType(type: string): boolean {
  return SURFACE_EVENT_TYPES.has(type);
}

/** Normalize snapshot/page records to raw durable events, dropping malformed rows. */
function collectRecords(value: unknown): RawSessionEvent[] {
  const records = asArray(value);
  if (records === undefined) return [];
  const events: RawSessionEvent[] = [];
  for (const record of records) {
    const outer = asRecord(record);
    if (outer === undefined) continue;
    const candidate = outer.type === "event" ? asRecord(outer.event) : outer;
    if (candidate === undefined) continue;
    const seq = asNonNegativeInt(candidate.seq);
    const type = asString(candidate.type);
    if (seq === undefined || type === undefined) continue;
    events.push(candidate as RawSessionEvent);
  }
  events.sort((left, right) => (left.seq as number) - (right.seq as number));
  return events;
}
