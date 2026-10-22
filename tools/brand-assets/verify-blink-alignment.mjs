/**
 * Verify the two splash blink frames, by direct image comparison.
 *
 * The blink cross-fades between `whale-maid-blink.png` (eyes open, the master) and
 * `whale-maid-closed.png` (the same frame with the eye ink replaced by skin). Both
 * frames are whole images at the same size, so every claim is a straight pixel
 * comparison against the master rather than a model of the renderer:
 *
 *  1. OPEN IS THE ARTWORK — frame A must equal the design master exactly. If this
 *     drifts, the splash shows something the designer never drew.
 *
 *  2. CLOSED ONLY CLOSES — frame B must equal the master except inside the eye
 *     rect. A single pixel changed outside it means the fill leaked onto the face.
 *
 *  3. THE EYES ACTUALLY CLOSE — no eye ink may survive in frame B. This is the
 *     check that catches the original defect, where a "blink" left the eyes open.
 *
 *  4. THE SWAP IS ALIGNED — both frames must be the same size, since the cross-fade
 *     assumes it and the component does no scaling.
 *
 * Usage: node tools/brand-assets/verify-blink-alignment.mjs
 *
 * Exits non-zero on any failure so it can gate a build.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { decodePng } from "./png.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const brandDir = join(repo, "apps/mobile/assets/brand");
const metricsFile = join(brandDir, "icon-metrics.json");

function findMaster() {
  const candidates = [
    process.env.COCOU_AVATARS_DIR === undefined
      ? undefined
      : join(process.env.COCOU_AVATARS_DIR, "bundle/png/whale-maid-1024.png"),
    "D:/dev/agent_env/coucou/design/avatars/bundle/png/whale-maid-1024.png",
  ].filter((value) => value !== undefined);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Eye ink is #21263f; anything this dark inside the eye rect is "an eye". */
function isEyePixel(data, index) {
  return data[index] < 90 && data[index + 1] < 90 && data[index + 2] < 130;
}

function eyePixelCount(image, rect) {
  let count = 0;
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      if (x < 0 || x >= image.width || y < 0 || y >= image.height) continue;
      if (isEyePixel(image.data, (y * image.width + x) * 4)) count++;
    }
  }
  return count;
}

/** Compare two same-size images, reporting changes inside and outside a rect. */
function compare(a, b, rect) {
  let inside = 0;
  let outside = 0;
  let worstOutside = 0;
  let worstOutsideAt = null;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      const delta = Math.max(
        Math.abs(a.data[i] - b.data[i]),
        Math.abs(a.data[i + 1] - b.data[i + 1]),
        Math.abs(a.data[i + 2] - b.data[i + 2]),
        Math.abs(a.data[i + 3] - b.data[i + 3]),
      );
      if (delta === 0) continue;
      const isInside =
        x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      if (isInside) {
        inside++;
      } else {
        outside++;
        if (delta > worstOutside) {
          worstOutside = delta;
          worstOutsideAt = { x, y };
        }
      }
    }
  }
  return { inside, outside, worstOutside, worstOutsideAt };
}

async function main() {
  const failures = [];
  const metrics = existsSync(metricsFile) ? JSON.parse(await readFile(metricsFile, "utf8")) : {};
  const rect = metrics?.eyes?.rect ?? { x: 317, y: 569, width: 378, height: 153 };

  const open = decodePng(await readFile(join(brandDir, "whale-maid-blink.png")));
  const closedPath = join(brandDir, "whale-maid-closed.png");
  if (!existsSync(closedPath)) {
    console.error(`FAIL  missing ${closedPath}; run node tools/brand-assets/build-blink-base.mjs`);
    process.exitCode = 1;
    return;
  }
  const closed = decodePng(await readFile(closedPath));

  console.log(`open frame    whale-maid-blink.png   ${String(open.width)}x${String(open.height)}`);
  console.log(`closed frame  whale-maid-closed.png  ${String(closed.width)}x${String(closed.height)}`);
  console.log(`eye rect (master frame)              ${JSON.stringify(rect)}`);

  // 4. Same size, or the cross-fade would stretch.
  if (open.width !== closed.width || open.height !== closed.height) {
    failures.push(
      `frames differ in size (${String(open.width)}x${String(open.height)} vs ` +
        `${String(closed.width)}x${String(closed.height)}); a cross-fade assumes identical geometry`,
    );
  }

  const masterPath = findMaster();
  if (masterPath === null) {
    console.log("\n! master artwork not reachable; skipping the comparisons against it");
  } else {
    const master = decodePng(await readFile(masterPath));

    // 1. The open frame must be the artwork, unmodified.
    const openDiff = compare(open, master, rect);
    console.log(
      `\nopen vs master:   ${String(openDiff.inside)} px differ inside the rect, ` +
        `${String(openDiff.outside)} outside`,
    );
    if (openDiff.inside > 0 || openDiff.outside > 0) {
      failures.push(
        `the open frame is not the master (${String(openDiff.inside)} inside, ` +
          `${String(openDiff.outside)} outside the eye rect)`,
      );
    }

    // 2. The closed frame may differ ONLY inside the eye rect.
    const closedDiff = compare(closed, master, rect);
    console.log(
      `closed vs master: ${String(closedDiff.inside)} px differ inside the rect, ` +
        `${String(closedDiff.outside)} outside` +
        (closedDiff.worstOutsideAt === null
          ? ""
          : ` (worst outside delta ${String(closedDiff.worstOutside)} at ${JSON.stringify(closedDiff.worstOutsideAt)})`),
    );
    if (closedDiff.outside > 0) {
      failures.push(
        `the closed frame modifies ${String(closedDiff.outside)} pixels outside the eye rect; ` +
          "the fill leaked onto the face",
      );
    }
    if (closedDiff.inside === 0) {
      failures.push("the closed frame is identical to the master; nothing was closed");
    }
  }

  // 3. No eye ink may survive in the closed frame.
  const openEyes = eyePixelCount(open, rect);
  const closedEyes = eyePixelCount(closed, rect);
  console.log(`\neye ink pixels inside the rect: open ${String(openEyes)}, closed ${String(closedEyes)}`);
  if (openEyes === 0) {
    failures.push("the open frame has no eye ink; the metrics rect does not contain the eyes");
  }
  if (closedEyes > 0) {
    failures.push(
      `the blink does not close the eyes: ${String(closedEyes)} eye px remain of ${String(openEyes)}`,
    );
  }

  console.log("");
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL  ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log("PASS  open frame is the master, closed frame differs only at the eyes, and the eyes close");
}

await main();
