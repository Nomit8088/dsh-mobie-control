/**
 * Neumorphic surface primitives: NeuCard / NeuDivider / NeuBadge / NeuHintText.
 * Press feedback always switches the shadow (raised -> inset); nothing is
 * translated or scaled (docs/archive/design/mobile-ui-style.md §3/§4).
 */
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";

import { MIN_TAP_TARGET, mutedTextStyle, surfaceStyle, textStyle, type SurfaceSpec } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";

export interface NeuCardProps {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Default raised-md. Tool/immersion panels use inset-* to read "inside". */
  spec?: SurfaceSpec;
  padded?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Tells screen readers whether the card behaves like a button. */
  disabled?: boolean;
  testID?: string;
}

export function NeuCard({
  children,
  style,
  spec = "raised-md",
  padded = true,
  onPress,
  onLongPress,
  accessibilityLabel,
  accessibilityHint,
  disabled = false,
  testID,
}: NeuCardProps) {
  const { tokens } = useTheme();
  const base: ViewStyle[] = [
    {
      backgroundColor: tokens.colors.bg,
      borderRadius: tokens.radius.md,
      padding: padded ? tokens.space.x4 : 0,
    },
    surfaceStyle(tokens, spec),
  ];
  if (onPress === undefined && onLongPress === undefined) {
    return (
      <View style={[...base, style]} testID={testID} accessible={false}>
        {children}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => {
        const pressedSpec: SurfaceSpec =
          spec === "raised-xl" ? "inset-md" : spec === "raised-lg" ? "inset-md" : "inset-sm";
        return [...base, surfaceStyle(tokens, pressed ? pressedSpec : spec), style];
      }}
    >
      {children}
    </Pressable>
  );
}

export interface NeuDividerProps {
  style?: StyleProp<ViewStyle>;
}

/** 1px neutral rule; explicitly not a raised/inset surface. */
export function NeuDivider({ style }: NeuDividerProps) {
  const { tokens } = useTheme();
  return <View style={[{ height: StyleSheet.hairlineWidth, backgroundColor: tokens.colors.border }, style]} />;
}

export type NeuBadgeTone = "accent" | "muted" | "success" | "info" | "warn" | "danger";

export interface NeuBadgeProps {
  children: string | number;
  tone?: NeuBadgeTone;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

export function NeuBadge({ children, tone = "muted", style, accessibilityLabel }: NeuBadgeProps) {
  const { tokens } = useTheme();
  const backgroundColor =
    tone === "accent" ? tokens.colors.accent : tone === "muted" ? tokens.colors.bgSecondary : tokens.colors.bgSoft;
  const color =
    tone === "accent"
      ? tokens.colors.accentInk
      : tone === "muted"
        ? tokens.colors.textMuted
        : tone === "success"
          ? tokens.colors.success
          : tone === "info"
            ? tokens.colors.info
            : tone === "warn"
              ? tokens.colors.warn
              : tokens.colors.danger;
  return (
    <View
      accessible={accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
      style={[
        {
          backgroundColor,
          borderRadius: tokens.radius.pill,
          paddingHorizontal: tokens.space.x2 + 2,
          paddingVertical: 2,
          alignSelf: "flex-start",
        },
        style,
      ]}
    >
      <Text style={textStyle(tokens, "xs", { color, fontWeight: tokens.font.weightSemibold })} numberOfLines={1}>
        {children}
      </Text>
    </View>
  );
}

/** Small status dot with a text label; colour alone is never the only signal. */
export interface NeuStatusDotProps {
  color: string;
  label: string;
}

export function NeuStatusDot({ color, label }: NeuStatusDotProps) {
  const { tokens } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityRole="text"
      style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}
    >
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
      <Text style={mutedTextStyle(tokens, "sm")}>{label}</Text>
    </View>
  );
}

/** Inline helper text used by forms / lists. */
export interface NeuHintTextProps {
  children: ReactNode;
  tone?: "muted" | "danger" | "warn" | "success";
  style?: StyleProp<TextStyle>;
}

export function NeuHintText({ children, tone = "muted", style }: NeuHintTextProps) {
  const { tokens } = useTheme();
  const color =
    tone === "danger"
      ? tokens.colors.danger
      : tone === "warn"
        ? tokens.colors.warn
        : tone === "success"
          ? tokens.colors.success
          : tokens.colors.textMuted;
  return <Text style={[textStyle(tokens, "sm", { color }), style]}>{children}</Text>;
}

/** Accessible minimum touch target wrapper used by icon buttons. */
export const TAP_TARGET = MIN_TAP_TARGET;
