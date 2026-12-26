import { parseMarkdown, type MarkdownInline, type MarkdownNode } from "./markdown.ts";

function inline(nodes: MarkdownInline[]): string {
  return nodes.map(node => "content" in node ? node.content : inline(node.children)).join("");
}

function blocks(nodes: MarkdownNode[]): string {
  return nodes.map(node => {
    switch (node.type) {
      case "heading": case "paragraph": return inline(node.children);
      case "code": return node.rawContent ?? node.content;
      case "quote": return blocks(node.children);
      case "list": return node.items.map(item => blocks(item.children)).join("\n");
      case "table": return [node.header, ...node.rows].map(row => row.map(inline).join("\t")).join("\n");
      case "rule": return "";
    }
  }).join("\n\n");
}

/** DOM and JS both count UTF-16 offsets. Normalize before constructing the single text node. */
export function selectionText(value: string, plain = false) {
  return (plain ? value : blocks(parseMarkdown(value)) || value).replace(/\r\n?/g, "\n").replace(/\0/g, "�");
}

export function selectionDocument(value: string, nonce: string, size: number, ink: string) {
  const escaped = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">body{margin:16px;color:${ink};font:${size}px/1.65 sans-serif;white-space:pre-wrap;overflow-wrap:anywhere}::selection{background:rgba(75,144,245,.36)}</style><body><div dir="auto">${escaped}</div>
<script nonce="${nonce}">
const textNode = document.querySelector('div').firstChild;
document.addEventListener('selectionchange', () => {
  const s = getSelection();
  const local = !s.isCollapsed && s.anchorNode === textNode && s.focusNode === textNode;
  window.ReactNativeWebView.postMessage(local ? s.anchorOffset + ',' + s.focusOffset : '');
});
</script>`;
}

/** Web content may identify a range, never supply a message or invoke either action. */
export function selectedFragment(value: string, data: string) {
  const offsets = /^(\d{1,9}),(\d{1,9})$/.exec(data);
  if (!offsets) return "";
  const a = Number(offsets[1]), b = Number(offsets[2]);
  const start = Math.min(a, b), end = Math.max(a, b);
  if (end > value.length || /[\uDC00-\uDFFF]/.test(value.charAt(start) + value.charAt(end))) return "";
  return value.slice(start, end);
}

/** Map offsets in the single normalized DOM node back to the original Markdown. */
export function sourceSelection(source: string, data: string) {
  const normalized = selectionText(source, true);
  if (!selectedFragment(normalized, data)) return null;
  const [lower, upper] = data.split(",").map(Number).sort((a,b) => a - b);
  let start = lower!, end = upper!;
  for (const match of normalized.matchAll(/\n/g)) {
    if (match.index >= upper!) break;
    if (source.startsWith("\r\n", match.index + end - upper!)) {
      end++;
      if (match.index < lower!) start++;
    }
  }
  // Android WebView normally expands a selection to graphemes. Never quote half of one.
  if (typeof Intl.Segmenter === "function") {
    const segments = new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(source);
    start = segments.containing(start)?.index ?? start;
    const last = segments.containing(end - 1);
    if (last) end = last.index + last.segment.length;
  }
  return { start, value: source.slice(start, end) };
}
