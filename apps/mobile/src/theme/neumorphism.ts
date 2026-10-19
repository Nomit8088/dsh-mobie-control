/**
 * Design tokens for the DSH Mobile app.
 *
 * The palette is now a **flat monochrome system modelled on ChatGPT mobile**:
 * a white (light) or black (dark) canvas, zinc-grey fills for controls, a
 * hairline border instead of shadows, and a single inverted "ink" colour for
 * primary actions. The historical `Neu*` names are kept so the existing
 * component kit and its tests keep working; the visual rules they encode are
 * now flat rather than neumorphic.
 *
 * Legacy rules that still hold:
 * - no gradients and no large accent-coloured areas;
 * - pressed state switches raised -> inset; never translate/scale;
 * - large radii (12-24), no pure white/black large areas;
 * - accent #6d5dfc only for primary actions / selected state;
 * - body text >= 14sp, tap targets >= 44dp, WCAG AA for body text;
 * - dark mode derives its own neumorphic shadow pair (the upstream dark theme
 *   is a regular shadcn dark palette without neumorphic shadows);
 * - "simplified shadows" degrades to a single soft shadow / flat fill for
 *   low-end Android devices (settings toggle).
 *
 * Font note: the style pack references Inter / JetBrains Mono, but this app
 * deliberately ships no custom-font dependency (no expo-font / asset fonts).
 * We fall back to the Android system UI font and the platform monospace face,
 * which reproduces the layout while keeping the native bundle small.
 */
import { Platform, StyleSheet, type TextStyle, type ViewStyle } from "react-native";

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

export const neuLightColors: NeuColors = {
  bg: "#ffffff",
  bgSoft: "#f7f7f8",
  bgSecondary: "#f2f2f3",
  text: "#0d0d0d",
  textMuted: "#6b6b74",
  accent: "#0d0d0d",
  accentInk: "#ffffff",
  accentSoft: "rgba(13, 13, 13, 0.08)",
  // Status hues are darkened for 12-14sp text on the light surface so they
  // still clear WCAG AA when used as badge text.
  danger: "#c0363c",
  dangerInk: "#ffffff",
  success: "#137a4c",
  info: "#2c7077",
  warn: "#7c5f14",
  warnInk: "#ffffff",
  shadowDark: "#00000000",
  shadowLight: "#00000000",
  border: "#e6e6e8",
  overlay: "rgba(0, 0, 0, 0.4)",
};

export const neuDarkColors: NeuColors = {
  bg: "#000000",
  bgSoft: "#121214",
  bgSecondary: "#1e1e20",
  text: "#ffffff",
  textMuted: "#a1a1aa",
  accent: "#ffffff",
  accentInk: "#000000",
  accentSoft: "rgba(255, 255, 255, 0.12)",
  danger: "#ef4444",
  dangerInk: "#ffffff",
  success: "#22c55e",
  info: "#38bdf8",
  warn: "#eab308",
  warnInk: "#000000",
  shadowDark: "#000000",
  shadowLight: "#18181b",
  border: "#27272a",
  overlay: "rgba(0, 0, 0, 0.75)",
};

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