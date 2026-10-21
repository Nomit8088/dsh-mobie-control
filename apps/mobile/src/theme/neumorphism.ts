/** Shared neutral design tokens for the Codex-style DSH Mobile interface.
 * Historical Neu component names are retained for compatibility.
 * Both schemes use calm layered surfaces, clear borders and accessible text.
 */
import { Platform, StyleSheet, type TextStyle, type ViewStyle } from "react-native";
import { codexColors } from "../ui/codex/palette.ts";

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedScheme = "light" | "dark";
export type FontScaleName = "small" | "standard" | "large";

export interface NeuColors {
  bg: string;
  bgSoft: string;
  bgSecondary: string;
  text: string;
  textMuted: string;
  accent: string;
  accentInk: string;
  accentSoft: string;
  danger: string;
  dangerInk: string;
  success: string;
  info: string;
  warn: string;
  warnInk: string;
  shadowDark: string;
  shadowLight: string;
  border: string;
  overlay: string;
}

export interface NeuFontSizes {
  xs: number;
  sm: number;
  base: number;
  lg: number;
  xl: number;
  h2: number;
  h1: number;
}

export interface NeuFont {
  /** System UI font is used: keep this undefined so RN picks Roboto/Noto. */
  uiRegular: string | undefined;
  mono: string;
  weightRegular: TextStyle["fontWeight"];
  weightMedium: TextStyle["fontWeight"];
  weightSemibold: TextStyle["fontWeight"];
  size: NeuFontSizes;
  lineHeightFactor: number;
}

export interface NeuTokens {
  scheme: ResolvedScheme;
  colors: NeuColors;
  radius: { sm: number; md: number; lg: number; pill: number };
  space: { x1: number; x2: number; x3: number; x4: number; x5: number; x6: number; x8: number };
  font: NeuFont;
  /** Low-end device mode: single soft shadow or flat fill instead of dual. */
  simplifiedShadows: boolean;
  /** Extra spacing applied after font scaling (readability on large fonts). */
  fontScaleName: FontScaleName;
}

export const FONT_SCALE_FACTORS: Record<FontScaleName, number> = {
  small: 0.9,
  standard: 1,
  large: 1.18,
};

function sharedColors(scheme: ResolvedScheme): NeuColors {
  const colors = codexColors(scheme);
  return {
    bg: colors.bg,
    bgSoft: colors.bgElevated,
    bgSecondary: colors.bgRow,
    text: colors.text,
    textMuted: colors.textSecondary,
    accent: colors.accent,
    accentInk: colors.accentInk,
    accentSoft: colors.accentSoft,
    danger: colors.danger,
    dangerInk: scheme === "dark" ? "#30171D" : "#FFFFFF",
    success: colors.online,
    info: scheme === "dark" ? "#92C9E9" : "#276580",
    warn: colors.warn,
    warnInk: scheme === "dark" ? "#30240F" : "#FFFFFF",
    shadowDark: "#00000000",
    shadowLight: "#00000000",
    border: colors.border,
    overlay: colors.overlay,
  };
}

export const neuLightColors: NeuColors = sharedColors("light");
export const neuDarkColors: NeuColors = sharedColors("dark");

/** Tokens for one resolved colour scheme + user accessibility settings. */
export function makeNeuTokens(
  scheme: ResolvedScheme,
  options?: { fontScale?: FontScaleName; simplifiedShadows?: boolean },
): NeuTokens {
  const fontScale = FONT_SCALE_FACTORS[options?.fontScale ?? "standard"];
  const base = scheme === "dark" ? neuDarkColors : neuLightColors;
  const scale = (value: number): number => Math.round(value * fontScale * 10) / 10;
  return {
    scheme,
    colors: { ...base },
    radius: { sm: 12, md: 16, lg: 24, pill: 999 },
    space: { x1: 4, x2: 8, x3: 12, x4: 16, x5: 20, x6: 24, x8: 32 },
    font: {
      uiRegular: undefined,
      mono: Platform.select({ android: "monospace", ios: "Menlo", default: "monospace" }) ?? "monospace",
      weightRegular: "400",
      weightMedium: "500",
      weightSemibold: "600",
      size: {
        xs: scale(12),
        sm: scale(14),
        base: scale(16),
        lg: scale(18),
        xl: scale(20),
        h2: scale(24),
        h1: scale(30),
      },
      lineHeightFactor: 1.5,
    },
    simplifiedShadows: options?.simplifiedShadows ?? false,
    fontScaleName: options?.fontScale ?? "standard",
  };
}

// ---------------------------------------------------------------------------
// Shadows
// ---------------------------------------------------------------------------

export type SurfaceSpec =
  | "raised-sm"
  | "raised-md"
  | "raised-lg"
  | "raised-xl"
  | "inset-sm"
  | "inset-md"
  | "flat";

/**
 * Flat surface for both schemes (ChatGPT mobile look).
 *
 * The function keeps its historical name and signature because every legacy
 * component calls it, but the styling is now deliberately flat: raised surfaces
 * are a neutral fill with a hairline border, inset surfaces are the sunken
 * "field" fill, and `flat` adds nothing. There are no neumorphic shadows any
 * more, so `simplifiedShadows` is a no-op kept for settings compatibility.
 */
export function surfaceStyle(tokens: NeuTokens, spec: SurfaceSpec): ViewStyle {
  if (spec === "flat") return {};
  if (spec.startsWith("inset")) {
    return {
      backgroundColor: tokens.colors.bgSecondary,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: tokens.colors.border,
    };
  }
  return {
    backgroundColor: tokens.colors.bgSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: tokens.colors.border,
  };
}

/** Text style with scaled size + comfortable line height. */
export function textStyle(
  tokens: NeuTokens,
  size: keyof NeuFontSizes = "base",
  extra?: TextStyle,
): TextStyle {
  return {
    color: tokens.colors.text,
    fontSize: tokens.font.size[size],
    fontWeight: tokens.font.weightRegular,
    fontFamily: tokens.font.uiRegular,
    lineHeight: Math.round(tokens.font.size[size] * tokens.font.lineHeightFactor),
    ...extra,
  };
}

export function mutedTextStyle(tokens: NeuTokens, size: keyof NeuFontSizes = "sm"): TextStyle {
  return textStyle(tokens, size, {
    color: tokens.colors.textMuted,
    fontWeight: tokens.font.weightRegular,
  });
}

export function monoTextStyle(
  tokens: NeuTokens,
  size: keyof NeuFontSizes = "sm",
  extra?: TextStyle,
): TextStyle {
  return textStyle(tokens, size, {
    fontFamily: tokens.font.mono,
    fontWeight: tokens.font.weightRegular,
    ...extra,
  });
}

/** Minimum accessible tap target (style doc §6 / WCAG 2.5.5). */
export const MIN_TAP_TARGET = 44;