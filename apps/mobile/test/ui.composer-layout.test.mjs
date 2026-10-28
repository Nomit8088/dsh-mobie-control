/**
 * Multi-line composer layout (`apps/mobile/src/ui/codex/composer-layout.ts`).
 *
 * The RN component tree cannot be rendered in Node (no renderer, no native
 * views), so — like the other `ui.*` tests — this drives the pure logic the
 * component delegates to. Everything that decides how tall the input is, whether
 * it scrolls, and how the capsule row aligns is asserted here; the component only
 * feeds measurements in.
 *
 * Two source-level guards close the loop on top of the arithmetic:
 * - `Composer.tsx` must actually be multi-line and must not send from
 *   `onSubmitEditing` (or Enter would be both a newline and a send).
 * - it must keep reporting its height through the wrapper `onLayout` ->
 *   `onHeightChange`, because both screens use that number as list clearance
 *   (the newest messages would otherwise hide behind a grown composer).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  COMPOSER_INPUT_MAX_HEIGHT,
  COMPOSER_INPUT_PADDING_VERTICAL,
  COMPOSER_INPUT_VERTICAL_PADDING,
  COMPOSER_LINE_HEIGHT,
  COMPOSER_MAX_INPUT_LINES,
  COMPOSER_MAX_VIEWPORT_SHARE,
  COMPOSER_MIN_INPUT_HEIGHT,
  COMPOSER_OVERFLOW_SLOP,
  composerInputHeight,
  composerInputMaxHeight,
  composerInputOverflow,
  composerMeasurement,
  composerResolvedInputHeight,
  composerRowAlignment,
  composerTextFloorHeight,
} from "../src/ui/codex/composer-layout.ts";
import { metrics } from "../src/ui/codex/palette.ts";

const composerSource = readFileSync(new URL("../src/ui/codex/Composer.tsx", import.meta.url), "utf8");

/** Portrait phone (411x914) — the common case. */
const PORTRAIT_WINDOW = 914;
/** 320dp-wide small phone in a landscape-ish short viewport. */
const SHORT_WINDOW = 320;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

test("line height is derived from the capsule body font and stays integral", () => {
  assert.equal(COMPOSER_LINE_HEIGHT, Math.round(metrics.font.body * 1.4));
  assert.equal(COMPOSER_LINE_HEIGHT, 21);
  assert.ok(Number.isInteger(COMPOSER_LINE_HEIGHT), "RN wants integral line heights for text");
});

test("the collapsed height keeps the 44dp tap target and fits exactly one line", () => {
  assert.equal(COMPOSER_MIN_INPUT_HEIGHT, 44);
  // One line of text plus its own padding must fit *inside* the minimum, or a
  // single-line draft would already overflow the collapsed box.
  assert.ok(COMPOSER_LINE_HEIGHT + COMPOSER_INPUT_VERTICAL_PADDING <= COMPOSER_MIN_INPUT_HEIGHT);
  assert.equal(COMPOSER_INPUT_PADDING_VERTICAL, Math.floor((COMPOSER_MIN_INPUT_HEIGHT - COMPOSER_LINE_HEIGHT) / 2));
  assert.equal(COMPOSER_INPUT_VERTICAL_PADDING, COMPOSER_INPUT_PADDING_VERTICAL * 2);
});

test("the six-line cap is a real multi-line cap and the max is well above the min", () => {
  assert.equal(COMPOSER_MAX_INPUT_LINES, 6);
  assert.equal(COMPOSER_INPUT_MAX_HEIGHT, COMPOSER_MAX_INPUT_LINES * COMPOSER_LINE_HEIGHT + COMPOSER_INPUT_VERTICAL_PADDING);
  assert.equal(COMPOSER_INPUT_MAX_HEIGHT, 148);
  assert.ok(COMPOSER_INPUT_MAX_HEIGHT >= COMPOSER_MIN_INPUT_HEIGHT, "max >= min");
  // Six text lines are meaningfully more than one, or there is nothing to grow into.
  assert.ok(COMPOSER_INPUT_MAX_HEIGHT >= COMPOSER_LINE_HEIGHT * 3);
});

// ---------------------------------------------------------------------------
// composerInputHeight — the clamp
// ---------------------------------------------------------------------------

test("content below the minimum clamps up to the minimum", () => {
  for (const contentHeight of [0.5, 1, 20, COMPOSER_MIN_INPUT_HEIGHT - 1]) {
    assert.equal(
      composerInputHeight({ contentHeight }),
      COMPOSER_MIN_INPUT_HEIGHT,
      `contentHeight ${String(contentHeight)} clamps to the minimum`,
    );
  }
});

test("a mid-range measurement passes through, rounded for RN", () => {
  // Two lines of text: taller than the minimum, shorter than the cap.
  const twoLines = COMPOSER_LINE_HEIGHT * 2 + COMPOSER_INPUT_VERTICAL_PADDING;
  assert.ok(twoLines > COMPOSER_MIN_INPUT_HEIGHT && twoLines < COMPOSER_INPUT_MAX_HEIGHT);
  assert.equal(composerInputHeight({ contentHeight: twoLines }), twoLines);
  // Fractional Android measurements are rounded, not truncated or kept raw.
  assert.equal(composerInputHeight({ contentHeight: 70.4 }), 70);
  assert.equal(composerInputHeight({ contentHeight: 70.6 }), 71);
});

test("content above the maximum clamps down to the maximum", () => {
  for (const contentHeight of [COMPOSER_INPUT_MAX_HEIGHT + 1, 400, 100_000]) {
    assert.equal(
      composerInputHeight({ contentHeight }),
      COMPOSER_INPUT_MAX_HEIGHT,
      `contentHeight ${String(contentHeight)} clamps to the maximum`,
    );
  }
});

test("the clamp is monotonic and never leaves [min, max]", () => {
  let previous = 0;
  for (let contentHeight = 0; contentHeight <= 400; contentHeight += 1) {
    const height = composerInputHeight({ contentHeight });
    assert.ok(Number.isFinite(height));
    assert.ok(height >= COMPOSER_MIN_INPUT_HEIGHT, `${String(height)} >= min`);
    assert.ok(height <= COMPOSER_INPUT_MAX_HEIGHT, `${String(height)} <= max`);
    assert.ok(height >= previous, "monotonic in contentHeight");
    previous = height;
  }
});

test("missing, NaN, infinite and negative measurements yield a finite minimum", () => {
  for (const contentHeight of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0.0001]) {
    const height = composerInputHeight({ contentHeight });
    assert.equal(height, COMPOSER_MIN_INPUT_HEIGHT, `${String(contentHeight)} -> min`);
    assert.ok(Number.isFinite(height), "never NaN/Infinity: it goes straight into a style");
    assert.ok(!Number.isNaN(height));
  }
});

test("custom bounds are honoured and an inverted pair collapses to the minimum", () => {
  assert.equal(composerInputHeight({ contentHeight: 60, minHeight: 50, maxHeight: 80 }), 60);
  assert.equal(composerInputHeight({ contentHeight: 10, minHeight: 50, maxHeight: 80 }), 50);
  assert.equal(composerInputHeight({ contentHeight: 100, minHeight: 50, maxHeight: 80 }), 80);
  // max < min is a programming error: keep it renderable instead of inverting.
  assert.equal(composerInputHeight({ contentHeight: 60, minHeight: 50, maxHeight: 10 }), 50);
  // Non-finite bounds fall back to the built-in constants.
  assert.equal(composerInputHeight({ contentHeight: 60, minHeight: Number.NaN, maxHeight: Number.POSITIVE_INFINITY }), 60);
});

// ---------------------------------------------------------------------------
// composerInputMaxHeight — the viewport-aware cap
// ---------------------------------------------------------------------------

test("a portrait window uses the full six-line cap", () => {
  assert.equal(composerInputMaxHeight(PORTRAIT_WINDOW), COMPOSER_INPUT_MAX_HEIGHT);
  // 148dp of composer is a minority of a 914dp window.
  assert.ok(COMPOSER_INPUT_MAX_HEIGHT / PORTRAIT_WINDOW < 0.2);
});

test("a short landscape-ish window lowers the cap so the conversation survives", () => {
  const cap = composerInputMaxHeight(SHORT_WINDOW);
  assert.equal(cap, Math.floor(SHORT_WINDOW * COMPOSER_MAX_VIEWPORT_SHARE));
  assert.equal(cap, 89);
  assert.ok(cap < COMPOSER_INPUT_MAX_HEIGHT, "the short viewport must not use the six-line cap");
  assert.ok(cap > COMPOSER_MIN_INPUT_HEIGHT, "but still allows a couple of lines");
  assert.ok(cap / SHORT_WINDOW <= COMPOSER_MAX_VIEWPORT_SHARE + 0.001);
});

test("the viewport cap never drops below the one-line minimum", () => {
  for (const windowHeight of [1, 40, 100, 160]) {
    const cap = composerInputMaxHeight(windowHeight);
    assert.ok(cap >= COMPOSER_MIN_INPUT_HEIGHT, `${String(windowHeight)}dp window keeps a usable input`);
  }
});

test("an unknown window height falls back to the content cap", () => {
  for (const windowHeight of [undefined, null, Number.NaN, 0, -10]) {
    assert.equal(composerInputMaxHeight(windowHeight), COMPOSER_INPUT_MAX_HEIGHT, `${String(windowHeight)} -> content cap`);
  }
});

test("the cap reacts to the window, so clamping follows it", () => {
  const shortCap = composerInputMaxHeight(SHORT_WINDOW);
  const shortHeight = composerInputHeight({ contentHeight: 500, maxHeight: shortCap });
  const tallHeight = composerInputHeight({ contentHeight: 500, maxHeight: composerInputMaxHeight(PORTRAIT_WINDOW) });
  assert.equal(shortHeight, shortCap);
  assert.equal(tallHeight, COMPOSER_INPUT_MAX_HEIGHT);
  assert.ok(shortHeight < tallHeight);
});

// ---------------------------------------------------------------------------
// composerInputOverflow — when internal scrolling starts
// ---------------------------------------------------------------------------

test("overflow is off below the cap and on above it", () => {
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_MIN_INPUT_HEIGHT }), false);
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT }), false, "exactly at the cap is not overflowing");
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT + 1 }), true);
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT + 200 }), true);
});

test("overflow flips at the same point where the height stops growing", () => {
  // Walk past the cap: height must be pinned while overflow turns on.
  const atCap = composerInputHeight({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT });
  const pastCap = composerInputHeight({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT + 60 });
  assert.equal(atCap, pastCap, "the box stops growing at the cap");
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT }), false);
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT + 60 }), true);
});

test("overflow ignores the sub-dp noise Android reports", () => {
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT + COMPOSER_OVERFLOW_SLOP / 2 }), false);
  assert.equal(composerInputOverflow({ contentHeight: COMPOSER_INPUT_MAX_HEIGHT + COMPOSER_OVERFLOW_SLOP * 2 }), true);
});

test("overflow is off for unknown or degenerate measurements", () => {
  for (const contentHeight of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -5, 0]) {
    assert.equal(composerInputOverflow({ contentHeight }), false, `${String(contentHeight)} -> false`);
  }
});

test("overflow honours a custom cap", () => {
  const cap = composerInputMaxHeight(SHORT_WINDOW);
  assert.ok(cap < COMPOSER_INPUT_MAX_HEIGHT, "the short-window cap is lower than the default");
  // Height is pinned at the *active* cap, so overflow must be judged against it.
  assert.equal(composerInputOverflow({ contentHeight: cap, maxHeight: cap }), false);
  assert.equal(composerInputOverflow({ contentHeight: cap + 10, maxHeight: cap }), true);
  // Against the (higher) default cap the same measurement is not overflowing.
  assert.equal(composerInputOverflow({ contentHeight: cap }), false);
});

// ---------------------------------------------------------------------------
// composerTextFloorHeight — programmatic drafts Android never measures
// ---------------------------------------------------------------------------

test("the newline floor is the minimum for empty or missing text", () => {
  assert.equal(composerTextFloorHeight({ text: "" }), COMPOSER_MIN_INPUT_HEIGHT);
  assert.equal(composerTextFloorHeight({ text: undefined }), COMPOSER_MIN_INPUT_HEIGHT);
  assert.equal(composerTextFloorHeight({ text: null }), COMPOSER_MIN_INPUT_HEIGHT);
});

/**
 * Expected floor for `lines` text lines: the raw box height, clamped to the
 * minimum (a one-liner is 21 + 22 = 43, still under the 44dp tap target).
 */
const floorForLines = (lines) => Math.max(COMPOSER_MIN_INPUT_HEIGHT, lines * COMPOSER_LINE_HEIGHT + COMPOSER_INPUT_VERTICAL_PADDING);

test("the newline floor counts explicit newlines as a strict lower bound", () => {
  // One line of text is 43dp, below the 44dp minimum, so it floors there.
  assert.equal(composerTextFloorHeight({ text: "hello" }), COMPOSER_MIN_INPUT_HEIGHT);
  assert.equal(composerTextFloorHeight({ text: "a\nb" }), floorForLines(2));
  assert.equal(composerTextFloorHeight({ text: "a\nb\nc" }), floorForLines(3));
  // Wrapped-but-newline-free text is not modelled (no width here): one line.
  assert.equal(composerTextFloorHeight({ text: "x".repeat(400) }), COMPOSER_MIN_INPUT_HEIGHT);
  // The floor is monotonic in the number of newlines.
  let previous = 0;
  for (let newlines = 0; newlines <= 10; newlines += 1) {
    const height = composerTextFloorHeight({ text: "\n".repeat(newlines) });
    assert.ok(height >= previous, "monotonic");
    previous = height;
  }
});

test("the newline floor is itself clamped, so it cannot break the style", () => {
  const manyLines = "\n".repeat(40);
  assert.equal(composerTextFloorHeight({ text: manyLines }), COMPOSER_INPUT_MAX_HEIGHT);
  const shortCap = composerInputMaxHeight(SHORT_WINDOW);
  assert.equal(composerTextFloorHeight({ text: manyLines, maxHeight: shortCap }), shortCap);
  assert.ok(composerTextFloorHeight({ text: manyLines }) >= COMPOSER_MIN_INPUT_HEIGHT);
});

// ---------------------------------------------------------------------------
// composerResolvedInputHeight — measurement ∪ floor
// ---------------------------------------------------------------------------

test("the resolved height takes the larger of measurement and floor", () => {
  // A measured two-liner with single-line text: measurement wins.
  const measured = COMPOSER_LINE_HEIGHT * 2 + COMPOSER_INPUT_VERTICAL_PADDING;
  assert.equal(composerResolvedInputHeight({ contentHeight: measured }, { text: "hi" }), measured);
  // A stale one-line measurement with a two-line programmatic draft: floor wins.
  assert.equal(
    composerResolvedInputHeight({ contentHeight: COMPOSER_LINE_HEIGHT + COMPOSER_INPUT_VERTICAL_PADDING }, { text: "a\nb" }),
    floorForLines(2),
  );
  // Many newlines: both are clamped, so the result is the cap, never unbounded.
  assert.equal(
    composerResolvedInputHeight({ contentHeight: 40 }, { text: "\n".repeat(40) }),
    COMPOSER_INPUT_MAX_HEIGHT,
  );
});

test("the resolved height stays render-safe for any combination", () => {
  const measurements = [undefined, null, Number.NaN, -3, 0, 10, 74, 148, 5_000];
  const texts = [undefined, null, "", "hello", "a\nb", "\n".repeat(30)];
  for (const contentHeight of measurements) {
    for (const text of texts) {
      const height = composerResolvedInputHeight({ contentHeight }, { text });
      assert.ok(Number.isFinite(height), `${String(contentHeight)} / ${String(text)} -> finite`);
      assert.ok(height >= COMPOSER_MIN_INPUT_HEIGHT, ">= min");
      assert.ok(height <= COMPOSER_INPUT_MAX_HEIGHT, "<= max");
      assert.ok(Number.isInteger(height), "integral for RN styles");
    }
  }
});

// ---------------------------------------------------------------------------
// composerMeasurement — what the next render stores
// ---------------------------------------------------------------------------

test("junk measurements never replace a good one", () => {
  for (const measured of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, 0, -4]) {
    assert.equal(
      composerMeasurement({ previous: 74, measured, textChanged: true }),
      74,
      `${String(measured)} keeps the previous value`,
    );
  }
  // ...and before the first measurement they still leave it unset.
  for (const measured of [undefined, null, Number.NaN, 0, -4]) {
    assert.equal(composerMeasurement({ previous: null, measured, textChanged: true }), null);
  }
});

test("the first good measurement is accepted verbatim", () => {
  assert.equal(composerMeasurement({ previous: null, measured: 43.4, textChanged: false }), 43.4);
  assert.equal(composerMeasurement({ previous: null, measured: 148, textChanged: true }), 148);
});

test("a re-render with unchanged text never shrinks the box (the send/disabled case)", () => {
  // This is the scenario the Lead called out: `sending`/`disabled` flip while a
  // message is in flight and Android can report a smaller contentSize for the
  // now-disabled EditText. The draft must not collapse to one line.
  assert.equal(composerMeasurement({ previous: 82, measured: 43, textChanged: false }), 82);
  assert.equal(composerMeasurement({ previous: 148, measured: 21, textChanged: false }), 148);
  // Growth is still accepted without a text change (wrapped line appears).
  assert.equal(composerMeasurement({ previous: 82, measured: 103, textChanged: false }), 103);
});

test("a real deletion still shrinks the box", () => {
  assert.equal(composerMeasurement({ previous: 148, measured: 43, textChanged: true }), 43);
  assert.equal(composerMeasurement({ previous: 103, measured: 82, textChanged: true }), 82);
});

test("sub-dp noise with a text change keeps the previous value", () => {
  assert.equal(composerMeasurement({ previous: 82, measured: 82.2, textChanged: true }), 82);
  assert.equal(composerMeasurement({ previous: 82, measured: 81.8, textChanged: true }), 82);
});

test("the measurement feeds the clamp and stays render-safe end to end", () => {
  // `previous` is a raw native measurement, not yet clamped, so pair them as the
  // component does: measure -> store -> clamp for style.
  let previous = null;
  let text = "";
  for (const next of ["a", "a\n", "a\nb", "a\nb\nc", "", "x"]) {
    const textChanged = text.length !== next.length || text !== next;
    text = next;
    previous = composerMeasurement({ previous, measured: next === "" ? 43 : next.split("\n").length * COMPOSER_LINE_HEIGHT, textChanged });
    const height = composerResolvedInputHeight({ contentHeight: previous }, { text });
    assert.ok(Number.isFinite(height), "finite");
    assert.ok(height >= COMPOSER_MIN_INPUT_HEIGHT && height <= COMPOSER_INPUT_MAX_HEIGHT, "within bounds");
  }
});

// ---------------------------------------------------------------------------
// composerRowAlignment — buttons follow the caret
// ---------------------------------------------------------------------------

test("the capsule row is centred while single-line and bottom-aligned once it grows", () => {
  assert.equal(composerRowAlignment(COMPOSER_MIN_INPUT_HEIGHT), "center");
  assert.equal(composerRowAlignment(COMPOSER_MIN_INPUT_HEIGHT + 1), "flex-end");
  assert.equal(composerRowAlignment(COMPOSER_INPUT_MAX_HEIGHT), "flex-end");
  assert.equal(composerRowAlignment(Number.NaN), "center");
});

// ---------------------------------------------------------------------------
// Source guards on Composer.tsx
// ---------------------------------------------------------------------------

test("the composer input is multi-line with Enter mapped to a newline", () => {
  assert.match(composerSource, /\bmultiline\b/, "multiline must be on");
  assert.doesNotMatch(composerSource, /multiline=\{false\}/, "the old single-line flag must be gone");
  assert.match(composerSource, /submitBehavior="newline"/, "Enter must insert a newline");
  assert.doesNotMatch(composerSource, /returnKeyType="send"/, "the send key would swallow the newline");
  assert.match(composerSource, /textAlignVertical="top"/, "Android multiline text starts at the top");
  assert.match(composerSource, /className|onContentSizeChange/, "the height must come from a native measurement");
});

test("Enter no longer sends; the send button is the only send affordance", () => {
  // `onSubmitEditing={onSend}` would mean "Enter also sends", which contradicts
  // a multi-line input and would fire on top of the newline.
  assert.doesNotMatch(composerSource, /onSubmitEditing=\{onSend\}/);
  // The send Pressable still calls onSend, and long-press still opens the sheet.
  const sendBlock = composerSource.slice(composerSource.indexOf("onPress={sendDisabled ? undefined : onSend}"));
  assert.ok(sendBlock.length > 0, "the send button is wired to onSend");
  assert.match(sendBlock, /onLongPress=\{sendDisabled \? undefined : onSendLongPress\}/, "enabled long-press (send-mode sheet) still works");
  assert.match(sendBlock, /disabled=\{sendDisabled\}/, "in-flight sends still disable the button");
});

test("the wrapper still reports its laid-out height to the screens", () => {
  // Both screens feed this into their list clearance; the growing TextInput is
  // inside this wrapper, so growth re-fires it.
  assert.match(composerSource, /onLayout=\{\(event\) => onHeightChange\?\.\(event\.nativeEvent\.layout\.height \+ metrics\.space\.lg\)\}/);
  assert.match(composerSource, /onHeightChange\?: \(height: number\) => void/);
});

test("the fixed 44dp height is replaced by a measured, clamped height", () => {
  // Locate the JSX element (the imports also contain `TextInput...` names).
  const start = composerSource.search(/<TextInput\s/);
  assert.ok(start > 0, "the TextInput JSX is present");
  const inputBlock = composerSource.slice(start, composerSource.indexOf("/>", start));
  assert.match(inputBlock, /height: inputHeight/, "the box follows the measured height");
  assert.doesNotMatch(inputBlock, /minHeight: 44/, "the old fixed-height-only style must be gone");
  assert.match(inputBlock, /minHeight: COMPOSER_MIN_INPUT_HEIGHT/, "but the 44dp floor is kept as a named constant");
  assert.match(composerSource, /composerResolvedInputHeight\(/);
  // RN 0.88's TextInput has no `showsVerticalScrollIndicator` prop; the native
  // multiline EditText scrolls its own bounded content, and the overflow signal
  // only refines the a11y hint.
  assert.match(composerSource, /accessibilityHint=\{inputHint\}/);
});
