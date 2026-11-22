import test from "node:test";
import assert from "node:assert/strict";
import {
  SONG_DELAY_MS, SONG_HOLD_MS, SONG_TRANSITION_MS, SONG_PERIOD_MS, SONG_INPUT,
  SONG_OPACITY, SONG_Y, SPLASH_MIN_VISIBLE_MS, sampleKeyframes,
} from "../src/ui/brand/splash-timeline.ts";

const opacity = (line, p) => sampleKeyframes(p, SONG_INPUT, SONG_OPACITY[line]);
const y = (line, p) => sampleKeyframes(p, SONG_INPUT, SONG_Y[line]);

test("the lyric handoff overlaps at half opacity, with old above and new below", () => {
  const midway = (SONG_HOLD_MS + SONG_TRANSITION_MS / 2) / SONG_PERIOD_MS;
  assert.ok(Math.abs(opacity(0, midway) - 0.5) < 1e-10);
  assert.ok(Math.abs(opacity(1, midway) - 0.5) < 1e-10);
  assert.ok(Math.abs(y(0, midway) + 8) < 1e-10);
  assert.ok(Math.abs(y(1, midway) - 8) < 1e-10);
});

test("every point of the lyric loop keeps a readable layer and bounded opacity", () => {
  for (let ms = 0; ms <= SONG_PERIOD_MS; ms += 4) {
    const p = ms / SONG_PERIOD_MS;
    const a = opacity(0, p), b = opacity(1, p);
    assert.ok(a >= 0 && a <= 1 && b >= 0 && b <= 1);
    assert.ok(Math.abs(a + b - 1) < 1e-10, "no empty gap or opacity flash");
  }
  for (let line = 0; line < 2; line += 1) {
    assert.equal(opacity(line, 0), opacity(line, 1));
    if (opacity(line, 0) > 0) assert.equal(y(line, 0), y(line, 1), "visible layers join without a jump");
  }
});

test("the first lyric appears in the short startup and a longer wait can show the second", () => {
  assert.ok(SONG_DELAY_MS + SONG_TRANSITION_MS <= SPLASH_MIN_VISIBLE_MS);
  assert.equal(opacity(0, (SPLASH_MIN_VISIBLE_MS - SONG_DELAY_MS) / SONG_PERIOD_MS), 1);
  assert.equal(opacity(1, (SONG_HOLD_MS + SONG_TRANSITION_MS) / SONG_PERIOD_MS), 1);
});
