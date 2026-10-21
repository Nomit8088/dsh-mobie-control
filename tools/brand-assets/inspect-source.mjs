/**
 * One-off inspection helper: dump how the installed BrandWordmark component is
 * composed, so the generator can be checked against the real element order.
 *
 * Usage: node tools/brand-assets/inspect-source.mjs
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dist =
  process.env.DSH_WEB_FRONTEND_DIST ??
  join(
    process.env.APPDATA ?? "C:/Users/nomit/AppData/Roaming",
    "npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist",
  );
if (!existsSync(dist)) throw new Error(`frontend dist not found: ${dist}`);

const assets = join(dist, "assets");
const index = readdirSync(assets).find((name) => /^index-.*\.js$/.test(name));
const bundle = readFileSync(join(assets, index), "utf8");

const start = bundle.indexOf("function pA");
if (start < 0) throw new Error("BrandWordmark (pA) not found");
const rest = bundle.slice(start);
const body = rest.slice(0, rest.indexOf("function ", 5));

console.log("component length:", body.length);
console.log("whale clip at:", body.indexOf("dsh-wordmark-whale-clip"));
console.log("badge clip at:", body.indexOf("dsh-wordmark-badge-clip"));
console.log("pill rect at:", body.indexOf('x:"129.348"'));

const pattern = /\bd:"(M[\d.]+ [\d.]+[\s\S]*?)",fill:"([^"]+)"/g;
let match;
let index2 = 0;
while ((match = pattern.exec(body)) !== null) {
  console.log(
    String(index2).padStart(2),
    "offset",
    String(match.index).padStart(6),
    "fill",
    match[2],
    "|",
    match[1].slice(0, 24),
  );
  index2++;
}
