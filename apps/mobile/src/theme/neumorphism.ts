/**
 * Neumorphism (new-skeuomorphism) design tokens for the DSH Mobile app.
 *
 * This is the React Native translation of docs/mobile-ui-style.md (StyleKit
 * Neumorphism 1.0.0). Rules that must hold:
 * - elements share the page background colour and get depth from a *dual*
 *   shadow (top-left light, bottom-right dark); never from borders;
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
import { Platform, type TextStyle, type ViewStyle } from "react-native";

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
  bg: "#e0e5ec",
  bgSoft: "#f0f0f3",
  bgSecondary: "#d1d9e6",
  text: "#333333",
  textMuted: "#6b7280",
  accent: "#6d5dfc",
  accentInk: "#ffffff",
  accentSoft: "rgba(109, 93, 252, 0.14)",
  // Status hues are darkened for 12-14sp text on the light surface so they
  // still clear WCAG AA when used as badge text (style doc §6).
  danger: "#c0363c",
  dangerInk: "#ffffff",
  success: "#137a4c",
  info: "#2c7077",
  warn: "#7c5f14",
  warnInk: "#ffffff",
  shadowDark: "#b8bcc2",
  shadowLight: "#ffffff",
  border: "#d1d9e6",
  overlay: "rgba(38, 43, 54, 0.38)",
};

export const neuDarkColors: NeuColors = {
  bg: "#2a2f38",
  bgSoft: "#30353f",
  bgSecondary: "#232830",
  text: "#e6e9ef",
  textMuted: "#9aa3b2",
  accent: "#8b7dff",
  accentInk: "#ffffff",
  accentSoft: "rgba(139, 125, 255, 0.22)",
  danger: "#ff8b8f",
  dangerInk: "#2a1012",
  success: "#5fe0a4",
  info: "#6fd0d8",
  warn: "#f4d582",
  warnInk: "#2a2410",
  // Dark neumorphism: highlight is only slightly brighter than the surface,
  // the shadow is clearly darker. Keeps low-contrast depth without glare.
  shadowDark: "#1e2228",
  shadowLight: "#363c47",
  border: "#3a414c",
  overlay: "rgba(0, 0, 0, 0.52)",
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
 * CSS boxShadow string (RN 0.88 New Architecture). `inset` is supported by the
 * RN box-shadow implementation; when it is not, the theme's "simplified
 * shadows" toggle (or the fallback below) removes the inset shadow instead of
 * faking a border. Components always pass a solid fallback background for
 * inset surfaces so they remain readable even if insets are ignored.
 */
export function surfaceStyle(tokens: NeuTokens, spec: SurfaceSpec): ViewStyle {
  const { shadowLight: light, shadowDark: dark } = tokens.colors;
  if (tokens.simplifiedShadows) {
    if (spec === "flat" || spec.startsWith("inset")) {
      return { backgroundColor: tokens.colors.bgSecondary, borderWidth: 1, borderColor: tokens.colors.border };
    }
    const blur = spec === "raised-xl" || spec === "raised-lg" ? 6 : 4;
    const offset = spec === "raised-sm" ? 1 : 2;
    return { boxShadow: `0px ${offset}px ${blur}px ${dark}` };
  }
  switch (spec) {
    case "raised-sm":
      return { boxShadow: `-3px -3px 6px ${light}, 3px 3px 6px ${dark}` };
    case "raised-md":
      return { boxShadow: `-6px -6px 12px ${light}, 6px 6px 12px ${dark}` };
    case "raised-lg":
      return { boxShadow: `-8px -8px 16px ${light}, 8px 8px 16px ${dark}` };
    case "raised-xl":
      return { boxShadow: `-12px -12px 24px ${light}, 12px 12px 24px ${dark}` };
    case "inset-sm":
      return {
        boxShadow: `inset 2px 2px 5px ${dark}, inset -2px -2px 5px ${light}`,
        backgroundColor: tokens.colors.bgSecondary,
      };
    case "inset-md":
      return {
        boxShadow: `inset 4px 4px 10px ${dark}, inset -4px -4px 10px ${light}`,
        backgroundColor: tokens.colors.bgSecondary,
      };
    case "flat":
    default:
      return {};
  }
}

/** Text style with scaled size + generous line height (style doc: 1.45-1.6). */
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
