import { Pressable, Text, View } from "react-native";
import { DEFAULT_AVATAR_PRESET, botAvatarPreset } from "../../theme/appearance-identity.ts";
import type { BotAvatarAccessory } from "../../theme/bot-appearance.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { AvatarPortrait } from "../brand/AvatarPortrait.tsx";
import type { AvatarMotionProps } from "../brand/avatar-motion.ts";
import { StarIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

export function BotAvatar({
  avatar,
  accessory,
  size = 44,
  unreadCount,
  muted,
  presence,
  motion,
}: {
  avatar?: string | null | undefined;
  accessory?: BotAvatarAccessory | null | undefined;
  name: string;
  size?: number;
  unreadCount?: number;
  muted?: boolean;
  motion?: AvatarMotionProps | undefined;
  presence?: "online" | "warn" | "preparing" | "muted" | undefined;
}) {
  const colors = useCodexColors();
  const { resolvedScheme } = useTheme();
  const preset = botAvatarPreset(avatar) ?? DEFAULT_AVATAR_PRESET;

  const diameter = Math.min(14, Math.max(11, Math.round(size * 0.24)));
  const badgeNode = presence ? (
    <View
      style={{
        position: "absolute",
        right: -1,
        bottom: -1,
        width: diameter,
        height: diameter,
        borderRadius: diameter / 2,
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
      {!!unreadCount && <BotUnreadBadge count={unreadCount} muted={muted} />}
    </View>
  );
}

export function BotUnreadBadge({ count, muted }: { count: number; muted?: boolean | undefined }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (count <= 0) return null;
  return <View style={{ position: "absolute", top: -5, right: -6, minWidth: 22, minHeight: 22, paddingHorizontal: 5,
    borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: colors.bg,
    backgroundColor: muted ? colors.bgPill : colors.danger }}>
    <Text maxFontSizeMultiplier={1.25} style={text(fonts.micro, { color: muted ? colors.textSecondary : colors.invert, weight: "700" })}>
      {count > 99 ? "99+" : String(count)}
    </Text>
  </View>;
}

export function BotPinBadge({ name, onUnpin }: { name: string; onUnpin?: (() => void) | undefined }) {
  const colors = useCodexColors();
  const star = <StarIcon size={16} color={colors.v2Amber} />;
  if (!onUnpin) return star;
  return <Pressable accessibilityRole="button" accessibilityLabel={`取消置顶 ${name}`}
    onPress={event => { event.stopPropagation(); onUnpin(); }}
    style={({ pressed }) => ({ width: 44, height: 44, alignItems: "center", justifyContent: "center", marginHorizontal: -8,
      opacity: pressed ? 0.5 : 1 })}>{star}</Pressable>;
}
