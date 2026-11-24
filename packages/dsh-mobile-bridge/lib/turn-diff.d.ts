import { type TurnDiffArgs, type TurnDiffFile, type TurnDiffPatch, type TurnDiffPatchArgs, type TurnDiffSummary } from "@dsh-mobile/protocol";
type HostChangedFile = Omit<TurnDiffFile, "index">;
/** Structural subset of the optional DSH workspaceChanges service. */
export interface WorkspaceChangesLike {
    summary(sessionId: string, seq: number): {
        files: readonly HostChangedFile[];
        total: number;
    } | undefined;
    diff(sessionId: string, seq: number, index: number, signal: AbortSignal): Promise<unknown>;
}
export declare class TurnDiffService {
    private inFlight;
    private readonly resolveHost;
    constructor(resolveHost: () => WorkspaceChangesLike | undefined);
    private host;
    get available(): boolean;
    summary({ sessionId, seq }: TurnDiffArgs, maxBytes: number): TurnDiffSummary | null;
    patch({ sessionId, seq, index }: TurnDiffPatchArgs, maxBytes: number, signal: AbortSignal): Promise<TurnDiffPatch | null>;
}
export {};
