/**
 * Small markdown block splitter for managed-session transcripts.
 * Fences, headings, and paragraphs only — enough for code blocks and prose
 * without pulling in a renderer dependency.
 */

export type MarkdownBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "code"; language: string; text: string }
  | { type: "paragraph"; text: string };

/** Split markdown into renderable blocks. Incomplete fences run to the end. */
export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const fence = /^```([^`]*)$/.exec(line);
    if (fence) {
      const language = (fence[1] ?? "").trim();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index]!.startsWith("```")) {
        body.push(lines[index]!);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", language, text: body.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length, text: heading[2] ?? "" });
      index += 1;
      continue;
    }
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] ?? "";
      if (next.trim() === "" || next.startsWith("```") || /^(#{1,6})\s+/.test(next)) break;
      paragraph.push(next);
      index += 1;
    }
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
  }
  return blocks;
}
