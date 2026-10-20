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

export type ChatItemKind = "user" | "assistant" | "tool" | "notice" | "unknown";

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
}

export type ChatItem =
  | { kind: "user"; id: string; seq: number; time: number; text: string; truncated?: boolean }
  | { kind: "assistant"; id: string; seq: number; time: number; text: string; truncated?: boolean }
  | ChatToolItem
  | { kind: "notice"; id: string; seq: number; time: number; text: string; severity: "info" | "warn" }
  | { kind: "unknown"; id: string; seq: number; time: number; eventType: string };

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
}

export interface ChatViewState {
  sessionId: string;
  /** Durable chat items ordered by seq ascending (replaced ranges already removed). */
  items: ChatItem[];
  /** reducer's applied seq watermark (null before the first snapshot). */
  lastSeq: number | null;
  /** Snapshot cursor of the current subscription. */
  cursor: number;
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
}

export interface ChatEventMeta {
  /** Bridge dropped/truncated a long leaf for this event (protocol §6.2). */
  truncated?: boolean;
  /** Original byte size reported by the bridge when truncated. */
  originalBytes?: number;
}

export interface ChatReducer {
  applySnapshot(snapshot: SessionSnapshot, sessionId: string): void;
  applyEvent(event: RawSessionEvent, meta?: ChatEventMeta): void;
  applyAssistant(frame: AssistantInnerFrame): void;
  prependHistory(page: SessionPage): void;
  markResyncRequired(reason: string): void;
  getState(): ChatViewState;
  subscribe(listener: (state: ChatViewState) => void): () => void;
  /** Force a durable assistant settlement (used when a committed seq event is missing → resync). */
  hasSettlement(eventType: string, seq: number): boolean;
}
