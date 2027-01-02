/**
 * DSH Forge host adapter (CET-086 Phase 1).
 *
 * Lazily probes `ctx.forge` and `ctx.forgeSession` from Cordis without adding
 * them to `export const inject`, so DSH instances without `forge-bundle` load
 * normally. Strictly gated on exclusive host owner at the Bridge RPC boundary.
 */
import {
  BridgeError,
  DEFAULT_LIMITS,
  FORGE_LIMITS,
  forgeChangeRequestCanonicalId,
  forgePrefixForFamily,
  forgeShortRepoName,
  isTurnDiffPath,
  parseForgeDetailValue,
  parseForgeDiffFilesValue,
  parseForgeDiffPatchValue,
  parseForgeListValue,
  parseForgeSessionBindingsValue,
  parseForgeSessionLinkValue,
  parseForgeSessionUnlinkValue,
  type ForgeActivityItem,
  type ForgeBindingOrigin,
  type ForgeCategory,
  type ForgeChangeRequestDetail,
  type ForgeChangeRequestKey,
  type ForgeChangeRequestState,
  type ForgeChangeRequestSummary,
  type ForgeCheckItem,
  type ForgeCheckState,
  type ForgeChecksRollup,
  type ForgeDetailArgs,
  type ForgeDiffFileEntry,
  type ForgeDiffFileStatus,
  type ForgeDiffFilesArgs,
  type ForgeDiffFilesValue,
  type ForgeDiffPatchArgs,
  type ForgeDiffPatchValue,
  type ForgeHostReadinessState,
  type ForgeHostStatus,
  type ForgeInlineThread,
  type ForgeLabelItem,
  type ForgeLinkedSession,
  type ForgeListArgs,
  type ForgeListValue,
  type ForgeMergeability,
  type ForgeReviewDecision,
  type ForgeReviewVerdict,
  type ForgeReviewerItem,
  type ForgeSessionBindingItem,
  type ForgeSessionBindingsArgs,
  type ForgeSessionBindingsEntry,
  type ForgeSessionBindingsValue,
  type ForgeSessionLinkArgs,
  type ForgeSessionLinkValue,
  type ForgeSessionUnlinkArgs,
  type ForgeSessionUnlinkValue,
  type SessionSummary,
  type TurnDiffHunk,
  type TurnDiffPatch,
} from "@dsh-mobile/protocol";
import type { SessionControllerLike } from "./sessions.ts";

// ---------------------------------------------------------------------------
// Structural contracts mirroring DSH 0.4.0-rc.1 built-in Forge plugins
// ---------------------------------------------------------------------------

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
  readonly viewerReview?: { readonly verdict: ForgeReviewVerdict; readonly reviewedSha: string | null } | null;
  readonly viewerRequest?: { readonly team: string | null } | null;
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
  readonly labels: readonly { readonly name: string; readonly color: string | null }[];
  readonly labelsTruncated?: boolean;
  readonly createdAt?: string;
}

export type HostChangeRequestActivityItem =
  | { readonly kind: "comment"; readonly at: string; readonly actor: HostForgeCommentAuthor | null; readonly body: string; readonly url: string | null }
  | { readonly kind: "review"; readonly at: string; readonly actor: HostForgeCommentAuthor | null; readonly verdict: ForgeReviewVerdict; readonly body: string; readonly comments: number; readonly url: string | null }
  | { readonly kind: "commit"; readonly at: string; readonly actor: HostForgeCommentAuthor | null; readonly sha: string; readonly title: string }
  | { readonly kind: "merged" | "closed" | "reopened" | "ready-for-review" | "converted-to-draft" | "force-pushed" | "auto-merge-enabled" | "auto-merge-disabled"; readonly at: string; readonly actor: HostForgeCommentAuthor | null }
  | { readonly kind: "review-requested"; readonly at: string; readonly actor: HostForgeCommentAuthor | null; readonly reviewer: string | null }
  | { readonly kind: "renamed"; readonly at: string; readonly actor: HostForgeCommentAuthor | null; readonly from: string; readonly to: string }
  | { readonly kind: "other"; readonly at: string; readonly actor: HostForgeCommentAuthor | null; readonly text: string };

export interface HostChangeRequestActivity {
  readonly items: readonly HostChangeRequestActivityItem[];
  readonly truncated?: boolean;
}

export interface HostForgeReviewThread {
  readonly path: string;
  readonly side: "L" | "R";
  readonly subject: "line" | "file";
  readonly current: { readonly startLine: number; readonly endLine: number } | null;
  readonly original: { readonly startLine: number; readonly endLine: number } | null;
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
    list(
      forge: string,
      query: {
        host: string;
        filter: "review-requested" | "authored" | "involved";
        repository: null;
        limit: number;
        state: ForgeChangeRequestState;
        order: "updated" | "newest" | "oldest";
        author: null;
      },
      signal: AbortSignal,
    ): Promise<HostForgeViewerList | HostForgeFailure>;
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
  describe?(forge: string): { readonly forge: string; readonly label: string } | undefined;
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

interface HostSessionStoreLike {
  get(sessionId: string): object | undefined;
  flush?(session: object): Promise<boolean>;
}

interface HostSessionProjectionsLike {
  getProjectionsFromCache?(header: { id: string }, keys: readonly string[]): { values?: Record<string, unknown> } | undefined;
}

export interface ForgeBridgeDeps {
  getService: (name: string) => unknown;
  controller: Pick<SessionControllerLike, "resolveAgent" | "projections">;
  listOwnerSessions: (signal: AbortSignal) => Promise<readonly SessionSummary[]>;
  workspaceTitle?: (workspaceId: string) => string | undefined;
  maxFrameBytes?: number;
  now?: () => number;
}

// ---------------------------------------------------------------------------
// Unified diff parser (reusing TurnDiffPatch shape for TurnDiffModal)
// ---------------------------------------------------------------------------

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

const TEST_PATH_RE = /(?:^|\/)(?:__tests__|tests?|specs?|fixtures?)\/|\.(?:test|spec)\.[a-z0-9]+$/i;

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function stripDiffPrefix(raw: string): string {
  const clean = unquoteGitPath(raw);
  if (clean === "/dev/null") return "";
  if (clean.startsWith("a/") || clean.startsWith("b/")) return clean.slice(2);
  return clean;
}

export function parseUnifiedDiffFiles(diffText: string): ParsedUnifiedFile[] {
  const normalized = diffText.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];
  const lines = normalized.split("\n");
  const files: ParsedUnifiedFile[] = [];
  let current: {
    oldPath: string;
    newPath: string;
    status: ForgeDiffFileStatus;
    added: number;
    deleted: number;
    binary: boolean;
    hunks: TurnDiffHunk[];
    totalLines: number;
    totalChars: number;
    oversizedLines: boolean;
  } | null = null;
  let currentHunk: TurnDiffHunk | null = null;

  const flush = () => {
    if (!current) return;
    const targetPath = current.newPath || current.oldPath;
    if (targetPath && isTurnDiffPath(targetPath)) {
      const oldPath = current.status === "renamed" && current.oldPath && current.oldPath !== targetPath && isTurnDiffPath(current.oldPath)
        ? current.oldPath
        : undefined;
      files.push({
        path: targetPath,
        ...(oldPath ? { oldPath } : {}),
        status: current.status,
        added: current.added,
        deleted: current.deleted,
        binary: current.binary,
        isTest: TEST_PATH_RE.test(targetPath),
        hunks: current.hunks,
        oversizedLines: current.oversizedLines,
      });
    }
    current = null;
    currentHunk = null;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      const match = /^diff --git ("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(line);
      const oldPath = match ? stripDiffPrefix(match[1]!) : "";
      const newPath = match ? stripDiffPrefix(match[2]!) : "";
      current = {
        oldPath,
        newPath,
        status: "modified",
        added: 0,
        deleted: 0,
        binary: false,
        hunks: [],
        totalLines: 0,
        totalChars: 0,
        oversizedLines: false,
      };
      continue;
    }
    if (!current) continue;

    if (line.startsWith("new file mode ")) {
      current.status = "added";
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      current.status = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.oldPath = stripDiffPrefix(line.slice("rename from ".length));
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.status = "renamed";
      current.newPath = stripDiffPrefix(line.slice("rename to ".length));
      continue;
    }
    if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      current.binary = true;
      currentHunk = null;
      continue;
    }
    if (line.startsWith("--- ")) {
      const p = stripDiffPrefix(line.slice(4));
      if (!p) current.status = "added";
      else current.oldPath = p;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const p = stripDiffPrefix(line.slice(4));
      if (!p) current.status = "deleted";
      else current.newPath = p;
      continue;
    }
    if (line.startsWith("@@ ")) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (match) {
        currentHunk = {
          oldStart: Number(match[1]),
          oldLines: match[2] === undefined ? 1 : Number(match[2]),
          newStart: Number(match[3]),
          newLines: match[4] === undefined ? 1 : Number(match[4]),
          lines: [],
        };
        if (!current.oversizedLines) current.hunks.push(currentHunk);
      } else {
        currentHunk = null;
      }
      continue;
    }
    if (currentHunk && !current.binary) {
      if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) {
        if (line.startsWith("+")) current.added += 1;
        else if (line.startsWith("-")) current.deleted += 1;
        current.totalLines += 1;
        current.totalChars += line.length;
        if (current.totalLines > FORGE_LIMITS.maxPatchLines || current.totalChars > FORGE_LIMITS.maxPatchBytes) {
          current.oversizedLines = true;
        } else {
          currentHunk.lines.push(line);
        }
      }
    }
  }
  flush();
  return files;
}

// ---------------------------------------------------------------------------
// Helper conversions
// ---------------------------------------------------------------------------

function isForgeFailure(value: unknown): value is HostForgeFailure {
  return value !== null && typeof value === "object" && "code" in value && "message" in value && !("ref" in value) && !("items" in value);
}

function mapForgeFailure(failure: HostForgeFailure): BridgeError {
  switch (failure.code) {
    case "unauthenticated":
      return new BridgeError("forge/unauthenticated", failure.message);
    case "not-found":
      return new BridgeError("forge/not-found", failure.message);
    case "stale":
      return new BridgeError("forge/stale", failure.message);
    case "rate-limited":
      return new BridgeError("forge/rate-limited", failure.message);
    case "tool-missing":
    case "unsupported":
    case "unavailable":
    case "too-large":
    default:
      return new BridgeError("forge/unavailable", failure.message);
  }
}

function toKey(forge: HostForgeServiceLike, ref: HostChangeRequestRef, fallbackUrl?: string): ForgeChangeRequestKey {
  let url = fallbackUrl;
  try {
    url = forge.changeRequestUrl(ref);
  } catch {
    // Keep fallbackUrl if provider withdrew mid-flight.
  }
  const repository = `${ref.repository.owner}/${ref.repository.name}`;
  return {
    forge: ref.repository.forge.toLowerCase(),
    host: ref.repository.host.toLowerCase(),
    repository,
    number: ref.number,
    url: url ?? `https://${ref.repository.host}/${repository}/${ref.repository.forge.toLowerCase() === "gitlab" ? "-/merge_requests" : "pull"}/${ref.number}`,
  };
}

function isMergeableItem(item: {
  state: ForgeChangeRequestState;
  draft: boolean;
  mergeReady?: boolean;
  checksRollup: ForgeChecksRollup;
  reviewDecision: ForgeReviewDecision;
  mergeability: ForgeMergeability;
}): boolean {
  if (item.state !== "open" || item.draft) return false;
  if (typeof item.mergeReady === "boolean") return item.mergeReady;
  return item.reviewDecision === "approved" && item.checksRollup !== "failure" && item.mergeability !== "conflicting";
}

function mapActivityItem(entry: HostChangeRequestActivityItem): ForgeActivityItem {
  const actor = entry.actor?.login ?? null;
  switch (entry.kind) {
    case "comment":
      return { kind: "comment", at: entry.at, actor, body: entry.body.slice(0, FORGE_LIMITS.maxDescriptionChars), url: entry.url };
    case "review":
      return {
        kind: "review",
        at: entry.at,
        actor,
        verdict: entry.verdict,
        body: entry.body.slice(0, FORGE_LIMITS.maxDescriptionChars),
        comments: Math.max(0, entry.comments),
        url: entry.url,
      };
    case "commit":
      return { kind: "commit", at: entry.at, actor, sha: entry.sha.slice(0, 64), title: entry.title.slice(0, 512) };
    case "merged":
      return { kind: "event", at: entry.at, actor, summary: "已合入变更请求" };
    case "closed":
      return { kind: "event", at: entry.at, actor, summary: "已关闭变更请求" };
    case "reopened":
      return { kind: "event", at: entry.at, actor, summary: "已重新打开变更请求" };
    case "ready-for-review":
      return { kind: "event", at: entry.at, actor, summary: "已标记为就绪可评审" };
    case "converted-to-draft":
      return { kind: "event", at: entry.at, actor, summary: "已转为草稿" };
    case "force-pushed":
      return { kind: "event", at: entry.at, actor, summary: "已强制推送新提交" };
    case "auto-merge-enabled":
      return { kind: "event", at: entry.at, actor, summary: "已开启自动合入" };
    case "auto-merge-disabled":
      return { kind: "event", at: entry.at, actor, summary: "已关闭自动合入" };
    case "review-requested":
      return { kind: "event", at: entry.at, actor, summary: entry.reviewer ? `请求 ${entry.reviewer} 评审` : "请求评审" };
    case "renamed":
      return { kind: "event", at: entry.at, actor, summary: `标题更改为「${entry.to.slice(0, 200)}」` };
    case "other":
      return { kind: "event", at: entry.at, actor, summary: entry.text.slice(0, 512) };
  }
}

function parseRawBindingStates(raw: unknown): HostSessionBindingState[] {
  if (!Array.isArray(raw)) return [];
  const out: HostSessionBindingState[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.url !== "string" || !record.url) continue;
    const dismissed = record.dismissed === true;
    const origin = record.origin === "created" || record.origin === "referenced" || record.origin === "discovered" || record.origin === "tracked"
      ? record.origin
      : "tracked";
    out.push({ url: record.url, origin, dismissed });
  }
  return out;
}

function fitsJson(value: unknown, maxBytes: number): boolean {
  return Buffer.byteLength(JSON.stringify(value)) <= maxBytes;
}

// ---------------------------------------------------------------------------
// ForgeBridgeService
// ---------------------------------------------------------------------------

interface CachedDiffEntry {
  key: ForgeChangeRequestKey;
  headSha: string;
  files: ParsedUnifiedFile[];
  threadsByPath: Map<string, ForgeInlineThread[]>;
  expiresAt: number;
}

const DIFF_CACHE_MAX = 8;
const DIFF_CACHE_TTL_MS = 2 * 60_000;
const SNAPSHOT_ENRICH_MAX = 12;
const SNAPSHOT_ENRICH_CONCURRENCY = 4;

export class ForgeBridgeService {
  private readonly deps: ForgeBridgeDeps;
  private readonly diffCache = new Map<string, CachedDiffEntry>();
  private readonly summaryCache = new Map<string, ForgeChangeRequestSummary>();

  constructor(deps: ForgeBridgeDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private maxBytes(): number {
    return Math.min(this.deps.maxFrameBytes ?? DEFAULT_LIMITS.maxFrameBytes, DEFAULT_LIMITS.maxFrameBytes) - 4096;
  }

  private resolveForge(): HostForgeServiceLike | undefined {
    try {
      const candidate = this.deps.getService("forge") as HostForgeServiceLike | undefined;
      if (
        !candidate
        || typeof candidate.changeRequestFromUrl !== "function"
        || typeof candidate.changeRequestUrl !== "function"
        || typeof candidate.viewer?.sources !== "function"
        || typeof candidate.viewer?.list !== "function"
        || typeof candidate.code?.diff !== "function"
        || !candidate.status
      ) {
        return undefined;
      }
      return candidate;
    } catch {
      // Cordis throws when accessing child services (e.g. `forge:viewer`) without declaring them in `inject`.
      return undefined;
    }
  }

  private resolveForgeSession(): HostForgeSessionServiceLike | undefined {
    try {
      const candidate = this.deps.getService("forgeSession") as HostForgeSessionServiceLike | undefined;
      if (
        !candidate
        || typeof candidate.changeRequests !== "function"
        || typeof candidate.track !== "function"
        || typeof candidate.dismiss !== "function"
      ) {
        return undefined;
      }
      return candidate;
    } catch {
      return undefined;
    }
  }

  private resolveSessionsStore(): HostSessionStoreLike | undefined {
    try {
      const candidate = this.deps.getService("sessions") as HostSessionStoreLike | undefined;
      return candidate && typeof candidate.get === "function" ? candidate : undefined;
    } catch {
      return undefined;
    }
  }

  private resolveSessionProjections(): HostSessionProjectionsLike | undefined {
    try {
      const candidate = this.deps.getService("sessionProjections") as HostSessionProjectionsLike | undefined;
      return candidate && typeof candidate.getProjectionsFromCache === "function" ? candidate : undefined;
    } catch {
      return undefined;
    }
  }

  /** Lazily reports whether both `ctx.forge` and `ctx.forgeSession` are live on the host. */
  get available(): boolean {
    return this.resolveForge() !== undefined && this.resolveForgeSession() !== undefined;
  }

  private requireServices(): { forge: HostForgeServiceLike; forgeSession: HostForgeSessionServiceLike } {
    const forge = this.resolveForge();
    const forgeSession = this.resolveForgeSession();
    if (!forge || !forgeSession) throw new BridgeError("forge/unavailable");
    return { forge, forgeSession };
  }

  private resolveUrl(forge: HostForgeServiceLike, url: string): { ref: HostChangeRequestRef; key: ForgeChangeRequestKey; cid: string } {
    const ref = forge.changeRequestFromUrl(url);
    if (!ref) throw new BridgeError("forge/unrecognized-url", "unrecognized change request URL");
    const key = toKey(forge, ref, url);
    return { ref, key, cid: forgeChangeRequestCanonicalId(key) };
  }

  /**
   * Read visible `forgeChangeRequests` bindings for one session without waking cold sessions.
   */
  private async readSessionRawBindings(
    sessionSummary: SessionSummary,
    forgeSession: HostForgeSessionServiceLike,
    signal: AbortSignal,
    allowProjectionFallback: boolean,
  ): Promise<{ url: string; origin: ForgeBindingOrigin; snapshot?: HostChangeRequestSnapshot }[]> {
    const store = this.resolveSessionsStore();
    const live = store?.get(sessionSummary.sessionId);
    if (live) {
      try {
        return forgeSession.changeRequests(live).map((item) => ({
          url: item.url,
          origin: item.origin,
          ...(item.update?.snapshot ? { snapshot: item.update.snapshot } : {}),
        }));
      } catch {
        // Fall through to cached projections.
      }
    }

    const fromSummary = sessionSummary.projections?.forgeChangeRequests;
    if (fromSummary !== undefined) {
      return parseRawBindingStates(fromSummary)
        .filter((b) => !b.dismissed)
        .map((b) => ({ url: b.url, origin: b.origin }));
    }

    const projCache = this.resolveSessionProjections();
    if (projCache?.getProjectionsFromCache) {
      try {
        const cached = projCache.getProjectionsFromCache({ id: sessionSummary.sessionId }, ["forgeChangeRequests"]);
        const raw = cached?.values?.forgeChangeRequests;
        if (raw !== undefined) {
          return parseRawBindingStates(raw)
            .filter((b) => !b.dismissed)
            .map((b) => ({ url: b.url, origin: b.origin }));
        }
      } catch {
        // Fall through.
      }
    }

    if (allowProjectionFallback && typeof this.deps.controller.projections === "function") {
      try {
        const proj = await this.deps.controller.projections({ sessionId: sessionSummary.sessionId }, signal) as {
          values?: Record<string, unknown>;
        } | null;
        const raw = proj?.values?.forgeChangeRequests;
        if (raw !== undefined) {
          return parseRawBindingStates(raw)
            .filter((b) => !b.dismissed)
            .map((b) => ({ url: b.url, origin: b.origin }));
        }
      } catch {
        // Non-fatal: session may lack cached projections.
      }
    }

    return [];
  }

  /** Build bidirectional lookup maps across all visible owner sessions without waking cold sessions. */
  private async collectBindingsIndex(
    forge: HostForgeServiceLike,
    forgeSession: HostForgeSessionServiceLike,
    signal: AbortSignal,
    targetSessionId?: string,
  ): Promise<{
    byCanonicalId: Map<string, ForgeLinkedSession[]>;
    bySession: ForgeSessionBindingsEntry[];
  }> {
    const visible = await this.deps.listOwnerSessions(signal);
    const sessions = targetSessionId ? visible.filter((s) => s.sessionId === targetSessionId) : visible;
    const byCanonicalId = new Map<string, ForgeLinkedSession[]>();
    const bySession: ForgeSessionBindingsEntry[] = [];

    for (const summary of sessions.slice(0, FORGE_LIMITS.maxSessionBindings)) {
      signal.throwIfAborted();
      const rawBindings = await this.readSessionRawBindings(summary, forgeSession, signal, Boolean(targetSessionId));
      const items: ForgeSessionBindingItem[] = [];
      const seenForSession = new Set<string>();
      for (const b of rawBindings) {
        const ref = forge.changeRequestFromUrl(b.url);
        if (!ref) continue;
        const key = toKey(forge, ref, b.url);
        const cid = forgeChangeRequestCanonicalId(key);
        if (seenForSession.has(cid)) continue;
        seenForSession.add(cid);

        const snap = b.snapshot ?? forge.status.latest?.(ref)?.snapshot;
        const cached = this.summaryCache.get(cid);
        const item: ForgeSessionBindingItem = {
          key,
          shortRepo: forgeShortRepoName(key.repository),
          prefix: forgePrefixForFamily(key.forge),
          origin: b.origin,
          ...(snap?.title ?? cached?.title ? { title: snap?.title ?? cached?.title } : {}),
          ...(snap?.state ?? cached?.state ? { state: snap?.state ?? cached?.state } : {}),
          ...(snap?.draft ?? cached?.draft !== undefined ? { draft: snap?.draft ?? cached?.draft } : {}),
          ...(snap?.checksRollup ?? cached?.checksRollup ? { checksRollup: snap?.checksRollup ?? cached?.checksRollup } : {}),
          ...(snap?.reviewDecision ?? cached?.reviewDecision ? { reviewDecision: snap?.reviewDecision ?? cached?.reviewDecision } : {}),
          ...(snap?.mergeability ?? cached?.mergeability ? { mergeability: snap?.mergeability ?? cached?.mergeability } : {}),
          ...(snap?.mergeReady ?? cached?.mergeReady !== undefined ? { mergeReady: snap?.mergeReady ?? cached?.mergeReady } : {}),
          ...(snap?.updatedAt ?? cached?.updatedAt ? { updatedAt: snap?.updatedAt ?? cached?.updatedAt } : {}),
        };
        items.push(item);

        const list = byCanonicalId.get(cid) ?? [];
        if (list.length < FORGE_LIMITS.maxLinkedSessions) {
          const workspaceTitle = summary.workspaceId ? this.deps.workspaceTitle?.(summary.workspaceId) : undefined;
          list.push({
            sessionId: summary.sessionId,
            ...(summary.title ? { title: summary.title } : {}),
            ...(summary.workspaceId ? { workspaceId: summary.workspaceId } : {}),
            ...(workspaceTitle ? { workspaceTitle } : {}),
            ...(summary.updatedAt !== undefined ? { updatedAt: summary.updatedAt } : {}),
            origin: b.origin,
          });
          byCanonicalId.set(cid, list);
        }
      }
      if (items.length > 0 || targetSessionId !== undefined) {
        bySession.push({ sessionId: summary.sessionId, items });
      }
    }

    return { byCanonicalId, bySession };
  }

  async list(args: ForgeListArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeListValue> {
    authorize();
    const { forge, forgeSession } = this.requireServices();
    const sources = forge.viewer.sources();
    const limit = Math.min(args.limit ?? FORGE_LIMITS.defaultListItems, FORGE_LIMITS.maxListItems);

    const byCid = new Map<string, {
      ref: HostChangeRequestRef;
      summary: HostChangeRequestSummary;
      key: ForgeChangeRequestKey;
      viewerFilters: Set<"review-requested" | "authored" | "involved">;
    }>();
    const hostStatuses: ForgeHostStatus[] = [];
    let anyFailed = false;

    const tasks: Promise<void>[] = [];
    for (const source of sources) {
      const desc = forge.describe?.(source.forge);
      for (const host of source.hosts) {
        const hostEntry: ForgeHostStatus = {
          forge: source.forge.toLowerCase(),
          host: host.toLowerCase(),
          ...(desc?.label ? { label: desc.label } : {}),
          state: "ready",
        };
        hostStatuses.push(hostEntry);

        const supportedFilters = (["review-requested", "authored", "involved"] as const).filter((f) => source.filters.has(f));
        for (const filter of supportedFilters) {
          tasks.push((async () => {
            try {
              const res = await forge.viewer.list(
                source.forge,
                {
                  host,
                  filter,
                  repository: null,
                  limit: Math.min(source.maxItems, limit),
                  state: "open",
                  order: "updated",
                  author: null,
                },
                signal,
              );
              if (isForgeFailure(res)) {
                anyFailed = true;
                hostEntry.state = res.code === "unauthenticated"
                  ? "unauthenticated"
                  : res.code === "tool-missing"
                    ? "tool-missing"
                    : "unavailable";
                if (!hostEntry.message) hostEntry.message = res.message.slice(0, 256);
                return;
              }
              for (const item of res.items) {
                const key = toKey(forge, item.ref, item.url);
                const cid = forgeChangeRequestCanonicalId(key);
                const existing = byCid.get(cid);
                if (existing) {
                  existing.viewerFilters.add(filter);
                  if (item.updatedAt > existing.summary.updatedAt) existing.summary = item;
                } else {
                  byCid.set(cid, {
                    ref: item.ref,
                    summary: item,
                    key,
                    viewerFilters: new Set([filter]),
                  });
                }
              }
            } catch (error) {
              if (signal.aborted) throw error;
              anyFailed = true;
              hostEntry.state = "unavailable";
              if (!hostEntry.message) hostEntry.message = error instanceof Error ? error.message.slice(0, 256) : "unavailable";
            }
          })());
        }
      }
    }

    const bindingsPromise = this.collectBindingsIndex(forge, forgeSession, signal).catch(() => ({
      byCanonicalId: new Map<string, ForgeLinkedSession[]>(),
      bySession: [],
    }));
    await Promise.all([...tasks, bindingsPromise]);
    const bindingsIndex = await bindingsPromise;
    authorize();

    // Sort newest updated first before bounded snapshot enrichment.
    const sortedEntries = [...byCid.entries()].sort((a, b) => b[1].summary.updatedAt.localeCompare(a[1].summary.updatedAt));

    // Bounded snapshot enrichment for items lacking a cached latest snapshot (gives branch, +/- lines, approvals, mergeReady).
    const snapshots = new Map<string, HostChangeRequestSnapshot>();
    const needFetch: [string, HostChangeRequestRef][] = [];
    for (const [cid, entry] of sortedEntries) {
      const latest = forge.status.latest?.(entry.ref)?.snapshot;
      if (latest) {
        snapshots.set(cid, latest);
      } else if (typeof forge.status.fetchChecks === "function" && needFetch.length < SNAPSHOT_ENRICH_MAX) {
        needFetch.push([cid, entry.ref]);
      }
    }

    if (needFetch.length > 0 && typeof forge.status.fetchChecks === "function") {
      let cursor = 0;
      const workers = Array.from({ length: Math.min(SNAPSHOT_ENRICH_CONCURRENCY, needFetch.length) }, async () => {
        while (cursor < needFetch.length) {
          if (signal.aborted) return;
          const idx = cursor++;
          const [cid, ref] = needFetch[idx]!;
          try {
            const snap = await forge.status.fetchChecks!(ref, signal);
            if (!isForgeFailure(snap) && snap && typeof snap === "object" && "ref" in snap) {
              snapshots.set(cid, snap);
            }
          } catch {
            // Enrichment is best-effort; keep viewer summary fields.
          }
        }
      });
      await Promise.all(workers);
    }
    authorize();

    const allItems: ForgeChangeRequestSummary[] = [];
    const counts = { all: 0, mergeable: 0, authored: 0, involved: 0 };

    for (const [cid, entry] of sortedEntries) {
      const snap = snapshots.get(cid);
      const { key, summary, viewerFilters } = entry;
      const state = snap?.state ?? summary.state;
      const draft = snap?.draft ?? summary.draft;
      const checksRollup = snap?.checksRollup ?? summary.checksRollup;
      const reviewDecision = snap?.reviewDecision ?? summary.reviewDecision;
      const mergeability: ForgeMergeability = snap?.mergeability ?? "unknown";
      const mergeReady = snap?.mergeReady;

      const categories: ForgeCategory[] = [];
      if (isMergeableItem({ state, draft, mergeReady, checksRollup, reviewDecision, mergeability })) {
        categories.push("mergeable");
      }
      if (viewerFilters.has("authored")) categories.push("authored");
      if (viewerFilters.has("review-requested") || viewerFilters.has("involved") || viewerFilters.has("authored")) {
        categories.push("involved");
      }

      counts.all += 1;
      if (categories.includes("mergeable")) counts.mergeable += 1;
      if (categories.includes("authored")) counts.authored += 1;
      if (categories.includes("involved")) counts.involved += 1;

      const reviewers = snap?.reviewers ?? [];
      const approvalsApproved = reviewers.filter((r) => r.verdict === "approved").length;
      const approvalsTotal = reviewers.length;
      const linkedSessionIds = (bindingsIndex.byCanonicalId.get(cid) ?? []).map((s) => s.sessionId);

      const projected: ForgeChangeRequestSummary = {
        key,
        shortRepo: forgeShortRepoName(key.repository),
        prefix: forgePrefixForFamily(key.forge),
        title: (snap?.title ?? summary.title).slice(0, 1024),
        state,
        draft,
        author: snap?.author ?? summary.author?.login ?? null,
        ...(snap?.headBranch ? { headBranch: snap.headBranch } : {}),
        ...(snap?.baseBranch ? { baseBranch: snap.baseBranch } : {}),
        headSha: snap?.headSha ?? summary.headSha,
        checksRollup,
        reviewDecision,
        mergeability,
        ...(mergeReady !== undefined ? { mergeReady } : {}),
        ...(snap ? { additions: Math.max(0, snap.additions), deletions: Math.max(0, snap.deletions) } : {}),
        ...(snap ? { approvalsApproved, approvalsTotal, unresolvedThreads: Math.max(0, snap.unresolvedThreads) } : {}),
        categories,
        linkedSessionIds,
        updatedAt: snap?.updatedAt ?? summary.updatedAt,
        ...(summary.createdAt ? { createdAt: summary.createdAt } : {}),
      };
      this.summaryCache.set(cid, projected);
      allItems.push(projected);
    }

    const filter = args.filter ?? "all";
    const filtered = (filter === "all" ? allItems : allItems.filter((item) => item.categories.includes(filter))).slice(0, limit);

    return parseForgeListValue({
      items: filtered,
      counts,
      hosts: hostStatuses.slice(0, FORGE_LIMITS.maxHostEntries),
      fetchedAt: this.now(),
      ...(anyFailed ? { partial: true } : {}),
    });
  }

  async detail(args: ForgeDetailArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeChangeRequestDetail> {
    authorize();
    const { forge, forgeSession } = this.requireServices();
    const { ref, key, cid } = this.resolveUrl(forge, args.url);

    const snapshotPromise = (async (): Promise<HostChangeRequestSnapshot> => {
      if (typeof forge.status.fetchChecks === "function") {
        const result = await forge.status.fetchChecks(ref, signal);
        if (isForgeFailure(result)) throw mapForgeFailure(result);
        return result;
      }
      const latest = forge.status.latest?.(ref);
      if (latest?.snapshot) return latest.snapshot;
      if (latest?.failure) throw mapForgeFailure(latest.failure);
      throw new BridgeError("forge/unavailable", "provider does not support change request status reads");
    })();

    const descriptionPromise = typeof forge.discussion?.readDescription === "function"
      ? forge.discussion.readDescription(ref, signal).catch(() => null)
      : Promise.resolve(null);

    const activityPromise = typeof forge.discussion?.readActivity === "function"
      ? forge.discussion.readActivity(ref, signal).catch(() => null)
      : Promise.resolve(null);

    const bindingsPromise = this.collectBindingsIndex(forge, forgeSession, signal).catch(() => ({
      byCanonicalId: new Map<string, ForgeLinkedSession[]>(),
      bySession: [],
    }));

    const [snapshot, descRes, actRes, bindingsIndex] = await Promise.all([
      snapshotPromise,
      descriptionPromise,
      activityPromise,
      bindingsPromise,
    ]);
    authorize();

    const canonicalKey = toKey(forge, snapshot.ref, snapshot.url);
    const checks: ForgeCheckItem[] = snapshot.checks.slice(0, FORGE_LIMITS.maxChecks).map((c) => ({
      name: c.name.slice(0, 512),
      state: c.state,
      workflow: c.workflow,
      url: c.url,
      startedAt: c.startedAt,
      completedAt: c.completedAt,
    }));
    const reviewers: ForgeReviewerItem[] = snapshot.reviewers.slice(0, FORGE_LIMITS.maxReviewers).map((r) => ({
      kind: r.kind,
      login: r.login,
      requested: r.requested,
      codeOwner: r.codeOwner,
      verdict: r.verdict,
    }));

    let description = "";
    let descriptionTruncated = false;
    let labels: ForgeLabelItem[] = [];
    let createdAt: string | undefined;
    if (descRes && !isForgeFailure(descRes)) {
      if (descRes.body.length > FORGE_LIMITS.maxDescriptionChars) {
        description = descRes.body.slice(0, FORGE_LIMITS.maxDescriptionChars);
        descriptionTruncated = true;
      } else {
        description = descRes.body;
      }
      labels = descRes.labels.slice(0, FORGE_LIMITS.maxLabels).map((l) => ({
        name: l.name.slice(0, 128),
        color: l.color && /^[0-9a-fA-F]{6}$/.test(l.color) ? l.color : null,
      }));
      createdAt = descRes.createdAt;
    }

    let activity: ForgeActivityItem[] = [];
    let activityTruncated = false;
    if (actRes && !isForgeFailure(actRes)) {
      activityTruncated = actRes.truncated === true || actRes.items.length > FORGE_LIMITS.maxActivityItems;
      activity = actRes.items.slice(-FORGE_LIMITS.maxActivityItems).map(mapActivityItem);
    }

    const linkedSessions = bindingsIndex.byCanonicalId.get(cid) ?? [];

    return parseForgeDetailValue({
      key: canonicalKey,
      shortRepo: forgeShortRepoName(canonicalKey.repository),
      prefix: forgePrefixForFamily(canonicalKey.forge),
      title: snapshot.title.slice(0, 1024),
      state: snapshot.state,
      draft: snapshot.draft,
      author: snapshot.author,
      headBranch: snapshot.headBranch,
      baseBranch: snapshot.baseBranch,
      headSha: snapshot.headSha,
      ...(snapshot.baseSha ? { baseSha: snapshot.baseSha } : {}),
      additions: Math.max(0, snapshot.additions),
      deletions: Math.max(0, snapshot.deletions),
      mergeability: snapshot.mergeability,
      mergeReady: snapshot.mergeReady,
      reviewDecision: snapshot.reviewDecision,
      checksRollup: snapshot.checksRollup,
      checks,
      ...(snapshot.checksTruncated || snapshot.checks.length > FORGE_LIMITS.maxChecks ? { checksTruncated: true } : {}),
      reviewers,
      ...(snapshot.reviewersTruncated || snapshot.reviewers.length > FORGE_LIMITS.maxReviewers ? { reviewersTruncated: true } : {}),
      unresolvedThreads: Math.max(0, snapshot.unresolvedThreads),
      description,
      ...(descriptionTruncated ? { descriptionTruncated: true } : {}),
      labels,
      activity,
      ...(activityTruncated ? { activityTruncated: true } : {}),
      linkedSessions,
      updatedAt: snapshot.updatedAt,
      ...(createdAt ? { createdAt } : {}),
      ...(snapshot.closedAt !== undefined ? { closedAt: snapshot.closedAt } : {}),
      fetchedAt: this.now(),
    });
  }

  private async loadDiffEntry(
    forge: HostForgeServiceLike,
    url: string,
    requestedHeadSha: string | undefined,
    signal: AbortSignal,
  ): Promise<CachedDiffEntry> {
    const { ref, key, cid } = this.resolveUrl(forge, url);
    let headSha = requestedHeadSha;
    if (!headSha) {
      headSha = forge.status.latest?.(ref)?.snapshot?.headSha;
    }
    if (!headSha && typeof forge.status.fetchChecks === "function") {
      const snap = await forge.status.fetchChecks(ref, signal);
      if (isForgeFailure(snap)) throw mapForgeFailure(snap);
      headSha = snap.headSha;
    }
    if (!headSha) throw new BridgeError("forge/unavailable", "unable to determine head commit");

    const cacheKey = `${cid}@${headSha}`;
    const existing = this.diffCache.get(cacheKey);
    if (existing && existing.expiresAt > this.now()) {
      return existing;
    }

    const diffPromise = forge.code.diff(ref, headSha, signal);
    const reviewPromise = typeof forge.review?.read === "function"
      ? forge.review.read(ref, headSha, signal).catch(() => null)
      : Promise.resolve(null);

    const [diffRes, reviewRes] = await Promise.all([diffPromise, reviewPromise]);
    if (isForgeFailure(diffRes)) throw mapForgeFailure(diffRes);

    const files = parseUnifiedDiffFiles(diffRes);
    const threadsByPath = new Map<string, ForgeInlineThread[]>();
    if (reviewRes && !isForgeFailure(reviewRes)) {
      for (const th of reviewRes.threads) {
        if (!isTurnDiffPath(th.path)) continue;
        const list = threadsByPath.get(th.path) ?? [];
        if (list.length >= FORGE_LIMITS.maxInlineThreadsPerFile) continue;
        list.push({
          side: th.side,
          line: th.current?.endLine ?? th.original?.endLine ?? null,
          resolved: th.resolved,
          comments: th.comments.slice(0, FORGE_LIMITS.maxInlineCommentsPerThread).map((c) => ({
            author: c.author?.login ?? null,
            body: c.body.slice(0, 16 * 1024),
            createdAt: c.createdAt,
            ...(c.pending ? { pending: true } : {}),
          })),
        });
        threadsByPath.set(th.path, list);
      }
    }

    const entry: CachedDiffEntry = {
      key,
      headSha,
      files,
      threadsByPath,
      expiresAt: this.now() + DIFF_CACHE_TTL_MS,
    };
    if (this.diffCache.size >= DIFF_CACHE_MAX) {
      const oldestKey = this.diffCache.keys().next().value;
      if (oldestKey !== undefined) this.diffCache.delete(oldestKey);
    }
    this.diffCache.set(cacheKey, entry);
    return entry;
  }

  async diffFiles(args: ForgeDiffFilesArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeDiffFilesValue> {
    authorize();
    const { forge } = this.requireServices();
    const entry = await this.loadDiffEntry(forge, args.url, args.headSha, signal);
    authorize();

    const maxBytes = this.maxBytes();
    const files: ForgeDiffFileEntry[] = [];
    let totalAdded = 0;
    let totalDeleted = 0;
    let limited = entry.files.length > FORGE_LIMITS.maxDiffFiles;

    for (const [index, f] of entry.files.entries()) {
      totalAdded += f.added;
      totalDeleted += f.deleted;
      if (files.length >= FORGE_LIMITS.maxDiffFiles) {
        limited = true;
        continue;
      }
      const threads = entry.threadsByPath.get(f.path);
      files.push({
        index,
        path: f.path,
        status: f.status,
        ...(f.oldPath ? { oldPath: f.oldPath } : {}),
        added: f.added,
        deleted: f.deleted,
        ...(f.binary ? { binary: true } : {}),
        ...(f.oversizedLines ? { oversized: true } : {}),
        isTest: f.isTest,
        ...(threads && threads.length > 0 ? { threadCount: threads.length } : {}),
      });
    }

    const result: ForgeDiffFilesValue = {
      key: entry.key,
      headSha: entry.headSha,
      files,
      total: entry.files.length,
      added: totalAdded,
      deleted: totalDeleted,
      limited,
    };
    while (result.files.length > 0 && !fitsJson(result, maxBytes)) {
      result.files.pop();
      result.limited = true;
    }
    return parseForgeDiffFilesValue(result);
  }

  async diffPatch(args: ForgeDiffPatchArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeDiffPatchValue> {
    authorize();
    const { forge } = this.requireServices();
    const entry = await this.loadDiffEntry(forge, args.url, args.headSha, signal);
    authorize();

    const target = entry.files.find((f) => f.path === args.path);
    if (!target) throw new BridgeError("resource/not-found", "changed file not found in diff");

    const threads = entry.threadsByPath.get(target.path);
    let patch: TurnDiffPatch;
    if (target.binary) {
      patch = { kind: "binary" };
    } else if (target.oversizedLines) {
      patch = { kind: "too-large" };
    } else {
      const candidate: TurnDiffPatch = {
        kind: "text",
        coarse: false,
        before: false,
        after: false,
        hunks: target.hunks,
      };
      const payload = {
        headSha: entry.headSha,
        path: target.path,
        patch: candidate,
        ...(threads && threads.length > 0 ? { threads } : {}),
      };
      patch = fitsJson(payload, this.maxBytes()) ? candidate : { kind: "too-large" };
    }

    return parseForgeDiffPatchValue({
      headSha: entry.headSha,
      path: target.path,
      patch,
      ...(threads && threads.length > 0 ? { threads } : {}),
    });
  }

  async sessionBindings(args: ForgeSessionBindingsArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeSessionBindingsValue> {
    authorize();
    const { forge, forgeSession } = this.requireServices();
    const index = await this.collectBindingsIndex(forge, forgeSession, signal, args.sessionId);
    authorize();
    return parseForgeSessionBindingsValue({ sessions: index.bySession });
  }

  private async resolveLiveOwnerSession(sessionId: string, authorize: () => void, signal: AbortSignal): Promise<object> {
    const visible = await this.deps.listOwnerSessions(signal);
    if (!visible.some((s) => s.sessionId === sessionId)) {
      throw new BridgeError("session/not-found", "session not found");
    }
    authorize();
    const store = this.resolveSessionsStore();
    const live = store?.get(sessionId);
    if (live) return live;

    if (typeof this.deps.controller.resolveAgent === "function") {
      const resolved = await this.deps.controller.resolveAgent(sessionId);
      authorize();
      if ("agent" in resolved && resolved.agent && typeof resolved.agent === "object") {
        const agentSession = (resolved.agent as { session?: object }).session;
        if (agentSession) return agentSession;
      }
      const after = store?.get(sessionId);
      if (after) return after;
    }
    throw new BridgeError("session/not-found", "unable to load session for forge binding");
  }

  async linkSession(args: ForgeSessionLinkArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeSessionLinkValue> {
    authorize();
    const { forge, forgeSession } = this.requireServices();
    const { key, cid } = this.resolveUrl(forge, args.url);
    const session = await this.resolveLiveOwnerSession(args.sessionId, authorize, signal);
    authorize();

    try {
      forgeSession.track(session, key.url);
    } catch (error) {
      throw new BridgeError("forge/unrecognized-url", error instanceof Error ? error.message : "track failed");
    }
    const store = this.resolveSessionsStore();
    if (typeof store?.flush === "function") {
      await store.flush(session);
    }
    authorize();

    const index = await this.collectBindingsIndex(forge, forgeSession, signal);
    const linkedSessions = index.byCanonicalId.get(cid) ?? [];
    const matched = linkedSessions.find((s) => s.sessionId === args.sessionId);

    return parseForgeSessionLinkValue({
      sessionId: args.sessionId,
      key,
      origin: matched?.origin ?? "tracked",
      linkedSessions,
    });
  }

  async unlinkSession(args: ForgeSessionUnlinkArgs, authorize: () => void, signal: AbortSignal): Promise<ForgeSessionUnlinkValue> {
    authorize();
    const { forge, forgeSession } = this.requireServices();
    const { key, cid } = this.resolveUrl(forge, args.url);
    const session = await this.resolveLiveOwnerSession(args.sessionId, authorize, signal);
    authorize();

    forgeSession.dismiss(session, key.url);
    if (args.url !== key.url) {
      forgeSession.dismiss(session, args.url);
    }
    const store = this.resolveSessionsStore();
    if (typeof store?.flush === "function") {
      await store.flush(session);
    }
    authorize();

    const index = await this.collectBindingsIndex(forge, forgeSession, signal);
    const linkedSessions = index.byCanonicalId.get(cid) ?? [];

    return parseForgeSessionUnlinkValue({
      sessionId: args.sessionId,
      key,
      linkedSessions,
    });
  }
}
