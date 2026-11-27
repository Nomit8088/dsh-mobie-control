/** Shared theme primitives for appearance preferences and typography scaling. */
export type ThemeMode = "system" | "light" | "dark";
export type ResolvedScheme = "light" | "dark";
export type FontScaleName = "small" | "standard" | "large";

export const FONT_SCALE_FACTORS: Record<FontScaleName, number> = {
  small: 0.9,
  standard: 1,
  large: 1.15,
};
