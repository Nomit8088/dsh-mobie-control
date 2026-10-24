/**
 * Pure-logic coverage for the computer-order surface
 * (需求 1：设置页拖拽排序 + 首页同步).
 *
 * The React components need a device renderer, so the decisions worth locking
 * down — the resulting order, the drop semantics, the pixel→slot maths for
 * variable-height rows, and the reorder gate — live in `host-organization.ts`
 * and are asserted here.
 *
 * The host-side mirror of `reorderHostIds` is the bridge's `reorderContainer()`
 * (packages/dsh-mobile-bridge/src/sessions.ts). The phone must reproduce it
 * exactly, otherwise the two ends read 「顺序」 differently, so the shared cases
 * below assert the same outputs both sides must produce.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_HOST_ROW_STEP,
  beforeHostIdFromDrop,
  canReorderHosts,
  dropHostTargetIndex,
  dropHostTargetIndexFromCenters,
  hostRowPitch,
  hostsHint,
  isSameHostOrder,
  reorderHostIds,
} from "../src/ui/codex/host-organization.ts";

/** Apply a `beforeHostId` the way the host store does: insert in front, or append. */
function applyBefore(ordered, hostId, beforeHostId) {
  const without = ordered.filter((id) => id !== hostId);
  if (beforeHostId === undefined) return [...without, hostId];
  const at = without.indexOf(beforeHostId);
  assert.notEqual(at, -1, `beforeHostId ${beforeHostId} must exist in the list`);
  return [...without.slice(0, at), hostId, ...without.slice(at)];
}

// ---------------------------------------------------------------------------
// reorderHostIds — the bridge's reorderContainer() semantics
// ---------------------------------------------------------------------------

test("reorderHostIds moves a computer in front of the anchor", () => {
  assert.deepEqual(reorderHostIds(["a", "b", "c", "d"], "a", "c"), ["b", "a", "c", "d"]);
  assert.deepEqual(reorderHostIds(["a", "b", "c", "d"], "d", "b"), ["a", "d", "b", "c"]);
  assert.deepEqual(reorderHostIds(["a", "b", "c", "d"], "b", "a"), ["b", "a", "c", "d"]);
});

test("reorderHostIds with no anchor moves to the end", () => {
  assert.deepEqual(reorderHostIds(["a", "b", "c"], "a"), ["b", "c", "a"]);
  assert.deepEqual(reorderHostIds(["a", "b", "c"], "c"), ["a", "b", "c"]);
});

test("reorderHostIds treats the self-anchor as a no-op, not as append", () => {
  // bridge: `if (beforeSessionId === sessionId) return [...members]`.
  assert.deepEqual(reorderHostIds(["a", "b", "c"], "b", "b"), ["a", "b", "c"]);
  // Without that guard a filter-then-insert reading of "b in front of b" would
  // fall through to the append branch and silently move b to the end.
  assert.notDeepEqual(reorderHostIds(["a", "b", "c"], "b", "b"), ["a", "c", "b"]);
  assert.deepEqual(reorderHostIds(["a", "b", "c"], "b"), ["a", "c", "b"]);
});

test("reorderHostIds appends for an unknown anchor and is inert for an unknown row", () => {
  // Unknown anchor mirrors `indexOf() === -1` on the bridge.
  assert.deepEqual(reorderHostIds(["a", "b", "c"], "a", "zzz"), ["b", "c", "a"]);
  // An unknown row is NOT inserted: unlike the bridge (which receives a session
  // the host just confirmed), a host reorder may never invent a computer —
  // HostStore.reorder rejects an order containing an unknown id.
  assert.deepEqual(reorderHostIds(["a", "b", "c"], "missing", "a"), ["a", "b", "c"]);
  assert.deepEqual(reorderHostIds(["a", "b", "c"], "missing"), ["a", "b", "c"]);
  assert.deepEqual(reorderHostIds([], "a"), []);
});

test("reorderHostIds always returns a new array and never mutates its input", () => {
  const ordered = ["a", "b", "c"];
  const frozen = [...ordered];
  const moved = reorderHostIds(ordered, "a", "c");
  assert.notEqual(moved, ordered, "the result is a fresh array");
  assert.deepEqual(ordered, frozen, "the input order is untouched");
  assert.deepEqual(moved, ["b", "a", "c"]);
});

test("reorderHostIds keeps every computer exactly once", () => {
  const ordered = ["a", "b", "c", "d", "e"];
  for (const hostId of ordered) {
    for (const before of [...ordered, undefined]) {
      const moved = reorderHostIds(ordered, hostId, before);
      assert.equal(moved.length, ordered.length, "no computer is dropped or duplicated");
      assert.deepEqual([...moved].sort(), [...ordered].sort(), "same set as before");
    }
  }
});

// ---------------------------------------------------------------------------
// isSameHostOrder
// ---------------------------------------------------------------------------

test("isSameHostOrder compares content, not identity", () => {
  assert.equal(isSameHostOrder(["a", "b"], ["a", "b"]), true);
  assert.equal(isSameHostOrder(["a", "b"], ["b", "a"]), false);
  assert.equal(isSameHostOrder(["a"], ["a", "b"]), false);
  assert.equal(isSameHostOrder([], []), true);
});

test("a drop onto the current slot is recognised as no change", () => {
  const ordered = ["a", "b", "c"];
  assert.equal(isSameHostOrder(ordered, reorderHostIds(ordered, "b", "b")), true);
  assert.equal(isSameHostOrder(ordered, reorderHostIds(ordered, "c")), true);
  assert.equal(isSameHostOrder(ordered, reorderHostIds(ordered, "a", "b")), true);
  assert.equal(isSameHostOrder(ordered, reorderHostIds(ordered, "missing", "a")), true);
});

// ---------------------------------------------------------------------------
// beforeHostIdFromDrop — the same rule the session list uses
// ---------------------------------------------------------------------------

test("beforeHostIdFromDrop replays to the requested final slot", () => {
  const ordered = ["a", "b", "c", "d"];
  for (let target = 0; target < ordered.length; target += 1) {
    for (const hostId of ordered) {
      const before = beforeHostIdFromDrop(ordered, hostId, target);
      const source = ordered.indexOf(hostId);
      const expected = [...ordered];
      expected.splice(source, 1);
      expected.splice(target, 0, hostId);
      const replay = source === target ? [...ordered] : applyBefore(ordered, hostId, before);
      assert.deepEqual(replay, expected, `${hostId} -> final index ${String(target)}`);
      assert.equal(replay.indexOf(hostId), target, "the row lands where it was dropped");
    }
  }
});

test("beforeHostIdFromDrop matches the session-side derivation", () => {
  const ordered = ["a", "b", "c", "d"];
  // Down one row: the follower is the row after the target slot, not its neighbour.
  assert.equal(beforeHostIdFromDrop(ordered, "a", 1), "c");
  assert.equal(beforeHostIdFromDrop(ordered, "b", 2), "d");
  // Up to the very top.
  assert.equal(beforeHostIdFromDrop(ordered, "c", 0), "a");
  // The last slot means "append", expressed by no anchor.
  assert.equal(beforeHostIdFromDrop(ordered, "a", 3), undefined);
  // No change, and an unknown row, both mean "send nothing".
  assert.equal(beforeHostIdFromDrop(ordered, "b", 1), undefined);
  assert.equal(beforeHostIdFromDrop(ordered, "missing", 0), undefined);
  assert.equal(beforeHostIdFromDrop([], "a", 0), undefined);
});

test("beforeHostIdFromDrop clamps out-of-range targets", () => {
  const ordered = ["a", "b", "c"];
  assert.equal(beforeHostIdFromDrop(ordered, "c", -5), "a");
  assert.deepEqual(applyBefore(ordered, "c", beforeHostIdFromDrop(ordered, "c", -5)), ["c", "a", "b"]);
  assert.equal(beforeHostIdFromDrop(ordered, "a", 9), undefined);
  assert.deepEqual(reorderHostIds(ordered, "a", beforeHostIdFromDrop(ordered, "a", 9) ?? undefined), ["b", "c", "a"]);
});

// ---------------------------------------------------------------------------
// drop target for rows whose height is known
// ---------------------------------------------------------------------------

test("dropHostTargetIndex clamps to the list", () => {
  assert.equal(dropHostTargetIndex(0, 1, 4), 1);
  assert.equal(dropHostTargetIndex(2, -1, 5), 1);
  assert.equal(dropHostTargetIndex(0, -4, 5), 0);
  assert.equal(dropHostTargetIndex(3, 9, 4), 3);
  assert.equal(dropHostTargetIndex(0, 1, 0), 0);
});

test("the inter-card gap is part of the pitch, not free space", () => {
  // The settings list separates its cards, so a row's pitch is height + gap.
  assert.equal(hostRowPitch(76, 12), 88);
  assert.equal(hostRowPitch(76, 0), 76);
  // A missing/broken height falls back rather than producing a short pitch.
  assert.equal(hostRowPitch(undefined, 12), DEFAULT_HOST_ROW_STEP + 12);
  assert.equal(hostRowPitch(-5, 12), DEFAULT_HOST_ROW_STEP + 12);
  // A negative or non-finite gap is ignored, never subtracted.
  assert.equal(hostRowPitch(76, -12), 76);
  assert.equal(hostRowPitch(76, Number.NaN), 76);
});

test("crossing a neighbour's centre costs half + gap + half, not just the heights", () => {
  // Two identical 76-tall rows with a 12 gap: the centres are 88 apart, so a drag
  // of one full card height (76) has NOT reached the next centre yet. Ignoring
  // the gap is what made every drag land a fraction of a row early/late.
  const heights = [76, 76];
  assert.equal(dropHostTargetIndexFromCenters(heights, 12, 0, 76), 0, "a bare card height has not crossed");
  assert.equal(dropHostTargetIndexFromCenters(heights, 12, 0, 76 / 2 + 12 + 76 / 2), 1);
  assert.equal(dropHostTargetIndexFromCenters(heights, 12, 0, 87), 0);

  // Unequal rows: 60 then 100 → 60/2 + 12 + 100/2 = 92 between their centres.
  assert.equal(dropHostTargetIndexFromCenters([60, 100], 12, 0, 91), 0);
  assert.equal(dropHostTargetIndexFromCenters([60, 100], 12, 0, 92), 1);
  // Upward costs exactly the same distance.
  assert.equal(dropHostTargetIndexFromCenters([60, 100], 12, 1, -92), 0);
  assert.equal(dropHostTargetIndexFromCenters([60, 100], 12, 1, -91), 1);

  // Three rows: the error compounds with list length if the gap is dropped, so
  // the last centre sits a full second pitch further than a gapless reading claims.
  const three = [76, 76, 76];
  const pitch = 76 + 12;
  assert.equal(dropHostTargetIndexFromCenters(three, 12, 0, pitch), 1);
  assert.equal(dropHostTargetIndexFromCenters(three, 12, 0, pitch * 2), 2);
  assert.equal(dropHostTargetIndexFromCenters(three, 12, 0, pitch * 2 - 1), 1);
});

test("a drag lands on the slot its row centre reached, whatever the heights", () => {
  // Heights 60, 100, 80 with a 12 gap. Centres read straight off the layout:
  //   row 0: 60/2 = 30
  //   row 1: (60 + 12) + 100/2 = 122   → 92 below row 0
  //   row 2: (60 + 12) + (100 + 12) + 80/2 = 224 → 102 below row 1
  const heights = [60, 100, 80];
  const gap = 12;
  const downOne = 60 / 2 + gap + 100 / 2; // 92
  const upOne = 100 / 2 + gap + 80 / 2; // 102

  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 0, 0), 0);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 0, downOne - 1), 0, "one px short has not crossed");
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 0, downOne), 1, "reaching the centre counts as crossing");
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 0, downOne + upOne), 2);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 1, upOne), 2);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 1, upOne - 1), 1);

  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 2, -upOne), 1);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 2, -upOne + 1), 2);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 2, -(upOne + downOne)), 0);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 1, -downOne), 0);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 1, -downOne + 1), 1);

  // Past either end clamps instead of reporting an out-of-range target.
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 0, 5000), 2);
  assert.equal(dropHostTargetIndexFromCenters(heights, gap, 2, -5000), 0);
});

test("a zero gap keeps the plain stacked-row semantics", () => {
  // Uniform heights with no gap equal the session list's rounding exactly.
  const uniform = [76, 76, 76, 76];
  for (let source = 0; source < uniform.length; source += 1) {
    for (let dRow = -3; dRow <= 3; dRow += 1) {
      assert.equal(
        dropHostTargetIndexFromCenters(uniform, 0, source, dRow * 76),
        dropHostTargetIndex(source, dRow, uniform.length),
        `row ${String(source)} moved ${String(dRow)} slots`,
      );
    }
  }
  // A drag can only move in its own direction, gapless or not.
  const heights = [60, 100, 80];
  for (const gap of [0, 12]) {
    for (let source = 0; source < heights.length; source += 1) {
      for (let offset = 0; offset <= 400; offset += 5) {
        assert.equal(
          dropHostTargetIndexFromCenters(heights, gap, source, offset) >= source,
          true,
          `gap ${String(gap)}: a downward drag never moves up`,
        );
        assert.equal(
          dropHostTargetIndexFromCenters(heights, gap, source, -offset) <= source,
          true,
          `gap ${String(gap)}: an upward drag never moves down`,
        );
      }
    }
  }
});

test("missing or broken heights fall back instead of dividing by zero", () => {
  // A row that measured 0 / negative / NaN uses the documented fallback pitch, so
  // a first-frame drag still lands on a sane slot.
  assert.equal(dropHostTargetIndexFromCenters([0, -5, Number.NaN], 12, 2, DEFAULT_HOST_ROW_STEP), 2);
  assert.equal(dropHostTargetIndexFromCenters([], 12, 0, 100), 0);
  // Uniform fallback heights behave like one known pitch.
  assert.equal(
    dropHostTargetIndexFromCenters([DEFAULT_HOST_ROW_STEP, DEFAULT_HOST_ROW_STEP], 0, 0, DEFAULT_HOST_ROW_STEP),
    1,
  );
});

// ---------------------------------------------------------------------------
// the reorder gate
// ---------------------------------------------------------------------------

test("reordering needs at least two computers", () => {
  assert.equal(canReorderHosts(0), false);
  assert.equal(canReorderHosts(1), false);
  assert.equal(canReorderHosts(2), true);
  assert.equal(canReorderHosts(9), true);
});

// ---------------------------------------------------------------------------
// the subtitle: the finding affordance
// ---------------------------------------------------------------------------

test("the list subtitle documents the grip in every state", () => {
  // The grip is the only entry point to reordering, and a one-row list cannot be
  // reordered — so the single-computer case must still *say* how the order is
  // edited instead of omitting the feature (it previously read 「共 1 台电脑」 and
  // users concluded the feature did not exist).
  assert.match(hostsHint(1), /^共 1 台电脑 · /);
  assert.match(hostsHint(1), /长按左侧手柄/);
  assert.match(hostsHint(1), /再配对一台/);

  assert.match(hostsHint(2), /^共 2 台电脑 · /);
  assert.match(hostsHint(2), /长按左侧手柄/);
  assert.match(hostsHint(2), /首页/);

  assert.equal(hostsHint(0), "尚未配对电脑");
  // The count is always carried by the string itself, never left to the caller.
  assert.match(hostsHint(7), /^共 7 台电脑 · /);
});

test("the subtitle never promises a drag it cannot offer", () => {
  // With one computer the wording must be conditional; with two or more it may
  // state the drag outright. Otherwise the copy lies about what the grip does.
  assert.ok(!/可排序/.test(hostsHint(1)), "one computer: no unconditional reorder claim");
  assert.ok(/可排序/.test(hostsHint(2)), "two computers: the gesture is available");
});
