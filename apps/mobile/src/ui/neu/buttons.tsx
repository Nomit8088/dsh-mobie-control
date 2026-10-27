/**
 * Neumorphic action controls: NeuButton / NeuIconButton / NeuFab.
 *
 * Icons are rendered as system glyphs on purpose: the app intentionally adds
 * no icon/vector-font dependency (see docs/archive/design/mobile-ui-style.md §4 and the P2
 * dependency notes). Pressed state switches raised -> inset shadows.
 */
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { MIN_TAP_TARGET, surfaceStyle, textStyle, type NeuTokens, type SurfaceSpec } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";

export type NeuButtonVariant = "primary" | "secondary" | "danger" | "ghost";
export type NeuButtonSize = "md" | "sm";

export interface NeuButtonProps {
  children: ReactNode;
  onPress?: () => void;
  variant?: NeuButtonVariant;
  size?: NeuButtonSize;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Stretch to the parent width (primary CTAs, form submits). */
  fullWidth?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function buttonSpecs(tokens: NeuTokens, variant: NeuButtonVariant): { surface: SurfaceSpec; pressed: SurfaceSpec } {
  switch (variant) {
    case "primary":
      return { surface: "raised-sm", pressed: "inset-sm" };
    case "danger":
      return { surface: "raised-sm", pressed: "inset-sm" };
    case "ghost":
      return { surface: "flat", pressed: "inset-sm" };
    case "secondary":
    default:
      return { surface: "raised-sm", pressed: "inset-sm" };
  }
}

function buttonColors(tokens: NeuTokens, variant: NeuButtonVariant): { bg: string; ink: string } {
  switch (variant) {
    case "primary":
      return { bg: tokens.colors.accent, ink: tokens.colors.accentInk };
    case "danger":
      return { bg: tokens.colors.danger, ink: tokens.colors.dangerInk };
    case "ghost":
      return { bg: "transparent", ink: tokens.colors.accent };
    case "secondary":
    default:
      return { bg: tokens.scheme === "dark" ? tokens.colors.bgSecondary : tokens.colors.bg, ink: tokens.colors.text };
  }
}

export function NeuButton({
  children,
  onPress,
  variant = "primary",
  size = "md",
  disabled = false,
  loading = false,
  accessibilityLabel,
  accessibilityHint,
  fullWidth = false,
  style,
  testID,
}: NeuButtonProps) {
  const { tokens } = useTheme();
  const specs = buttonSpecs(tokens, variant);
  const colors = buttonColors(tokens, variant);
  const paddingHorizontal = size === "sm" ? tokens.space.x3 : tokens.space.x5;
  const fontSize: "sm" | "base" = size === "sm" ? "sm" : "base";
  const content = (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: tokens.space.x2 }}>
      {loading ? <ActivityIndicator size="small" color={colors.ink} /> : null}
      {typeof children === "string" || typeof children === "number" ? (
        <Text
          style={textStyle(tokens, fontSize, {
            color: colors.ink,
            fontWeight: tokens.font.weightSemibold,
            textAlign: "center",
          })}
          numberOfLines={1}
        >
          {children}
        </Text>
      ) : (
        children
      )}
    </View>
  );
  const disabledVisual: ViewStyle = disabled || loading ? { opacity: 0.55 } : {};
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (typeof children === "string" ? children : undefined)}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      disabled={disabled || loading}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        surfaceStyle(tokens, variant === "ghost" ? "flat" : pressed ? specs.pressed : specs.surface),
        {
          backgroundColor: colors.bg,
          borderRadius: tokens.radius.pill,
          paddingHorizontal,
          minHeight: MIN_TAP_TARGET,
          minWidth: MIN_TAP_TARGET,
          justifyContent: "center",
          ...(fullWidth ? { alignSelf: "stretch" as const, flexGrow: 1 } : {}),
        },
        disabledVisual,
        style,
      ]}
    >
      {content}
    </Pressable>
  );
}

export interface NeuIconButtonProps {
  /** System glyph, e.g. "←", "+", "↻", "⚙", "✕". */
  glyph: string;
  accessibilityLabel: string;
  onPress?: () => void;
  variant?: "default" | "primary" | "danger" | "ghost";
  size?: number;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function NeuIconButton({
  glyph,
  accessibilityLabel,
  onPress,
  variant = "default",
  size = MIN_TAP_TARGET,
  disabled = false,
  style,
  testID,
}: NeuIconButtonProps) {
  const { tokens } = useTheme();
  const bg =
    variant === "primary" ? tokens.colors.accent : variant === "danger" ? tokens.colors.danger : variant === "ghost" ? "transparent" : tokens.colors.bg;
  const ink =
    variant === "primary" ? tokens.colors.accentInk : variant === "danger" ? tokens.colors.dangerInk : variant === "ghost" ? tokens.colors.accent : tokens.colors.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        surfaceStyle(tokens, variant === "ghost" ? "flat" : pressed ? "inset-sm" : "raised-sm"),
        {
          width: Math.max(size, MIN_TAP_TARGET),
          height: Math.max(size, MIN_TAP_TARGET),
          borderRadius: (Math.max(size, MIN_TAP_TARGET)) / 2,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: bg,
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}
    >
      <Text style={{ color: ink, fontSize: Math.round(size * 0.42), fontWeight: tokens.font.weightMedium }}>{glyph}</Text>
    </Pressable>
  );
}

export interface NeuFabProps {
  glyph: string;
  accessibilityLabel: string;
  onPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function NeuFab({ glyph, accessibilityLabel, onPress, disabled = false, style, testID }: NeuFabProps) {
  const { tokens } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [
        surfaceStyle(tokens, pressed ? "inset-md" : "raised-lg"),
        {
          width: 56,
          height: 56,
          borderRadius: 28,
          backgroundColor: tokens.colors.accent,
          alignItems: "center",
          justifyContent: "center",
        },
        disabled ? { opacity: 0.5 } : {},
        style,
      ]}
    >
      <Text style={{ color: tokens.colors.accentInk, fontSize: 26, fontWeight: tokens.font.weightMedium, lineHeight: 30 }}>
        {glyph}
      </Text>
    </Pressable>
  );
}

/** Row wrapper used to lay out dialog/sheet actions. */
export function NeuButtonRow({ children }: { children: ReactNode }) {
  const { tokens } = useTheme();
  return (
    <View style={[styles.row, { gap: tokens.space.x3, marginTop: tokens.space.x4 }]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end" },
});