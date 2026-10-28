/** Real-browser smoke checks for generated standalone previews. Run render.mjs first. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { verifyCurrentPages } from "./verify-current.mjs";
import { verifyGoalPages } from "./verify-goal.mjs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const out = join(dirname(fileURLToPath(import.meta.url)), "out");
const checks = [];
function check(name, value) { assert.ok(value, name); checks.push(name); console.log("PASS " + name); }
const { pages } = JSON.parse(await readFile(join(out, "preview-manifest.json"), "utf8"));
assert.equal(pages.length, 22, "rendered manifest includes all current previews");
for (const file of pages) {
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
  // The generated pages are plain files, so a reload inside one browser session
  // can otherwise be served from the HTTP/file cache and verified stale.
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  const url = pathToFileURL(join(out, file)).href + "?cb=" + String(Date.now());
  await send("Page.navigate", { url });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete" && document.querySelector("[data-phone] .composer") !== null`)) return;
    await delay(100);
  }
  throw new Error("page did not render " + file);
}
const root = '[data-phone="dark"]';
const query = (selector) => `document.querySelector(${JSON.stringify(root + " " + selector)})`;
async function click(selector) { await evaluate(`(() => { const target = ${query(selector)}; if (!target) throw new Error('missing target'); target.click(); })()`); }
async function text(selector) { return evaluate(`${query(selector)}?.textContent ?? ''`); }
/** `text`/`click` above scope their selector to the dark phone; this one does not. */
const pageQuery = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
async function screenshot(name) {
  await evaluate("window.scrollTo(0, 0)");
  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(out, name), Buffer.from(shot.data, "base64"));
}
/** Scroll only the conversation canvas, keeping both phones and their composer fixed. */
async function reveal(selector) {
  await evaluate(`(() => { const target = ${query(selector)}; const scroll = ${query('.scroll')}; if (!target || !scroll) throw new Error('missing chat scroll target'); scroll.scrollTop += target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8; })()`);
}
async function checkNarrowChat(name) {
  const overflow = await evaluate(`(() => {
    const phone = document.querySelector(${JSON.stringify(root)});
    phone.style.width = '320px'; phone.style.maxWidth = '320px';
    const bounds = phone.getBoundingClientRect();
    const offenders = [...phone.querySelectorAll('.scroll,.conversation,.message,.chat-compact,.chat-tool-group,.config-row,.composer-wrap,.composer,.task-card,.queue-strip,.queue-card,.queue-actions,.goal-bar,.goal-open,.goal-sheet,.goal-content,.goal-form')]
      .filter((element) => { const rect = element.getBoundingClientRect(); return rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || element.scrollWidth > element.clientWidth + 1; })
      .map((element) => element.className);
    return { width: bounds.width, offenders };
  })()`);
  check(name, overflow.width === 320 && overflow.offenders.length === 0);
}
async function verifyChat() {
  await page("preview-chat.html");
  check("chat starts with compact and consecutive tool calls collapsed in both themes", await evaluate(`document.querySelectorAll('.chat-compact [data-action="chat-compact"],button.chat-compact[data-action="chat-compact"]').length === 2 && document.querySelectorAll('.chat-tool-group [data-action="chat-tools"],button.chat-tool-group[data-action="chat-tools"]').length === 2 && document.querySelectorAll('.chat-compact-body').length === 0 && document.querySelectorAll('.chat-tool-group .chat-tool-pill').length === 0`));
  check("assistant Markdown renders semantic headings, emphasis, table and code", await evaluate(`${query('.markdown h1,.markdown h2,.markdown h3')} !== null && ${query('.markdown strong')} !== null && ${query('.md-table-scroll table')} !== null && ${query('.md-code-scroll code')} !== null`));
  check("Markdown table scrolls horizontally and code is capped at 220 pixels", await evaluate(`['auto','scroll'].includes(getComputedStyle(${query('.md-table-scroll')}).overflowX) && parseFloat(getComputedStyle(${query('.md-code-scroll')}).maxHeight) === 220`));
  await screenshot("preview-chat.png");
  await checkNarrowChat("collapsed chat and composer fit a 320-pixel phone");
  // Navigation rerenders from the shared palette, restoring the normal phone width.
  await page("preview-chat.html");
  await click('[data-action="chat-compact"]');
  check("compact expands only in the dark phone and caps the summary at 360 pixels", await evaluate(`${query('.chat-compact-body')} !== null && document.querySelector('[data-phone="light"] .chat-compact-body') === null && parseFloat(getComputedStyle(${query('.chat-compact-body')}).maxHeight) === 360`));
  await reveal('.chat-compact');
  await screenshot("preview-chat-compact-expanded.png");
  await checkNarrowChat("expanded compact fits a 320-pixel phone");
  await click('[data-action="chat-compact"]');
  check("compact can be collapsed again", await evaluate(`${query('.chat-compact-body')} === null`));
  await click('[data-action="chat-tools"]');
  check("tool group expands only in the dark phone and keeps every call inspectable", await evaluate(`document.querySelectorAll(${JSON.stringify(root + ' .chat-tool-group .chat-tool-pill')}).length >= 2 && document.querySelectorAll('[data-phone="light"] .chat-tool-group .chat-tool-pill').length === 0 && ${query('[data-action="chat-tool:read"]')} !== null`));
  await reveal('.chat-tool-group');
  await screenshot("preview-chat-tools-expanded.png");
  await checkNarrowChat("expanded tool group fits a 320-pixel phone");
  await click('[data-action="chat-tool:read"]');
  check("one tool opens its argument/output detail sheet", await evaluate(`${query('[role="dialog"][aria-label="工具详情"]')} !== null && ${query('.chat-tool-output')} !== null && ${query('[role="dialog"][aria-label="工具详情"]')}.textContent.includes('调用参数')`));
  await screenshot("preview-chat-tool-detail.png");
  await click('[data-action="close"]');
  await click('[data-action="chat-tools"]');
  check("tool group can be collapsed again", await evaluate(`document.querySelectorAll(${JSON.stringify(root + ' .chat-tool-group .chat-tool-pill')}).length === 0`));
  await reveal('.markdown');
  await screenshot("preview-chat-markdown.png");
  const modelBefore = await text('[data-action="models"]');
  await click('[data-action="models"]');
  check("current-session model picker has no host-default override row", !(await text('[role="dialog"]')).includes("跟随电脑默认"));
  await screenshot("preview-chat-models.png");
  await click('[data-action="model-select:general"]');
  check("model tap opens thinking-strength selection without applying it", (await text('[role="dialog"]')).includes("思考强度") && (await text('[role="dialog"]')).includes("模型默认") && await text('[data-action="models"]') === modelBefore);
  await screenshot("preview-chat-thinking.png");
  await click('[data-action="effort-select:high"]');
  check("choosing strength commits model and effort together and closes the picker", await evaluate(`${query('[role="dialog"]')} === null`) && (await text('[data-action="models"]')).includes("gpt-5.4") && await evaluate(`${query('[data-action="models"]')}.getAttribute('aria-label').includes('high')`));
  await click('[data-action="permissions"]');
  const permissionCopy = await text('[role="dialog"]');
  await screenshot("preview-chat-permissions.png");
  check("permission picker uses current localized presets", permissionCopy.includes("仅可查看") && permissionCopy.includes("工作区内修改") && permissionCopy.includes("完全权限") && !permissionCopy.includes("跟随电脑默认"));
  await click('[data-action="close"]');
  await click('[data-action="back"]');
  await click('[data-action="new"]');
  check("new conversation does not inherit compact or tool expansion", await evaluate(`${query('.chat-compact-body')} === null && document.querySelectorAll(${JSON.stringify(root + ' .chat-tool-group .chat-tool-pill')}).length === 0 && ${query('[aria-label="当前会话标题"]')}.textContent.includes('新会话')`));
  await click('[data-action="models"]');
  check("new-session model picker offers the host default", (await text('[role="dialog"]')).includes("跟随电脑默认"));
  await click('[data-action="close"]');
  await click('[data-action="permissions"]');
  check("new-session permission picker offers the host default", (await text('[role="dialog"]')).includes("跟随电脑默认"));
  await click('[data-action="close"]');
  // Leave the exact original pair fixture in place for the activity/title checks.
  await page("preview-chat.html");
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
  await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable");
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
  await verifyChat();
  await verifyCurrentPages({ check, page, click, text, evaluate, screenshot, query, root, checkNarrowChat });
  await verifyGoalPages({ check, page, click, text, evaluate, screenshot, query, root, checkNarrowChat, send });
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
  // Home layout handoff §4.1–§4.4 + the workspace-rail revision: one chip rail
  // only, no connection row, one workspace rail above the list (no per-group
  // switch buttons left over), an archive filter, and gripped cards.
  check("home top is a single chip rail with no connected-computer row", await evaluate(`${query('.rail')} !== null && ${query('.connection-line')} === null && document.querySelectorAll(${JSON.stringify(root + ' .rail')}).length === 1`));
  check("a single workspace strip sits under the top bar and opens the picker", await evaluate(`document.querySelectorAll(${JSON.stringify(root + ' .workspace-strip')}).length === 1 && document.querySelectorAll(${JSON.stringify(root + ' .workspace-card')}).length === 0 && document.querySelector(${JSON.stringify(root + ' .workspace-strip')}).getAttribute('data-action') === 'workspaces'`));
  await click('[data-action="workspaces"]');
  check("the workspace strip opens the workspace picker sheet", await evaluate(`(() => { const sheet = document.querySelector('[role="dialog"]'); return sheet !== null && sheet.textContent.includes("当前工作区") && sheet.textContent.includes("未分组") && sheet.querySelector('input[aria-label="搜索工作区"]') !== null; })()`));
  await click('[data-action="close"]');
  check("group headers are pure disclosure: path shown, no switch buttons left", await evaluate(`document.querySelectorAll(${JSON.stringify(root + ' .group-head')}).length >= 2 && document.querySelectorAll(${JSON.stringify(root + ' .group-head .group-current, ' + root + ' .group-head .group-set')}).length === 0 && document.querySelectorAll(${JSON.stringify(root + ' .group-head .group-path')}).length >= 1`));
  check("session cards have a grip handle", await evaluate(`${query('.list-row .grip')} !== null && ${query('[data-session-row="pair"] .grip')} !== null`));
  check("session card meta is relative time only, with no project path", await evaluate(`(() => { const meta = ${query('[data-session-row="pair"] .row-sub')}; return meta !== null && meta.textContent.trim() === '12 分钟前' && !meta.textContent.includes('/'); })()`));
  check("archived sessions stay hidden until the filter admits them", await evaluate(`document.querySelectorAll(${JSON.stringify(root + ' [data-session-row="legacy"]')}).length === 0`));
  await screenshot("preview-home.png");
  await click('[data-action="filter"]');
  check("archive filter sheet offers the three modes and marks the current one", await evaluate(`document.querySelectorAll('[role="dialog"] .sheet-row').length === 3 && document.querySelector('[role="dialog"]').textContent.includes("隐藏已归档") && document.querySelector('[role="dialog"]').textContent.includes("全部对话（显示已归档）") && document.querySelector('[role="dialog"]').textContent.includes("仅显示已归档") && document.querySelector('[role="dialog"] [aria-current="true"]').textContent.includes("隐藏已归档")`));
  await click('[data-action="archived-filter:show"]');
  check("each filter row explains its own mode and only the current one says so", await evaluate(`(() => { const rows = [...document.querySelectorAll('[role="dialog"] .sheet-row')].map((row) => row.textContent); return rows.length === 3 && rows[0].includes("默认") && rows[1].includes("当前选择") && rows[2].includes("只看归档") && !rows[0].includes("当前选择") && !rows[2].includes("当前选择"); })()`));
  check("choosing show archived reveals the archived card with a badge and a header status dot", await evaluate(`${query('[data-session-row="legacy"]')} !== null && ${query('[data-session-row="legacy"] .badge.muted')}.textContent.includes("已归档") && ${query('.filter-btn .status-dot')} !== null && ${query('.filter-btn')}.getAttribute('aria-pressed') === 'true'`));
  await click('[data-action="archived-filter:only"]');
  check("only-archived keeps the archived card and drops the active ones", await evaluate(`${query('[data-session-row="legacy"]')} !== null && ${query('[data-session-row="pair"]')} === null`));
  await screenshot("preview-home-archived.png");
  await click('[data-action="archived-filter:hide"]');
  await click('[data-action="close"]');
  check("the default filter restores the live cards", await evaluate(`${query('[data-session-row="pair"]')} !== null && ${query('[data-session-row="legacy"]')} === null`));
  await click('[data-action="session-menu:pair"]');
  check("grip opens the session action sheet without a copy-session-id row", await evaluate(`(() => { const sheet = ${pageQuery('[role="dialog"]')}; if (!sheet) return false; const copy = sheet.textContent; return ${pageQuery('[role="dialog"]')} !== null && copy.includes("置顶会话") && copy.includes("重命名") && copy.includes("分叉会话") && copy.includes("归档会话") && !copy.includes("复制 Session ID"); })()`));
  await click('[data-action^="menu-pin"]');
  check("pinning from the sheet marks the card", await evaluate(`${query('[data-session-row="pair"] .badge')}.textContent.includes("已置顶")`));
  // T5-F1 regression at the gesture level: hold the grip and drag DOWN one row.
  // The preview keeps its own copy of the drop maths, so an off-by-one there would
  // make the row snap back (or move the wrong distance). The dragged row must have
  // a visible successor, otherwise "down one" is already the end of the group.
  const dragPlan = await evaluate(`(() => {
    const group = document.querySelector('[data-phone="dark"] .group[data-group="ws-app"]');
    const before = group.getAttribute('data-order').split(',');
    const index = 0;
    const id = before[index];
    const row = group.querySelector('[data-session-row="' + id + '"]');
    const expected = [...before];
    expected.splice(index, 1);
    expected.splice(index + 1, 0, id); // down exactly one finished slot
    return { id, before: before.join(','), expected: expected.join(','), rowTop: row.getBoundingClientRect().top, step: row.getBoundingClientRect().height + 1, index };
  })()`);
  await evaluate(`(() => {
    const root = document.querySelector('[data-phone="dark"]');
    const grip = root.querySelector('[data-session-row="' + ${JSON.stringify(dragPlan.id)} + '"] .grip');
    const top = ${JSON.stringify(dragPlan.rowTop)};
    const step = ${JSON.stringify(dragPlan.step)};
    const fire = (type, y) => grip.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: 20, clientY: y, pointerId: 1 }));
    fire("pointerdown", top + step / 2);
    return new Promise((resolve) => setTimeout(() => {
      const target = top + step / 2 + step * ${JSON.stringify(dragPlan.index + 1)} * 0.98;
      fire("pointermove", target);
      fire("pointerup", target);
      resolve(true);
    }, 300));
  })()`);
  const afterDrag = await evaluate(`document.querySelector('[data-phone="dark"] .group[data-group="ws-app"]').getAttribute('data-order')`);
  check("holding the grip and dragging down one row moves it one slot (T5-F1)", afterDrag === dragPlan.expected && afterDrag !== dragPlan.before);
  await screenshot("preview-home-reordered.png");
  // T5-F3 regression: searching disables the drag but must NOT remove the grip —
  // it is the only entry point to the session menu.
  await click('[data-action="search"]');
  const searchGrip = await evaluate(`(() => { const grip = document.querySelector('[data-phone="dark"] [data-session-row="pair"] .grip'); return grip === null ? null : { label: grip.getAttribute('aria-label'), hint: grip.getAttribute('title') }; })()`);
  check("searching keeps the session grip visible with its menu label (T5-F3)", searchGrip !== null && searchGrip.label.includes("会话操作") && searchGrip.hint.includes("点击打开会话菜单"));
  await click('[data-action="session-menu:pair"]');
  check("the session menu is still reachable while searching (T5-F3)", await evaluate(`document.querySelector('[role="dialog"]').textContent.includes("归档会话")`));
  await click('[data-action="close"]');
  await click('[data-action="search-close"]');
  await click('[data-action="menu"]'); await click('[data-action="settings"]');
  check("settings preview and preset preference remain available", (await text('[role="dialog"]')).includes("新会话 Agent 预设"));
  await click('[data-action="close"]');
  await page("control-offline-dark.html"); await click('[data-action="attachments"]');
  check("offline selection displays connection hint without opening dock", await evaluate(`${query('.attachment-dock')} === null`) && (await text(".toast")).includes("电脑未连接"));
  await page("preview-activity.html");
  check("activity scenario opens automatically in both themes", await evaluate('document.querySelectorAll(".activity-sheet").length === 2'));
  check("activity sheet fits inside phone and scrolls independently", await evaluate(`${query('.activity-sheet')}.getBoundingClientRect().bottom <= document.querySelector(${JSON.stringify(root)}).getBoundingClientRect().bottom + 1 && getComputedStyle(${query('.activity-content')}).overflowY === 'auto'`));
  await screenshot("preview-activity.png");
  await page("preview-settings.html");
  check("settings scenario opens automatically in both themes", await evaluate('document.querySelectorAll("[role=dialog]").length === 2 && document.querySelector("[role=dialog]").textContent.includes("新会话 Agent 预设")'));
  await screenshot("preview-settings.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 440, height: 920, deviceScaleFactor: 1, mobile: false });
  for (const [state, scheme] of [["connected", "dark"], ["connected", "light"], ["offline", "dark"], ["empty", "dark"], ["handshaking", "dark"]]) {
    await page(`control-${state}-${scheme}.html`);
    check(`${state}/${scheme} single-theme page renders`, await evaluate(`document.querySelectorAll('[data-phone]').length === 1 && document.querySelector('[data-phone]').dataset.phone === ${JSON.stringify(scheme)}`));
    await screenshot(`shot-${state}-${scheme}.png`);
  }
  check("no browser runtime exceptions", errors.length === 0);
  await writeFile(join(out, "verification.json"), JSON.stringify({ passed: checks.length, checks, errors }, null, 2));
  console.log(`Verified ${checks.length} browser/script checks.`);
} finally {
  if (socket?.readyState === WebSocket.OPEN) { try { await send("Browser.close"); } catch { /* Browser may close before its reply. */ } socket.close(); }
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("browser closed")); }
  if (child.exitCode === null) child.kill();
}
