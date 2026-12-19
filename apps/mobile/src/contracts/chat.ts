/**
 * Chat reduction contract (feature S29 / protocol §6.2.1).
 *
 * The bridge forwards raw durable DSH events; the App reducer owns the
 * message DTO. Requirements covered by tests:
 * - surfaceOp append/replace (compaction) deletes the replaced seq range;
 * - tool/call <-> tool/result pairing by callId, running -> done/error;
 * - unknown event types are preserved as placeholders (or ignored) without
 *   breaking seq continuity;
 * - truncated events keep structure and are marked, never shown as complete;
 * - snapshot re-subscription replaces the window and never duplicates items;
 * - history pagination prepends whole pages without duplicating seqs.
 */
import type {
  AssistantInnerFrame,
  RawSessionEvent,
  SessionPage,
  SessionSnapshot,
} from "@dsh-mobile/protocol";
import type { SessionQueueView } from "../chat/queue.ts";

export type ChatItemKind = "user" | "assistant" | "tool" | "notice" | "unknown" | "deliverable" | "command";

/**
 * One file declared by a durable `deliverables/presented` event (DSH `present`
 * tool, protocol §5.11). The coordinates are the ONLY thing the App may send
 * back to the host; `path` is display context the host resolved itself.
 */
export interface ChatDeliverableView {
  /** Durable seq of the owning `deliverables/presented` event. */
  seq: number;
  /** Index inside that event's `files` array. */
  index: number;
  /** Host-resolved path, shown for context only; never used to build a request. */
  path: string;
  /** Display basename (trailing path segment, both separators honored). */
  name: string;
  /** Lowercased extension without the dot, "" when none. UI hint only. */
  ext: string;
  /** Model-supplied description, when present. */
  description?: string;
}

/**
 * Metadata and opaque durable identity for one user-message attachment.
 * Image bytes are read separately through the optional session/attachment
 * capability; no host path or event-provided URI is used as an image source.
 */
export interface ChatAttachmentView {
  kind: "image" | "file";
  name: string;
  /** Durable host identity (distinct from the temporary upload att_* token). */
  attachmentId?: string;
  mediaType?: string;
  bytes?: number;
  width?: number;
  height?: number;
}

export interface ChatToolItem {
  kind: "tool";
  id: string;
  seq: number;
  callId: string;
  toolName: string;
  status: "running" | "done" | "error";
  argsText?: string;
  resultText?: string;
  truncated?: boolean;
  /** Read-only presentation. Absent means the result text is the whole display. */
  view?: import("../chat/plugin-view.ts").PluginView;
}

export type ChatItem =
  | { kind: "user"; id: string; seq: number; time: number; text: string; truncated?: boolean; attachments?: ChatAttachmentView[] }
  | { kind: "assistant"; id: string; seq: number; time: number; text: string; truncated?: boolean; turn?: number }
  | ChatToolItem
  | { kind: "notice"; id: string; seq: number; time: number; text: string; severity: "info" | "warn"; compaction?: {
      recordCount?: number; tokenCount?: number; sourceSeq?: number; compactionId?: string; completedCommandId?: string;
    }; truncated?: boolean }
  | { kind: "command"; id: string; seq: number; time: number; commandId: string; name: string; status: "running" | "success" | "error"; text?: string; sourceSeq?: number }
  | { kind: "unknown"; id: string; seq: number; time: number; eventType: string }
  | { kind: "deliverable"; id: string; seq: number; time: number; files: ChatDeliverableView[] };

/** Transient assistant stream row (not a durable message until committed). */
export interface StreamingRow {
  attemptId: string;
  startedAfterSeq: number;
  turn: number;
  step: number;
  revision: number;
  /** Dense chunk index of the next expected chunk. */
  nextIndex: number;
  /** Concatenated assistant text accumulated from chunks (best effort). */
  text: string;
  reasoningText?: string;
  /** Committed settlement waiting for its durable event. */
  pendingSettlement?: { eventType: string; seq: number };
  /** True when the durable assistant/message arrived and the row is awaiting step/end. */
  retainedUntilStepEnd?: boolean;
}

/** One todo row from the `todos` session projection (S11). */
export interface TodoItemView {
  content: string;
  status: "pending" | "in_progress" | "completed" | string;
}

/** Goal progress from the `goal` projection, when the host exposes one. */
export interface GoalProgressView {
  objective?: string;
  phase?: string;
  id?: string;
  revision?: number;
  roundsStarted?: number;
  maxGoalRounds?: number;
  blockedReason?: { code: string; message: string };
  activation?: "armed" | "disarmed";
  /** Legacy flat projections have no CAS identity and cannot be managed. */
  readOnly?: boolean;
}

/** Whole-session figures supplied by authoritative DSH projections.
 * Missing fields mean unknown; they must never be guessed from the loaded page.
 */
export interface SessionMetrics {
  turns?: number;
  steps?: number;
  /** Whole-session decode throughput; TTFT is excluded from the denominator. */
  tokensPerSecond?: number;
  /** cacheRead / (uncachedInput + cacheRead + cacheWrite) * 100. */
  cacheHitPercent?: number;
  /** Approximate next-request occupancy, falling back to last measured pressure. */
  contextTokens?: number;
  contextLimit?: number;
  /** All three disjoint prompt-side billing buckets, excluding output. */
  inputTokens?: number;
  outputTokens?: number;
  /** Read-cache tokens only; cache writes are not cache hits. */
  cachedTokens?: number;
  /** Reserved for a provider-reported cost; no price is inferred from token totals. */
  cost?: number;
}

export interface ChatViewState {
  sessionId: string;
  /** Whole-session metrics, null until at least one authoritative figure exists. */
  metrics: SessionMetrics | null;
  /** Unwrapped raw projection values, including timing and context breakdown. */
  projections?: Record<string, unknown>;
  /** Watermark of the last accepted canonical sequenced projection block. */
  projectionAsOfSeq?: number;
  /** Durable chat items ordered by seq ascending (replaced ranges already removed). */
  items: ChatItem[];
  /** reducer's applied seq watermark (null before the first snapshot). */
  lastSeq: number | null;
  /** Snapshot cursor of the current subscription. */
  cursor: number;
  /** Most recent durable turn boundary observed in the loaded transcript. */
  turnBoundary?: { seq: number; running: boolean; reason?: unknown };
  /** Verified durable fork boundary, keyed by the closing assistant event seq. */
  turnForkPoints?: ReadonlyMap<number, import("../chat/transcript.ts").TurnForkPoint>;
  /** Latest native workspace changes announcement for each loaded turn. */
  turnDiffMarkers?: ReadonlyMap<number, import("../chat/transcript.ts").TurnDiffMarker>;
  hasMore: boolean;
  loadingHistory: boolean;
  streaming?: StreamingRow;
  /** Incremented whenever the reducer cannot continue and needs a new snapshot. */
  resyncRequired: number;
  truncatedEvents: number;
  unknownEvents: number;
  lastError?: string;
  /**
   * Standing todo list from the `todos` projection (S11). `null` means the host
   * has no todo projection; an empty array means the list was cleared.
   */
  todos?: TodoItemView[] | null;
  /** Goal progress from the `goal` projection, when available. */
  goal?: GoalProgressView | null;
  /** Goal facts may arrive before the next complete projections poll. */
  goalAsOfSeq?: number;
  /**
   * Pending inbox queue (protocol §5.13), derived from the `inbox` projection on
   * every `applyProjections`/`applySnapshot`.
   *
   * `undefined` means "no projection has been applied yet" and is the only state
   * in which the queue UI may be entirely absent. Once known it is always one of
   * three explicit states — see {@link SessionQueueView}: the point of the union
   * is that an unreadable queue can never be rendered as "0 条排队".
   *
   * It is derived state: nothing in the chat pipeline may invent entries here.
   */
  queue?: SessionQueueView;
}

export interface ChatEventMeta {
  /** Bridge dropped/truncated a long leaf for this event (protocol §6.2). */
  truncated?: boolean;
  /** Original byte size reported by the bridge when truncated. */
  originalBytes?: number;
}

export interface ChatReducer {
  applySnapshot(snapshot: SessionSnapshot, sessionId: string): void;
  /** Replace full authoritative projection values without replaying chat/history. */
  applyProjections(value: Record<string, unknown>): void;
  applyEvent(event: RawSessionEvent, meta?: ChatEventMeta): void;
  applyAssistant(frame: AssistantInnerFrame): void;
  prependHistory(page: SessionPage): void;
  /** Exclusive cursor for the next older page, including an empty opening snapshot. */
  getHistoryBeforeSeq(): number | null;
  markResyncRequired(reason: string): void;
  /** Drop the transient stream after the host accepts `session/stop`. Durable items stay. */
  noteStopAccepted(): void;
  getState(): ChatViewState;
  subscribe(listener: (state: ChatViewState) => void): () => void;
  /** Force a durable assistant settlement (used when a committed seq event is missing → resync). */
  hasSettlement(eventType: string, seq: number): boolean;
}
