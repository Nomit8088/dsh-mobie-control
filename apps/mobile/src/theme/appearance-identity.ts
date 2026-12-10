import { BOT_PERSONAL_DEFAULT_AVATAR, isBotPersonalAvatar, type BotPersonalAvatar } from "@dsh-mobile/protocol";

export const DEFAULT_ASSISTANT_NAME = "DeepSeek Harness";
export const MAX_ASSISTANT_NAME_LENGTH = 32;
export const MAX_AVATAR_DATA_URI_CHARS = 48_000;
export const DEFAULT_AVATAR_PRESET = "whale";

// Bot values retain their existing wire shapes and use canonical colors when selected.
export const AVATAR_PRESETS = [
  { id: DEFAULT_AVATAR_PRESET, label: "Cetus 鲸鱼娘", avatar: BOT_PERSONAL_DEFAULT_AVATAR },
  { id: "gpt", label: "GPT 白龙娘", avatar: "wave:teal" },
  { id: "claude", label: "Claude 铜橙少女", avatar: "star:amber" },
  { id: "qwen", label: "Qwen 蓝扇少女", avatar: "spark:blue" },
  { id: "glm", label: "GLM 阔耳狐娘", avatar: "leaf:slate" },
  { id: "kimi", label: "Kimi 月白少女", avatar: "moon:violet" },
  { id: "bun", label: "豆包少女", avatar: "bun:rose" },
  { id: "relay", label: "故障机器人", avatar: "relay:teal" },
  { id: "penguin", label: "花生企鹅", avatar: "penguin:slate" },
  { id: "nailoong", label: "奶龙", avatar: "nailoong:amber" },
  { id: "gemini", label: "Gemini 猫耳少女", avatar: "gemini:violet" },
  { id: "grok", label: "Grok 蝠翼少女", avatar: "grok:rose" },
  { id: "kit-t", label: "呆猫", avatar: "kit-t:teal" },
] as const satisfies readonly { id: string; label: string; avatar: BotPersonalAvatar }[];

export type AvatarPresetId = (typeof AVATAR_PRESETS)[number]["id"];
export type AssistantAvatarPreset = AvatarPresetId | "custom";

export function botAvatarPreset(avatar: unknown): AvatarPresetId | null {
  if (!isBotPersonalAvatar(avatar)) return null;
  const [shape] = avatar.split(":");
  return AVATAR_PRESETS.find(preset => preset.avatar.startsWith(`${shape}:`))?.id ?? null;
}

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
  return AVATAR_PRESETS.find(preset => preset.id === raw)?.id ?? DEFAULT_AVATAR_PRESET;
}
