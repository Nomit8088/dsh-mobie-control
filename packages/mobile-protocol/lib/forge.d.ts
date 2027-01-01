import { type TurnDiffFile, type TurnDiffPatch } from "./turn-diff.ts";
/** Optional capability negotiated only for exclusive host owners when DSH Forge is loaded. */
export declare const CAP_FORGE_REVIEW: "forge/review/v1";
export declare const FORGE_METHODS: readonly ["forge/list", "forge/detail", "forge/diff/files", "forge/diff/patch", "forge/session/bindings", "forge/session/link", "forge/session/unlink"];
export type ForgeMethod = (typeof FORGE_METHODS)[number];
export declare const FORGE_LIMITS: {
    readonly maxUrlChars: 2048;
    readonly maxListItems: 100;
    readonly defaultListItems: 50;
    readonly maxDiffFiles: 500;
    readonly maxPatchLines: 1200;
    readonly maxPatchBytes: number;
    readonly maxDescriptionChars: number;
    readonly maxActivityItems: 100;
    readonly maxChecks: 100;
    readonly maxReviewers: 50;
    readonly maxLabels: 50;
    readonly maxLinkedSessions: 50;
    readonly maxInlineThreadsPerFile: 50;
    readonly maxInlineCommentsPerThread: 30;
    readonly maxHostEntries: 32;
    readonly maxSessionBindings: 200;
};
export type ForgeChangeRequestState = "open" | "closed" | "merged";
export type ForgeChecksRollup = "none" | "pending" | "success" | "failure";
export type ForgeCheckState = "pending" | "success" | "failure" | "neutral" | "skipped" | "cancelled";
export type ForgeMergeability = "mergeable" | "conflicting" | "unknown";
export type ForgeReviewDecision = "approved" | "changes-requested" | "review-required" | "none";
export type ForgeReviewVerdict = "approved" | "changes-requested" | "commented" | "dismissed";
export type ForgeListFilter = "all" | "mergeable" | "authored" | "involved";
export type ForgeCategory = "mergeable" | "authored" | "involved";
export type ForgeBindingOrigin = "created" | "referenced" | "discovered" | "tracked";
export type ForgeDiffFileStatus = "added" | "deleted" | "modified" | "renamed";
export type ForgeHostReadinessState = "ready" | "unauthenticated" | "tool-missing" | "unavailable";
/**
 * Canonical cross-platform, multi-host, cross-repository identity for a PR/MR.
 * Prevents collisions across platforms or repos sharing the same request number (e.g. GitHub #86 vs GitLab !86).
 */
export interface ForgeChangeRequestKey {
    forge: string;
    host: string;
    repository: string;
    number: number;
    url: string;
}
export interface ForgeHostStatus {
    forge: string;
    host: string;
    label?: string;
    state: ForgeHostReadinessState;
    message?: string;
}
export interface ForgeChangeRequestSummary {
    key: ForgeChangeRequestKey;
    shortRepo: string;
    prefix: "#" | "!";
    title: string;
    state: ForgeChangeRequestState;
    draft: boolean;
    author: string | null;
    headBranch?: string;
    baseBranch?: string;
    headSha: string;
    checksRollup: ForgeChecksRollup;
    reviewDecision: ForgeReviewDecision;
    mergeability: ForgeMergeability;
    mergeReady?: boolean;
    additions?: number;
    deletions?: number;
    approvalsApproved?: number;
    approvalsTotal?: number;
    commentsCount?: number;
    unresolvedThreads?: number;
    categories: ForgeCategory[];
    linkedSessionIds: string[];
    updatedAt: string;
    createdAt?: string;
}
export interface ForgeListCounts {
    all: number;
    mergeable: number;
    authored: number;
    involved: number;
}
export interface ForgeListArgs {
    filter?: ForgeListFilter;
    refresh?: boolean;
    limit?: number;
}
export interface ForgeListValue {
    items: ForgeChangeRequestSummary[];
    counts: ForgeListCounts;
    hosts: ForgeHostStatus[];
    fetchedAt: number;
    partial?: boolean;
}
export interface ForgeCheckItem {
    name: string;
    state: ForgeCheckState;
    workflow?: string | null;
    url?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
}
export interface ForgeReviewerItem {
    kind: "user" | "bot" | "team";
    login: string;
    requested: boolean;
    codeOwner: boolean;
    verdict: ForgeReviewVerdict | null;
}
export interface ForgeLabelItem {
    name: string;
    color: string | null;
}
export type ForgeActivityItem = {
    kind: "comment";
    at: string;
    actor: string | null;
    body: string;
    url?: string | null;
} | {
    kind: "review";
    at: string;
    actor: string | null;
    verdict: ForgeReviewVerdict;
    body: string;
    comments: number;
    url?: string | null;
} | {
    kind: "commit";
    at: string;
    actor: string | null;
    sha: string;
    title: string;
} | {
    kind: "event";
    at: string;
    actor: string | null;
    summary: string;
};
export interface ForgeLinkedSession {
    sessionId: string;
    title?: string;
    workspaceId?: string;
    workspaceTitle?: string;
    updatedAt?: number;
    origin: ForgeBindingOrigin;
}
export interface ForgeDetailArgs {
    url: string;
    refresh?: boolean;
}
export interface ForgeChangeRequestDetail {
    key: ForgeChangeRequestKey;
    shortRepo: string;
    prefix: "#" | "!";
    title: string;
    state: ForgeChangeRequestState;
    draft: boolean;
    author: string | null;
    headBranch: string;
    baseBranch: string;
    headSha: string;
    baseSha?: string;
    additions: number;
    deletions: number;
    mergeability: ForgeMergeability;
    mergeReady: boolean;
    reviewDecision: ForgeReviewDecision;
    checksRollup: ForgeChecksRollup;
    checks: ForgeCheckItem[];
    checksTruncated?: boolean;
    reviewers: ForgeReviewerItem[];
    reviewersTruncated?: boolean;
    unresolvedThreads: number;
    description: string;
    descriptionTruncated?: boolean;
    labels: ForgeLabelItem[];
    activity: ForgeActivityItem[];
    activityTruncated?: boolean;
    linkedSessions: ForgeLinkedSession[];
    updatedAt: string;
    createdAt?: string;
    closedAt?: string | null;
    fetchedAt: number;
}
export interface ForgeDiffFilesArgs {
    url: string;
    headSha?: string;
}
export interface ForgeDiffFileEntry extends TurnDiffFile {
    status: ForgeDiffFileStatus;
    oldPath?: string;
    isTest?: boolean;
    threadCount?: number;
}
export interface ForgeDiffFilesValue {
    key: ForgeChangeRequestKey;
    headSha: string;
    files: ForgeDiffFileEntry[];
    total: number;
    added: number;
    deleted: number;
    limited: boolean;
}
export interface ForgeDiffPatchArgs {
    url: string;
    path: string;
    headSha?: string;
}
export interface ForgeInlineComment {
    author: string | null;
    body: string;
    createdAt: string;
    pending?: boolean;
}
export interface ForgeInlineThread {
    side: "L" | "R";
    line: number | null;
    resolved: boolean;
    comments: ForgeInlineComment[];
}
export interface ForgeDiffPatchValue {
    headSha: string;
    path: string;
    patch: TurnDiffPatch;
    threads?: ForgeInlineThread[];
}
export interface ForgeSessionBindingItem {
    key: ForgeChangeRequestKey;
    shortRepo: string;
    prefix: "#" | "!";
    origin: ForgeBindingOrigin;
    title?: string;
    state?: ForgeChangeRequestState;
    draft?: boolean;
    checksRollup?: ForgeChecksRollup;
    reviewDecision?: ForgeReviewDecision;
    mergeability?: ForgeMergeability;
    mergeReady?: boolean;
    updatedAt?: string;
}
export interface ForgeSessionBindingsArgs {
    sessionId?: string;
}
export interface ForgeSessionBindingsEntry {
    sessionId: string;
    items: ForgeSessionBindingItem[];
}
export interface ForgeSessionBindingsValue {
    sessions: ForgeSessionBindingsEntry[];
}
export interface ForgeSessionLinkArgs {
    sessionId: string;
    url: string;
}
export interface ForgeSessionLinkValue {
    sessionId: string;
    key: ForgeChangeRequestKey;
    origin: ForgeBindingOrigin;
    linkedSessions: ForgeLinkedSession[];
}
export interface ForgeSessionUnlinkArgs {
    sessionId: string;
    url: string;
}
export interface ForgeSessionUnlinkValue {
    sessionId: string;
    key: ForgeChangeRequestKey;
    linkedSessions: ForgeLinkedSession[];
}
export interface ForgeMethodArgsMap {
    "forge/list": ForgeListArgs;
    "forge/detail": ForgeDetailArgs;
    "forge/diff/files": ForgeDiffFilesArgs;
    "forge/diff/patch": ForgeDiffPatchArgs;
    "forge/session/bindings": ForgeSessionBindingsArgs;
    "forge/session/link": ForgeSessionLinkArgs;
    "forge/session/unlink": ForgeSessionUnlinkArgs;
}
export interface ForgeMethodValueMap {
    "forge/list": ForgeListValue;
    "forge/detail": ForgeChangeRequestDetail;
    "forge/diff/files": ForgeDiffFilesValue;
    "forge/diff/patch": ForgeDiffPatchValue;
    "forge/session/bindings": ForgeSessionBindingsValue;
    "forge/session/link": ForgeSessionLinkValue;
    "forge/session/unlink": ForgeSessionUnlinkValue;
}
export declare function isForgeMethod(method: string): method is ForgeMethod;
/** Validate an http(s) change-request URL without control chars or inline credentials. */
export declare function isForgeChangeRequestUrl(input: unknown): input is string;
/**
 * Deterministic cross-platform canonical identity `<forge>:<host>/<repository>#<number>` in lowercase.
 * Two requests with the same number on different platforms, hosts, or repositories never collide.
 */
export declare function forgeChangeRequestCanonicalId(key: Pick<ForgeChangeRequestKey, "forge" | "host" | "repository" | "number">): string;
export declare function forgePrefixForFamily(forge: string): "#" | "!";
export declare function forgeShortRepoName(repository: string): string;
export declare function parseForgeChangeRequestKey(input: unknown, errorCode?: "protocol/args-invalid" | "protocol/bad-frame"): ForgeChangeRequestKey;
export declare function parseForgeListArgs(input: unknown): ForgeListArgs;
export declare function parseForgeDetailArgs(input: unknown): ForgeDetailArgs;
export declare function parseForgeDiffFilesArgs(input: unknown): ForgeDiffFilesArgs;
export declare function parseForgeDiffPatchArgs(input: unknown): ForgeDiffPatchArgs;
export declare function parseForgeSessionBindingsArgs(input: unknown): ForgeSessionBindingsArgs;
export declare function parseForgeSessionLinkArgs(input: unknown): ForgeSessionLinkArgs;
export declare function parseForgeListValue(input: unknown): ForgeListValue;
export declare function parseForgeDetailValue(input: unknown): ForgeChangeRequestDetail;
export declare function parseForgeDiffFilesValue(input: unknown): ForgeDiffFilesValue;
export declare function parseForgeDiffPatchValue(input: unknown): ForgeDiffPatchValue;
export declare function parseForgeSessionBindingsValue(input: unknown): ForgeSessionBindingsValue;
export declare function parseForgeSessionLinkValue(input: unknown): ForgeSessionLinkValue;
export declare function parseForgeSessionUnlinkValue(input: unknown): ForgeSessionUnlinkValue;
