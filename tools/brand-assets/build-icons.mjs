/**
 * Build the Cetus launcher icon set from the whale-maid (鲸鱼娘) design artwork.
 *
 * Usage: node tools/brand-assets/build-icons.mjs
 * Only the Android themed icon: node tools/brand-assets/build-icons.mjs --monochrome
 *
 * Why this script exists
 * ---------------------
 * The design bundle in `D:/dev/agent_env/coucou/design/avatars` ships the
 * artwork as a TRANSPARENT 1024x1024 square with no background plate (every
 * `bundle/android/mipmap-*.png`, `icon-512.png` and `play-store-512.png` is the
 * same render). A transparent-square PNG is not a usable launcher icon: iOS
 * masks a full-bleed image, so transparent corners turn black, and Android
 * adaptive icons need a separate opaque background layer. So this script owns
 * the *composition* — plate + scale + centring — and nothing downstream has to
 * guess what "the icon" means.
 *
 * Everything here is dependency-free. The rasteriser is headless Edge (Chrome
 * is not installed on this machine), and all pixel work goes through
 * `tools/brand-assets/png.mjs`, the repo's own PNG codec. There is deliberately
 * no Pillow/Python step: `build.mjs` needs it only to trim dead padding, and
 * this script never needs a crop it cannot compute itself.
 *
 * Design decisions worth knowing
 * ------------------------------
 * - 66/108 = 0.6111 canvas occupancy. Android's adaptive-icon contract says the
 *   inner 66dp of the 108dp canvas is the "safe zone" the launcher may show
 *   unmasked, so artwork sized to that fraction survives both the circular and
 *   the squircle mask without clipping the ear fins.
 * - Scaling is UNIFORM and applied to the artwork's full square frame, not just
 *   its alpha bbox. The SVG's 640x640 viewBox and the PNG's 1024x1024 frame
 *   share an aspect ratio of 1.0, so scaling the frame keeps the drawing
 *   undistorted; fitting the bbox alone would stretch it.
 * - Centring is by the ALPHA BBOX centre, not the frame centre. The artwork is
 *   1018x851 inside the square, so the frame centre and the ink centre are not
 *   the same point.
 * - `--default-background-color=00000000` is mandatory on every Edge call. It is
 *   what makes the screenshot keep its alpha instead of compositing onto white.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  alphaBounds,
  alphaStats,
  createCanvas,
  decodePng,
  drawScaled,
  encodePng,
} from "./png.mjs";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const brandDir = join(repo, "apps/mobile/assets/brand");
const assetsDir = join(repo, "apps/mobile/assets");
const outDir = join(repo, "tools/brand-assets/out");
/**
 * This script's report, NOT the committed metrics file.
 *
 * `build-blink-base.mjs` composes this with the character and blink sections and
 * writes `icon-metrics.json`, so exactly one process owns that file. Writing it
 * from here too is what previously let the metrics describe a `whale-maid.png`
 * that a later generator had already replaced.
 */
const iconsMetricsPath = join(brandDir, "icon-metrics.icons.json");

/**
 * The design source. NOTE: `build.mjs` still points at `D:/dev/agent_dev/...`,
 * which does not exist on this machine — the real tree is `agent_env`. This
 * script deliberately does not share that constant.
 */
const DESIGN_DIR = "D:/dev/agent_env/coucou/design/avatars";
const DESIGN_PNG = `${DESIGN_DIR}/bundle/png/whale-maid-1024.png`;
const DESIGN_SVG = `${DESIGN_DIR}/blue-maid.svg`;

/** Chrome is not installed here; Edge is at this 32-bit path. */
const BROWSER_CANDIDATES = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
];

/** Android adaptive-icon safe zone: 66dp of the 108dp canvas. */
const LAUNCHER_OCCUPANCY = 66 / 108; // 0.6111…
/** The splash draws on pure black, where the white lace needs a touch more room. */
const SPLASH_OCCUPANCY = 0.62;
const MONO_SOURCE = "apps/mobile/modules/dsh-mobile-native/android/src/main/res/drawable/ic_cetus_notification.xml";

/** Padding around the eye ink when cutting the blink overlay, in source pixels. */
const EYE_PADDING = 6;

/**
 * Candidate plates for the contact sheet. The shipping one is `WINNING_PLATE`.
 *
 * C (pure white) is the one that matches the product: the app's design system is
 * strictly monochrome — `apps/mobile/src/ui/codex/palette.ts` uses `#000000` for
 * the dark theme and `#FFFFFF` for the light one, with no blue anywhere — so a
 * white plate is the only candidate that reads as part of the same system. The
 * blue gradient is kept in the sheet because it matches the artwork's own hair
 * gradient and is the strongest of the "branded" alternatives, but it is not the
 * recommendation.
 */
const PLATES = [
  { id: "porcelain", label: "A  #F7F8F6 soft porcelain", kind: "solid", color: "#F7F8F6" },
  { id: "navy", label: "B  #1B2A4A deep navy", kind: "solid", color: "#1B2A4A" },
  { id: "white", label: "C  #FFFFFF pure white", kind: "solid", color: "#FFFFFF" },
  {
    id: "hair-gradient",
    label: "D  hair gradient #46579F -> #729DD1",
    kind: "linear",
    top: "#46579F",
    bottom: "#729DD1",
  },
];

/** The plate the launcher icon actually ships with: pure white (candidate C). */
const WINNING_PLATE = PLATES.find((plate) => plate.id === "white");

function findBrowser() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "No Edge/Chrome found for SVG rasterisation. Checked:\n  " + BROWSER_CANDIDATES.join("\n  "),
  );
}

/** `#RRGGBB` -> `{r,g,b}`. */
function parseHex(hex) {
  const value = hex.replace("#", "");
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
  };
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function fileSize(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/**
 * Rasterise an SVG file with headless Edge at an exact square size.
 *
 * The page carries the size, not the SVG: `blue-maid.svg` declares width=768, so
 * loading it directly would letterbox it inside the window instead of filling it.
 * An `<img>` pinned to the window size scales the drawing to fit, which is the
 * behaviour the design bundle's own `export_icons.py` relies on.
 */
async function rasteriseSvg(browser, svgPath, size, workDir, name) {
  const htmlPath = join(workDir, `${name}.html`);
  const pngPath = join(workDir, `${name}.png`);
  const html =
    "<!doctype html><html><head><meta charset='utf-8'>" +
    `<style>html,body{margin:0;padding:0;overflow:hidden;width:${size}px;height:${size}px;` +
    "background:transparent}" +
    `img{width:${size}px;height:${size}px;display:block}</style></head>` +
    `<body><img src="${svgPath}"></body></html>`;
  await writeFile(htmlPath, html, "utf8");
  await run(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    // Without this the screenshot composites onto opaque white and every
    // transparent pixel becomes a white plate.
    "--default-background-color=00000000",
    `--screenshot=${pngPath}`,
    `--window-size=${String(size)},${String(size)}`,
    `file:///${htmlPath.replace(/\\/g, "/")}`,
  ]);
  // Edge can flush the screenshot just after the process exits: poll briefly.
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(pngPath) && (await fileSize(pngPath)) > 0) return pngPath;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Edge produced no PNG when rasterising ${svgPath}`);
}

/**
 * Resolve the artwork, preferring the pre-rendered 1024 PNG and falling back to
 * rasterising the SVG master.
 *
 * The PNG is preferred because the bundle built it by difference matting two
 * renders (black + white backing), which recovers true alpha and unmixed colour
 * at the hair tips — measurably better than a single transparent-background
 * screenshot, which can clip semi-transparent edge pixels.
 */
async function resolveArtwork(browser, workDir, log) {
  if (existsSync(DESIGN_PNG)) {
    const buffer = await readFile(DESIGN_PNG);
    const image = decodePng(buffer);
    log(`source  : ${DESIGN_PNG}`);
    log(`          ${String(image.width)}x${String(image.height)}, sha256 ${sha256(buffer)}`);
    return { image, sourcePath: DESIGN_PNG, sourceKind: "bundle-png", sha256: sha256(buffer) };
  }
  if (!existsSync(DESIGN_SVG)) {
    throw new Error(`No design source found. Looked for:\n  ${DESIGN_PNG}\n  ${DESIGN_SVG}`);
  }
  log(`source  : ${DESIGN_PNG} missing — rasterising ${DESIGN_SVG} instead`);
  const png = await rasteriseSvg(browser, DESIGN_SVG, 1024, workDir, "artwork");
  const buffer = await readFile(png);
  const image = decodePng(buffer);
  return { image, sourcePath: DESIGN_SVG, sourceKind: "svg-rasterised", sha256: sha256(buffer) };
}

/** Fill the whole canvas with one flat colour, fully opaque. */
function fillFlat(canvas, { r, g, b }) {
  for (let i = 0; i < canvas.data.length; i += 4) {
    canvas.data[i] = r;
    canvas.data[i + 1] = g;
    canvas.data[i + 2] = b;
    canvas.data[i + 3] = 255;
  }
  return canvas;
}

/**
 * Fill the canvas with a vertical two-stop gradient.
 *
 * Downstream `drawScaled` samples by destination centre, so the endpoints are
 * evaluated at pixel centres (`y + 0.5`) to keep the ramp symmetric.
 */
function fillVertical(canvas, topHex, bottomHex) {
  const top = parseHex(topHex);
  const bottom = parseHex(bottomHex);
  for (let y = 0; y < canvas.height; y++) {
    const t = canvas.height === 1 ? 0 : (y + 0.5) / canvas.height;
    const r = Math.round(top.r + (bottom.r - top.r) * t);
    const g = Math.round(top.g + (bottom.g - top.g) * t);
    const b = Math.round(top.b + (bottom.b - top.b) * t);
    for (let x = 0; x < canvas.width; x++) {
      const o = (y * canvas.width + x) * 4;
      canvas.data[o] = r;
      canvas.data[o + 1] = g;
      canvas.data[o + 2] = b;
      canvas.data[o + 3] = 255;
    }
  }
  return canvas;
}

/** Render a plate preset into a fresh opaque canvas. */
function plateCanvas(width, height, plate) {
  const canvas = createCanvas(width, height);
  if (plate.kind === "linear") return fillVertical(canvas, plate.top, plate.bottom);
  return fillFlat(canvas, parseHex(plate.color));
}

/**
 * Where the artwork goes for a given occupancy, as a float source-space box.
 *
 * Returning floats matters: rounding the destination box to integers before
 * `drawScaled` would shift the ink centre by up to half a pixel, and the eye
 * overlay's alignment depends on the same transform being used twice.
 */
function layoutFor(image, bounds, canvasSize, occupancy) {
  const scale = canvasSize * occupancy / image.width;
  const width = image.width * scale;
  const height = image.height * scale;
  // Centre the INK, not the frame: the artwork's alpha bbox is not centred in
  // its own square (the ear fins are edge-to-edge horizontally but the ink sits
  // high vertically), so frame-centring would push the face off centre.
  const inkCx = (bounds.minX + bounds.maxX + 1) / 2;
  const inkCy = (bounds.minY + bounds.maxY + 1) / 2;
  return {
    scale,
    width,
    height,
    x: canvasSize / 2 - inkCx * scale,
    y: canvasSize / 2 - inkCy * scale,
  };
}

/** Scale `src` by `ratio` with a box filter (area average), preserving alpha. */
function resampleArea(src, ratio) {
  const outW = Math.max(1, Math.round(src.width * ratio));
  const outH = Math.max(1, Math.round(src.height * ratio));
  const out = createCanvas(outW, outH);
  const xRatio = src.width / outW;
  const yRatio = src.height / outH;
  for (let y = 0; y < outH; y++) {
    const sy0 = y * yRatio;
    const sy1 = (y + 1) * yRatio;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(src.height, Math.ceil(sy1));
    for (let x = 0; x < outW; x++) {
      const sx0 = x * xRatio;
      const sx1 = (x + 1) * xRatio;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(src.width, Math.ceil(sx1));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let weight = 0;
      for (let sy = iy0; sy < iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = ix0; sx < ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const sp = (sy * src.width + sx) * 4;
          const sa = src.data[sp + 3] / 255;
          // Premultiply so transparent texels cannot bleed their colour in.
          r += src.data[sp] * sa * w;
          g += src.data[sp + 1] * sa * w;
          b += src.data[sp + 2] * sa * w;
          a += sa * w;
          weight += w;
        }
      }
      const o = (y * outW + x) * 4;
      if (weight === 0 || a === 0) continue;
      out.data[o] = Math.round(r / a);
      out.data[o + 1] = Math.round(g / a);
      out.data[o + 2] = Math.round(b / a);
      out.data[o + 3] = Math.round(Math.min(1, a / weight) * 255);
    }
  }
  return out;
}

// The retired blink overlay used `EYE_INK`/`EYE_SKIN`/`EYE_OPAQUE_WEIGHT` to build
// a transparent eye mask. That design is gone (see build-blink-base.mjs): the
// blink is now a cross-fade between two whole frames, which needs no mask, no
// derived alpha, and no eye-tone prototypes. `buildEyeOverlay` and `eyeWeight`
// were removed with it rather than left as dead code whose comments describe an
// asset that no longer ships.

/** Centre the 64-unit notification glyph within Android's 108dp layer. */
async function writeMonochrome(browser, workDir) {
  const vector = await readFile(join(repo, MONO_SOURCE), "utf8");
  const path = vector.match(/android:pathData="([^"]+)"/)?.[1];
  if (!path) throw new Error(`Missing notification silhouette in ${MONO_SOURCE}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-22 -22 108 108"><path fill-rule="evenodd" d="${path}"/></svg>`;
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  const png = await rasteriseSvg(browser, src, 2048, workDir, "monochrome");
  const image = resampleArea(decodePng(await readFile(png)), 0.5);
  const buffer = encodePng(image);
  await writeFile(join(assetsDir, "android-icon-monochrome.png"), buffer);
  return logMetrics("android-icon-monochrome.png", image, buffer);
}

/**
 * Compose the artwork over a plate at a given occupancy.
 *
 * `drawScaled` takes integer coordinates, so the float layout is rounded here
 * once and the resulting integers are what get reported: the verifier needs the
 * same numbers the pixels were produced with.
 */
function composeArtwork(dst, artwork, layout) {
  const dx = Math.round(layout.x);
  const dy = Math.round(layout.y);
  const w = Math.round(layout.width);
  const h = Math.round(layout.height);
  drawScaled(dst, artwork.image, dx, dy, w, h);
  return { dx, dy, w, h };
}

/** Area-average downscale to an exact square size. */
function renderAt(dst, srcCanvas, size) {
  const scaled = resampleArea(srcCanvas, size / srcCanvas.width);
  if (scaled.width !== size || scaled.height !== size) {
    throw new Error(`resample produced ${String(scaled.width)}x${String(scaled.height)}, want ${String(size)}`);
  }
  for (let i = 0; i < scaled.data.length; i++) dst.data[i] = scaled.data[i];
  return dst;
}

function logMetrics(name, image, buffer) {
  const stats = alphaStats(image);
  const bounds = alphaBounds(image, 8);
  const KiB = (buffer.length / 1024).toFixed(1);
  console.log(
    `  ${name.padEnd(32)} ${String(image.width)}x${String(image.height)}  ` +
      `${KiB.padStart(7)} KiB  alpha[t=${String(stats.transparent)} o=${String(stats.opaque)} ` +
      `p=${String(stats.partial)}]  bbox=${bounds === null ? "none" : `${String(bounds.minX)},${String(bounds.minY)}..${String(bounds.maxX)},${String(bounds.maxY)}`}`,
  );
  return { bytes: buffer.length, stats, bounds };
}

/**
 * The candidate contact sheet.
 *
 * Built as HTML and screenshotted, so the HTML that produced it can be committed
 * next to the PNG and the preview stays reproducible by hand.
 */
function candidatesHtml(artworkUri) {
  const cells = PLATES.map((plate) => {
    const plateCss =
      plate.kind === "linear"
        ? `background:linear-gradient(180deg, ${plate.top} 0%, ${plate.bottom} 100%)`
        : `background:${plate.color}`;
    // The artwork is inlined as one data URI shared by all four cells, so the
    // sheet has no external dependency and renders identically wherever it is
    // opened.
    return `      <figure class="cell">
        <div class="icon" style="${plateCss}">
          <img src="${artworkUri}" alt="">
        </div>
        <figcaption>${plate.label}</figcaption>
      </figure>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Cetus launcher icon — plate candidates</title>
<style>
  html, body { margin: 0; padding: 0; background: #101216; }
  body { font: 15px/1.4 "Segoe UI", system-ui, sans-serif; color: #E8EAF0; padding: 28px 32px 34px; }
  h1 { font-size: 19px; font-weight: 600; margin: 0 0 4px; letter-spacing: .01em; }
  p.sub { margin: 0 0 26px; color: #98A0B4; font-size: 13px; }
  .row { display: flex; gap: 40px; align-items: flex-start; }
  figure { margin: 0; text-align: center; }
  .icon {
    width: 256px; height: 256px;
    /* 108dp adaptive-icon mask approximated as a 20% rounded square. */
    border-radius: 20%;
    overflow: hidden;
    position: relative;
    box-shadow: 0 10px 26px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.10);
    display: flex; align-items: center; justify-content: center;
  }
  .icon img { width: 61.11%; height: 61.11%; display: block; }
  figcaption { margin-top: 12px; font-size: 13px; color: #C6CCDA; letter-spacing: .01em; }
  .foot { margin-top: 30px; color: #7A8296; font-size: 12px; }
</style>
</head>
<body>
  <h1>Cetus launcher icon — plate candidates</h1>
  <p class="sub">Whale-maid artwork at 66/108 canvas occupancy, shown through a 108dp-style rounded mask at 256px.</p>
  <div class="row">
${cells}
  </div>
  <p class="foot">Artwork: blue-maid.svg (baked head-squash). Shipping candidate: C pure white — the app design system is monochrome (palette.ts #000000 / #FFFFFF).</p>
</body>
</html>
`;
}

/**
 * Rasterise an HTML file with headless Edge.
 *
 * Deliberately no `--default-background-color` override: the contact sheets want
 * an opaque page (the CSS supplies `#101216`), and a transparent sheet would
 * show whatever the viewer's window colour happens to be behind the plates.
 */
async function screenshotHtml(browser, htmlPath, pngPath, width, height, workDir) {
  await run(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    `--screenshot=${pngPath}`,
    `--window-size=${String(width)},${String(height)}`,
    `file:///${htmlPath.replace(/\\/g, "/")}`,
  ]);
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(pngPath) && (await fileSize(pngPath)) > 0) return fileSize(pngPath);
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Edge produced no screenshot for ${htmlPath} (workdir ${workDir})`);
}

async function main() {
  const browser = findBrowser();
  const workDir = await mkdtemp(join(tmpdir(), "cetus-icons-"));
  if (process.argv.includes("--monochrome")) {
    try { await writeMonochrome(browser, workDir); }
    finally { await rm(workDir, { recursive: true, force: true }); }
    return;
  }
  await mkdir(brandDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  const log = (message) => {
    console.log(message);
  };

  log("Cetus launcher icons");
  log("====================");
  const artwork = await resolveArtwork(browser, workDir, log);
  const bounds = alphaBounds(artwork.image, 8);
  if (bounds === null) throw new Error("Artwork is fully transparent — nothing to compose.");
  const sourceStats = alphaStats(artwork.image);
  log(
    `          alpha bbox ${String(bounds.minX)},${String(bounds.minY)}..${String(bounds.maxX)},${String(bounds.maxY)} ` +
      `(${String(bounds.maxX - bounds.minX + 1)}x${String(bounds.maxY - bounds.minY + 1)})`,
  );
  log(
    `          alpha transparent=${String(sourceStats.transparent)} opaque=${String(sourceStats.opaque)} partial=${String(sourceStats.partial)}`,
  );

  // ---------------------------------------------------------------- launcher
  const layout = layoutFor(artwork.image, bounds, 1024, LAUNCHER_OCCUPANCY);
  const launcher = plateCanvas(1024, 1024, WINNING_PLATE);
  const placed = composeArtwork(launcher, artwork, layout);

  const launcherBuffer = encodePng(launcher);
  await writeFile(join(assetsDir, "icon.png"), launcherBuffer);

  // Favicon: the SAME composition at 48px, produced by area-average resampling
  // of the finished 1024 icon rather than by re-composing at 48px. One transform,
  // one truth: re-composing would round the artwork box differently and the two
  // would disagree by a pixel.
  const favicon = createCanvas(48, 48);
  renderAt(favicon, launcher, 48);
  const faviconBuffer = encodePng(favicon);
  await writeFile(join(assetsDir, "favicon.png"), faviconBuffer);

  // Android adaptive foreground: artwork only, transparent, same scale as the
  // launcher icon so the two layers line up when the launcher composites them.
  const foreground = createCanvas(1024, 1024);
  composeArtwork(foreground, artwork, layout);
  const foregroundBuffer = encodePng(foreground);
  await writeFile(join(assetsDir, "android-icon-foreground.png"), foregroundBuffer);

  // Android adaptive background is NOT written: `app.json` gives the adaptive
  // icon a solid `backgroundColor` and no `backgroundImage`, so an image here
  // would be dead weight in the APK and a second source of truth for the plate
  // colour, free to drift from the one the launcher actually composites.

  const monochrome = await writeMonochrome(browser, workDir);

  // Splash: transparent artwork only, on black, a hair larger than the launcher.
  const splashLayout = layoutFor(artwork.image, bounds, 1024, SPLASH_OCCUPANCY);
  const splash = createCanvas(1024, 1024);
  composeArtwork(splash, artwork, splashLayout);
  const splashBuffer = encodePng(splash);
  await writeFile(join(assetsDir, "splash-icon.png"), splashBuffer);

  // ------------------------------------------------------------------- eyes
  // NOTE: the character image and the blink overlay are NOT written here.
  //
  // `whale-maid.png` and the splash blink frames belong to
  // `build-blink-base.mjs`, which composes this script and therefore runs after
  // it. This script used to write `whale-maid.png` as a 1024 byte-copy while that
  // script wrote a 256 export of the same path, so the last writer won and the
  // committed metrics could describe a file that no longer existed. The eye
  // overlay was likewise retired in favour of two whole blink frames, which need
  // no eye-crop geometry at all.
  //
  // The eye rect is still measured, because it is the contract the blink frames
  // are built and verified against.
  const eyeCrop = measureEyeCrop(artwork.image);
  log(
    `\n  eye crop (source px) x=${String(eyeCrop.rect.x)} y=${String(eyeCrop.rect.y)} ` +
      `${String(eyeCrop.rect.width)}x${String(eyeCrop.rect.height)}  ` +
      `detected ink left=${String(eyeCrop.eyes.left.count)} right=${String(eyeCrop.eyes.right.count)}`,
  );

  // ---------------------------------------------------------------- reporting
  log("\nwritten");
  const metrics = {
    generator: "tools/brand-assets/build-icons.mjs",
    note:
      "Icon half of the brand assets. Composed into brand/icon-metrics.json by " +
      "tools/brand-assets/build-blink-base.mjs, which is the single writer of the " +
      "committed metrics file.",
    source: {
      path: DESIGN_PNG,
    },
    launcher: logMetrics("icon.png", launcher, launcherBuffer),
    favicon: logMetrics("favicon.png", favicon, faviconBuffer),
    foreground: logMetrics("android-icon-foreground.png", foreground, foregroundBuffer),
    monochrome,
    splash: logMetrics("splash-icon.png", splash, splashBuffer),
  };

  const report = {
    generator: "tools/brand-assets/build-icons.mjs",
    note: "8-bit RGBA PNG, non-interlaced. Artwork is the whale-maid design; the plate and scale are composed here.",
    source: {
      path: artwork.sourcePath,
      kind: artwork.sourceKind,
      sha256: artwork.sha256,
      width: artwork.image.width,
      height: artwork.image.height,
      alphaBounds: bounds,
      alphaStats: sourceStats,
    },
    geometry: {
      launcherOccupancy: LAUNCHER_OCCUPANCY,
      launcherOccupancyFraction: "66/108",
      splashOccupancy: SPLASH_OCCUPANCY,
      scale: layout.scale,
      launcherArtworkBox: placed,
      splashArtworkBox: (() => {
        const dx = Math.round(splashLayout.x);
        const dy = Math.round(splashLayout.y);
        return { dx, dy, w: Math.round(splashLayout.width), h: Math.round(splashLayout.height) };
      })(),
      artworkBoundsBefore: bounds,
      artworkBoundsAfterLauncher: {
        minX: placed.dx + Math.round(bounds.minX * layout.scale),
        minY: placed.dy + Math.round(bounds.minY * layout.scale),
        maxX: placed.dx + Math.round((bounds.maxX + 1) * layout.scale) - 1,
        maxY: placed.dy + Math.round((bounds.maxY + 1) * layout.scale) - 1,
      },
    },
    plates: PLATES.map(({ id, label, kind, color, top, bottom }) => ({
      id,
      label,
      kind,
      ...(color === undefined ? {} : { color }),
      ...(top === undefined ? {} : { top, bottom }),
    })),
    recommendedPlate: WINNING_PLATE.id,
    // The eye geometry stays: it is the contract the blink frames are built from
    // and verified against. The old scaled-overlay blink model is gone, along with
    // the overlay asset it described — see build-blink-base.mjs for the current
    // two-frame design.
    eyes: {
      rect: eyeCrop.rect,
      padding: EYE_PADDING,
      detectedEyeInkPixels: { left: eyeCrop.eyes.left.count, right: eyeCrop.eyes.right.count },
      eyeBounds: {
        left: {
          minX: eyeCrop.eyes.left.minX,
          minY: eyeCrop.eyes.left.minY,
          maxX: eyeCrop.eyes.left.maxX,
          maxY: eyeCrop.eyes.left.maxY,
        },
        right: {
          minX: eyeCrop.eyes.right.minX,
          minY: eyeCrop.eyes.right.minY,
          maxX: eyeCrop.eyes.right.maxX,
          maxY: eyeCrop.eyes.right.maxY,
        },
      },
    },
    monochrome: { source: MONO_SOURCE, ink: "#000000" },
    files: Object.fromEntries(
      Object.entries(metrics).map(([key, value]) => [
        key,
        {
          bytes: value.bytes,
          alphaStats: value.stats,
          alphaBounds: value.bounds,
        },
      ]),
    ),
  };
  // The icon half's report. The COMITTED metrics file is composed from this by
  // build-blink-base.mjs, which adds the character and blink sections and is the
  // single writer of brand/icon-metrics.json.
  await writeFile(iconsMetricsPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  // ------------------------------------------------------------ contact sheets
  // The preview sheet shows the artwork on a candidate plate, drawn straight
  // from the vector master so the sheet stays sharp at any zoom and does not
  // depend on the rasteriser having produced a PNG yet.
  const artworkUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    await readFile(DESIGN_SVG, "utf8"),
  )}`;
  const candidatesPath = join(outDir, "icon-candidates.html");
  await writeFile(candidatesPath, candidatesHtml(artworkUri), "utf8");

  const candidatesPng = join(outDir, "icon-candidates.png");
  await screenshotHtml(browser, candidatesPath, candidatesPng, 1360, 470, workDir);
  log(`\n  tools/brand-assets/out/icon-candidates.png  ${String(await fileSize(candidatesPng))} bytes`);

  const sizesPath = join(outDir, "icon-sizes.html");
  const iconUri = `file:///${join(assetsDir, "icon.png").replace(/\\/g, "/")}`;
  await writeFile(sizesPath, sizesHtml(iconUri), "utf8");
  const sizesPng = join(outDir, "icon-sizes.png");
  await screenshotHtml(browser, sizesPath, sizesPng, 900, 340, workDir);
  log(`  tools/brand-assets/out/icon-sizes.png       ${String(await fileSize(sizesPng))} bytes`);

  await rm(workDir, { recursive: true, force: true });
  log(`\nmetrics: apps/mobile/assets/brand/icon-metrics.icons.json (composed into icon-metrics.json)`);
}

/**
 * Strict eye-ink test, used only to LOCATE the eyes.
 *
 * This is deliberately a hard test: localisation needs ink that is unambiguously
 * eye, because the drawing's other dark features (side locks, back hair, fin
 * edges) are surrounded by antialiased edge texels that a soft measure would
 * count, dragging the detected bounding box out to the whole silhouette. The eyes
 * are `#21263f`, far darker than any hair tone (`#263469`, the darkest fin shade,
 * sums to 195), so a sum-of-channels threshold separates them where a hue test
 * cannot — both are blue-ish.
 */
function isEyeInk(r, g, b) {
  return r + g + b < 190 && b <= r + 40;
}

/**
 * Locate the two eyes in the artwork and return the eye rect.
 *
 * The rect is the contract the blink frames are built from and verified against,
 * so it is measured from the artwork rather than hard-coded. The two blobs are
 * required to be congruent: if they are not, the threshold has caught something
 * that is not an eye, and the caller fails loudly rather than shipping blink
 * frames whose geometry is silently wrong.
 */
function measureEyeCrop(image) {
  const eyeAt = (x, y) => {
    const o = (y * image.width + x) * 4;
    if (image.data[o + 3] < 200) return false;
    return isEyeInk(image.data[o], image.data[o + 1], image.data[o + 2]);
  };
  const scan = (x0, x1) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -1;
    let maxY = -1;
    let count = 0;
    for (let y = 0; y < image.height; y++) {
      for (let x = x0; x < x1; x++) {
        if (!eyeAt(x, y)) continue;
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return { minX, minY, maxX, maxY, count };
  };
  // No vertical band restriction is needed: the strict ink test rejects every
  // other dark feature's antialiased fringe, and splitting on the vertical
  // centre line separates the two eyes into one blob each. The congruence check
  // below is what proves that held — if the scan had leaked into the hair, the
  // two blobs would not come back the same size.
  const half = Math.floor(image.width / 2);
  const left = scan(0, half);
  const right = scan(half, image.width);
  if (left.count === 0 || right.count === 0) {
    throw new Error("Eye detection found no ink; cannot build the blink overlay.");
  }
  const leftSize = [left.maxX - left.minX, left.maxY - left.minY];
  const rightSize = [right.maxX - right.minX, right.maxY - right.minY];
  if (leftSize[0] !== rightSize[0] || leftSize[1] !== rightSize[1]) {
    throw new Error(
      `Eye blobs are not congruent (left ${leftSize.join("x")}, right ${rightSize.join("x")}); ` +
        "refusing to guess the blink crop.",
    );
  }
  const minX = Math.max(0, Math.min(left.minX, right.minX) - EYE_PADDING);
  const minY = Math.max(0, Math.min(left.minY, right.minY) - EYE_PADDING);
  const maxX = Math.min(image.width - 1, Math.max(left.maxX, right.maxX) + EYE_PADDING);
  const maxY = Math.min(image.height - 1, Math.max(left.maxY, right.maxY) + EYE_PADDING);
  return {
    rect: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
    eyes: { left, right },
  };
}

/** Legibility strip: the finished icon at real launcher sizes. */
function sizesHtml(iconUri) {
  const sizes = [48, 72, 96, 144, 192];
  const cells = sizes
    .map(
      (size) => `      <figure>
        <div class="icon" style="width:${String(size)}px;height:${String(size)}px">
          <img src="${iconUri}" alt="">
        </div>
        <figcaption>${String(size)}px</figcaption>
      </figure>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Cetus icon — launcher sizes</title>
<style>
  html, body { margin: 0; padding: 0; background: #101216; }
  body { font: 14px/1.4 "Segoe UI", system-ui, sans-serif; color: #E8EAF0; padding: 26px 32px 30px; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 4px; }
  p.sub { margin: 0 0 30px; color: #98A0B4; font-size: 13px; }
  .row { display: flex; gap: 42px; align-items: flex-end; }
  figure { margin: 0; text-align: center; }
  .icon { border-radius: 20%; overflow: hidden; display: flex; align-items: center; justify-content: center;
          box-shadow: 0 6px 16px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.10); }
  .icon img { width: 100%; height: 100%; display: block; }
  figcaption { margin-top: 10px; font-size: 12px; color: #C6CCDA; }
</style>
</head>
<body>
  <h1>Cetus icon — real launcher sizes</h1>
  <p class="sub">Candidate C (pure white #FFFFFF) downscaled to Android density buckets, through a 108dp-style mask.</p>
  <div class="row">
${cells}
  </div>
</body>
</html>
`;
}

await main();
