/** mobile/v1 method args and values (docs/protocol.md §5, §7). */
import type { HostInfo } from "./frames.ts";
import type { Limits } from "./constants.ts";

export interface SessionSummary {
  sessionId: string;
  title?: string;
  running?: boolean;
  blank?: boolean;
  updatedAt?: number;
  parentSessionId?: string;
  origin?: unknown;
  cwd?: string;
  agentAvailable?: boolean;
  projections?: Record<string, unknown>;
}

export interface SessionRecord {
  type: "event";
  event: {
    type: string;
    seq: number;
    time: number;
    data: unknown;
    surfaceOp?: unknown;
    sourceEventSeqs?: number[];
    [key: string]: unknown;
  };
}

export interface SessionPage {
  records: SessionRecord[];
  hasMore: boolean;
}

export interface AssistantStreamBaseline {
  revision: number;
  activeAttempt?: {
    attemptId: string;
    startedAfterSeq: number;
    turn: number;
    step: number;
    nextIndex: number;
    stream: unknown[];
  };
}

export interface SessionSnapshot {
  header?: unknown;
  cursor: number;
  records: SessionRecord[];
  hasMore: boolean;
  projections: Record<string, unknown>;
  assistantStream?: AssistantStreamBaseline;
}

export interface SendContentPart {
  type: "text";
  text: string;
}

export type ProjectionValue =
  | { kind: "sequenced"; asOfSeq: number; values: Record<string, unknown> }
  | { kind: "migration-required"; values: Record<string, unknown> }
  | null;

export type AnswerValue = "allowed-once" | "rejected";

export interface QuestionAnswerItem {
  id: string;
  selected: string[];
  custom?: string;
}

export interface RespondValue {
  submitted: true;
  settleState: "submitted" | "queued" | "settled";
  duplicate?: boolean;
  outcome?: unknown;
}

export interface PendingItemApproval {
  kind: "approval";
  pendingId: string;
  sessionId: string;
  agentId: string;
  toolName: string;
  callId?: string;
  reason?: string;
  displayReason?: string;
  createdAt: number;
  expiresAt?: number;
  answerable: boolean;
}

export interface PendingItemQuestion {
  kind: "question";
  pendingId: string;
  sessionId: string;
  agentId: string;
  callId: string;
  phase: "open" | "continued";
  answerPath: "waterfall" | "answer";
  questions: unknown[];
  createdAt: number;
  expiresAt?: number;
  answerable: boolean;
}

export type PendingItem = PendingItemApproval | PendingItemQuestion;

export interface MethodArgsMap {
  "host/info": Record<string, never>;
  "session/list": Record<string, never>;
  "session/search": { query: string };
  "session/create": { cwd?: string; agentPreset?: string };
  "session/rename": { sessionId: string; title: string };
  "session/fork": { sessionId: string; atSeq?: number; allowMigration?: boolean };
  "session/history": { sessionId: string; throughSeq: number; beforeSeq?: number; maxMessages?: number; turnWindow?: number };
  "session/send": { sessionId: string; requestId: string; mode: "queue" | "steer"; content: SendContentPart[]; clientTimeZone?: string };
  "session/stop": { sessionId: string };
  "session/subscribe": { sessionId: string; assistantStream?: boolean; maxMessages?: number; turnWindow?: number };
  "session/unsubscribe": { subId: string };
  "session/projections": { sessionId: string };
  "pending/list": Record<string, never>;
  "approval/respond": { pendingId: string; value: AnswerValue };
  "question/respond": { pendingId: string; answers: QuestionAnswerItem[] };
}

export interface MethodValueMap {
  "host/info": { host: HostInfo; caps: string[]; limits: Limits; authEpoch: number };
  "session/list": { items: SessionSummary[] };
  "session/search": { items: SessionSummary[]; hasMore: boolean };
  "session/create": { sessionId: string; agentPreset?: string };
  "session/rename": { title: string; seq: number };
  "session/fork": { sessionId: string };
  "session/history": SessionPage;
  "session/send": { accepted: true; duplicate?: boolean };
  "session/stop": { accepted: true };
  "session/subscribe": { subId: string; snapshot: SessionSnapshot };
  "session/unsubscribe": Record<string, never>;
  "session/projections": ProjectionValue;
  "pending/list": { revision: number; items: PendingItem[] };
  "approval/respond": RespondValue;
  "question/respond": RespondValue;
}

export type MobileMethod = keyof MethodArgsMap;
