export declare const CAP_SESSION_TURN_DIFF: "session/turn-diff";
export declare const TURN_DIFF_LIMITS: {
    readonly files: 500;
    readonly pathChars: 4096;
    readonly patchLines: 1200;
    readonly patchBytes: number;
};
export interface TurnDiffArgs {
    sessionId: string;
    seq: number;
}
export interface TurnDiffPatchArgs extends TurnDiffArgs {
    /** The index in the Host's announced summary, before Bridge filtering. */
    index: number;
}
export interface TurnDiffFile {
    index: number;
    path: string;
    added: number;
    deleted: number;
    binary?: true;
    oversized?: true;
}
export interface TurnDiffSummary {
    files: TurnDiffFile[];
    total: number;
    added: number;
    deleted: number;
    limited: boolean;
}
export interface TurnDiffHunk {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: string[];
}
export type TurnDiffPatch = {
    kind: "text";
    hunks: TurnDiffHunk[];
    coarse: boolean;
    before: boolean;
    after: boolean;
} | {
    kind: "binary" | "oversized" | "too-large";
};
export declare function parseTurnDiffArgs(input: unknown, patch: true): TurnDiffPatchArgs;
export declare function parseTurnDiffArgs(input: unknown, patch: false): TurnDiffArgs;
/** Only paths inside the Session working directory are sent to mobile. */
export declare function isTurnDiffPath(path: unknown): path is string;
export declare function parseTurnDiffSummary(input: unknown): TurnDiffSummary | null;
export declare function parseTurnDiffPatch(input: unknown): TurnDiffPatch | null;
