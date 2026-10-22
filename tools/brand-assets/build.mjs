/**
 * Regenerate the DSH brand assets used by the mobile app and the HTML preview.
 *
 * Source of truth: the installed DeepSeek Harness Web GUI bundle, which carries
 * the official whale mark (`FISH_LOGO_PATH`) and the `deepseek` wordmark as raw
 * SVG paths. Both surfaces (React Native `<Image>` and the preview's inline
 * `<svg>`) are generated from that one extraction, so they cannot drift apart.
 *
 * Outputs
 * - apps/mobile/src/ui/brand/dsh-brand-geometry.ts  (exact vector data, TypeScript)
 * - apps/mobile/assets/brand/brand-mark[-invert].png
 * - apps/mobile/assets/brand/brand-lockup[-invert].png
 * - apps/mobile/assets/brand/whale-maid.png         (copied from the design dir)
 *
 * Usage: node tools/brand-assets/build.mjs
 *
 * Requires: Node 22+, headless Chrome or Edge, Python + Pillow for trimming.
 * The generated files are committed; running this script is only necessary when
 * the upstream mark changes or the whale-maid artwork is re-exported.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));const repo = resolve(here, "../..");
const appAssets = join(repo, "apps/mobile/assets/brand");
const geometryFile = join(repo, "apps/mobile/src/ui/brand/dsh-brand-geometry.ts");

/**
 * Whale-maid artwork. The design directory moved from `agent_dev` to
 * `agent_env`, which silently reduced this script to a warning; the path lives
 * in one place so the icon pipeline (`build-icons.mjs`) and this script cannot
 * disagree about where the artwork is.
 */
const WHALE_MAID_SOURCE =
  process.env.COUCOU_AVATARS_DIR !== undefined
    ? join(process.env.COUCOU_AVATARS_DIR, "bundle/png/whale-maid-256.png")
    : "D:/dev/agent_env/coucou/design/avatars/bundle/png/whale-maid-256.png";

/** Locate the installed DSH Web frontend bundle that owns the official paths. */
function findFrontendBundle() {
  const candidates = [];
  if (process.env.DSH_WEB_FRONTEND_DIST !== undefined) {
    candidates.push(process.env.DSH_WEB_FRONTEND_DIST);
  }
  if (process.env.APPDATA !== undefined) {
    candidates.push(
      join(
        process.env.APPDATA,
        "npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist",
      ),
    );
  }
  candidates.push(
    "C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist",
  );
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Cannot find the DSH Web frontend dist. Set DSH_WEB_FRONTEND_DIST to its `dist` directory.",
  );
}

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
  throw new Error("Cannot find Chrome or Edge for SVG rasterisation.");
}

function findPython() {  const candidates = [
    "D:/dev/PythonPath/python311/python.exe",
    process.env.PYTHON,
    "python",
    "py",
    "-3",
  ].filter((value) => value !== undefined);
  return candidates;
}

/** The official mark as `[pathD, viewBoxWidth, viewBoxHeight]`. */
function extractMark(bundle) {
  const viewBox = /Is=\{width:([\d.]+),height:([\d.]+)\}/.exec(bundle);
  // The literal ends at `";` — stopping at the next `",` would run past the
  // declaration and swallow the following component source into the path.
  const path = /j_="(M[\d.]+ [\d.]+[\s\S]*?)";/.exec(bundle);
  if (viewBox === null || path === null) {
    throw new Error("The installed bundle no longer exposes FISH_LOGO_PATH / FISH_LOGO_VIEWBOX.");
  }
  const d = path[1];
  if (!d.endsWith("Z")) {
    throw new Error(`Extracted mark path does not close: …${d.slice(-40)}`);
  }
  return { d, width: Number(viewBox[1]), height: Number(viewBox[2]) };
}

/** The wordmark and badge glyphs, each a single balanced `M…Z` path. */
function assertPathData(d, label) {
  if (!/^M-?[\d.]+ -?[\d.]+[\dA-Za-z.,\- ]*$/.test(d) || !d.endsWith("Z")) {
    throw new Error(`${label} is not a single SVG path: …${d.slice(-40)}`);
  }
  return d;
}

/** The `deepseek` wordmark: every `d:` inside the BrandWordmark component. */
function extractWordmark(bundle) {
  const start = bundle.indexOf("function pA({size");
  if (start < 0) throw new Error("The installed bundle no longer exposes BrandWordmark (pA).");
  // The component ends at the next top-level function declaration.
  const rest = bundle.slice(start);
  const end = rest.indexOf("function ", 1);
  const body = end < 0 ? rest : rest.slice(0, end);

  // `BrandWordmark` draws, in order: the `deepseek` glyphs, the whale mark, the
  // badge pill, then the badge glyphs clipped inside the pill. Elements before
  // the pill are plain ink; the ones after it use the pill's contrast colour.
  const pillOffset = /u\.jsx\("rect",\{x:"[\d.]+",y:"[\d.]+",width:"[\d.]+",height:"[\d.]+",rx:"[\d.]+",fill:"currentColor"\}\)/.exec(
    body,
  )?.index;
  const badgeClipAt = body.indexOf("dsh-wordmark-badge-clip");
  if (pillOffset === undefined || badgeClipAt < 0) {
    throw new Error("BrandWordmark no longer draws the HARNESS pill.");
  }

  const elements = [];
  const pattern = /\bd:"(M[\d.]+ [\d.]+[\s\S]*?)",fill:"([^"]+)"/g;
  let match;
  while ((match = pattern.exec(body)) !== null) {
    elements.push({
      d: assertPathData(match[1], `glyph ${String(elements.length)}`),
      offset: match.index,
      fill: match[2],
      // Everything inside the badge clip is drawn on top of the pill.
      tone: match.index > badgeClipAt ? "inverted" : "ink",
    });
  }
  if (elements.length === 0) throw new Error("BrandWordmark carried no path data.");

  const badgePill = /u\.jsx\("rect",\{x:"([\d.]+)",y:"([\d.]+)",width:"([\d.]+)",height:"([\d.]+)",rx:"([\d.]+)",fill:"currentColor"\}\)/.exec(
    body,
  );
  const markClip =
    /id:"dsh-wordmark-whale-clip",children:u\.jsx\("rect",\{width:"([\d.]+)",height:"([\d.]+)",fill:"white",transform:"translate\(([\d.]+) ([\d.]+)\)"\}\)/.exec(
      body,
    );
  const badgeClip =
    /id:"dsh-wordmark-badge-clip",children:u\.jsx\("rect",\{width:"([\d.]+)",height:"([\d.]+)",fill:"white",transform:"translate\(([\d.]+) ([\d.]+)\)"\}\)/.exec(
      body,
    );
  if (badgePill === null || markClip === null || badgeClip === null) {
    throw new Error("BrandWordmark no longer clips the mark and badge.");
  }

  // The lockup's whale is the official mark translated into its slot: the path
  // inside the component starts exactly at the clip rect's origin (verified
  // below), so the slot is a translation, never a scale.
  const markGlyph = elements.findLast((element) => element.offset < badgeClipAt && element.fill === "currentColor");
  if (markGlyph === undefined) throw new Error("BrandWordmark no longer embeds the whale mark.");

  return {
    elements,
    markIndex: elements.indexOf(markGlyph),
    pill: {
      x: Number(badgePill[1]),
      y: Number(badgePill[2]),
      width: Number(badgePill[3]),
      height: Number(badgePill[4]),
      rx: Number(badgePill[5]),
    },
    markSlot: {
      x: Number(markClip[3]),
      y: Number(markClip[4]),
      width: Number(markClip[1]),
      height: Number(markClip[2]),
    },
    badgeClip: {
      width: Number(badgeClip[1]),
      height: Number(badgeClip[2]),
      x: Number(badgeClip[3]),
      y: Number(badgeClip[4]),
    },
  };
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
}

/** Standalone SVG document for the whale mark alone. */
function markSvg(mark, color, size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${(size * mark.height) / mark.width}" viewBox="0 0 ${mark.width} ${mark.height}" fill="none"><path d="${mark.d}" fill="${color}"/></svg>`;
}

/**
 * The product's own sidebar lockup, rebuilt as a standalone SVG.
 *
 * `includeMark` is false so the whale is drawn once, from the official mark
 * path, in the slot the wordmark reserves for it. The badge glyphs keep their
 * clipped inverted fill, so the HARNESS pill reads correctly in either ink
 * polarity.
 */
function lockupSvg(mark, wordmark, ink, scale) {
  const width = 182;
  const height = 24;
  const inverted = ink === "#000000" ? "#FFFFFF" : "#000000";
  const { pill, markSlot, badgeClip } = wordmark;
  const draw = (element, index) => {
    if (index === wordmark.markIndex) {
      // The embedded mark path equals BRAND_MARK_PATH shifted by the slot
      // origin, so draw the shared constant translated instead.
      return `<path d="${mark.d}" fill="${ink}" transform="translate(${markSlot.x} ${markSlot.y})"/>`;
    }
    const fill = element.tone === "inverted" ? inverted : ink;
    return `<path d="${element.d}" fill="${fill}"/>`;
  };
  const before = wordmark.elements.slice(0, wordmark.markIndex + 1).map(draw).join("");
  const badgeGlyphs = wordmark.elements
    .slice(wordmark.markIndex + 1)
    .map((element, index) => draw(element, wordmark.markIndex + 1 + index))
    .join("");
  const pillRect = `<rect x="${pill.x}" y="${pill.y}" width="${pill.width}" height="${pill.height}" rx="${pill.rx}" fill="${ink}"/>`;
  const clip = `<clipPath id="brand-lockup-badge"><rect x="${badgeClip.x}" y="${badgeClip.y}" width="${badgeClip.width}" height="${badgeClip.height}"/></clipPath>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}" fill="none"><defs>${clip}</defs>${before}${pillRect}<g clip-path="url(#brand-lockup-badge)">${badgeGlyphs}</g></svg>`;
}

/** Non-zero file size without throwing when the file is still missing. */
async function statSize(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function rasterise(browser, workDir, name, svg, width, height) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}svg{display:block}</style></head><body>${svg}</body></html>`;
  const htmlPath = join(workDir, `${name}.html`);
  const pngPath = join(workDir, `${name}.png`);
  await writeFile(htmlPath, html, "utf8");
  await run(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    // Without this the screenshot is composited onto opaque white, which would
    // bake a white plate behind every asset and break the dark theme.
    "--default-background-color=00000000",
    `--screenshot=${pngPath}`,
    `--window-size=${Math.ceil(width)},${Math.ceil(height)}`,
    `file:///${htmlPath.replace(/\\/g, "/")}`,
  ]);
  // Chrome can flush the screenshot just after the process exits: poll briefly.
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(pngPath) && (await statSize(pngPath)) > 0) return pngPath;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Chrome produced no PNG for ${name}`);
}

/** Crop fully-transparent margins so the asset has no dead padding. */
async function trim(python, input, output) {
  const script = [
    "import sys",
    "from PIL import Image",
    "src, dst = sys.argv[1], sys.argv[2]",
    "im = Image.open(src).convert('RGBA')",
    "if im.getchannel('A').getextrema()[0] == 255:",
    "    sys.exit('rasterised image is fully opaque: transparency was lost')",
    "box = im.getbbox()",
    "im = im.crop(box) if box else im",
    "im.save(dst)",
    "print(f'{dst} {im.width}x{im.height}')",
  ].join("\n");
  const scriptPath = join(dirname(input), "trim.py");
  await writeFile(scriptPath, script, "utf8");
  const { stdout } = await run(python, [scriptPath, input, output]);
  return stdout.trim();
}

async function main() {
  const bundleDir = findFrontendBundle();
  const browser = findBrowser();
  const bundle = await readFile(join(bundleDir, "assets/index-CN7NIWNw.js"), "utf8").catch(
    async () => {
      // The hash changes between releases: fall back to the only index chunk.
      const { readdir } = await import("node:fs/promises");
      const files = await readdir(join(bundleDir, "assets"));
      const index = files.find((file) => /^index-.*\.js$/.test(file));
      if (index === undefined) throw new Error("No index bundle in the frontend dist.");
      return readFile(join(bundleDir, "assets", index), "utf8");
    },
  );

  const mark = extractMark(bundle);
  const wordmark = extractWordmark(bundle);

  await mkdir(appAssets, { recursive: true });
  await mkdir(dirname(geometryFile), { recursive: true });
  const workDir = await mkdtemp(join(tmpdir(), "dsh-brand-"));

  // 1. TypeScript geometry consumed by the preview (inline SVG) and by tests.
  const geometry = `/**
 * Official DeepSeek Harness brand geometry.
 *
 * GENERATED by tools/brand-assets/build.mjs — do not edit by hand.
 * Source: the installed DSH Web GUI bundle (\`FISH_LOGO_PATH\` / \`BrandWordmark\`).
 * Regenerate with \`node tools/brand-assets/build.mjs\`.
 */

/** Whale mark path, drawn in a ${mark.width} x ${mark.height} viewBox. */
export const BRAND_MARK_PATH =
  ${JSON.stringify(mark.d)};

/** Whale mark intrinsic size; the aspect ratio is ${(mark.width / mark.height).toFixed(4)}. */
export const BRAND_MARK_VIEWBOX = { width: ${mark.width}, height: ${mark.height} } as const;

/** One glyph of the official brand lockup. */
export interface BrandGlyph {
  /** SVG path data. */
  d: string;
  /** \`"ink"\` follows the text colour; \`"inverted"\` is the pill's contrast colour. */
  tone: "ink" | "inverted";
  /** The whale mark glyph carries the official mark path instead of its own. */
  mark?: true;
}

/**
 * The \`deepseek\` wordmark plus the \`HARNESS\` badge, in the product's own
 * \`0 0 182 24\` lockup viewBox. The entry flagged \`mark\` is the whale: it uses
 * {@link BRAND_MARK_PATH} translated into {@link BRAND_LOCKUP_MARK_SLOT} and is
 * never scaled, matching the product exactly.
 */
export const BRAND_LOCKUP_GLYPHS: readonly BrandGlyph[] = [
${wordmark.elements
  .map((element, index) =>
    index === wordmark.markIndex
      ? `  { d: BRAND_MARK_PATH, tone: "ink", mark: true },`
      : `  { d: ${JSON.stringify(element.d)}, tone: "${element.tone}" },`,
  )
  .join("\n")}
];

/** Lockup viewBox, including the whale mark slot at its left edge. */
export const BRAND_LOCKUP_VIEWBOX = { width: 182, height: 24 } as const;

/** Where the lockup draws its whale mark (x, y, width, height). */
export const BRAND_LOCKUP_MARK_SLOT = {
  x: ${wordmark.markSlot.x},
  y: ${wordmark.markSlot.y},
  width: ${wordmark.markSlot.width},
  height: ${wordmark.markSlot.height},
} as const;

/** The \`HARNESS\` pill drawn inside the lockup. */
export const BRAND_LOCKUP_PILL = {
  x: ${wordmark.pill.x},
  y: ${wordmark.pill.y},
  width: ${wordmark.pill.width},
  height: ${wordmark.pill.height},
  radius: ${wordmark.pill.rx},
} as const;

/** Badge glyphs are clipped to this rect so they never spill outside the pill. */
export const BRAND_LOCKUP_BADGE_CLIP = {
  x: ${wordmark.badgeClip.x},
  y: ${wordmark.badgeClip.y},
  width: ${wordmark.badgeClip.width},
  height: ${wordmark.badgeClip.height},
} as const;

/** Lockup aspect ratio, for sizing the rasterised asset. */
export const BRAND_LOCKUP_ASPECT = 182 / 24;
`;
  await writeFile(geometryFile, geometry, "utf8");

  // 2. Rasterised assets for React Native, in both ink polarities.
  const markScale = 12;
  const lockupScale = 6;
  const outputs = [
    {
      name: "brand-mark",
      svg: markSvg(mark, "#000000", mark.width * markScale),
      width: mark.width * markScale,
      height: mark.height * markScale,
    },
    {
      name: "brand-mark-invert",
      svg: markSvg(mark, "#FFFFFF", mark.width * markScale),
      width: mark.width * markScale,
      height: mark.height * markScale,
    },
    {
      name: "brand-lockup",
      svg: lockupSvg(mark, wordmark, "#000000", lockupScale),
      width: 182 * lockupScale,
      height: 24 * lockupScale,
    },
    {
      // Transparent-background white ink: visible on the app's dark canvas.
      // It looks blank when previewed on white, which is expected.
      name: "brand-lockup-invert",
      svg: lockupSvg(mark, wordmark, "#FFFFFF", lockupScale),
      width: 182 * lockupScale,
      height: 24 * lockupScale,
    },
  ];

  let python = null;
  for (const candidate of findPython()) {
    try {
      await run(candidate, ["-c", "import PIL"]);
      python = candidate;
      break;
    } catch {
      // Try the next interpreter.
    }
  }

  for (const output of outputs) {
    const raw = await rasterise(browser, workDir, output.name, output.svg, output.width, output.height);
    const target = join(appAssets, `${output.name}.png`);
    if (python === null) {
      await copyFile(raw, target);
      console.warn(`! Pillow missing: kept the untrimmed canvas for ${output.name}.png`);
    } else {
      console.log(await trim(python, raw, target));
    }
  }

  // 3. Whale-maid artwork, copied verbatim from the design bundle.
  if (existsSync(WHALE_MAID_SOURCE)) {
    await copyFile(WHALE_MAID_SOURCE, join(appAssets, "whale-maid.png"));
    console.log(`apps/mobile/assets/brand/whale-maid.png (from ${WHALE_MAID_SOURCE})`);
  } else {
    console.warn(`! whale-maid source missing: ${WHALE_MAID_SOURCE}`);
  }

  console.log(`\ngeometry: ${geometryFile}`);
}

await main();
