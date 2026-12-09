import { Text, View } from "react-native";
import { DEFAULT_AVATAR_PRESET, botAvatarPreset } from "../../theme/appearance-identity.ts";
import type { BotAvatarAccessory } from "../../theme/bot-appearance.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { AvatarPortrait } from "../brand/AvatarPortrait.tsx";
import type { AvatarMotionProps } from "../brand/avatar-motion.ts";
import { text } from "./Primitives.tsx";
import { useCodexColors } from "./tokens.ts";

export function BotAvatar({
  avatar,
  accessory,
  size = 44,
  pinBadge = false,
  presence,
  motion,
}: {
  avatar?: string | null | undefined;
  accessory?: BotAvatarAccessory | null | undefined;
  name: string;
  size?: number;
  pinBadge?: boolean;
  motion?: AvatarMotionProps | undefined;
  presence?: "online" | "warn" | "preparing" | "muted" | undefined;
}) {
  const colors = useCodexColors();
  const { resolvedScheme } = useTheme();
  const preset = botAvatarPreset(avatar) ?? DEFAULT_AVATAR_PRESET;

  const badgeNode = pinBadge ? (
    <BotPinBadge size={size} />
  ) : presence ? (
    <View
      style={{
        position: "absolute",
        right: -1,
        bottom: -1,
        width: Math.max(10, Math.round(size * 0.24)),
        height: Math.max(10, Math.round(size * 0.24)),
        borderRadius: Math.max(5, Math.round(size * 0.12)),
        borderWidth: 2,
        borderColor: colors.bg,
        backgroundColor:
          presence === "online"
            ? colors.online
            : presence === "warn"
              ? colors.warn
              : presence === "preparing"
                ? (resolvedScheme === "dark" ? "#3B82F6" : "#2563EB")
                : colors.textTertiary,
      }}
    />
  ) : null;

  return (
    <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, flexShrink: 0, position: "relative" }}>
      <AvatarPortrait preset={preset} size={size} accessory={accessory} motion={motion} />
      {badgeNode}
    </View>
  );
}

/** Amber star shown on pinned tiles; `size` is the avatar it decorates. */
export function BotPinBadge({ size }: { size: number }) {
  const colors = useCodexColors();
  return (
    <View
      style={{
        position: "absolute",
        right: -2,
        bottom: -2,
        width: Math.max(18, Math.round(size * 0.28)),
        height: Math.max(18, Math.round(size * 0.28)),
        borderRadius: Math.max(9, Math.round(size * 0.14)),
        backgroundColor: "#F59E0B",
        borderWidth: 2,
        borderColor: colors.bg,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        allowFontScaling={false}
        style={text(Math.max(9, Math.round(size * 0.14)), {
          color: "#FFFFFF",
          weight: "800",
          includeFontPadding: false,
        })}
      >
        ★
      </Text>
    </View>
  );
}
