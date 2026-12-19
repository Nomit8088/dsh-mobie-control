/** Shared theme primitives for appearance preferences and typography scaling. */
export type ThemeMode = "system" | "light" | "dark";
export type ResolvedScheme = "light" | "dark";
export type FontScaleName = "small" | "standard" | "large";

export const FONT_SCALE_FACTORS: Record<FontScaleName, number> = {
  small: 0.9,
  standard: 1,
  large: 1.15,
};

/** Pinch adjustments are relative to the user's regular appearance size. */
export function chatZoomPercent(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 100;
  return Math.max(75, Math.min(160, Math.round(value / 5) * 5));
}
