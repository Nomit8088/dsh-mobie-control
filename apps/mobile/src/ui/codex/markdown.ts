/** Pure, dependency-free Markdown display parser. HTML is always ordinary text. */
export type MarkdownInline =
  | { type: "text"; content: string }
  | { type: "code"; content: string }
  | { type: "strong" | "emphasis" | "delete"; children: MarkdownInline[] }
  | { type: "link"; destination: string; children: MarkdownInline[] };

export type MarkdownNode =
  | { type: "paragraph"; children: MarkdownInline[] }
  | { type: "heading"; level: number; children: MarkdownInline[] }
  | { type: "code"; language?: string; content: string; closed: boolean }
  | { type: "quote"; children: MarkdownNode[] }
  | { type: "list"; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { type: "table"; alignments: ("left" | "center" | "right")[]; header: MarkdownInline[][]; rows: MarkdownInline[][][] }
  | { type: "rule" };

export interface MarkdownListItem {
  children: MarkdownNode[];
  checked?: boolean;
}

const MAX_DEPTH = 24;

/** Only explicit, conventional external protocols may become native links. */
export function safeMarkdownUrl(destination: string): string | undefined {
  const value = destination.trim();
  if (/[\u0000-\u0020\u007f-\u009f\\]/u.test(value)) return undefined;
  if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      if (!url.hostname || url.username || url.password) return undefined;
    } else if (url.protocol === "mailto:") {
      if (!url.pathname || !url.pathname.includes("@")) return undefined;
    } else if (url.protocol === "tel:") {
      if (!/^\+?[\d().-]+$/.test(url.pathname)) return undefined;
    } else return undefined;
    return value;
  } catch {
    return undefined;
  }
}

function isEscaped(source: string, index: number): boolean {
  let count = 0;
  while (index > 0 && source[--index] === "\\") count += 1;
  return count % 2 === 1;
}

function delimiterEnd(source: string, delimiter: string, start: number): number {
  let index = source.indexOf(delimiter, start);
  while (index !== -1) {
    const marker = delimiter[0]!;
    let end = index + delimiter.length;
    while (source[end] === marker) end += 1;
    if (!isEscaped(source, index) && source[index - 1] !== marker && !/\s/.test(source[index - 1] ?? " ")) {
      return end - delimiter.length;
    }
    index = source.indexOf(delimiter, end);
  }
  return -1;
}

/** Pair once so thousands of incomplete links still take linear scanning work. */
function pairedDelimiters(source: string, opening: string, closing: string, ignoreAngles = false): Map<number, number> {
  const stack: { index: number; angleEligible: boolean }[] = [];
  const pairs = new Map<number, number>();
  let noAngleCloser = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    const parent = stack[stack.length - 1];
    if (char === "\\") { if (parent) parent.angleEligible = false; index += 1; continue; }
    // Only a destination's leading < starts angle syntax; math such as (a < b)
    // must not hide the ')' or swallow a later link. Skip only complete angles.
    if (ignoreAngles && char === "<" && parent?.angleEligible && !noAngleCloser) {
      let end = source.indexOf(">", index + 1);
      while (end !== -1 && isEscaped(source, end)) end = source.indexOf(">", end + 1);
      if (end !== -1) { parent.angleEligible = false; index = end; continue; }
      noAngleCloser = true;
    }
    if (char === opening) {
      if (parent) parent.angleEligible = false;
      stack.push({ index, angleEligible: true });
    } else if (char === closing && stack.length) {
      pairs.set(stack.pop()!.index, index);
    } else if (parent && /\S/.test(char)) parent.angleEligible = false;
  }
  return pairs;
}

/** Parse a balanced inline link, including URLs containing parentheses. */
function readLink(source: string, start: number, brackets: Map<number, number>, parens: Map<number, number>): { label: string; destination: string; end: number } | undefined {
  const labelEnd = brackets.get(start);
  if (labelEnd === undefined || source[labelEnd + 1] !== "(") return undefined;
  const end = parens.get(labelEnd + 1);
  if (end === undefined) return undefined;
  const label = source.slice(start + 1, labelEnd);
  const target = source.slice(labelEnd + 2, end).trim();
  const match = /^(?:<([^<>\n]*)>|(\S*?))(?:\s+["'][\s\S]*["'])?$/.exec(target);
  if (!match) return undefined;
  return { label, destination: (match[1] ?? match[2] ?? "").replace(/\\([\\()])/g, "$1"), end: end + 1 };
}

export function parseMarkdownInline(source: string, depth = 0): MarkdownInline[] {
  if (!source) return [];
  if (depth >= MAX_DEPTH) return [{ type: "text", content: source }];
  const nodes: MarkdownInline[] = [];
  // Once a delimiter has no closer, later occurrences cannot find one either.
  // This keeps long unfinished streaming runs from rescanning the suffix.
  const missingClosers = new Set<string>();
  let linkPairs: { brackets: Map<number, number>; parens: Map<number, number> } | undefined;
  const append = (content: string) => {
    const last = nodes[nodes.length - 1];
    if (last?.type === "text") last.content += content;
    else nodes.push({ type: "text", content });
  };
  for (let index = 0; index < source.length;) {
    const char = source[index]!;
    if (char === "\\" && /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.test(source[index + 1] ?? "")) {
      append(source[index + 1]!);
      index += 2;
      continue;
    }
    if (char === "`") {
      const ticks = /^`+/.exec(source.slice(index))![0];
      let end = source.indexOf(ticks, index + ticks.length);
      while (end !== -1 && (source[end - 1] === "`" || source[end + ticks.length] === "`")) {
        end = source.indexOf(ticks, end + ticks.length);
      }
      if (end !== -1) {
        let content = source.slice(index + ticks.length, end).replace(/\n/g, " ");
        if (/^ .* $/.test(content) && /[^ ]/.test(content)) content = content.slice(1, -1);
        nodes.push({ type: "code", content });
        index = end + ticks.length;
        continue;
      }
      append(ticks);
      index += ticks.length;
      continue;
    }
    const image = char === "!" && source[index + 1] === "[";
    if (char === "[" || image) {
      linkPairs ??= { brackets: pairedDelimiters(source, "[", "]"), parens: pairedDelimiters(source, "(", ")", true) };
      const link = readLink(source, image ? index + 1 : index, linkPairs.brackets, linkPairs.parens);
      if (link) {
        const children = parseMarkdownInline(link.label, depth + 1);
        if (image) nodes.push(...children);
        else nodes.push({ type: "link", destination: link.destination, children });
        index = link.end;
        continue;
      }
    }
    if (char === "<") {
      const end = source.indexOf(">", index + 1);
      const destination = end === -1 ? "" : source.slice(index + 1, end);
      if (safeMarkdownUrl(destination)) {
        nodes.push({ type: "link", destination, children: [{ type: "text", content: destination }] });
        index = end + 1;
        continue;
      }
    }
    let matched = false;
    for (const delimiter of ["***", "___", "**", "__", "~~", "*", "_"]) {
      if (!source.startsWith(delimiter, index) || /\s/.test(source[index + delimiter.length] ?? " ") || source[index + delimiter.length] === delimiter[0]) continue;
      // Underscores inside identifiers are literal (file_name, snake_case).
      if (delimiter.includes("_") && /[\p{L}\p{N}]/u.test(source[index - 1] ?? "")) continue;
      if (missingClosers.has(delimiter)) continue;
      const end = delimiterEnd(source, delimiter, index + delimiter.length);
      if (end === -1) { missingClosers.add(delimiter); continue; }
      let children = parseMarkdownInline(source.slice(index + delimiter.length, end), depth + 1);
      if (delimiter.length === 3) children = [{ type: "strong", children }];
      nodes.push({ type: delimiter === "~~" ? "delete" : delimiter.length === 2 ? "strong" : "emphasis", children });
      index = end + delimiter.length;
      matched = true;
      break;
    }
    if (matched) continue;
    const unmatchedRun = /^[*_~]+/.exec(source.slice(index))?.[0];
    append(unmatchedRun ?? char);
    index += unmatchedRun?.length ?? 1;
  }
  return nodes;
}

const fenceStart = (line: string) => /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
const listStart = (line: string) => /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(line);
const quoteStart = (line: string) => /^ {0,3}>[ \t]?(.*)$/.exec(line);
const headingStart = (line: string) => /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
const rule = (line: string) => /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);

/** Split GFM cells without splitting escaped pipes or pipes in code spans. */
function tableCells(line: string): string[] {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !isEscaped(value, value.length - 1)) value = value.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let codeTicks = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (char === "`" && !isEscaped(value, index)) {
      const ticks = /^`+/.exec(value.slice(index))![0];
      if (!codeTicks) codeTicks = ticks.length;
      else if (codeTicks === ticks.length) codeTicks = 0;
      cell += ticks;
      index += ticks.length - 1;
    } else if (char === "|" && !codeTicks && !isEscaped(value, index)) {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function tableHeader(lines: string[], index: number): { cells: string[]; alignments: ("left" | "center" | "right")[] } | undefined {
  const header = lines[index] ?? "";
  const separator = lines[index + 1] ?? "";
  if (!header.includes("|") || !separator.includes("|")) return undefined;
  const cells = tableCells(header);
  const rules = tableCells(separator);
  if (cells.length !== rules.length || !rules.every((cell) => /^:?-{3,}:?$/.test(cell))) return undefined;
  return { cells, alignments: rules.map((cell) => cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : "left") };
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  return !line.trim() || !!fenceStart(line) || !!headingStart(line) || !!quoteStart(line) || !!listStart(line) || rule(line) || !!tableHeader(lines, index);
}

/** Display AST; an unclosed streaming fence owns all remaining lines. */
export function parseMarkdown(content: string, depth = 0): MarkdownNode[] {
  if (!content || typeof content !== "string") return [];
  if (depth >= MAX_DEPTH) return [{ type: "paragraph", children: [{ type: "text", content }] }];
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) { index += 1; continue; }
    const fence = fenceStart(line);
    if (fence && !(fence[1]!.startsWith("`") && fence[2]!.includes("`"))) {
      const marker = fence[1]!;
      const body: string[] = [];
      const indent = /^ */.exec(line)![0].length;
      index += 1;
      let closed = false;
      while (index < lines.length) {
        const candidate = lines[index]!;
        const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(candidate);
        if (close && close[1]![0] === marker[0] && close[1]!.length >= marker.length) {
          closed = true;
          index += 1;
          break;
        }
        body.push(candidate.slice(Math.min(indent, /^ */.exec(candidate)![0].length)));
        index += 1;
      }
      // split() creates one empty terminal line; it isn't an extra code newline.
      if (!closed && body[body.length - 1] === "" && content.endsWith("\n")) body.pop();
      blocks.push({ type: "code", language: fence[2]!.trim().split(/\s+/)[0] || undefined, content: body.join("\n"), closed });
      continue;
    }
    const heading = headingStart(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length, children: parseMarkdownInline((heading[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "")) });
      index += 1;
      continue;
    }
    if (rule(line)) { blocks.push({ type: "rule" }); index += 1; continue; }
    if (quoteStart(line)) {
      const quoted: string[] = [];
      while (index < lines.length) {
        const match = quoteStart(lines[index]!);
        if (!match) break;
        quoted.push(match[1]!);
        index += 1;
      }
      blocks.push({ type: "quote", children: parseMarkdown(quoted.join("\n"), depth + 1) });
      continue;
    }
    const list = listStart(line);
    if (list) {
      const ordered = /^\d/.test(list[2]!);
      const items: MarkdownListItem[] = [];
      while (index < lines.length) {
        const item = listStart(lines[index]!);
        if (!item || /^\d/.test(item[2]!) !== ordered || item[1]!.length !== list[1]!.length) break;
        const contentIndent = item[1]!.length + item[2]!.length + item[3]!.length;
        const body = [item[4]!];
        index += 1;
        while (index < lines.length) {
          const next = lines[index]!;
          if (!next.trim()) {
            let lookahead = index + 1;
            while (lookahead < lines.length && !lines[lookahead]!.trim()) lookahead += 1;
            if ((/^ */.exec(lines[lookahead] ?? "")![0].length) < contentIndent) break;
            body.push(""); index += 1; continue;
          }
          if (/^ */.exec(next)![0].length < contentIndent) break;
          body.push(next.slice(contentIndent));
          index += 1;
        }
        const task = /^\[([ xX])\][ \t]+(.*)$/.exec(body[0]!);
        if (task) body[0] = task[2]!;
        items.push({ children: parseMarkdown(body.join("\n"), depth + 1), ...(task ? { checked: task[1]!.toLowerCase() === "x" } : {}) });
        // A blank between sibling list items still belongs to the same list.
        let nextIndex = index;
        while (nextIndex < lines.length && !lines[nextIndex]!.trim()) nextIndex += 1;
        const sibling = listStart(lines[nextIndex] ?? "");
        if (sibling && /^\d/.test(sibling[2]!) === ordered && sibling[1]!.length === list[1]!.length) index = nextIndex;
      }
      blocks.push({ type: "list", ordered, start: ordered ? Number.parseInt(list[2]!, 10) : 1, items });
      continue;
    }
    const table = tableHeader(lines, index);
    if (table) {
      index += 2;
      const rows: MarkdownInline[][][] = [];
      while (index < lines.length && lines[index]!.trim() && lines[index]!.includes("|") && !fenceStart(lines[index]!)) {
        const cells = tableCells(lines[index]!);
        rows.push(table.cells.map((_, column) => parseMarkdownInline(cells[column] ?? "")));
        index += 1;
      }
      blocks.push({ type: "table", alignments: table.alignments, header: table.cells.map((cell) => parseMarkdownInline(cell)), rows });
      continue;
    }
    const paragraph = [line];
    index += 1;
    while (index < lines.length && !startsBlock(lines, index) && !/^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[index]!)) {
      paragraph.push(lines[index]!);
      index += 1;
    }
    if (index < lines.length && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[index]!)) {
      blocks.push({ type: "heading", level: lines[index]!.trim().startsWith("=") ? 1 : 2, children: parseMarkdownInline(paragraph.join("\n")) });
      index += 1;
    } else blocks.push({ type: "paragraph", children: parseMarkdownInline(paragraph.join("\n")) });
  }
  return blocks;
}
