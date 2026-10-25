/**
 * Cetus startup (splash) stage: the whale-maid enters, then lives.
 *
 * The entrance, breathe and blink below preserve the original raster artwork.
 * SplashPerformance adds a gentle singing sway and two speech layers, sharing
 * timing with the standalone preview through splash-timeline.ts. The stage stays
 * black and spacious, with neutral chat bubbles matching the app's palette.
 *
 * Timeline:
 *
 *   t=0 ─────────────────── 700ms ──────────────────────────────▶ (loops forever)
 *       opacity 0 → 1                       breathe 1 → 1.018 → 1, 3400ms
 *       scale 0.62 → 1, 3.5% overshoot      blink every ~4200ms, 130ms shut
 *
 * Everything that can be decided by arithmetic is decided *outside* React and
 * exported, because this repo has no renderer in its test setup (see
 * `apps/mobile/test/ui.splash-animation.test.mjs`). The component below is the
 * thin part: it owns `Animated.Value`s and wires the published curves to them.
 *
 * Why two nested views for scale: `Animated` has no multiply, so the one-shot
 * entrance scale and the looping breathe scale cannot share a single value. They
 * are multiplied for free by the view hierarchy instead — the outer view carries
 * the entrance, the inner pair carries the breathe. Opacity lives on the outer
 * view only, so the entrance fade is not re-applied on every breath.
 *
 * The blink is a cross-fade between two *finished frames*, not a scaled overlay of
 * the eyes. The character is drawn twice: an eyes-open frame with an eyes-closed
 * frame laid over it at the identical box and size, and only the top layer's
 * opacity animates between 0 (open) and 1 (shut). An earlier design scaled a tight
 * crop of the eyes instead, and it was abandoned because a crop cannot at once be
 * invisible at rest, cover the eye ink exactly when open, and stay inside its own
 * rectangle: every variant left a visible patch or a fringe. Two whole frames have
 * none of those free parameters — no crop rectangle, no offset, no scale — so the
 * closed frame lines up with the open one by construction, and interpolating
 * between them can only change the eyes.
 *
 * Threading: every animated node here drives `opacity` or `transform` and every
 * `Animated.timing` passes `useNativeDriver: true`, so the whole loop runs on the
 * UI thread. Nothing in the render body recomputes per frame, no `setState` runs on
 * a timer, and each effect's cleanup stops its own loops; the only JS timer is the
 * one-shot `onSettled` callback, and it is cleared on unmount before it can fire.
 *
 * Assets (`assets/brand/`, all square, so no layer needs scaling arithmetic):
 * - `whale-maid.png` is the settled character, drawn as the base layer.
 * - `whale-maid-closed.png` is the eyes-closed frame: the same image with the eye
 *   ink replaced by surrounding skin, differing from the open frame ONLY inside the
 *   eye rectangle. Cross-fading it in therefore reads as an eyelid close and cannot
 *   disturb anything else on the face.
 * - `whale-maid-blink.png` is the eyes-open frame the closed one was derived from.
 *   It is not drawn — it is pixel-identical to `whale-maid.png`, and the test pins
 *   that equality — but it is the artifact the closed frame is verified against, so
 *   it stays part of this asset set rather than being deleted as unused.
 */
import { useEffect, useRef } from "react";
import { Animated, Easing, Image, StyleSheet, View, useWindowDimensions } from "react-native";

import whaleMaid from "../../../assets/brand/whale-maid.png";
import whaleMaidClosed from "../../../assets/brand/whale-maid-closed.png";
import { SplashPerformance } from "./SplashPerformance.tsx";

export interface SplashAnimationProps {
  /**
   * Freeze on the settled frame: no entrance, no loops, no timers. Used for
   * screenshots and by the accessibility "reduce motion" path, and it is what
   * lets a store screenshot be pixel-stable.
   */
  still?: boolean;
  /**
   * Fired exactly once, when the entrance finishes. The caller uses this to drop
   * the native splash screen or start the "this is taking too long" timeout, so
   * it must not fire for a still render (there is no entrance to settle) and must
   * not fire after unmount.
   */
  onSettled?: () => void;
}

/* -------------------------------------------------------------------------- */
/* Tuning                                                                     */
/* -------------------------------------------------------------------------- */

/** Full-screen black stage. Pure black so the white lace reads at the edges. */
const STAGE_COLOR = "#000000";

/** Character art as a fraction of `min(screenWidth, screenHeight)`. */
export const CHARACTER_SCALE = 0.62;

/** One-shot entrance, ms. Short enough to feel like a launch, not a load. */
export const ENTRANCE_DURATION_MS = 700;

/** Scale the character starts at, i.e. how far it "springs up" from. */
export const ENTRANCE_FROM_SCALE = 0.62;

/**
 * Decay constant of the entrance scale curve.
 *
 * The overshoot of the curve in {@link entranceSpring} is set by this alone:
 * roughly `e^(-k·t_peak)` at the first peak. `k = 9` lands at **~3.5%**, inside the
 * 4% budget with room for the keyframe sampling; raising `k` tightens the spring
 * and pulling it down past ~8 exceeds the budget. The value is a named constant
 * because the test asserts the overshoot it produces, not the number itself.
 */
export const ENTRANCE_DECAY = 9;

/**
 * Angular frequency of the entrance spring, `sqrt(k^2 - pi^2)`.
 *
 * Derived rather than picked so the curve's peak always lands inside the entrance
 * window; `pi^2 < k^2` is what keeps this real, and `k = 9` puts `w ≈ 8.45`.
 */
export const ENTRANCE_OMEGA = Math.sqrt(ENTRANCE_DECAY * ENTRANCE_DECAY - Math.PI * Math.PI);

/** Breathe loop, ms per full 1 → peak → 1 cycle. */
export const BREATHE_PERIOD_MS = 3400;

/** Breathe amplitude as a fraction of settled size (0.018 = +1.8%). */
export const BREATHE_AMPLITUDE = 0.018;

/** Nominal gap between blinks, ms. */
export const BLINK_PERIOD_MS = 4200;

/**
 * How long the eyelid takes to reach fully shut, ms.
 *
 * The spec says "collapse the eyes shut for ~130ms and reopen". Read literally
 * that is a 130 ms closure — the lid reaches fully shut 130 ms after it starts
 * moving, then reopens — which is the human range, and it is what
 * {@link blinkKeyframes} encodes as this plus {@link BLINK_REOPEN_MS}.
 */
export const BLINK_CLOSE_MS = 130;

/** How long the eyes take to reopen, ms. Symmetric with the close, on purpose. */
export const BLINK_REOPEN_MS = 130;

/** Total blink length: close then reopen. */
export const BLINK_DURATION_MS = BLINK_CLOSE_MS + BLINK_REOPEN_MS;

/** Opacity of the closed frame while the eyes are wide open. */
export const BLINK_EYES_OPEN = 0;

/** Opacity of the closed frame at the bottom of the blink. */
export const BLINK_EYES_SHUT = 1;

/**
 * Fraction of {@link BLINK_PERIOD_MS} that the schedule may vary by.
 *
 * A perfectly metronomic blink is uncanny once you notice it, so each gap is
 * scaled by a deterministic pseudo-random factor in `[1 - JITTER, 1 + JITTER]`.
 * Deterministic (not `Math.random`) so the schedule is testable and so two
 * devices started at the same moment blink together instead of drifting.
 */
export const BLINK_JITTER = 0.1;

/** Loosest per-gap multiplier the schedule can produce. */
export const BLINK_MIN_GAP_MS = BLINK_PERIOD_MS * (1 - BLINK_JITTER);

/** Tightest per-gap multiplier the schedule can produce. */
export const BLINK_MAX_GAP_MS = BLINK_PERIOD_MS * (1 + BLINK_JITTER);

/* -------------------------------------------------------------------------- */
/* Pure curves                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Entrance scale curve on its own, in `[0, 1]`, normalised so `t = 0 → 0` and
 * `t = 1 → 1` exactly.
 *
 * The form is the critically-related damped sinusoid whose *derivative* also
 * starts at zero — `1 - e^(-kt) * [cos(wt) + (k/w) sin(wt)]` with
 * `w = sqrt(k^2 - pi^2)`. Two properties matter, and the first version of this
 * curve got both wrong:
 *
 * 1. **The overshoot is tunable.** The obvious `1 - e^(-kt) cos(kt)` has its first
 *    maximum at `t = pi/(2k)`, where the envelope is `e^(-pi/2) ≈ 0.208` — a
 *    ~21% overshoot *whatever* `k` is, and the earlier `k = 6` variant actually
 *    peaked at ~96%. Here the envelope at the first peak is `e^(-k·t_peak)`, so
 *    raising `k` genuinely reduces the overshoot: `k = 9` gives ~3.5%, inside the
 *    4% budget, and peaks at `t ≈ 0.37` of the entrance so the spring has settled
 *    well before the fade completes.
 * 2. **It starts from rest.** `v'(0) = 0` means the character does not jerk into
 *    motion from a dead stop in the first frame.
 *
 * The normalisation divides by the un-normalised curve's own value at `t = 1`.
 * That value is already within `1e-6` of 1 for `k = 9`, so this changes the shape
 * by nothing visible — it exists so the settled sample is *exactly* 1 rather than
 * needing a settle assignment on the JS side, which would be a frame of drift.
 */
function entranceSpring(t: number): number {
  const k = ENTRANCE_DECAY;
  const w = ENTRANCE_OMEGA;
  const raw = (x: number) => 1 - Math.exp(-k * x) * (Math.cos(w * x) + (k / w) * Math.sin(w * x));
  return raw(t) / raw(1);
}

/**
 * The entrance at a point in time.
 *
 * `elapsedMs <= 0` is the pre-roll (fully transparent, fully small) and anything
 * at or past {@link ENTRANCE_DURATION_MS} is the settled rest state, so this one
 * function covers "before", "during" and "after" and callers never branch.
 *
 * Opacity is a separate, strictly monotonic ramp rather than a reuse of the
 * spring: the spring overshoots past 1 and dips below it, which would make the
 * character flicker back towards transparent on the way in.
 */
export function entranceProgress(elapsedMs: number): { opacity: number; scale: number } {
  if (!(elapsedMs > 0)) return { opacity: 0, scale: ENTRANCE_FROM_SCALE };
  if (elapsedMs >= ENTRANCE_DURATION_MS) return { opacity: 1, scale: 1 };
  const t = elapsedMs / ENTRANCE_DURATION_MS;
  return {
    opacity: t,
    scale: ENTRANCE_FROM_SCALE + (1 - ENTRANCE_FROM_SCALE) * entranceSpring(t),
  };
}

/**
 * Largest scale the entrance reaches, i.e. the top of the overshoot.
 *
 * Sampled rather than solved: the peak is a root of a transcendental equation,
 * and a dense scan is both exact enough (the curve is smooth and the peak is
 * broad) and impossible to get subtly wrong.
 */
export function entrancePeakScale(): number {
  let peak = 1;
  for (let i = 0; i <= 10000; i++) {
    peak = Math.max(peak, entranceProgress((i / 10000) * ENTRANCE_DURATION_MS).scale);
  }
  return peak;
}

/** Overshoot of the entrance scale as a fraction of the settled size. */
export function entranceOvershoot(): number {
  return entrancePeakScale() - 1;
}

/**
 * Breathe scale at a point in the *cycle*: `0` and `1` are the rest size, `0.5`
 * is the top of the inhale.
 *
 * The half-cosine is `Easing.inOut(Easing.quad)` in closed form — symmetric, zero
 * velocity at both ends, so the loop point is invisible. Using the closed form
 * here keeps the numbers in this file authoritative and lets `breatheKeyframes`
 * below derive the exact `Animated` stages from them instead of restating them.
 */
export function breatheScale(phase: number): number {
  const clamped = phase <= 0 ? 0 : phase >= 1 ? 1 : phase;
  return 1 + BREATHE_AMPLITUDE * (1 - Math.cos(2 * Math.PI * clamped)) * 0.5;
}

/**
 * Blink envelope for the closed frame's opacity: {@link BLINK_EYES_OPEN} = eyes
 * open, {@link BLINK_EYES_SHUT} = eyes shut.
 *
 * `phase` is progress through one blink: `0` wide awake, `0.5` fully shut, `1`
 * open again, so the envelope is a symmetric triangle peaking at the midpoint. A
 * triangle rather than an eased curve because a blink is fast enough (130 ms per
 * half) that any easing would only steal time from the shut instant, and linear
 * makes the closing and opening halves mirror each other exactly.
 *
 * `phase` outside `[0, 1)` is treated as "between blinks" and returns the open
 * value, so a caller can feed it unbounded time without pre-clamping.
 */
export function blinkLayerOpacity(phase: number): number {
  if (!(phase >= 0) || phase >= 1) return BLINK_EYES_OPEN;
  const half = 0.5;
  // Symmetric ramp peaking at the midpoint: 0 at both ends, 1 at `phase = 0.5`.
  const closure = phase < half ? phase / half : (1 - phase) / half;
  return BLINK_EYES_OPEN + (BLINK_EYES_SHUT - BLINK_EYES_OPEN) * closure;
}

/* -------------------------------------------------------------------------- */
/* Blink schedule                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Deterministic hash → `[0, 1)`.
 *
 * FNV-1a over the blink index. Chosen over a seeded PRNG because it is pure:
 * `jitterAt(7)` is a constant, so the test can pin exact values and the schedule
 * survives a reload rather than re-rolling on every mount.
 */
function hash01(n: number): number {
  let hash = 0x811c9dc5;
  // Mix the index one byte at a time (little-endian) so small indices do not
  // produce correlated hashes — adjacent blinks must not look like a pattern.
  let value = Math.abs(Math.trunc(n)) >>> 0;
  for (let i = 0; i < 4; i++) {
    hash ^= value & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    value = Math.floor(value / 256);
  }
  return hash / 0x100000000;
}

/** Signed jitter multiplier for blink number `n`, in `[-BLINK_JITTER, +BLINK_JITTER]`. */
export function jitterAt(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return (hash01(n) * 2 - 1) * BLINK_JITTER;
}

/**
 * The gap between blink `n` and blink `n + 1`, ms. Always inside
 * `[BLINK_MIN_GAP_MS, BLINK_MAX_GAP_MS]`.
 */
export function blinkGapAt(n: number): number {
  if (!Number.isFinite(n)) return BLINK_PERIOD_MS;
  return BLINK_PERIOD_MS * (1 + jitterAt(n));
}

/**
 * Absolute time of blink number `n`, ms after the loops start. `blinkAt(n)` is the
 * sum of the first `n` gaps, so `blinkAt(0)` is `0` — the first blink is the start
 * of the blink train, and every later one is strictly later than its predecessor.
 *
 * Keeping that cumulative identity exact matters because {@link blinkKeyframes}
 * drives the live animation from consecutive gap durations while
 * {@link nextBlinkAt} drives the schedule from absolute times; if the two did not
 * agree, the documented jitter bounds would describe a schedule nothing executes.
 *
 * A negative or non-finite `n` is floored to `0` so callers can index defensively.
 */
export function blinkAt(n: number): number {
  const count = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  let at = 0;
  for (let i = 0; i < count; i++) at += blinkGapAt(i);
  return at;
}

/**
 * The first blink strictly after `elapsedMs`, ms after the loops start.
 *
 * Strictly after, not at-or-after: this answers "when does the *next* one land",
 * so a caller sitting exactly on a blink time is told about the following one and
 * cannot schedule two blinks on the same frame.
 *
 * `BLINK_MAX_BLINKS` bounds the scan. At the tightest gap the first hundred blinks
 * cover roughly six minutes, far beyond any real splash screen; a runaway loop is a
 * worse failure than a late blink.
 */
export const BLINK_MAX_BLINKS = 100;

export function nextBlinkAt(elapsedMs: number): number {
  const from = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  for (let n = 0; n < BLINK_MAX_BLINKS; n++) {
    const at = blinkAt(n);
    if (at > from) return at;
  }
  return blinkAt(BLINK_MAX_BLINKS);
}

/**
 * The whole schedule up to `horizonMs`, as absolute blink times.
 *
 * Starts at index 1, not 0: index 0 is the *start* of the train. Including it
 * would put a blink at `t = 0`, which is exactly the collision with the entrance's
 * settle frame the schedule exists to avoid, so the first entry is always one gap
 * in. This is the contract the test asserts against, and it is also what a designer
 * reads when tuning the rhythm: period, jitter bounds and the "no blink before the
 * entrance is done" rule are all visible in one array.
 */
export function blinkSchedule(horizonMs: number): number[] {
  if (!(horizonMs > 0)) return [];
  const times: number[] = [];
  for (let n = 1; n <= BLINK_MAX_BLINKS; n++) {
    const at = blinkAt(n);
    if (at > horizonMs) break;
    times.push(at);
  }
  return times;
}

/* -------------------------------------------------------------------------- */
/* Animated stage tables                                                      */
/* -------------------------------------------------------------------------- */

/**
 * One `Animated.timing` leg. Values carry their meaning: `scale` is a real scale,
 * `opacity` is a real opacity, and each animated node below is written by exactly
 * one table so no leg can leak into another.
 */
export interface AnimationStage {
  name: string;
  toValue: number;
  duration: number;
  /** Whether this leg eases in and out, or runs linearly. */
  easing: "inOutQuad" | "linear";
}

/**
 * The breathe loop's legs.
 *
 * Derived from {@link breatheScale} by solving the half-cosine for the input
 * phase that produces the peak, so the two representations of the same curve can
 * be asserted equal in the test instead of being kept in sync by hand.
 *
 * `inOutQuad` is not `breatheScale`'s easing — it is the *driver's* easing. The
 * two legs meet at the peak with limited slope, and `inOutQuad` on each leg
 * reproduces the closed form closely enough that the eye cannot tell; the test
 * checks the envelope they trace against the closed form rather than pretending
 * they are identical.
 */
export function breatheKeyframes(): AnimationStage[] {
  return [
    { name: "breathe-in", toValue: breatheScale(0.5), duration: BREATHE_PERIOD_MS / 2, easing: "inOutQuad" },
    { name: "breathe-out", toValue: breatheScale(1), duration: BREATHE_PERIOD_MS / 2, easing: "inOutQuad" },
  ];
}

/**
 * The blink's motion legs, driving the closed frame's opacity: shut, then open.
 *
 * Deliberately only the *motion*, not the idle wait. The caller appends one more
 * leg whose duration is the per-blink gap, and it is that leg which defines when
 * the next blink starts. Keeping the wait out of this table means these durations
 * are a pure description of the eyelid and always sum to exactly
 * {@link BLINK_DURATION_MS}.
 */
export function blinkKeyframes(): AnimationStage[] {
  return [
    { name: "blink-shut", toValue: BLINK_EYES_SHUT, duration: BLINK_CLOSE_MS, easing: "linear" },
    { name: "blink-open", toValue: BLINK_EYES_OPEN, duration: BLINK_REOPEN_MS, easing: "linear" },
  ];
}

/** Timing helper so every leg names its easing the same way. */
function easingOf(stage: AnimationStage) {
  return stage.easing === "linear" ? Easing.linear : Easing.inOut(Easing.quad);
}

/** Keyframe counts used to bake the entrance curves into `interpolate` calls. */
export const ENTRANCE_KEYFRAMES = 32;

/**
 * The entrance, sampled into `interpolate` keyframes.
 *
 * `Animated.timing` with `Easing.linear` between two `Animated.Value`s can only
 * trace a *straight line*, and a straight line cannot overshoot its endpoint. A
 * two-point `interpolate` would therefore flatten the entrance's peak: whichever
 * way the output range is set, either the overshoot is clipped away or the start
 * is pushed up. The curve has to be baked into the keyframes instead.
 *
 * 32 segments over 700 ms is a sample every ~22 ms, so the polygon stays within
 * ~0.05% of the true scale curve — well under the ~3.5% peak it exists to
 * reproduce — while keeping the native driver's keyframe table small.
 *
 * Endpoints are exact: `entranceProgress(0)` is `(0, 0.62)` and
 * `entranceProgress(ENTRANCE_DURATION_MS)` is `(1, 1)`, so the settled value is
 * exactly 1 with no settle assignment to drift on.
 */
export function entranceKeyframes(segments: number = ENTRANCE_KEYFRAMES) {
  const count = Number.isFinite(segments) && segments >= 2 ? Math.floor(segments) : ENTRANCE_KEYFRAMES;
  const inputRange: number[] = [];
  const opacity: number[] = [];
  const scale: number[] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const at = entranceProgress(t * ENTRANCE_DURATION_MS);
    inputRange.push(t);
    opacity.push(at.opacity);
    scale.push(at.scale);
  }
  return { inputRange, opacity, scale };
}

/**
 * How long one blink cycle occupies in the live chain, ms.
 *
 * The chain alternates the eyelid motion with one gap, so a cycle is the blink
 * plus its wait. Exported because it is the number a designer checks against
 * {@link BLINK_PERIOD_MS} when tuning the rhythm.
 */
export function blinkLoopDurationMs(gapMs: number = BLINK_PERIOD_MS): number {
  return BLINK_DURATION_MS + gapMs;
}

/* -------------------------------------------------------------------------- */
/* Component                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The splash stage.
 *
 * Renders as a full-screen black overlay rather than a screen: the caller mounts it
 * on top of the app (and passes `onSettled` to retire the native splash), so this
 * file never touches navigation or the app's own layout.
 */
export function SplashAnimation({ still = false, onSettled }: SplashAnimationProps) {
  // `min(width, height) * 0.62`: on a tall phone the character should be sized by
  // the narrow axis, otherwise it would grow past the comfortable reading size in
  // landscape. `useWindowDimensions` (not `Dimensions.get`) so a rotation
  // re-renders — this is the one input that must not be stale.
  const { width, height } = useWindowDimensions();
  const box = Math.min(width, height) * CHARACTER_SCALE;
  const fittedBox = Math.min(box, Math.max(80, height - 192));

  const entrance = useRef(new Animated.Value(still ? 1 : 0)).current;
  const breathe = useRef(new Animated.Value(0)).current;
  const blink = useRef(new Animated.Value(0)).current;

  // Hoisted out of the render body's JSX so the two `interpolate` calls cannot
  // disagree about the curve they trace.
  const entranceCurve = entranceKeyframes();

  // Keep the settle callback in a ref so a caller passing an inline arrow cannot
  // restart the entrance on every render.
  const settledRef = useRef(onSettled);
  useEffect(() => {
    settledRef.current = onSettled;
  }, [onSettled]);

  useEffect(() => {
    if (still) {
      // Snap to rest and leave the frame alone: no loops, no timers. Note there is
      // deliberately no `onSettled` call — a frozen stage never "enters".
      entrance.setValue(1);
      breathe.setValue(0);
      blink.setValue(0);
      return;
    }

    entrance.setValue(0);
    breathe.setValue(0);
    blink.setValue(0);

    // Breathe is a plain two-leg loop: constant amplitude, constant period, so
    // `Animated.loop` is the whole story and the only `Easing` that matters is the
    // driver's.
    const sway = Animated.loop(
      Animated.sequence(
        breatheKeyframes().map((stage) =>
          Animated.timing(breathe, {
            toValue: (stage.toValue - 1) / BREATHE_AMPLITUDE,
            duration: stage.duration,
            easing: easingOf(stage),
            useNativeDriver: true,
            isInteraction: false,
          }),
        ),
      ),
    );

    // The blink is driven by an explicit recursive chain instead of
    // `Animated.loop`, for one reason: each cycle's idle wait is a *different*
    // length. `Animated.loop` repeats a fixed child, so it could only ever produce
    // a perfectly metronomic blink. Building the sequence per blink lets the wait
    // after blink `n` be `blinkGapAt(n)` — the same deterministic schedule the
    // tests pin — which is what "small deterministic jitter" actually has to mean
    // at runtime rather than in a table nobody executes.
    let blinkEpoch = 0;
    let blinkIndex = 0;
    const shutter = {
      start() {
        const run = () => {
          const epoch = blinkEpoch;
          // The blinking frame is full-bleed over the open one, so each leg sets an
          // absolute opacity: 0 is eyes open, 1 is eyes shut.
          const leg = (stage: AnimationStage) =>
            Animated.timing(blink, {
              toValue: stage.toValue,
              duration: stage.duration,
              easing: easingOf(stage),
              useNativeDriver: true,
            });
          Animated.sequence([
            ...blinkKeyframes().map(leg),
            // The idle wait lives *inside* the sequence, so the eyes are already
            // open and at rest while it runs. Because it is the final leg, its
            // timing defines exactly when the next blink starts.
            Animated.timing(blink, {
              toValue: BLINK_EYES_OPEN,
              duration: blinkGapAt(blinkIndex),
              easing: Easing.linear,
              useNativeDriver: true,
              isInteraction: false,
            }),
          ]).start(({ finished }) => {
            // `finished === false` means our own cleanup stopped this cycle; that
            // is the unpark signal, not a reason to schedule the next one.
            if (!finished || epoch !== blinkEpoch) return;
            blinkIndex += 1;
            run();
          });
        };
        run();
      },
      stop() {
        // Bumping the epoch makes any in-flight callback a no-op, which is what
        // keeps a stopped stage from scheduling "just one more" blink after
        // unmount (a `setState`-after-unmount bug in everything but name).
        blinkEpoch += 1;
        blink.stopAnimation();
      },
    };

    const enter = Animated.timing(entrance, {
      toValue: 1,
      duration: ENTRANCE_DURATION_MS,
      // `Easing.linear` here is exactly what it says: the driver walks the node
      // from 0 to 1 linearly, and the *curve* lives in the interpolations that read
      // it (see `entranceKeyframes`). Using the driver's easing to trace the spring
      // would work too, but then the curve would exist only inside
      // `Easing.out(Easing.back(...))`, whose overshoot is not controllable to the
      // 4% budget this file documents. Baking it into keyframes keeps the component
      // and the test describing the same motion.
      easing: Easing.linear,
      useNativeDriver: true,
    });

    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    enter.start(({ finished }) => {
      if (!finished) return;
      sway.start();
      shutter.start();
      // Deferred by a macrotask so `onSettled` cannot run inside the entrance
      // callback's own frame — a caller that unmounts the stage from `onSettled`
      // would otherwise tear the loops down mid-start.
      settleTimer = setTimeout(() => {
        settleTimer = undefined;
        settledRef.current?.();
      }, 0);
    });

    return () => {
      // Stop everything, JS and native: a loop left running after unmount keeps
      // animating a view that no longer exists and holds the native driver's
      // callback registration open.
      enter.stop();
      sway.stop();
      shutter.stop();
      if (settleTimer !== undefined) clearTimeout(settleTimer);
    };
  }, [still, entrance, breathe, blink]);

  const entranceStyle = {
    opacity: entrance.interpolate({
      inputRange: entranceCurve.inputRange,
      outputRange: entranceCurve.opacity,
    }),
    transform: [
      {
        scale: entrance.interpolate({
          inputRange: entranceCurve.inputRange,
          outputRange: entranceCurve.scale,
        }),
      },
    ],
  };

  const breatheStyle = {
    transform: [
      {
        scale: breathe.interpolate({
          inputRange: [0, 1],
          outputRange: [1, 1 + BREATHE_AMPLITUDE],
        }),
      },
    ],
  };

  // The only thing the blink animates is the closed frame's opacity. Because the two
  // frames are the same size in the same box, there is nothing else it could move
  // without breaking the alignment.
  const blinkStyle = {
    opacity: blink.interpolate({
      inputRange: [0, 1],
      outputRange: [BLINK_EYES_OPEN, BLINK_EYES_SHUT],
    }),
  };

  return (
    // `accessibilityElementsHidden` + `importantForAccessibility="no-hide-descendants"`:
    // the stage is decorative and short-lived, so it must not steal focus from the
    // app that is mounting underneath it or announce an image the user did not ask for.
    <View
      style={styles.stage}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    >
      <SplashPerformance still={still} size={fittedBox}>
      <Animated.View style={[styles.box, entranceStyle]}>
        {/* The character and the blink share ONE breathe node, so the cross-fade can
            never drift against it: both layers are scaled by the same value because
            both are inside it.

            The base layer is the settled character and the closed frame is laid over
            it, rather than cross-fading two blink frames: `whale-maid-blink.png` is
            pixel-identical to `whale-maid.png` (the test pins that), so the two
            choices are visually the same, and this one keeps the code honest about
            which image is "the character". */}
        <Animated.View style={[styles.box, breatheStyle]}>
          <Image
            source={whaleMaid}
            style={styles.box}
            resizeMode="stretch"
            accessibilityIgnoresInvertColors
          />
          {/* Eyes closed, at the identical box and size as the base. Every frame is
              square and fills this box, so `stretch` and `contain` produce identical
              geometry; `stretch` is used for all of them so no layer can disagree
              about how its image fills the box. */}
          <Animated.View style={[styles.box, blinkStyle]} pointerEvents="none">
            <Image
              source={whaleMaidClosed}
              style={styles.box}
              resizeMode="stretch"
              accessibilityIgnoresInvertColors
            />
          </Animated.View>
        </Animated.View>
      </Animated.View>
      </SplashPerformance>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    // RN 0.88's generated types expose `absoluteFill` only — there is no
    // `absoluteFillObject` (that was TS2551) — so the inset box is written out.
    // Spreading `...StyleSheet.absoluteFill` does typecheck (verified), so this is a
    // style choice, not a constraint: spelling the four insets here keeps the one
    // place that defines the stage's geometry explicit.
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    backgroundColor: STAGE_COLOR,
    justifyContent: "center",
  },
  box: {
    // Each frame fills its parent exactly, so the two blink layers are pixel-aligned
    // with each other by construction rather than by matching numbers.
    ...StyleSheet.absoluteFill,
    position: "absolute",
  },
});

export default SplashAnimation;
