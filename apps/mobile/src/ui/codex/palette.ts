/**
 * Pure colour + metric data for the ChatGPT-style control surface.
 *
 * Deliberately free of React / React Native imports so both the app and the
 * Node-based design previewer (`tools/ui-preview/render.mjs`) can use the exact
 * same values — the preview can never silently drift from the app.
 *
 * Getter for runtime: `tokens.ts` exposes `useCodexColors()`.
 */

/** Shape / spacing / type scale. Colour-independent. */
export const metrics = {
  radius: { chip: 18, card: 16, sheet: 24, capsule: 28 },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 },
  font: { micro: 11, tiny: 12, small: 13, body: 15, title: 16, header: 18, large: 20 },
} as const;

/** Bottom clearance so scrolling content never hides under the composer. */
export const COMPOSER_CLEARANCE = 112;

export interface CodexColors {
  bg: string;
  bgElevated: string;
  bgSheet: string;
  bgRow: string;
  bgPill: string;
  bgPillIdle: string;
  border: string;
  borderStrong: string;
  hairline: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  textFaint: string;
  invert: string;
  online: string;
  onlineSoft: string;
  warn: string;
  danger: string;
  dangerSoft: string;
  overlay: string;
  /** Surface used for the composer capsule. */
  capsule: string;
  capsuleBorder: string;
}

/**
 * Palette by scheme. Dark reproduces the reference screenshot 1:1; light maps
 * the same roles onto white/zinc surfaces so the layout stays readable.
 */
export const CODEX_COLORS: Record<"dark" | "light", CodexColors> = {
  dark: {
    bg: "#000000",
    bgElevated: "#121214",
    bgSheet: "#141416",
    bgRow: "#1c1c1f",
    bgPill: "#27272a",
    bgPillIdle: "#121214",
    border: "#27272a",
    borderStrong: "#3f3f46",
    hairline: "#18181b",
    text: "#ffffff",
    textSecondary: "#a1a1aa",
    textTertiary: "#71717a",
    textFaint: "#52525b",
    invert: "#000000",
    online: "#22c55e",
    onlineSoft: "#052e16",
    warn: "#f59e0b",
    danger: "#ef4444",
    dangerSoft: "#2b0b0b",
    overlay: "rgba(0, 0, 0, 0.72)",
    capsule: "#1e1e20",
    capsuleBorder: "#2e2e31",
  },
  light: {
    bg: "#ffffff",
    bgElevated: "#ffffff",
    bgSheet: "#ffffff",
    bgRow: "#f4f4f5",
    bgPill: "#f4f4f5",
    bgPillIdle: "#ffffff",
    border: "#e4e4e7",
    borderStrong: "#d4d4d8",
    hairline: "#f0f0f1",
    text: "#0d0d0d",
    textSecondary: "#52525b",
    textTertiary: "#71717a",
    textFaint: "#a1a1aa",
    invert: "#ffffff",
    online: "#16a34a",
    onlineSoft: "#dcfce7",
    warn: "#b45309",
    danger: "#dc2626",
    dangerSoft: "#fee2e2",
    overlay: "rgba(0, 0, 0, 0.32)",
    capsule: "#f4f4f5",
    capsuleBorder: "#e4e4e7",
  },
};

export function codexColors(scheme: "dark" | "light"): CodexColors {
  return CODEX_COLORS[scheme];
}
