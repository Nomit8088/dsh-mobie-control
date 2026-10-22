/**
 * Blank the whale-maid's eyes so a scale-collapse overlay can blink them.
 *
 * Why this exists
 * ---------------
 * A blink needs EYES CLOSED to be a state something can draw. The design master
 * paints the eyes into the face itself, so an overlay that carries only the eye
 * ink can never produce a blink: collapsing it merely reveals the same open eyes
 * underneath (measured: 120 changed pixels across the whole 1024x1024 frame, and
 * the pixel straight down each eye centre is byte-identical between the
 * fully-open and deepest-blink frames).
 *
 * The fix is to give the splash a character base whose eye region is already
 * skin. The blink overlay then draws the open eyes, and collapsing it reveals
 * closed eyelids.
 *
 * How the fill is computed
 * ------------------------
 * Not by flood-filling one flat colour: the face is a radial gradient
 * (`#fffaf5` -> `#fae8df` from the SVG master), so a flat patch would show a
 * visible disc. Instead each ink pixel takes the colour of the nearest real skin
 * pixel, found by a multi-source BFS that floods outward from every non-ink
 * pixel at once. That reproduces the gradient smoothly across the hole and has
 * no seams to blend afterwards.
 *
 * Alpha is copied from the source untouched, so transparency — including the
 * antialiased silhouette — is bit-for-bit the original. Only RGB inside the eye
 * ink changes.
 */
import { decodePng, encodePng } from "./png.mjs";

/** @typedef {import("./png.mjs").RgbaImage} RgbaImage */

/**
 * Whether a pixel is part of the eye rather than the face — the seed test for
 * the fill's flood.
 *
 * This is deliberately GENEROUS. The design's brow/lens area contains translucent
 * grey pixels (measured ~(138,134,144)) that are neither ink nor skin. If those
 * count as "skin", the flood seeds from them and paints the eyelid with their
 * grey, which shows up as horizontal banding across the closed eye. Only pixels
 * that are clearly bright skin may seed the fill, so everything else joins the
 * region to be replaced.
 *
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} a
 * @returns {boolean}
 */
export function isEyeInk(r, g, b, a) {
  if (a === 0) return true;
  // Bright skin is ~(252,241,234); anything materially darker is not a seed.
  return r < 246 || g < 236 || b < 228;
}

/**
 * How much of a pixel belongs to the eye, from 0 (pure skin) to 1 (pure ink).
 *
 * Coverage is the normalised distance from BRIGHT SKIN, not the distance between
 * two prototypes. The eye sits under a translucent grey lens, so "how far is this
 * from face colour" is the question that actually matters, and it degrades
 * gracefully in the ambiguous middle: pixels already close to skin are barely
 * touched, ink is replaced outright, and the antialiased rim lands in between —
 * which is what stops a pale crescent surviving around the new eyelid.
 *
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} a
 * @returns {number}
 */
export function inkCoverage(r, g, b, a) {
  if (a === 0) return 0;
  // Distance from the local skin tone (~252,241,234) to the ink (#21263f).
  const skinR = 252;
  const skinG = 241;
  const skinB = 234;
  const distance = Math.hypot(r - skinR, g - skinG, b - skinB);
  // 8 levels of tolerance absorbs dithering without leaving a visible edge. The
  // upper bound is below the ink's own distance (~400) on purpose: coverage
  // saturates to a full replacement well before the darkest ink, so eyelids come
  // out evenly skinned instead of retaining a faint grey ghost of the eye.
  const FULL = 150;
  const NEAR = 8;
  return Math.max(0, Math.min(1, (distance - NEAR) / (FULL - NEAR)));
}

/**
 * Blank the eye ink inside `patch`, returning a new image.
 *
 * `patch` is in the image's own pixel coordinates and must fully contain the
 * eyes plus a margin; nothing outside it is touched, so the cost is proportional
 * to the patch rather than the 1024x1024 frame.
 *
 * @param {RgbaImage} source
 * @param {{ x: number, y: number, width: number, height: number }} patch
 * @returns {{ image: RgbaImage, filledPixels: number, inkPixels: number }}
 */
export function blankEyeInk(source, patch) {
  const { width: W, height: H, data } = source;
  const out = { width: W, height: H, data: new Uint8ClampedArray(data) };

  const x0 = Math.max(0, patch.x);
  const y0 = Math.max(0, patch.y);
  const x1 = Math.min(W - 1, patch.x + patch.width - 1);
  const y1 = Math.min(H - 1, patch.y + patch.height - 1);
  const pw = x1 - x0 + 1;
  const ph = y1 - y0 + 1;

  // Multi-source BFS: seed a queue with every non-ink pixel in the patch, then
  // expand until each ink pixel has been claimed by its nearest skin pixel.
  // Running from ALL skin pixels at once (rather than one seed per hole) is what
  // keeps the gradient continuous across the eyelid.
  const nearest = new Int32Array(pw * ph).fill(-1);
  const queue = new Int32Array(pw * ph);
  let head = 0;
  let tail = 0;

  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const index = y * pw + x;
      const pixel = ((y0 + y) * W + x0 + x) * 4;
      if (!isEyeInk(data[pixel], data[pixel + 1], data[pixel + 2], data[pixel + 3])) {
        nearest[index] = index;
        queue[tail++] = index;
      }
    }
  }

  const neighbours = [-1, 1, -pw, pw];
  while (head < tail) {
    const index = queue[head++];
    const source = nearest[index];
    const x = index % pw;
    for (let n = 0; n < 4; n++) {
      const candidate = index + neighbours[n];
      if (candidate < 0 || candidate >= pw * ph) continue;
      // Rows are not connected across the patch edge, or BFS would leak
      // sideways from one scanline into the next.
      if (n < 2) {
        const candidateX = candidate % pw;
        if (Math.abs(candidateX - x) !== 1) continue;
      }
      if (candidate >= pw * ph) continue;
      if (nearest[candidate] !== -1) continue;
      nearest[candidate] = source;
      queue[tail++] = candidate;
    }
  }

  let filledPixels = 0;
  let inkPixels = 0;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const index = y * pw + x;
      const seed = nearest[index];
      if (seed === -1) {
        // The patch is entirely ink, which would mean the patch is too tight to
        // contain any skin. Fail loudly rather than paint a plausible colour.
        throw new Error(`eye patch at (${String(x0)},${String(y0)}) contains no skin pixels`);
      }
      const pixel = ((y0 + y) * W + x0 + x) * 4;
      const r = data[pixel];
      const g = data[pixel + 1];
      const b = data[pixel + 2];
      const a = data[pixel + 3];
      const coverage = inkCoverage(r, g, b, a);
      if (coverage <= 0) continue;
      inkPixels++;
      if (coverage >= 1) filledPixels++;
      // Nearest real skin colour, so the gradient continues through the eyelid.
      const soilX = seed % pw;
      const soilY = (seed - soilX) / pw;
      const soilPixel = ((y0 + soilY) * W + x0 + soilX) * 4;
      const skinR = data[soilPixel];
      const skinG = data[soilPixel + 1];
      const skinB = data[soilPixel + 2];
      const inverse = 1 - coverage;
      out.data[pixel] = Math.round(r * inverse + skinR * coverage);
      out.data[pixel + 1] = Math.round(g * inverse + skinG * coverage);
      out.data[pixel + 2] = Math.round(b * inverse + skinB * coverage);
      // Alpha is deliberately untouched: only the ink is hidden, the silhouette
      // stays identical to the master.
    }
  }

  return { image: out, filledPixels, inkPixels };
}

/**
 * Downscale an RGBA image with an area-average (box) filter.
 *
 * A box filter is the correct reduction for pixel art and for re-exporting at a
 * smaller size: every source pixel contributes exactly once, so nothing is
 * aliased away and the result is deterministic. Nearest-neighbour would drop the
 * antialiased silhouette; bilinear would sample a sparse subset and ring on the
 * hair edges.
 */
export function boxDownscale(source, size) {
  const out = { width: size, height: size, data: new Uint8ClampedArray(size * size * 4) };
  const ratio = source.width / size;
  for (let y = 0; y < size; y++) {
    const sy0 = Math.floor(y * ratio);
    const sy1 = Math.min(source.height, Math.max(sy0 + 1, Math.floor((y + 1) * ratio)));
    for (let x = 0; x < size; x++) {
      const sx0 = Math.floor(x * ratio);
      const sx1 = Math.min(source.width, Math.max(sx0 + 1, Math.floor((x + 1) * ratio)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const pixel = (sy * source.width + sx) * 4;
          // Weight colour by alpha so transparent texels cannot darken an edge.
          const alpha = source.data[pixel + 3] / 255;
          r += source.data[pixel] * alpha;
          g += source.data[pixel + 1] * alpha;
          b += source.data[pixel + 2] * alpha;
          a += alpha;
          count++;
        }
      }
      const outPixel = (y * size + x) * 4;
      if (a > 0) {
        out.data[outPixel] = Math.round(r / a);
        out.data[outPixel + 1] = Math.round(g / a);
        out.data[outPixel + 2] = Math.round(b / a);
        out.data[outPixel + 3] = Math.round((a / count) * 255);
      }
    }
  }
  return out;
}

/** Decode, blank the eyes and re-encode in one step. Exported for reuse. */
export function blankEyesFromFile(buffer, patch) {
  const source = decodePng(buffer);
  const { image, filledPixels, inkPixels } = blankEyeInk(source, patch);
  return { png: encodePng(image), image, filledPixels, inkPixels };
}
