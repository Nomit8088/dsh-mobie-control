/**
 * Pure rules for the home screen's session organisation surface
 * (docs/shared/protocol.md §5.8).
 *
 * Kept free of React / React Native imports — like `view-model.ts` and
 * `store/logic.ts` — so the archived-filter menu, the reorder gate and the
 * drop-target derivation can be unit tested with `node --test`.
 *
 * The bridge owns persistence and ordering; this module only decides what the
 * UI offers and which `beforeSessionId` a drop means.
 */
import type { ArchivedFilter, SessionSummary } from "@dsh-mobile/protocol";

/** One row of the 「筛选会话」 sheet. */
export interface ArchivedFilterOption {
  mode: ArchivedFilter;
  /** Sheet row title; the default (hide) row is the short form. */
  label: string;
  /** Backwards-compatible alias of {@link label}. */
  title: string;
}

/**
 * The three archive-visibility modes, in sheet order (reference screenshot 二).
 *
 * `hide` is the default and keeps v1 behaviour, so it is also the only row whose
 * label needs no parenthetical explanation.
 */
export const ARCHIVED_FILTER_OPTIONS: readonly ArchivedFilterOption[] = [
  { mode: "hide", label: "隐藏已归档", title: "隐藏已归档" },
  { mode: "show", label: "全部对话（显示已归档）", title: "全部对话（显示已归档）" },
  { mode: "only", label: "仅显示已归档", title: "仅显示已归档" },
];

/** Label for one mode; unknown modes fall back to the `hide` copy. */
export function archivedFilterLabel(mode: ArchivedFilter): string {
  return ARCHIVED_FILTER_OPTIONS.find((option) => option.mode === mode)?.label ?? "隐藏已归档";
}

/** The sheet row title for one mode, with no parenthetical shortening. */
export function archivedFilterRawLabel(mode: ArchivedFilter): string {
  return ARCHIVED_FILTER_OPTIONS.find((option) => option.mode === mode)?.title ?? "隐藏已归档";
}

/** Whether the selected row has no effect (no trailing status dot in the header). */
export function isDefaultArchivedFilter(mode: ArchivedFilter): boolean {
  return mode === "hide";
}

/**
 * Whether the dragged row may be dropped on `groupKey`.
 *
 * Drag is confined to one workspace group, and a drop into the Ungrouped bucket
 * is allowed: the bridge stores manual order for it under its own container.
 */
export function canDropIntoGroup(sourceGroupKey: string, groupKey: string): boolean {
  return sourceGroupKey === groupKey;
}

/**
 * Final index the dragged row should occupy after a drop that carries it `dRow`
 * rows down (positive) or up (negative) from `sourceIndex`.
 *
 * "Final index" is the index in the list *after* the move, so a one-row downward
 * drag lands on `sourceIndex + 1` (starting from `[a,b,c,d]`, dragging `a` one row
 * down yields `[b,a,c,d]`, where `a` sits at index 1). `dropBeforeSessionId` reads
 * this argument with exactly that meaning.
 *
 * The result is clamped to the group: dragging past either end parks the row on
 * the first/last slot instead of reporting an out-of-range target.
 */
export function dropTargetIndex(sourceIndex: number, dRow: number, count: number): number {
  if (count <= 0) return 0;
  const raw = sourceIndex + Math.trunc(dRow);
  return Math.min(count - 1, Math.max(0, raw));
}

/** Cross the midpoints between measured row centres; titles may wrap. */
export function sessionDropTarget(heights: readonly number[], sourceIndex: number, deltaY: number): number {
  if (heights.length === 0) return 0;
  const safe = heights.map((height) => Number.isFinite(height) && height > 0 ? height : 76);
  const centers: number[] = [];
  let top = 0;
  for (const height of safe) { centers.push(top + height / 2); top += height; }
  const source = Math.max(0, Math.min(sourceIndex, safe.length - 1));
  const center = centers[source]! + deltaY;
  let target = source;
  while (target < safe.length - 1 && center >= (centers[target]! + centers[target + 1]!) / 2) target += 1;
  while (target > 0 && center < (centers[target - 1]! + centers[target]!) / 2) target -= 1;
  return target;
}

/**
 * The `beforeSessionId` a drop means, or `undefined` when the drop changes nothing.
 *
 * `ordered` is the group's current order *including* the dragged row, and
 * `targetIndex` is the **final index** the row should occupy (see
 * {@link dropTargetIndex}): replaying the returned follower leaves the row exactly
 * there.
 *
 * The row is removed first and then inserted at index `targetIndex` of the reduced
 * array — no direction-dependent adjustment. Inserting *before* `ordered[targetIndex]`
 * is what lands the row on final index `targetIndex`, because removing it already
 * shifted the rows below it left by one.
 *
 * An insertion point at or past the end of the reduced array means the row lands at
 * the group's end, which the protocol expresses by omitting `beforeSessionId`: the
 * same `undefined` a no-op returns, because reordering onto the current position is
 * not a change. Callers that need to tell the two apart compare `targetIndex` with
 * the row's current index (as `handleDragEnd` does) before calling the host.
 */
export function dropBeforeSessionId(
  ordered: ReadonlyArray<string>,
  draggedSessionId: string,
  targetIndex: number,
): string | undefined {
  const sourceIndex = ordered.indexOf(draggedSessionId);
  if (sourceIndex < 0) return undefined;
  const slot = Math.min(Math.max(targetIndex, 0), ordered.length - 1);
  // Dropping onto the slot the row already occupies changes nothing.
  if (slot === sourceIndex) return undefined;
  const without = [...ordered.slice(0, sourceIndex), ...ordered.slice(sourceIndex + 1)];
  // `slot` indexes the original array: inserting before `ordered[slot]` puts the
  // row at final index `slot` after the removal shifted things left.
  const insertAt = slot;
  if (insertAt >= without.length) return undefined; // end of the group
  const follower = without[insertAt];
  if (follower === undefined || follower === draggedSessionId) return undefined;
  return follower;
}

/**
 * Whether long-press reorder is offered for the whole list.
 *
 * The host must advertise `session/reorder`; an active search result keeps the
 * upstream relevance order (`session/search` never re-sorts), so dragging is
 * disabled while a query is present.
 *
 * This gates **dragging only**. The grip itself stays visible because it is also
 * the session menu's only entry point, so pin/rename/fork/archive stay reachable
 * while searching (T5-F3).
 */
export function canReorderGroup(options: {
  reorderCapability: boolean;
  searching: boolean;
}): boolean {
  return options.reorderCapability && !options.searching;
}

/** Whether the pin/unpin row is offered for this session. */
export function canPinSession(options: { pinCapability: boolean }): boolean {
  return options.pinCapability;
}

/** Whether the archive/unarchive row is offered for this session. */
export function canArchiveSession(options: { archiveCapability: boolean }): boolean {
  return options.archiveCapability;
}

/**
 * Whether the 「筛选会话」 button is shown at all.
 *
 * A host that advertises no archive collection (no `workspace/list`) has no
 * archived rows to filter, so the control is hidden rather than shown inert.
 */
export function showArchivedFilterButton(options: { workspacesAvailable: boolean }): boolean {
  return options.workspacesAvailable;
}

/**
 * Whether a row must render as archived (dimmed title + 「已归档」 badge).
 *
 * Deliberately independent of {@link ArchivedFilter}: the flag is a property of
 * the row itself. If a filter switch fails and the host keeps serving the rows it
 * returned for the previous mode, those stale archived rows must still be marked
 * as archived rather than passing for ordinary sessions (T5-F2).
 */
export function isArchivedSession(session: Pick<SessionSummary, "archived">): boolean {
  return session.archived === true;
}

/**
 * Defensive re-application of the archived-row visibility to the rows already
 * held in memory.
 *
 * The bridge owns the filter (protocol §5.8.2) and `session/list` is requested
 * with the current mode, so a *successful* read never needs this. The reason it
 * exists anyway: a refresh that FAILS keeps the previous rows on screen (the
 * store deliberately does not blank the list on a transient network error), so
 * after switching 全部对话 → 隐藏已归档 on an unstable connection the old rows —
 * archived ones included — stay visible until some later read succeeds. Users
 * read that as "the filter is broken", which is exactly the reported symptom.
 *
 * `archived` is a property of each row, set by the bridge whenever it returns an
 * archived row (it is never inferred here), so re-projecting it locally can only
 * remove rows the host already labelled. `hide`/`only` are therefore safe to
 * apply again; `show` keeps everything.
 */
export function applyArchivedFilter<T extends Pick<SessionSummary, "archived">>(
  sessions: ReadonlyArray<T>,
  mode: ArchivedFilter,
): T[] {
  if (mode === "show") return [...sessions];
  return sessions.filter((session) => (mode === "only" ? session.archived === true : session.archived !== true));
}

export interface SessionReorderTargets {
  readonly moveUp: { readonly beforeSessionId: string | undefined } | null;
  readonly moveDown: { readonly beforeSessionId: string | undefined } | null;
  readonly moveToTop: { readonly beforeSessionId: string | undefined } | null;
  readonly moveToBottom: { readonly beforeSessionId: undefined } | null;
}

/** Derive legal manual-move targets for one session inside its workspace/pin/archive peer group. */
export function sessionReorderTargets<
  T extends { readonly sessionId: string; readonly workspaceId?: string; readonly pinned?: boolean; readonly archived?: boolean },
>(rows: ReadonlyArray<T>, sessionId: string): SessionReorderTargets {
  const current = rows.find((row) => row.sessionId === sessionId);
  if (!current) return { moveUp: null, moveDown: null, moveToTop: null, moveToBottom: null };
  const peers = rows
    .filter(
      (row) =>
        row.workspaceId === current.workspaceId &&
        Boolean(row.pinned) === Boolean(current.pinned) &&
        Boolean(row.archived) === Boolean(current.archived),
    )
    .map((row) => row.sessionId);
  const index = peers.indexOf(sessionId);
  if (index < 0 || peers.length <= 1) return { moveUp: null, moveDown: null, moveToTop: null, moveToBottom: null };
  return {
    moveUp: index > 0 ? { beforeSessionId: dropBeforeSessionId(peers, sessionId, index - 1) } : null,
    moveDown: index < peers.length - 1 ? { beforeSessionId: dropBeforeSessionId(peers, sessionId, index + 1) } : null,
    moveToTop: index > 0 ? { beforeSessionId: dropBeforeSessionId(peers, sessionId, 0) } : null,
    moveToBottom: index < peers.length - 1 ? { beforeSessionId: undefined } : null,
  };
}

/**
 * Re-project the host's authoritative archived set onto the rows on screen.
 *
 * `workspace/list.archivedSessionIds` is the host's own set (protocol §5.8.2), so
 * it outranks the per-row `archived` flag: a row the host has archived must not
 * keep showing as an ordinary session, and a row the host has unarchived must not
 * keep looking archived. An absent set means the host does not publish one, and
 * the row flags stay authoritative in that case.
 *
 * This is the difference between "the filter is broken" and "the filter is right":
 * a refresh that failed keeps the previous rows, and only the authoritative set
 * can say which of them are still visible.
 */
export function applyArchivedSet<T extends Pick<SessionSummary, "sessionId" | "archived">>(
  sessions: ReadonlyArray<T>,
  mode: ArchivedFilter,
  archivedSessionIds: readonly string[] | undefined,
): T[] {
  if (archivedSessionIds === undefined) return applyArchivedFilter(sessions, mode);
  const archived = new Set(archivedSessionIds);
  const marked: T[] = sessions.map((session) => {
    // The host never sends `archived: false`; a row that is not archived must
    // not carry the key at all, exactly like the bridge's own rows.
    if (!archived.has(session.sessionId)) {
      const { archived: _ignored, ...rest } = session;
      void _ignored;
      return rest as T;
    }
    return { ...session, archived: true } as T;
  });
  return applyArchivedFilter(marked, mode);
}
