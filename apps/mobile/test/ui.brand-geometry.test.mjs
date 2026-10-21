/**
 * Guard rails for the generated brand geometry
 * (`apps/mobile/src/ui/brand/dsh-brand-geometry.ts`).
 *
 * The file is generated from the installed DSH Web GUI bundle, and the HTML
 * preview draws from it as data. If a regeneration ever changes its shape, the
 * app bar and the preview would silently diverge, so the invariants that both
 * surfaces rely on are asserted here.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  BRAND_LOCKUP_BADGE_CLIP,
  BRAND_LOCKUP_GLYPHS,
  BRAND_LOCKUP_MARK_SLOT,
  BRAND_LOCKUP_PILL,
  BRAND_LOCKUP_VIEWBOX,
  BRAND_MARK_PATH,
  BRAND_MARK_VIEWBOX,
} from "../src/ui/brand/dsh-brand-geometry.ts";

const PATH_DATA = /^M-?[\d.]+ -?[\d.]+[0-9A-Za-z.,\- ]*$/;

test("the whale mark is a single closed path on the documented viewBox", () => {
  assert.match(BRAND_MARK_PATH, PATH_DATA);
  assert.ok(BRAND_MARK_PATH.length > 1000, "the official mark is a long path");
  assert.ok(BRAND_MARK_PATH.trimEnd().endsWith("Z"), "the mark path closes");
  // The lockup reserves this exact slot for the mark, so the two must agree.
  assert.equal(BRAND_MARK_VIEWBOX.width, 23.16);
  assert.equal(BRAND_MARK_VIEWBOX.height, 17.04);
});

test("the lockup keeps the product's 182 x 24 viewBox", () => {
  assert.deepEqual(BRAND_LOCKUP_VIEWBOX, { width: 182, height: 24 });
});

test("the lockup draws the wordmark, then the whale, then the badge", () => {
  const glyphs = BRAND_LOCKUP_GLYPHS;
  assert.ok(glyphs.length >= 15, "deepseek + HARNESS need many glyphs");

  const markIndexes = glyphs.flatMap((glyph, index) => (glyph.mark === true ? [index] : []));
  assert.equal(markIndexes.length, 1, "the whale appears exactly once");
  const markIndex = markIndexes[0];

  // The whale sits between the wordmark (left of it) and the badge (right).
  const inkAfterMark = glyphs.slice(markIndex + 1).filter((glyph) => glyph.tone === "ink");
  assert.equal(inkAfterMark.length, 0, "no plain-ink glyph may follow the whale");

  const mark = glyphs[markIndex];
  assert.equal(mark.d, BRAND_MARK_PATH, "the mark glyph reuses the shared path");
  assert.equal(mark.tone, "ink");
});

test("the badge glyphs are the inverted ones and the pill encloses them", () => {
  const inverted = BRAND_LOCKUP_GLYPHS.filter((glyph) => glyph.tone === "inverted");
  assert.equal(inverted.length, 7, "H A R N E S S");
  for (const glyph of inverted) assert.match(glyph.d, PATH_DATA);

  // Every badge glyph must be clipped inside the pill, or it would spill out.
  assert.ok(BRAND_LOCKUP_BADGE_CLIP.x >= BRAND_LOCKUP_PILL.x, "clip starts inside the pill");
  assert.ok(BRAND_LOCKUP_BADGE_CLIP.y >= BRAND_LOCKUP_PILL.y, "clip starts inside the pill");
  assert.ok(
    BRAND_LOCKUP_BADGE_CLIP.x + BRAND_LOCKUP_BADGE_CLIP.width <=
      BRAND_LOCKUP_PILL.x + BRAND_LOCKUP_PILL.width + 0.001,
    "clip ends inside the pill",
  );
  assert.ok(
    BRAND_LOCKUP_BADGE_CLIP.y + BRAND_LOCKUP_BADGE_CLIP.height <=
      BRAND_LOCKUP_PILL.y + BRAND_LOCKUP_PILL.height + 0.001,
    "clip ends inside the pill",
  );
});

test("the whale's slot matches the mark size, so it is drawn unscaled", () => {
  // The product translates the mark into this slot; a scale mismatch would
  // squash the whale in the drawer header. The slot is 0.0035pt taller than the
  // rounded viewBox, which is upstream rounding and far below one device pixel.
  assert.ok(
    Math.abs(BRAND_LOCKUP_MARK_SLOT.width - BRAND_MARK_VIEWBOX.width) < 0.01,
    `slot width ${BRAND_LOCKUP_MARK_SLOT.width} vs mark ${BRAND_MARK_VIEWBOX.width}`,
  );
  assert.ok(
    Math.abs(BRAND_LOCKUP_MARK_SLOT.height - BRAND_MARK_VIEWBOX.height) < 0.01,
    `slot height ${BRAND_LOCKUP_MARK_SLOT.height} vs mark ${BRAND_MARK_VIEWBOX.height}`,
  );
});
