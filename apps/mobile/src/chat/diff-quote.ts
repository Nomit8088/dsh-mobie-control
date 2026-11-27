export interface DiffQuotedLine {
  readonly prefix: "+" | "-" | " ";
  readonly oldLine?: number | undefined;
  readonly newLine?: number | undefined;
  readonly content: string;
}

export interface DiffLineSelection {
  readonly path: string;
  readonly lines: readonly DiffQuotedLine[];
}

export interface DiffLineRange {
  readonly start: number;
  readonly end: number;
  readonly oldOnly: boolean;
}

/** Resolve display line bounds, preferring new-file line numbers and falling back to deleted lines. */
export function resolveDiffLineRange(lines: readonly DiffQuotedLine[]): DiffLineRange | null {
  const newLines = lines.map((line) => line.newLine).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  if (newLines.length > 0) {
    return { start: Math.min(...newLines), end: Math.max(...newLines), oldOnly: false };
  }
  const oldLines = lines.map((line) => line.oldLine).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  if (oldLines.length > 0) {
    return { start: Math.min(...oldLines), end: Math.max(...oldLines), oldOnly: true };
  }
  return null;
}

function safeFenceFor(body: string): string {
  return body.includes("```") ? "````" : "```";
}

/** Format a selected diff slice as a Markdown quote block ready for the composer. */
export function formatDiffQuote(selection: DiffLineSelection, maxChars = 1500): string {
  const cleanPath = selection.path.replace(/[`\r\n\u0000-\u001f\u007f]/g, "").trim() || "变更文件";
  const range = resolveDiffLineRange(selection.lines);
  const rangeText = range === null
    ? ""
    : range.oldOnly
      ? (range.start === range.end ? `旧 L${range.start}` : `旧 L${range.start}-L${range.end}`)
      : (range.start === range.end ? `L${range.start}` : `L${range.start}-L${range.end}`);
  const header = rangeText ? `关于 \`${cleanPath}\`（${rangeText}）：` : `关于 \`${cleanPath}\`：`;
  const rawBody = selection.lines
    .map((line) => `${line.prefix}${line.content.replace(/\r?\n/g, " ")}`)
    .join("\n");
  const fence = safeFenceFor(rawBody);
  const full = `${header}\n${fence}diff\n${rawBody}\n${fence}\n\n`;
  if (full.length <= maxChars) return full;
  const overhead = header.length + fence.length * 2 + "diff\n\n\n\n…".length + 4;
  const budget = Math.max(40, maxChars - overhead);
  const clamped = rawBody.slice(0, budget).trimEnd();
  return `${header}\n${fence}diff\n${clamped}\n…\n${fence}\n\n`;
}

/** Append a formatted diff quote onto an existing draft without clobbering existing text. */
export function appendDiffQuote(draft: string, selection: DiffLineSelection, maxChars = 1500): string {
  const quote = formatDiffQuote(selection, maxChars);
  const separator = !draft ? "" : draft.endsWith("\n\n") ? "" : draft.endsWith("\n") ? "\n" : "\n\n";
  return `${draft}${separator}${quote}`;
}
