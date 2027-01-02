/**
 * Offline HTML shell for the CET-085 terminal WebView.
 *
 * Zero external resources, strict CSP (`default-src 'none'`), and per-mount
 * random nonce injected before the bundled offline viewer executes.
 */
import { terminalViewerJavaScript } from "./terminal.generated.ts";
import type { TerminalPalette } from "../theme/terminal-themes.ts";

export function buildTerminalDocument(options: {
  nonce: string;
  palette: TerminalPalette;
  fontSize: number;
  lineHeight: number;
}): string {
  const { nonce, palette, fontSize, lineHeight } = options;
  const safeScript = terminalViewerJavaScript.replace(/<\/script/gi, "<\\/script");
  const safeNonce = JSON.stringify(nonce);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none';">
<style>
:root {
  --term-bg: ${palette.background};
  --term-fg: ${palette.foreground};
  --term-cursor: ${palette.cursor};
  --term-cursor-text: ${palette.cursorText};
  --term-selection: ${palette.selection};
  --term-font-size: ${fontSize}px;
  --term-line-height: ${lineHeight}px;
}
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--term-bg);
  color: var(--term-fg);
  font-family: ui-monospace, "JetBrains Mono", "Cascadia Mono", "SFMono-Regular", Menlo, Consolas, monospace;
}
#term-root {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 10px 14px;
  -webkit-overflow-scrolling: touch;
  user-select: text;
  -webkit-user-select: text;
}
#term-screen {
  font-size: var(--term-font-size);
  line-height: var(--term-line-height);
  white-space: pre;
  word-break: normal;
  tab-size: 8;
}
::selection {
  background: var(--term-selection);
}
.term-line {
  min-height: var(--term-line-height);
  height: var(--term-line-height);
}
.term-cur {
  display: inline-block;
  position: relative;
  vertical-align: top;
}
.term-cur-block {
  background: var(--term-cursor);
  color: var(--term-cursor-text) !important;
  border-radius: 1.5px;
}
.term-cur-bar {
  box-shadow: inset 2px 0 0 0 var(--term-cursor);
}
.term-cur-underline {
  box-shadow: inset 0 -2px 0 0 var(--term-cursor);
}
#term-measure {
  position: fixed;
  top: -9999px;
  left: -9999px;
  visibility: hidden;
  white-space: pre;
  font-size: var(--term-font-size);
  line-height: var(--term-line-height);
}
#term-input {
  position: fixed;
  top: -200px;
  left: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
  border: 0;
  padding: 0;
  resize: none;
}
</style>
</head>
<body>
<div id="term-root"><div id="term-screen"></div></div>
<span id="term-measure">MMMMMMMMMM</span>
<textarea id="term-input" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="send"></textarea>
<script>window.__CETUS_TERMINAL_NONCE__=${safeNonce};${safeScript}</script>
</body>
</html>`;
}
