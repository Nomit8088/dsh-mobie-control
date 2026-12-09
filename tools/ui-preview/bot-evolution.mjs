import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { CODEX_COLORS } from "../../apps/mobile/src/ui/codex/palette.ts";

const here = (path) => new URL(path, import.meta.url);
const png = async (path) => `data:image/png;base64,${(await readFile(here(path))).toString("base64")}`;

const [template, script, versionSource] = await Promise.all([
  readFile(here("bot-evolution.html"), "utf8"),
  readFile(here("bot-evolution-runtime.js"), "utf8"),
  readFile(here("../../apps/mobile/src/version.ts"), "utf8"),
]);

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

const connectorNames = [
  "qq-mail", "gmail", "google-drive", "google-calendar",
  "github", "feishu", "wecom", "mcp", "notion", "linear",
  "gitlab", "cteam",
];
const connectors = {};
for (const name of connectorNames) {
  connectors[name] = await png(`../../apps/mobile/assets/connectors/${name}.png`);
}

const colors = Object.entries(CODEX_COLORS)
  .map(([scheme, values]) =>
    `[data-scheme="${scheme}"] { ${Object.entries(values).map(([key, value]) => `--${key}: ${value};`).join(" ")} }`,
  )
  .join("\n");

const assets = JSON.stringify({ version, portraits, pickers, overlays, connectors }).replaceAll("<", "\\u003c");

const html = template
  .replace("/* APP_PALETTE */", () => colors)
  .replace("/* APP_ASSETS */", () => assets)
  .replace("/* APP_SCRIPT */", () => script.replace(/<\/script/gi, "<\\/script"));

await mkdir(here("out/"), { recursive: true });
const output = here("out/bot-evolution-preview.html");
await writeFile(output, html, "utf8");
console.log(output.href);
