/** Real-browser smoke checks for generated standalone previews. Run render.mjs first. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const out = join(dirname(fileURLToPath(import.meta.url)), "out");
const checks = [];
function check(name, value) { assert.ok(value, name); checks.push(name); console.log("PASS " + name); }
for (const file of (await readdir(out)).filter((name) => name.endsWith(".html"))) {
  const source = await readFile(join(out, file), "utf8");
  const scripts = [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0, file + " has inline runtime");
  scripts.forEach((match) => new Function(match[1]));
}
check("all generated HTML scripts parse", true);
const edge = [process.env.UI_PREVIEW_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].find((candidate) => candidate && existsSync(candidate));
assert.ok(edge, "Set UI_PREVIEW_BROWSER to a Chromium browser executable");
const profile = await mkdtemp(join(tmpdir(), "dsh-ui-preview-"));
const child = spawn(edge, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore", windowsHide: true });
let socket;
const pending = new Map();
let requestId = 0;
const errors = [];
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
  return ws;
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("CDP timeout: " + method)); }, 10000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result?.value;
}
async function page(file) {
  await send("Page.navigate", { url: pathToFileURL(join(out, file)).href });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate('document.readyState === "complete" && document.querySelector("[data-phone] .composer") !== null')) return;
    await delay(100);
  }
  throw new Error("page did not render " + file);
}
const root = '[data-phone="dark"]';
const query = (selector) => `document.querySelector(${JSON.stringify(root + " " + selector)})`;
async function click(selector) { await evaluate(`(() => { const target = ${query(selector)}; if (!target) throw new Error('missing target'); target.click(); })()`); }
async function text(selector) { return evaluate(`${query(selector)}?.textContent ?? ''`); }
async function screenshot(name) {
  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(out, name), Buffer.from(shot.data, "base64"));
}
try {
  let port;
  for (let attempt = 0; attempt < 150; attempt++) {
    try { port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); if (port) break; } catch { /* Browser is still starting. */ }
    await delay(100);
  }
  assert.ok(port, "browser exposes its debugging endpoint");
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  socket = await connect(target.webSocketDebuggerUrl);
  socket.addEventListener("message", (event) => {
    const value = JSON.parse(event.data);
    if (value.id && pending.has(value.id)) {
      const item = pending.get(value.id); pending.delete(value.id); clearTimeout(item.timer);
      if (value.error) item.reject(new Error(JSON.stringify(value.error))); else item.resolve(value.result);
    }
    if (value.method === "Runtime.exceptionThrown") errors.push(value.params.exceptionDetails.exception?.description ?? value.params.exceptionDetails.text);
  });
  await send("Runtime.enable"); await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 1150, deviceScaleFactor: 1, mobile: false });
  await page("preview-attachments.html");
  check("attachments scenario opens both themes with two selected fixtures", await evaluate('document.querySelectorAll(".attachment-dock").length === 2 && document.querySelectorAll(".attachment-tile").length === 4'));
  check("camera, gallery and file labels match App", (await text(".attachment-dock")).includes("拍照") && (await text(".attachment-dock")).includes("相册") && (await text(".attachment-dock")).includes("文件"));
  await screenshot("preview-attachments.png");
  await click('[data-action="attachment-pick:camera"]');
  check("camera fixture is added independently to dark preview", await evaluate(`${query('.attachment-count')}.textContent.includes('3/6') && document.querySelector('[data-phone="light"] .attachment-count').textContent.includes('2/6')`));
  await click('[data-action^="attachment-remove:"]');
  check("selected attachment can be removed", (await text(".attachment-count")).includes("2/6"));
  await click('[data-action="attachments"]');
  check("closing dock preserves previews and restores configuration", await evaluate(`${query('.attachment-dock')} === null && ${query('.attachment-tile')} !== null && ${query('.config-row')} !== null`));
  await click('[data-action="attachments"]');
  for (let i = 0; i < 4; i++) await click('[data-action="attachment-pick:library"]');
  check("six attachment limit disables further selection", await evaluate(`${query('.attachment-count')}.textContent.includes('6/6') && ${query('.attachment-choice')}.disabled`));
  await click('[data-send]');
  check("attachment-only send creates message cards and clears drafts", await evaluate(`${query('.message.user')} !== null && document.querySelectorAll(${JSON.stringify(root + ' .message-attachment')}).length === 6 && ${query('.attachment-tile')} === null`));
  await page("preview-chat.html");
  await click('[data-action="activity"]');
  check("activity list opens inside chat with idle state distinguished", (await text(".activity-content")).includes("当前空闲"));
  await screenshot("preview-activity.png");
  await click('[data-action="activity-agent:agent-data"]');
  await click('[data-action="activity-history"]');
  await click('[data-action="activity-tool:agent-data-read"]');
  check("agent history and inline tool details expand", (await text(".activity-content")).includes("更早的模拟消息已加载") && await evaluate(`${query('.activity-tool-body')} !== null`));
  await click('[data-action="activity-back"]');
  await click('[data-action="activity-tab:job"]');
  await click('[data-action="activity-job:job-build"]');
  check("background output is readable", (await text(".activity-output")).includes("Starting Metro"));
  await click('[data-action="activity-stop-request"]');
  check("stop requires explicit confirmation", await evaluate(`${query('.activity-confirm')} !== null`) && (await text(".activity-detail-status")).includes("运行中"));
  await click('[data-action="activity-stop-confirm"]');
  check("accepted stop is still stopping until refreshed", (await text(".activity-detail-status")).includes("停止中"));
  await click('[data-action="activity-refresh"]');
  check("refresh observes simulated stopped state", (await text(".activity-detail-status")).includes("已停止"));
  await click('[data-action="activity-close"]');
  check("activity drill-down preserves main session title", (await text('[aria-label="当前会话标题"]')).includes("修复配对二维码解析"));
  await page("preview.html");
  await click('[data-action="attachments"]'); await click('[data-action="attachment-pick:files"]'); await click('[data-send]');
  check("home attachment send creates a new simulated session", (await text('[aria-label="当前会话标题"]')).includes("新会话") && (await text(".conversation")).includes("需求说明.pdf"));
  await click('[data-action="back"]');
  await click('[data-action="menu"]'); await click('[data-action="settings"]');
  check("settings preview and preset preference remain available", (await text('[role="dialog"]')).includes("新会话 Agent 预设"));
  await page("control-offline-dark.html"); await click('[data-action="attachments"]');
  check("offline selection displays connection hint without opening dock", await evaluate(`${query('.attachment-dock')} === null`) && (await text(".toast")).includes("电脑未连接"));
  await page("preview-activity.html");
  check("activity scenario opens automatically in both themes", await evaluate('document.querySelectorAll(".activity-sheet").length === 2'));
  check("activity sheet fits inside phone and scrolls independently", await evaluate(`${query('.activity-sheet')}.getBoundingClientRect().bottom <= document.querySelector(${JSON.stringify(root)}).getBoundingClientRect().bottom + 1 && getComputedStyle(${query('.activity-content')}).overflowY === 'auto'`));
  await screenshot("preview-activity.png");
  check("no browser runtime exceptions", errors.length === 0);
  await writeFile(join(out, "verification.json"), JSON.stringify({ passed: checks.length, checks, errors }, null, 2));
  console.log(`Verified ${checks.length} browser/script checks.`);
} finally {
  if (socket?.readyState === WebSocket.OPEN) { try { await send("Browser.close"); } catch { /* Browser may close before its reply. */ } socket.close(); }
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("browser closed")); }
  if (child.exitCode === null) child.kill();
}
