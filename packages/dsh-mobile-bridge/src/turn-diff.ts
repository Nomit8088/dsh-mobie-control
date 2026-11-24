import { BridgeError, TURN_DIFF_LIMITS, isTurnDiffPath, parseTurnDiffPatch, parseTurnDiffSummary,
  type TurnDiffArgs, type TurnDiffFile, type TurnDiffPatch, type TurnDiffPatchArgs, type TurnDiffSummary } from "@dsh-mobile/protocol";

type HostChangedFile = Omit<TurnDiffFile, "index">;

/** Structural subset of the optional DSH workspaceChanges service. */
export interface WorkspaceChangesLike {
  summary(sessionId: string, seq: number): { files: readonly HostChangedFile[]; total: number } | undefined;
  diff(sessionId: string, seq: number, index: number, signal: AbortSignal): Promise<unknown>;
}

function fits(value: unknown, maxBytes: number): boolean {
  return Buffer.byteLength(JSON.stringify(value)) <= maxBytes;
}

export class TurnDiffService {
  private inFlight = 0;
  private readonly resolveHost: () => WorkspaceChangesLike | undefined;

  constructor(resolveHost: () => WorkspaceChangesLike | undefined) {
    this.resolveHost = resolveHost;
  }

  private host(): WorkspaceChangesLike | undefined {
    const host = this.resolveHost();
    return typeof host?.summary === "function" && typeof host.diff === "function" ? host : undefined;
  }

  get available(): boolean { return this.host() !== undefined; }

  summary({ sessionId, seq }: TurnDiffArgs, maxBytes: number): TurnDiffSummary | null {
    const source = this.host()?.summary(sessionId, seq);
    if (!source || !Array.isArray(source.files) || source.total === 0) return null;
    const result: TurnDiffSummary = { files: [], total: 0, added: 0, deleted: 0, limited: source.total !== source.files.length };
    const files = source.files as readonly HostChangedFile[];
    let candidateBytes = 0;
    for (const [index, file] of files.entries()) {
      if (!isTurnDiffPath(file.path)) {
        result.limited = true;
        continue;
      }
      result.total++;
      result.added += file.added;
      result.deleted += file.deleted;
      const row: TurnDiffFile = { index, path: file.path, added: file.added, deleted: file.deleted,
        ...(file.binary ? { binary: true } : {}), ...(file.oversized ? { oversized: true } : {}) };
      candidateBytes += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (result.files.length < TURN_DIFF_LIMITS.files && candidateBytes <= maxBytes) result.files.push(row);
    }
    result.limited ||= result.total !== result.files.length;
    while (result.files.length && !fits(result, maxBytes)) {
      result.files.pop();
      result.limited = true;
    }
    return result.files.length === 0 ? null : parseTurnDiffSummary(result);
  }

  async patch({ sessionId, seq, index }: TurnDiffPatchArgs, maxBytes: number, signal: AbortSignal): Promise<TurnDiffPatch | null> {
    const host = this.host();
    const file = host?.summary(sessionId, seq)?.files[index];
    if (!host || !file || !isTurnDiffPath(file.path)) return null;
    if (file.oversized) return { kind: "oversized" };
    if (file.binary) return { kind: "binary" };
    if (this.inFlight >= 2) throw new BridgeError("transport/rate-limited");
    signal.throwIfAborted();
    this.inFlight++;
    try {
      const patch = await host.diff(sessionId, seq, index, signal) as (TurnDiffPatch & { path: string }) | undefined;
      signal.throwIfAborted();
      // Recheck the snapshot coordinate and source after asynchronous reads.
      if (this.host() !== host || host.summary(sessionId, seq)?.files[index] !== file || patch?.path !== file.path) return null;
      if (patch.kind !== "text") return parseTurnDiffPatch(patch);
      const { kind, hunks, coarse, before, after } = patch;
      let lines = 0;
      const value = { kind, hunks, coarse, before, after };
      if (hunks.some((hunk) => (lines += hunk.lines.length) > TURN_DIFF_LIMITS.patchLines) || !fits(value, maxBytes)) return { kind: "too-large" };
      return parseTurnDiffPatch(value);
    } finally {
      this.inFlight--;
    }
  }
}
