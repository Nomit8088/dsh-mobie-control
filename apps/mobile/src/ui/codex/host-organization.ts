/**
 * Pure rules for the computer-order surface (需求 1：设置页拖拽排序 + 首页同步).
 *
 * Kept free of React / React Native imports — like `session-organization.ts` and
 * `view-model.ts` — so the reorder gate, the drop maths and the resulting order
 * can be unit tested with plain `node`.
 *
 * The App owns this order: it is the persisted `index` array of the host store
 * (contracts/host.ts `reorder`), and `state.hosts` is a projection of it. Nothing
 * here talks to the bridge — reordering computers is a phone-local preference.
 */
import { dropBeforeSessionId } from "./session-organization.ts";

/**
 * Row pitch used until a row reports its layout. Only the drop preview and the
 * pixel→slot maths depend on it; the real value arrives with `onLayout`.
 */
export const DEFAULT_HOST_ROW_STEP = 88;

/**
 * Move `hostId` in front of `beforeHostId`, mirroring the bridge's
 * `reorderContainer()` (packages/dsh-mobile-bridge/src/sessions.ts) exactly, so
 * both ends read 「顺序」 by the same rule:
 *
 * - `beforeHostId` omitted means "move to the end";
 * - `beforeHostId === hostId` is a no-op, never an accidental move to the end;
 * - an unknown `beforeHostId` appends, same as `indexOf() === -1` on the bridge;
 * - an unknown `hostId` changes nothing (there is nothing to move).
 *
 * Always returns a **new array**, so callers can compare it with the previous
 * order by reference-free equality ({@link isSameHostOrder}) to tell a real
 * change from a no-op.
 */
export function reorderHostIds(
  ordered: ReadonlyArray<string>,
  hostId: string,
  beforeHostId?: string,
): string[] {
  if (!ordered.includes(hostId)) return [...ordered];
  if (beforeHostId === hostId) return [...ordered];
  const without = ordered.filter((id) => id !== hostId);
  if (beforeHostId === undefined) return [...without, hostId];
  const index = without.indexOf(beforeHostId);
  if (index === -1) return [...without, hostId];
  return [...without.slice(0, index), hostId, ...without.slice(index)];
}

/** Whether two orders mean the same sequence (length + every element). */
export function isSameHostOrder(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * The `beforeHostId` a drop means, or `undefined` when the drop changes nothing.
 *
 * `targetIndex` is the **final index** the row should occupy (same meaning as
 * `dropTargetIndex` gives it for sessions), so the returned follower replays into
 * exactly that slot. The derivation is shared with the session list via
 * `dropBeforeSessionId` — one rule, two lists.
 */
export function beforeHostIdFromDrop(
  ordered: ReadonlyArray<string>,
  hostId: string,
  targetIndex: number,
): string | undefined {
  return dropBeforeSessionId(ordered, hostId, targetIndex);
}

/**
 * Final slot for a gesture that carried the dragged row `dRow` rows down
 * (positive) or up (negative) — the uniform-height case, delegated to the same
 * clamp the session list uses.
 */
export function dropHostTargetIndex(sourceIndex: number, dRow: number, count: number): number {
  if (count <= 0) return 0;
  const raw = sourceIndex + Math.trunc(dRow);
  return Math.min(count - 1, Math.max(0, raw));
}

/**
 * Final slot when rows are **not** uniform height (host rows wrap to two lines
 * and the list separates its cards with a gap).
 *
 * The dragged row's centre starts at the centre of its own box and travels with
 * the finger; every neighbour whose centre it reaches or passes is crossed, so
 * the row lands where the centre ended up. Reaching a neighbour's centre exactly
 * counts as crossing it, which makes a deliberate one-row drag behave like the
 * session list's `round(deltaY / rowStep)` instead of snapping back.
 *
 * `heights` are measured per row by `onLayout`, `gap` is the list's inter-card
 * spacing, so a neighbour's centre sits {@link hostRowPitch} below this row's
 * centre plus half its own height. `sourceIndex` is where the drag started and
 * `deltaY` the finger displacement in pixels. Missing/non-positive heights fall
 * back to {@link DEFAULT_HOST_ROW_STEP}, and the result is clamped to the list.
 */
export function dropHostTargetIndexFromCenters(
  heights: ReadonlyArray<number>,
  gap: number,
  sourceIndex: number,
  deltaY: number,
): number {
  const count = heights.length;
  if (count === 0) return 0;
  const centerOf = (index: number): number => {
    let top = 0;
    for (let i = 0; i < index; i += 1) top += hostRowPitch(heights[i] ?? DEFAULT_HOST_ROW_STEP, gap);
    return top + safeHostRowHeight(heights[index]) / 2;
  };
  const source = Math.min(Math.max(Math.trunc(sourceIndex), 0), count - 1);
  const center = centerOf(source) + deltaY;
  let target = source;
  while (target < count - 1 && center >= centerOf(target + 1)) target += 1;
  while (target > 0 && center <= centerOf(target - 1)) target -= 1;
  return target;
}

/** A usable row height: measured rows only, with the documented fallback. */
function safeHostRowHeight(height: number | undefined): number {
  return height !== undefined && Number.isFinite(height) && height > 0 ? height : DEFAULT_HOST_ROW_STEP;
}

/**
 * Row pitch: one card plus the gap that follows it in the list.
 *
 * This is the distance everything must use when converting between pixels and
 * row slots — the centre maths, the "make way" shift, and the drag's edge
 * autoscroll step. Using a bare card height instead under-counts by one gap per
 * row, which on a two-line row is a systematic fraction-of-a-row error that
 * grows with the list length.
 */
export function hostRowPitch(height: number | undefined, gap: number): number {
  const spacing = Number.isFinite(gap) && gap > 0 ? gap : 0;
  return safeHostRowHeight(height) + spacing;
}

/**
 * Whether long-press reorder is offered for the computer list at all.
 *
 * One computer has no order to change, so the grip stays inert (and the hint says
 * so) instead of starting a drag that can only snap back.
 */
export function canReorderHosts(count: number): boolean {
  return count > 1;
}

/**
 * The subtitle the computer list shows under its header.
 *
 * The drag affordance is the grip, and a grip cannot reorder one row — so with a
 * single computer the list used to say only 「共 1 台电脑」 and never mention the
 * feature. Users read that as the feature being absent. Every branch states the
 * count **and** how the order is edited, so the affordance is documented
 * whatever the state.
 */
export function hostsHint(count: number): string {
  if (count <= 0) return "尚未配对电脑";
  if (count === 1) return "共 1 台电脑 · 再配对一台后即可长按左侧手柄排序";
  return `共 ${String(count)} 台电脑 · 长按左侧手柄可排序，首页电脑栏同步`;
}
