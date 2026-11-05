/** Trusted host plugin interactions. Tool presentation metadata never grants execution authority. */
import { BridgeError } from "./errors.ts";

export const CAP_PLUGIN_INTERACTIONS = "plugin/interactions/v1";
export const PLUGIN_INTERACTION_LIMITS = Object.freeze({ views: 16, actions: 8, fields: 8, options: 16, textChars: 1000, valueBytes: 4096, viewBytes: 16384, leaseMs: 60000, receiptMs: 120000, handlerMs: 3000, registrations: 128, leases: 256, effects: 4 });
export type PluginInteractionValues = Record<string, string | string[] | boolean>;
interface FieldBase { id: string; label: string; required?: boolean }
export type PluginInteractionField =
  | (FieldBase & { type: "text"; maxLength?: number })
  | (FieldBase & { type: "select" | "multiselect"; options: { value: string; label: string }[] })
  | (FieldBase & { type: "confirm" });
export interface PluginInteractionAction { actionId: string; label: string; fields?: PluginInteractionField[] }
export interface PluginInteractionView { viewId: string; token: string; expiresAt: number; pluginId: string; title: string; text?: string; actions: PluginInteractionAction[] }
export type PluginInteractionEffect = { type: "insert" | "copy" | "toast"; text: string } | { type: "refresh" };
export interface PluginInteractionsListArgs { sessionId: string }
export interface PluginInteractionsListValue { views: PluginInteractionView[] }
export interface PluginInteractionsCancelArgs { sessionId: string; viewId: string; token: string }
export interface PluginInteractionsInvokeArgs extends PluginInteractionsCancelArgs { actionId: string; requestId: string; values?: PluginInteractionValues }
export interface PluginInteractionsInvokeValue { status: "completed" | "unknown"; effects: PluginInteractionEffect[] }
export interface PluginInteractionMethodArgsMap {
  "plugin/interactions/list": PluginInteractionsListArgs;
  "plugin/interactions/invoke": PluginInteractionsInvokeArgs;
  "plugin/interactions/cancel": PluginInteractionsCancelArgs;
}
export interface PluginInteractionMethodValueMap {
  "plugin/interactions/list": PluginInteractionsListValue;
  "plugin/interactions/invoke": PluginInteractionsInvokeValue;
  "plugin/interactions/cancel": { cancelled: true };
}

const L = PLUGIN_INTERACTION_LIMITS;
const invalid = (): never => { throw new BridgeError("plugin/invalid-params"); };
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]): void { if (Object.keys(value).some(key => !allowed.includes(key))) invalid(); }
function string(value: unknown, max = 256): string { if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return invalid(); return value; }
const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;
export function parsePluginInteractionsListArgs(input: unknown): PluginInteractionsListArgs { const r = object(input); keys(r, ["sessionId"]); return { sessionId: string(r.sessionId) }; }
export function parsePluginInteractionsCancelArgs(input: unknown): PluginInteractionsCancelArgs { const r = object(input); keys(r, ["sessionId", "viewId", "token"]); return { sessionId: string(r.sessionId), viewId: string(r.viewId), token: string(r.token) }; }
export function parsePluginInteractionsInvokeArgs(input: unknown): PluginInteractionsInvokeArgs {
  const r = object(input); keys(r, ["sessionId", "viewId", "token", "actionId", "requestId", "values"]);
  const base = { sessionId: string(r.sessionId), viewId: string(r.viewId), token: string(r.token), actionId: string(r.actionId), requestId: string(r.requestId, 128) };
  if (r.values === undefined) return base;
  const values = object(r.values);
  if (Object.keys(values).length > L.fields || bytes(values) > L.valueBytes) return invalid();
  const clean: PluginInteractionValues = Object.create(null);
  for (const [id, value] of Object.entries(values)) {
    fieldId(id);
    if (typeof value === "boolean" || typeof value === "string" && value.length <= L.textChars) clean[id] = value;
    else if (Array.isArray(value) && value.length <= L.options && value.every(v => typeof v === "string" && v.length <= 128)) clean[id] = [...value];
    else return invalid();
  }
  return { ...base, values: clean };
}
function fieldId(input: unknown): string { const value = string(input, 64); if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(value) || ["__proto__", "constructor", "prototype"].includes(value)) return invalid(); return value; }
/** Shared parser also checks trusted registration definitions so the phone receives one closed schema. */
export function parsePluginInteractionFields(input: unknown): PluginInteractionField[] {
  if (!Array.isArray(input) || input.length > L.fields) return invalid();
  const seen = new Set<string>();
  return input.map(value => {
    const r = object(value), id = fieldId(r.id), label = string(r.label, 80);
    if (seen.has(id) || r.required !== undefined && typeof r.required !== "boolean") return invalid();
    seen.add(id); const base = { id, label, ...(r.required === undefined ? {} : { required: r.required as boolean }) };
    if (r.type === "text") {
      keys(r, ["id", "label", "type", "required", "maxLength"]);
      if (r.maxLength !== undefined && (typeof r.maxLength !== "number" || !Number.isSafeInteger(r.maxLength) || r.maxLength < 1 || r.maxLength > L.textChars)) return invalid();
      return { ...base, type: "text", ...(r.maxLength === undefined ? {} : { maxLength: r.maxLength as number }) };
    }
    if (r.type === "confirm") { keys(r, ["id", "label", "type", "required"]); return { ...base, type: "confirm" }; }
    if (r.type !== "select" && r.type !== "multiselect") return invalid();
    keys(r, ["id", "label", "type", "required", "options"]);
    if (!Array.isArray(r.options) || r.options.length < 1 || r.options.length > L.options) return invalid();
    const values = new Set<string>();
    const options = r.options.map(value => { const o = object(value); keys(o, ["value", "label"]); const v = string(o.value, 128); if (values.has(v)) return invalid(); values.add(v); return { value: v, label: string(o.label, 80) }; });
    return { ...base, type: r.type, options };
  });
}
export function validatePluginInteractionValues(fields: readonly PluginInteractionField[], input: unknown): PluginInteractionValues {
  const values = object(input);
  if (Object.keys(values).some(id => !fields.some(field => field.id === id))) return invalid();
  const out: PluginInteractionValues = Object.create(null);
  for (const field of fields) {
    const value = values[field.id];
    if (value === undefined) { if (field.required) return invalid(); continue; }
    if (field.type === "text") { if (typeof value !== "string" || value.length > (field.maxLength ?? L.textChars) || field.required && !value.trim() || /\u0000/.test(value)) return invalid(); }
    else if (field.type === "confirm") { if (typeof value !== "boolean" || field.required && value !== true) return invalid(); }
    else if (field.type === "select") { if (typeof value !== "string" || !field.options.some(option => option.value === value)) return invalid(); }
    else if (!Array.isArray(value) || value.length > L.options || field.required && value.length === 0 || new Set(value).size !== value.length || value.some(v => !field.options.some(option => option.value === v))) return invalid();
    out[field.id] = Array.isArray(value) ? [...value] : value;
  }
  if (bytes(out) > L.valueBytes) return invalid();
  return out;
}
export function parsePluginInteractionEffects(input: unknown): PluginInteractionEffect[] {
  if (!Array.isArray(input) || input.length > L.effects) return invalid();
  return input.map(value => {
    const r = object(value);
    if (r.type === "refresh") { keys(r, ["type"]); return { type: "refresh" }; }
    if (r.type !== "insert" && r.type !== "copy" && r.type !== "toast") return invalid();
    keys(r, ["type", "text"]);
    if (typeof r.text !== "string" || !r.text || r.text.length > (r.type === "toast" ? 160 : r.type === "insert" ? 2000 : 8000) || /\u0000/.test(r.text)) return invalid();
    return { type: r.type, text: r.text };
  });
}
export function parsePluginInteractionsListValue(input: unknown): PluginInteractionsListValue {
  const r = object(input); keys(r, ["views"]);
  if (!Array.isArray(r.views) || r.views.length > L.views) return invalid();
  const ids = new Set<string>();
  const views = r.views.map(value => {
    const v = object(value); keys(v, ["viewId", "token", "expiresAt", "pluginId", "title", "text", "actions"]);
    const viewId = string(v.viewId); if (ids.has(viewId)) return invalid(); ids.add(viewId);
    if (typeof v.expiresAt !== "number" || !Number.isSafeInteger(v.expiresAt) || v.expiresAt < 0 || !Array.isArray(v.actions) || !v.actions.length || v.actions.length > L.actions) return invalid();
    const seen = new Set<string>();
    const actions = v.actions.map(value => { const a = object(value); keys(a, ["actionId", "label", "fields"]); const actionId = string(a.actionId); if (seen.has(actionId)) return invalid(); seen.add(actionId); return { actionId, label: string(a.label, 80), ...(a.fields === undefined ? {} : { fields: parsePluginInteractionFields(a.fields) }) }; });
    const view: PluginInteractionView = { viewId, token: string(v.token), expiresAt: v.expiresAt, pluginId: string(v.pluginId, 128), title: string(v.title, 80), ...(v.text === undefined ? {} : { text: string(v.text, L.textChars) }), actions };
    if (bytes(view) > L.viewBytes) return invalid();
    return view;
  });
  return { views };
}
export const parsePluginInteractionListValue = parsePluginInteractionsListValue;
export function parsePluginInteractionsInvokeValue(input: unknown): PluginInteractionsInvokeValue {
  const r = object(input); keys(r, ["status", "effects"]);
  if (r.status !== "completed" && r.status !== "unknown") return invalid();
  const effects = parsePluginInteractionEffects(r.effects);
  if (r.status === "unknown" && effects.length) return invalid();
  return { status: r.status, effects };
}
export const parsePluginInteractionInvokeValue = parsePluginInteractionsInvokeValue;
