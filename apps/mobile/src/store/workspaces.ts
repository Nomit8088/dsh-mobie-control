/**
 * Workspace grouping and filtering for the phone session list
 * (docs/shared/protocol.md §5.8.3).
 *
 * Pure functions with no React / React Native imports, so the grouping rules are
 * unit-testable with `node --test` and shared by the session list and the pending
 * centre.
 *
 * The bridge already filters what the phone may see (§5.8.2: archived and
 * subagent rows never arrive), so this module only *arranges* — it must not
 * apply a second, divergent visibility rule.
 */
import type { SessionSummary, WorkspaceListValue, WorkspaceSummary } from "@dsh-mobile/protocol";

/**
 * Sentinel workspace id for sessions that belong to no Workspace. Chosen so it
 * can never collide with a real id (DSH Workspace ids are UUIDs).
 */
export const UNGROUPED_KEY = "__ungrouped__";

/** One current workspace drives both filtering and new tasks. Legacy hosts
 * without workspace/list keep their original default-directory behavior. */
export function resolveCurrentWorkspace(selected: string | undefined, workspaces: WorkspaceListValue | null): string | undefined {
  if (selected === UNGROUPED_KEY) return UNGROUPED_KEY;
  if (workspaces === null) return undefined;
  if (selected !== undefined && workspaces.items.some((workspace) => workspace.workspaceId === selected)) return selected;
  const configured = workspaces.defaultWorkspaceId;
  if (configured !== undefined && workspaces.items.some((workspace) => workspace.workspaceId === configured)) return configured;
  return workspaces.items[0]?.workspaceId ?? UNGROUPED_KEY;
}

export interface SessionGroup {
  /** Workspace id, or {@link UNGROUPED_KEY}. */
  key: string;
  title: string;
  /** Canonical host path; undefined for the Ungrouped bucket. */
  path?: string;
  sessions: SessionSummary[];
}

/**
 * Group sessions by Workspace.
 *
 * GROUP order follows `workspace/list.items` (registry order, §5.8.1) with the
 * Ungrouped bucket last — matching the desktop's grouping surface. This governs
 * only the order of the group headers: within a group the incoming order is
 * preserved verbatim. That incoming order is the bridge's own projection
 * (pinned first, then upstream activity order, overridden by the bridge's saved
 * manual order — handoff §2.2), NOT the registry's `sessionIds` array order,
 * which is membership only and is not a display order on any surface.
 *
 * Sessions whose `workspaceId` is not in the list still appear, under Ungrouped:
 * a stale membership must never make a session disappear from the UI.
 */
export function groupSessionsByWorkspace(
  sessions: ReadonlyArray<SessionSummary>,
  workspaces: WorkspaceListValue | null,
): SessionGroup[] {
  if (workspaces === null) {
    return sessions.length === 0 ? [] : [{ key: UNGROUPED_KEY, title: "未分组", sessions: [...sessions] }];
  }
  const buckets = new Map<string, SessionSummary[]>();
  const known = new Set(workspaces.items.map((workspace) => workspace.workspaceId));
  for (const session of sessions) {
    const workspaceId = session.workspaceId;
    const key = workspaceId !== undefined && known.has(workspaceId) ? workspaceId : UNGROUPED_KEY;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [session]);
    else bucket.push(session);
  }
  const groups: SessionGroup[] = [];
  for (const workspace of workspaces.items) {
    const members = buckets.get(workspace.workspaceId) ?? [];
    groups.push({
      key: workspace.workspaceId,
      title: workspace.title,
      path: workspace.path,
      sessions: members,
    });
  }
  const ungrouped = buckets.get(UNGROUPED_KEY) ?? [];
  if (ungrouped.length > 0) {
    groups.push({ key: UNGROUPED_KEY, title: "未分组", sessions: ungrouped });
  }
  return groups;
}

/**
 * Apply the multi-select Workspace filter.
 *
 * An empty filter means "everything". Selecting {@link UNGROUPED_KEY} keeps
 * ungrouped sessions. A filter that matches nothing yields an empty list rather
 * than silently falling back to everything.
 */
export function filterSessionsByWorkspace(
  sessions: ReadonlyArray<SessionSummary>,
  workspaceIds: ReadonlyArray<string>,
  workspaces: WorkspaceListValue | null,
): SessionSummary[] {
  if (workspaceIds.length === 0) return [...sessions];
  const selected = new Set(workspaceIds);
  const known = new Set(workspaces?.items.map((workspace) => workspace.workspaceId) ?? []);
  return sessions.filter((session) => {
    const workspaceId = session.workspaceId;
    const key = workspaceId !== undefined && known.has(workspaceId) ? workspaceId : UNGROUPED_KEY;
    return selected.has(key);
  });
}

/** One filter chip: a Workspace (or Ungrouped) plus its visible session count. */
export interface WorkspaceFilterOption {
  key: string;
  title: string;
  sessionCount: number;
}

/**
 * Filter chips for the sheet, derived from the sessions actually on screen so the
 * counts can never disagree with the list.
 */
export function workspaceFilterOptions(
  sessions: ReadonlyArray<SessionSummary>,
  workspaces: WorkspaceListValue | null,
): WorkspaceFilterOption[] {
  if (workspaces === null) return [];
  const counts = new Map<string, number>();
  const known = new Set(workspaces.items.map((workspace) => workspace.workspaceId));
  for (const session of sessions) {
    const workspaceId = session.workspaceId;
    const key = workspaceId !== undefined && known.has(workspaceId) ? workspaceId : UNGROUPED_KEY;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const options: WorkspaceFilterOption[] = [];
  for (const workspace of workspaces.items) {
    options.push({
      key: workspace.workspaceId,
      title: workspace.title,
      sessionCount: counts.get(workspace.workspaceId) ?? 0,
    });
  }
  options.push({ key: UNGROUPED_KEY, title: "未分组", sessionCount: counts.get(UNGROUPED_KEY) ?? 0 });
  return options;
}

/**
 * Rows for the home screen's workspace rail.
 *
 * The counts come from the HOST (`workspace/list.sessionCount`), not from the
 * rows on screen: the list is read per workspace (protocol §5.8.5), so the
 * loaded page only ever describes the current workspace and every other
 * workspace would otherwise be reported as empty.
 */
export function workspaceRailOptions(
  workspaces: WorkspaceListValue | null,
  currentKey: string | undefined,
): WorkspaceFilterOption[] {
  if (workspaces === null) return [];
  const options: WorkspaceFilterOption[] = workspaces.items.map((workspace) => ({
    key: workspace.workspaceId,
    title: workspace.title,
    sessionCount: workspace.sessionCount,
  }));
  // The Ungrouped bucket has no host-side count, and it is not a registered
  // workspace, so it is listed without a number rather than with a wrong one.
  if (currentKey === UNGROUPED_KEY) options.push({ key: UNGROUPED_KEY, title: "未分组", sessionCount: 0 });
  return options;
}

/**
 * Rows for the home screen's workspace picker sheet (opened by the workspace
 * strip under the top bar). Unlike {@link workspaceFilterOptions} the Ungrouped
 * bucket only appears once it actually holds sessions (or is the current
 * selection): a permanent "未分组 · 0" row next to real workspaces is noise.
 *
 * Every registered workspace is listed even when empty — selecting an empty
 * workspace is the only way to create the first session in it (handoff
 * 2026-10-19 §4 decision 3). Counts come from the unfiltered session list, so a
 * row never disagrees with the number of rows the workspace can reveal.
 */
export function workspaceStripOptions(
  sessions: ReadonlyArray<SessionSummary>,
  workspaces: WorkspaceListValue | null,
  currentKey: string | undefined,
): WorkspaceFilterOption[] {
  if (workspaces === null) return [];
  const counts = new Map<string, number>();
  const known = new Set(workspaces.items.map((workspace) => workspace.workspaceId));
  for (const session of sessions) {
    const workspaceId = session.workspaceId;
    const key = workspaceId !== undefined && known.has(workspaceId) ? workspaceId : UNGROUPED_KEY;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const options: WorkspaceFilterOption[] = workspaces.items.map((workspace) => ({
    key: workspace.workspaceId,
    title: workspace.title,
    sessionCount: counts.get(workspace.workspaceId) ?? 0,
  }));
  const ungrouped = counts.get(UNGROUPED_KEY) ?? 0;
  if (ungrouped > 0 || currentKey === UNGROUPED_KEY) {
    options.push({ key: UNGROUPED_KEY, title: "未分组", sessionCount: ungrouped });
  }
  return options;
}

/** Whether a group should start collapsed: the Ungrouped bucket grows unbounded. */
export function groupStartsCollapsed(group: SessionGroup, threshold = 30): boolean {
  return group.key === UNGROUPED_KEY && group.sessions.length > threshold;
}

// ---------------------------------------------------------------------------
// Per-workspace activity (home screen strip + picker)
// ---------------------------------------------------------------------------

/**
 * What is happening inside one workspace, stated without loading that
 * workspace's session page.
 *
 * Two different sources, deliberately kept distinguishable:
 *
 *  - `pending` is **exact for every workspace**. The phone holds the complete
 *    approval/question set (`pending/list` plus push frames, protocol §7.6) and
 *    every card carries its owning `workspaceId`, so nothing has to be inferred.
 *  - `running` is only knowable from the host. The session page loaded on the
 *    phone describes the CURRENT workspace alone (protocol §5.8.5), so
 *    `SessionSummary.running` can never answer "is anything running over
 *    there?". `workspace/list.runningCount` is what makes that answer
 *    possible; `undefined` means the host does not publish it and the surface
 *    must stay silent instead of showing an invented zero.
 */
export interface WorkspaceActivity {
  /** Running sessions, or `undefined` when this host cannot report a count. */
  running?: number;
  /** Approval/question cards waiting on the user; always exact. */
  pending: number;
}

/** Activity for every workspace, plus the whole-computer totals. */
export interface WorkspaceActivityIndex {
  /** Keyed by workspace id (and {@link UNGROUPED_KEY} when it is current). */
  byKey: Map<string, WorkspaceActivity>;
  /**
   * Totals across the registered workspaces.
   *
   * `running` is `undefined` unless EVERY registered workspace could be counted,
   * because a partial sum reads as a smaller truth than the real one: showing
   * "2 运行中" while three more workspaces are unknown would be a lie the user
   * cannot detect. `pending` is always exact (see {@link WorkspaceActivity}).
   */
  total: WorkspaceActivity;
}

/**
 * A host count, or `undefined` when it is not a usable number.
 *
 * `workspace/list` items cross the wire as-is (the client only checks that
 * `items` is an array), so a malformed `runningCount` from a buggy host must not
 * reach a badge: `"3"` or a negative number would otherwise render as text or
 * silently poison the total. Anything unusable is treated exactly like an
 * absent field — the surface stays silent.
 */
function hostCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Derive per-workspace activity for the strip and the picker sheet.
 *
 * `sessions` is whatever page the store currently holds — the current
 * workspace's rows only. It is used solely as a fallback for the CURRENT
 * workspace on hosts that predate `workspace/list.runningCount`, which is the
 * same figure the session header already derives from those rows.
 *
 * `actionablePending` must be the same card set the pending centre shows, so the
 * workspace rows can never disagree with the approval list about what is waiting.
 */
export function workspaceActivity(
  sessions: ReadonlyArray<SessionSummary>,
  actionablePending: ReadonlyArray<PendingWorkspaceMember>,
  workspaces: WorkspaceListValue | null,
  currentKey: string | undefined,
): WorkspaceActivityIndex {
  const known = new Set(workspaces?.items.map((workspace) => workspace.workspaceId) ?? []);

  /** Loaded running rows, bucketed exactly like every other workspace count. */
  const loadedRunning = new Map<string, number>();
  for (const session of sessions) {
    if (session.running !== true) continue;
    const key = session.workspaceId !== undefined && known.has(session.workspaceId) ? session.workspaceId : UNGROUPED_KEY;
    loadedRunning.set(key, (loadedRunning.get(key) ?? 0) + 1);
  }

  const pending = new Map<string, number>();
  for (const card of actionablePending) {
    const key = card.workspaceId !== undefined && known.has(card.workspaceId) ? card.workspaceId : UNGROUPED_KEY;
    pending.set(key, (pending.get(key) ?? 0) + 1);
  }

  const byKey = new Map<string, WorkspaceActivity>();
  let runningTotal = 0;
  let runningComplete = workspaces !== null;
  for (const workspace of workspaces?.items ?? []) {
    const key = workspace.workspaceId;
    // The host's count is complete. The loaded page is only a LOWER BOUND: it is
    // paginated (protocol §5.8.5), so zero loaded running rows does not prove the
    // workspace is idle — a running session may sit on a later page. It is used
    // only when it observed something, and only for the current workspace, which
    // is the sole page the phone actually holds.
    const loaded = key === currentKey ? loadedRunning.get(key) ?? 0 : 0;
    const running = hostCount(workspace.runningCount) ?? (loaded > 0 ? loaded : undefined);
    if (running === undefined) runningComplete = false;
    else runningTotal += running;
    byKey.set(key, { ...(running === undefined ? {} : { running }), pending: pending.get(key) ?? 0 });
  }

  // Ungrouped is not a registered workspace, so it has no host-side count. It is
  // only ever described while it is the current scope (the one case where the
  // loaded page really is its membership) — matching `workspaceStripOptions`.
  if (currentKey === UNGROUPED_KEY) {
    const running = loadedRunning.get(UNGROUPED_KEY) ?? 0;
    runningTotal += running;
    byKey.set(UNGROUPED_KEY, { running, pending: pending.get(UNGROUPED_KEY) ?? 0 });
  }

  const pendingTotal = [...pending.values()].reduce((sum, value) => sum + value, 0);
  return {
    byKey,
    total: {
      ...(runningComplete ? { running: runningTotal } : {}),
      pending: pendingTotal,
    },
  };
}

/** Resolve which Workspace a new session will join, for the composer/sheet copy. */
export function pendingCreateWorkspace(
  remembered: string | undefined,
  workspaces: WorkspaceListValue | null,
): WorkspaceSummary | undefined {
  if (workspaces === null) return undefined;
  const targetId = resolveCurrentWorkspace(remembered, workspaces);
  if (targetId === undefined) return undefined;
  return workspaces.items.find((workspace) => workspace.workspaceId === targetId);
}

/** One-line label for the new-session target ("dsh_mobie" / "未分组" / "电脑默认"). */
export function createWorkspaceLabel(
  remembered: string | undefined,
  workspaces: WorkspaceListValue | null,
): string {
  if (remembered === UNGROUPED_KEY) return "未分组";
  if (workspaces === null) return "电脑默认";
  const target = pendingCreateWorkspace(remembered, workspaces);
  if (target !== undefined) return target.title;
  return remembered !== undefined ? "未分组" : "电脑默认";
}

// ---------------------------------------------------------------------------
// Pending-centre grouping (protocol §5.8 / §7.6)
// ---------------------------------------------------------------------------/** Minimal shape of a pending card this module needs. */
export interface PendingWorkspaceMember {
  workspaceId?: string;
}

export interface PendingGroup<Card extends PendingWorkspaceMember> {
  key: string;
  title: string;
  path?: string;
  cards: Card[];
}

/** Compact display path for a Workspace subtitle ("…/projects/mobile"). */
export function shortWorkspacePath(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join("/")}`;
}

/**
 * Group pending cards by the Workspace their session belongs to.
 *
 * The bridge derives `workspaceId` for pending frames too, so the approval
 * centre groups exactly like the session list. Cards whose session is not
 * accounted land under Ungrouped, never dropped.
 */
export function groupPendingByWorkspace<Card extends PendingWorkspaceMember>(
  cards: ReadonlyArray<Card>,
  workspaces: WorkspaceListValue | null,
): PendingGroup<Card>[] {
  if (workspaces === null || workspaces.items.length === 0) {
    return cards.length === 0 ? [] : [{ key: UNGROUPED_KEY, title: "未分组", cards: [...cards] }];
  }
  const buckets = new Map<string, Card[]>();
  const known = new Set(workspaces.items.map((workspace) => workspace.workspaceId));
  for (const card of cards) {
    const key = card.workspaceId !== undefined && known.has(card.workspaceId) ? card.workspaceId : UNGROUPED_KEY;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [card]);
    else bucket.push(card);
  }
  const groups: PendingGroup<Card>[] = [];
  for (const workspace of workspaces.items) {
    const members = buckets.get(workspace.workspaceId) ?? [];
    if (members.length === 0) continue;
    groups.push({ key: workspace.workspaceId, title: workspace.title, path: workspace.path, cards: members });
  }
  const ungrouped = buckets.get(UNGROUPED_KEY) ?? [];
  if (ungrouped.length > 0) groups.push({ key: UNGROUPED_KEY, title: "未分组", cards: ungrouped });
  return groups;
}
