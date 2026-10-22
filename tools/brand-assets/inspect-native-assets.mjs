/**
 * Turn a generated Android launcher/splash asset into a viewable PNG.
 *
 * `expo prebuild` emits the launcher icon as WebP (which this repo has no
 * decoder for) and the splash logo as a palette PNG, both at density buckets.
 * Reviewing the artwork therefore needs one lossless hop through a canvas:
 * load the real generated file, read its pixels and alpha bounds, and write a
 * PNG next to it. Nothing is resampled — the output is the generated asset's own
 * pixels, RGB, alpha and size — so inspecting the result is inspecting what the
 * device will actually draw.
 *
 * Usage:
 *   node tools/brand-assets/inspect-native-assets.mjs            # default set
 *   node tools/brand-assets/inspect-native-assets.mjs <src> <out> [more pairs...]
 *
 * Requires headless Chrome or Edge only for the decode step.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { decodePng, alphaBounds } from "./png.mjs";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const nativeRes = join(repo, "apps/mobile/android/app/src/main/res");
const outDir = join(here, "out");

function findBrowser() {
  const candidates = [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("Cannot find Chrome or Edge for decoding.");
}

/** Default pairs: (source asset, output name) across the density buckets. */
const DEFAULT_PAIRS = [
  [join(nativeRes, "mipmap-xxxhdpi/ic_launcher.webp"), "native-ic_launcher-xxxhdpi.png"],
  [join(nativeRes, "mipmap-xxxhdpi/ic_launcher_foreground.webp"), "native-ic_launcher_foreground-xxxhdpi.png"],
  [join(nativeRes, "mipmap-xxxhdpi/ic_launcher_round.webp"), "native-ic_launcher_round-xxxhdpi.png"],
  [join(nativeRes, "mipmap-mdpi/ic_launcher.webp"), "native-ic_launcher-mdpi.png"],
  [join(nativeRes, "drawable-xxxhdpi/splashscreen_logo.png"), "native-splashscreen_logo-xxxhdpi.png"],
  [join(nativeRes, "drawable-mdpi/splashscreen_logo.png"), "native-splashscreen_logo-mdpi.png"],
  [join(repo, "apps/mobile/assets/icon.png"), "asset-icon.png"],
  [join(repo, "apps/mobile/assets/android-icon-foreground.png"), "asset-foreground.png"],
  [join(repo, "apps/mobile/assets/splash-icon.png"), "asset-splash-icon.png"],
  [join(repo, "apps/mobile/assets/brand/whale-maid-closed.png"), "asset-whale-maid-closed.png"],
];

async function main() {
  const argv = process.argv.slice(2);
  const pairs = argv.length >= 2 ? [] : DEFAULT_PAIRS;
  for (let i = 0; i + 1 < argv.length; i += 2) pairs.push([argv[i], argv[i + 1]]);

  const browser = findBrowser();
  await mkdir(outDir, { recursive: true });
  const workDir = await mkdtemp(join(tmpdir(), "dsh-native-assets-"));

  // One page decodes every asset: the canvas API reads WebP and indexed PNG
  // alike, and a single browser launch keeps this fast enough to iterate on.
  const entries = [];
  for (const [source, name] of pairs) {
    if (!existsSync(source)) {
      console.warn(`! missing, skipped: ${source}`);
      continue;
    }
    // Chrome refuses file:// XHR but happily loads file:// images from a page
    // served from the same directory tree, so copy each asset next to the page.
    const staged = join(workDir, `${entries.length}-${name.replace(/\.png$/, "")}.bin`);
    await writeFile(staged, await readFile(source));
    entries.push({ name, staged });
  }
  if (entries.length === 0) throw new Error("nothing to decode");

  const script = `<script>
const entries = ${JSON.stringify(entries.map((entry) => ({ name: entry.name, src: entry.staged.split("\\").join("/") })))};
(async () => {
  const results = [];
  for (const entry of entries) {
    const image = await new Promise((done, fail) => {
      const img = new Image();
      img.onload = () => done(img);
      img.onerror = () => fail(new Error("load failed: " + entry.src));
      img.src = "file:///" + entry.src;
    });
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0, transparent = 0, partial = 0;
    let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
    let corner = null;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) transparent++; else if (a === 255) opaque++; else partial++;
      if (a > 8) {
        const p = i / 4, px = p % canvas.width, py = (p / canvas.width) | 0;
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (py < minY) minY = py; if (py > maxY) maxY = py;
      }
    }
    corner = [data[0], data[1], data[2], data[3]];
    results.push({
      name: entry.name, width: canvas.width, height: canvas.height,
      opaque, transparent, partial, corner,
      bounds: maxX < 0 ? null : { minX, minY, maxX, maxY },
      png: canvas.toDataURL("image/png"),
    });
  }
  document.title = "DONE";
  document.body.setAttribute("data-result", JSON.stringify(results));
})();
</script>`;

  const page = join(workDir, "decode.html");
  await writeFile(page, `<!doctype html><meta charset="utf-8"><body>${script}</body>`, "utf8");

  const html = await run(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--allow-file-access-from-files",
    "--virtual-time-budget=15000",
    "--dump-dom",
    `file:///${page.replace(/\\/g, "/")}`,
  ], { maxBuffer: 64 * 1024 * 1024 });

  const match = /data-result="([^"]*)"/.exec(html.stdout);
  if (match === null) throw new Error("the decode page produced no result attribute");
  const decoded = JSON.parse(
    match[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"),
  );

  for (const item of decoded) {
    const png = Buffer.from(item.png.replace(/^data:image\/png;base64,/, ""), "base64");
    const written = join(outDir, item.name);
    await writeFile(written, png);
    // Cross-check the canvas's own report against our independent PNG decode:
    // if these disagree, one of the two is lying and the review would be junk.
    const check = decodePng(png);
    const checkBounds = alphaBounds(check);
    const agrees = check.width === item.width && check.height === item.height;
    console.log(
      [
        item.name.padEnd(42),
        `${String(item.width)}x${String(item.height)}`.padEnd(10),
        `opaque=${String(item.opaque)}`.padEnd(16),
        `transparent=${String(item.transparent)}`.padEnd(20),
        `partial=${String(item.partial)}`.padEnd(15),
        `corner=${JSON.stringify(item.corner)}`,
        `bounds=${JSON.stringify(item.bounds)}`,
        agrees ? "" : `  !! re-decode size mismatch ${check.width}x${check.height} bounds=${JSON.stringify(checkBounds)}`,
      ].join(" "),
    );
  }

  await rm(workDir, { recursive: true, force: true });
  console.log(`\n${String(decoded.length)} asset(s) written to ${outDir}`);
}

await main();
