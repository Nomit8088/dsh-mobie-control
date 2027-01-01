import Prism from "prismjs";
import "prismjs/components/prism-markup.js";
import "prismjs/components/prism-css.js";
import "prismjs/components/prism-clike.js";
import "prismjs/components/prism-javascript.js";
import "prismjs/components/prism-typescript.js";
import "prismjs/components/prism-jsx.js";
import "prismjs/components/prism-tsx.js";
import "prismjs/components/prism-json.js";
import "prismjs/components/prism-python.js";
import "prismjs/components/prism-bash.js";
import "prismjs/components/prism-powershell.js";
import "prismjs/components/prism-yaml.js";
import "prismjs/components/prism-sql.js";
import "prismjs/components/prism-java.js";
import "prismjs/components/prism-c.js";
import "prismjs/components/prism-cpp.js";
import "prismjs/components/prism-csharp.js";
import "prismjs/components/prism-go.js";
import "prismjs/components/prism-rust.js";
import "prismjs/components/prism-kotlin.js";
import "prismjs/components/prism-markdown.js";

export type SyntaxTokenKind =
  | "plain"
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "function"
  | "type"
  | "operator"
  | "punctuation"
  | "property"
  | "tag";

export interface HighlightSegment {
  readonly text: string;
  readonly kind: SyntaxTokenKind;
}

export const MAX_HIGHLIGHT_LINE_LENGTH = 2000;

const EXTENSION_LANGUAGES: Record<string, string> = {
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  css: "css",
  scss: "css",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  json: "json",
  py: "python",
  sh: "bash",
  zsh: "bash",
  bash: "bash",
  ps1: "powershell",
  yaml: "yaml",
  yml: "yaml",
  sql: "sql",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  go: "go",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  md: "markdown",
};

/** Resolve the Prism grammar name for a workspace file path, or null when plain text. */
export function diffLanguageForPath(path: string): string | null {
  const leaf = path.split("/").pop()?.toLowerCase() ?? "";
  const dot = leaf.lastIndexOf(".");
  if (dot <= 0 || dot === leaf.length - 1) return null;
  const language = EXTENSION_LANGUAGES[leaf.slice(dot + 1)];
  return language && Prism.languages[language] ? language : null;
}

/** Accept language names as well as file extensions, limited to the bundled grammars. */
export function fencedCodeLanguage(label: string): string | null {
  const name = label.trim().toLowerCase();
  if (Object.values(EXTENSION_LANGUAGES).includes(name)) return name;
  return Object.hasOwn(EXTENSION_LANGUAGES, name) ? EXTENSION_LANGUAGES[name]! : null;
}

function mapPrismType(type: string, alias?: string | readonly string[]): SyntaxTokenKind {
  const names = [type, ...(typeof alias === "string" ? [alias] : alias ?? [])];
  for (const name of names) {
    switch (name) {
      case "comment":
      case "prolog":
      case "doctype":
      case "cdata":
        return "comment";
      case "keyword":
      case "atrule":
      case "important":
      case "builtin":
      case "boolean":
        return "keyword";
      case "string":
      case "char":
      case "regex":
      case "attr-value":
      case "template-string":
        return "string";
      case "number":
      case "constant":
      case "symbol":
        return "number";
      case "function":
      case "function-variable":
        return "function";
      case "class-name":
      case "maybe-class-name":
      case "namespace":
      case "selector":
        return "type";
      case "operator":
      case "entity":
      case "url":
        return "operator";
      case "punctuation":
        return "punctuation";
      case "property":
      case "attr-name":
      case "variable":
        return "property";
      case "tag":
        return "tag";
    }
  }
  return "plain";
}

function pushSegment(out: HighlightSegment[], text: string, kind: SyntaxTokenKind): void {
  if (!text) return;
  const previous = out.at(-1);
  if (previous && previous.kind === kind) {
    out[out.length - 1] = { text: previous.text + text, kind };
  } else {
    out.push({ text, kind });
  }
}

function collectPrismTokens(
  token: string | Prism.Token | Array<string | Prism.Token>,
  inheritedKind: SyntaxTokenKind,
  out: HighlightSegment[],
): void {
  if (typeof token === "string") {
    pushSegment(out, token, inheritedKind);
    return;
  }
  if (Array.isArray(token)) {
    for (const item of token) collectPrismTokens(item, inheritedKind, out);
    return;
  }
  const mapped = mapPrismType(token.type, token.alias);
  const nextKind = inheritedKind === "comment" ? "comment" : mapped !== "plain" ? mapped : inheritedKind;
  collectPrismTokens(token.content as string | Prism.Token | Array<string | Prism.Token>, nextKind, out);
}

/** Tokenize a single code line into merged syntax spans, degrading safely for long or unknown lines. */
export function tokenizeCodeLine(line: string, language: string | null): readonly HighlightSegment[] {
  if (!line) return [];
  if (!language || line.length > MAX_HIGHLIGHT_LINE_LENGTH) {
    return [{ text: line, kind: "plain" }];
  }
  const grammar = Prism.languages[language];
  if (!grammar) return [{ text: line, kind: "plain" }];
  const tokens = Prism.tokenize(line, grammar);
  const segments: HighlightSegment[] = [];
  collectPrismTokens(tokens, "plain", segments);
  return segments.length > 0 ? segments : [{ text: line, kind: "plain" }];
}

export const SYNTAX_COLORS: Record<"dark" | "light", Record<SyntaxTokenKind, string>> = {
  dark: {
    plain: "#F4F4F5",
    comment: "#71717A",
    keyword: "#C084FC",
    string: "#86EFAC",
    number: "#FDBA74",
    function: "#60A5FA",
    type: "#FDE047",
    operator: "#38BDF8",
    punctuation: "#A1A1AA",
    property: "#93C5FD",
    tag: "#F87171",
  },
  light: {
    plain: "#18181B",
    comment: "#6B7280",
    keyword: "#7C3AED",
    string: "#15803D",
    number: "#C2410C",
    function: "#1D4ED8",
    type: "#A16207",
    operator: "#0369A1",
    punctuation: "#52525B",
    property: "#0F766E",
    tag: "#B91C1C",
  },
};
