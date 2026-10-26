/** Shared timing and geometry for the native splash and its offline preview. */
export const SPLASH_MIN_VISIBLE_MS = 3500;
export const SONG_DELAY_MS = 780;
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
  ["哼着小曲想一想 ♪", "灵感马上就靠岸 ♫"],
  ["一边想呀一边唱 ♪", "答案慢慢有形状 ♫"],
  ["小鲸鱼呀游呀游 ♪", "捎个灵感就回头 ♫"],
  ["代码一行又一行 ♪", "小曲轻轻接着唱 ♫"],
  ["捡颗星星当音符 ♪", "串起脑海小思路 ♫"],
  ["啦啦啦，想到了 ♪", "再把细节对一对 ♫"],
  ["思路绕个小小弯 ♪", "哼着歌儿找答案 ♫"],
  ["键盘滴答打个拍 ♪", "小鲸带着灵感来 ♫"],
] as const;
export const SONG_LINES = SONG_VERSES[0];
export const SONG_COLORS = { bubble: "#1C1C1F", border: "#3F3F46", text: "#F4F4F5" } as const;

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
