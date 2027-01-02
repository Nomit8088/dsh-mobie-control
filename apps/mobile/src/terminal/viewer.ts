/**
 * Offline WebView runtime for CET-085 interactive terminal.
 *
 * Bundled into `terminal.generated.ts` by `apps/mobile/tools/build-terminal.mjs`.
 * Communicates with React Native over `window.ReactNativeWebView.postMessage`
 * authenticated with a per-mount random nonce.
 */
import { TerminalEmulator, resolveColorCss } from "./emulator.ts";

interface HostConfig {
  nonce: string;
  theme: {
    background: string;
    foreground: string;
    cursor: string;
    cursorText: string;
    selection: string;
    ansi: readonly string[];
  };
  fontSize: number;
  lineHeight: number;
  cursorStyle: "bar" | "block" | "underline";
  writable: boolean;
}

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(msg: string): void };
    __CETUS_TERMINAL_RECEIVE__?: (msg: unknown) => void;
    __CETUS_TERMINAL_NONCE__?: string;
  }
}

const nonce = window.__CETUS_TERMINAL_NONCE__ ?? "";
let currentTheme: HostConfig["theme"] = {
  background: "#111318",
  foreground: "#E6EAF2",
  cursor: "#60A5FA",
  cursorText: "#0B0D12",
  selection: "rgba(96, 165, 250, 0.25)",
  ansi: [
    "#1E222B", "#F87171", "#4ADE80", "#FBBF24", "#60A5FA", "#C084FC", "#22D3EE", "#D1D5DB",
    "#6B7280", "#FCA5A5", "#86EFAC", "#FDE68A", "#93C5FD", "#D8B4FE", "#67E8F9", "#F9FAFB",
  ],
};
let currentFontSize = 13.5;
let currentLineHeight = 20;
let currentCursorStyle: HostConfig["cursorStyle"] = "bar";
let currentWritable = true;

function post(payload: Record<string, unknown>): void {
  window.ReactNativeWebView?.postMessage(JSON.stringify({ nonce, ...payload }));
}

const emu = new TerminalEmulator({
  cols: 80,
  rows: 24,
  scrollback: 2000,
  onReply: (data) => post({ type: "reply", data }),
  onTitleChange: (title) => post({ type: "title", title }),
});

const rootEl = document.getElementById("term-root")!;
const screenEl = document.getElementById("term-screen")!;
const measureEl = document.getElementById("term-measure")!;
const inputEl = document.getElementById("term-input") as HTMLTextAreaElement;

let renderScheduled = false;
let autoScroll = true;
let lastCols = 0;
let lastRows = 0;

function applyVisualConfig(): void {
  document.documentElement.style.setProperty("--term-bg", currentTheme.background);
  document.documentElement.style.setProperty("--term-fg", currentTheme.foreground);
  document.documentElement.style.setProperty("--term-cursor", currentTheme.cursor);
  document.documentElement.style.setProperty("--term-cursor-text", currentTheme.cursorText);
  document.documentElement.style.setProperty("--term-selection", currentTheme.selection);
  document.documentElement.style.setProperty("--term-font-size", `${currentFontSize}px`);
  document.documentElement.style.setProperty("--term-line-height", `${currentLineHeight}px`);
}

function measureAndResize(forceEmit = false): void {
  const rect = rootEl.getBoundingClientRect();
  const cellRect = measureEl.getBoundingClientRect();
  const charW = cellRect.width > 0 ? cellRect.width / 10 : currentFontSize * 0.6;
  const lineH = currentLineHeight;
  const availW = Math.max(120, rect.width - 20);
  const availH = Math.max(80, rect.height - 16);
  const cols = Math.max(20, Math.min(240, Math.floor(availW / charW)));
  const rows = Math.max(6, Math.min(120, Math.floor(availH / lineH)));
  if (cols !== lastCols || rows !== lastRows || forceEmit) {
    lastCols = cols;
    lastRows = rows;
    emu.resize(cols, rows);
    scheduleRender();
    post({ type: "resize", cols, rows });
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderNow(): void {
  renderScheduled = false;
  const { lines, cursorRow, cursorCol, cursorVisible } = emu.getAllRenderLines();
  const ansi = currentTheme.ansi;
  const parts: string[] = new Array(lines.length);

  for (let r = 0; r < lines.length; r++) {
    const line = lines[r]!;
    const isCursorLine = cursorVisible && r === cursorRow;
    let html = "";
    let colPos = 0;

    for (const span of line.spans) {
      let fg = resolveColorCss(span.fg, ansi);
      let bg = resolveColorCss(span.bg, ansi);
      if (span.inverse) {
        const tmp = fg ?? currentTheme.foreground;
        fg = bg ?? currentTheme.background;
        bg = tmp;
      }
      let style = "";
      if (fg) style += `color:${fg};`;
      if (bg) style += `background:${bg};`;
      if (span.bold) style += "font-weight:700;";
      if (span.dim) style += "opacity:0.65;";
      if (span.italic) style += "font-style:italic;";
      if (span.underline && span.strike) style += "text-decoration:underline line-through;";
      else if (span.underline) style += "text-decoration:underline;";
      else if (span.strike) style += "text-decoration:line-through;";

      if (isCursorLine && cursorCol >= colPos && cursorCol < colPos + span.text.length) {
        const idx = cursorCol - colPos;
        const before = span.text.slice(0, idx);
        const at = span.text[idx] ?? " ";
        const after = span.text.slice(idx + 1);
        const cursorCls = `term-cur term-cur-${currentCursorStyle}`;
        const inner = `${escapeHtml(before)}<span class="${cursorCls}">${escapeHtml(at)}</span>${escapeHtml(after)}`;
        html += style ? `<span style="${style}">${inner}</span>` : inner;
      } else {
        const safe = escapeHtml(span.text);
        html += style ? `<span style="${style}">${safe}</span>` : safe;
      }
      colPos += span.text.length;
    }

    if (isCursorLine && cursorCol >= colPos) {
      const pad = " ".repeat(Math.max(0, cursorCol - colPos));
      const cursorCls = `term-cur term-cur-${currentCursorStyle}`;
      html += `${pad}<span class="${cursorCls}"> </span>`;
    }

    parts[r] = `<div class="term-line">${html || " "}</div>`;
  }

  screenEl.innerHTML = parts.join("");
  if (autoScroll) {
    rootEl.scrollTop = rootEl.scrollHeight;
  }
}

function scheduleRender(): void {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(renderNow);
}

rootEl.addEventListener("scroll", () => {
  const distanceFromBottom = rootEl.scrollHeight - rootEl.scrollTop - rootEl.clientHeight;
  autoScroll = distanceFromBottom < currentLineHeight * 2;
}, { passive: true });

rootEl.addEventListener("click", () => {
  const sel = window.getSelection();
  if (sel && sel.toString().length > 0) return;
  if (currentWritable) {
    inputEl.focus();
  }
});

let composing = false;
inputEl.addEventListener("compositionstart", () => { composing = true; });
inputEl.addEventListener("compositionend", () => {
  composing = false;
  if (inputEl.value) {
    post({ type: "input", data: inputEl.value, typed: true });
    inputEl.value = "";
  }
});
inputEl.addEventListener("input", () => {
  if (composing) return;
  if (inputEl.value) {
    post({ type: "input", data: inputEl.value, typed: true });
    inputEl.value = "";
  }
});
inputEl.addEventListener("keydown", (event: KeyboardEvent) => {
  if (composing) return;
  if (event.key === "Enter") {
    event.preventDefault();
    post({ type: "input", data: "\r", typed: true });
  } else if (event.key === "Backspace") {
    event.preventDefault();
    post({ type: "input", data: "\x7f", typed: true });
  } else if (event.key === "Tab") {
    event.preventDefault();
    post({ type: "input", data: "\t", typed: true });
  } else if (event.key === "Escape") {
    event.preventDefault();
    post({ type: "input", data: "\x1b", typed: true });
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    post({ type: "input", data: emu.getState().applicationCursor ? "\x1bOA" : "\x1b[A", typed: true });
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    post({ type: "input", data: emu.getState().applicationCursor ? "\x1bOB" : "\x1b[B", typed: true });
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    post({ type: "input", data: emu.getState().applicationCursor ? "\x1bOC" : "\x1b[C", typed: true });
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    post({ type: "input", data: emu.getState().applicationCursor ? "\x1bOD" : "\x1b[D", typed: true });
  }
});

window.__CETUS_TERMINAL_RECEIVE__ = (raw: unknown) => {
  if (!raw || typeof raw !== "object") return;
  const msg = raw as Record<string, unknown>;
  switch (msg.type) {
    case "config": {
      if (msg.theme && typeof msg.theme === "object") {
        currentTheme = msg.theme as HostConfig["theme"];
      }
      if (typeof msg.fontSize === "number") currentFontSize = msg.fontSize;
      if (typeof msg.lineHeight === "number") currentLineHeight = msg.lineHeight;
      if (msg.cursorStyle === "bar" || msg.cursorStyle === "block" || msg.cursorStyle === "underline") {
        currentCursorStyle = msg.cursorStyle;
      }
      if (typeof msg.writable === "boolean") currentWritable = msg.writable;
      applyVisualConfig();
      requestAnimationFrame(() => measureAndResize(false));
      scheduleRender();
      break;
    }
    case "snapshot": {
      emu.reset();
      if (typeof msg.cols === "number" && typeof msg.rows === "number") {
        emu.resize(msg.cols, msg.rows);
      }
      if (typeof msg.screen === "string" && msg.screen.length > 0) {
        emu.write(msg.screen);
      }
      autoScroll = true;
      scheduleRender();
      break;
    }
    case "output": {
      if (typeof msg.data === "string" && msg.data.length > 0) {
        emu.write(msg.data);
        scheduleRender();
      }
      break;
    }
    case "clear": {
      emu.reset();
      autoScroll = true;
      scheduleRender();
      break;
    }
    case "focus": {
      if (currentWritable) inputEl.focus();
      break;
    }
    case "blur": {
      inputEl.blur();
      break;
    }
  }
};

window.addEventListener("resize", () => measureAndResize(false));
applyVisualConfig();
requestAnimationFrame(() => {
  measureAndResize(true);
  post({ type: "ready", cols: lastCols || 80, rows: lastRows || 24 });
});
