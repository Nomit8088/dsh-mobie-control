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
if (!["connected", "offline", "empty"].includes(initialState) || !["dark", "light"].includes(initialScheme)) {
  throw new Error("Usage: node render.mjs [offline|connected|empty] [dark|light]");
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
.phone{width:390px;height:844px;position:relative;isolation:isolate;overflow:hidden;border-radius:28px;outline:1px solid #77777740;background:var(--bg);color:var(--text);font-size:15px;display:flex;flex-direction:column}.phone button{color:inherit}.status{height:32px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;padding:0 23px;font-size:12px;font-weight:600}.signals{font-size:10px;letter-spacing:1px}.appbar{height:60px;flex-shrink:0;display:grid;grid-template-columns:44px minmax(0,1fr) 44px;align-items:center;padding:0 12px;gap:8px}.icon-btn{width:44px;min-height:44px;display:flex;align-items:center;justify-content:center;border:0;background:transparent;border-radius:22px;padding:0}.icon-btn:active{background:var(--bgRow)}.title-avatar{max-width:100%;min-width:0;justify-self:center;display:flex;align-items:center;justify-content:center;gap:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-height:44px;padding:0 12px;font-size:18px;font-weight:600}.searchbar{display:flex;gap:6px;align-items:center;padding:4px 16px 8px}.searchbar input{flex:1;min-width:0;min-height:40px;background:var(--bgRow);color:var(--text);border:0;border-radius:20px;padding:10px 16px;font-size:14px}.searchbar input::placeholder{color:var(--textTertiary)}.rail{display:flex;align-items:center;gap:8px;overflow:auto;scrollbar-width:none;padding:10px 16px;border-bottom:1px solid var(--hairline);flex-shrink:0}.rail::-webkit-scrollbar{display:none}.chip{display:flex;align-items:center;gap:7px;min-height:36px;flex-shrink:0;padding:8px 13px;border:1px solid var(--border);border-radius:${metrics.radius.chip}px;background:var(--bgPillIdle);color:var(--textSecondary)!important;font-size:14px;line-height:18px;white-space:nowrap}.chip[aria-pressed="true"]{background:var(--bgPill);border-color:var(--borderStrong);color:var(--text)!important;font-weight:600}.chip.add{padding:8px 10px}.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--textTertiary);flex-shrink:0}.dot.online{background:var(--online)}.scroll{flex:1;min-height:0;overflow:auto;scrollbar-width:none;padding-bottom:116px}.scroll::-webkit-scrollbar{display:none}.intro{padding:22px 20px 24px;color:var(--textSecondary);font-size:15px;line-height:24px;margin:0}.connection-line{display:flex;align-items:center;gap:8px;padding:18px 20px 6px;color:var(--textSecondary);font-size:12px}.connection-line strong{color:var(--text);font-weight:500}.text-btn{border:0;background:transparent;min-height:36px;padding:7px 8px;color:var(--textSecondary)!important;font-size:12px}.connection-line .text-btn{margin-left:auto}.section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:18px 20px 8px}.section-head h2{margin:0;font-size:16px;font-weight:600}.small-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:8px 13px;border:0;border-radius:16px;background:var(--bgPill);color:var(--text);font-size:13px;font-weight:600;white-space:nowrap}.small-btn.primary{background:var(--text);color:var(--invert)}.small-btn.danger{background:var(--dangerSoft);color:var(--danger)}.small-btn:active{opacity:.7}.date{padding:16px 20px 5px;font-size:12px;color:var(--textTertiary)}.row{width:100%;display:flex;align-items:center;gap:12px;min-height:78px;padding:16px 20px;border:0;border-bottom:1px solid var(--hairline);background:transparent;text-align:left}.row:active,.sheet-row:active{background:var(--bgRow)}.row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:7px}.row-title{font-size:16px;font-weight:500;line-height:22px;overflow-wrap:anywhere}.row-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.row-sub{font-size:12px;color:var(--textTertiary);line-height:19px}.chev{color:var(--textTertiary)}.badge{font-size:10px;padding:3px 7px;border-radius:7px;color:var(--textSecondary);background:var(--bgPill);font-weight:500}.pending{margin:0 16px;padding:14px 16px;border:1px solid var(--border);border-radius:${metrics.radius.card}px;background:var(--bgElevated);display:flex;flex-direction:column;gap:8px}.pending-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--textSecondary)}.pending b{font-size:14px;font-weight:500}.pending code{font-family:Consolas,monospace;font-size:12px;color:var(--textSecondary)}.actions{display:flex;justify-content:flex-end;gap:8px}.empty{margin:0 20px;border:1px solid var(--border);border-radius:${metrics.radius.card}px;padding:24px 20px;display:flex;flex-direction:column;align-items:center;text-align:center;gap:14px}.empty svg{color:var(--textTertiary)}.empty b{font-size:16px;font-weight:600}.empty p{font-size:14px;color:var(--textSecondary);line-height:23px;margin:0}.empty .small-btn{min-height:44px;padding:12px 18px}.no-results{padding:24px 20px;color:var(--textSecondary);font-size:14px}.composer-wrap{position:absolute;bottom:12px;left:0;right:0;padding:0 16px 8px}.composer{display:flex;align-items:center;gap:2px;min-height:54px;padding:5px 9px;border:1px solid var(--capsuleBorder);border-radius:${metrics.radius.capsule}px;background:var(--capsule)}.composer .icon-btn{width:36px;min-height:36px;flex-shrink:0}.compose-plus{background:var(--bgPill)!important}.composer input{flex:1;min-width:0;min-height:40px;border:0;background:transparent;color:var(--text);font-size:15px;padding:8px 10px;outline-offset:-2px}.composer input::placeholder{color:var(--textTertiary)}.send-btn{background:var(--text)!important;color:var(--invert)!important}.home-indicator{position:absolute;bottom:5px;left:calc(50% - 50px);height:3px;width:100px;border-radius:3px;background:var(--textFaint)}.conversation{padding:14px 20px 0}.conversation .note{font-size:11px;color:var(--textTertiary);text-align:center;margin:0 0 24px}.message{font-size:15px;line-height:25px;white-space:pre-wrap;margin-bottom:24px;overflow-wrap:anywhere}.message.user{background:var(--bgRow);border-radius:20px;padding:12px 16px;max-width:86%;margin-left:auto}.message-label{font-size:11px;color:var(--textTertiary);margin-bottom:7px}.toast{position:absolute;left:20px;right:20px;bottom:88px;padding:12px 14px;border:1px solid var(--borderStrong);border-radius:12px;color:var(--text);background:var(--bgSheet);font-size:12px;line-height:19px;z-index:5}.overlay{position:absolute;inset:0;z-index:10;display:flex;align-items:flex-end}.scrim{position:absolute;inset:0;border:0;background:var(--overlay);cursor:pointer}.sheet{position:relative;width:100%;max-height:84%;overflow:auto;scrollbar-width:none;background:var(--bgSheet);border-top:1px solid var(--border);border-radius:${metrics.radius.sheet}px ${metrics.radius.sheet}px 0 0;padding:10px 0 28px}.grabber{width:36px;height:4px;border-radius:2px;background:var(--borderStrong);margin:0 auto 10px}.sheet-head{padding:4px 20px 12px;display:flex;align-items:center;gap:8px}.sheet-head h2{font-size:18px;font-weight:600;margin:0;flex:1}.sheet-head .icon-btn{width:36px;min-height:36px}.sheet-copy{font-size:13px;line-height:22px;color:var(--textSecondary);padding:0 20px 12px;margin:0}.sheet-row{display:flex;align-items:center;gap:12px;min-height:56px;padding:12px 20px;width:100%;background:transparent;border:0;border-bottom:1px solid var(--hairline);text-align:left}.sheet-row.selected{background:var(--bgRow)}.sheet-row .row-title{font-size:15px}.drawer-overlay{align-items:stretch}.drawer{position:relative;display:flex;flex-direction:column;width:84%;background:var(--bgElevated);padding:48px 0 20px;border-right:1px solid var(--border);overflow:auto}.drawer .sheet-head{padding:0 20px 14px}.drawer .sheet-head h2{font-size:20px}.drawer-label{font-size:11px;color:var(--textTertiary);padding:20px 20px 8px}.drawer-footer{margin-top:auto;padding:24px 20px 0;color:var(--textFaint);font-size:11px;line-height:19px}.pair-placeholder{margin:8px 20px 16px;padding:28px 20px;border:1px dashed var(--borderStrong);border-radius:12px;text-align:center;font-size:13px;color:var(--textSecondary);line-height:24px}
.workspace-rail,.config-row{display:flex;align-items:center;gap:7px;overflow:auto;scrollbar-width:none;flex-shrink:0;padding:5px 16px;border-bottom:1px solid var(--hairline)}.workspace-rail button,.config-row button{min-height:44px;flex-shrink:0;padding:8px 11px;font-size:12px;border:1px solid var(--border);background:var(--bgPillIdle);border-radius:18px;white-space:nowrap}.workspace-rail button[aria-pressed="true"]{background:var(--bgPill)}.config-row{padding:0 0 6px;border:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:7px;overflow:visible}.config-row button{min-height:36px;min-width:0;background:var(--bg);font-size:11px;width:100%;padding:7px 11px;overflow:hidden;text-overflow:ellipsis}.scroll{padding-bottom:var(--bottomClearance,180px)}.selection-search,.form-field{display:block;width:calc(100% - 40px);margin:0 20px 12px;padding:12px;min-height:44px;border:1px solid var(--border);border-radius:12px;background:var(--bgRow);color:var(--text);font-size:14px}.selection-search::placeholder,.form-field::placeholder{color:var(--textTertiary)}.form-label{display:block;margin:12px 20px 7px;font-size:12px;color:var(--textSecondary)}.form-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 20px 16px}.small-btn,.text-btn{min-height:44px}.workspace-entry{border-top:1px solid var(--hairline);padding:14px 20px}.workspace-entry .sheet-row{padding:0;border:0}.workspace-entry .row-sub{overflow-wrap:anywhere}.workspace-entry .form-field{margin:8px 0;width:100%}.workspace-entry .form-actions{margin:10px 0 0;justify-content:flex-start}.workspace-entry .sheet-copy{padding:8px 0}.confirm-box{padding:12px 20px;border-top:1px solid var(--hairline)}.confirm-box p{font-size:13px;line-height:22px;color:var(--textSecondary)}.confirm-box .form-actions{margin:10px 0 0}.sheet-error{margin:8px 20px;font-size:13px;line-height:21px;color:var(--danger)}.metrics-header{flex-shrink:0;padding:0 16px;border-bottom:1px solid var(--hairline)}.metrics-toggle{width:100%;min-height:44px;display:flex;gap:7px;flex-wrap:wrap;align-items:center;border:0;background:var(--bg);padding:7px 3px;font-size:11px;color:var(--textSecondary)!important;text-align:left}.metrics-details{max-height:160px;overflow:auto;background:var(--bg);padding:6px 3px 12px;font-size:12px}.metric-line{display:flex;justify-content:space-between;gap:10px;margin:6px 0;color:var(--textSecondary)}.metric-line span:last-child{color:var(--text)}.current-workspace{color:var(--textSecondary);font-size:12px;line-height:21px;padding:8px 20px}.sheet-row[disabled]{opacity:.45}.pill-target{font-size:10px;background:var(--bgPill);padding:3px 6px;border-radius:6px;white-space:nowrap}.composer-wrap{padding-top:8px;background:var(--bg)}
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
${ATTACHMENT_CSS}
${ACTIVITY_CSS}
`;

// Serialized into each generated page. No external scripts, fonts or network calls.
function previewRuntime(data, createActivityPreview, createAttachmentPreview) {
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const paths = {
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
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-4 0h8"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    gear: '<path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/>',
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
  const samples = [
    { id: "ui", title: "重构移动端 UI 布局", time: "刚刚", date: "今天", host: "NOMIT", workspaceId: "ws-app", presetId: "default", running: true, cwd: "…/dsh-mobie-control" },
    { id: "pair", title: "修复配对二维码解析", time: "12 分钟前", date: "今天", host: "NOMIT", workspaceId: "ws-app", presetId: "review", running: false, cwd: "…/dsh-mobie-control" },
    { id: "tools", title: "整理开发工具脚本", time: "38 分钟前", date: "今天", host: "NOMIT", workspaceId: "ws-tools", presetId: "default", running: false, cwd: "…/tools" },
    { id: "docs", title: "整理项目文档", time: "昨天 18:42", date: "昨天", host: "DAISY", workspaceId: "ws-docs", presetId: "plan", running: false, cwd: "…/workspace/docs" },
  ];
  const activity = createActivityPreview({ escapeHtml, icon, button });
  const attachments = createAttachmentPreview({ escapeHtml, icon });
  const phones = new Map();
  let currentState = data.state;
  let currentTheme = data.theme;
  function fresh(mode) {
    return { mode, state: currentState, currentHost: "NOMIT", scope: "all", search: false, query: "", route: currentState === "connected" ? data.route ?? null : null, overlay: data.overlay ?? null, pending: true, draft: "", messages: [], toast: "", toastTimer: null,
      sessions: samples.map((item) => ({ ...item })),
      workspaces: [
        { id: "ws-app", host: "NOMIT", title: "DSH Mobile", path: "D:\\dev\\agent_dev\\dsh-mobie-control" },
        { id: "ws-tools", host: "NOMIT", title: "开发工具", path: "D:\\dev\\agent_dev\\tools" },
        { id: "ws-docs", host: "DAISY", title: "文档", path: "/home/daisy/workspace/docs" },
      ], currentWorkspaceId: "ws-app", modelId: "codex", effort: "high", newPresetId: null,
      attachments: attachments.fresh(currentState === "connected" ? data.scenario : {}), activity: activity.fresh(),
      permissionId: "workspace-write", pendingPermissionId: null, selectionQuery: "", metricsExpanded: false, newWorkspaceId: null, phoneId: mode,
    };
  }
  function sheetRow(title, note, action, selected = false, iconName = "", disabled = false) {
    return `<button type="button" class="sheet-row ${selected ? "selected" : ""}" data-action="${action}"${disabled ? ' disabled aria-disabled="true"' : ""}${selected ? ' aria-current="true"' : ""}>${iconName ? icon(iconName, 18) : ""}<span class="row-main"><span class="row-title">${escapeHtml(title)}</span>${note ? `<span class="row-sub">${escapeHtml(note)}</span>` : ""}</span>${selected ? icon("check", 16) : ""}</button>`;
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
  const permissionOptions = [
    { id: "workspace-write", label: "工作区写入", sandbox: "workspace-write", approval: "ask", description: "示例权限预设：限制为工作区写入，需审批时询问。" },
    { id: "danger-full-access", label: "完全访问", sandbox: "danger-full-access", approval: "never", description: "示例权限预设：放开沙箱文件访问；需审批的请求自动拒绝，不是自动允许。" },
  ];
  const modelFor = (s) => modelOptions.find((option) => option.id === s.modelId) ?? modelOptions[0];
  const permissionFor = (s) => permissionOptions.find((option) => option.id === s.permissionId) ?? permissionOptions[0];
  const hostWorkspaces = (s) => s.workspaces.filter((workspace) => workspace.host === s.currentHost);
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
    return `<nav class="config-row" aria-label="会话配置"><button type="button" data-action="models" title="${escapeHtml(modelFor(s).label)}">模型 · ${escapeHtml(modelFor(s).label)} ▾</button><button type="button" data-action="permissions">权限 · ${escapeHtml(permissionFor(s).label)} ▾</button></nav>`;
  }
  function workspaceRail(s) {
    return `<nav class="workspace-rail" aria-label="当前工作区"><button type="button" data-action="workspaces" aria-label="当前工作区 ${escapeHtml(currentWorkspaceLabel(s))}，切换会同时用于会话列表和新会话">工作区 · ${escapeHtml(currentWorkspaceLabel(s))} ▾</button></nav>`;
  }
  function metricPanel(s) {
    const populated = s.route !== "new" || s.messages.length > 0;
    const values = populated ? { turns: "4", steps: "12", rate: "38.2", cache: "83.7%", context: "47,000", limit: "128,000", input: "56,320", output: "6,420", cached: "47,140" } : { turns: "—", steps: "—", rate: "—", cache: "—", context: "—", limit: "—", input: "—", output: "—", cached: "—" };
    const details = [["工作区", workspaceName(s, s.route === "new" ? s.newWorkspaceId : sessionFor(s)?.workspaceId)], ["Agent 预设（只读）", presetLabel(sessionPreset(s))], ["轮次 / 步数", `${values.turns} / ${values.steps}`], ["生成速度", `${values.rate} tok/s`], ["缓存命中率", values.cache], ["上下文", `${values.context} / ${values.limit}`], ["输入 / 输出 Token", `${values.input} / ${values.output}`], ["缓存 Token", values.cached]];
    return `<button type="button" class="metrics-toggle" data-action="metrics" aria-expanded="${s.metricsExpanded}" aria-label="展开或收起模拟会话指标"><span>Agent ${escapeHtml(presetLabel(sessionPreset(s)))}</span><span>轮次 ${values.turns} · 步数 ${values.steps}</span><span>${values.rate} tok/s</span><span>缓存 ${values.cache}</span><span>上下文 ${populated ? "47k / 128k" : "— / —"}</span>${icon(s.metricsExpanded ? "close" : "down", 11)}</button>${s.metricsExpanded ? `<div class="metrics-details">${details.map(([label, value]) => `<div class="metric-line"><span>${label}</span><span>${escapeHtml(value)}</span></div>`).join("")}<div class="row-sub">模拟快照；命中率为已提供字段，未按 Token 数量推算。— 表示尚无指标。</div></div>` : ""}`;
  }
  function overlayContent(s) {
    if (s.overlay === "activity" && s.route) return activity.overlay(s);
    const hostRows = ["NOMIT", "DAISY"].map((host) => sheetRow(host, s.state === "connected" ? "模拟设备 · 点击切换" : "未连接 · 点击模拟连接", `host:${host}`, s.scope === host, "laptop")).join("");
    if (s.overlay === "menu") return `<div class="overlay drawer-overlay"><button class="scrim" aria-label="关闭菜单" data-action="close"></button><aside class="drawer" role="dialog" aria-modal="true" aria-label="DSH 菜单"><div class="drawer-brand">${brandLockup(17)}<h2>DSH 控制台</h2><p>DeepSeek Harness 远程控制</p>${iconButton("close", "关闭菜单", "close")}</div><div class="drawer-label">已配对电脑</div>${s.state === "empty" ? '<p class="sheet-copy">尚未添加电脑</p>' : hostRows}${sheetRow("添加电脑", "扫码或手动配对", "pair", false, "plus")}<div class="drawer-label">控制</div>${sheetRow("审批与提问中心", s.pending ? "1 个模拟待处理项" : "暂无待处理项", "pending")}${sheetRow("设置", "主题与设备设置预览", "settings", false, "gear")}<div class="drawer-footer">DSH Mobile · 交互预览<br>所有设备与操作均为模拟数据。</div></aside></div>`;
    let title = "快速操作";
    let body = "";
    switch (s.overlay) {
      case "workspaces":
        title = "当前工作区";
        body = '<p class="sheet-copy">选择用于当前电脑会话列表和新会话的工作区。不会迁移已有会话。</p>' + selectionSearch(s, "搜索工作区") + hostWorkspaces(s).filter((workspace) => matchesSelection(s, workspace.title, workspace.path)).map((workspace) => sheetRow(workspace.title, workspace.path, `workspace-select:${workspace.id}`, currentWorkspace(s) === workspace.id)).join("") + sheetRow("未分组", "查看和新建未关联工作区的会话", "workspace-select:ungrouped", currentWorkspace(s) === null);
        break;
      case "models":
        title = "选择模型";
        body = '<p class="sheet-copy">模拟 provider / model 清单；真实选项由已连接的电脑提供。</p>' + selectionSearch(s, "搜索模型或提供商") + modelOptions.filter((option) => matchesSelection(s, option.label, option.description)).map((option) => sheetRow(option.label, option.description, `model-select:${option.id}`, s.modelId === option.id)).join("") + sheetRow(`推理力度 · ${effortLabels[s.effort]}`, "仅展示当前模拟模型支持的力度", "reasoning");
        break;
      case "reasoning":
        title = "推理力度";
        body = `<p class="sheet-copy">${escapeHtml(modelFor(s).label)} · 选项由模型支持情况决定。</p>` + modelFor(s).efforts.map((effort) => sheetRow(effortLabels[effort], `模拟值：${effort}`, `effort-select:${effort}`, s.effort === effort)).join("");
        break;
      case "new-presets":
        title = "新会话 Agent 预设";
        body = `<p class="sheet-copy">仅用于此手机在 ${escapeHtml(s.currentHost)} 上接下来新建的会话。已有会话的 Agent 预设保持不变。</p>` + selectionSearch(s, "搜索 Agent 预设") + sheetRow("跟随电脑默认", `当前默认：${presetLabel(desktopPreset(s))}`, "new-preset-select:desktop", preferredPreset(s) === "desktop") + presetOptions.filter((option) => matchesSelection(s, option.label, option.description)).map((option) => sheetRow(option.label, option.description, `new-preset-select:${option.id}`, preferredPreset(s) === option.id)).join("");
        break;
      case "permissions":
        title = "权限预设";
        body = '<p class="sheet-copy">以下为示例权限预设，由电脑实际清单决定。沙箱限制与审批策略分别显示，切换需要确认。</p>' + permissionOptions.map((option) => sheetRow(option.label, `${option.description} 沙箱 ${option.sandbox} / 审批 ${option.approval}`, `permission-request:${option.id}`, s.permissionId === option.id)).join("");
        break;
      case "permission-confirm": {
        const permission = permissionOptions.find((option) => option.id === s.pendingPermissionId);
        if (!permission) { s.overlay = "permissions"; return overlayContent(s); }
        title = "确认切换权限";
        body = `<div class="confirm-box"><b>${escapeHtml(permission.label)}</b><p>沙箱：${permission.sandbox}<br>审批：${permission.approval}</p><p>${permission.id === "danger-full-access" ? "完全访问放开沙箱文件访问边界。此示例同时使用 never 审批策略：需要人工审批的请求会自动拒绝，不会自动获准。" : "工作区写入限制文件写入范围；此示例使用 ask 策略，在需要审批时发起询问。"}</p><p>仅修改当前模拟会话配置，不会修改真实电脑权限。</p><div class="form-actions">${button("确认切换", "permission-confirm", "primary")}${button("取消", "permissions")}</div></div>`;
        break;
      }
      case "quick":
        body = sheetRow("新建会话", `在「${currentWorkspaceLabel(s)}」开始新的模拟会话`, "new", false, "plus") + sheetRow("扫码添加电脑", "展示配对说明", "pair", false, "laptop") + sheetRow("手动输入配对", "展示配对说明", "pair") + sheetRow("电脑设置与管理", "查看模拟连接信息", "settings", false, "gear");
        break;
      case "commands":
        title = "快捷控制";
        body = '<p class="sheet-copy">点击填入一条模拟指令；不会录音或调用麦克风。</p>' + sheetRow("汇报当前进度", "填入指令框", "preset:汇报当前进度") + sheetRow("继续执行", "填入指令框", "preset:继续执行") + sheetRow("停止当前任务", "仅展示模拟反馈", "stop");
        break;
      case "pair":
        title = "添加电脑";
        body = '<p class="sheet-copy">在电脑端打开 DSH Mobile bridge，生成配对二维码，再用手机扫描。</p><div class="pair-placeholder">二维码扫描 / 手动输入配对入口<br>此处为交互示意，不会访问相机或真实配对。</div>' + sheetRow("返回控制页", "切换到未连接的模拟设备", "demo-pair", false, "laptop");
        break;
      case "pending":
        title = "审批与提问中心";
        body = s.pending ? pendingCard() : '<p class="sheet-copy">本次预览中的模拟审批已处理。</p>';
        break;
      case "settings":
        title = "设置";
        body = `<p class="sheet-copy">仅修改本预览的显示与新会话偏好，不会修改真实 App 或电脑设置。</p><div class="drawer-label">${escapeHtml(s.currentHost)} · 新会话</div>` + sheetRow("新会话 Agent 预设", preferredPreset(s) === "desktop" ? `跟随电脑默认 · ${presetLabel(desktopPreset(s))}` : presetLabel(preferredPreset(s)), "new-presets", false) + '<p class="sheet-copy">预设偏好按模拟手机和电脑分别保存，只用于之后创建的新会话。已有会话的预设可在顶部上下文信息中查看。</p><div class="drawer-label">外观</div>' + sheetRow("深色模式", "黑色画布与中性灰控件", "theme:dark", s.mode === "dark") + sheetRow("浅色模式", "白色画布与中性灰控件", "theme:light", s.mode === "light") + sheetRow("断开当前电脑", "切换到模拟离线状态", "disconnect");
        break;
      default:
        return "";
    }
    return `<div class="overlay"><button class="scrim" aria-label="关闭弹层" data-action="close"></button><section class="sheet" role="dialog" aria-modal="true" aria-label="${title}"><div class="grabber"></div><div class="sheet-head"><h2>${title}</h2>${iconButton("close", "关闭弹层", "close")}</div>${body}</section></div>`;
  }
  function pendingCard() {
    return `<div class="pending"><div class="pending-head"><span>审批 · 需要确认</span><span>刚刚</span></div><b>运行项目构建</b><code>pnpm build</code><div class="actions">${button("拒绝", "reject")}${button("允许一次", "approve", "primary")}</div></div>`;
  }
  function homeContent(s) {
    if (s.state === "empty") return `<p class="intro">连接到你的电脑，以加载最近的会话并远程控制 Agent。</p><div class="empty">${icon("laptop", 34)}<b>尚未配对电脑</b><p>在电脑上打开 DSH Mobile bridge，生成二维码后用手机扫描即可配对。</p>${button("扫码添加电脑", "pair", "primary")}</div>`;
    if (s.state === "offline") return `<p class="intro">连接到你的电脑，以加载最近的对话串。</p>${["NOMIT", "DAISY"].filter((host) => s.scope === "all" || s.scope === host).map((host) => `<div class="row"><span class="row-main"><span class="row-title">无法连接 · ${host}</span><span class="row-sub">离线</span></span>${button("重试", `host:${host}`)}</div>`).join("")}`;
    const visible = s.sessions.filter((session) => session.host === s.currentHost &&
      (session.workspaceId ?? null) === currentWorkspace(s) &&
      `${session.title} ${session.cwd}`.toLowerCase().includes(s.query.toLowerCase()));
    let lastDate = "";
    const rows = visible.map((session) => {
      const date = lastDate !== session.date ? `<div class="date">${session.date}</div>` : "";
      lastDate = session.date;
      return `${date}<button type="button" class="row" data-action="session:${session.id}"><span class="row-main"><span class="row-top"><span class="row-title">${session.title}</span>${session.running ? '<span class="badge">运行中</span>' : ""}</span><span class="row-sub">${session.time} · ${session.cwd}</span></span><span class="chev">${icon("chevron", 14)}</span></button>`;
    }).join("");
    return `<div class="connection-line"><i class="dot online"></i><strong>${s.currentHost}</strong><span>已连接 · 模拟</span><button type="button" class="text-btn" data-action="settings">管理</button></div>${s.pending ? `<div class="section-head"><h2>待处理 · 1</h2></div>${pendingCard()}` : ""}<div class="section-head"><h2>会话 · ${visible.length}</h2>${button("+ 新建", "new")}</div>${rows || '<div class="no-results">没有匹配的会话。</div>'}`;
  }
  function conversation(s) {
    const selected = s.sessions.find((session) => session.id === s.route);
    const title = selected?.title ?? "新会话";
    const initialMessages = s.route === "new" ? [] : [
      { user: true, text: `继续处理「${title}」，先告诉我目前进度。` },
      { user: false, text: "已完成主要改动，正在检查剩余事项。你可以继续发送指令，或返回列表处理审批。\n\n这段对话是模拟内容，用于查看会话页面与返回交互。" },
    ];
    return `<div class="conversation"><p class="note">模拟会话 · 非真实电脑消息</p>${[...initialMessages, ...s.messages].map((message) => `<div class="message ${message.user ? "user" : "assistant"}">${message.user ? "" : replySignature(conversationAvatarState(s))}${attachments.message(message.attachments)}${escapeHtml(message.text)}</div>`).join("")}</div>`;
  }
  /**
   * Avatar state for the simulated conversation, derived from the same shared
   * rule list the app uses so both surfaces label the reply identically.
   */
  function conversationAvatarState(s) {
    return avatarForSignals({
      offline: s.state !== "connected",
      pendingApproval: s.pending === true,
      pendingQuestion: false,
      failed: false,
      searching: false,
      reasoning: false,
      streaming: false,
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
    root.setAttribute("aria-label", `${s.mode === "dark" ? "深色" : "浅色"} Codex 模拟预览`);
    const selected = s.sessions.find((session) => session.id === s.route);
    root.innerHTML = `<div class="status"><span>9:41</span><span class="signals">▰ ▰ ▰ &nbsp; ▰</span></div><header class="appbar">${iconButton(s.route ? "back" : "menu", s.route ? "返回会话列表" : "打开菜单", s.route ? "back" : "menu")}${s.route ? `<span class="title-avatar" aria-label="当前会话标题">${escapeHtml(selected?.title ?? "新会话")}</span>` : `<span class="title-avatar" aria-label="DeepSeek Harness">${whaleAvatar(homeAvatarState(s), 40)}</span>`}${iconButton("search", "搜索会话", "search")}</header>${s.search && !s.route ? `<div class="searchbar"><input type="search" aria-label="搜索模拟会话" placeholder="搜索会话或工作目录" value="${escapeHtml(s.query)}" data-search>${iconButton("close", "关闭搜索", "search-close")}</div>` : ""}${s.route ? "" : `<nav class="rail" aria-label="选择电脑"><button type="button" class="chip" data-action="scope:all" aria-pressed="${s.scope === "all"}">全部</button>${s.state === "empty" ? "" : ["NOMIT", "DAISY"].map((host) => `<button type="button" class="chip" data-action="scope:${host}" aria-pressed="${s.scope === host}"><i class="dot ${s.state === "connected" ? "online" : ""}"></i>${icon("laptop", 15)}${host}</button>`).join("")}<button type="button" class="chip add" data-action="pair" aria-label="添加电脑">${icon("plus", 16)}</button></nav>`}${s.state === "connected" && !s.route ? workspaceRail(s) : ""}${s.route ? `<div class="metrics-header">${metricPanel(s)}</div>${activity.strip(s)}` : ""}<main class="scroll">${s.route ? conversation(s) : homeContent(s)}</main>${attachments.composer(s, configPills(s))}<div class="home-indicator"></div>${s.toast ? `<div class="toast" role="status">${escapeHtml(s.toast)}</div>` : ""}${s.overlay ? overlayContent(s) : ""}`;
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
    const handled = name.startsWith("activity") ? activity.action(s, name)
      : name.startsWith("attachment") ? attachments.action(s, name) : false;
    if (handled) {
      if (typeof handled === "string") notify(root, handled); else render(root, true);
      if (s.overlay) root.querySelector("[role=dialog] button")?.focus();
      return;
    }
    const [kind, value] = name.split(":");
    if (["session", "back", "new", "disconnect"].includes(kind) || (["host", "scope"].includes(kind) && value !== "all" && value !== s.currentHost)) {
      s.attachments = attachments.fresh(); s.activity = activity.fresh(); s.draft = ""; s.overlay = null;
    }
    switch (kind) {
      case "workspaces": case "models": case "reasoning": case "permissions":
        if (s.state !== "connected") { notify(root, "请先连接模拟电脑；此预览不会调用真实接口。"); return; }
        s.selectionQuery = ""; s.overlay = kind; break;
      case "new-presets":
        s.selectionQuery = ""; s.overlay = "new-presets"; break;
      case "workspace-select":
        if (value !== "ungrouped" && !hostWorkspaces(s).some((workspace) => workspace.id === value)) return;
        s.currentWorkspaceId = value;
        s.overlay = null;
        notify(root, `当前工作区：${currentWorkspaceLabel(s)}。列表与新会话同步使用此工作区，已有会话不会迁移。`); return;
      case "model-select": {
        const model = modelOptions.find((option) => option.id === value);
        if (!model) return;
        s.modelId = value;
        if (!model.efforts.includes(s.effort)) s.effort = model.efforts[0];
        s.selectionQuery = ""; s.overlay = "models"; break;
      }
      case "effort-select":
        if (!modelFor(s).efforts.includes(value)) return;
        s.effort = value; s.overlay = "models"; break;
      case "new-preset-select":
        if (!choosePresetPreference(s, value)) return;
        s.overlay = "settings";
        notify(root, "已保存此手机与电脑的新会话预设偏好，已有会话的预设保持不变。"); return;
      case "permission-request":
        if (!permissionOptions.some((option) => option.id === value)) return;
        s.pendingPermissionId = value; s.overlay = "permission-confirm"; break;
      case "permission-confirm":
        if (!permissionOptions.some((option) => option.id === s.pendingPermissionId)) return;
        s.permissionId = s.pendingPermissionId; s.pendingPermissionId = null; s.overlay = null;
        notify(root, "已切换模拟权限预设；未修改真实电脑的沙箱或审批策略。"); return;
      case "metrics": s.metricsExpanded = !s.metricsExpanded; break;
      case "menu": case "quick": case "commands": case "pair": case "settings": case "pending": s.overlay = kind; break;
      case "close": s.overlay = null; break;
      case "scope":
        s.scope = value;
        if (value !== "all") { s.currentHost = value; s.state = "connected"; s.draft = ""; s.currentWorkspaceId = hostWorkspaces(s)[0]?.id ?? "ungrouped"; }
        break;
      case "host":
        s.scope = value;
        if (value !== "all") { s.currentHost = value; s.state = "connected"; s.draft = ""; s.currentWorkspaceId = hostWorkspaces(s)[0]?.id ?? "ungrouped"; }
        s.overlay = null; break;
      case "disconnect": s.state = "offline"; s.overlay = null; s.route = null; break;
      case "demo-pair": s.state = "offline"; s.overlay = null; break;
      case "search": s.route = null; s.search = !s.search; break;
      case "search-close": s.search = false; s.query = ""; break;
      case "theme": s.mode = value; s.overlay = null; break;
      case "session": s.route = value; s.messages = []; s.search = false; s.metricsExpanded = false; break;
      case "back": s.route = null; break;
      case "session-info": notify(root, "当前是模拟会话，仅用于交互预览。"); return;
      case "new":
        s.overlay = null;
        if (s.state !== "connected") { notify(root, "请先选择已连接状态，或点击设备模拟连接。"); return; }
        s.route = "new"; s.messages = []; s.newWorkspaceId = currentWorkspace(s); s.newPresetId = newSessionPreset(s); s.metricsExpanded = false; break;
      case "approve": case "reject":
        s.pending = false; s.overlay = null; notify(root, kind === "approve" ? "模拟审批：已选择允许一次，未发送到电脑。" : "模拟审批：已选择拒绝，未发送到电脑。"); return;
      case "preset": s.draft = value; s.overlay = null; break;
      case "stop": s.overlay = null; notify(root, "模拟停止操作，未发送到电脑。"); return;
      default: return;
    }
    render(root, true);
    if (kind === "search" && s.search) root.querySelector("[data-search]")?.focus();
    else if (s.overlay) root.querySelector("[role=dialog] button")?.focus();
  }
  function mount() {
    const container = document.querySelector("[data-phones]");
    for (const s of phones.values()) clearTimeout(s.toastTimer);
    phones.clear();
    const modes = currentTheme === "both" ? ["dark", "light"] : [currentTheme];
    container.innerHTML = modes.map((mode) => `<div><div class="caption">${mode === "dark" ? "深色模式 / DARK" : "浅色模式 / LIGHT"}</div><section class="phone" data-phone="${mode}"></section></div>`).join("");
    container.querySelectorAll("[data-phone]").forEach((root) => {
      phones.set(root, fresh(root.dataset.phone));
      render(root);
      root.addEventListener("click", (event) => {
        const target = event.target.closest("[data-action]");
        if (target && root.contains(target)) action(root, target.dataset.action);
      });
      root.addEventListener("input", (event) => {
        const s = phones.get(root);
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
        const s = phones.get(root);
        const content = s.draft.trim();
        if (!attachments.canSend(s)) return;
        if (s.state !== "connected") { notify(root, "电脑未连接。此预览不会发送真实指令。"); return; }
        if (!s.route) { s.route = "new"; s.messages = []; s.newWorkspaceId = currentWorkspace(s); s.newPresetId = newSessionPreset(s); s.metricsExpanded = false; }
        const selectedAttachments = attachments.take(s);
        s.messages.push({ user: true, text: content, attachments: selectedAttachments }, { user: false, text: "模拟回复：已展示这条消息及附件，未上传或发送到真实电脑。" });
        s.draft = "";
        render(root);
        const scroll = root.querySelector(".scroll");
        scroll.scrollTop = scroll.scrollHeight;
      });
      root.addEventListener("keydown", (event) => {
        const s = phones.get(root);
        if (event.key === "Escape") { s.overlay = null; s.attachments.dockOpen = false; render(root, true); }
        if (event.key === "Tab" && s.overlay) {
          const controls = [...root.querySelectorAll('[role=dialog] button:not(:disabled),[role=dialog] input:not(:disabled)')];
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
  mount();
}

function documentHtml(state, theme, single = false, route = null, overlay = null, scenario = {}) {
  const controls = `<div class="toolbar"><nav class="control-group" aria-label="切换模拟连接状态"><button data-state="connected">已连接</button><button data-state="offline">未连接</button><button data-state="empty">首次配对</button></nav><nav class="control-group" aria-label="切换预览主题"><button data-theme="both">深浅对照</button><button data-theme="dark">深色</button><button data-theme="light">浅色</button></nav></div>`;
  const body = single ? '<div class="single" data-phones></div>' : `<div class="page"><div class="page-head"><div><h1>DSH · 移动远程控制</h1><p>试试「＋」附件菜单、会话活动、当前工作区，以及设置里的新会话 Agent 预设。</p></div><span class="tag">模拟数据 · HTML 预览</span></div><nav class="preview-links" aria-label="预览场景"><a href="preview.html">控制页</a><a href="preview-chat.html">会话</a><a href="preview-attachments.html">附件选择</a><a href="preview-activity.html">会话活动</a><a href="preview-settings.html">设置</a></nav>${controls}<div class="previews" data-phones></div><p class="footnote">按 App 共用配色与同一份品牌资源重画的交互示意，非 Android 原生截图。<br>设备、工作区、模型、预设、权限、指标与消息均为模拟，不会连接电脑、修改权限或访问文件。</p></div>`;
  const data = JSON.stringify({ palettes: CODEX_COLORS, state, theme, route, overlay, scenario, brand: BRAND_DATA, avatars: AVATAR_STATES, avatarRules: AVATAR_RULES, assets: ASSET_URLS });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DSH · 移动远程控制预览</title><style>${css}</style></head><body>${body}<script>(${previewRuntime.toString()})(${data},${createActivityPreview.toString()},${createAttachmentPreview.toString()});</script></body></html>`;
}

const out = resolve(here, "out");
await mkdir(out, { recursive: true });
// Regenerate every state/scheme so all existing shareable URLs stay current.
for (const state of ["connected", "offline", "empty"]) {
  for (const mode of ["dark", "light"]) {
    await writeFile(resolve(out, `control-${state}-${mode}.html`), documentHtml(state, mode, true), "utf8");
  }
}
await writeFile(resolve(out, "preview.html"), documentHtml(initialState, "both"), "utf8");
await writeFile(resolve(out, "preview-chat.html"), documentHtml("connected", "both", false, "pair"), "utf8");
await writeFile(resolve(out, "preview-settings.html"), documentHtml("connected", "both", false, null, "settings"), "utf8");
await writeFile(resolve(out, "preview-attachments.html"), documentHtml("connected", "both", false, "pair", null, { dockOpen: true, attachments: ["library", "files"] }), "utf8");
await writeFile(resolve(out, "preview-activity.html"), documentHtml("connected", "both", false, "pair", "activity"), "utf8");
// Keep the original unthemed file links current as aliases of the dark pages.
for (const state of ["connected", "offline", "empty"]) {
  await writeFile(resolve(out, `control-${state}.html`), documentHtml(state, "dark", true), "utf8");
}
console.log(resolve(out, "preview.html"));
console.log(resolve(out, "preview-chat.html"));
console.log(resolve(out, "preview-attachments.html"));
console.log(resolve(out, "preview-activity.html"));
console.log("Generated fourteen simulated pages: six state/themes, three legacy aliases, and five scenario previews.");
