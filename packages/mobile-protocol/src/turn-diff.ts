import { BridgeError } from "./errors.ts";

export const CAP_SESSION_TURN_DIFF = "session/turn-diff" as const;
export const TURN_DIFF_LIMITS = { files: 500, pathChars: 4096, patchLines: 1200, patchBytes: 256 * 1024 } as const;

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

export type TurnDiffPatch =
  | { kind: "text"; hunks: TurnDiffHunk[]; coarse: boolean; before: boolean; after: boolean }
  | { kind: "binary" | "oversized" | "too-large" };

function object(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : undefined;
}

function count(input: unknown): input is number {
  return typeof input === "number" && Number.isSafeInteger(input) && input >= 0;
}

export function parseTurnDiffArgs(input: unknown, patch: true): TurnDiffPatchArgs;
export function parseTurnDiffArgs(input: unknown, patch: false): TurnDiffArgs;
export function parseTurnDiffArgs(input: unknown, patch: boolean): TurnDiffArgs | TurnDiffPatchArgs {
  const value = object(input);
  const keys = patch ? ["sessionId", "seq", "index"] : ["sessionId", "seq"];
  if (!value || Object.keys(value).some((key) => !keys.includes(key)) || typeof value.sessionId !== "string" ||
    value.sessionId.length === 0 || value.sessionId.length > 256 || /[\u0000-\u001f\u007f]/u.test(value.sessionId) ||
    !count(value.seq) || (patch && !count(value.index))) {
    throw new BridgeError("protocol/args-invalid", "invalid turn diff coordinates");
  }
  return patch ? { sessionId: value.sessionId, seq: value.seq, index: value.index as number } :
    { sessionId: value.sessionId, seq: value.seq };
}

/** Only paths inside the Session working directory are sent to mobile. */
export function isTurnDiffPath(path: unknown): path is string {
  return typeof path === "string" && path.length <= TURN_DIFF_LIMITS.pathChars && !/[\\:\u0000-\u001f\u007f]/u.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

export function parseTurnDiffSummary(input: unknown): TurnDiffSummary | null {
  if (input === null) return null;
  const value = object(input);
  if (!value || !Array.isArray(value.files) || value.files.length === 0 || value.files.length > TURN_DIFF_LIMITS.files ||
    !count(value.total) || value.total < value.files.length || !count(value.added) || !count(value.deleted) ||
    typeof value.limited !== "boolean" || (!value.limited && value.total !== value.files.length)) {
    throw new BridgeError("protocol/bad-frame", "invalid turn diff summary");
  }
  const indexes = new Set<number>();
  const files = value.files.map((input): TurnDiffFile => {
    const file = object(input);
    if (!file || !count(file.index) || indexes.has(file.index) || !isTurnDiffPath(file.path) || !count(file.added) ||
      !count(file.deleted) || (file.binary !== undefined && file.binary !== true) || (file.oversized !== undefined && file.oversized !== true)) {
      throw new BridgeError("protocol/bad-frame", "invalid turn diff file");
    }
    indexes.add(file.index);
    return { index: file.index, path: file.path, added: file.added, deleted: file.deleted,
      ...(file.binary ? { binary: true } : {}), ...(file.oversized ? { oversized: true } : {}) };
  });
  return { files, total: value.total, added: value.added, deleted: value.deleted, limited: value.limited };
}

export function parseTurnDiffPatch(input: unknown): TurnDiffPatch | null {
  if (input === null) return null;
  const value = object(input);
  const invalid = () => new BridgeError("protocol/bad-frame", "invalid turn diff patch");
  if (!value) throw invalid();
  if (value.kind === "binary" || value.kind === "oversized" || value.kind === "too-large") return { kind: value.kind };
  if (value.kind !== "text" || typeof value.coarse !== "boolean" || typeof value.before !== "boolean" || typeof value.after !== "boolean" ||
    !Array.isArray(value.hunks) || value.hunks.length > TURN_DIFF_LIMITS.patchLines) throw invalid();
  let lines = 0;
  let chars = 0;
  const hunks = value.hunks.map((input): TurnDiffHunk => {
    const hunk = object(input);
    if (!hunk || !count(hunk.oldStart) || !count(hunk.oldLines) || !count(hunk.newStart) || !count(hunk.newLines) ||
      !Array.isArray(hunk.lines) || hunk.lines.length === 0 || (lines += hunk.lines.length) > TURN_DIFF_LIMITS.patchLines) throw invalid();
    for (const line of hunk.lines) {
      if (typeof line !== "string" || (chars += line.length) > TURN_DIFF_LIMITS.patchBytes || !["+", "-", " "].includes(line[0] ?? "")) throw invalid();
    }
    return { oldStart: hunk.oldStart, oldLines: hunk.oldLines, newStart: hunk.newStart, newLines: hunk.newLines, lines: hunk.lines };
  });
  return { kind: "text", coarse: value.coarse, before: value.before, after: value.after, hunks };
}
