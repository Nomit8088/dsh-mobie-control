import { type TurnDiffPatch, type WorkspaceFileReadArgs, type WorkspaceFileReadValue, type WorkspaceGitDiffPatchArgs, type WorkspaceGitDiffSummary, type WorkspaceGitDiffSummaryArgs, type WorkspaceTreeArgs, type WorkspaceTreeValue } from "@dsh-mobile/protocol";
export declare function parseUnifiedGitDiff(diffText: string, maxBytes: number): TurnDiffPatch;
export interface WorkspaceReviewOptions {
    /** Resolves the authorized session's workspace directory; returns undefined if session has no cwd, throws session/not-found if missing. */
    resolveSessionCwd: (sessionId: string) => Promise<string | undefined>;
}
export declare class WorkspaceReviewService {
    private inFlight;
    private readonly resolveSessionCwd;
    constructor(options: WorkspaceReviewOptions);
    private runBounded;
    private resolveRoot;
    private gitContext;
    gitDiffSummary(args: WorkspaceGitDiffSummaryArgs, maxBytes: number, signal: AbortSignal, authorize: () => void): Promise<WorkspaceGitDiffSummary | null>;
    gitDiffPatch(args: WorkspaceGitDiffPatchArgs, maxBytes: number, signal: AbortSignal, authorize: () => void): Promise<TurnDiffPatch | null>;
    tree(args: WorkspaceTreeArgs, maxBytes: number, authorize: () => void): Promise<WorkspaceTreeValue>;
    readFile(args: WorkspaceFileReadArgs, maxBytes: number, authorize: () => void): Promise<WorkspaceFileReadValue>;
}
