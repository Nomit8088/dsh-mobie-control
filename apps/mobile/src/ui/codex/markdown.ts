/**
 * Lightweight Markdown block parser for mobile screen display.
 *
 * Designed to split an assistant response into plain text runs and fenced
 * code blocks (```lang\n...```). On mobile devices, raw un-clamped code blocks
 * easily blow past the viewport height and break horizontal layout.
 *
 * Splitting them into distinct blocks allows the UI to:
 * 1. wrap code in a dedicated monospace card with a language badge;
 * 2. clamp vertical code height (e.g. maxHeight 240dp) with internal scroll;
 * 3. provide horizontal scrolling for long code lines without affecting text.
 */

export interface TextBlock {
  type: "text";
  content: string;
}

export interface CodeBlock {
  type: "code";
  language?: string;
  content: string;
}

export { parseMarkdown, parseMarkdownInline, safeMarkdownUrl } from "./markdownParse.ts";
export type { MarkdownInline, MarkdownListItem, MarkdownNode } from "./markdownParse.ts";

export type MarkdownBlock = TextBlock | CodeBlock;

/** Match fenced code blocks with optional language tag. */
const FENCED_CODE_REGEX = /```([a-zA-Z0-9_-]+)?\r?\n([\s\S]*?)```/g;

/**
 * Split markdown text into plain text chunks and code blocks.
 * Plain text sections with only whitespace are kept to preserve natural spacing.
 */
export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  if (typeof raw !== "string" || raw.length === 0) return [];

  const blocks: MarkdownBlock[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = FENCED_CODE_REGEX.exec(raw)) !== null) {
    const matchStart = match.index;
    const matchEnd = FENCED_CODE_REGEX.lastIndex;

    // Text before the code fence
    if (matchStart > lastIndex) {
      const textChunk = raw.slice(lastIndex, matchStart);
      if (textChunk.length > 0) {
        blocks.push({ type: "text", content: textChunk });
      }
    }

    const language = match[1]?.trim() || undefined;
    const codeContent = match[2] ?? "";
    blocks.push({
      type: "code",
      language,
      content: codeContent.replace(/\r?\n$/, ""), // trim trailing newline
    });

    lastIndex = matchEnd;
  }

  // Trailing text
  if (lastIndex < raw.length) {
    const trailing = raw.slice(lastIndex);
    if (trailing.length > 0) {
      blocks.push({ type: "text", content: trailing });
    }
  }

  return blocks;
}

/**
 * Extract a concise one-line summary from tool arguments or JSON payload.
 * Useful for 1-line tool pills on small mobile screens.
 */
export function summarizeToolArgs(argsText?: string): string {
  if (!argsText || argsText.trim().length === 0) return "";
  const trimmed = argsText.trim();
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed === "object" && parsed !== null) {
      // Prioritize common action/file/command keys in agent tool payloads
      for (const key of ["command", "file_path", "filePath", "path", "pattern", "query", "action", "url"]) {
        const val = parsed[key];
        if (typeof val === "string" && val.length > 0) {
          return `${key}: ${val.length > 50 ? val.slice(0, 49) + "…" : val}`;
        }
      }
    }
  } catch {
    // not valid json, fall back to first line
  }

  const firstLine = trimmed.split(/\r?\n/)[0] ?? "";
  return firstLine.length > 50 ? firstLine.slice(0, 49) + "…" : firstLine;
}
