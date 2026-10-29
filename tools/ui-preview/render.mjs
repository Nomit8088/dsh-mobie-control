/**
 * Shareable, interactive Codex mobile remote-control design preview.
 * Imports the native palette; all devices, messages and actions are simulated.
 * This HTML redraw is not a native screenshot or backend integration test.
 * Usage: node tools/ui-preview/render.mjs [offline|connected|empty] [dark|light]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ACTIVITY_CSS, createActivityPreview } from "./activity.mjs";
import { ATTACHMENT_CSS, createAttachmentPreview } from "./attachments.mjs";
import { SESSION_CSS, createSessionPreview } from "./session.mjs";
import { GOAL_CSS, createGoalPreview } from "./goal.mjs";
import { DEVICE_CONTROL_CSS, createDeviceControlPreview } from "./device-control.mjs";
import { CHAT_CSS, buildChatFixtures, createChatPreview } from "./chat.mjs";
import { permissionPresetRows, permissionPresetConfirmation } from "../../apps/mobile/src/ui/codex/permission-labels.ts";
import { APP_VERSION_FALLBACK } from "../../apps/mobile/src/version.ts";
import { CODEX_COLORS, metrics } from "../../apps/mobile/src/ui/codex/palette.ts";
import { AVATAR_RULES, AVATAR_STATES } from "../../apps/mobile/src/ui/brand/avatar-state.ts";
import {
  BRAND_LOCKUP_BADGE_CLIP,
  BRAND_LOCKUP_GLYPHS,
  BRAND_LOCKUP_MARK_SLOT,
  BRAND_LOCKUP_PILL,
  BRAND_LOCKUP_VIEWBOX,
  BRAND_MARK_PATH,
  BRAND_MARK_VIEWBOX,
} from "../../apps/mobile/src/ui/brand/dsh-brand-geometry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const initialState = process.argv[2] ?? "offline";
const initialScheme = process.argv[3] ?? "dark";
if (!["connected", "offline", "empty", "handshaking"].includes(initialState) || !["dark", "light"].includes(initialScheme)) {
  throw new Error("Usage: node render.mjs [offline|connected|empty|handshaking] [dark|light]");
}

/**
 * Brand payload for the preview runtime.
 *
 * The runtime is serialised into each page with `toString()`, so it cannot close
 * over module scope: the geometry and the rasterised artwork travel in as data.
 * Both come from the same sources the app uses (`dsh-brand-geometry.ts` and
 * `apps/mobile/assets/brand/`), so the preview cannot drift from the device.
 */
const BRAND_DATA = {
  mark: { viewBox: BRAND_MARK_VIEWBOX, path: BRAND_MARK_PATH },
  lockup: {
    viewBox: BRAND_LOCKUP_VIEWBOX,
    glyphs: BRAND_LOCKUP_GLYPHS,
    markSlot: BRAND_LOCKUP_MARK_SLOT,
    pill: BRAND_LOCKUP_PILL,
    badgeClip: BRAND_LOCKUP_BADGE_CLIP,
  },
};
const brandAssets = {
  "whale-maid": await readFile(resolve(here, "../../apps/mobile/assets/brand/whale-maid.png")),
  "brand-mark": await readFile(resolve(here, "../../apps/mobile/assets/brand/brand-mark.png")),
  "brand-mark-invert": await readFile(resolve(here, "../../apps/mobile/assets/brand/brand-mark-invert.png")),
};
const ASSET_URLS = Object.fromEntries(
  Object.entries(brandAssets).map(([name, buffer]) => [name, `data:image/png;base64,${buffer.toString("base64")}`]),
);

const css = `
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:#e9e9eb;color:#18181b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
button,input{font:inherit}button{cursor:pointer}button:disabled{cursor:default;opacity:.45}button:focus-visible,input:focus-visible{outline:2px solid currentColor;outline-offset:3px}svg{flex-shrink:0;vertical-align:middle;pointer-events:none}[hidden]{display:none!important}
.page{max-width:960px;margin:28px auto;padding:0 24px}.page-head{display:flex;align-items:start;justify-content:space-between;gap:16px}.page-head h1{font-size:22px;font-weight:600;margin:0 0 8px;letter-spacing:-.4px}.page-head p,.footnote{font-size:12px;color:#606069;line-height:1.8;margin:0}.tag{font-size:11px;border:1px solid #c8c8cd;border-radius:99px;padding:6px 10px;white-space:nowrap}.toolbar{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:20px 0}.control-group{display:flex;gap:4px;padding:3px;border:1px solid #ceced2;border-radius:11px;background:#f4f4f5}.control-group button{padding:7px 12px;border:0;background:transparent;color:#62626b;border-radius:8px;font-size:12px}.control-group button[aria-pressed="true"]{color:#fff;background:#27272a}.previews{display:flex;align-items:start;justify-content:center;gap:36px}.caption{text-align:center;font-size:11px;color:#64646d;margin-bottom:12px;letter-spacing:1px}.footnote{text-align:center;margin-top:20px}.single{padding:24px;display:flex;justify-content:center}
.phone{width:390px;height:844px;position:relative;isolation:isolate;overflow:hidden;border-radius:28px;outline:1px solid #77777740;background:var(--bg);color:var(--text);font-size:15px;display:flex;flex-direction:column}.phone button{color:inherit}.status{height:32px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;padding:0 23px;font-size:12px;font-weight:600}.signals{font-size:10px;letter-spacing:1px}.appbar{height:60px;flex-shrink:0;display:grid;grid-template-columns:44px minmax(0,1fr) 44px;align-items:center;padding:0 12px;gap:8px}.appbar.is-chat{grid-template-columns:40px minmax(0,1fr) auto;background:var(--bgHeader);border-bottom:1px solid var(--border);height:auto;min-height:56px;padding:4px 8px 4px 4px;gap:6px}.title-avatar.is-chat{justify-self:start;text-align:left;font-size:16px;font-weight:600;padding:0}.appbar.is-chat .icon-btn[data-action="search"]{display:none}.icon-btn{width:44px;min-height:44px;display:flex;align-items:center;justify-content:center;border:0;background:transparent;border-radius:22px;padding:0}.icon-btn:active{background:var(--bgRow)}.title-avatar{max-width:100%;min-width:0;justify-self:center;display:flex;align-items:center;justify-content:center;gap:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-height:44px;padding:0 12px;font-size:18px;font-weight:600}.searchbar{display:flex;gap:6px;align-items:center;padding:4px 16px 8px}.searchbar input{flex:1;min-width:0;min-height:40px;background:var(--bgRow);color:var(--text);border:0;border-radius:20px;padding:10px 16px;font-size:14px}.searchbar input::placeholder{color:var(--textTertiary)}.rail{display:flex;align-items:center;gap:8px;overflow:auto;scrollbar-width:none;padding:10px 16px;border-bottom:1px solid var(--hairline);flex-shrink:0}.rail::-webkit-scrollbar{display:none}.chip{display:flex;align-items:center;gap:7px;min-height:36px;flex-shrink:0;padding:8px 13px;border:1px solid var(--border);border-radius:${metrics.radius.chip}px;background:var(--bgPillIdle);color:var(--textSecondary)!important;font-size:14px;line-height:18px;white-space:nowrap}.chip[aria-pressed="true"]{background:var(--bgPill);border-color:var(--borderStrong);color:var(--text)!important;font-weight:600}.chip.add{padding:8px 10px}.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--textTertiary);flex-shrink:0}.dot.online{background:var(--online)}.scroll{flex:1;min-height:0;overflow:auto;scrollbar-width:none;padding-bottom:116px}.scroll::-webkit-scrollbar{display:none}.intro{padding:22px 20px 24px;color:var(--textSecondary);font-size:15px;line-height:24px;margin:0}.connection-line{display:flex;align-items:center;gap:8px;padding:18px 20px 6px;color:var(--textSecondary);font-size:12px}.connection-line strong{color:var(--text);font-weight:500}.text-btn{border:0;background:transparent;min-height:36px;padding:7px 8px;color:var(--textSecondary)!important;font-size:12px}.connection-line .text-btn{margin-left:auto}.section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:18px 20px 8px}.section-head h2{margin:0;font-size:16px;font-weight:600}.small-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:8px 13px;border:0;border-radius:16px;background:var(--bgPill);color:var(--text);font-size:13px;font-weight:600;white-space:nowrap}.small-btn.primary{background:var(--text);color:var(--invert)}.small-btn.danger{background:var(--dangerSoft);color:var(--danger)}.small-btn:active{opacity:.7}.date{padding:16px 20px 5px;font-size:12px;color:var(--textTertiary)}.row{width:100%;display:flex;align-items:center;gap:12px;min-height:78px;padding:16px 20px;border:0;border-bottom:1px solid var(--hairline);background:transparent;text-align:left}.row:active,.sheet-row:active{background:var(--bgRow)}.row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:7px}.row-title{font-size:16px;font-weight:500;line-height:22px;overflow-wrap:anywhere}.row-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.row-sub{font-size:12px;color:var(--textTertiary);line-height:19px}.chev{color:var(--textTertiary)}.badge{font-size:10px;padding:3px 7px;border-radius:7px;color:var(--textSecondary);background:var(--bgPill);font-weight:500}.pending{margin:0 16px;padding:14px 16px;border:1px solid var(--border);border-radius:${metrics.radius.card}px;background:var(--bgElevated);display:flex;flex-direction:column;gap:8px}.pending-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--textSecondary)}.pending b{font-size:14px;font-weight:500}.pending code{font-family:Consolas,monospace;font-size:12px;color:var(--textSecondary)}.actions{display:flex;justify-content:flex-end;gap:8px}.empty{margin:0 20px;border:1px solid var(--border);border-radius:${metrics.radius.card}px;padding:24px 20px;display:flex;flex-direction:column;align-items:center;text-align:center;gap:14px}.empty svg{color:var(--textTertiary)}.empty b{font-size:16px;font-weight:600}.empty p{font-size:14px;color:var(--textSecondary);line-height:23px;margin:0}.empty .small-btn{min-height:44px;padding:12px 18px}.no-results{padding:24px 20px;color:var(--textSecondary);font-size:14px}.composer-wrap{position:absolute;bottom:12px;left:0;right:0;padding:0 16px 8px}.composer{display:flex;align-items:center;gap:2px;min-height:54px;padding:5px 9px;border:1px solid var(--capsuleBorder);border-radius:${metrics.radius.capsule}px;background:var(--capsule)}.composer .icon-btn{width:36px;min-height:36px;flex-shrink:0}.compose-plus{background:var(--bgPill)!important}.composer input{flex:1;min-width:0;min-height:40px;border:0;background:transparent;color:var(--text);font-size:15px;padding:8px 10px;outline-offset:-2px}.composer input::placeholder{color:var(--textTertiary)}.send-btn{background:var(--text)!important;color:var(--invert)!important}.home-indicator{position:absolute;bottom:5px;left:calc(50% - 50px);height:3px;width:100px;border-radius:3px;background:var(--textFaint)}.conversation{padding:14px 20px 0}.conversation .note{font-size:11px;color:var(--textTertiary);text-align:center;margin:0 0 24px}.message{font-size:15px;line-height:25px;white-space:pre-wrap;margin-bottom:24px;overflow-wrap:anywhere}.message.user{background:var(--bgRow);border-radius:20px;padding:12px 16px;max-width:86%;margin-left:auto}.message-label{font-size:11px;color:var(--textTertiary);margin-bottom:7px}.toast{position:absolute;left:20px;right:20px;bottom:88px;padding:12px 14px;border:1px solid var(--borderStrong);border-radius:12px;color:var(--text);background:var(--bgSheet);font-size:12px;line-height:19px;z-index:5}.overlay{position:absolute;inset:0;z-index:10;display:flex;align-items:flex-end}.scrim{position:absolute;inset:0;border:0;background:var(--overlay);cursor:pointer}.sheet{position:relative;width:100%;max-height:84%;overflow:auto;scrollbar-width:none;background:var(--bgSheet);border-top:1px solid var(--border);border-radius:${metrics.radius.sheet}px ${metrics.radius.sheet}px 0 0;padding:10px 0 28px}.grabber{width:36px;height:4px;border-radius:2px;background:var(--borderStrong);margin:0 auto 10px}.sheet-head{padding:4px 20px 12px;display:flex;align-items:center;gap:8px}.sheet-head h2{font-size:18px;font-weight:600;margin:0;flex:1}.sheet-head .icon-btn{width:36px;min-height:36px}.sheet-copy{font-size:13px;line-height:22px;color:var(--textSecondary);padding:0 20px 12px;margin:0}.sheet-row{display:flex;align-items:center;gap:12px;min-height:56px;padding:12px 20px;width:100%;background:transparent;border:0;border-bottom:1px solid var(--hairline);text-align:left}.sheet-row.selected{background:var(--bgRow)}.sheet-row .row-title{font-size:15px}.drawer-overlay{align-items:stretch}.drawer{position:relative;display:flex;flex-direction:column;width:84%;background:var(--bgElevated);padding:48px 0 20px;border-right:1px solid var(--border);overflow:auto}.drawer .sheet-head{padding:0 20px 14px}.drawer .sheet-head h2{font-size:20px}.drawer-label{font-size:11px;color:var(--textTertiary);padding:20px 20px 8px}.drawer-footer{margin-top:auto;padding:24px 20px 0;color:var(--textFaint);font-size:11px;line-height:19px}.pair-placeholder{margin:8px 20px 16px;padding:28px 20px;border:1px dashed var(--borderStrong);border-radius:12px;text-align:center;font-size:13px;color:var(--textSecondary);line-height:24px}
.workspace-strip{display:flex;align-items:center;gap:9px;margin:6px 12px 0;padding:0 12px;min-height:44px;border-radius:12px;border:1px solid var(--border);background:var(--bgSection);flex-shrink:0;width:calc(100% - 24px);color:var(--textSecondary);text-align:left;cursor:pointer}
.workspace-strip:active{background:var(--bgRow);border-color:var(--borderStrong)}
.workspace-strip .ws-mark{width:15px;height:15px;flex:none;border:1.6px solid var(--textTertiary);border-radius:3px;position:relative}
.workspace-strip .ws-mark::before{content:"";position:absolute;top:2px;left:1px;width:6px;height:1.8px;border-radius:1px;background:var(--textTertiary)}
.workspace-strip .ws-label{font-size:13px;font-weight:500;color:var(--textSecondary);white-space:nowrap}
.workspace-strip .ws-current{font-size:12px;font-weight:500;color:var(--text);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.workspace-strip .ws-detail{font-size:11px;color:var(--textTertiary);white-space:nowrap}
.workspace-rail,.config-row{display:flex;align-items:center;gap:7px;overflow:auto;scrollbar-width:none;flex-shrink:0;padding:5px 16px;border-bottom:1px solid var(--hairline)}.workspace-rail button,.config-row button{min-height:44px;flex-shrink:0;padding:8px 11px;font-size:12px;border:1px solid var(--border);background:var(--bgPillIdle);border-radius:18px;white-space:nowrap}.workspace-rail button[aria-pressed="true"]{background:var(--bgPill)}.config-row{padding:0 0 6px;border:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:7px;overflow:visible}.config-row button{min-height:36px;min-width:0;background:var(--bg);font-size:11px;width:100%;padding:7px 11px;overflow:hidden;text-overflow:ellipsis}
/* Home list: workspace groups with a per-group switcher, the archive filter and
   a left drag grip. Mirrors SessionGroupHeader.tsx and SessionRow.tsx. */
.scroll{padding-bottom:var(--bottomClearance,180px)}
.group{position:relative}
.group-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:14px 16px 4px}
.group-toggle{display:flex;align-items:center;gap:7px;min-height:44px;border:0;background:transparent;padding:0;color:var(--textTertiary);font-size:12px;font-weight:600;letter-spacing:.6px;text-align:left}
.group-toggle[aria-expanded="true"] svg{transform:rotate(180deg)}
.group-title{overflow-wrap:anywhere}
.group-path{flex:1;min-width:50px;font-size:11px;color:var(--textFaint);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.group-head .group-current,.group-head .group-set{min-height:44px;display:inline-flex;align-items:center;border-radius:8px}
.group-set{border:0;background:transparent;color:var(--textSecondary);font-size:12px;font-weight:600;padding:0 8px}
.list-row{display:flex;align-items:stretch;background:transparent}
.list-row .row{padding-left:4px;flex:1;min-width:0}
.grip{width:44px;min-height:44px;flex-shrink:0;display:flex;align-items:center;justify-content:center;border:0;background:transparent;color:var(--textTertiary);padding:0;border-bottom:1px solid var(--hairline);cursor:grab;touch-action:none}
.grip:active{cursor:grabbing;color:var(--textSecondary)}
.list-row.floating{position:relative;z-index:12;background:var(--bgElevated);border-radius:16px;box-shadow:0 8px 18px rgba(0,0,0,.35);opacity:.96}
.list-row.floating .grip,.list-row.floating .row{border-bottom-color:transparent}
.badge.muted{color:var(--textTertiary)}
.row-title.archived{color:var(--textTertiary)}
.head-actions{display:flex;align-items:center;gap:12px}
.filter-btn{position:relative;flex-shrink:0;border-radius:22px}
.filter-btn.is-active{color:var(--text)}
.status-dot{position:absolute;top:9px;right:9px;width:6px;height:6px;border-radius:50%;background:var(--online)}
.selection-search,.form-field{display:block;width:calc(100% - 40px);margin:0 20px 12px;padding:12px;min-height:44px;border:1px solid var(--border);border-radius:12px;background:var(--bgRow);color:var(--text);font-size:14px}.selection-search::placeholder,.form-field::placeholder{color:var(--textTertiary)}.form-label{display:block;margin:12px 20px 7px;font-size:12px;color:var(--textSecondary)}.form-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 20px 16px}.small-btn,.text-btn{min-height:44px}.workspace-entry{border-top:1px solid var(--hairline);padding:14px 20px}.workspace-entry .sheet-row{padding:0;border:0}.workspace-entry .row-sub{overflow-wrap:anywhere}.workspace-entry .form-field{margin:8px 0;width:100%}.workspace-entry .form-actions{margin:10px 0 0;justify-content:flex-start}.workspace-entry .sheet-copy{padding:8px 0}.confirm-box{padding:12px 20px;border-top:1px solid var(--hairline)}.confirm-box p{font-size:13px;line-height:22px;color:var(--textSecondary)}.confirm-box .form-actions{margin:10px 0 0}.sheet-error{margin:8px 20px;font-size:13px;line-height:21px;color:var(--danger)}.context-chip{display:flex;flex-direction:row;align-items:center;justify-content:flex-end;gap:7px;min-height:44px;max-width:176px;padding:4px 8px;border:0;border-radius:12px;background:transparent;color:var(--textTertiary)!important;text-align:left;cursor:pointer}.context-chip:active{background:var(--bgRow)}.context-ring{flex:none;width:17px;height:17px}.context-ring .track{fill:none;stroke:var(--bgPill);stroke-width:2.4}.context-ring .fill{fill:none;stroke:var(--textSecondary);stroke-width:2.4;stroke-linecap:round;transform:rotate(-90deg);transform-origin:50% 50%}.context-readings{display:flex;flex-direction:column;gap:1px;min-width:0}.context-headline{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;color:var(--textTertiary)}.context-percent{font-size:11px;font-weight:600;color:var(--textSecondary);white-space:nowrap}.context-percent.is-unknown{color:var(--textFaint)}.context-track{display:flex;gap:1px;flex:1;min-width:18px;height:4px;border-radius:2px;background:var(--bgPill);overflow:hidden}.context-track.wide{height:8px;border-radius:4px;margin:10px 0 12px}.context-track i{display:block;height:100%;background:var(--textSecondary)}.context-track i:nth-child(1){background:var(--textFaint)}.context-track i.mid{background:var(--text)}.context-panel{padding:0 20px;display:flex;flex-direction:column;gap:14px}.context-figures{display:flex;align-items:baseline;justify-content:space-between;gap:8px}.context-figure-label{font-size:13px;color:var(--textSecondary)}.context-figure-label b{font-size:16px;color:var(--text);margin-left:4px}.context-figure-value{font-size:13px;font-weight:500;color:var(--text)}.context-legend{display:flex;flex-direction:column;gap:6px}.context-legend-row{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--textSecondary)}.context-legend-row i{width:8px;height:8px;border-radius:2px;background:var(--textSecondary);flex-shrink:0}.context-legend-row i.sys{background:var(--textFaint)}.context-legend-row i.tools{background:var(--text)}.context-legend-row span{flex:1}.context-legend-row b{font-weight:500;color:var(--text)}.metric-lines{display:flex;flex-direction:column;gap:8px;padding-top:12px;border-top:1px solid var(--hairline)}.context-note{font-size:11px;line-height:19px;color:var(--textTertiary);margin:0}.metric-line{display:flex;justify-content:space-between;gap:10px;color:var(--textSecondary);font-size:13px}.metric-line span:last-child{color:var(--text)}.current-workspace{color:var(--textSecondary);font-size:12px;line-height:21px;padding:8px 20px}.sheet-row[disabled]{opacity:.45}.pill-target{font-size:10px;background:var(--bgPill);padding:3px 6px;border-radius:6px;white-space:nowrap}.composer-wrap{padding-top:8px;background:var(--bg)}
.sheet-head .icon-btn,.composer .icon-btn{width:44px;min-height:44px}.workspace-rail button,.config-row button{touch-action:manipulation}

.drawer-brand{display:grid;grid-template-columns:minmax(0,1fr) 36px;grid-template-areas:"lockup close" "title title" "sub sub";align-items:center;gap:4px 8px;padding:0 20px 14px;color:var(--text)}.drawer-brand>svg{grid-area:lockup;justify-self:start}.drawer-brand .icon-btn{grid-area:close;justify-self:end;width:36px;min-height:36px}.drawer-brand h2{grid-area:title;font-size:20px;font-weight:700;margin:0}.drawer-brand p{grid-area:sub;font-size:11px;color:var(--textTertiary);margin:0}
.reply-sig{display:flex;align-items:center;gap:8px;margin-bottom:7px;font-size:11px}.reply-sig b{font-size:12px;font-weight:600;color:var(--text)}
.whale{position:relative;display:inline-flex;flex-shrink:0;vertical-align:middle}.whale img{width:100%;height:100%;display:block;object-fit:contain}.whale.disc{border-radius:50%;border:2px solid var(--mood);background:var(--bgElevated);align-items:center;justify-content:center}.whale.disc img{border-radius:50%}.whale i{position:absolute;top:-4px;right:-4px;min-width:11px;height:11px;padding:0 2px;border-radius:6px;background:var(--mood);color:var(--invert);font-size:7px;font-style:normal;font-weight:700;line-height:11px;text-align:center}
/* Motion mirrors apps/mobile/src/ui/brand/avatar-state.ts AVATAR_MOTION.
   --dur is the period and --amp the amplitude from that table, so a change
   there flows into the preview without touching these rules. */
@media(prefers-reduced-motion:no-preference){
.whale.motion-breathe img{animation:whale-breathe var(--dur) ease-in-out infinite}
.whale.motion-bounce img{animation:whale-bounce var(--dur) ease-out infinite}
.whale.motion-scan img{animation:whale-scan var(--dur) ease-in-out infinite}
.whale.motion-tilt img{animation:whale-tilt var(--dur) ease-in-out infinite}
.whale.motion-shake img{animation:whale-shake var(--dur) ease-in-out infinite}
.whale.motion-pop img{animation:whale-pop var(--dur) ease-out infinite}
.whale.motion-none img{animation:none}
@keyframes whale-breathe{0%,100%{transform:scale(1)}50%{transform:scale(calc(1 + var(--amp)))}}
@keyframes whale-bounce{0%,100%{transform:translateY(0)}50%{transform:translateY(calc(var(--amp) * -1px))}}
@keyframes whale-scan{0%,100%{transform:translateX(calc(var(--amp) * -1px))}50%{transform:translateX(calc(var(--amp) * 1px))}}
@keyframes whale-tilt{0%,100%{transform:rotate(calc(var(--amp) * -1deg))}50%{transform:rotate(calc(var(--amp) * 1deg))}}
@keyframes whale-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(calc(var(--amp) * -1px))}50%{transform:translateX(calc(var(--amp) * 1px))}75%{transform:translateX(calc(var(--amp) * -0.6px))}}
@keyframes whale-pop{0%{transform:scale(1)}40%{transform:scale(calc(1 + var(--amp)))}100%{transform:scale(1)}}
}@media(max-width:870px){.previews{flex-wrap:wrap;gap:24px}.page{padding:0 12px}.phone{max-width:calc(100vw - 32px)}.page-head{flex-wrap:wrap}.toolbar{justify-content:center}.page-head h1{font-size:20px}}
@keyframes spin{0%{transform:rotate(0deg)}100%{transform:rotate(360deg)}}
@keyframes pulse-breathe{0%,100%{opacity:.4}50%{opacity:1}}
.spinner{width:13px;height:13px;border:1.8px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .75s linear infinite;display:inline-block;flex-shrink:0}
.pulse-text{animation:pulse-breathe 1.5s ease-in-out infinite}
.dot.reconnecting{background:var(--warn)!important;animation:pulse-breathe 1.5s ease-in-out infinite}
.auth-badge{display:inline-flex;align-items:center;gap:6px;color:var(--accent);font-size:12px;font-weight:500}
.auth-badge .pulse-text{color:var(--accent)}
.card-notice{margin:16px 16px 0;padding:14px 16px;border:1px solid var(--border);border-radius:14px;background:var(--bgRow);display:flex;align-items:center;gap:12px;color:var(--textSecondary);font-size:13px;line-height:21px}
.card-notice .spinner{color:var(--accent);width:16px;height:16px}
.msg-wrap{display:flex;flex-direction:column;margin-bottom:16px}
.msg-wrap.user{align-items:flex-end}
.msg-wrap.assistant{align-items:flex-start}
.msg-wrap .message{margin-bottom:0}
.msg-time{font-size:11px;color:var(--textTertiary);margin-top:4px;padding:0 4px;line-height:14px}
.thinking-pill{display:flex;align-items:center;gap:8px;padding:6px 12px;border-radius:8px;background:var(--bgElevated);border:1px solid var(--border);font-size:12px;color:var(--textSecondary);font-weight:500;margin-bottom:8px}
.thinking-pill .chev{margin-left:auto;color:var(--textTertiary)}
${ATTACHMENT_CSS}
${ACTIVITY_CSS}
${CHAT_CSS}
${SESSION_CSS}
${GOAL_CSS}
${DEVICE_CONTROL_CSS}
.settings-options{margin:0 20px;padding:16px;border:1px solid var(--border);border-radius:16px;background:var(--bgRow)}.settings-options p{font-size:13px;margin:0 0 8px}.settings-options p:not(:first-child){margin-top:16px}.settings-segments{display:flex;gap:4px;padding:3px;background:var(--bgPill);border-radius:12px}.settings-segments button{min-height:40px;flex:1;min-width:0;border:0;border-radius:9px;background:transparent;font-size:12px;padding:6px}.settings-segments button[aria-pressed=true]{background:var(--bgSheet);font-weight:600}.settings-switch{border:0;background:transparent;display:flex;align-items:center;justify-content:space-between;gap:12px;text-align:left;width:100%;min-height:60px;padding:12px 0 0;font-size:13px}.settings-switch small{display:block;color:var(--textTertiary);margin-top:4px;font-size:11px}.sheet.app-screen{height:calc(100% - 32px);max-height:calc(100% - 32px);border-radius:0;border:0;padding-bottom:24px}.app-screen>.grabber{display:none}.app-screen>.sheet-head{position:sticky;top:0;background:var(--bgSheet);z-index:1;padding-top:16px}.assistant-body{padding:16px;overflow:auto;flex:1;min-height:0}.assistant-card{padding:16px;border:1px solid var(--border);border-radius:16px;margin-bottom:12px;background:var(--bgRow);display:flex;flex-direction:column;gap:8px}.assistant-card p{margin:0;color:var(--textTertiary);font-size:12px;line-height:20px}.assistant-card .form-field{margin:0;width:100%}.app-screen[aria-label="本机助手"]{display:flex;flex-direction:column;overflow:hidden}.assistant-compose{display:flex;gap:8px;padding:16px}.assistant-compose input{min-width:0;flex:1;border:1px solid var(--border);background:var(--bgRow);color:var(--text);border-radius:12px;padding:10px}.phone.reduced-rendering .whale img{animation:none}.phone[data-font-scale=large] .row-title,.phone[data-font-scale=large] .task-item,.phone[data-font-scale=large] .task-title{font-size:16px;line-height:24px}.phone[data-font-scale=small] .row-title,.phone[data-font-scale=small] .task-item{font-size:12px}

.palette-tabs{display:flex;gap:4px;padding:4px;margin:0 20px 12px;border-radius:16px;background:var(--bgRow)}.palette-tabs button{flex:1;min-width:0;min-height:44px;border:0;border-radius:12px;background:transparent;color:var(--textSecondary);display:flex;align-items:center;justify-content:center;gap:8px;font-size:13px}.palette-tabs button[aria-selected=true]{background:var(--bgSheet);color:var(--text);font-weight:600}.palette-count{font-size:11px;color:var(--textTertiary)}.palette-description{margin:0 20px 12px;color:var(--textSecondary);font-size:11px;line-height:20px}.palette-list{max-height:300px;overflow:auto;overscroll-behavior:contain}.palette-list .sheet-row{min-height:60px}.palette-list .row-title,.palette-list .row-sub{white-space:normal;overflow-wrap:anywhere}.palette-empty{padding:16px 20px;color:var(--textTertiary);font-size:13px;line-height:21px}.palette-empty[role=alert]{color:var(--danger)}.palette-loading{display:flex;align-items:center;gap:8px;padding:16px 20px;color:var(--textSecondary);font-size:13px}
.home-indicator{position:absolute;bottom:0;left:0;right:0;width:100%;height:16px;transform:none;border-radius:0;margin:0;background:var(--bg);z-index:12;display:grid;place-items:center}.home-indicator::after{content:"";display:block;width:132px;height:3px;background:var(--textTertiary);border-radius:2px}
.chat-title{min-width:0;display:flex;flex-direction:column;gap:2px;overflow:hidden}.chat-title .title-avatar{display:block;min-height:0;font-size:18px;line-height:24px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.chat-title-state{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--textTertiary);min-width:0;height:22px;white-space:nowrap}.chat-title-state>span:last-child{overflow:hidden;text-overflow:ellipsis}.appbar.is-chat{min-height:70px;grid-template-columns:24px minmax(0,1fr) auto;padding:8px 12px;gap:8px}.appbar.is-chat>.icon-btn{width:24px;min-height:44px}.appbar.is-chat>.context-chip{max-width:148px}.context-headline{font-size:11px}.config-row{display:flex;align-items:center;gap:2px;padding:0}.config-row button{width:auto;min-height:44px;font-size:12px;border:0;border-radius:0;background:transparent;display:flex;align-items:center;gap:5px;padding:4px 6px;min-width:0;max-width:none}.config-row .config-model{flex:1}.config-row .config-model span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.config-row .config-permission{flex:none;max-width:45%}.config-row .config-permission span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.permission-row{min-height:60px;align-items:flex-start;gap:12px}.permission-row .row-main{padding:2px 0}.permission-row .row-sub{white-space:normal;line-height:20px}.permission-glyph{display:grid;place-items:center;width:38px;height:38px;flex-shrink:0;border-radius:19px;border:1px solid var(--border);background:var(--bgRow)}.permission-row .row-title{font-size:16px}.permission-row .badge{margin-left:6px;font-size:10px}.sheet:has(.permission-row) .sheet-head h2{font-size:24px}.scroll{min-width:0;min-height:0}.conversation{min-width:0}
`;

// Serialized into each generated page. No external scripts, fonts or network calls.
function previewRuntime(data, createActivityPreview, createAttachmentPreview, createChatPreview, createSessionPreview, createDeviceControlPreview, createGoalPreview) {
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const paths = {
    "shield-check": '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
    "shield-edit": '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Z"/><path d="m9 14 5-5 2 2-5 5H9Z"/>',
    "shield-alert": '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Z"/><path d="M12 8v5m0 3h.01"/>',
    auto: '<path d="m13 2-8 12h6l-1 8 9-13h-7Z"/>',
    camera: '<path d="M4 7h4l2-3h4l2 3h4v13H4Z"/><circle cx="12" cy="13" r="4"/>',
    gallery: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1"/><path d="m3 17 6-6 4 4 3-3 5 5"/>',
    file: '<path d="M6 3h8l4 4v14H6Z"/><path d="M14 3v5h4M9 12h6m-6 4h6"/>',
    "circle-close": '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m-6 0 6-6"/>',
    menu: '<path d="M4 6h16M4 12h11M4 18h16"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    laptop: '<rect x="4" y="3" width="16" height="13" rx="2"/><path d="M2 20h20M8 16v4m8-4v4"/>',
    chevron: '<path d="m9 5 7 7-7 7"/>',
    back: '<path d="m15 5-7 7 7 7"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    arrow: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
    sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="var(--bg)"/><circle cx="16" cy="12" r="2" fill="var(--bg)"/><circle cx="10" cy="18" r="2" fill="var(--bg)"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
    slash: '<path d="m15 4-6 16"/>',
    edit: '<path d="m15 4 5 5-11 11H4v-5Z"/><path d="m13 6 5 5"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    tasks: '<circle cx="5" cy="7" r="2"/><circle cx="5" cy="17" r="2"/><path d="M11 7h9M11 17h9"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-2l2 2M4 17l2 2a7 7 0 0 0 12-2"/>',
    gear: '<path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/>',
    // The home list's session grip, archive filter and menu rows.
    grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
    archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    pin: '<path d="M9 3h6l-1 6 4 3v2H6v-2l4-3-1-6Z"/><path d="M12 14v7"/>',
    fork: '<path d="M12 3v7"/><path d="M12 10 6 15v6M12 10l6 5v6"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  };
  const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? paths.plus}</svg>`;

  // ── Brand marks ──────────────────────────────────────────────────────────
  // Drawn from the official geometry the app also ships, so the preview shows
  // the same whale, wordmark and HARNESS badge as the device.
  const brandLockup = (height = 17) => {
    const { viewBox, glyphs, markSlot, pill, badgeClip } = data.brand.lockup;
    // Glyph order matters: wordmark + whale, then the pill, then its contrast
    // glyphs clipped inside it — exactly how the product composes the lockup.
    const inkGlyphs = glyphs
      .filter((glyph) => glyph.tone === "ink")
      .map((glyph) =>
        glyph.mark === true
          ? `<path d="${glyph.d}" fill="currentColor" transform="translate(${markSlot.x} ${markSlot.y})"/>`
          : `<path d="${glyph.d}" fill="currentColor"/>`,
      )
      .join("");
    const badgeGlyphs = glyphs
      .filter((glyph) => glyph.tone === "inverted")
      .map((glyph) => `<path d="${glyph.d}" fill="var(--invert)"/>`)
      .join("");
    return `<svg width="${height * (viewBox.width / viewBox.height)}" height="${height}" viewBox="0 0 ${viewBox.width} ${viewBox.height}" fill="none" aria-hidden="true" style="color:var(--text)">${inkGlyphs}<rect x="${pill.x}" y="${pill.y}" width="${pill.width}" height="${pill.height}" rx="${pill.radius}" fill="currentColor"/><g clip-path="url(#preview-badge-clip)">${badgeGlyphs}</g><defs><clipPath id="preview-badge-clip"><rect x="${badgeClip.x}" y="${badgeClip.y}" width="${badgeClip.width}" height="${badgeClip.height}"/></clipPath></defs></svg>`;
  };
  /** Whale-maid avatar. `plain` is the bare character used as the app's mark. */
  const whaleAvatar = (state, size = 22, variant = "plain") => {
    const badge = state.badge === "bang" ? "!" : state.badge === "question" ? "?" : state.badge === "dots" ? "···" : "";
    const showBadge = variant === "disc" && badge !== "";
    // Both variants animate: the motion comes from the shared table, so the
    // plain top-bar character moves exactly as it does on the device.
    const m = state.motion;
    return `<span class="whale ${variant} motion-${m.kind}" data-mood="${
      state.mood
    }" style="--mood:${state.accent};--amp:${m.amplitude};--dur:${m.period}ms;width:${size}px;height:${size}px"><img src="${
      data.assets["whale-maid"]
    }" alt="" width="${size}" height="${size}">${showBadge ? `<i>${badge}</i>` : ""}</span>`;
  };
  /** Reply signature: avatar + product name + live state, as on the device. */
  const replySignature = (state) =>
    `<div class="reply-sig">${whaleAvatar(state, 20, "disc")}<b>DeepSeek Harness</b><span style="color:${state.accent}">${escapeHtml(state.label)}</span></div>`;
  const button = (label, action, type = "") => `<button type="button" class="small-btn ${type}" data-action="${action}">${escapeHtml(label)}</button>`;
  const iconButton = (name, label, action, extra = "") => `<button type="button" class="icon-btn ${extra}" aria-label="${label}" data-action="${action}">${icon(name)}</button>`;
  // `archived` is explicit on every sample: the bridge only omits it for hosts
  // without archive support, while these samples all come from the same host.
  const samples = [
    { id: "ui", title: "重构移动端 UI 布局", time: "刚刚", date: "今天", host: "NOMIT", workspaceId: "ws-app", presetId: "default", running: true, pinned: true, archived: false, cwd: "…/dsh-mobie-control" },
    { id: "pair", title: "修复配对二维码解析", time: "12 分钟前", date: "今天", host: "NOMIT", workspaceId: "ws-app", presetId: "review", running: false, archived: false, cwd: "…/dsh-mobie-control" },
    { id: "tools", title: "整理开发工具脚本", time: "38 分钟前", date: "今天", host: "NOMIT", workspaceId: "ws-tools", presetId: "default", running: false, archived: false, cwd: "…/tools" },
    { id: "legacy", title: "归档：旧版登录流程", time: "周一 09:12", date: "周一", host: "NOMIT", workspaceId: "ws-app", presetId: "default", running: false, archived: true, cwd: "…/dsh-mobie-control" },
    { id: "docs", title: "整理项目文档", time: "昨天 18:42", date: "昨天", host: "DAISY", workspaceId: "ws-docs", presetId: "plan", running: false, archived: false, cwd: "…/workspace/docs" },
  ];
  const activity = createActivityPreview({ escapeHtml, icon, button });
  const attachments = createAttachmentPreview({ escapeHtml, icon, isBusy: s => Boolean(s.route) && session.stateFor(s).busy });
  const chat = createChatPreview({ escapeHtml, icon, fixtures: data.chatFixtures });
  const session = createSessionPreview({ escapeHtml, icon, render, notify });
  const goals = createGoalPreview({ escapeHtml, icon, render, notify });
  const deviceControl = createDeviceControlPreview({ escapeHtml, icon, button });
  const phones = new Map();
  let currentState = data.state;
  let currentTheme = data.theme;
  function fresh(mode) {
    return { mode, state: currentState, currentHost: "NOMIT", scope: "NOMIT", search: false, query: "", route: currentState === "connected" ? data.route ?? null : null, overlay: data.overlay ?? null, pending: true, draft: "", messages: [], toast: "", toastTimer: null,
      palettePreview: { category: "commands", query: "", case: "ready", pending: null, args: "" },
      sessions: samples.map((item) => ({ ...item })),
      workspaces: [
        { id: "ws-app", host: "NOMIT", title: "DSH Mobile", path: "D:\\dev\\agent_dev\\dsh-mobie-control" },
        { id: "ws-tools", host: "NOMIT", title: "开发工具", path: "D:\\dev\\agent_dev\\tools" },
        { id: "ws-docs", host: "DAISY", title: "文档", path: "/home/daisy/workspace/docs" },
      ], currentWorkspaceId: "ws-app", modelId: "codex", effort: "high", newPresetId: null,
      archivedFilter: "hide", collapsedGroups: {}, menuSessionId: null, draggingSessionId: null, dragOffset: 0,
      attachments: attachments.fresh(currentState === "connected" ? data.scenario : {}), activity: activity.fresh(), chat: chat.fresh(), pendingModelId: null, configurations: {},
      permissionId: "workspace-write", pendingPermissionId: null, selectionQuery: "", metricsExpanded: false, newWorkspaceId: null, phoneId: mode,
      session: session.fresh(data.scenario), goalPreview: goals.fresh(data.scenario), deviceControl: deviceControl.fresh(), fontScale: "standard", reduceRendering: false, followSystem: false,
    };
  }
  function sheetRow(title, note, action, selected = false, iconName = "", disabled = false) {
    return `<button type="button" class="sheet-row ${selected ? "selected" : ""}" data-action="${action}"${disabled ? ' disabled aria-disabled="true"' : ""}${selected ? ' aria-current="true"' : ""}>${iconName ? icon(iconName, 18) : ""}<span class="row-main"><span class="row-title">${escapeHtml(title)}</span>${note ? `<span class="row-sub">${escapeHtml(note)}</span>` : ""}</span>${selected ? icon("check", 16) : ""}</button>`;
  }
  const paletteCommands = [
    { name: "compact", description: "压缩会话上下文" },
    { name: "plan", description: "切换计划模式" },
    { name: "rename", description: "重命名当前会话", hint: "输入新的会话标题" },
    { name: "status", description: "查看当前会话状态" },
    { name: "model", description: "切换当前模型", hint: "模型名称" },
    { name: "help", description: "查看命令帮助" },
    { name: "review", description: "评审当前改动" },
    { name: "attach", description: "发送附件命令", attachments: true },
  ];
  const paletteSkills = [
    { name: "design", description: "编写功能设计方案" },
    { name: "review-code", description: "检查代码质量与回归风险" },
    { name: "debug", description: "定位错误与分析日志" },
    { name: "docs", description: "整理项目文档", modelInvocable: false },
    { name: "compact", description: "压缩资料摘要", commandConflict: true },
    ...Array.from({ length: 7 }, (_, index) => ({ name: `workflow-${index + 1}`, description: `开发协作技能示例 ${index + 1}` })),
  ];
  function paletteContent(s) {
    const p = s.palettePreview;
    if (p.pending) return `<p class="palette-description">${escapeHtml(p.pending.hint)}</p><input class="selection-search" aria-label="命令 /${escapeHtml(p.pending.name)} 的参数" placeholder="${escapeHtml(p.pending.hint)}" value="${escapeHtml(p.args)}" data-palette-args><div class="form-actions">${button("执行", "palette-run", "primary")}${button("返回", "palette-back")}</div>`;
    const loading = p.case === "loading";
    const itemsFor = category => p.case === `${category}-empty` || p.case === `${category}-error` || p.case === `${category}-unavailable` ? [] : category === "commands" ? paletteCommands : paletteSkills;
    const labels = { commands: "命令", skills: "技能" };
    const items = itemsFor(p.category);
    const filtered = items.filter(item => `${item.name} ${item.description}`.toLowerCase().includes(p.query.trim().toLowerCase()));
    const label = labels[p.category];
    const error = p.case === `${p.category}-error` ? `${label}加载失败：模拟连接超时` : p.case === `${p.category}-unavailable` ? `这台电脑不支持${label}` : null;
    return `<div class="palette-tabs" role="tablist" aria-label="命令与技能分类">${Object.entries(labels).map(([category, title]) => `<button type="button" role="tab" aria-label="${title}" aria-selected="${p.category === category}" data-action="palette-tab:${category}"><span>${title}</span>${loading ? "" : `<span class="palette-count">${itemsFor(category).length}</span>`}</button>`).join("")}</div><input type="search" class="selection-search" aria-label="筛选${label}" placeholder="筛选${label}" value="${escapeHtml(p.query)}" data-palette-search><p class="palette-description">${p.category === "commands" ? "直接执行当前会话操作" : "插入输入框，发送后调用"}</p><div class="palette-list" role="tabpanel" aria-label="${label}">${loading ? `<div class="palette-loading" role="status"><span class="spinner" aria-hidden="true"></span>正在加载${label}…</div>` : error ? `<div class="palette-empty" role="alert">${error}</div>` : filtered.length === 0 ? `<div class="palette-empty">没有匹配的${label}</div>` : filtered.map(item => sheetRow(`/${item.name}`, [item.description, item.attachments ? "暂不支持带附件" : item.commandConflict ? "与同名命令冲突" : item.modelInvocable === false ? "仅手动调用" : item.hint].filter(Boolean).join(" · "), `palette-select:${item.name}`, false, "", item.attachments === true || item.commandConflict === true)).join("")}</div>`;
  }
  const modelOptions = [
    { id: "codex", label: "openai / gpt-5.3-codex", description: "模拟模型 · 代码与工具任务", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "general", label: "openai / gpt-5.4", description: "模拟模型 · 通用任务", efforts: ["low", "medium", "high"] },
    { id: "sonnet", label: "anthropic / claude-sonnet-4.6", description: "模拟模型 · 推理力度由模型支持情况决定", efforts: ["medium", "high"] },
  ];
  const presetOptions = [
    { id: "default", label: "默认预设", description: "模拟预设 · 通用开发助手" },
    { id: "review", label: "代码评审", description: "模拟预设 · 关注代码质量与回归" },
    { id: "plan", label: "方案分析", description: "模拟预设 · 先分析目标与执行步骤" },
  ];
  const permissionOptions = data.permissionRows;
  function configuration(s) {
    const isNew = !s.route || s.route === "new";
    const key = `${s.currentHost}:${isNew ? "new" : s.route}`;
    return s.configurations[key] ??= isNew ? { modelId: null, effort: null, permissionId: null } : { modelId: "codex", effort: "high", permissionId: "workspace-write" };
  }
  const modelFor = (s) => modelOptions.find((option) => option.id === configuration(s).modelId) ?? { label: "电脑默认", efforts: [] };
  const permissionFor = (s) => permissionOptions.find((option) => option.id === configuration(s).permissionId) ?? { label: "电脑默认" };
  /**
   * Archive-visibility modes, mirroring `ARCHIVED_FILTER_OPTIONS` in
   * apps/mobile/src/ui/codex/session-organization.ts. `hide` is the default.
   */
  const archivedFilterOptions = [
    { mode: "hide", label: "隐藏已归档", note: "默认：归档会话不出现在列表里" },
    { mode: "show", label: "全部对话（显示已归档）", note: "归档会话一并显示，并标注「已归档」" },
    { mode: "only", label: "仅显示已归档", note: "只看归档会话；可以在此取消归档" },
  ];
  const archivedFilterLabel = (mode) => archivedFilterOptions.find((option) => option.mode === mode)?.label ?? "隐藏已归档";
  /**
   * Whether a row is visible under one archive mode. Mirrors the bridge rule in
   * handoff §1.2: `hide` drops archived rows, `show` keeps everything, `only`
   * keeps archived rows alone. A host that never sets the flag only ever has
   * non-archived rows, so those stay visible in `hide` and `show`.
   */
  const archivedVisible = (mode, archived) =>
    mode === "show" ? true : mode === "only" ? archived === true : archived !== true;
  const hostWorkspaces = (s) => s.workspaces.filter((workspace) => workspace.host === s.currentHost);
  /** Sessions of one API host, in sample order. */
  const hostSessions = (s, host = s.currentHost) => s.sessions.filter((session) => session.host === host);
  /** The Ungrouped bucket: sessions the host registry does not account for. */
  const isUngrouped = (s, session) => !hostWorkspaces(s).some((workspace) => workspace.id === session.workspaceId);
  /**
   * Workspaces of the current host in registry order, with Ungrouped last.
   *
   * Datasets stay on `data-group` so the drag handler can address one container.
   */
  function hostGroups(s) {
    const groups = hostWorkspaces(s).map((workspace) => ({ id: workspace.id, title: workspace.title, path: workspace.path }));
    if (hostSessions(s).some((session) => isUngrouped(s, session))) groups.push({ id: "ungrouped", title: "未分组", path: "" });
    return groups;
  }
  const groupSessions = (s, groupId) => hostSessions(s).filter((session) =>
    groupId === "ungrouped" ? isUngrouped(s, session) : session.workspaceId === groupId);
  const sessionFor = (s) => s.sessions.find((session) => session.id === s.route);
  const workspaceName = (s, id) => s.workspaces.find((workspace) => workspace.id === id)?.title ?? "未分组";
  const currentWorkspace = (s) => s.currentWorkspaceId === "ungrouped" ? null : hostWorkspaces(s).find((workspace) => workspace.id === s.currentWorkspaceId)?.id ?? hostWorkspaces(s)[0]?.id ?? null;
  const currentWorkspaceLabel = (s) => workspaceName(s, currentWorkspace(s));
  const mockPresetPreferences = new Map();
  const presetPreferenceKey = (s) => `dsh-preview-new-preset:${s.phoneId}:${s.currentHost}`;
  function preferredPreset(s) {
    const key = presetPreferenceKey(s);
    let stored = mockPresetPreferences.get(key);
    if (stored === undefined) {
      try { stored = localStorage.getItem(key) ?? "desktop"; } catch { stored = "desktop"; }
    }
    return stored === "desktop" || presetOptions.some((option) => option.id === stored) ? stored : "desktop";
  }
  const desktopPreset = (s) => s.currentHost === "DAISY" ? "plan" : "default";
  const newSessionPreset = (s) => preferredPreset(s) === "desktop" ? desktopPreset(s) : preferredPreset(s);
  const presetLabel = (id) => presetOptions.find((option) => option.id === id)?.label ?? "—";
  const sessionPreset = (s) => s.route === "new" ? s.newPresetId : sessionFor(s)?.presetId;
  function choosePresetPreference(s, id) {
    if (id !== "desktop" && !presetOptions.some((option) => option.id === id)) return false;
    mockPresetPreferences.set(presetPreferenceKey(s), id);
    try { localStorage.setItem(presetPreferenceKey(s), id); } catch { /* Static file storage can be unavailable; retain the in-page preference. */ }
    return true;
  }
  const effortLabels = { low: "低", medium: "中", high: "高", xhigh: "极高" };
  const matchesSelection = (s, label, description = "") => `${label} ${description}`.toLowerCase().includes(s.selectionQuery.trim().toLowerCase());
  const selectionSearch = (s, label) => `<input class="selection-search" type="search" aria-label="${label}" placeholder="${label}" value="${escapeHtml(s.selectionQuery)}" data-selection-search>`;
  function configPills(s) {
    return `<nav class="config-row" aria-label="会话配置"><button type="button" class="config-model" data-action="models" aria-label="选择模型：${escapeHtml(modelFor(s).label)}${configuration(s).effort ? ` · ${escapeHtml(configuration(s).effort)}` : ""}" title="${escapeHtml(modelFor(s).label)}"><span>${escapeHtml(modelFor(s).label.split(" / ").at(-1))}</span>${icon("down", 10)}</button><button type="button" class="config-permission" data-action="permissions" aria-label="选择权限：${escapeHtml(permissionFor(s).label)}">${icon(permissionFor(s).glyph ?? "shield-check", 15)}<span>${escapeHtml(permissionFor(s).label)}</span>${icon("down", 10)}</button></nav>`;
  }
  /**
   * Chat title-bar context control: a ring gauge plus a two-line reading.
   * Mirrors SessionContextChip (apps/mobile/src/ui/codex/SessionInfo.tsx).
   */
  function contextChip(s) {
    const populated = s.route !== "new" || s.messages.length > 0;
    const percent = populated ? 37 : null;
    const headline = populated ? "4 轮 12 步 · 38.2 tok/s" : "步 —";
    const radius = 5.5;
    const circumference = 2 * Math.PI * radius;
    const dash = percent === null ? 0 : circumference * percent / 100;
    const ring = `<svg class="context-ring" viewBox="0 0 14 14" width="17" height="17" aria-hidden="true"><circle class="track" cx="7" cy="7" r="${radius}"></circle>${percent === null ? "" : `<circle class="fill" cx="7" cy="7" r="${radius}" stroke-dasharray="${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}"></circle>`}</svg>`;
    return `<button type="button" class="context-chip" data-action="metrics" aria-expanded="${s.metricsExpanded}" aria-label="模拟会话信息，${escapeHtml(headline)}，${percent === null ? "上下文占用未知" : `上下文已用 ${percent}%`}，点击查看详情">${ring}<span class="context-readings"><span class="context-headline">${escapeHtml(headline)}</span><span class="context-percent${percent === null ? " is-unknown" : ""}">${percent === null ? "—" : `${percent}%`}</span></span></button>`;
  }
  /**
   * Session info sheet opened by the chip: authoritative occupancy header plus
   * the heuristic composition, then the whole-session rows.
   * Mirrors SessionInfoSheet (same file as the chip).
   */
  function metricPanel(s) {
    if (!s.metricsExpanded) return "";
    const populated = s.route !== "new" || s.messages.length > 0;
    const values = populated ? { turns: "4", steps: "12", rate: "38.2", cache: "83.7%", context: "47,000", limit: "128,000", input: "56,320", output: "6,420", cached: "47,140" } : { turns: "—", steps: "—", rate: "—", cache: "—", context: "—", limit: "—", input: "—", output: "—", cached: "—" };
    const rows = [["Agent 预设", presetLabel(sessionPreset(s))], ["工作区", workspaceName(s, s.route === "new" ? s.newWorkspaceId : sessionFor(s)?.workspaceId)], ["轮数", values.turns], ["步数", values.steps], ["生成速度", `${values.rate} tok/s`], ["缓存命中率", values.cache], ["输入 Token", values.input], ["输出 Token", values.output], ["缓存 Token", values.cached]];
    const breakdown = populated ? [["系统提示词", "~2.2K", "sys"], ["工具定义", "~153K", "tools"], ["对话消息", "~74.2K", "msgs"]] : [];
    return `<div class="overlay"><button class="scrim" aria-label="关闭会话信息" data-action="close"></button><section class="sheet" role="dialog" aria-modal="true" aria-label="模拟会话信息"><div class="grabber"></div><div class="sheet-head"><h2>会话信息</h2>${iconButton("close", "关闭会话信息", "close")}</div><div class="context-panel"><div class="context-figures"><span class="context-figure-label">上下文已用 <b>${populated ? "37%" : "—"}</b></span><span class="context-figure-value">${populated ? "~47K / 128K" : "— / —"}</span></div><div class="context-track wide" aria-hidden="true">${populated ? '<i style="width:11%"></i><i style="width:19%"></i><i style="width:7%" class="mid"></i>' : ""}</div>${breakdown.length === 0 ? '<p class="sheet-copy">这台电脑未提供上下文的组成估算；占用比例仍来自电脑上报的实际用量。</p>' : `<div class="context-legend">${breakdown.map(([label, value, kind]) => `<div class="context-legend-row"><i class="${kind}"></i><span>${label}</span><b>${value}</b></div>`).join("")}</div>`}<div class="metric-lines">${rows.map(([label, value]) => `<div class="metric-line"><span>${label}</span><span>${escapeHtml(value)}</span></div>`).join("")}</div><p class="context-note">模拟快照；命中率为已提供字段，未按 Token 数量推算。组成估算为启发式，与占用总数不相等属正常。</p>${button("重命名会话", "rename")}</div></section></div>`;
  }
  function overlayContent(s) {
    if (s.overlay === "goal") return goals.overlay(s);
    if (s.overlay === "session-queue") return session.overlay(s);
    if (s.overlay === "device-control") return deviceControl.overlay(s);
    if (s.overlay === "local-assistant") return localAssistant(s);
    if (s.overlay === "metrics") return metricPanel(s);
    if (s.overlay === "chat-tool") return chat.overlay(s);
    if (s.overlay === "activity" && s.route) return activity.overlay(s);
    const hostRows = ["NOMIT", "DAISY"].map((host) => sheetRow(host, s.state === "connected" ? "模拟设备 · 点击切换" : "未连接 · 点击模拟连接", `host:${host}`, s.scope === host, "laptop")).join("");
    if (s.overlay === "menu") return `<div class="overlay drawer-overlay"><button class="scrim" aria-label="关闭菜单" data-action="close"></button><aside class="drawer" role="dialog" aria-modal="true" aria-label="DSH 菜单"><div class="drawer-brand">${brandLockup(17)}<h2>DSH 控制台</h2><p>DeepSeek Harness 远程控制</p>${iconButton("close", "关闭菜单", "close")}</div><div class="drawer-label">已配对电脑</div>${s.state === "empty" ? '<p class="sheet-copy">尚未添加电脑</p>' : hostRows}${sheetRow("添加电脑", "扫码或手动配对", "pair", false, "plus")}<div class="drawer-label">控制</div>${sheetRow("审批与提问中心", s.pending ? "1 个模拟待处理项" : "暂无待处理项", "pending")}${sheetRow("本机助手", "离线技能与云端模型", "local-assistant", false, "info")}${sheetRow("设置", "主题与设备设置预览", "settings", false, "gear")}${sheetRow("刷新全部状态", "", "refresh-all", false, "refresh")}${s.state === "connected" ? sheetRow("断开当前电脑", "", "disconnect") : ""}<div class="drawer-footer">DSH Mobile · 交互预览<br>所有设备与操作均为模拟数据。</div></aside></div>`;
    let title = "快速操作";
    let body = "";
    switch (s.overlay) {
      case "workspaces":
        title = "当前工作区";
        body = '<p class="sheet-copy">选择用于当前电脑会话列表和新会话的工作区。不会迁移已有会话。</p>' + selectionSearch(s, "搜索工作区") + hostWorkspaces(s).filter((workspace) => matchesSelection(s, workspace.title, workspace.path)).map((workspace) => sheetRow(workspace.title, workspace.path, `workspace-select:${workspace.id}`, currentWorkspace(s) === workspace.id)).join("") + sheetRow("未分组", "查看和新建未关联工作区的会话", "workspace-select:ungrouped", currentWorkspace(s) === null);
        break;
      case "models":
        title = "选择模型";
        body = selectionSearch(s, "搜索模型或提供商") + (!s.route || s.route === "new" ? sheetRow("跟随电脑默认", "不覆盖电脑端配置", "model-select:default", configuration(s).modelId === null) : "") + modelOptions.filter((option) => matchesSelection(s, option.label, option.description)).map((option) => sheetRow(option.label, `${option.description} · ${configuration(s).modelId === option.id ? configuration(s).effort ?? "模型默认" : "模型默认"} ›`, `model-select:${option.id}`, configuration(s).modelId === option.id)).join("");
        break;
      case "reasoning": {
        const model = modelOptions.find((option) => option.id === s.pendingModelId);
        if (!model) return "";
        title = `${model.label} · 思考强度`;
        body = sheetRow("模型默认", "使用电脑端为该模型配置的默认强度", "effort-select:default", configuration(s).modelId === model.id && configuration(s).effort === null) + model.efforts.map((effort) => sheetRow(effort, "", `effort-select:${effort}`, configuration(s).modelId === model.id && configuration(s).effort === effort)).join("") + button("返回模型列表", "models");
        break;
      }
      case "new-presets":
        title = "新会话 Agent 预设";
        body = `<p class="sheet-copy">仅用于此手机在 ${escapeHtml(s.currentHost)} 上接下来新建的会话。已有会话的 Agent 预设保持不变。</p>` + selectionSearch(s, "搜索 Agent 预设") + sheetRow("跟随电脑默认", `当前默认：${presetLabel(desktopPreset(s))}`, "new-preset-select:desktop", preferredPreset(s) === "desktop") + presetOptions.filter((option) => matchesSelection(s, option.label, option.description)).map((option) => sheetRow(option.label, option.description, `new-preset-select:${option.id}`, preferredPreset(s) === option.id)).join("");
        break;
      case "permissions":
        title = "权限";
        body = '<p class="sheet-copy">每一档决定电脑上的文件访问范围与需要你确认的方式。</p>' + (!s.route || s.route === "new" ? sheetRow("跟随电脑默认", "不在手机上覆盖权限，使用电脑端为新会话配置的默认权限", "permission-default", configuration(s).permissionId === null, "info") : "") + permissionOptions.map((option) => `<button type="button" class="sheet-row permission-row" data-action="permission-request:${option.id}"${configuration(s).permissionId === option.id ? ' aria-current="true"' : ""}><span class="permission-glyph">${icon(option.glyph, 18)}</span><span class="row-main"><span class="row-title">${escapeHtml(option.label)}${option.badge ? `<span class="badge">${escapeHtml(option.badge)}</span>` : ""}</span><span class="row-sub">${escapeHtml(option.description)}</span></span>${configuration(s).permissionId === option.id ? icon("check", 18) : ""}</button>`).join("");
        break;
      case "filter":
        title = "筛选会话";
        body = '<p class="sheet-copy">归档只影响手机列表是否显示；会话本身仍保留在电脑上。</p>' + archivedFilterOptions.map((option) => sheetRow(option.label, option.mode === s.archivedFilter ? `当前选择 · ${option.note}` : option.note, `archived-filter:${option.mode}`, s.archivedFilter === option.mode)).join("");
        break;
      case "session-menu": {
        const target = s.sessions.find((session) => session.id === s.menuSessionId);
        if (!target) return "";
        title = target.title;
        body = '<p class="sheet-copy">排序、归档与分叉都在电脑端生效。此预览不会发送真实请求。</p>' + sheetRow(target.pinned ? "取消置顶" : "置顶会话", target.pinned ? "从置顶集合移回常规顺序" : "置于列表顶部，可再次取消", "menu-pin", false, "pin") + sheetRow("重命名", "只改手机上看到的标题", "menu-rename", false, "grip") + sheetRow("分叉会话", "从当前进度复制出一个可继续的新会话", "menu-fork", false, "fork") + sheetRow(target.archived ? "取消归档" : "归档会话", target.archived ? "重新出现在已有列表里" : target.running ? "运行中：会先停止当前回合与后台任务" : "从常规列表移入归档", "menu-archive", false, "archive");
        break;
      }
      case "permission-confirm": {
        const permission = permissionOptions.find((option) => option.id === s.pendingPermissionId);
        if (!permission) { s.overlay = "permissions"; return overlayContent(s); }
        const confirmation = data.permissionConfirmations[permission.id];
        title = confirmation.title;
        body = `<div class="confirm-box"><b>${escapeHtml(permission.label)}</b><p>${escapeHtml(confirmation.message)}</p><p>仅修改当前模拟配置。</p><div class="form-actions">${button(confirmation.confirmLabel, "permission-confirm", "primary")}${button("取消", "permissions")}</div></div>`;
        break;
      }
      case "quick":
        body = sheetRow("新建会话", `在「${currentWorkspaceLabel(s)}」开始新的模拟会话`, "new", false, "plus") + sheetRow("扫码添加电脑", "展示配对说明", "pair", false, "laptop") + sheetRow("手动输入配对", "展示配对说明", "pair") + sheetRow("电脑设置与管理", "查看模拟连接信息", "host-settings", false, "gear");
        break;
      case "send-mode":
        title = "发送模式";
        body = `<p class="sheet-copy">在下一个执行边界优先处理这条消息。</p><div class="form-actions">${button("排队发送", "send-queue", "primary")}${button("立即发送", "send-steer")}</div>`;
        break;
      case "command-picker":
        title = s.palettePreview.pending ? `/${s.palettePreview.pending.name}` : "命令与技能";
        body = paletteContent(s);
        break;
      case "commands":
        title = "快捷控制";
        body = sheetRow("停止当前回合", "紧急打断 Agent 正在执行的任务", "stop") + sheetRow("新建会话", "在当前工作区新建", "new", false, "plus") + sheetRow("刷新会话与待处理项", "重新读取当前电脑状态", "refresh-all", false, "refresh") + sheetRow("查看连接状态", s.state === "connected" ? "已连接" : "未连接", "connection-state", false, "info");
        break;
      case "pair":
        title = "添加电脑";
        body = '<p class="sheet-copy">在电脑端打开 DSH Mobile bridge，生成配对二维码，再用手机扫描。</p><div class="pair-placeholder">二维码扫描 / 手动输入配对入口<br>此处为交互示意，不会访问相机或真实配对。</div>' + sheetRow("返回控制页", "切换到未连接的模拟设备", "demo-pair", false, "laptop");
        break;
      case "pending":
        title = "审批与提问中心";
        body = s.pending ? pendingCard() : '<p class="sheet-copy">本次预览中的模拟审批已处理。</p>';
        break;
      case "host-settings":
        title = "已配对电脑";
        body = '<p class="sheet-copy">2 台电脑 · 点击查看连接信息</p>' + ["NOMIT", "DAISY"].map(host => sheetRow(host, host === s.currentHost ? s.state === "connected" ? "当前 · 已连接" : "当前 · 未连接" : "离线 · 仍可管理", `host-detail:${host}`, host === s.currentHost, "laptop")).join("") + sheetRow("添加新电脑", "扫码配对", "pair", false, "plus");
        break;
      case "host-detail":
        title = s.hostDetail ?? s.currentHost;
        body = `<div class="drawer-label">连接信息</div>` + sheetRow("当前状态", s.hostDetail === s.currentHost && s.state === "connected" ? "已连接" : "未连接", "connection-state", false, "laptop") + sheetRow("连接此电脑", "此预览只切换模拟连接", `host-connect:${s.hostDetail ?? s.currentHost}`, false, "laptop") + sheetRow("手机能力与授权", "按此电脑来源管理手机访问", "phone-control", false, "shield-check") + sheetRow("返回已配对电脑", "", "host-settings", false, "back");
        break;
      case "settings":
        title = "设置";
        body = `<div class="drawer-label">电脑与连接</div>` + sheetRow("电脑设置与管理", `2 台电脑 · 当前：${s.currentHost} · ${s.state === "connected" ? "已连接" : "未连接"}`, "host-settings", false, "laptop") + sheetRow("手机能力与授权", "", "phone-control", false, "shield-check") + '<div class="drawer-label">新会话</div>' + sheetRow("新会话 Agent 预设", s.state !== "connected" ? "连接电脑后设置" : preferredPreset(s) === "desktop" ? `跟随电脑默认 · ${presetLabel(desktopPreset(s))}` : presetLabel(preferredPreset(s)), "new-presets", false, "", s.state !== "connected") + '<div class="drawer-label">外观与显示</div><div class="settings-options"><p>深色模式</p><div class="settings-segments">' + [["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]].map(([id, label]) => `<button type="button" aria-pressed="${id === "system" ? s.followSystem : !s.followSystem && s.mode === id}" data-action="${id === "system" ? "theme-system" : `theme:${id}`}">${label}</button>`).join("") + '</div><p>字号大小</p><div class="settings-segments">' + [["small", "小"], ["standard", "标准"], ["large", "大"]].map(([id, label]) => `<button type="button" aria-pressed="${s.fontScale === id}" data-action="font-scale:${id}">${label}</button>`).join("") + `</div><button type="button" class="settings-switch" data-action="reduce-rendering" role="switch" aria-checked="${s.reduceRendering}"><span>简化渲染<small>减少阴影与图层效果</small></span><span>${s.reduceRendering ? "开" : "关"}</span></button></div><div class="drawer-label">关于</div><p class="sheet-copy">Cetus v${escapeHtml(data.appVersion)}<br>DeepSeek Harness 原生移动端控制台</p>`;
        break;
      default:
        return "";
    }
    return `<div class="overlay"><button class="scrim" aria-label="关闭弹层" data-action="close"></button><section class="sheet${["settings", "host-settings", "host-detail"].includes(s.overlay) ? " app-screen" : ""}" role="dialog" aria-modal="true" aria-label="${title}"><div class="grabber"></div><div class="sheet-head"><h2>${title}</h2>${iconButton("close", "关闭弹层", "close")}</div>${body}</section></div>`;
  }
  function localAssistant(s) {
    const source = s.assistantSource ?? "account";
    return `<div class="overlay"><section class="sheet app-screen" role="dialog" aria-modal="true" aria-label="本机助手"><div class="sheet-head"><button type="button" class="icon-btn" data-action="close" aria-label="返回">${icon("back")}</button><h2>本机助手</h2><button type="button" class="icon-btn" data-action="assistant-settings" aria-label="模型设置">${icon("gear")}</button></div><div class="assistant-body"><div class="assistant-card"><b>离线技能随时可用</b><p>手机操作由手机能力与授权统一管理。范围内全自动；云端理解会发送当前对话与必要工具结果。</p>${button("手机能力与授权", "phone-control")}${button("前往 DeepSeek 官网登录", "assistant-login")}</div>${s.assistantSettings ? `<div class="assistant-card"><b>模型设置</b><div class="settings-segments">${[["account", "账号登录"], ["deepseek", "API 密钥"], ["custom", "自定义"]].map(([id, label]) => `<button type="button" data-action="assistant-source:${id}" aria-pressed="${source === id}">${label}</button>`).join("")}</div><p>${source === "account" ? "在官方页面登录后授权返回 App（实验性兼容接入）。" : "服务与密钥保存在本机；本预览不采集或保存凭据。"}</p>${source !== "account" ? '<input class="form-field" aria-label="示例模型 ID" value="deepseek-flash" readonly><input class="form-field" aria-label="API Key 预览占位" placeholder="此预览不输入真实凭据" disabled>' : ""}${button(source === "account" ? "前往 DeepSeek 官网登录" : "保存", "assistant-login", "primary")}</div>` : ""}<p class="sheet-copy">本机助手页面示意；无需连接电脑，不发起真实模型请求。</p></div><div class="assistant-compose"><input aria-label="本机助手消息" placeholder="例如：明天下午3点提醒我开会" disabled><button type="button" class="small-btn primary" disabled>发送</button></div></section></div>`;
  }
  function pendingCard() {
    return `<div class="pending"><div class="pending-head"><span>审批 · 需要确认</span><span>刚刚</span></div><b>运行项目构建</b><code>pnpm build</code><div class="actions">${button("拒绝", "reject")}${button("允许一次", "approve", "primary")}</div></div>`;
  }
  /**
   * Home list: workspace-grouped session cards with a per-group switcher and a
   * trailing archive filter control. Mirrors `CodexControlScreen` +
   * `SessionRow.tsx` (handoff §4.2–§4.4).
   */
  function homeContent(s) {
    if (s.state === "empty") return `<p class="intro">连接到你的电脑，以加载最近的会话并远程控制 Agent。</p><div class="empty">${icon("laptop", 34)}<b>尚未配对电脑</b><p>在电脑上打开 DSH Mobile bridge，生成二维码后用手机扫描即可配对。</p>${button("扫码添加电脑", "pair", "primary")}</div>`;
    if (s.state === "offline" || s.state === "handshaking") {
      const authenticating = s.state === "handshaking";
      return `<p class="intro">连接到你的电脑，以加载最近的对话串。</p><div class="card-notice">${authenticating ? '<i class="spinner"></i>' : icon("laptop", 18)}<div class="row-main"><b>${authenticating ? "正在认证" : "尚未连接电脑"}</b><span class="row-sub">${escapeHtml(s.currentHost)} · ${authenticating ? "正在确认绑定与连接状态…" : "点击连接以加载会话"}</span></div>${authenticating ? "" : button("连接电脑", `host:${s.currentHost}`, "primary")}</div>`;
    }
    const query = s.query.toLowerCase();
    const searching = query.length > 0;
    const visibleOf = (group) => groupSessions(s, group.id)
      .filter((session) => archivedVisible(s.archivedFilter, session.archived))
      .filter((session) => `${session.title} ${session.cwd}`.toLowerCase().includes(query));
    // Search results keep the host's relevance order, so they are never regrouped.
    const groups = searching ? [{ id: "search", title: "搜索结果", path: "" }] : hostGroups(s);
    const groupMembers = (group) => searching
      ? s.sessions.filter((session) => session.host === s.currentHost
        && archivedVisible(s.archivedFilter, session.archived)
        && `${session.title} ${session.cwd}`.toLowerCase().includes(query))
      : visibleOf(group);
    let count = 0;
    const sections = groups.map((group) => {
      const visible = groupMembers(group);
      count += visible.length;
      const collapsed = !searching && s.collapsedGroups[group.id] === true;
      const rows = visible.map((session) => sessionRow(s, session)).join("");
      const empty = `<div class="no-results">这个工作区没有匹配的会话。</div>`;
      const pathLabel = group.path ? `…/${group.path.split(/[\\/]/).filter(Boolean).slice(-2).join("/")}` : "";
      return `<div class="group" data-group="${group.id}" data-order="${visible.map((session) => session.id).join(",")}">${groupHeader(group, visible.length, pathLabel, collapsed)}${collapsed ? "" : (rows || empty)}</div>`;
    }).join("");
    const filterControl = `<button type="button" class="icon-btn filter-btn ${s.archivedFilter === "hide" ? "" : "is-active"}" aria-label="筛选会话，当前 ${escapeHtml(archivedFilterLabel(s.archivedFilter))}" aria-pressed="${s.archivedFilter !== "hide"}" data-action="filter">${icon("archive", 18)}${s.archivedFilter === "hide" ? "" : '<i class="status-dot"></i>'}</button>`;
    return `${s.pending ? `<div class="section-head"><h2>待处理 · 1</h2></div>${pendingCard()}` : ""}<div class="section-head"><h2>会话 · ${count}</h2><div class="head-actions"><span class="badge running-badge">1 运行中</span>${filterControl}${button("+ 新建", "new")}</div></div>${sections}`;
  }
  /**
   * Workspace strip: one-line selector under the device chips; opens the picker sheet.
   * Mirrors WorkspaceStrip (apps/mobile/src/ui/codex/WorkspaceRail.tsx).
   */
  function workspaceStrip(s) {
    if (s.state !== "connected") return "";
    const groups = hostGroups(s);
    const current = currentWorkspace(s);
    const currentGroup = groups.find((group) => current === group.id || (current === null && group.id === "ungrouped"));
    const total = s.sessions.filter((session) => session.host === s.currentHost).length;
    const label = currentGroup?.title ?? "选择工作区";
    return `<button type="button" class="workspace-strip" data-action="workspaces" aria-label="工作区，当前 ${escapeHtml(label)}，${groups.length} 个工作区 · ${total} 个会话，点击切换"><span class="ws-mark" aria-hidden="true"></span><span class="ws-label">工作区</span><span class="ws-current">${escapeHtml(label)}</span><span class="ws-detail">${groups.length} 个工作区 · ${total} 个会话</span>${icon("chevron", 12)}</button>`;
  }
  /** One workspace group header: disclosure, title, path (switching lives in the strip). */
  function groupHeader(group, memberCount, pathLabel, collapsed) {
    return `<div class="group-head"><button type="button" class="group-toggle" data-action="group:${group.id}" aria-expanded="${!collapsed}" aria-label="${escapeHtml(group.title)}，${memberCount} 个会话，点击${collapsed ? "展开" : "折叠"}">${icon("down", 12)}<span class="group-title">${escapeHtml(group.title)} · ${memberCount}</span></button>${pathLabel ? `<span class="group-path">${escapeHtml(pathLabel)}</span>` : ""}</div>`;
  }
  /**
   * One draggable session card: grip, title, badges, relative time only.
   *
   * The grip is always rendered — it is the menu's only entry point, so a search
   * (which disables dragging) must not remove it (T5-F3). The hint says which
   * gesture is available, matching SessionRow.tsx's accessibility copy.
   */
  function sessionRow(s, session) {
    const badges = `${session.pinned ? '<span class="badge">已置顶</span>' : ""}${session.running ? '<span class="badge">运行中</span>' : ""}${session.archived ? '<span class="badge muted">已归档</span>' : ""}`;
    const dragging = s.draggingSessionId === session.id;
    const style = dragging ? ` style="transform:translateY(${s.dragOffset}px)"` : "";
    const dragHint = (s.query ?? "").length > 0
      ? "点击打开会话菜单；搜索或宿主不支持时不能拖动排序"
      : "点击打开会话菜单，长按并拖动可调整顺序";
    return `<div class="list-row${dragging ? " floating" : ""}"${style} data-session-row="${session.id}"><button type="button" class="grip" draggable="false" data-action="session-menu:${session.id}" aria-label="会话操作：${escapeHtml(session.title)}" title="${escapeHtml(dragHint)}">${icon("grip", 16)}</button><button type="button" class="row" data-action="session:${session.id}"><span class="row-main"><span class="row-top"><span class="row-title${session.archived ? " archived" : ""}">${escapeHtml(session.title)}</span>${badges}</span><span class="row-sub">${escapeHtml(session.time)}</span></span><span class="chev">${icon("chevron", 14)}</span></button></div>`;
  }
  /** Sessions of one group in visible order, i.e. the array a reorder would rewrite. */
  function visibleOrder(s, groupId) {
    return s.sessions.filter((session) => session.host === s.currentHost
      && (groupId === "ungrouped"
        ? !hostWorkspaces(s).some((workspace) => workspace.id === session.workspaceId)
        : session.workspaceId === groupId)
      && archivedVisible(s.archivedFilter, session.archived));
  }
  // ── Drag to reorder (preview only) ─────────────────────────────────────────
  // The device uses PanResponder + Animated; the preview mirrors the gesture with
  // pointer events and the same 250 ms hold, and resolves the drop with the same
  // "remove, then insert at the target slot" rule as `dropBeforeSessionId`.
  const DRAG_HOLD_MS = 250;
  function rowStep(element) {
    return element ? element.getBoundingClientRect().height + 1 : 76;
  }
  /** Insert-slot index for a pointer offset, clamped to the group. */
  function targetSlotAt(startSlot, offset, step, count) {
    return Math.min(Math.max(startSlot + Math.round(offset / Math.max(1, step)), 0), Math.max(0, count - 1));
  }
  /** One phone's in-flight drag. Per phone, so two previews cannot share a drag. */
  function createDragController(root) {
    const drag = { timer: null, sessionId: null, groupId: null, element: null, startY: 0, offset: 0, suppressClick: false };
    function begin(element, sessionId, groupId, pointY) {
      drag.sessionId = sessionId;
      drag.groupId = groupId;
      drag.element = element;
      drag.startY = pointY;
      drag.offset = 0;
      element.classList.add("floating");
    }
    function move(pointY) {
      drag.offset = pointY - drag.startY;
      drag.element.style.transform = `translateY(${drag.offset}px)`;
    }
    function end(s) {
      const { sessionId, groupId, element, offset } = drag;
      drag.sessionId = null;
      drag.groupId = null;
      drag.element = null;
      drag.suppressClick = true;
      setTimeout(() => { drag.suppressClick = false; }, 50);
      if (!sessionId || !groupId) return;
      const order = visibleOrder(s, groupId);
      const startSlot = order.findIndex((session) => session.id === sessionId);
      if (startSlot >= 0 && Math.abs(offset) > 2) {
        const target = targetSlotAt(startSlot, offset, rowStep(element), order.length);
        const message = applyReorder(s, groupId, sessionId, target);
        render(root, true);
        if (message) notify(root, message);
        return;
      }
      render(root, true);
    }
    function attach() {
      root.addEventListener("pointerdown", (event) => {
        const grip = event.target.closest(".grip");
        if (!grip || !root.contains(grip)) return;
        const row = grip.closest("[data-session-row]");
        const group = grip.closest(".group");
        if (!row || !group) return;
        const s = phones.get(root);
        if ((s.query ?? "").length > 0) return;
        clearTimeout(drag.timer);
        drag.timer = setTimeout(() => {
          begin(row, row.dataset.sessionRow, group.dataset.group, event.clientY);
        }, DRAG_HOLD_MS);
      });
      root.addEventListener("pointermove", (event) => {
        if (!drag.sessionId) return;
        event.preventDefault();
        move(event.clientY);
      });
      const finish = (event) => {
        clearTimeout(drag.timer);
        if (!drag.sessionId) return;
        end(phones.get(root));
        event.preventDefault();
      };
      root.addEventListener("pointerup", finish);
      root.addEventListener("pointercancel", finish);
    }
    return { attach, get suppressClick() { return drag.suppressClick; } };
  }
  /** One controller per mounted phone; `pointerdown` handlers bind to one root. */
  const dragControllers = new Map();
  /**
   * Drop resolution, mirroring `dropBeforeSessionId` in
   * apps/mobile/src/ui/codex/session-organization.ts (T5-F1).
   *
   * `targetIndex` is the **final** index the row should occupy (matching
   * `dropTargetIndex`). The row is removed first, then inserted at `slot` in the
   * reduced array — inserting before `order[slot]` puts it at final index `slot`.
   * Returning the follower *and* the new order from one place keeps the preview's
   * drag honest: an off-by-one here used to make every downward drag a no-op.
   */
  function moveSession(order, draggedId, targetIndex) {
    const sourceIndex = order.findIndex((session) => session.id === draggedId);
    if (sourceIndex < 0) return null;
    const slot = Math.min(Math.max(targetIndex, 0), order.length - 1);
    if (slot === sourceIndex) return null; // no movement: no request, no reorder
    const without = [...order.slice(0, sourceIndex), ...order.slice(sourceIndex + 1)];
    // Past the end of the reduced array means "append", i.e. no beforeSessionId.
    const follower = slot >= without.length ? undefined : without[slot];
    const next = [...without];
    next.splice(slot, 0, order[sourceIndex]);
    return { follower, next };
  }
  /** Reorder the simulated list so the preview shows the same result the host would. */
  function applyReorder(s, groupId, draggedId, targetIndex) {
    const order = visibleOrder(s, groupId);
    const moved = moveSession(order, draggedId, targetIndex);
    if (moved === null) return null;
    const { follower, next } = moved;
    // Write the group's new order back into the sample array, keeping the slots
    // the group already occupied so other hosts' rows stay where they were.
    const groupIds = new Set(order.map((session) => session.id));
    const slots = s.sessions.map((session, index) => (groupIds.has(session.id) ? index : -1)).filter((index) => index >= 0);
    const rewritten = [...s.sessions];
    slots.forEach((slot, position) => { rewritten[slot] = next[position]; });
    s.sessions = rewritten;
    // `undefined` means "no beforeSessionId", i.e. the row is now last in its
    // container — which is also how a no-op is expressed, but a no-op returns
    // early above, so reaching here with `undefined` really is the group's end.
    return `已移动到「${follower === undefined ? "分组末尾" : follower.title}」之前`;
  }
  function conversation(s) {
    return chat.render(s, replySignature(conversationAvatarState(s)), attachments.message);
  }
  /**
   * Avatar state for the simulated conversation, derived from the same shared
   * rule list the app uses so both surfaces label the reply identically.
   */
  function conversationAvatarState(s) {
    return avatarForSignals({
      offline: s.state !== "connected",
      pendingApproval: s.pending === true && s.route === "ui",
      pendingQuestion: false,
      failed: false,
      searching: false,
      reasoning: false,
      streaming: Boolean(s.route) && session.stateFor(s).busy,
      finished: false,
    });
  }
  /**
   * Home-surface state: the app bar summarises the whole phone, so any running
   * session counts as activity — the same rule `CodexControlScreen` uses.
   */
  function homeAvatarState(s) {
    return avatarForSignals({
      offline: s.state !== "connected",
      pendingApproval: s.pending === true,
      pendingQuestion: false,
      failed: false,
      searching: false,
      reasoning: false,
      streaming: s.sessions.some((session) => session.running === true),
      finished: false,
    });
  }
  /** Walk the shared rule list, exactly as the app's `avatarMoodFromSignals` does. */
  function avatarForSignals(signals) {
    for (const rule of data.avatarRules) {
      if (rule.signal === "default") return data.avatars[rule.mood];
      if (signals[rule.signal]) return data.avatars[rule.mood];
    }
    return data.avatars.idle;
  }
  function render(root, preserveScroll = false) {
    const s = phones.get(root);
    const scrollTop = preserveScroll ? root.querySelector(".scroll")?.scrollTop ?? 0 : 0;
    const palette = data.palettes[s.mode];
    root.setAttribute("style", Object.entries(palette).map(([key, value]) => `--${key}:${value}`).join(";") + `;--bottomClearance:${s.route ? s.metricsExpanded ? 355 : 225 : 175}px`);
    root.dataset.fontScale = s.fontScale;
    root.classList.toggle("reduced-rendering", s.reduceRendering);
    root.setAttribute("aria-label", `${s.mode === "dark" ? "深色" : "浅色"} Codex 模拟预览`);
    const selected = s.sessions.find((session) => session.id === s.route);
    root.innerHTML = `<div class="status"><span>9:41</span><span class="signals">▰ ▰ ▰ &nbsp; ▰</span></div><header class="appbar${s.route ? " is-chat" : ""}">${iconButton(s.route ? "back" : "menu", s.route ? "返回会话列表" : "打开菜单", s.route ? "back" : "menu")}${s.route ? `<div class="chat-title"><span class="title-avatar is-chat" aria-label="当前会话标题">${escapeHtml(selected?.title ?? "新会话")}</span><span class="chat-title-state">${whaleAvatar(conversationAvatarState(s), 18, "disc")}<span>${escapeHtml(conversationAvatarState(s).label)} · ${s.state === "connected" ? "已连接" : "未连接"}</span></span></div>${contextChip(s)}` : `<span class="title-avatar" aria-label="DeepSeek Harness">${whaleAvatar(homeAvatarState(s), 40)}</span>`}${iconButton("search", "搜索会话", "search")}</header>${s.search && !s.route ? `<div class="searchbar"><input type="search" aria-label="搜索模拟会话" placeholder="搜索会话或工作目录" value="${escapeHtml(s.query)}" data-search>${iconButton("close", "关闭搜索", "search-close")}</div>` : ""}${s.route ? "" : `<nav class="rail" aria-label="选择电脑">${s.state === "empty" ? "" : ["NOMIT", "DAISY"].map((host) => `<button type="button" class="chip" data-action="scope:${host}" aria-pressed="${s.currentHost === host}"><i class="dot ${host === s.currentHost && s.state === "connected" ? "online" : host === s.currentHost && s.state === "handshaking" ? "reconnecting" : ""}"></i>${icon("laptop", 15)}${host}</button>`).join("")}<button type="button" class="chip add" data-action="pair" aria-label="添加电脑">${icon("plus", 16)}</button></nav>${workspaceStrip(s)}`}${s.route ? `${goals.bar(s)}${session.progress(s)}<div class="session-rail">${activity.strip(s)}${session.strip(s)}</div>` : ""}<main class="scroll">${s.route ? conversation(s) : homeContent(s)}</main>${attachments.composer(s, configPills(s))}<div class="home-indicator"></div>${s.toast ? `<div class="toast" role="status">${escapeHtml(s.toast)}</div>` : ""}${s.overlay ? overlayContent(s) : ""}`;
    root.style.setProperty("--bottomClearance", `${Math.ceil(root.querySelector(".composer-wrap").getBoundingClientRect().height) + 20}px`);
    root.querySelector(".scroll").scrollTop = scrollTop;
    const caption = root.parentElement.querySelector(".caption");
    if (caption) caption.textContent = s.mode === "dark" ? "深色模式 / DARK" : "浅色模式 / LIGHT";
  }
  function notify(root, message) {
    const s = phones.get(root);
    clearTimeout(s.toastTimer);
    s.toast = message;
    render(root, true);
    s.toastTimer = setTimeout(() => { s.toast = ""; render(root, true); }, 3500);
  }
  function action(root, name) {
    const s = phones.get(root);
    const handled = name.startsWith("goal-") ? goals.action(s, name, root)
      : name.startsWith("phone-") ? deviceControl.action(s, name)
      : name.startsWith("session-") ? session.action(s, name, root)
      : name.startsWith("chat-") ? chat.action(s, name)
      : name.startsWith("activity") ? activity.action(s, name)
      : name.startsWith("attachment") ? attachments.action(s, name) : false;
    if (handled) {
      if (typeof handled === "string") notify(root, handled); else render(root, true);
      if (s.overlay) root.querySelector("[role=dialog] button")?.focus();
      return;
    }
    const [kind, value] = name.split(":");
    if (["session", "back", "new", "disconnect"].includes(kind) || (["host", "scope"].includes(kind) && value !== "all" && value !== s.currentHost)) {
      s.session = session.fresh({ sessionCase: s.session.case });
      s.goalPreview = goals.fresh({ goalCase: s.goalPreview.case });
      s.attachments = attachments.fresh(); s.activity = activity.fresh(); s.draft = ""; s.overlay = null;
    }
    switch (kind) {
      case "workspaces": case "models": case "reasoning": case "permissions":
        if (s.state !== "connected") { notify(root, "请先连接模拟电脑；此预览不会调用真实接口。"); return; }
        s.selectionQuery = ""; s.overlay = kind; break;
      case "filter":
        s.overlay = "filter"; break;
      case "archived-filter": {
        if (!archivedFilterOptions.some((option) => option.mode === value)) return;
        // Like the other list pickers the sheet stays open, so the list behind it
        // can be compared across modes before the user closes it.
        s.archivedFilter = value;
        s.overlay = "filter";
        break;
      }
      case "group": {
        if (!hostGroups(s).some((group) => group.id === value)) return;
        s.collapsedGroups = { ...s.collapsedGroups, [value]: !s.collapsedGroups[value] };
        break;
      }
      case "workspace-pick": {
        if (value !== "ungrouped" && !hostWorkspaces(s).some((workspace) => workspace.id === value)) return;
        s.currentWorkspaceId = value;
        notify(root, `当前工作区：${workspaceName(s, value)}。列表与新会话同步使用此工作区，已有会话不会迁移。`);
        return;
      }
      case "session-menu": {
        if (!s.sessions.some((session) => session.id === value)) return;
        s.menuSessionId = value; s.overlay = "session-menu"; break;
      }
      case "menu-pin":
      case "menu-rename":
      case "menu-fork":
      case "menu-archive": {
        const target = s.sessions.find((session) => session.id === s.menuSessionId);
        if (!target) { s.overlay = null; return; }
        s.overlay = null;
        if (kind === "menu-pin") {
          target.pinned = !target.pinned;
          notify(root, target.pinned ? "模拟置顶：电脑端会把它排到列表顶部。" : "模拟取消置顶：回到常规顺序。");
          return;
        }
        if (kind === "menu-rename") { notify(root, "模拟重命名：真实 App 中会打开重命名面板。"); return; }
        if (kind === "menu-fork") { notify(root, "模拟分叉：电脑端会复制出一个新会话。"); return; }
        target.archived = !target.archived;
        if (target.archived && target.running) {
          target.running = false;
          notify(root, "模拟归档：已先停止运行中的回合与后台任务。");
          return;
        }
        notify(root, target.archived ? "模拟归档：移入归档，可在此处取消。" : "模拟取消归档：重新出现在常规列表。");
        return;
      }
      case "new-presets":
        s.selectionQuery = ""; s.overlay = "new-presets"; break;
      case "workspace-select":
        if (value !== "ungrouped" && !hostWorkspaces(s).some((workspace) => workspace.id === value)) return;
        s.currentWorkspaceId = value;
        s.overlay = null;
        notify(root, `当前工作区：${currentWorkspaceLabel(s)}。列表与新会话同步使用此工作区，已有会话不会迁移。`); return;
      case "model-select": {
        if (value === "default" && (!s.route || s.route === "new")) {
          Object.assign(configuration(s), { modelId: null, effort: null }); s.overlay = null; break;
        }
        const model = modelOptions.find((option) => option.id === value);
        if (!model) return;
        s.pendingModelId = value;
        s.selectionQuery = ""; s.overlay = "reasoning"; break;
      }
      case "effort-select": {
        const model = modelOptions.find((option) => option.id === s.pendingModelId);
        if (!model || (value !== "default" && !model.efforts.includes(value))) return;
        Object.assign(configuration(s), { modelId: model.id, effort: value === "default" ? null : value });
        s.pendingModelId = null; s.overlay = null; break;
      }
      case "new-preset-select":
        if (!choosePresetPreference(s, value)) return;
        s.overlay = "settings";
        notify(root, "已保存此手机与电脑的新会话预设偏好，已有会话的预设保持不变。"); return;
      case "permission-default":
        if (s.route && s.route !== "new") return;
        configuration(s).permissionId = null; s.overlay = null; break;
      case "permission-request":
        if (!permissionOptions.some((option) => option.id === value)) return;
        s.pendingPermissionId = value; s.overlay = "permission-confirm"; break;
      case "permission-confirm":
        if (!permissionOptions.some((option) => option.id === s.pendingPermissionId)) return;
        configuration(s).permissionId = s.pendingPermissionId; s.pendingPermissionId = null; s.overlay = null;
        notify(root, "已切换模拟权限预设；未修改真实电脑的沙箱或审批策略。"); return;
      case "font-scale": s.fontScale = value; break;
      case "reduce-rendering": s.reduceRendering = !s.reduceRendering; break;
      case "theme-system": s.followSystem = true; s.mode = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; break;
      case "host-settings": s.overlay = "host-settings"; break;
      case "host-detail": s.hostDetail = value; s.overlay = "host-detail"; break;
      case "host-connect": s.currentHost = value; s.scope = value; s.state = "connected"; s.route = null; s.currentWorkspaceId = hostWorkspaces(s)[0]?.id ?? "ungrouped"; s.overlay = null; s.session = session.fresh(); break;
      case "local-assistant": s.overlay = "local-assistant"; break;
      case "assistant-source": s.assistantSource = value; break;
      case "assistant-settings": s.assistantSettings = !s.assistantSettings; break;
      case "assistant-login": notify(root, "预览不会打开登录网站或保存真实凭据。"); return;
      case "refresh-all": s.overlay = null; notify(root, "已刷新模拟会话与待处理项"); return;
      case "connection-state": s.overlay = null; notify(root, `${s.currentHost} · ${s.state === "connected" ? "已连接" : s.state === "handshaking" ? "认证中" : "未连接"}`); return;
      case "metrics": s.metricsExpanded = true; s.overlay = "metrics"; break;

      case "rename": s.overlay = null; notify(root, "模拟重命名：真实 App 中会打开重命名面板。"); return;
      case "send-mode": if (attachments.canSend(s) && session.stateFor(s).busy) s.overlay = "send-mode"; break;
      case "send-queue": submitMessage(root, "queue"); return;
      case "send-steer": submitMessage(root, "steer"); return;
      case "palette-tab": if (["commands", "skills"].includes(value)) s.palettePreview.category = value; break;
      case "palette-select": {
        const p = s.palettePreview;
        const item = (p.category === "commands" ? paletteCommands : paletteSkills).find(item => item.name === value);
        if (!item || item.attachments || item.commandConflict) return;
        if (p.category === "skills") {
          const gesture = new RegExp(`(^|\\s)/${item.name}(?=\\s|$)`);
          if (!gesture.test(s.draft)) s.draft = s.draft.trim() ? `/${item.name} ${s.draft.trim()}` : `/${item.name} `;
          s.overlay = null; render(root, true); root.querySelector("[data-draft]")?.focus(); return;
        }
        if (item.hint !== undefined) { p.pending = item; p.args = ""; break; }
        s.overlay = null; notify(root, `已执行 /${item.name}（模拟）`); return;
      }
      case "palette-run": {
        const p = s.palettePreview;
        if (!p.pending) return;
        s.overlay = null; notify(root, `已执行 /${p.pending.name}${p.args.trim() ? ` ${p.args.trim()}` : ""}（模拟）`); return;
      }
      case "palette-back": s.palettePreview.pending = null; s.palettePreview.args = ""; break;
      case "command-picker": s.palettePreview = { ...s.palettePreview, category: "commands", query: "", pending: null, args: "" }; s.overlay = "command-picker"; break;
      case "menu": case "quick": case "commands": case "pair": case "settings": case "pending": s.overlay = kind; break;
      case "close": if (s.overlay === "session-queue") session.clearDraft(s); if (s.overlay === "goal") goals.clearDraft(s); s.overlay = null; s.metricsExpanded = false; s.pendingModelId = null; break;
      case "scope":
        if (value === s.currentHost && ["connected", "handshaking"].includes(s.state)) { if (s.state === "connected") s.overlay = "host-settings"; break; }
        s.scope = value;
        if (value !== "all") { s.currentHost = value; s.state = "connected"; s.draft = ""; s.currentWorkspaceId = hostWorkspaces(s)[0]?.id ?? "ungrouped"; }
        break;
      case "host":
        if (value === s.currentHost && ["connected", "handshaking"].includes(s.state)) { if (s.state === "connected") s.overlay = "host-settings"; break; }
        s.scope = value;
        if (value !== "all") { s.currentHost = value; s.state = "connected"; s.draft = ""; s.currentWorkspaceId = hostWorkspaces(s)[0]?.id ?? "ungrouped"; }
        s.overlay = null; break;
      case "disconnect": s.state = "offline"; s.overlay = null; s.route = null; break;
      case "demo-pair": s.state = "offline"; s.overlay = null; break;
      case "search": s.route = null; s.search = !s.search; break;
      case "search-close": s.search = false; s.query = ""; break;
      case "theme": s.followSystem = false; s.mode = value; break;
      case "session": s.route = value; s.messages = []; s.search = false; s.metricsExpanded = false; break;
      case "back": s.route = null; s.metricsExpanded = false; break;
      case "session-info": notify(root, "当前是模拟会话，仅用于交互预览。"); return;
      case "new":
        s.overlay = null;
        if (s.state !== "connected") { notify(root, "请先选择已连接状态，或点击设备模拟连接。"); return; }
        s.route = "new"; s.messages = []; s.newWorkspaceId = currentWorkspace(s); s.newPresetId = newSessionPreset(s); s.metricsExpanded = false; break;
      case "approve": case "reject":
        s.pending = false; s.overlay = null; notify(root, kind === "approve" ? "模拟审批：已选择允许一次，未发送到电脑。" : "模拟审批：已选择拒绝，未发送到电脑。"); return;
      case "preset": s.draft = value; s.overlay = null; break;
      case "stop": s.overlay = null; if (s.route) session.stateFor(s).busy = false; notify(root, s.route ? "已请求停止当前回合（模拟）" : "请先打开一个会话"); return;
      default: return;
    }
    render(root, true);
    if (kind === "search" && s.search) root.querySelector("[data-search]")?.focus();
    else if (s.overlay) root.querySelector("[role=dialog] button")?.focus();
  }
  function submitMessage(root, mode = "queue") {
    const s = phones.get(root), content = s.draft.trim();
    if (!attachments.canSend(s)) return;
    if (s.state !== "connected") { notify(root, "电脑未连接"); return; }
    if (!s.route) { s.route = "new"; s.messages = []; s.newWorkspaceId = currentWorkspace(s); s.newPresetId = newSessionPreset(s); s.metricsExpanded = false; s.session = session.fresh(); }
    const selectedAttachments = attachments.take(s);
    const queued = selectedAttachments.length === 0 && session.enqueue(s, content, root, mode);
    s.messages.push({ user: true, text: content, attachments: selectedAttachments });
    if (!queued) s.messages.push({ user: false, text: "模拟回复：已展示这条消息及附件，未发送到真实电脑。" });
    s.draft = ""; s.overlay = null;
    notify(root, mode === "steer" ? "已提交立即发送" : queued ? "已加入待发送队列" : "消息已发送（模拟）");
    const scroll = root.querySelector(".scroll"); scroll.scrollTop = scroll.scrollHeight;
  }
  function mount() {
    const container = document.querySelector("[data-phones]");
    for (const s of phones.values()) clearTimeout(s.toastTimer);
    phones.clear();
    const modes = currentTheme === "both" ? ["dark", "light"] : [currentTheme];
    container.innerHTML = modes.map((mode) => `<div><div class="caption">${mode === "dark" ? "深色模式 / DARK" : "浅色模式 / LIGHT"}</div><section class="phone" data-phone="${mode}"></section></div>`).join("");
    container.querySelectorAll("[data-phone]").forEach((root) => {
      phones.set(root, fresh(root.dataset.phone));
      const drag = createDragController(root);
      dragControllers.set(root, drag);
      render(root);
      root.addEventListener("click", (event) => {
        const target = event.target.closest("[data-action]");
        if (!target || !root.contains(target) || target.disabled) return;
        // A completed drag must not also open the session menu.
        if (drag.suppressClick && target.classList.contains("grip")) { event.preventDefault(); return; }
        action(root, target.dataset.action);
      });
      drag.attach();
      root.addEventListener("input", (event) => {
        const s = phones.get(root);
        if (event.target.matches("[data-goal-objective],[data-goal-rounds]")) {
          const field = event.target.matches("[data-goal-objective]") ? "objective" : "maxGoalRounds";
          const start = event.target.selectionStart, end = event.target.selectionEnd;
          goals.updateDraft(s, field, event.target.value);
          render(root, true);
          const replacement = root.querySelector(field === "objective" ? "[data-goal-objective]" : "[data-goal-rounds]");
          replacement?.focus();
          if (field === "objective" && start !== null) replacement?.setSelectionRange(start, end);
          return;
        }
        if (event.target.matches("[data-queue-draft]")) {
          session.updateDraft(s, event.target.value);
          const save = root.querySelector('[data-action^="session-edit-save:"]');
          if (save) save.disabled = !event.target.value.trim() || event.target.value.length > 32000 || !session.stateFor(s).canMutate || session.stateFor(s).busyId !== null;
          return;
        }
        if (event.target.matches("[data-phone-search]")) {
          deviceControl.search(s, event.target.value);
          render(root, true);
          root.querySelector("[data-phone-search]")?.focus();
          return;
        }
        if (event.target.matches("[data-palette-search]")) {
          s.palettePreview.query = event.target.value;
          render(root, true); root.querySelector("[data-palette-search]")?.focus(); return;
        }
        if (event.target.matches("[data-palette-args]")) { s.palettePreview.args = event.target.value; return; }
        if (event.target.matches("[data-selection-search]")) {
          s.selectionQuery = event.target.value;
          render(root, true);
          const replacement = root.querySelector("[data-selection-search]");
          replacement?.focus();
          return;
        }
        if (event.target.matches("[data-search]")) {
          s.query = event.target.value;
          render(root, true);
          const replacement = root.querySelector("[data-search]");
          replacement.focus();
        }
        if (event.target.matches("[data-draft]")) {
          s.draft = event.target.value;
          attachments.syncSend(root, s);
        }
      });
      root.addEventListener("submit", (event) => {
        event.preventDefault();
        submitMessage(root, "queue");
      });
      root.addEventListener("keydown", (event) => {
        const s = phones.get(root);
        if (event.key === "Escape") { if (s.overlay === "session-queue") session.clearDraft(s); if (s.overlay === "goal") goals.clearDraft(s); s.overlay = null; s.attachments.dockOpen = false; render(root, true); }
        if (event.key === "Tab" && s.overlay) {
          const controls = [...root.querySelectorAll('[role=dialog] button:not(:disabled),[role=dialog] input:not(:disabled),[role=dialog] textarea:not(:disabled)')];
          if (!controls.length) return;
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      });
    });
    document.querySelectorAll("[data-state]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.state === currentState)));
    document.querySelectorAll("[data-theme]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.theme === currentTheme)));
  }
  document.querySelectorAll("[data-state]").forEach((button) => button.addEventListener("click", () => { currentState = button.dataset.state; mount(); }));
  document.querySelectorAll("[data-theme]").forEach((button) => button.addEventListener("click", () => { currentTheme = button.dataset.theme; mount(); }));
  document.querySelectorAll("[data-session-case]").forEach((button) => button.addEventListener("click", () => {
    for (const [root, s] of phones) { s.session = session.fresh({ sessionCase: button.dataset.sessionCase }); render(root, true); }
    document.querySelectorAll("[data-session-case]").forEach((choice) => choice.setAttribute("aria-pressed", String(choice === button)));
  }));
  document.querySelectorAll("[data-task-state]").forEach(button => button.addEventListener("click", () => {
    for (const [root, s] of phones) { session.action(s, button.dataset.taskState === "active" ? "session-tasks-active" : "session-tasks-complete", root); render(root, true); }
  }));
  document.querySelectorAll("[data-goal-case]").forEach(button => button.addEventListener("click", () => {
    for (const [root, s] of phones) { s.goalPreview = goals.fresh({ goalCase: button.dataset.goalCase }); if (s.overlay === "goal") s.overlay = "goal"; render(root, true); }
    document.querySelectorAll("[data-goal-case]").forEach(choice => choice.setAttribute("aria-pressed", String(choice === button)));
  }));
  document.querySelectorAll("[data-palette-case]").forEach(button => button.addEventListener("click", () => {
    for (const [root, s] of phones) { s.palettePreview.case = button.dataset.paletteCase; s.palettePreview.pending = null; render(root, true); }
    document.querySelectorAll("[data-palette-case]").forEach(choice => choice.setAttribute("aria-pressed", String(choice === button)));
  }));
  mount();
}

function documentHtml(state, theme, single = false, route = null, overlay = null, scenario = {}) {
  const controls = `<div class="toolbar"><nav class="control-group" aria-label="切换模拟连接状态"><button data-state="connected">已连接</button><button data-state="handshaking">认证中（动效）</button><button data-state="offline">未连接</button><button data-state="empty">首次配对</button></nav><nav class="control-group" aria-label="切换预览主题"><button data-theme="both">深浅对照</button><button data-theme="dark">深色</button><button data-theme="light">浅色</button></nav></div>`;
  const sessionControls = route ? `<nav class="session-cases" aria-label="模拟队列场景"><span class="session-case-label">队列状态：</span>${[["running", "运行中"], ["idle", "空闲"], ["pending", "待确认"], ["mixed", "含附件"], ["read-only", "仅可查看"], ["unknown", "状态未知"], ["unsupported", "不支持"], ["failure", "请求失败"], ["empty", "空队列"], ["offline", "断线"]].map(([id, label]) => `<button type="button" data-session-case="${id}" aria-pressed="${id === (scenario.sessionCase ?? "running")}">${label}</button>`).join("")}<span class="session-case-label">任务：</span><button type="button" data-task-state="active">进行中</button><button type="button" data-task-state="complete">全部完成</button></nav>` : "";
  const paletteControls = route ? `<nav class="session-cases" aria-label="模拟命令与技能目录"><span class="session-case-label">命令与技能：</span>${[["ready", "完整目录"], ["loading", "加载中"], ["commands-empty", "命令为空"], ["skills-empty", "技能为空"], ["commands-error", "命令失败"], ["skills-error", "技能失败"], ["commands-unavailable", "不支持命令"], ["skills-unavailable", "不支持技能"]].map(([id, label]) => `<button type="button" data-palette-case="${id}" aria-pressed="${id === "ready"}">${label}</button>`).join("")}</nav>` : "";
  const goalControls = scenario.goalCase ? `<nav class="session-cases" aria-label="模拟目标场景"><span class="session-case-label">目标状态：</span>${[["armed", "自动继续"], ["disarmed", "待恢复"], ["paused", "已暂停"], ["blocked", "受阻"], ["limit", "轮数耗尽"], ["complete", "已完成"], ["unknown", "执行状态未知"], ["legacy", "旧投影"], ["readonly", "仅可查看"], ["offline", "断线"], ["conflict", "版本冲突"], ["failure", "写入失败"], ["read-failure", "读取失败"], ["none", "无目标"]].map(([id,label]) => `<button type="button" data-goal-case="${id}" aria-pressed="${id === scenario.goalCase}">${label}</button>`).join("")}</nav>` : "";
  const body = single ? '<div class="single" data-phones></div>' : `<div class="page"><div class="page-head"><div><h1>DSH · 移动远程控制</h1><p>当前页面逻辑重绘：任务清单、待发送队列、按来源管理手机授权、电脑与会话操作。</p></div><span class="tag">模拟数据 · HTML 预览</span></div><nav class="preview-links" aria-label="预览场景"><a href="preview.html">控制页</a><a href="preview-chat.html">会话与任务</a><a href="preview-queue.html">待发送队列</a><a href="preview-tasks.html">任务清单</a><a href="preview-goal.html">目标管理</a><a href="preview-device-control.html">手机能力与授权</a><a href="preview-local-assistant.html">本机助手</a><a href="preview-attachments.html">附件选择</a><a href="preview-activity.html">会话活动</a><a href="preview-settings.html">设置</a></nav>${controls}${sessionControls}${paletteControls}${goalControls}<div class="previews" data-phones></div><p class="footnote">按 App 共用配色与同一份品牌资源重画的交互示意，非 Android 原生截图。<br>设备、工作区、模型、预设、权限、指标与消息均为模拟，不会连接电脑、修改权限或访问文件。</p></div>`;
  const data = JSON.stringify({ appVersion: APP_VERSION_FALLBACK, palettes: CODEX_COLORS, state, theme, route, overlay, scenario, brand: BRAND_DATA, avatars: AVATAR_STATES, avatarRules: AVATAR_RULES, assets: ASSET_URLS, chatFixtures: buildChatFixtures(), permissionRows: permissionPresetRows(["read-only", "workspace-write", "danger-full-access", "auto"].map((id) => ({ id }))), permissionConfirmations: Object.fromEntries(["read-only", "workspace-write", "danger-full-access", "auto"].map((id) => [id, permissionPresetConfirmation(id)])) });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DSH · 移动远程控制预览</title><style>${css}</style></head><body>${body}<script>(${previewRuntime.toString()})(${data},${createActivityPreview.toString()},${createAttachmentPreview.toString()},${createChatPreview.toString()},${createSessionPreview.toString()},${createDeviceControlPreview.toString()},${createGoalPreview.toString()});</script></body></html>`;
}

const out = resolve(here, "out");
await mkdir(out, { recursive: true });
// Regenerate every state/scheme so all existing shareable URLs stay current.
for (const state of ["connected", "handshaking", "offline", "empty"]) {
  for (const mode of ["dark", "light"]) {
    await writeFile(resolve(out, `control-${state}-${mode}.html`), documentHtml(state, mode, true), "utf8");
  }
}
await writeFile(resolve(out, "preview.html"), documentHtml(initialState, "both"), "utf8");
await writeFile(resolve(out, "preview-chat.html"), documentHtml("connected", "both", false, "pair"), "utf8");
await writeFile(resolve(out, "preview-settings.html"), documentHtml("connected", "both", false, null, "settings"), "utf8");
await writeFile(resolve(out, "preview-attachments.html"), documentHtml("connected", "both", false, "pair", null, { dockOpen: true, attachments: ["library", "files"] }), "utf8");
await writeFile(resolve(out, "preview-activity.html"), documentHtml("connected", "both", false, "pair", "activity"), "utf8");
await writeFile(resolve(out, "preview-tasks.html"), documentHtml("connected", "both", false, "pair", null, { sessionCase: "empty" }), "utf8");
await writeFile(resolve(out, "preview-goal.html"), documentHtml("connected", "both", false, "pair", null, { goalCase: "armed" }), "utf8");
await writeFile(resolve(out, "preview-queue.html"), documentHtml("connected", "both", false, "pair", "session-queue"), "utf8");
await writeFile(resolve(out, "preview-device-control.html"), documentHtml("connected", "both", false, null, "device-control"), "utf8");
await writeFile(resolve(out, "preview-local-assistant.html"), documentHtml("connected", "both", false, null, "local-assistant"), "utf8");
// Keep the original unthemed file links current as aliases of the dark pages.
for (const state of ["connected", "handshaking", "offline", "empty"]) {
  await writeFile(resolve(out, `control-${state}.html`), documentHtml(state, "dark", true), "utf8");
}
const pages = [
  ...["connected", "handshaking", "offline", "empty"].flatMap(state => ["dark", "light"].map(mode => `control-${state}-${mode}.html`)),
  ...["connected", "handshaking", "offline", "empty"].map(state => `control-${state}.html`),
  ...["preview", "preview-chat", "preview-settings", "preview-attachments", "preview-activity", "preview-tasks", "preview-goal", "preview-queue", "preview-device-control", "preview-local-assistant"].map(name => `${name}.html`),
];
await writeFile(resolve(out, "preview-manifest.json"), JSON.stringify({ pages }, null, 2));
console.log(resolve(out, "preview.html"));
console.log(resolve(out, "preview-chat.html"));
console.log(resolve(out, "preview-attachments.html"));
console.log(resolve(out, "preview-activity.html"));
console.log(resolve(out, "preview-queue.html"));
console.log(resolve(out, "preview-device-control.html"));
console.log(resolve(out, "preview-goal.html"));
console.log("Generated twenty-two simulated pages: eight state/themes, four legacy aliases, and ten scenario previews.");