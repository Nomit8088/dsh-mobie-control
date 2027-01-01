import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";
import { platformCanonicalJson } from "./platform-sign.ts";

export const BOT_CAP_DSH_TIMELINE_READ = "bot/v1/dsh-timeline-read" as const;
export const BOT_DSH_TIMELINE_METHOD = "session/timeline/summary" as const;
export const BOT_DSH_TIMELINE_LOCATE_METHOD = "session/timeline/locate" as const;
export const BOT_DSH_TIMELINE_SCHEMA_VERSION = 1 as const;
export const BOT_DSH_TIMELINE_ERROR_CODES = [
  "capability/unavailable", "permission/denied", "dsh/target-changed", "dsh/host-offline",
  "dsh/result-unknown", "timeline/truncated", "timeline/not-found",
] as const;
export type BotDshTimelineErrorCode = typeof BOT_DSH_TIMELINE_ERROR_CODES[number];

type Id = string;
const id = (v: unknown): v is Id => typeof v === "string" && /^[\w.:@+-]{1,256}$/u.test(v);
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const positive = (v: unknown): v is number => platformInteger(v) && (v as number) > 0;
const nonNegative = (v: unknown): v is number => platformInteger(v) && (v as number) >= 0;
const text = (max: number) => (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/\0/u.test(v);
const choice = (...values: string[]) => (v: unknown): v is string => typeof v === "string" && values.includes(v);
const arrayOf = (check: (v: unknown) => boolean, max = 256) => (v: unknown): v is unknown[] => Array.isArray(v) && v.length <= max && v.every(check);
const freshness = choice("fresh", "stale", "unknown", "revoked");

export interface DshTimelineBinding {
  readonly accountId: Id;
  readonly nodeId: Id;
  readonly botId: Id;
  readonly spaceId: Id;
  readonly threadId: Id;
  readonly hostId: Id;
  readonly workspaceId: Id;
  readonly sessionId: Id;
  readonly treeId: Id;
  readonly grantEpoch: number;
  readonly policyRevision: number;
  readonly bindingRevision: number;
  /** When present, require a successful timeline_tasks write in the original dispatch turn. */
  readonly requestId?: Id;
}

export interface DshTimelineEvidence {
  readonly requestId: Id;
  readonly runId: string;
  readonly revision: number;
  readonly stage?: string;
  /** This turn completed the checklist. A finished turn alone is insufficient. */
  readonly completed: boolean;
}

export interface DshTimelineSummary {
  readonly schemaVersion: 1;
  readonly taskId: Id;
  readonly attemptId: Id;
  readonly sessionId: Id;
  readonly treeId: Id;
  readonly title: string;
  readonly status: "pending" | "active" | "paused" | "blocked" | "done" | "unknown";
  readonly completedUnits: number;
  readonly totalUnits: number;
  /** Integer basis points from 0 to 10000. This avoids floating-point wire ambiguity. */
  readonly weightedProgress?: number;
  readonly activeItems: readonly Id[];
  readonly pendingItems: readonly Id[];
  readonly pausedItems: readonly Id[];
  readonly blockedItems: readonly Id[];
  readonly recentResults: readonly string[];
  readonly observedAt: number;
  readonly evidence?: DshTimelineEvidence;
  readonly snapshotDigest?: string;
  readonly freshness: "fresh" | "stale" | "unknown" | "revoked";
  readonly truncated: boolean;
}

export interface DshTimelineObservation {
  readonly taskId: Id;
  readonly attemptId: Id;
  readonly sourceRef: string;
  readonly summary: DshTimelineSummary;
  readonly observedAt: number;
  readonly freshness: "fresh" | "stale" | "unknown" | "revoked";
  readonly snapshotDigest?: string;
  readonly truncated: boolean;
  readonly error?: BotDshTimelineErrorCode;
}

export type DshEvidenceKind = "delivery" | "execution" | "timeline" | "approval" | "artifact" | "finalization";
export interface DshEvidenceRecord {
  readonly evidenceId: Id;
  readonly taskId: Id;
  readonly attemptId: Id;
  readonly kind: DshEvidenceKind;
  readonly authority: "bot-runtime" | "bridge" | "dsh" | "user" | "gateway";
  readonly sourceRef: string;
  readonly payloadDigest: string;
  readonly observedAt: number;
}

export type DshHumanInteractionKind = "approval" | "question" | "target-selection" | "conflict";
export interface DshHumanInteraction {
  readonly interactionId: Id;
  readonly taskId: Id;
  readonly attemptId: Id;
  readonly kind: DshHumanInteractionKind;
  readonly expectedRevision: number;
  readonly expiresAt: number;
  readonly status: "pending" | "resolved" | "expired" | "revoked";
  readonly workbenchRef?: string;
}

export interface DshTaskFinalization {
  readonly taskId: Id;
  readonly finalizationEvidenceRef: Id;
  readonly status: "completed" | "failed" | "cancelled" | "unknown" | "review-required";
  readonly finalizedAt: number;
}

export interface DshTimelineSummaryRequest {
  readonly schemaVersion: 1;
  readonly taskId: Id;
  readonly attemptId: Id;
  readonly sourceRef: string;
  readonly binding: DshTimelineBinding;
}

export type DshTimelineLocateBinding = Omit<DshTimelineBinding, "treeId">;

export interface DshTimelineLocateRequest {
  readonly schemaVersion: 1;
  readonly binding: DshTimelineLocateBinding;
}

export interface DshTimelineLocateReply {
  readonly schemaVersion: 1;
  readonly sessionId: Id;
  readonly activeTreeId: Id | null;
  readonly treeIds: readonly Id[];
  readonly evidence?: DshTimelineEvidence;
}

const bindingFields = (v: unknown) => ({
  accountId: id, nodeId: id, botId: id, spaceId: id, threadId: id, hostId: id,
  workspaceId: id, sessionId: id, grantEpoch: positive,
  policyRevision: positive, bindingRevision: positive,
  ...(typeof v === "object" && v !== null && Object.hasOwn(v, "requestId") ? { requestId: id } : {}),
});

const locateBinding = (v: unknown) => platformExact(v, bindingFields(v));
const binding = (v: unknown) => platformExact(v, { ...bindingFields(v), treeId: id });
export const isDshTimelineStage = (v: unknown): v is string => typeof v === "string" && v.length <= 120
  && !!v.trim() && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(v);
const evidence = (v: unknown) => platformExact(v, {
  requestId: id, runId: digest, revision: positive, completed: x => typeof x === "boolean",
  ...(typeof v === "object" && v !== null && Object.hasOwn(v, "stage") ? { stage: isDshTimelineStage } : {}),
});

/** Digest advertised by the Timeline capability offer. */
export function botDshTimelineScopeDigest(input: {
  readonly leaseId: string; readonly accountId: string; readonly nodeId: string; readonly botId: string;
  readonly spaceId: string; readonly threadId: string; readonly hostId: string; readonly grantEpoch: number;
  readonly policyRevision: number; readonly authEpoch: Readonly<{ account: number; host: number; membership: number; node: number }>;
}, sha256Hex: (value: string) => string): string {
  return sha256Hex(platformCanonicalJson([
    "bot-dsh-timeline/v1", input.leaseId, input.accountId, input.nodeId, input.botId, input.spaceId,
    input.threadId, input.hostId, input.grantEpoch, input.policyRevision, input.authEpoch,
  ]));
}

export function botDshTimelineConnectionScopeDigest(authEpoch: unknown, offerScopeDigest: string, sha256Hex: (value: string) => string): string {
  return sha256Hex(platformCanonicalJson(["bot-dsh-timeline-connection/v1", authEpoch, offerScopeDigest]));
}
const summary = (v: unknown) => platformExact(v, {
  schemaVersion: x => x === 1, taskId: id, attemptId: id, sessionId: id, treeId: id, title: text(256),
  status: choice("pending", "active", "paused", "blocked", "done", "unknown"),
  completedUnits: nonNegative, totalUnits: nonNegative,
  ...(typeof v === "object" && v !== null && Object.hasOwn(v, "weightedProgress")
    ? { weightedProgress: x => platformInteger(x) && (x as number) <= 10_000 } : {}),
  activeItems: arrayOf(id), pendingItems: arrayOf(id), pausedItems: arrayOf(id), blockedItems: arrayOf(id),
  recentResults: arrayOf(text(600), 32), observedAt: positive,
  ...(typeof v === "object" && v !== null && Object.hasOwn(v, "evidence") ? { evidence } : {}),
  ...(typeof v === "object" && v !== null && Object.hasOwn(v, "snapshotDigest") ? { snapshotDigest: digest } : {}),
  freshness, truncated: x => typeof x === "boolean",
});

export function parseDshTimelineSummaryRequest(v: unknown): DshTimelineSummaryRequest | null {
  return platformParseData<DshTimelineSummaryRequest>(v, value => platformExact(value, {
    schemaVersion: x => x === 1, taskId: id, attemptId: id, sourceRef: text(512), binding,
  }));
}
export function parseDshTimelineLocateRequest(v: unknown): DshTimelineLocateRequest | null {
  return platformParseData<DshTimelineLocateRequest>(v, value => platformExact(value, {
    schemaVersion: x => x === 1, binding: locateBinding,
  }));
}
export function parseDshTimelineLocateReply(v: unknown): DshTimelineLocateReply | null {
  const parsed = platformParseData<DshTimelineLocateReply>(v, value => platformExact(value, {
    schemaVersion: x => x === 1,
    sessionId: id,
    activeTreeId: x => x === null || id(x),
    treeIds: arrayOf(id, 128),
    ...(typeof value === "object" && value !== null && Object.hasOwn(value, "evidence") ? { evidence } : {}),
  }));
  if (!parsed) return null;
  if (new Set(parsed.treeIds).size !== parsed.treeIds.length) return null;
  if (parsed.activeTreeId !== null && !parsed.treeIds.includes(parsed.activeTreeId)) return null;
  return parsed;
}
export function parseDshTimelineSummary(v: unknown): DshTimelineSummary | null {
  const parsed = platformParseData<DshTimelineSummary>(v, summary);
  if (!parsed) return null;
  if (parsed.truncated && (parsed.snapshotDigest !== undefined || parsed.weightedProgress !== undefined)) return null;
  return parsed;
}
export function parseDshTimelineObservation(v: unknown): DshTimelineObservation | null {
  const parsed = platformParseData<DshTimelineObservation>(v, value => platformExact(value, {
    taskId: id, attemptId: id, sourceRef: text(512), summary, observedAt: positive, freshness,
    ...(typeof value === "object" && value !== null && Object.hasOwn(value, "snapshotDigest") ? { snapshotDigest: digest } : {}),
    truncated: x => typeof x === "boolean",
    ...(typeof value === "object" && value !== null && Object.hasOwn(value, "error") ? { error: choice(...BOT_DSH_TIMELINE_ERROR_CODES) } : {}),
  }));
  if (!parsed || parsed.summary.taskId !== parsed.taskId || parsed.summary.attemptId !== parsed.attemptId) return null;
  return parsed;
}
export function parseDshEvidenceRecord(v: unknown): DshEvidenceRecord | null {
  return platformParseData<DshEvidenceRecord>(v, value => platformExact(value, {
    evidenceId: id, taskId: id, attemptId: id, kind: choice("delivery", "execution", "timeline", "approval", "artifact", "finalization"),
    authority: choice("bot-runtime", "bridge", "dsh", "user", "gateway"), sourceRef: text(512), payloadDigest: digest, observedAt: positive,
  }));
}
export function parseDshHumanInteraction(v: unknown): DshHumanInteraction | null {
  return platformParseData<DshHumanInteraction>(v, value => platformExact(value, {
    interactionId: id, taskId: id, attemptId: id, kind: choice("approval", "question", "target-selection", "conflict"),
    expectedRevision: nonNegative, expiresAt: positive, status: choice("pending", "resolved", "expired", "revoked"),
    ...(typeof value === "object" && value !== null && Object.hasOwn(value, "workbenchRef") ? { workbenchRef: text(512) } : {}),
  }));
}
export function parseDshTaskFinalization(v: unknown): DshTaskFinalization | null {
  return platformParseData<DshTaskFinalization>(v, value => platformExact(value, {
    taskId: id, finalizationEvidenceRef: id, status: choice("completed", "failed", "cancelled", "unknown", "review-required"), finalizedAt: positive,
  }));
}
