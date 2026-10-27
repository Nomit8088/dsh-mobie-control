/**
 * Pure-logic coverage for the home screen's session organisation surface
 * (docs/archive/handoff/2026-10-21-session-organization.md §4.3, §4.4).
 *
 * The React components themselves need a device renderer, so the decisions worth
 * locking down — sheet copy and order, dragging eligibility, and the
 * `beforeSessionId` a drop resolves to — live in `session-organization.ts` and
 * are asserted here.
 *
 * The drop tests below assert the **complete resulting order**, not just the
 * returned id. An earlier revision asserted only the follower and thereby froze
 * an off-by-one that made every downward drag a no-op (T5-F1); replaying the
 * follower the way the host does is the only way to catch that class of bug.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  ARCHIVED_FILTER_OPTIONS,
  applyArchivedFilter,
  archivedFilterLabel,
  archivedFilterRawLabel,
  canDropIntoGroup,
  canReorderGroup,
  dropBeforeSessionId,
  dropTargetIndex,
  isArchivedSession,
  isDefaultArchivedFilter,
  showArchivedFilterButton,
} from "../src/ui/codex/session-organization.ts";

/**
 * Apply a drop the way the host does (docs/handoff §1.2): `beforeSessionId` names
 * the row the moved session is inserted *in front of*; omitting it appends. The
 * assertions below therefore check the order a user ends up seeing, not the
 * intermediate string.
 */
function applyDrop(ordered, draggedId, beforeSessionId) {
  const without = ordered.filter((id) => id !== draggedId);
  if (beforeSessionId === undefined) return [...without, draggedId];
  const at = without.indexOf(beforeSessionId);
  assert.notEqual(at, -1, `beforeSessionId ${beforeSessionId} must exist in the group`);
  return [...without.slice(0, at), draggedId, ...without.slice(at)];
}

/**
 * Move `draggedId` to `targetIndex` and assert the row really lands there, which
 * is the property that pins `dropTargetIndex` to "the final index".
 *
 * `dropBeforeSessionId` returns `undefined` both for "append" and for "nothing
 * changed", so the caller's own no-op test (target === source) disambiguates —
 * exactly as the screen's `handleDragEnd` does before it calls the host.
 */
function assertLandsAt(ordered, draggedId, targetIndex) {
  const slot = Math.min(Math.max(targetIndex, 0), ordered.length - 1);
  const sourceIndex = ordered.indexOf(draggedId);
  const beforeSessionId = dropBeforeSessionId(ordered, draggedId, targetIndex);
  const expected = [...ordered];
  expected.splice(sourceIndex, 1);
  expected.splice(slot, 0, draggedId);
  // A same-slot drop is a no-op: no request is sent and the order is untouched.
  const moved = slot === sourceIndex
    ? [...ordered]
    : applyDrop(ordered, draggedId, beforeSessionId);
  assert.deepEqual(moved, expected, `drag ${draggedId} to final index ${String(targetIndex)}`);
  assert.equal(moved.indexOf(draggedId), slot, "the row ends up where it was dropped");
  return moved;
}

test("archive filter sheet lists the three reference modes in order with the default labelled short", () => {
  assert.deepEqual(
    ARCHIVED_FILTER_OPTIONS.map((option) => option.mode),
    ["hide", "show", "only"],
  );
  assert.equal(archivedFilterLabel("hide"), "隐藏已归档");
  assert.equal(archivedFilterLabel("show"), "全部对话（显示已归档）");
  assert.equal(archivedFilterLabel("only"), "仅显示已归档");
  assert.equal(archivedFilterRawLabel("show"), "全部对话（显示已归档）");
});

test("only the default mode keeps the header status dot hidden", () => {
  assert.equal(isDefaultArchivedFilter("hide"), true);
  assert.equal(isDefaultArchivedFilter("show"), false);
  assert.equal(isDefaultArchivedFilter("only"), false);
});

test("a host without a workspace registry hides the filter button", () => {
  assert.equal(showArchivedFilterButton({ workspacesAvailable: true }), true);
  assert.equal(showArchivedFilterButton({ workspacesAvailable: false }), false);
});

test("drop target is the final index, clamped to the group and rounding fractional rows", () => {
  // A one-row downward drag lands one slot later, not two.
  assert.equal(dropTargetIndex(0, 1, 4), 1);
  assert.equal(dropTargetIndex(2, 1, 5), 3);
  assert.equal(dropTargetIndex(2, -1, 5), 1);
  assert.equal(dropTargetIndex(2, 0, 5), 2);
  assert.equal(dropTargetIndex(0, -4, 5), 0);
  assert.equal(dropTargetIndex(4, 9, 5), 4);
  assert.equal(dropTargetIndex(2, 1.9, 5), 3);
  assert.equal(dropTargetIndex(0, 0, 0), 0);
});

test("ABCD regression: dragging down one row actually moves it (T5-F1)", () => {
  const ordered = ["a", "b", "c", "d"];
  // The reported defect: this produced ABCD, i.e. the row snapped back.
  assert.deepEqual(assertLandsAt(ordered, "a", dropTargetIndex(0, 1, 4)), ["b", "a", "c", "d"]);
  // The row lands before the row that followed the target slot, so `c` here.
  assert.equal(dropBeforeSessionId(ordered, "a", 1), "c");
  // A row that is not first behaved the same way.
  assert.deepEqual(assertLandsAt(ordered, "b", dropTargetIndex(1, 1, 4)), ["a", "c", "b", "d"]);
  assert.equal(dropBeforeSessionId(ordered, "b", 2), "d");
});

test("ABCD regression: dragging down two rows lands on the requested slot (T5-F1)", () => {
  const ordered = ["a", "b", "c", "d"];
  // The second reported symptom: this only moved one slot, i.e. BACD.
  assert.deepEqual(assertLandsAt(ordered, "a", dropTargetIndex(0, 2, 4)), ["b", "c", "a", "d"]);
  assert.equal(dropBeforeSessionId(ordered, "a", 2), "d");
  assert.deepEqual(assertLandsAt(ordered, "b", dropTargetIndex(1, 2, 4)), ["a", "c", "d", "b"]);
});

test("ABCD regression: dragging up one row lands on the requested slot", () => {
  const ordered = ["a", "b", "c", "d"];
  assert.deepEqual(assertLandsAt(ordered, "d", dropTargetIndex(3, -1, 4)), ["a", "b", "d", "c"]);
  assert.equal(dropBeforeSessionId(ordered, "d", 2), "c");
  // Moving up to the very top.
  assert.deepEqual(assertLandsAt(ordered, "c", dropTargetIndex(2, -2, 4)), ["c", "a", "b", "d"]);
  assert.equal(dropBeforeSessionId(ordered, "c", 0), "a");
});

test("ABCD regression: dragging to the end appends", () => {
  const ordered = ["a", "b", "c", "d"];
  assert.deepEqual(assertLandsAt(ordered, "a", dropTargetIndex(0, 3, 4)), ["b", "c", "d", "a"]);
  assert.equal(dropBeforeSessionId(ordered, "a", 3), undefined);
  // Beyond the last slot clamps to "append" instead of failing.
  assert.deepEqual(assertLandsAt(ordered, "a", dropTargetIndex(0, 99, 4)), ["b", "c", "d", "a"]);
  assert.deepEqual(assertLandsAt(ordered, "b", dropTargetIndex(1, 99, 4)), ["a", "c", "d", "b"]);
});

test("every single-step drag swaps exactly the adjacent pair, in both directions", () => {
  const ordered = ["a", "b", "c", "d"];
  for (let index = 0; index < ordered.length; index += 1) {
    const id = ordered[index];
    if (index < ordered.length - 1) {
      const expected = [...ordered];
      expected[index] = ordered[index + 1];
      expected[index + 1] = id;
      assert.deepEqual(assertLandsAt(ordered, id, dropTargetIndex(index, 1, ordered.length)), expected, `down one from ${String(index)}`);
    }
    if (index > 0) {
      const expected = [...ordered];
      expected[index] = ordered[index - 1];
      expected[index - 1] = id;
      assert.deepEqual(assertLandsAt(ordered, id, dropTargetIndex(index, -1, ordered.length)), expected, `up one from ${String(index)}`);
    }
  }
});

test("every drag lands exactly on the slot the gesture reported", () => {
  const ordered = ["a", "b", "c", "d", "e"];
  for (let index = 0; index < ordered.length; index += 1) {
    for (let dRow = -(ordered.length - 1); dRow <= ordered.length - 1; dRow += 1) {
      const target = dropTargetIndex(index, dRow, ordered.length);
      const moved = assertLandsAt(ordered, ordered[index], target);
      assert.equal(moved.indexOf(ordered[index]), target, `${ordered[index]} target ${String(target)}`);
    }
  }
});

test("a drop that does not move the row, or an unknown row, is a no-op", () => {
  const ordered = ["a", "b", "c"];
  // Same slot: the resulting order is unchanged, so nothing is sent.
  assert.equal(dropBeforeSessionId(ordered, "b", 1), undefined);
  assert.deepEqual(assertLandsAt(ordered, "b", 1), ["a", "b", "c"]);
  // Past either end clamps to the first/last slot instead of failing silently.
  assert.equal(dropBeforeSessionId(ordered, "b", -5), "a");
  assert.deepEqual(assertLandsAt(ordered, "b", -5), ["b", "a", "c"]);
  assert.deepEqual(assertLandsAt(ordered, "b", 9), ["a", "c", "b"]);
  // Dropping the row onto its own current successor swaps the pair, so the
  // follower is that successor's own follower.
  assert.equal(dropBeforeSessionId(ordered, "a", 1), "c");
  assert.deepEqual(assertLandsAt(ordered, "a", 1), ["b", "a", "c"]);
  assert.equal(dropBeforeSessionId(ordered, "missing", 0), undefined);
  assert.equal(dropBeforeSessionId([], "a", 0), undefined);
});

test("dragging needs the reorder capability, an empty query, and the same group", () => {
  assert.equal(canReorderGroup({ reorderCapability: true, searching: false }), true);
  assert.equal(canReorderGroup({ reorderCapability: false, searching: false }), false);
  assert.equal(canReorderGroup({ reorderCapability: true, searching: true }), false);
  assert.equal(canDropIntoGroup("ws-app", "ws-app"), true);
  assert.equal(canDropIntoGroup("ws-app", "ws-docs"), false);
  // Ungrouped sessions sort too: the bridge keeps manual order for that bucket.
  assert.equal(canDropIntoGroup("__ungrouped__", "__ungrouped__"), true);
});

test("archived styling follows the row's own flag, not the active filter (T5-F2)", () => {
  // A stale archived row left over from a failed switch back to `hide` must still
  // render as archived, so the predicate takes no mode argument at all.
  assert.equal(isArchivedSession({ archived: true }), true);
  assert.equal(isArchivedSession({ archived: false }), false);
  assert.equal(isArchivedSession({}), false);
});

// ---------------------------------------------------------------------------
// Defensive re-application of the archived filter (首页「隐藏已归档」仍显示已归档)
// ---------------------------------------------------------------------------

test("applyArchivedFilter re-hides archived rows a failed refresh left on screen", () => {
  // Regression for the reported symptom: the user picks 隐藏已归档, the bridge
  // read fails, the store keeps the previous rows (by design — a transient
  // network error must not blank the list), and the archived ones stay visible.
  // Re-projecting the host's own per-row flag fixes that without a round trip.
  const rows = [
    { sessionId: "s_plain" },
    { sessionId: "s_archived", archived: true },
    { sessionId: "s_plain2" },
  ];
  assert.deepEqual(applyArchivedFilter(rows, "hide").map((row) => row.sessionId), ["s_plain", "s_plain2"]);
  // `show` must keep everything, archived rows included.
  assert.deepEqual(applyArchivedFilter(rows, "show").map((row) => row.sessionId), ["s_plain", "s_archived", "s_plain2"]);
  // `only` is the mirror image of `hide`.
  assert.deepEqual(applyArchivedFilter(rows, "only").map((row) => row.sessionId), ["s_archived"]);
});

test("applyArchivedFilter never invents or clears the archived flag", () => {
  // A host that never sets `archived` (no workspace registry) must not lose rows
  // to `hide`: absence of the flag means "not archived", not "unknown".
  const rows = [{ sessionId: "a" }, { sessionId: "b", archived: false }];
  assert.deepEqual(applyArchivedFilter(rows, "hide").map((row) => row.sessionId), ["a", "b"]);
  assert.deepEqual(applyArchivedFilter(rows, "only"), []);
  // It is a pure projection: the input array and its rows are untouched.
  assert.equal(rows.length, 2);
  assert.deepEqual(applyArchivedFilter([], "hide"), []);
});
