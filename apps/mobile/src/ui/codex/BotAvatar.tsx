import { Image, Pressable, Text, TextInput, View } from "react-native";
import { BOT_PERSONAL_AVATAR_COLORS, BOT_PERSONAL_AVATAR_SHAPES, BOT_PERSONAL_MAX_NAME, isBotPersonalAvatar, type BotPersonalAvatar } from "@dsh-mobile/protocol";
import whaleMark from "../../../assets/brand/whale-maid.png";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { sessionAvatarRing } from "../brand/session-avatar-status.ts";
import { SparkIcon } from "./icons.tsx";
import { Card, Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

type Shape = (typeof BOT_PERSONAL_AVATAR_SHAPES)[number];
type Color = (typeof BOT_PERSONAL_AVATAR_COLORS)[number];

const shapeLabels: Record<Shape, string> = {
  whale: "小鲸鱼", wave: "海浪", star: "星星", moon: "月亮", leaf: "叶子", spark: "火花",
};
const colorLabels: Record<Color, string> = {
  slate: "岩灰", blue: "海蓝", teal: "青色", amber: "琥珀", rose: "玫瑰", violet: "紫色",
};
const colorStatuses = {
  slate: "idle", blue: "processing", teal: "question", amber: "approval", rose: "failed", violet: "thinking",
} as const;

function avatarParts(avatar: BotPersonalAvatar): [Shape, Color] {
  return avatar.split(":") as [Shape, Color];
}

export function BotAvatar({ avatar, name, size = 44 }: { avatar?: string | null; name: string; size?: number }) {
  const colors = useCodexColors();
  const { resolvedScheme } = useTheme();
  const [shape, color] = isBotPersonalAvatar(avatar) ? avatarParts(avatar) : [null, null];
  const ink = color ? sessionAvatarRing(colorStatuses[color], resolvedScheme) : colors.text;
  const glyphSize = Math.round(size * 0.56);
  const glyphs = { wave: "≋", star: "★", moon: "☾" } as const;
  return <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, flexShrink: 0,
    alignItems: "center", justifyContent: "center", borderRadius: Math.round(size * 0.34), borderWidth: 1,
    borderColor: color ? `${ink}82` : colors.borderStrong, backgroundColor: color ? `${ink}22` : colors.bgRow }}>
    {shape === "whale" ? <Image source={whaleMark} resizeMode="contain" style={{ width: size * 0.78, height: size * 0.78 }} />
      : shape === "spark" ? <SparkIcon size={glyphSize} color={ink} />
        : shape === "leaf" ? <View style={{ width: glyphSize * 0.8, height: glyphSize * 0.8, borderColor: ink, borderWidth: 2,
          borderTopLeftRadius: glyphSize * 0.7, borderBottomRightRadius: glyphSize * 0.7 }} />
          : <Text allowFontScaling={false} style={text(glyphSize, { color: ink, weight: "600", includeFontPadding: false })}>
            {shape ? glyphs[shape] : ([...name.trim()][0] ?? "B").toUpperCase()}
          </Text>}
  </View>;
}

export function BotIdentityFields({ name, avatar, onName, onAvatar, disabled, onSubmit }: {
  name: string;
  avatar: BotPersonalAvatar;
  onName: (name: string) => void;
  onAvatar: (avatar: BotPersonalAvatar) => void;
  disabled: boolean;
  onSubmit?: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const [shape, color] = avatarParts(avatar);
  return <>
    <Card style={{ padding: metrics.space.lg, flexDirection: "row", alignItems: "center", gap: metrics.space.lg }}>
      <BotAvatar avatar={avatar} name={name} size={68} />
      <View style={{ flex: 1, gap: metrics.space.xs }}>
        <Hint>Bot 预览</Hint>
        <Text style={text(fonts.large, { color: colors.text, weight: "700" })}>{name.trim() || "个人 Bot"}</Text>
      </View>
    </Card>
    <View style={{ gap: metrics.space.sm }}>
      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>名称</Text>
      <TextInput accessibilityLabel="Bot 名称" placeholder="给你的 Bot 起个名字" placeholderTextColor={colors.textTertiary}
        value={name} onChangeText={onName} editable={!disabled} returnKeyType="done" autoCorrect={false}
        onSubmitEditing={onSubmit} maxLength={BOT_PERSONAL_MAX_NAME * 2}
        style={text(fonts.body, { color: colors.text, minHeight: 50, borderRadius: metrics.radius.card,
          borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.bgElevated, paddingHorizontal: metrics.space.md })} />
      {[...name.trim()].length > BOT_PERSONAL_MAX_NAME && <Hint accessibilityLiveRegion="polite">名称最多 {BOT_PERSONAL_MAX_NAME} 个字符。</Hint>}
    </View>
    <View style={{ gap: metrics.space.sm }}>
      <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>头像图案</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
        {BOT_PERSONAL_AVATAR_SHAPES.map(choice => <Pressable key={choice} accessibilityRole="button"
          accessibilityLabel={shapeLabels[choice]} accessibilityState={{ selected: choice === shape, disabled }}
          disabled={disabled} onPress={() => onAvatar(`${choice}:${color}`)} style={({ pressed }) => ({
            width: 48, height: 48, borderRadius: 14, borderWidth: 2, alignItems: "center", justifyContent: "center",
            borderColor: choice === shape ? colors.accent : "transparent", backgroundColor: pressed ? colors.bgRow : "transparent",
          })}>
          <BotAvatar name="" avatar={`${choice}:${color}`} size={36} />
        </Pressable>)}
      </View>
    </View>
    <View style={{ gap: metrics.space.sm }}>
      <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>头像颜色</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
        {BOT_PERSONAL_AVATAR_COLORS.map(choice => {
          const ink = sessionAvatarRing(colorStatuses[choice], resolvedScheme);
          return <Pressable key={choice} accessibilityRole="button" accessibilityLabel={colorLabels[choice]}
            accessibilityState={{ selected: choice === color, disabled }} disabled={disabled} onPress={() => onAvatar(`${shape}:${choice}`)}
            style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, borderWidth: 2, alignItems: "center", justifyContent: "center",
              borderColor: choice === color ? colors.accent : "transparent", backgroundColor: pressed ? colors.bgRow : "transparent" })}>
            <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: ink }} />
          </Pressable>;
        })}
      </View>
    </View>
  </>;
}
