import type { ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { ChevronLeftIcon, CloseIcon } from "./icons.tsx";
import { ScalePressable } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

/**
 * Shared title bar for full-screen pages: canvas colour (it continues the status
 * bar), hairline divider, 44dp leading button, header-size title and an optional
 * one-line subtitle. Screens with extra header controls still compose these parts.
 */
export const TOP_BAR = {
  minHeight: 56,
  backIconSize: 18,
  closeIconSize: 16,
} as const;

export function TopBar({ children, divider = true, style }: {
  children: ReactNode;
  divider?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useCodexColors();
  return <View style={[styles.bar, {
    backgroundColor: colors.bg,
    borderBottomWidth: divider ? StyleSheet.hairlineWidth : 0,
    borderBottomColor: colors.border,
  }, style]}>
    {children}
  </View>;
}

export function TopBarBackButton({ onPress, label, close = false, disabled = false }: {
  onPress: () => void;
  label?: string | undefined;
  /** Close (×) for modal pages that dismiss instead of stepping back. */
  close?: boolean;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  return <ScalePressable pressedScale={0.94} accessibilityRole="button" accessibilityLabel={label ?? (close ? "关闭" : "返回")}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
      opacity: disabled ? 0.42 : 1, backgroundColor: pressed ? colors.bgPill : "transparent" })}>
    {close ? <CloseIcon size={TOP_BAR.closeIconSize} color={colors.text} /> : <ChevronLeftIcon size={TOP_BAR.backIconSize} color={colors.text} />}
  </ScalePressable>;
}

export function TopBarTitle({ title, subtitle, titleLines = 1, subtitleLive = false }: {
  title: string;
  /** Strings render in the shared subtitle style; nodes are placed as-is. */
  subtitle?: ReactNode;
  titleLines?: number;
  subtitleLive?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={styles.titleBlock}>
    <Text accessibilityRole="header" numberOfLines={titleLines} style={text(fonts.header, { color: colors.text, weight: "600" })}>{title}</Text>
    {typeof subtitle === "string"
      ? subtitle ? <Text accessibilityLiveRegion={subtitleLive ? "polite" : "none"} numberOfLines={1}
          style={text(fonts.small, { color: colors.textSecondary })}>{subtitle}</Text> : null
      : subtitle}
  </View>;
}

const styles = StyleSheet.create({
  bar: { minHeight: TOP_BAR.minHeight, flexDirection: "row", alignItems: "center", gap: metrics.space.xs,
    paddingHorizontal: metrics.space.sm, paddingVertical: metrics.space.xs },
  titleBlock: { flex: 1, minWidth: 0, justifyContent: "center", paddingVertical: metrics.space.xs, gap: 1 },
});
