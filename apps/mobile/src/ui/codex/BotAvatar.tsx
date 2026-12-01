import { useEffect, useState, type ReactNode } from "react";
import { Animated, Easing, Image, Pressable, Text, TextInput, View } from "react-native";
import {
  BOT_PERSONAL_AVATAR_COLORS,
  BOT_PERSONAL_AVATAR_SHAPES,
  BOT_PERSONAL_MAX_NAME,
  isBotPersonalAvatar,
  type BotPersonalAvatar,
} from "@dsh-mobile/protocol";
import whaleMark from "../../../assets/brand/whale-maid.png";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { sessionAvatarRing, type SessionAvatarStatus } from "../brand/session-avatar-status.ts";
import { Card, Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

type Shape = (typeof BOT_PERSONAL_AVATAR_SHAPES)[number];
type Color = (typeof BOT_PERSONAL_AVATAR_COLORS)[number];

const shapeLabels: Record<Shape, string> = {
  whale: "小鲸鱼",
  wave: "海浪",
  star: "星星",
  moon: "月亮",
  leaf: "叶子",
  spark: "火花",
};

const colorLabels: Record<Color, string> = {
  slate: "岩灰",
  blue: "海蓝",
  teal: "青色",
  amber: "琥珀",
  rose: "玫瑰",
  violet: "紫色",
};

/** Vibrant character fill palette mapped 1-to-1 to the exact 6 protocol colors. */
const CHARACTER_FILLS: Record<"dark" | "light", Record<Color, string>> = {
  dark: {
    slate: "#71717A",
    blue: "#3B82F6",
    teal: "#14B8A6",
    amber: "#F59E0B",
    rose: "#F43F5E",
    violet: "#8B5CF6",
  },
  light: {
    slate: "#64748B",
    blue: "#2563EB",
    teal: "#0D9488",
    amber: "#F59E0B",
    rose: "#F43F5E",
    violet: "#7C3AED",
  },
};

function avatarParts(avatar: BotPersonalAvatar): [Shape, Color] {
  return avatar.split(":") as [Shape, Color];
}

function TwinEyes({ size }: { size: number }) {
  const eyeW = Math.max(2.6, Math.round(size * 0.095));
  const eyeH = Math.max(6, Math.round(size * 0.22));
  const gap = Math.max(3, Math.round(size * 0.09));
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap,
        transform: [{ rotate: "-10deg" }, { translateX: Math.round(size * 0.03) }],
      }}
    >
      <View style={{ width: eyeW, height: eyeH, borderRadius: eyeW / 2, backgroundColor: "#FFFFFF" }} />
      <View style={{ width: eyeW, height: eyeH, borderRadius: eyeW / 2, backgroundColor: "#FFFFFF" }} />
    </View>
  );
}

/**
 * Expressive Grok-inspired character BotAvatar backed 100% by the existing
 * `@dsh-mobile/protocol` 6 shapes × 6 colors enum.
 */
export function BotAvatar({
  avatar,
  name,
  size = 44,
  pinBadge = false,
  presence,
}: {
  avatar?: string | null;
  name: string;
  size?: number;
  pinBadge?: boolean;
  presence?: "online" | "warn" | "preparing" | "muted" | undefined;
}) {
  const colors = useCodexColors();
  const { resolvedScheme } = useTheme();
  const [shape, color] = isBotPersonalAvatar(avatar) ? avatarParts(avatar) : [null, null];
  const fill = color ? CHARACTER_FILLS[resolvedScheme][color] : null;
  const glyphSize = Math.round(size * 0.48);

  const badgeNode = pinBadge ? (
    <View
      style={{
        position: "absolute",
        right: -2,
        bottom: -2,
        width: Math.max(18, Math.round(size * 0.28)),
        height: Math.max(18, Math.round(size * 0.28)),
        borderRadius: Math.max(9, Math.round(size * 0.14)),
        backgroundColor: CHARACTER_FILLS[resolvedScheme].amber,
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
                ? CHARACTER_FILLS[resolvedScheme].blue
                : colors.textTertiary,
      }}
    />
  ) : null;

  let body: ReactNode;
  if (shape === "whale" && fill) {
    body = (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.34),
          borderWidth: 1.5,
          borderColor: `${fill}75`,
          backgroundColor: `${fill}24`,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Image source={whaleMark} resizeMode="contain" style={{ width: size * 0.78, height: size * 0.78 }} />
      </View>
    );
  } else if (shape && fill) {
    // Distinct playful geometric silhouettes for wave / star / moon / leaf / spark with twin eyes.
    const silhouetteStyle =
      shape === "wave"
        ? {
            width: size * 0.94,
            height: size * 0.74,
            borderRadius: Math.round(size * 0.37),
            transform: [{ rotate: "-12deg" }],
          }
        : shape === "star"
          ? {
              width: size * 0.86,
              height: size * 0.86,
              borderRadius: Math.round(size * 0.24),
              transform: [{ rotate: "14deg" }],
            }
          : shape === "moon"
            ? {
                width: size * 0.9,
                height: size * 0.9,
                borderRadius: Math.round(size * 0.45),
                borderBottomLeftRadius: Math.round(size * 0.18),
              }
            : shape === "leaf"
              ? {
                  width: size * 0.88,
                  height: size * 0.88,
                  borderTopLeftRadius: Math.round(size * 0.44),
                  borderBottomRightRadius: Math.round(size * 0.44),
                  borderTopRightRadius: Math.round(size * 0.16),
                  borderBottomLeftRadius: Math.round(size * 0.44),
                }
              : {
                  // spark: chubby pebble squircle
                  width: size * 0.92,
                  height: size * 0.86,
                  borderRadius: Math.round(size * 0.38),
                  borderTopRightRadius: Math.round(size * 0.28),
                };

    body = (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <View
          style={{
            ...silhouetteStyle,
            backgroundColor: fill,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View style={shape === "wave" ? { transform: [{ rotate: "12deg" }] } : shape === "star" ? { transform: [{ rotate: "-14deg" }] } : undefined}>
            <TwinEyes size={size} />
          </View>
        </View>
      </View>
    );
  } else {
    // Fallback for managed Bots with null/custom avatar string: clean soft monogram tile.
    body = (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.34),
          borderWidth: 1,
          borderColor: colors.borderStrong,
          backgroundColor: colors.bgRow,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text allowFontScaling={false} style={text(glyphSize, { color: colors.text, weight: "700", includeFontPadding: false })}>
          {([...name.trim()][0] ?? "B").toUpperCase()}
        </Text>
      </View>
    );
  }

  return (
    <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, flexShrink: 0, position: "relative" }}>
      {body}
      {badgeNode}
    </View>
  );
}

/** Header-grade BotAvatar wrapped in the unified Cetus semantic status ring. */
export function BotAvatarWithRing({
  avatar,
  name,
  status,
  size = 38,
}: {
  avatar?: string | null;
  name: string;
  status: SessionAvatarStatus;
  size?: number;
}) {
  const { resolvedScheme, reduceMotion } = useTheme();
  const [progress] = useState(() => new Animated.Value(0));
  const animated = !reduceMotion && (status === "searching" || status === "thinking" || status === "processing");

  useEffect(() => {
    if (!animated) return;
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 2400,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [animated, progress]);

  const scale = progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.05, 1] });
  const ringColor = sessionAvatarRing(status, resolvedScheme);
  const dashed = status === "connecting" || status === "disconnected";
  const innerSize = Math.max(22, size - 8);

  const ring = (
    <View
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.36),
        borderWidth: 2,
        borderColor: ringColor,
        borderStyle: dashed ? "dashed" : "solid",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <BotAvatar avatar={avatar} name={name} size={innerSize} />
    </View>
  );

  if (animated) {
    return <Animated.View style={{ transform: [{ scale }] }}>{ring}</Animated.View>;
  }
  return ring;
}

export function BotIdentityFields({
  name,
  avatar,
  onName,
  onAvatar,
  disabled,
  onSubmit,
  subtitle,
}: {
  name: string;
  avatar: BotPersonalAvatar;
  onName: (name: string) => void;
  onAvatar: (avatar: BotPersonalAvatar) => void;
  disabled: boolean;
  onSubmit?: () => void;
  subtitle?: string;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const [shape, color] = avatarParts(avatar);
  const charCount = [...name.trim()].length;
  const overLimit = charCount > BOT_PERSONAL_MAX_NAME;

  return (
    <>
      <Card
        style={{
          paddingVertical: metrics.space.xl,
          paddingHorizontal: metrics.space.lg,
          alignItems: "center",
          gap: metrics.space.sm,
        }}
      >
        <BotAvatar avatar={avatar} name={name} size={76} />
        <Text style={text(fonts.large, { color: colors.text, weight: "700", textAlign: "center" })}>
          {name.trim() || "你的个人 Bot"}
        </Text>
        {subtitle ? (
          <Text style={text(fonts.tiny, { color: colors.textSecondary, textAlign: "center" })}>
            {subtitle}
          </Text>
        ) : null}
      </Card>

      <View style={{ gap: metrics.space.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>名称</Text>
          <Text style={text(fonts.micro, { color: overLimit ? colors.danger : colors.textTertiary })}>
            {`${charCount} / ${BOT_PERSONAL_MAX_NAME}`}
          </Text>
        </View>
        <TextInput
          accessibilityLabel="Bot 名称"
          placeholder="给你的 Bot 起个名字，如：研究员"
          placeholderTextColor={colors.textTertiary}
          value={name}
          onChangeText={onName}
          editable={!disabled}
          returnKeyType="done"
          autoCorrect={false}
          onSubmitEditing={onSubmit}
          maxLength={BOT_PERSONAL_MAX_NAME * 2}
          style={text(fonts.body, {
            color: colors.text,
            minHeight: 50,
            borderRadius: metrics.radius.card,
            borderWidth: 1,
            borderColor: overLimit ? colors.danger : colors.borderStrong,
            backgroundColor: colors.bgElevated,
            paddingHorizontal: metrics.space.md,
          })}
        />
        {overLimit ? <Hint accessibilityLiveRegion="polite">名称最多 {BOT_PERSONAL_MAX_NAME} 个字符。</Hint> : null}
      </View>

      <View style={{ gap: metrics.space.sm }}>
        <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>
          形象图案
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          {BOT_PERSONAL_AVATAR_SHAPES.map(choice => (
            <Pressable
              key={choice}
              accessibilityRole="button"
              accessibilityLabel={shapeLabels[choice]}
              accessibilityState={{ selected: choice === shape, disabled }}
              disabled={disabled}
              onPress={() => onAvatar(`${choice}:${color}`)}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: 14,
                borderWidth: 2,
                alignItems: "center",
                justifyContent: "center",
                borderColor: choice === shape ? colors.accent : "transparent",
                backgroundColor: choice === shape || pressed ? colors.bgRow : colors.bgElevated,
              })}
            >
              <BotAvatar name="" avatar={`${choice}:${color}`} size={34} />
            </Pressable>
          ))}
        </View>
      </View>

      <View style={{ gap: metrics.space.sm }}>
        <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>
          形象颜色
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          {BOT_PERSONAL_AVATAR_COLORS.map(choice => {
            const swatch = CHARACTER_FILLS[resolvedScheme][choice];
            return (
              <Pressable
                key={choice}
                accessibilityRole="button"
                accessibilityLabel={colorLabels[choice]}
                accessibilityState={{ selected: choice === color, disabled }}
                disabled={disabled}
                onPress={() => onAvatar(`${shape}:${choice}`)}
                style={({ pressed }) => ({
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  borderWidth: 2,
                  alignItems: "center",
                  justifyContent: "center",
                  borderColor: choice === color ? colors.accent : "transparent",
                  backgroundColor: choice === color || pressed ? colors.bgRow : "transparent",
                })}
              >
                <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: swatch }} />
              </Pressable>
            );
          })}
        </View>
      </View>
    </>
  );
}
