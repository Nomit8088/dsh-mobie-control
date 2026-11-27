export const DEFAULT_ASSISTANT_NAME = "DeepSeek Harness";
export const MAX_ASSISTANT_NAME_LENGTH = 32;
export const MAX_AVATAR_DATA_URI_CHARS = 48_000;

export type AssistantAvatarPreset = "whale" | "spark" | "code" | "bubble" | "monogram" | "custom";

export const ASSISTANT_AVATAR_PRESETS: readonly {
  id: Exclude<AssistantAvatarPreset, "custom">;
  label: string;
}[] = [
  { id: "whale", label: "小鲸鱼" },
  { id: "spark", label: "星芒" },
  { id: "code", label: "代码" },
  { id: "bubble", label: "气泡" },
  { id: "monogram", label: "首字" },
];

const BUILTIN_PRESET_IDS = new Set<string>(ASSISTANT_AVATAR_PRESETS.map((item) => item.id));
const AVATAR_DATA_URI_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

export function normalizeAssistantName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return [...cleaned].slice(0, MAX_ASSISTANT_NAME_LENGTH).join("");
}

export function resolveAssistantDisplayName(customName: string): string {
  return normalizeAssistantName(customName) || DEFAULT_ASSISTANT_NAME;
}

export function assistantMonogram(customName: string): string {
  const first = [...resolveAssistantDisplayName(customName)][0] ?? "D";
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

export function isValidAvatarDataUri(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    raw.length > 0 &&
    raw.length <= MAX_AVATAR_DATA_URI_CHARS &&
    AVATAR_DATA_URI_PATTERN.test(raw)
  );
}

export function normalizeAvatarPreset(raw: unknown, hasCustomAvatar: boolean): AssistantAvatarPreset {
  if (raw === "custom" && hasCustomAvatar) return "custom";
  if (typeof raw === "string" && BUILTIN_PRESET_IDS.has(raw)) {
    return raw as Exclude<AssistantAvatarPreset, "custom">;
  }
  return "whale";
}
