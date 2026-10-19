/**
 * Static preview renderer for the Codex control surface.
 *
 * Inputs are the SAME design tokens the app uses (`metrics`, `codexColors`), so
 * the HTML cannot silently drift from the React Native implementation. It is a
 * design review aid for workstations without an Android emulator, not a test:
 * the RN tree remains the source of truth.
 *
 * Usage: node tools/ui-preview/render.mjs [offline|connected|empty] [light|dark]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { codexColors, COMPOSER_CLEARANCE, metrics } from "../../apps/mobile/src/ui/codex/palette.ts";

const here = dirname(fileURLToPath(import.meta.url));
const state = process.argv[2] ?? "offline";
const scheme = process.argv[3] ?? "dark";
const colors = codexColors(scheme);

const esc = (value) =>
  String(value).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

const px = (n) => `${n}px`;

function chip({ label, selected, state: chipState, scope }) {
  const bg = selected ? colors.bgPill : colors.bgPillIdle;
  const border = selected ? colors.borderStrong : colors.border;
  const fg = selected ? colors.text : colors.textSecondary;
  const dot =
    chipState === "online"
      ? colors.online
      : chipState === "reconnecting"
        ? colors.warn
        : chipState === "revoked"
          ? colors.danger
          : colors.textTertiary;
  const laptop =
    scope === "host"
      ? `<svg width="15" height="13" viewBox="0 0 15 13" fill="none"><rect x="1" y="1" width="13" height="8" rx="1.6" stroke="${fg}" stroke-width="1.3"/><path d="M0 11.4h15" stroke="${fg}" stroke-width="1.3" stroke-linecap="round"/></svg>`
      : "";
  const dotEl = scope === "host" ? `<span class="dot" style="background:${dot}"></span>` : "";
  return `<div class="chip" style="background:${bg};border-color:${border};color:${fg};font-weight:${selected ? 600 : 400}">${dotEl}${laptop}<span>${esc(label)}</span></div>`;
}

const chips =
  state === "empty"
    ? [chip({ label: "全部", selected: true, scope: "all", state: "offline" })]
    : [
        chip({ label: "全部", selected: true, scope: "all", state: "online" }),
        chip({ label: "NOMIT", selected: false, scope: "host", state: "offline" }),
        chip({ label: "DAISY", selected: false, scope: "host", state: "offline" }),
      ];

const offlineBody = `
  <div class="hint" style="padding:16px 20px 24px">连接到你的电脑，以加载最近的对话串。</div>
  <div class="row">
    <div class="row-main"><div class="row-title">无法连接 · NOMIT</div><div class="row-sub">离线</div></div>
    <div class="btn-sm">重试</div>
  </div>
  <div class="row">
    <div class="row-main"><div class="row-title">无法连接 · DAISY</div><div class="row-sub">离线</div></div>
    <div class="btn-sm">重试</div>
  </div>`;

const connectedBody = `
  <div class="section-head"><span class="section-title" style="color:${colors.warn}">待处理 · 1</span></div>
  <div style="padding:0 16px">
    <div class="card" style="gap:10px">
      <span class="badge" style="background:${colors.bgPill};color:${colors.textSecondary};align-self:flex-start">待处理</span>
      <div style="font-size:16px;font-weight:600">审批 · bash</div>
      <div class="row-sub">运行脚本前需要确认</div>
      <div style="display:flex;gap:8px;margin-top:4px">
        <div class="btn-sm">拒绝</div>
        <div class="btn-sm ink">允许一次</div>
      </div>
    </div>
  </div>
  <div class="section-head">
    <span class="section-title">会话 · 2</span>
    <span style="display:flex;gap:12px;align-items:center">
      <span class="badge" style="background:${colors.onlineSoft};color:${colors.online}">1 运行中</span>
      <span class="btn-sm">+ 新建</span>
    </span>
  </div>
  <div class="row">
    <div class="row-main">
      <div style="display:flex;align-items:center;gap:8px">
        <div class="row-title">重构移动端 UI 布局</div>
        <span class="badge" style="background:${colors.onlineSoft};color:${colors.online}">运行中</span>
      </div>
      <div class="row-sub">刚刚 · …/agent_dev/dsh-mobie-control</div>
    </div>
    <div class="chev">›</div>
  </div>
  <div class="row">
    <div class="row-main">
      <div class="row-title">修复配对二维码解析</div>
      <div class="row-sub">12 分钟前 · …/agent_dev/dsh-mobie-control</div>
    </div>
    <div class="chev">›</div>
  </div>
  <div style="padding:16px">
    <div class="card" style="gap:8px">
      <div style="font-size:12px;color:${colors.textTertiary};font-weight:600;letter-spacing:.6px">当前电脑</div>
      <div style="display:flex;align-items:center;gap:8px">
        <span class="dot" style="background:${colors.online}"></span>
        <span style="font-size:15px;font-weight:500">NOMIT</span>
        <span style="font-size:12px;color:${colors.textTertiary}">Windows</span>
      </div>
      <div style="font-family:monospace;font-size:12px;color:${colors.textTertiary}">wss://192.168.1.8:3780/mobile/v1</div>
      <div style="display:flex;gap:8px;padding-top:4px">
        <div class="btn-sm">刷新</div>
        <div class="btn-sm danger">断开连接</div>
      </div>
    </div>
  </div>`;

const emptyBody = `
  <div class="hint" style="padding:16px 20px 20px">连接到你的电脑，以加载最近的会话并远程控制 Agent。</div>
  <div style="padding:0 20px">
    <div class="card" style="align-items:center;gap:12px;padding:24px">
      <div style="width:34px;height:28px;border:1.4px solid ${colors.textTertiary};border-radius:4px"></div>
      <div style="font-size:16px;font-weight:600">尚未配对电脑</div>
      <div class="hint" style="text-align:center">在电脑上打开 DSH Mobile bridge，生成二维码后用手机扫描即可配对。</div>
      <div class="btn-primary">扫码添加电脑</div>
    </div>
  </div>`;

const body = state === "connected" ? connectedBody : state === "empty" ? emptyBody : offlineBody;

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Codex control — ${state} (${scheme})</title>
<style>
  * { box-sizing: border-box; -webkit-font-smoothing: antialiased; }
  html, body { margin: 0; background: ${colors.bg}; }
  body { font-family: -apple-system, "Segoe UI", Roboto, "Noto Sans SC", sans-serif; color: ${colors.text}; }
  .phone { width: 1200px; height: 2670px; background: ${colors.bg}; position: relative; overflow: hidden; }
  .status { height: 96px; display: flex; align-items: flex-end; justify-content: space-between; padding: 0 40px 12px; font-size: 30px; font-weight: 600; }
  .appbar { display: flex; align-items: center; justify-content: space-between; padding: 8px 24px 12px; }
  .icon-btn { width: 88px; height: 88px; display: flex; align-items: center; justify-content: center; }
  .title { display: flex; align-items: center; gap: 10px; font-size: 42px; font-weight: 600; letter-spacing: .5px; }
  .chevron-down { width: 0; height: 0; border-left: 11px solid transparent; border-right: 11px solid transparent; border-top: 13px solid ${colors.textSecondary}; margin-top: 8px; }
  .rail { display: flex; gap: 16px; padding: 12px 24px 20px; border-bottom: 1px solid ${colors.hairline}; }
  .chip { display: flex; align-items: center; gap: 12px; height: 76px; padding: 0 28px; border-radius: 38px; border: 2px solid; font-size: 28px; }
  .dot { width: 14px; height: 14px; border-radius: 50%; display: inline-block; }
  .hint { font-size: 31px; line-height: 1.5; color: ${colors.textSecondary}; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 30px 40px; border-bottom: 1px solid ${colors.hairline}; }
  .row-main { flex: 1; display: flex; flex-direction: column; gap: 8px; }
  .row-title { font-size: 37px; font-weight: 500; }
  .row-sub { font-size: 27px; color: ${colors.textTertiary}; }
  .chev { color: ${colors.textTertiary}; font-size: 40px; }
  .btn-sm { background: ${colors.bgPill}; color: ${colors.text}; font-size: 28px; font-weight: 600; padding: 14px 26px; border-radius: 28px; white-space: nowrap; }
  .btn-sm.ink { background: ${colors.text}; color: ${colors.invert}; }
  .btn-sm.danger { background: ${colors.danger}; color: #ffffff; }
  .btn-primary { background: ${colors.text}; color: ${colors.invert}; font-size: 30px; font-weight: 600; padding: 22px 40px; border-radius: 32px; }
  .card { background: ${colors.bgElevated}; border: 2px solid ${colors.border}; border-radius: 32px; padding: 30px; display: flex; flex-direction: column; }
  .section-head { display: flex; align-items: center; justify-content: space-between; padding: 36px 40px 16px; }
  .section-title { font-size: 36px; font-weight: 600; }
  .badge { font-size: 24px; font-weight: 600; padding: 6px 16px; border-radius: 16px; }
  .composer-wrap { position: absolute; left: 0; right: 0; bottom: 0; padding: 0 32px 40px; }
  .composer { height: 108px; border-radius: 56px; background: ${colors.capsule}; border: 2px solid ${colors.capsuleBorder}; display: flex; align-items: center; padding: 0 20px; gap: 16px; }
  .composer .plus { width: 72px; height: 72px; border-radius: 36px; background: ${colors.bgPill}; display: flex; align-items: center; justify-content: center; font-size: 44px; font-weight: 300; color: ${colors.text}; }
  .composer .placeholder { flex: 1; font-size: 32px; color: ${colors.textTertiary}; }
  .mic { width: 72px; height: 72px; display: flex; align-items: center; justify-content: center; }
  .spacer { height: ${px(COMPOSER_CLEARANCE * 2)}; }
</style>
</head>
<body>
  <div class="phone">
    <div class="status"><span>14:57</span><span style="font-size:26px">4G 5G 100</span></div>
    <div class="appbar">
      <div class="icon-btn"><svg width="46" height="34" viewBox="0 0 46 34"><g stroke="${colors.text}" stroke-width="4" stroke-linecap="round"><path d="M2 4h42"/><path d="M2 17h42"/><path d="M2 30h42"/></g></svg></div>
      <div class="title"><span>Codex</span><span class="chevron-down"></span></div>
      <div class="icon-btn"><svg width="40" height="40" viewBox="0 0 40 40" fill="none"><circle cx="17" cy="17" r="12" stroke="${colors.text}" stroke-width="3.4"/><path d="M26 26l9 9" stroke="${colors.text}" stroke-width="3.4" stroke-linecap="round"/></svg></div>
    </div>
    <div class="rail">${chips.join("")}</div>
    ${body}
    <div class="spacer"></div>
    <div class="composer-wrap">
      <div class="composer">
        <div class="plus">+</div>
        <div class="placeholder">问问 Codex</div>
        <div class="mic"><svg width="34" height="40" viewBox="0 0 34 40" fill="none"><rect x="10" y="2" width="14" height="22" rx="7" stroke="${colors.text}" stroke-width="2.6"/><path d="M4 19a13 13 0 0 0 26 0" stroke="${colors.text}" stroke-width="2.6" stroke-linecap="round"/><path d="M17 32v6" stroke="${colors.text}" stroke-width="2.6" stroke-linecap="round"/></svg></div>
      </div>
    </div>
  </div>
</body>
</html>`;

const outDir = resolve(here, "out");
await mkdir(outDir, { recursive: true });
const outFile = resolve(outDir, `control-${state}-${scheme}.html`);
await writeFile(outFile, html, "utf8");
console.log(outFile);
console.log(`metrics.space.lg=${String(metrics.space.lg)} radius.chip=${String(metrics.radius.chip)}`);