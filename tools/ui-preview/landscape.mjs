import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";

import { CODEX_COLORS } from "../../apps/mobile/src/ui/codex/palette.ts";

const here = (path) => new URL(path, import.meta.url);
const png = async (path) => `data:image/png;base64,${(await readFile(here(path))).toString("base64")}`;
const versionSource = await readFile(here("../../apps/mobile/src/version.ts"), "utf8");
const version = versionSource.match(/APP_VERSION_FALLBACK = "([^"]+)"/)?.[1] ?? "";

const portraits = {
  whale: await png("../../apps/mobile/assets/brand/whale-maid.png"),
  gpt: await png("../../apps/mobile/assets/bot-avatars/gpt-dragon.png"),
  claude: await png("../../apps/mobile/assets/bot-avatars/claude-scribe.png"),
  qwen: await png("../../apps/mobile/assets/bot-avatars/qwen-fan.png"),
  glm: await png("../../apps/mobile/assets/bot-avatars/glm-fox.png"),
  kimi: await png("../../apps/mobile/assets/bot-avatars/kimi-moon.png"),
};
const accessoryDir = here("../../apps/mobile/assets/bot-avatar-accessories/");
const pickers = {};
const overlays = {};
for (const name of await readdir(accessoryDir)) {
  if (!name.endsWith(".png")) continue;
  const url = await png(`../../apps/mobile/assets/bot-avatar-accessories/${name}`);
  const picker = name.match(/^picker-(.+)\.png$/);
  const overlay = name.match(/^(cetus|gpt|claude|qwen|glm|kimi)-(.+)\.png$/);
  if (picker) pickers[picker[1]] = url;
  if (overlay) overlays[`${overlay[1] === "cetus" ? "whale" : overlay[1]}:${overlay[2]}`] = url;
}

const colors = Object.entries(CODEX_COLORS).map(([scheme, values]) =>
  `.phone[data-scheme="${scheme}"] { ${Object.entries(values).map(([key, value]) => `--${key}: ${value};`).join(" ")} }`,
).join("\n");
const assets = JSON.stringify({ version, portraits, pickers, overlays });
const template = await readFile(here("landscape.html"), "utf8");
const html = template
  .replace("/* APP_PALETTE */", () => colors)
  .replace("/* APP_ASSETS */", () => assets);

await mkdir(here("out/"), { recursive: true });
const output = here("out/landscape-preview.html");
await writeFile(output, html, "utf8");
console.log(output.href);
