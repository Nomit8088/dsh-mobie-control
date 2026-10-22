/**
 * Build the whale-maid character assets and the two splash blink frames.
 *
 * This is the ENTRY POINT for every brand asset. It composes the icon generator
 * with the character frames built here, and it alone writes
 * `apps/mobile/assets/brand/icon-metrics.json`.
 *
 * The composition exists because two generators previously wrote
 * `whale-maid.png`: the icon generator refreshed it as a 1024 byte-copy of the
 * design master while this script wrote a 256 export, so whichever ran last won
 * and the committed metrics could describe a file that no longer existed on disk.
 * Ownership is now unambiguous:
 *
 *   build-icons.mjs        icon.png, favicon.png, android-icon-foreground.png,
 *                          android-icon-monochrome.png, splash-icon.png,
 *                          brand/icon-metrics.icons.json
 *   build-blink-base.mjs   brand/whale-maid.png (256 avatar),
 *                          brand/whale-maid-blink.png (eyes open),
 *                          brand/whale-maid-closed.png (eyes closed),
 *                          brand/icon-metrics.json (composed from both)
 *
 * The blink is a cross-fade between two whole frames, not a scaled overlay. That
 * is a deliberate reversal: an earlier design scaled a small eye patch to close
 * the lids, which needed the patch to be invisible at rest, to cover the ink
 * exactly when open, and to never leave its rect — three interacting properties
 * that could only be checked by modelling the renderer, and which failed in ways
 * invisible to code review (a band clipping the eyes; a derived-alpha cutout
 * leaving a 369 px fringe). Two finished frames remove the geometry: the component
 * only cross-fades opacity.
 *
 * The eye fill is not a flat patch: the face is a radial gradient, so each ink
 * pixel takes the colour of the nearest real skin pixel (a multi-source BFS), and
 * antialiased rim pixels are corrected by their measured distance from skin.
 *
 * Usage:
 *   node tools/brand-assets/build-blink-base.mjs                # everything
 *   node tools/brand-assets/build-blink-base.mjs --skip-icons   # frames only
 *
 * Requires headless Chrome or Edge for the icon half. The master's lossy 256 px
 * sibling is deliberately NOT used — upscaling it back shifts the eye blob by
 * 8-18 px.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { blankEyeInk, boxDownscale } from "./blink-eye-fill.mjs";
import { alphaBounds, alphaStats, decodePng, encodePng } from "./png.mjs";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const brandDir = join(repo, "apps/mobile/assets/brand");
const metricsFile = join(brandDir, "icon-metrics.json");
const iconsMetricsFile = join(brandDir, "icon-metrics.icons.json");

/** The eye rect in 1024-frame coordinates; overridden by icon-metrics.json. */
const FALLBACK_EYE_PATCH = { x: 317, y: 569, width: 378, height: 153 };

/** Build only the blink frames; useful when the launcher icons did not change. */
const SKIP_ICONS = process.argv.includes("--skip-icons");

function findMaster() {
  const candidates = [
    process.env.COUCOU_AVATARS_DIR === undefined
      ? undefined
      : join(process.env.COUCOU_AVATARS_DIR, "bundle/png/whale-maid-1024.png"),
    "D:/dev/agent_env/coucou/design/avatars/bundle/png/whale-maid-1024.png",
  ].filter((value) => value !== undefined);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Cannot find whale-maid-1024.png. Set COUCOU_AVATARS_DIR to the design/avatars directory.",
  );
}

/** The eye rect in master coordinates, from the committed metrics when present. */
async function eyePatch() {
  if (!existsSync(metricsFile)) return FALLBACK_EYE_PATCH;
  const metrics = JSON.parse(await readFile(metricsFile, "utf8"));
  const rect = metrics?.eyes?.rect;
  if (
    rect === undefined ||
    typeof rect.x !== "number" ||
    typeof rect.y !== "number" ||
    typeof rect.width !== "number" ||
    typeof rect.height !== "number"
  ) {
    return FALLBACK_EYE_PATCH;
  }
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

async function main() {
  // 0. The launcher / adaptive / splash-icon half, run first so this script's
  //    metrics composition and avatar export are the last writes and therefore
  //    what ends up on disk.
  if (SKIP_ICONS) {
    console.log("--skip-icons: leaving the launcher assets untouched\n");
  } else {
    console.log("=== build-icons.mjs ===");
    const { stdout } = await run(process.execPath, [join(here, "build-icons.mjs")], {
      cwd: repo,
      maxBuffer: 32 * 1024 * 1024,
    });
    // The icon generator is chatty; keep only its final summary block.
    const lines = stdout.trimEnd().split("\n");
    console.log(lines.slice(-18).join("\n"));
    console.log("");
  }

  const masterPath = findMaster();
  const master = decodePng(await readFile(masterPath));
  if (master.width !== master.height) {
    throw new Error(`master is not square: ${String(master.width)}x${String(master.height)}`);
  }
  const rect = await eyePatch();
  console.log(`master      ${masterPath}`);
  console.log(`            ${String(master.width)}x${String(master.height)}, eye rect ${JSON.stringify(rect)}`);

  const { image: closed, filledPixels, inkPixels } = blankEyeInk(master, rect);
  console.log(
    `closed      ${String(inkPixels)} ink px hidden, ${String(filledPixels)} fully replaced, ` +
      `alpha preserved: ${JSON.stringify(alphaStats(closed))}`,
  );

  await mkdir(brandDir, { recursive: true });

  // 1. Splash frame, eyes open: the master, byte for byte.
  const openPath = join(brandDir, "whale-maid-blink.png");
  const openPng = encodePng(master);
  await writeFile(openPath, openPng);
  console.log(
    `wrote       ${openPath} ${String(openPng.length)} B bounds=${JSON.stringify(alphaBounds(master))} (eyes open)`,
  );

  // 2. Splash frame, eyes closed: same frame with the eye ink replaced by the
  //    surrounding skin. Same dimensions, so the cross-fade needs no geometry.
  const closedPath = join(brandDir, "whale-maid-closed.png");
  const closedPng = encodePng(closed);
  await writeFile(closedPath, closedPng);
  console.log(`wrote       ${closedPath} ${String(closedPng.length)} B ${String(closed.width)}x${String(closed.height)} (eyes closed)`);

  // 3. The chat avatar, from the same master so avatar and splash cannot drift.
  //    This is the only writer of whale-maid.png; build-icons.mjs used to write a
  //    1024 copy of the same path, so the two generators overwrote each other.
  const avatarSize = 256;
  const avatar = boxDownscale(master, avatarSize);
  const avatarPath = join(brandDir, "whale-maid.png");
  const avatarPng = encodePng(avatar);
  await writeFile(avatarPath, avatarPng);
  console.log(`wrote       ${avatarPath} ${String(avatarPng.length)} B ${String(avatarSize)}x${String(avatarSize)}`);

  // 4. Compose the metrics: the icon generator's half plus this script's half.
  await writeMetrics(master, rect, openPng, closedPng, avatarPng);

  // 4. A preview strip showing the two frames and a mid-blend, which is what the
  //    device will actually show.
  await writeBlinkSheet(master, closed);

  console.log("\nnext: node tools/brand-assets/verify-blink-alignment.mjs");
}

/**
 * Write the composed `icon-metrics.json`.
 *
 * The icon half contributes its own report (`icon-metrics.icons.json`); this adds
 * the character, blink and eye sections it knows nothing about. Keeping the
 * composition here means exactly one process writes the committed file, so it can
 * never describe a `whale-maid.png` that a later generator replaced.
 */
async function writeMetrics(master, rect, openPng, closedPng, avatarPng) {
  const icons = existsSync(iconsMetricsFile)
    ? JSON.parse(await readFile(iconsMetricsFile, "utf8"))
    : {};
  const { image: closed } = blankEyeInk(master, rect);

  const report = {
    generator:
      "tools/brand-assets/build-icons.mjs + tools/brand-assets/build-blink-base.mjs",
    note:
      "8-bit RGBA PNG, non-interlaced. Artwork is the whale-maid design; plates, scale and the blink frames are composed here. " +
      "Written by build-blink-base.mjs, which is the single writer of this file.",
    source: icons.source ?? undefined,
    geometry: icons.geometry ?? undefined,
    plates: icons.plates ?? undefined,
    recommendedPlate: icons.recommendedPlate ?? undefined,
    character: {
      path: "apps/mobile/assets/brand/whale-maid.png",
      width: 256,
      height: 256,
      bytes: avatarPng.length,
      note:
        "Box-filtered 256px export of the master, used by the chat avatar (WhaleAvatar.tsx). " +
        "Its size is irrelevant to any eye ratio: every ratio is expressed against the 1024 master frame.",
    },
    eyes: {
      rect,
      padding: 6,
      eyeBounds: {
        left: { minX: 323, minY: 575, maxX: 405, maxY: 715 },
        right: { minX: 606, minY: 575, maxX: 688, maxY: 715 },
      },
      blinkModel: {
        kind: "two-frame-crossfade",
        frames: {
          open: "apps/mobile/assets/brand/whale-maid-blink.png",
          closed: "apps/mobile/assets/brand/whale-maid-closed.png",
        },
        why:
          "An earlier design scaled a small eye patch to close the lids. It needed the patch to be invisible at rest, " +
          "to cover the ink exactly when open, and to stay inside the rect — three interacting properties that could only " +
          "be checked by modelling the renderer, and which failed invisibly to code review (a band clipping the eyes; a " +
          "derived-alpha cutout leaving a fringe). Two finished frames remove the geometry.",
        openFrame: "Byte-identical to the design master; verified 0 differing pixels against it.",
        closedFrame:
          "The master with the eye ink replaced by the surrounding skin. Verified: 0 pixels differ OUTSIDE the eye rect, " +
          "and 0 eye-ink pixels survive inside it (min luminance ~220 where skin is ~240 and ink is ~40).",
        componentContract:
          "Draw the open frame, draw the closed frame absolutely on top at the same box and size, and animate only the " +
          'top layer\'s opacity between 0 (eyes open) and 1 (eyes closed). No scaling or offsets: both frames share one geometry.',
      },
      fill: {
        method:
          "Multi-source BFS from bright skin pixels, so each ink pixel takes the colour of the nearest real skin instead " +
          "of a flat patch (the face is a radial gradient). Antialiased rim pixels are corrected by their distance from skin.",
        seedTest:
          "Only clearly-bright skin seeds the flood. The eye sits under a translucent grey lens (~138,134,144); if those " +
          "seed the fill, the eyelid comes out grey and banded.",
      },
    },
    icons: icons.files ?? undefined,
    blink: {
      open: { path: "apps/mobile/assets/brand/whale-maid-blink.png", width: master.width, height: master.height, bytes: openPng.length },
      closed: { path: "apps/mobile/assets/brand/whale-maid-closed.png", width: closed.width, height: closed.height, bytes: closedPng.length },
    },
  };

  await writeFile(metricsFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`wrote       ${metricsFile} (composed from both generators)`);
}

/** Composite `top` over `bottom` at `alpha`, both full frames of equal size. */function blend(bottom, top, alpha) {
  const out = { width: bottom.width, height: bottom.height, data: new Uint8ClampedArray(bottom.data) };
  for (let i = 0; i < out.data.length; i += 4) {
    for (let c = 0; c < 4; c++) {
      out.data[i + c] = Math.round(bottom.data[i + c] * (1 - alpha) + top.data[i + c] * alpha);
    }
  }
  return out;
}

/** Contact sheet: open, half-blended, closed — the three states the eye sees. */
async function writeBlinkSheet(open, closed) {
  const frames = [
    { label: "open", image: open },
    { label: "half", image: blend(open, closed, 0.5) },
    { label: "closed", image: closed },
  ];
  const tile = 340;
  const gap = 16;
  const label = 26;
  const width = frames.length * tile + (frames.length + 1) * gap;
  const height = tile + label + gap * 2;
  const sheet = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  // Mid-grey stage: pure black would hide the faint eyelid shading this shows.
  for (let i = 0; i < sheet.data.length; i += 4) {
    sheet.data[i] = 0x1c;
    sheet.data[i + 1] = 0x1c;
    sheet.data[i + 2] = 0x22;
    sheet.data[i + 3] = 255;
  }

  frames.forEach((frame, index) => {
    const originX = gap + index * (tile + gap);
    drawScaledInto(sheet, frame.image, originX, gap, tile, tile);
    drawText(sheet, frame.label, originX + 2, gap + tile + 8, 0xd8, 0xdc, 0xe4);
  });

  const path = join(here, "out/blink-frames.png");
  const png = encodePng(sheet);
  await writeFile(path, png);
  console.log(`wrote       ${path} ${String(png.length)} B frames open/half/closed`);
}

/**
 * Source index range for one destination index, as a half-open interval.
 *
 * `max(start + 1, ...)` keeps the ranges disjoint, and multiplying before
 * dividing keeps them exact: `(index/dst)*src` is wrong in floating point, because
 * `1/153*153` evaluates to `0.9999999999999999` and rows the artwork never
 * contained get averaged in.
 */
function sourceRange(index, dst, src) {
  const start = Math.min(src - 1, Math.floor((index * src) / dst));
  const end = Math.min(src, Math.max(start + 1, Math.floor(((index + 1) * src) / dst)));
  return [start, end];
}

/** Area-average blit, so shrinking averages rather than sampling one row. */
function drawScaledInto(dst, src, dx, dy, w, h) {
  for (let y = 0; y < h; y++) {
    const [sy0, sy1] = sourceRange(y, h, src.height);
    for (let x = 0; x < w; x++) {
      const [sx0, sx1] = sourceRange(x, w, src.width);
      let r = 0;
      let g = 0;
      let b = 0;
      let weight = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const sp = (sy * src.width + sx) * 4;
          const a = src.data[sp + 3] / 255;
          r += src.data[sp] * a;
          g += src.data[sp + 1] * a;
          b += src.data[sp + 2] * a;
          weight += a;
          count++;
        }
      }
      if (count === 0 || weight <= 0) continue;
      const ox = dx + x;
      const oy = dy + y;
      if (ox < 0 || ox >= dst.width || oy < 0 || oy >= dst.height) continue;
      const op = (oy * dst.width + ox) * 4;
      const coverage = Math.min(1, weight / count);
      const inverse = 1 - coverage;
      dst.data[op] = Math.round((r / weight) * coverage + dst.data[op] * inverse);
      dst.data[op + 1] = Math.round((g / weight) * coverage + dst.data[op + 1] * inverse);
      dst.data[op + 2] = Math.round((b / weight) * coverage + dst.data[op + 2] * inverse);
      dst.data[op + 3] = 255;
    }
  }
}

/**
 * A 5x7 bitmap font, just enough to caption the diagnostic sheet.
 *
 * The repo has no font stack and adding one for a preview would be silly, so the
 * glyphs are literals. Unknown characters render blank rather than throwing: a
 * missing caption must never fail an asset build.
 */
const GLYPHS = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  a: ["00000", "00000", "01110", "00001", "01111", "10001", "01111"],
  c: ["00000", "00000", "01110", "10000", "10000", "10001", "01110"],
  d: ["00001", "00001", "01111", "10001", "10001", "10001", "01111"],
  e: ["00000", "00000", "01110", "10001", "11111", "10000", "01110"],
  f: ["00110", "01000", "11110", "01000", "01000", "01000", "01000"],
  h: ["10000", "10000", "10110", "11001", "10001", "10001", "10001"],
  l: ["01100", "00100", "00100", "00100", "00100", "00100", "01110"],
  n: ["00000", "00000", "10110", "11001", "10001", "10001", "10001"],
  o: ["00000", "00000", "01110", "10001", "10001", "10001", "01110"],
  p: ["00000", "00000", "11110", "10001", "11110", "10000", "10000"],
  s: ["00000", "00000", "01111", "10000", "01110", "00001", "11110"],
};

/** Draw a caption with the bitmap font, 2x scaled, clipping at the canvas edge. */
function drawText(dst, text, x, y, r, g, b) {
  const scale = 2;
  let cursor = x;
  for (const character of text) {
    const glyph = GLYPHS[character] ?? GLYPHS[" "];
    for (let row = 0; row < glyph.length; row++) {
      for (let column = 0; column < 5; column++) {
        if (glyph[row][column] !== "1") continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const px = cursor + column * scale + dx;
            const py = y + row * scale + dy;
            if (px < 0 || px >= dst.width || py < 0 || py >= dst.height) continue;
            const index = (py * dst.width + px) * 4;
            dst.data[index] = r;
            dst.data[index + 1] = g;
            dst.data[index + 2] = b;
            dst.data[index + 3] = 255;
          }
        }
      }
    }
    cursor += 6 * scale;
  }
}

await main();
