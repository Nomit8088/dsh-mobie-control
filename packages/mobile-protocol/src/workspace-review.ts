import { BridgeError } from "./errors.ts";
import { TURN_DIFF_LIMITS, isTurnDiffPath, type TurnDiffFile, type TurnDiffPatch } from "./turn-diff.ts";

export const CAP_WORKSPACE_GIT_DIFF = "workspace/git-diff" as const;
export const CAP_WORKSPACE_TREE = "workspace/tree" as const;

export const WORKSPACE_REVIEW_LIMITS = {
  pathChars: 4096,
  treeDefaultLimit: 100,
  treeMaxLimit: 200,
  treeMaxScan: 2000,
  fileMaxBytes: 256 * 1024,
  binarySampleBytes: 4096,
  gitTimeoutMs: 10_000,
  gitMaxStdoutBytes: 2 * 1024 * 1024,
  maxConcurrent: 2,
} as const;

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

const VALID_STATUSES: readonly WorkspaceGitFileStatus[] = ["modified", "added", "deleted", "renamed", "untracked"];

function asRecord(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}

function isNonNegInt(input: unknown): input is number {
  return typeof input === "number" && Number.isSafeInteger(input) && input >= 0;
}

function isSessionId(input: unknown): input is string {
  return typeof input === "string" && input.length > 0 && input.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(input);
}

/** Strictly workspace-relative POSIX path; rejects traversal, control chars, backslashes, colons and `.git`. */
export function isWorkspaceRelativePath(path: unknown, allowEmpty = false): path is string {
  if (typeof path !== "string") return false;
  if (allowEmpty && path === "") return true;
  return path.length <= WORKSPACE_REVIEW_LIMITS.pathChars && isTurnDiffPath(path);
}

export function parseWorkspaceGitDiffSummaryArgs(input: unknown): WorkspaceGitDiffSummaryArgs {
  const value = asRecord(input);
  if (!value || Object.keys(value).some((key) => key !== "sessionId") || !isSessionId(value.sessionId)) {
    throw new BridgeError("protocol/args-invalid", "invalid workspace git diff summary args");
  }
  return { sessionId: value.sessionId };
}

export function parseWorkspaceGitDiffPatchArgs(input: unknown): WorkspaceGitDiffPatchArgs {
  const value = asRecord(input);
  if (
    !value ||
    Object.keys(value).some((key) => key !== "sessionId" && key !== "path") ||
    !isSessionId(value.sessionId) ||
    !isWorkspaceRelativePath(value.path, false)
  ) {
    throw new BridgeError("protocol/args-invalid", "invalid workspace git diff patch args");
  }
  return { sessionId: value.sessionId, path: value.path };
}

export function parseWorkspaceGitDiffSummary(input: unknown): WorkspaceGitDiffSummary | null {
  if (input === null) return null;
  const value = asRecord(input);
  const invalid = () => new BridgeError("protocol/bad-frame", "invalid workspace git diff summary");
  if (
    !value ||
    typeof value.isGitRepo !== "boolean" ||
    (value.branch !== undefined && (typeof value.branch !== "string" || value.branch.length === 0 || value.branch.length > 256 || /[\u0000-\u001f\u007f]/u.test(value.branch))) ||
    !Array.isArray(value.files) ||
    value.files.length > TURN_DIFF_LIMITS.files ||
    !isNonNegInt(value.total) ||
    value.total < value.files.length ||
    !isNonNegInt(value.added) ||
    !isNonNegInt(value.deleted) ||
    typeof value.limited !== "boolean" ||
    (!value.limited && value.total !== value.files.length)
  ) {
    throw invalid();
  }
  if (!value.isGitRepo && (value.files.length > 0 || value.total > 0 || value.added > 0 || value.deleted > 0)) {
    throw invalid();
  }
  const indexes = new Set<number>();
  const paths = new Set<string>();
  const files = value.files.map((entry): WorkspaceGitDiffFile => {
    const file = asRecord(entry);
    if (
      !file ||
      !isNonNegInt(file.index) ||
      indexes.has(file.index) ||
      !isWorkspaceRelativePath(file.path, false) ||
      paths.has(file.path) ||
      !isNonNegInt(file.added) ||
      !isNonNegInt(file.deleted) ||
      typeof file.status !== "string" ||
      !VALID_STATUSES.includes(file.status as WorkspaceGitFileStatus) ||
      (file.binary !== undefined && file.binary !== true) ||
      (file.oversized !== undefined && file.oversized !== true) ||
      (file.staged !== undefined && file.staged !== true) ||
      (file.unstaged !== undefined && file.unstaged !== true)
    ) {
      throw invalid();
    }
    indexes.add(file.index);
    paths.add(file.path);
    return {
      index: file.index,
      path: file.path,
      added: file.added,
      deleted: file.deleted,
      status: file.status as WorkspaceGitFileStatus,
      ...(file.binary ? { binary: true } : {}),
      ...(file.oversized ? { oversized: true } : {}),
      ...(file.staged ? { staged: true } : {}),
      ...(file.unstaged ? { unstaged: true } : {}),
    };
  });
  return {
    isGitRepo: value.isGitRepo,
    ...(value.branch === undefined ? {} : { branch: value.branch }),
    files,
    total: value.total,
    added: value.added,
    deleted: value.deleted,
    limited: value.limited,
  };
}

export function parseWorkspaceTreeArgs(input: unknown): WorkspaceTreeArgs {
  const value = asRecord(input);
  const allowed = ["sessionId", "path", "cursor", "limit"];
  if (!value || Object.keys(value).some((key) => !allowed.includes(key)) || !isSessionId(value.sessionId)) {
    throw new BridgeError("protocol/args-invalid", "invalid workspace tree args");
  }
  if (value.path !== undefined && !isWorkspaceRelativePath(value.path, true)) {
    throw new BridgeError("protocol/args-invalid", "invalid workspace tree path");
  }
  if (value.cursor !== undefined && (typeof value.cursor !== "string" || !/^[0-9]{1,8}$/.test(value.cursor))) {
    throw new BridgeError("protocol/args-invalid", "invalid workspace tree cursor");
  }
  if (
    value.limit !== undefined &&
    (!isNonNegInt(value.limit) || value.limit < 1 || value.limit > WORKSPACE_REVIEW_LIMITS.treeMaxLimit)
  ) {
    throw new BridgeError("protocol/args-invalid", "invalid workspace tree limit");
  }
  return {
    sessionId: value.sessionId,
    ...(value.path === undefined ? {} : { path: value.path }),
    ...(value.cursor === undefined ? {} : { cursor: value.cursor }),
    ...(value.limit === undefined ? {} : { limit: value.limit }),
  };
}

export function parseWorkspaceTreeValue(input: unknown): WorkspaceTreeValue {
  const value = asRecord(input);
  const invalid = () => new BridgeError("protocol/bad-frame", "invalid workspace tree value");
  if (
    !value ||
    !isWorkspaceRelativePath(value.path, true) ||
    !Array.isArray(value.entries) ||
    value.entries.length > WORKSPACE_REVIEW_LIMITS.treeMaxLimit ||
    typeof value.hasMore !== "boolean" ||
    (value.nextCursor !== undefined && (typeof value.nextCursor !== "string" || !/^[0-9]{1,8}$/.test(value.nextCursor))) ||
    (value.truncated !== undefined && typeof value.truncated !== "boolean")
  ) {
    throw invalid();
  }
  const seen = new Set<string>();
  const entries = value.entries.map((entry): WorkspaceTreeEntry => {
    const row = asRecord(entry);
    if (
      !row ||
      typeof row.name !== "string" ||
      row.name.length === 0 ||
      row.name.length > 512 ||
      /[\\/\u0000-\u001f\u007f]/u.test(row.name) ||
      row.name === "." ||
      row.name === ".." ||
      row.name.toLowerCase() === ".git" ||
      !isWorkspaceRelativePath(row.path, false) ||
      seen.has(row.path) ||
      (row.kind !== "dir" && row.kind !== "file") ||
      (row.bytes !== undefined && !isNonNegInt(row.bytes)) ||
      (row.readable !== undefined && typeof row.readable !== "boolean")
    ) {
      throw invalid();
    }
    seen.add(row.path);
    return {
      name: row.name,
      path: row.path,
      kind: row.kind,
      ...(row.bytes === undefined ? {} : { bytes: row.bytes }),
      ...(row.readable === undefined ? {} : { readable: row.readable }),
    };
  });
  return {
    path: value.path,
    entries,
    hasMore: value.hasMore,
    ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
    ...(value.truncated === undefined ? {} : { truncated: value.truncated }),
  };
}

export function parseWorkspaceFileReadArgs(input: unknown): WorkspaceFileReadArgs {
  const value = asRecord(input);
  if (
    !value ||
    Object.keys(value).some((key) => key !== "sessionId" && key !== "path") ||
    !isSessionId(value.sessionId) ||
    !isWorkspaceRelativePath(value.path, false)
  ) {
    throw new BridgeError("protocol/args-invalid", "invalid workspace file read args");
  }
  return { sessionId: value.sessionId, path: value.path };
}

export function parseWorkspaceFileReadValue(input: unknown): WorkspaceFileReadValue {
  const value = asRecord(input);
  const invalid = () => new BridgeError("protocol/bad-frame", "invalid workspace file read value");
  if (
    !value ||
    !isWorkspaceRelativePath(value.path, false) ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    value.name.length > 512 ||
    /[\\/\u0000-\u001f\u007f]/u.test(value.name) ||
    !isNonNegInt(value.bytes) ||
    value.bytes > WORKSPACE_REVIEW_LIMITS.fileMaxBytes ||
    typeof value.content !== "string"
  ) {
    throw invalid();
  }
  return {
    path: value.path,
    name: value.name,
    bytes: value.bytes,
    content: value.content,
  };
}
