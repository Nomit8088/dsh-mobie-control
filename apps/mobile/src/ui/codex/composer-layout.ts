/**
 * Pure layout math for the multi-line composer capsule (`Composer.tsx`).
 *
 * React Native reports the *content* height of a `multiline` TextInput through
 * `onContentSizeChange`; the capsule height is a clamp of that measurement.
 * Keeping the clamp here — and out of the component — is what makes the
 * behaviour testable: the RN component tree cannot be rendered in Node (no
 * renderer, no native views), but this module is plain data + arithmetic.
 *
 * The numbers, and why:
 * - `COMPOSER_LINE_HEIGHT` = round(15 * 1.4) = 21. The capsule body font is
 *   `metrics.font.body` (15); 1.4 leading keeps CJK and Latin readable at that
 *   size. Android adds font padding to the text layout, so the real per-line
 *   delta measured through `onContentSizeChange` is a little larger — which only
 *   means the cap arrives slightly *earlier*, never later.
 * - `COMPOSER_MIN_INPUT_HEIGHT` = 44: the platform minimum tap target the
 *   capsule already used, so a collapsed composer looks and hits exactly like
 *   before. `COMPOSER_INPUT_PADDING_VERTICAL` is derived from it so one line of
 *   text sits centred with no leftover slack: 11 + 21 + 11 = 43 <= 44.
 * - `COMPOSER_MAX_INPUT_LINES` = 6: six lines plus the input's padding is 148dp.
 *   On a typical ~800dp portrait window that is under a third of the screen once
 *   the capsule padding is added, so the conversation stays the majority. Past
 *   that the user is writing a document, and internal scrolling (with the send
 *   button still reachable) is the better trade than a composer that owns the
 *   screen.
 * - `COMPOSER_MAX_VIEWPORT_SHARE` = 0.28: on a short, landscape-ish window a
 *   fixed six-line cap is more than the conversation can afford, so the cap also
 *   follows the window height. A 320dp-high viewport caps the input at
 *   floor(320 * 0.28) = 89dp (~4 text lines) instead of 148dp (~46% of the
 *   window). The share never pushes the cap below the one-line minimum.
 */
import { metrics } from "./palette.ts";

/** One text line in the capsule; matches the `lineHeight` applied to the input. */
export const COMPOSER_LINE_HEIGHT = Math.round(metrics.font.body * 1.4);

/** Collapsed height: keeps the existing 44dp tap target of the capsule input. */
export const COMPOSER_MIN_INPUT_HEIGHT = 44;

/** TextInput `paddingVertical`, derived so one line fits the 44dp minimum. */
export const COMPOSER_INPUT_PADDING_VERTICAL = Math.floor((COMPOSER_MIN_INPUT_HEIGHT - COMPOSER_LINE_HEIGHT) / 2);

/** Total vertical padding of the input box (top + bottom). */
export const COMPOSER_INPUT_VERTICAL_PADDING = COMPOSER_INPUT_PADDING_VERTICAL * 2;

/** Lines shown before the input stops growing and scrolls internally. */
export const COMPOSER_MAX_INPUT_LINES = 6;

/** Content-derived cap: six lines of text plus the input's own padding. */
export const COMPOSER_INPUT_MAX_HEIGHT = COMPOSER_MAX_INPUT_LINES * COMPOSER_LINE_HEIGHT + COMPOSER_INPUT_VERTICAL_PADDING;

/** Largest share of the window the grown input may occupy. */
export const COMPOSER_MAX_VIEWPORT_SHARE = 0.28;

/**
 * Sub-dp tolerance before a measurement is treated as a change (and before the
 * input is treated as scrollable). Android reports fractional content heights;
 * a 0.2dp overshoot must not flicker the height or flip on a scroll indicator.
 */
export const COMPOSER_OVERFLOW_SLOP = 0.5;

/** Reject `NaN` / `Infinity` / non-positive overrides; fall back to the default. */
function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Clamp an arbitrary number into `[min, max]`; non-finite input yields `min`. */
function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

export interface ComposerMaxHeightOptions {
  minHeight?: number;
  lineHeight?: number;
  verticalPadding?: number;
  maxLines?: number;
  viewportShare?: number;
}

/**
 * Effective input cap for the current window: the six-line content cap, lowered
 * on short viewports so the conversation is never squeezed out, and never below
 * the one-line minimum.
 */
export function composerInputMaxHeight(
  windowHeight: number | null | undefined,
  options: ComposerMaxHeightOptions = {},
): number {
  const lineHeight = positiveOr(options.lineHeight, COMPOSER_LINE_HEIGHT);
  const maxLines = positiveOr(options.maxLines, COMPOSER_MAX_INPUT_LINES);
  const minHeight = positiveOr(options.minHeight, COMPOSER_MIN_INPUT_HEIGHT);
  const share = positiveOr(options.viewportShare, COMPOSER_MAX_VIEWPORT_SHARE);
  const verticalPadding =
    options.verticalPadding !== undefined && Number.isFinite(options.verticalPadding) && options.verticalPadding >= 0
      ? options.verticalPadding
      : COMPOSER_INPUT_VERTICAL_PADDING;

  const contentCap = maxLines * lineHeight + verticalPadding;
  if (windowHeight === null || windowHeight === undefined || !Number.isFinite(windowHeight) || windowHeight <= 0) {
    return Math.max(minHeight, contentCap);
  }
  return Math.max(minHeight, Math.min(contentCap, Math.floor(windowHeight * share)));
}

export interface ComposerInputHeightArgs {
  /**
   * `nativeEvent.contentSize.height` from the TextInput, or `null`/`undefined`
   * before the first measurement.
   */
  contentHeight: number | null | undefined;
  /** Lower bound; defaults to {@link COMPOSER_MIN_INPUT_HEIGHT}. */
  minHeight?: number;
  /** Upper bound; defaults to {@link COMPOSER_INPUT_MAX_HEIGHT}. */
  maxHeight?: number;
}

/**
 * Clamp a measured content height into `[minHeight, maxHeight]`.
 *
 * Always returns a finite number so it can be handed to a RN style directly: a
 * missing, non-finite or non-positive measurement collapses to the minimum
 * instead of producing `NaN` / `height: undefined`.
 */
export function composerInputHeight({
  contentHeight,
  minHeight,
  maxHeight,
}: ComposerInputHeightArgs): number {
  const min = positiveOr(minHeight, COMPOSER_MIN_INPUT_HEIGHT);
  const max = Math.max(min, positiveOr(maxHeight, COMPOSER_INPUT_MAX_HEIGHT));
  if (contentHeight === null || contentHeight === undefined) return min;
  if (!Number.isFinite(contentHeight) || contentHeight <= 0) return min;
  return Math.round(clamp(contentHeight, min, max));
}

export interface ComposerTextFloorArgs {
  /** Current draft text. */
  text: string | null | undefined;
  lineHeight?: number;
  verticalPadding?: number;
  minHeight?: number;
  maxHeight?: number;
}

/**
 * Lower bound for the input height derived from the draft's explicit newlines.
 *
 * Android suppresses `onContentSizeChange` while the text is set from JS, so a
 * draft inserted programmatically (e.g. a skill invocation) can be several
 * lines tall while the last native measurement is still one line. Explicit
 * newlines are a strict lower bound on the text height (n newlines mean at least
 * n+1 lines), so this floor keeps such a draft visible. Wrapped lines are not
 * modelled: the width is not known here and guessing would overshoot.
 */
export function composerTextFloorHeight({
  text,
  lineHeight,
  verticalPadding,
  minHeight,
  maxHeight,
}: ComposerTextFloorArgs): number {
  const line = positiveOr(lineHeight, COMPOSER_LINE_HEIGHT);
  const min = positiveOr(minHeight, COMPOSER_MIN_INPUT_HEIGHT);
  const max = Math.max(min, positiveOr(maxHeight, COMPOSER_INPUT_MAX_HEIGHT));
  const padding =
    verticalPadding !== undefined && Number.isFinite(verticalPadding) && verticalPadding >= 0
      ? verticalPadding
      : COMPOSER_INPUT_VERTICAL_PADDING;
  if (text === null || text === undefined || text.length === 0) return min;
  let newlines = 0;
  for (const character of text) {
    if (character === "\n") newlines += 1;
  }
  return Math.round(clamp((newlines + 1) * line + padding, min, max));
}

/**
 * The height to render: the larger of the native measurement and the newline
 * floor, clamped once. Both inputs are already clamped, and both are <= max, so
 * the render-safe contract holds.
 */
export function composerResolvedInputHeight(
  measured: ComposerInputHeightArgs,
  floor: ComposerTextFloorArgs,
): number {
  const measuredHeight = composerInputHeight(measured);
  const floorHeight = composerTextFloorHeight({ ...floor, maxHeight: measured.maxHeight ?? floor.maxHeight });
  return Math.max(measuredHeight, floorHeight);
}

export interface ComposerMeasurementArgs {
  /** Previously accepted measurement, or `null` before the first one. */
  previous: number | null;
  /** Newly reported `contentSize.height`. */
  measured: number | null | undefined;
  /** The draft text differs from the text the previous measurement described. */
  textChanged: boolean;
}

/**
 * Decide what to store for the next render.
 *
 * Two failure modes are ruled out here:
 * 1. Junk measurements (`NaN`, `0`, negative, missing) never replace a good
 *    value — they keep the previous one, so the first layout pass cannot make
 *    the box jump.
 * 2. A re-render with *unchanged* text only ever grows the box. The screens flip
 *    `sending` / `disabled` while a message is in flight, and Android may report
 *    a smaller `contentSize` for the now-disabled EditText; without the ratchet
 *    the draft would visibly collapse to one line mid-send. Deletions still
 *    shrink the box, because those arrive with `textChanged === true`.
 */
export function composerMeasurement({
  previous,
  measured,
  textChanged,
}: ComposerMeasurementArgs): number | null {
  if (measured === null || measured === undefined) return previous;
  if (!Number.isFinite(measured) || measured <= 0) return previous;
  const next = Math.round(measured * 100) / 100;
  if (previous === null) return next;
  if (!textChanged) return Math.max(previous, next);
  if (Math.abs(previous - next) < COMPOSER_OVERFLOW_SLOP) return previous;
  return next;
}

export interface ComposerInputOverflowArgs {
  contentHeight: number | null | undefined;
  /** Upper bound; defaults to {@link COMPOSER_INPUT_MAX_HEIGHT}. */
  maxHeight?: number;
}

/**
 * True when the text is taller than the box can show — the input has hit its cap
 * and its content scrolls internally (a multiline TextInput is scrollable by
 * default once its height is bounded; this flag drives the a11y hint).
 */
export function composerInputOverflow({
  contentHeight,
  maxHeight,
}: ComposerInputOverflowArgs): boolean {
  const max = positiveOr(maxHeight, COMPOSER_INPUT_MAX_HEIGHT);
  if (contentHeight === null || contentHeight === undefined) return false;
  if (!Number.isFinite(contentHeight) || contentHeight <= 0) return false;
  return contentHeight > max + COMPOSER_OVERFLOW_SLOP;
}

/**
 * Cross-axis alignment of the capsule row. One line: everything is centred, as
 * before. Once the text wraps, the `+` and send buttons drop to the bottom so
 * they stay next to the caret and remain reachable above the keyboard instead of
 * floating in the middle of a tall box.
 */
export function composerRowAlignment(
  inputHeight: number,
  minHeight?: number,
): "center" | "flex-end" {
  const min = positiveOr(minHeight, COMPOSER_MIN_INPUT_HEIGHT);
  if (!Number.isFinite(inputHeight)) return "center";
  return inputHeight > min + COMPOSER_OVERFLOW_SLOP ? "flex-end" : "center";
}
