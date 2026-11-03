/**
 * Read-only tool card parsed from a plugin presentation object.
 * Invalid, oversized or interactive content is rejected so the existing
 * result text remains the display. Nothing in the view is executed.
 */

export const PLUGIN_VIEW_LIMITS = {
  bytes: 8192,
  nodes: 40,
  depth: 6,
  children: 16,
  text: 240,
  label: 80,
  items: 12,
} as const;

const CONTAINERS = new Set(["stack", "row", "col"]);
const LEAVES = new Set(["text", "callout", "metric", "keyValue", "keyvalue", "list", "progress"]);
const FORBIDDEN = new Set(["action", "actions", "button", "confirm", "href", "image", "link", "onPress", "onpress", "options", "url"]);

export type PluginTone = "neutral" | "ok" | "warn" | "error";
export type PluginBlock =
  | { type: "text"; text: string }
  | { type: "status"; tone: PluginTone; text: string }
  | { type: "kv"; items: Array<{ label: string; value: string }> }
  | { type: "list"; items: string[] };

export interface PluginView {
  attribution: "工具展示 · 只读";
  source?: string;
  blocks: PluginBlock[];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function viewCandidate(data: unknown): unknown {
  const root = record(data);
  if (root === undefined) return undefined;
  const message = record(root.message);
  const output = record(root.output) ?? record(message?.output);
  const meta = record(root.meta) ?? record(message?.meta) ?? record(output?.presentationMeta) ?? record(root.presentationMeta);
  if (meta === undefined) return undefined;
  return meta["dsh-mobile/view"] ?? meta["dsh-go/view"];
}

function plain(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text.length === 0 || text.length > max || text.includes("://")) return undefined;
  return text;
}

function toneOf(value: unknown): PluginTone {
  if (value === "ok" || value === "good" || value === "success") return "ok";
  if (value === "warn" || value === "warning") return "warn";
  if (value === "error" || value === "bad" || value === "danger") return "error";
  return "neutral";
}

function forbidden(node: Record<string, unknown>): boolean {
  return Object.keys(node).some((key) => FORBIDDEN.has(key));
}

function pairs(value: unknown): Array<{ label: string; value: string }> | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > PLUGIN_VIEW_LIMITS.items) return undefined;
  const items: Array<{ label: string; value: string }> = [];
  for (const entry of value) {
    const row = record(entry);
    if (row === undefined || forbidden(row)) return undefined;
    const label = plain(row.label ?? row.key, PLUGIN_VIEW_LIMITS.label);
    const cell = plain(typeof row.value === "number" ? String(row.value) : row.value, PLUGIN_VIEW_LIMITS.text);
    if (label === undefined || cell === undefined) return undefined;
    items.push({ label, value: cell });
  }
  return items;
}

function listItems(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > PLUGIN_VIEW_LIMITS.items) return undefined;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const text = plain(entry, PLUGIN_VIEW_LIMITS.text);
      if (text === undefined) return undefined;
      items.push(text);
      continue;
    }
    const row = record(entry);
    if (row === undefined || forbidden(row)) return undefined;
    const text = plain(row.title ?? row.text ?? row.label, PLUGIN_VIEW_LIMITS.text);
    if (text === undefined) return undefined;
    items.push(text);
  }
  return items;
}

function walk(node: Record<string, unknown>, depth: number, state: { nodes: number }): PluginBlock[] | undefined {
  if (depth > PLUGIN_VIEW_LIMITS.depth) return undefined;
  state.nodes += 1;
  if (state.nodes > PLUGIN_VIEW_LIMITS.nodes || forbidden(node)) return undefined;
  const type = typeof node.type === "string" ? node.type : "";
  if (CONTAINERS.has(type)) {
    if (!Array.isArray(node.children) || node.children.length === 0 || node.children.length > PLUGIN_VIEW_LIMITS.children) return undefined;
    const blocks: PluginBlock[] = [];
    for (const child of node.children) {
      const nested = record(child);
      if (nested === undefined) return undefined;
      const parsed = walk(nested, depth + 1, state);
      if (parsed === undefined) return undefined;
      blocks.push(...parsed);
    }
    return blocks;
  }
  if (!LEAVES.has(type)) return undefined;
  if (type === "text") {
    const text = plain(node.text, PLUGIN_VIEW_LIMITS.text);
    return text === undefined ? undefined : [{ type: "text", text }];
  }
  if (type === "callout" || type === "progress") {
    const text = plain(node.text ?? node.title ?? node.label, PLUGIN_VIEW_LIMITS.text);
    if (text === undefined) return undefined;
    const extra = type === "progress" && (typeof node.value === "string" || typeof node.value === "number")
      ? plain(String(node.value), PLUGIN_VIEW_LIMITS.label) : undefined;
    return [{ type: "status", tone: toneOf(node.tone), text: extra === undefined ? text : text + " " + extra }];
  }
  if (type === "metric") {
    const label = plain(node.label, PLUGIN_VIEW_LIMITS.label);
    const value = plain(typeof node.value === "number" ? String(node.value) : node.value, PLUGIN_VIEW_LIMITS.text);
    return label === undefined || value === undefined ? undefined : [{ type: "kv", items: [{ label, value }] }];
  }
  if (type === "keyValue" || type === "keyvalue") {
    const items = pairs(node.items);
    return items === undefined ? undefined : [{ type: "kv", items }];
  }
  const items = listItems(node.items);
  return items === undefined ? undefined : [{ type: "list", items }];
}

function sourceOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return /^[\p{L}\p{N} ._-]{1,40}$/u.test(text) ? text : undefined;
}

/** Returns a display card, or undefined when the view must not be shown. */
export function parsePluginView(data: unknown): PluginView | undefined {
  const raw = viewCandidate(data);
  const root = record(raw);
  if (root === undefined) return undefined;
  if (new TextEncoder().encode(JSON.stringify(raw)).length > PLUGIN_VIEW_LIMITS.bytes) return undefined;
  const blocks = walk(root, 1, { nodes: 0 });
  if (blocks === undefined || blocks.length === 0) return undefined;
  const source = sourceOf(root.source);
  return { attribution: "工具展示 · 只读", ...(source === undefined ? {} : { source }), blocks };
}
