/** Shared timing and geometry for the native splash and its offline preview. */
export const SPLASH_MIN_VISIBLE_MS = 650;
export const SPLASH_EXIT_MS = 140;
export const SPLASH_CONNECTION_WAIT_MS = 5000;
export const SONG_DELAY_MS = 220;
export const SONG_TRANSITION_MS = 380;
export const SONG_HOLD_MS = 1300;
export const SONG_PERIOD_MS = 2 * (SONG_HOLD_MS + SONG_TRANSITION_MS);
export const SONG_SLIDE_PX = 16;
/** Original work songs inspired by DeepSeek's thinking-time humming.
 * One couplet per boot adds variety without delaying startup.
 * Reference: https://www.vgover.com/news/235182
 */
export const SONG_VERSES = [
  ["let me go 🎶", "let me write 🎶"],
  ["let me think 🎶", "let me sing 🎶"],
  ["hum a tune ♪", "a thought in bloom ♫"],
  ["think it through ♪", "a song for you ♫"],
  ["little whale ♪", "ready to sail ♫"],
  ["line by line ♪", "we'll make it shine ♫"],
  ["catch a star ♪", "here we are ♫"],
  ["la la la ♪", "aha, there we are ♫"],
  ["round we go ♪", "let ideas flow ♫"],
  ["tap tap tap ♪", "a tiny code rap ♫"],
] as const;
export const SONG_LINES = SONG_VERSES[0];
export const SONG_COLORS = {
  dark: { bubble: "#1C1C1F", border: "#3F3F46", text: "#F4F4F5" },
  light: { bubble: "#F4F4F5", border: "#D4D4D8", text: "#18181B" },
} as const;

/** Both bubbles stay mounted: the outgoing line rises as its successor rises in. */
export const SONG_INPUT = [0, SONG_HOLD_MS, SONG_HOLD_MS + SONG_TRANSITION_MS, SONG_PERIOD_MS - SONG_TRANSITION_MS, SONG_PERIOD_MS].map((ms) => ms / SONG_PERIOD_MS);
export const SONG_OPACITY = [[1, 1, 0, 0, 1], [0, 0, 1, 1, 0]];
export const SONG_Y = [[0, 0, -SONG_SLIDE_PX, SONG_SLIDE_PX, 0], [SONG_SLIDE_PX, SONG_SLIDE_PX, 0, 0, -SONG_SLIDE_PX]];
export const MASCOT_INPUT = [0, 0.25, 0.5, 0.75, 1];
export const MASCOT_Y = [0, -4, 0, -4, 0];
export const MASCOT_TILT = [0, -2.5, 0, 2.5, 0];

/** Sample exactly the same linear keyframes used by the native driver. */
export function sampleKeyframes(phase: number, input: readonly number[], output: readonly number[]): number {
  const p = Math.max(0, Math.min(1, phase));
  for (let i = 1; i < input.length; i += 1) {
    if (p <= input[i]!) {
      const t = (p - input[i - 1]!) / (input[i]! - input[i - 1]!);
      return output[i - 1]! + (output[i]! - output[i - 1]!) * t;
    }
  }
  return output[output.length - 1]!;
}
