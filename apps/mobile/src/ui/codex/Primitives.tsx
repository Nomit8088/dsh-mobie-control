/**
 * Neutral rows, pills and typography for the Codex mobile control surface.
 * Colours resolve from the active palette for light and dark themes.
 */
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";

import { useTheme } from "../../theme/ThemeProvider.tsx";
import { ScalePressable } from "./Motion.tsx";
import { useCodexColors, useCodexFonts, useCodexFontScale, metrics, type CodexColors } from "./tokens.ts";

/**
 * Options for {@link text}.
 *
 * `color` is deliberately **required**, not optional. React Native falls back to
 * a platform default (black) when no colour is given, which is invisible on this
 * dark canvas. Making it a required property turns "I forgot
 * the colour" into a compile error instead of a text that only disappears on a
 * real device — the design preview cannot catch it because it hard-codes colours
 * in CSS.
 *
 * Always pass a role from the active palette (`colors.text`, `colors.textSecondary`,
 * `colors.textTertiary`, …) rather than a literal, so light mode keeps working.
 */
export type TextOptions = Omit<TextStyle, "fontSize" | "fontWeight" | "fontFamily" | "letterSpacing" | "color"> & {
  /** Required ink colour, taken from the active palette. */
  color: string;
  /** Shorthand for fontWeight (kept short at call sites). */
  weight?: TextStyle["fontWeight"];
  letterSpacing?: number;
  /** Use the platform monospace face. */
  mono?: boolean;
};

/**
 * Flat text style helper. Accepts the handful of TextStyle props the control
 * surface actually uses so call sites stay short and consistent.
 *
 * `options` is required and must carry `color` (see {@link TextOptions}); there is
 * no implicit default, by design.
 */
export function text(size: number, options: TextOptions): TextStyle {
  const { mono, weight, ...rest } = options;
  return {
    fontSize: size,
    fontWeight: weight ?? "400",
    ...(mono === true ? { fontFamily: "monospace" } : {}),
    ...rest,
  };
}

/** Full-width tappable list row with an optional hairline divider. */
export function ListRow({
  children,
  onPress,
  accessibilityLabel,
  style,
  divider = true,
}: {
  children: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  divider?: boolean;
}) {
  const colors = useCodexColors();
  const base: StyleProp<ViewStyle> = [
    {
      minHeight: 44,
      paddingHorizontal: metrics.space.xl,
      paddingVertical: metrics.space.lg,
      borderBottomWidth: divider ? 1 : 0,
      borderBottomColor: colors.hairline,
    },
    style,
  ];
  const { reduceMotion } = useTheme();
  if (onPress === undefined) return <View style={base}>{children}</View>;
  return (
    <Pressable android_ripple={reduceMotion ? undefined : { color: colors.hairline, foreground: true }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => [base, pressed ? { backgroundColor: colors.bgRow } : null]}
    >
      {children}
    </Pressable>
  );
}

export type PillTone = "active" | "idle" | "danger" | "success";

export function Pill({
  children,
  onPress,
  tone = "idle",
  accessibilityLabel,
  style,
}: {
  children: ReactNode;
  onPress?: () => void;
  tone?: PillTone;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useCodexColors();
  const background =
    tone === "active"
      ? colors.bgPill
      : tone === "danger"
        ? colors.dangerSoft
        : tone === "success"
          ? colors.onlineSoft
          : colors.bgPillIdle;
  const border = tone === "active" ? colors.borderStrong : tone === "danger" ? colors.danger : colors.border;
  const base: StyleProp<ViewStyle> = [
    {
      flexDirection: "row",
      alignItems: "center",
      gap: metrics.space.sm,
      minHeight: 40,
      paddingVertical: metrics.space.sm,
      paddingHorizontal: metrics.space.md + 2,
      borderRadius: metrics.radius.chip,
      backgroundColor: background,
      borderWidth: 1,
      borderColor: border,
    },
    style,
  ];
  const { reduceMotion } = useTheme();
  if (onPress === undefined) return <View style={base}>{children}</View>;
  return (
    <Pressable android_ripple={reduceMotion ? undefined : { color: colors.hairline, foreground: true }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: tone === "active" }}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [base, pressed ? { opacity: 0.7 } : null]}
    >
      {children}
    </Pressable>
  );
}

/** Solid neutral primary action with secondary and destructive variants. */
export function ActionButton({
  label,
  icon,
  onPress,
  variant = "secondary",
  disabled = false,
  size = "md",
  accessibilityLabel,
  style,
}: {
  label: string;
  icon?: ReactNode;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger" | "brand";
  disabled?: boolean;
  size?: "sm" | "md";
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const fontScale = useCodexFontScale();
  const background = variant === "brand" ? colors.v2Action : variant === "primary" ? colors.text : variant === "danger" ? colors.dangerSoft : colors.bgPill;
  const ink = variant === "brand" ? colors.v2ActionInk : variant === "primary" ? colors.invert : variant === "danger" ? colors.danger : colors.text;
  const flatStyle = style ? StyleSheet.flatten(style) : undefined;
  const containerStyle: ViewStyle | undefined = flatStyle
    ? {
        ...(flatStyle.alignSelf !== undefined ? { alignSelf: flatStyle.alignSelf } : {}),
        ...(flatStyle.flex !== undefined ? { flex: flatStyle.flex } : {}),
        ...(flatStyle.flexGrow !== undefined ? { flexGrow: flatStyle.flexGrow } : {}),
        ...(flatStyle.flexShrink !== undefined ? { flexShrink: flatStyle.flexShrink } : {}),
        ...(flatStyle.margin !== undefined ? { margin: flatStyle.margin } : {}),
        ...(flatStyle.marginHorizontal !== undefined ? { marginHorizontal: flatStyle.marginHorizontal } : {}),
        ...(flatStyle.marginVertical !== undefined ? { marginVertical: flatStyle.marginVertical } : {}),
        ...(flatStyle.marginTop !== undefined ? { marginTop: flatStyle.marginTop } : {}),
        ...(flatStyle.marginRight !== undefined ? { marginRight: flatStyle.marginRight } : {}),
        ...(flatStyle.marginBottom !== undefined ? { marginBottom: flatStyle.marginBottom } : {}),
        ...(flatStyle.marginLeft !== undefined ? { marginLeft: flatStyle.marginLeft } : {}),
      }
    : undefined;
  const innerStyle: ViewStyle | undefined = flatStyle
    ? {
        ...flatStyle,
        margin: undefined,
        marginHorizontal: undefined,
        marginVertical: undefined,
        marginTop: undefined,
        marginRight: undefined,
        marginBottom: undefined,
        marginLeft: undefined,
        alignSelf: undefined,
      }
    : undefined;

  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      containerStyle={containerStyle}
      style={({ pressed }) => [
        {
          backgroundColor: background,
          paddingHorizontal: size === "sm" ? metrics.space.md : metrics.space.lg + 2,
          paddingVertical: size === "sm" ? 9 : 13,
          minHeight: size === "sm" ? 44 : 46,
          borderWidth: 0,
          borderRadius: size === "sm" ? 22 : 23,
          flexDirection: "row",
          gap: icon ? metrics.space.sm : 0,
          alignItems: "center",
          justifyContent: "center",
          opacity: disabled ? 0.45 : pressed ? 0.84 : 1,
        },
        innerStyle,
      ]}
    >
      {icon}
      <Text style={text(size === "sm" ? fonts.small : Math.round(14 * fontScale * 2) / 2, { color: ink, weight: "600", textAlign: "center", flexShrink: 1 })}>
        {label}
      </Text>
    </ScalePressable>
  );
}

/** Section heading with optional trailing action ("会话 · 3   + 新建"). */
export function SectionHeader({
  title,
  trailing,
  tone = "default",
}: {
  title: string;
  trailing?: ReactNode;
  tone?: "default" | "alert";
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        paddingHorizontal: metrics.space.xl,
        paddingTop: metrics.space.xl,
        paddingBottom: metrics.space.sm,
        gap: metrics.space.sm,
      }}
    >
      <Text
        accessibilityRole="header"
        style={text(fonts.title, { weight: "600", color: tone === "alert" ? colors.warn : colors.text })}
      >
        {title}
      </Text>
      {trailing}
    </View>
  );
}

/** Muted explanatory line (the screenshot's grey paragraph). */
export function Hint({ children, style, accessibilityLiveRegion }: { children: ReactNode; style?: StyleProp<TextStyle>;
  accessibilityLiveRegion?: "none" | "polite" | "assertive" }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Text accessibilityLiveRegion={accessibilityLiveRegion} style={[text(fonts.body, { color: colors.textSecondary, lineHeight: Math.round(fonts.body * 1.53) }), style]}>{children}</Text>
  );
}

/** Card container used for sessions / fleet entries. */
export function Card({
  children,
  style,
  accent = false,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  accent?: boolean;
}) {
  const colors = useCodexColors();
  return (
    <View
      style={[
        {
          backgroundColor: colors.bgElevated,
          borderRadius: metrics.radius.card,
          borderWidth: 1,
          borderColor: accent ? colors.borderStrong : colors.border,
          padding: metrics.space.lg,
          gap: metrics.space.sm + 2,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/**
 * Badge tones. `running`/`idle`/`danger`/`online`/`offline` are the canonical
 * wire states; `success`/`alert`/`warn`/`muted` are accepted aliases so screens
 * can pass the domain tone helpers (e.g. `selfTestTone`) without re-mapping.
 *
 * `warn` exists for "waiting on the user" (待审批), which is amber throughout the
 * app — the 待处理 section header already uses `colors.warn`, so the same state
 * must not turn red just because it is drawn as a badge.
 */
export type BadgeTone =
  | "running"
  | "idle"
  | "danger"
  | "online"
  | "offline"
  | "success"
  | "alert"
  | "warn"
  | "muted";

export function Badge({ label, tone }: { label: string; tone: BadgeTone }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const map: Record<BadgeTone, { bg: string; fg: string }> = {
    running: { bg: colors.replyActionTint, fg: colors.replyActionInk },
    idle: { bg: colors.bgPill, fg: colors.textSecondary },
    danger: { bg: colors.dangerSoft, fg: colors.danger },
    online: { bg: colors.onlineSoft, fg: colors.online },
    offline: { bg: colors.bgPill, fg: colors.textTertiary },
    // aliases
    success: { bg: colors.onlineSoft, fg: colors.online },
    alert: { bg: colors.dangerSoft, fg: colors.danger },
    warn: { bg: colors.v2Sand, fg: colors.warn },
    muted: { bg: colors.bgPill, fg: colors.textTertiary },
  };
  const chosen = map[tone];
  return (
    <View style={{ backgroundColor: chosen.bg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 }}>
      <Text style={text(fonts.tiny, { color: chosen.fg, weight: "600" })}>{label}</Text>
    </View>
  );
}

/** Convenience re-export so screens can destructure one hook. */
export function useControlPalette(): CodexColors {
  return useCodexColors();
}
