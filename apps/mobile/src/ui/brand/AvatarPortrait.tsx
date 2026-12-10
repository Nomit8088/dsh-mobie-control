import { Image, Text, View, type ImageSourcePropType } from "react-native";

import cetusBlink from "../../../assets/bot-avatar-expressions/cetus-blink.png";
import cetusThinking from "../../../assets/bot-avatar-expressions/cetus-thinking.png";
import cetusHappy from "../../../assets/bot-avatar-expressions/cetus-happy.png";
import gptBlink from "../../../assets/bot-avatar-expressions/gpt-blink.png";
import gptThinking from "../../../assets/bot-avatar-expressions/gpt-thinking.png";
import gptHappy from "../../../assets/bot-avatar-expressions/gpt-happy.png";
import claudeBlink from "../../../assets/bot-avatar-expressions/claude-blink.png";
import claudeThinking from "../../../assets/bot-avatar-expressions/claude-thinking.png";
import claudeHappy from "../../../assets/bot-avatar-expressions/claude-happy.png";
import qwenBlink from "../../../assets/bot-avatar-expressions/qwen-blink.png";
import qwenThinking from "../../../assets/bot-avatar-expressions/qwen-thinking.png";
import qwenHappy from "../../../assets/bot-avatar-expressions/qwen-happy.png";
import glmBlink from "../../../assets/bot-avatar-expressions/glm-blink.png";
import glmThinking from "../../../assets/bot-avatar-expressions/glm-thinking.png";
import glmHappy from "../../../assets/bot-avatar-expressions/glm-happy.png";
import kimiBlink from "../../../assets/bot-avatar-expressions/kimi-blink.png";
import kimiThinking from "../../../assets/bot-avatar-expressions/kimi-thinking.png";
import kimiHappy from "../../../assets/bot-avatar-expressions/kimi-happy.png";
import bunBlink from "../../../assets/bot-avatar-expressions/bun-blink.png";
import bunThinking from "../../../assets/bot-avatar-expressions/bun-thinking.png";
import bunHappy from "../../../assets/bot-avatar-expressions/bun-happy.png";
import relayBlink from "../../../assets/bot-avatar-expressions/relay-blink.png";
import relayThinking from "../../../assets/bot-avatar-expressions/relay-thinking.png";
import relayHappy from "../../../assets/bot-avatar-expressions/relay-happy.png";
import penguinBlink from "../../../assets/bot-avatar-expressions/penguin-blink.png";
import penguinThinking from "../../../assets/bot-avatar-expressions/penguin-thinking.png";
import penguinHappy from "../../../assets/bot-avatar-expressions/penguin-happy.png";
import nailoongBlink from "../../../assets/bot-avatar-expressions/nailoong-blink.png";
import nailoongThinking from "../../../assets/bot-avatar-expressions/nailoong-thinking.png";
import nailoongHappy from "../../../assets/bot-avatar-expressions/nailoong-happy.png";
import geminiBlink from "../../../assets/bot-avatar-expressions/gemini-blink.png";
import geminiThinking from "../../../assets/bot-avatar-expressions/gemini-thinking.png";
import geminiHappy from "../../../assets/bot-avatar-expressions/gemini-happy.png";
import grokBlink from "../../../assets/bot-avatar-expressions/grok-blink.png";
import grokThinking from "../../../assets/bot-avatar-expressions/grok-thinking.png";
import grokHappy from "../../../assets/bot-avatar-expressions/grok-happy.png";
import kitTBlink from "../../../assets/bot-avatar-expressions/kit-t-blink.png";
import kitTThinking from "../../../assets/bot-avatar-expressions/kit-t-thinking.png";
import kitTHappy from "../../../assets/bot-avatar-expressions/kit-t-happy.png";
import bun from "../../../assets/bot-avatars/bun.png";
import penguin from "../../../assets/bot-avatars/penguin.png";
import relay from "../../../assets/bot-avatars/relay.png";
import claudeScribe from "../../../assets/bot-avatars/claude-scribe.png";
import glmFox from "../../../assets/bot-avatars/glm-fox.png";
import gptDragon from "../../../assets/bot-avatars/gpt-dragon.png";
import kimiMoon from "../../../assets/bot-avatars/kimi-moon.png";
import qwenFan from "../../../assets/bot-avatars/qwen-fan.png";
import nailoong from "../../../assets/bot-avatars/nailoong.png";
import gemini from "../../../assets/bot-avatars/gemini.png";
import grok from "../../../assets/bot-avatars/grok.png";
import kitT from "../../../assets/bot-avatars/kit-t.png";
import whaleMark from "../../../assets/brand/whale-maid.png";
import type { AvatarPresetId } from "../../theme/appearance-identity.ts";
import type { BotAvatarAccessory } from "../../theme/bot-appearance.ts";
import { text } from "../codex/Primitives.tsx";
import { useCodexColors } from "../codex/tokens.ts";
import { AvatarMotionImage, type AvatarExpressions } from "./AvatarMotionImage.tsx";
import type { AvatarMotionProps } from "./avatar-motion.ts";
import { BOT_PORTRAIT_ACCESSORY_IMAGES } from "./bot-avatar-accessory-images.ts";

const PORTRAITS = {
  whale: whaleMark,
  gpt: gptDragon,
  claude: claudeScribe,
  qwen: qwenFan,
  glm: glmFox,
  kimi: kimiMoon,
  bun,
  relay,
  penguin,
  nailoong,
  gemini,
  grok,
  "kit-t": kitT,
} satisfies Record<AvatarPresetId, ImageSourcePropType>;

const EXPRESSIONS = {
  whale: { blink: cetusBlink, thinking: cetusThinking, happy: cetusHappy },
  gpt: { blink: gptBlink, thinking: gptThinking, happy: gptHappy },
  claude: { blink: claudeBlink, thinking: claudeThinking, happy: claudeHappy },
  qwen: { blink: qwenBlink, thinking: qwenThinking, happy: qwenHappy },
  glm: { blink: glmBlink, thinking: glmThinking, happy: glmHappy },
  kimi: { blink: kimiBlink, thinking: kimiThinking, happy: kimiHappy },
  bun: { blink: bunBlink, thinking: bunThinking, happy: bunHappy },
  relay: { blink: relayBlink, thinking: relayThinking, happy: relayHappy },
  penguin: { blink: penguinBlink, thinking: penguinThinking, happy: penguinHappy },
  nailoong: { blink: nailoongBlink, thinking: nailoongThinking, happy: nailoongHappy },
  gemini: { blink: geminiBlink, thinking: geminiThinking, happy: geminiHappy },
  grok: { blink: grokBlink, thinking: grokThinking, happy: grokHappy },
  "kit-t": { blink: kitTBlink, thinking: kitTThinking, happy: kitTHappy },
} satisfies Record<AvatarPresetId, AvatarExpressions>;

export function AvatarPortrait({ preset, size, fallback, accessory, motion }: {
  preset: AvatarPresetId | null;
  size: number;
  fallback?: string | undefined;
  accessory?: BotAvatarAccessory | null | undefined;
  motion?: AvatarMotionProps | undefined;
}) {
  const colors = useCodexColors();
  const portraitSize = size * (preset === "whale" ? 0.78 : 0.86);
  const portraitStyle = { width: portraitSize, height: portraitSize };
  const portraitInset = (size - portraitSize) / 2;
  const accessorySource = preset && accessory ? BOT_PORTRAIT_ACCESSORY_IMAGES[preset][accessory] : undefined;
  return (
    <View importantForAccessibility="no-hide-descendants" style={{
      width: size,
      height: size,
      borderRadius: Math.round(size * 0.34),
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    }}>
      {preset ? (
        motion ? (
          <AvatarMotionImage
            source={PORTRAITS[preset]}
            expressions={EXPRESSIONS[preset]}
            accessorySource={accessorySource}
            size={portraitSize}
            {...motion}
          />
        ) : (
          <>
            <Image
              source={PORTRAITS[preset]}
              resizeMode="contain"
              style={portraitStyle}
              {...(accessorySource === undefined ? {} : { fadeDuration: 0 })}
            />
            {accessorySource === undefined ? null : (
              <Image
                source={accessorySource}
                fadeDuration={0}
                resizeMode="contain"
                style={[portraitStyle, { position: "absolute", top: portraitInset, left: portraitInset }]}
              />
            )}
          </>
        )
      ) : (
        <Text allowFontScaling={false} style={text(Math.round(size * 0.48), {
          color: colors.text, weight: "700", includeFontPadding: false,
        })}>
          {fallback}
        </Text>
      )}
    </View>
  );
}
