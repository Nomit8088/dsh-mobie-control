import { BOT_PERSONAL_DEFAULT_AVATAR, isBotPersonalAvatar, type BotPersonalAvatar } from "@dsh-mobile/protocol";

export const BOT_AVATAR_ACCESSORIES = [
  { id: null, label: "无配件" },
  { id: "scarf", label: "短围巾" },
  { id: "glasses", label: "黑框眼镜" },
  { id: "bow", label: "黑白领结" },
  { id: "topHat", label: "迷你礼帽" },
  { id: "starClip", label: "星星发夹" },
  { id: "cape", label: "小斗篷" },
] as const;

export type BotAvatarAccessory = NonNullable<(typeof BOT_AVATAR_ACCESSORIES)[number]["id"]>;

export interface BotAppearance {
  readonly avatar: BotPersonalAvatar;
  readonly accessory: BotAvatarAccessory | null;
}

/** A null avatar follows the Bot's existing server-managed shape. */
export interface BotAppearancePreference {
  readonly avatar: BotPersonalAvatar | null;
  readonly accessory: BotAvatarAccessory | null;
}

export function isBotAvatarAccessory(value: unknown): value is BotAvatarAccessory {
  return value !== null && BOT_AVATAR_ACCESSORIES.some(option => option.id === value);
}

export function resolveBotAppearance(avatar: unknown, preference?: BotAppearancePreference): BotAppearance {
  return {
    avatar: preference?.avatar ?? (isBotPersonalAvatar(avatar) ? avatar : BOT_PERSONAL_DEFAULT_AVATAR),
    accessory: preference?.accessory ?? null,
  };
}
