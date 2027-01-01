export declare const BOT_CAP_DSH_TIMELINE_READ: "bot/v1/dsh-timeline-read";
export declare const BOT_DSH_TIMELINE_METHOD: "session/timeline/summary";
export declare const BOT_DSH_TIMELINE_LOCATE_METHOD: "session/timeline/locate";
export declare const BOT_DSH_TIMELINE_SCHEMA_VERSION: 1;
export declare const BOT_DSH_TIMELINE_ERROR_CODES: readonly ["capability/unavailable", "permission/denied", "dsh/target-changed", "dsh/host-offline", "dsh/result-unknown", "timeline/truncated", "timeline/not-found"];
export type BotDshTimelineErrorCode = typeof BOT_DSH_TIMELINE_ERROR_CODES[number];
type Id = string;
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
export declare const isDshTimelineStage: (v: unknown) => v is string;
/** Digest advertised by the Timeline capability offer. */
export declare function botDshTimelineScopeDigest(input: {
    readonly leaseId: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly threadId: string;
    readonly hostId: string;
    readonly grantEpoch: number;
    readonly policyRevision: number;
    readonly authEpoch: Readonly<{
        account: number;
        host: number;
        membership: number;
        node: number;
    }>;
}, sha256Hex: (value: string) => string): string;
export declare function botDshTimelineConnectionScopeDigest(authEpoch: unknown, offerScopeDigest: string, sha256Hex: (value: string) => string): string;
export declare function parseDshTimelineSummaryRequest(v: unknown): DshTimelineSummaryRequest | null;
export declare function parseDshTimelineLocateRequest(v: unknown): DshTimelineLocateRequest | null;
export declare function parseDshTimelineLocateReply(v: unknown): DshTimelineLocateReply | null;
export declare function parseDshTimelineSummary(v: unknown): DshTimelineSummary | null;
export declare function parseDshTimelineObservation(v: unknown): DshTimelineObservation | null;
export declare function parseDshEvidenceRecord(v: unknown): DshEvidenceRecord | null;
export declare function parseDshHumanInteraction(v: unknown): DshHumanInteraction | null;
export declare function parseDshTaskFinalization(v: unknown): DshTaskFinalization | null;
export {};
