import { type TurnDiffFile, type TurnDiffPatch } from "./turn-diff.ts";
export declare const CAP_WORKSPACE_GIT_DIFF: "workspace/git-diff";
export declare const CAP_WORKSPACE_TREE: "workspace/tree";
export declare const WORKSPACE_REVIEW_LIMITS: {
    readonly pathChars: 4096;
    readonly treeDefaultLimit: 100;
    readonly treeMaxLimit: 200;
    readonly treeMaxScan: 2000;
    readonly fileMaxBytes: number;
    readonly binarySampleBytes: 4096;
    readonly gitTimeoutMs: 10000;
    readonly gitMaxStdoutBytes: number;
    readonly maxConcurrent: 2;
};
export type WorkspaceGitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";
export interface WorkspaceGitDiffFile extends TurnDiffFile {
    status: WorkspaceGitFileStatus;
    staged?: true;
    unstaged?: true;
}
export interface WorkspaceGitDiffSummary {
    isGitRepo: boolean;
    branch?: string;
    files: WorkspaceGitDiffFile[];
    total: number;
    added: number;
    deleted: number;
    limited: boolean;
}
export interface WorkspaceGitDiffSummaryArgs {
    sessionId: string;
}
export interface WorkspaceGitDiffPatchArgs {
    sessionId: string;
    path: string;
}
export interface WorkspaceTreeArgs {
    sessionId: string;
    path?: string;
    cursor?: string;
    limit?: number;
}
export interface WorkspaceTreeEntry {
    name: string;
    path: string;
    kind: "dir" | "file";
    bytes?: number;
    readable?: boolean;
}
export interface WorkspaceTreeValue {
    path: string;
    entries: WorkspaceTreeEntry[];
    hasMore: boolean;
    nextCursor?: string;
    truncated?: boolean;
}
export interface WorkspaceFileReadArgs {
    sessionId: string;
    path: string;
}
export interface WorkspaceFileReadValue {
    path: string;
    name: string;
    bytes: number;
    content: string;
}
export interface WorkspaceReviewMethodArgsMap {
    "workspace/git-diff/summary": WorkspaceGitDiffSummaryArgs;
    "workspace/git-diff/patch": WorkspaceGitDiffPatchArgs;
    "workspace/tree": WorkspaceTreeArgs;
    "workspace/file/read": WorkspaceFileReadArgs;
}
export interface WorkspaceReviewMethodValueMap {
    "workspace/git-diff/summary": WorkspaceGitDiffSummary | null;
    "workspace/git-diff/patch": TurnDiffPatch | null;
    "workspace/tree": WorkspaceTreeValue;
    "workspace/file/read": WorkspaceFileReadValue;
}
/** Strictly workspace-relative POSIX path; rejects traversal, control chars, backslashes, colons and `.git`. */
export declare function isWorkspaceRelativePath(path: unknown, allowEmpty?: boolean): path is string;
export declare function parseWorkspaceGitDiffSummaryArgs(input: unknown): WorkspaceGitDiffSummaryArgs;
export declare function parseWorkspaceGitDiffPatchArgs(input: unknown): WorkspaceGitDiffPatchArgs;
export declare function parseWorkspaceGitDiffSummary(input: unknown): WorkspaceGitDiffSummary | null;
export declare function parseWorkspaceTreeArgs(input: unknown): WorkspaceTreeArgs;
export declare function parseWorkspaceTreeValue(input: unknown): WorkspaceTreeValue;
export declare function parseWorkspaceFileReadArgs(input: unknown): WorkspaceFileReadArgs;
export declare function parseWorkspaceFileReadValue(input: unknown): WorkspaceFileReadValue;
