/** Landscape frame: width > height, wide session list only past the tablet breakpoint. */
import test from "node:test";
import assert from "node:assert/strict";

import { isLandscapeDetailSheet, resolveLayoutFrame } from "../src/ui/hooks/layout-frame.ts";

test("resolveLayoutFrame stays portrait until the window is wider than it is tall", () => {
  const portrait = resolveLayoutFrame(390, 844);
  assert.equal(portrait.landscape, false);
  assert.equal(portrait.wide, false);
  assert.equal(portrait.twoColumns, false);
  assert.equal(resolveLayoutFrame(800, 800).landscape, false);
  assert.equal(resolveLayoutFrame(Number.NaN, 400).landscape, false);
});

test("resolveLayoutFrame uses the phone rail below the wide breakpoint and a session list only above it", () => {
  const phone = resolveLayoutFrame(900, 412);
  assert.equal(phone.landscape, true);
  assert.equal(phone.wide, false);
  assert.equal(phone.twoColumns, true);
  assert.equal(phone.railWidth, 200);
  assert.equal(phone.detailWidth, 300);

  const narrow = resolveLayoutFrame(680, 360);
  assert.equal(narrow.landscape, true);
  assert.equal(narrow.twoColumns, false);

  const wide = resolveLayoutFrame(1280, 640);
  assert.equal(wide.wide, true);
  assert.equal(wide.railWidth, 240);
  assert.equal(wide.sessionListWidth, 260);
  assert.equal(wide.messageMaxWidth, 900);
});

test("landscape detail sheets are the session panel, not pickers or full-screen previews", () => {
  assert.equal(isLandscapeDetailSheet("session"), true);
  assert.equal(isLandscapeDetailSheet("plan"), true);
  for (const page of ["activity", "job-output", "subagent-history", "timeline"]) assert.equal(isLandscapeDetailSheet(page), false);
  assert.equal(isLandscapeDetailSheet("model"), false);
  assert.equal(isLandscapeDetailSheet("preview"), false);
  assert.equal(isLandscapeDetailSheet("dev-preview"), false);
});
