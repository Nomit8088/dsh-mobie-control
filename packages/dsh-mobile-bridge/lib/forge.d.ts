/**
 * DSH Forge host adapter (CET-086 Phase 1).
 *
 * Lazily probes `ctx.forge` and `ctx.forgeSession` from Cordis without adding
 * them to `export const inject`, so DSH instances without `forge-bundle` load
 * normally. Strictly gated on exclusive host owner at the Bridge RPC boundary.
 */
import { type ForgeBindingOrigin, type ForgeChangeRequestDetail, type ForgeChangeRequestState, type ForgeCheckState, type ForgeChecksRollup, type ForgeDetailArgs, type ForgeDiffFileStatus, type ForgeDiffFilesArgs, type ForgeDiffFilesValue, type ForgeDiffPatchArgs, type ForgeDiffPatchValue, type ForgeListArgs, type ForgeListValue, type ForgeMergeability, type ForgeReviewDecision, type ForgeReviewVerdict, type ForgeSessionBindingsArgs, type ForgeSessionBindingsValue, type ForgeSessionLinkArgs, type ForgeSessionLinkValue, type ForgeSessionUnlinkArgs, type ForgeSessionUnlinkValue, type SessionSummary, type TurnDiffHunk } from "@dsh-mobile/protocol";
import type { SessionControllerLike } from "./sessions.ts";
export interface HostForgeRepository {
    readonly forge: string;
    readonly host: string;
    readonly owner: string;
    readonly name: string;
}
export interface HostChangeRequestRef {
    readonly repository: HostForgeRepository;
    readonly number: number;
}
export interface HostForgeFailure {
    readonly code: "not-found" | "unauthenticated" | "too-large" | "stale" | "rate-limited" | "unsupported" | "tool-missing" | "unavailable";
    readonly message: string;
}
export interface HostForgeViewerSource {
    readonly forge: string;
    readonly hosts: readonly string[];
    readonly filters: ReadonlySet<"review-requested" | "authored" | "involved">;
    readonly maxItems: number;
}
export interface HostForgeCommentAuthor {
    readonly login: string;
    readonly avatarUrl?: string | null;
    readonly bot?: boolean;
}
export interface HostChangeRequestSummary {
    readonly ref: HostChangeRequestRef;
    readonly state: ForgeChangeRequestState;
    readonly url: string;
    readonly title: string;
    readonly draft: boolean;
    readonly author: HostForgeCommentAuthor | null;
    readonly headSha: string;
    readonly checksRollup: ForgeChecksRollup;
    readonly reviewDecision: ForgeReviewDecision;
    readonly viewerReview?: {
        readonly verdict: ForgeReviewVerdict;
        readonly reviewedSha: string | null;
    } | null;
    readonly viewerRequest?: {
        readonly team: string | null;
    } | null;
    readonly updatedAt: string;
    readonly createdAt?: string;
}
export interface HostForgeViewerList {
    readonly viewer: string;
    readonly items: readonly HostChangeRequestSummary[];
    readonly total: number;
}
export interface HostChangeRequestCheck {
    readonly name: string;
    readonly state: ForgeCheckState;
    readonly url: string | null;
    readonly workflow: string | null;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
}
export interface HostChangeRequestReviewer {
    readonly kind: "user" | "bot" | "team";
    readonly login: string;
    readonly avatarUrl?: string | null;
    readonly requested: boolean;
    readonly codeOwner: boolean;
    readonly verdict: ForgeReviewVerdict | null;
    readonly reviewedSha?: string | null;
}
export interface HostChangeRequestSnapshot {
    readonly ref: HostChangeRequestRef;
    readonly url: string;
    readonly title: string;
    readonly state: ForgeChangeRequestState;
    readonly draft: boolean;
    readonly author: string | null;
    readonly headBranch: string;
    readonly headSha: string;
    readonly baseBranch: string;
    readonly baseSha?: string;
    readonly additions: number;
    readonly deletions: number;
    readonly mergeability: ForgeMergeability;
    readonly mergeReady: boolean;
    readonly reviewDecision: ForgeReviewDecision;
    readonly reviewers: readonly HostChangeRequestReviewer[];
    readonly reviewersTruncated?: boolean;
    readonly checks: readonly HostChangeRequestCheck[];
    readonly checksRollup: ForgeChecksRollup;
    readonly checksTruncated?: boolean;
    readonly unresolvedThreads: number;
    readonly updatedAt: string;
    readonly closedAt?: string | null;
}
export interface HostChangeRequestUpdate {
    readonly key: string;
    readonly fetchedAt: number;
    readonly snapshot?: HostChangeRequestSnapshot;
    readonly failure?: HostForgeFailure;
}
export interface HostChangeRequestDescription {
    readonly body: string;
    readonly labels: readonly {
        readonly name: string;
        readonly color: string | null;
    }[];
    readonly labelsTruncated?: boolean;
    readonly createdAt?: string;
}
export type HostChangeRequestActivityItem = {
    readonly kind: "comment";
    readonly at: string;
    readonly actor: HostForgeCommentAuthor | null;
    readonly body: string;
    readonly url: string | null;
} | {
    readonly kind: "review";
    readonly at: string;
    readonly actor: HostForgeCommentAuthor | null;
    readonly verdict: ForgeReviewVerdict;
    readonly body: string;
    readonly comments: number;
    readonly url: string | null;
} | {
    readonly kind: "commit";
    readonly at: string;
    readonly actor: HostForgeCommentAuthor | null;
    readonly sha: string;
    readonly title: string;
} | {
    readonly kind: "merged" | "closed" | "reopened" | "ready-for-review" | "converted-to-draft" | "force-pushed" | "auto-merge-enabled" | "auto-merge-disabled";
    readonly at: string;
    readonly actor: HostForgeCommentAuthor | null;
} | {
    readonly kind: "review-requested";
    readonly at: string;
    readonly actor: HostForgeCommentAuthor | null;
    readonly reviewer: string | null;
} | {
    readonly kind: "renamed";
    readonly at: string;
    readonly actor: HostForgeCommentAuthor | null;
    readonly from: string;
    readonly to: string;
} | {
    readonly kind: "other";
    readonly at: string;
    readonly actor: HostForgeCommentAuthor | null;
    readonly text: string;
};
export interface HostChangeRequestActivity {
    readonly items: readonly HostChangeRequestActivityItem[];
    readonly truncated?: boolean;
}
export interface HostForgeReviewThread {
    readonly path: string;
    readonly side: "L" | "R";
    readonly subject: "line" | "file";
    readonly current: {
        readonly startLine: number;
        readonly endLine: number;
    } | null;
    readonly original: {
        readonly startLine: number;
        readonly endLine: number;
    } | null;
    readonly resolved: boolean;
    readonly comments: readonly {
        readonly author: HostForgeCommentAuthor | null;
        readonly body: string;
        readonly createdAt: string;
        readonly pending?: boolean;
    }[];
}
export interface HostForgeReviewData {
    readonly headSha: string;
    readonly threads: readonly HostForgeReviewThread[];
    readonly truncated?: boolean;
}
export interface HostForgeServiceLike {
    readonly viewer: {
        sources(): readonly HostForgeViewerSource[];
        list(forge: string, query: {
            host: string;
            filter: "review-requested" | "authored" | "involved";
            repository: null;
            limit: number;
            state: ForgeChangeRequestState;
            order: "updated" | "newest" | "oldest";
            author: null;
        }, signal: AbortSignal): Promise<HostForgeViewerList | HostForgeFailure>;
    };
    readonly status: {
        latest?(ref: HostChangeRequestRef): HostChangeRequestUpdate | undefined;
        fetchChecks?(ref: HostChangeRequestRef, signal: AbortSignal): Promise<HostChangeRequestSnapshot | HostForgeFailure>;
    };
    readonly code: {
        diff(ref: HostChangeRequestRef, headSha: string, signal: AbortSignal): Promise<string | HostForgeFailure>;
    };
    readonly discussion?: {
        readDescription?(ref: HostChangeRequestRef, signal: AbortSignal): Promise<HostChangeRequestDescription | HostForgeFailure>;
        readActivity?(ref: HostChangeRequestRef, signal: AbortSignal): Promise<HostChangeRequestActivity | HostForgeFailure>;
    };
    readonly review?: {
        read?(ref: HostChangeRequestRef, headSha: string, signal: AbortSignal): Promise<HostForgeReviewData | HostForgeFailure>;
    };
    describe?(forge: string): {
        readonly forge: string;
        readonly label: string;
    } | undefined;
    changeRequestFromUrl(url: string): HostChangeRequestRef | undefined;
    changeRequestUrl(ref: HostChangeRequestRef): string;
}
export interface HostSessionBindingState {
    readonly url: string;
    readonly origin: ForgeBindingOrigin;
    readonly dismissed: boolean;
}
export interface HostSessionChangeRequest {
    readonly url: string;
    readonly origin: ForgeBindingOrigin;
    readonly ref: HostChangeRequestRef | null;
    readonly update: HostChangeRequestUpdate | null;
}
export interface HostForgeSessionServiceLike {
    changeRequests(session: object): readonly HostSessionChangeRequest[];
    track(session: object, url: string): void;
    dismiss(session: object, url: string): void;
}
export interface ForgeBridgeDeps {
    getService: (name: string) => unknown;
    controller: Pick<SessionControllerLike, "resolveAgent" | "projections">;
    listOwnerSessions: (signal: AbortSignal) => Promise<readonly SessionSummary[]>;
    workspaceTitle?: (workspaceId: string) => string | undefined;
    maxFrameBytes?: number;
    now?: () => number;
}
interface ParsedUnifiedFile {
    path: string;
    oldPath?: string;
    status: ForgeDiffFileStatus;
    added: number;
    deleted: number;
    binary: boolean;
    isTest: boolean;
    hunks: TurnDiffHunk[];
    oversizedLines: boolean;
}
export declare function parseUnifiedDiffFiles(diffText: string): ParsedUnifiedFile[];
export declare class ForgeBridgeService {
    private readonly deps;
    private readonly diffCache;
    private readonly summaryCache;
    constructor(deps: ForgeBridgeDeps);
    private now;
    private maxBytes;
    private resolveForge;
    private resolveForgeSession;
    private resolveSessionsStore;
    private resolveSessionProjections;
    /** Lazily reports whether both `ctx.forge` and `ctx.forgeSession` are live on the host. */
    get available(): boolean;
    private requireServices;
    private resolveUrl;
    /**
     * Read visible `forgeChangeRequests` bindings for one session without waking cold sessions.
     */
    private readSessionRawBindings;
    /** Build bidirectional lookup maps across all visible owner sessions without waking cold sessions. */
    private collectBindingsIndex;
    list(args: ForgeListArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeListValue>;
    detail(args: ForgeDetailArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeChangeRequestDetail>;
    private loadDiffEntry;
    diffFiles(args: ForgeDiffFilesArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeDiffFilesValue>;
    diffPatch(args: ForgeDiffPatchArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeDiffPatchValue>;
    sessionBindings(args: ForgeSessionBindingsArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeSessionBindingsValue>;
    private resolveLiveOwnerSession;
    linkSession(args: ForgeSessionLinkArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeSessionLinkValue>;
    unlinkSession(args: ForgeSessionUnlinkArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeSessionUnlinkValue>;
}
export {};
