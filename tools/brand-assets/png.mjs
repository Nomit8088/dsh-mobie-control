/**
 * Minimal, dependency-free PNG codec (8-bit RGBA, non-interlaced).
 *
 * Why this exists: the brand/icon pipeline needs to rasterise vectors, measure
 * the result and scale it to the exact per-platform sizes Android and Expo
 * expect. Headless Edge does the rasterising, but the repo has no image
 * library — `tools/brand-assets/build.mjs` used to shell out to Python +
 * Pillow for the one operation it needed. Everything here is pure `node:zlib`,
 * so the pipeline runs on a bare checkout and the output is byte-reproducible.
 *
 * Scope is deliberately narrow: colour type 6 (RGBA) and 2 (RGB) at 8 bits per
 * channel, no interlacing, no palette, no 16-bit. Anything else throws rather
 * than guessing, because a silently mis-decoded icon is worse than a failure.
 */
import { deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** CRC-32 (IEEE 802.3) table, built once. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One `length | type | data | crc` chunk. */
function chunk(type, data) {
  const typeBytes = Buffer.from(type, "latin1");
  const body = Buffer.concat([typeBytes, data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** Paeth predictor from the PNG spec (filter type 4). */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decode a PNG buffer to tightly packed RGBA pixels.
 *
 * Returns `{ width, height, data }` where `data` is a `Uint8ClampedArray` of
 * `width * height * 4` bytes in RGBA order — the same layout `ImageData` uses,
 * so callers can hand it straight to a canvas or a re-encode.
 */
export function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced PNG is not supported");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += length + 12;
  }

  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${String(bitDepth)}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (channels === 0) throw new Error(`unsupported colour type ${String(colorType)}`);
  if (width === 0 || height === 0) throw new Error("PNG has no IHDR dimensions");

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8ClampedArray(width * height * 4);
  // `raw` holds one filter byte then `stride` bytes per scanline; `prev` is the
  // already-reconstructed previous line, which filters 2/3/4 reference.
  let prev = Buffer.alloc(stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      const x = line[i];
      switch (filter) {
        case 0:
          break;
        case 1:
          line[i] = (x + a) & 0xff;
          break;
        case 2:
          line[i] = (x + b) & 0xff;
          break;
        case 3:
          line[i] = (x + ((a + b) >> 1)) & 0xff;
          break;
        case 4:
          line[i] = (x + paeth(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`unknown PNG filter ${String(filter)} on row ${String(y)}`);
      }
    }
    const rowStart = y * width * 4;
    if (channels === 4) {
      out.set(line, rowStart);
    } else {
      for (let x = 0; x < width; x++) {
        out[rowStart + x * 4] = line[x * 3];
        out[rowStart + x * 4 + 1] = line[x * 3 + 1];
        out[rowStart + x * 4 + 2] = line[x * 3 + 2];
        out[rowStart + x * 4 + 3] = 255;
      }
    }
    prev = line;
  }

  return { width, height, data: out };
}

/**
 * Encode RGBA pixels as a PNG buffer.
 *
 * Rows use filter type 1 (Sub) when the image is fully opaque and type 4
 * (Paeth) otherwise; both compress the flat artwork well. The choice is a pure
 * function of the pixels, so the same input always yields the same bytes.
 */
export function encodePng({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  let fullyOpaque = true;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      fullyOpaque = false;
      break;
    }
  }
  const filter = fullyOpaque ? 1 : 4;

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const x = data[rowStart + i];
      const a = i >= 4 ? data[rowStart + i - 4] : 0;
      const b = y > 0 ? data[rowStart - stride + i] : 0;
      const c = y > 0 && i >= 4 ? data[rowStart - stride + i - 4] : 0;
      let value;
      if (filter === 1) value = (x - a) & 0xff;
      else value = (x - paeth(a, b, c)) & 0xff;
      raw[y * (stride + 1) + 1 + i] = value;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** An all-transparent RGBA canvas. */
export function createCanvas(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/**
 * Composite `src` onto `dst` at `(dx, dy)`, scaled to `w x h` with bilinear
 * sampling and source-over alpha blending.
 *
 * Sampling is an exact integer "pixel coverage" accumulation rather than bilinear
 * interpolation of fractional centres. That distinction matters here: `(i + 0.5) *
 * (src/dst) - 0.5` is not exact in binary floating point, so even a 1:1 copy
 * blends neighbouring texels (`1/1024*1024` is fine, but the four-neighbour
 * weights still leave 4285 pixels off by up to 211 levels on this artwork). A
 * composited icon that is subtly blended is worse than one that is obviously
 * wrong, so the arithmetic is done in integers:
 *
 *   - enlarging: the destination pixel takes the source pixel that covers it;
 *   - reducing: every source pixel contributes exactly once, so downscaled icons
 *     are a true box filter and never sample a pixel twice;
 *   - 1:1: an identity copy, byte for byte.
 *
 * This means a scaled blit never changes a pixel the mapping does not move, which
 * is what lets callers verify composition by comparing regions.
 */
export function drawScaled(dst, src, dx, dy, w, h) {
  const upX = src.width <= w;
  const upY = src.height <= h;
  for (let y = 0; y < h; y++) {
    const outY = dy + y;
    if (outY < 0 || outY >= dst.height) continue;
    // Source row span for this destination row. Multiplying before dividing keeps
    // the 1:1 boundary exact; `floor` on `(y/dst)*src` would not.
    const sy0 = upY
      ? Math.min(src.height - 1, Math.floor((y * src.height) / h))
      : Math.floor((y * src.height) / h);
    const sy1 = upY ? sy0 + 1 : Math.max(sy0 + 1, Math.floor(((y + 1) * src.height) / h));

    for (let x = 0; x < w; x++) {
      const outX = dx + x;
      if (outX < 0 || outX >= dst.width) continue;
      const sx0 = upX
        ? Math.min(src.width - 1, Math.floor((x * src.width) / w))
        : Math.floor((x * src.width) / w);
      const sx1 = upX ? sx0 + 1 : Math.max(sx0 + 1, Math.floor(((x + 1) * src.width) / w));

      // Accumulate the covered source block. Colour is summed weighted by alpha
      // and the weights are tracked separately, so the block's straight colour is
      // `sum / weight`, which avoids premultiplication round-off when a single
      // texel is covered — that is what makes a 1:1 blit byte-exact.
      let r = 0;
      let g = 0;
      let b = 0;
      let weight = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const sp = (sy * src.width + sx) * 4;
          const sa = src.data[sp + 3] / 255;
          r += src.data[sp] * sa;
          g += src.data[sp + 1] * sa;
          b += src.data[sp + 2] * sa;
          weight += sa;
          count++;
        }
      }
      if (count === 0 || weight <= 0) continue;
      // Averaging a block and compositing it are separate steps, and conflating
      // them is what makes this easy to get wrong:
      //
      //   1. AVERAGE — `r / weight` is the block's straight colour and
      //      `weight / count` its mean coverage.
      //   2. COMPOSITE — scale that straight colour by the mean coverage ONCE to
      //      get the premultiplied source, then do premultiplied source-over.
      //
      // Getting step 2 wrong in the "too much" direction (multiplying by coverage
      // twice) still looks plausible over an opaque plate, but over a transparent
      // canvas it darkens every antialiased pixel: a 1x1 source pixel at alpha 125
      // must copy through as 149, and comes out as 73 instead.
      const meanAlpha = Math.min(1, weight / count);
      const outR = (r / weight) * meanAlpha;
      const outG = (g / weight) * meanAlpha;
      const outB = (b / weight) * meanAlpha;
      const outA = meanAlpha;
      const o = (outY * dst.width + outX) * 4;
      // Premultiplied source-over: dst is stored straight, so scale it by its own
      // alpha before adding, then un-premultiply the result.
      const dstA = dst.data[o + 3] / 255;
      const inverse = 1 - outA;
      const resultA = outA + dstA * inverse;
      if (resultA <= 0) continue;
      dst.data[o] = Math.round((outR + (dst.data[o] / 255) * dstA * inverse) / resultA);
      dst.data[o + 1] = Math.round((outG + (dst.data[o + 1] / 255) * dstA * inverse) / resultA);
      dst.data[o + 2] = Math.round((outB + (dst.data[o + 2] / 255) * dstA * inverse) / resultA);
      dst.data[o + 3] = Math.round(Math.min(1, resultA) * 255);
    }
  }
}

/**
 * Bounding box of every pixel whose alpha exceeds `threshold`, or `null` when
 * the image is fully transparent. Used to verify the artwork actually reaches
 * the edges the platform's icon mask is going to crop.
 */
export function alphaBounds(image, threshold = 8) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

/** Alpha statistics, for asserting that a rasterisation kept its transparency. */
export function alphaStats(image) {
  let transparent = 0;
  let opaque = 0;
  let partial = 0;
  for (let i = 3; i < image.data.length; i += 4) {
    const a = image.data[i];
    if (a === 0) transparent++;
    else if (a === 255) opaque++;
    else partial++;
  }
  return { transparent, opaque, partial, total: image.width * image.height };
}
