import type { ImageSourcePropType } from "react-native";

import type { AvatarPresetId } from "../../theme/appearance-identity.ts";
import type { BotAvatarAccessory } from "../../theme/bot-appearance.ts";

type AccessoryImages = Readonly<Record<BotAvatarAccessory, ImageSourcePropType>>;

export const BOT_PORTRAIT_ACCESSORY_IMAGES: Readonly<Record<AvatarPresetId, AccessoryImages>> = {
  whale: {
    scarf: require("../../../assets/bot-avatar-accessories/cetus-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/cetus-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/cetus-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/cetus-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/cetus-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/cetus-cape.png"),
  },
  gpt: {
    scarf: require("../../../assets/bot-avatar-accessories/gpt-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/gpt-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/gpt-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/gpt-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/gpt-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/gpt-cape.png"),
  },
  claude: {
    scarf: require("../../../assets/bot-avatar-accessories/claude-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/claude-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/claude-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/claude-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/claude-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/claude-cape.png"),
  },
  qwen: {
    scarf: require("../../../assets/bot-avatar-accessories/qwen-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/qwen-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/qwen-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/qwen-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/qwen-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/qwen-cape.png"),
  },
  glm: {
    scarf: require("../../../assets/bot-avatar-accessories/glm-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/glm-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/glm-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/glm-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/glm-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/glm-cape.png"),
  },
  kimi: {
    scarf: require("../../../assets/bot-avatar-accessories/kimi-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/kimi-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/kimi-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/kimi-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/kimi-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/kimi-cape.png"),
  },
  bun: {
    scarf: require("../../../assets/bot-avatar-accessories/bun-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/bun-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/bun-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/bun-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/bun-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/bun-cape.png"),
  },
  relay: {
    scarf: require("../../../assets/bot-avatar-accessories/relay-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/relay-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/relay-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/relay-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/relay-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/relay-cape.png"),
  },
  penguin: {
    scarf: require("../../../assets/bot-avatar-accessories/penguin-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/penguin-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/penguin-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/penguin-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/penguin-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/penguin-cape.png"),
  },
  nailoong: {
    scarf: require("../../../assets/bot-avatar-accessories/nailoong-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/nailoong-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/nailoong-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/nailoong-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/nailoong-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/nailoong-cape.png"),
  },
  gemini: {
    scarf: require("../../../assets/bot-avatar-accessories/gemini-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/gemini-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/gemini-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/gemini-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/gemini-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/gemini-cape.png"),
  },
  grok: {
    scarf: require("../../../assets/bot-avatar-accessories/grok-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/grok-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/grok-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/grok-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/grok-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/grok-cape.png"),
  },
  "kit-t": {
    scarf: require("../../../assets/bot-avatar-accessories/kit-t-scarf.png"),
    glasses: require("../../../assets/bot-avatar-accessories/kit-t-glasses.png"),
    bow: require("../../../assets/bot-avatar-accessories/kit-t-bow.png"),
    topHat: require("../../../assets/bot-avatar-accessories/kit-t-topHat.png"),
    starClip: require("../../../assets/bot-avatar-accessories/kit-t-starClip.png"),
    cape: require("../../../assets/bot-avatar-accessories/kit-t-cape.png"),
  },
};

export const BOT_PICKER_ACCESSORY_IMAGES: AccessoryImages = {
  scarf: require("../../../assets/bot-avatar-accessories/picker-scarf.png"),
  glasses: require("../../../assets/bot-avatar-accessories/picker-glasses.png"),
  bow: require("../../../assets/bot-avatar-accessories/picker-bow.png"),
  topHat: require("../../../assets/bot-avatar-accessories/picker-topHat.png"),
  starClip: require("../../../assets/bot-avatar-accessories/picker-starClip.png"),
  cape: require("../../../assets/bot-avatar-accessories/picker-cape.png"),
};
