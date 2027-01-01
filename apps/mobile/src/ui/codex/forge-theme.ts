/**
 * Exact visual tokens for CET-086 Phase 1:
 * - Light mode: 1A-2 Micro-Glow Floating Card on pure `#FFFFFF` canvas
 * - Dark mode: calibrated for the existing `palette.ts` `#1B1D24` canvas
 *   (WCAG AA/AAA contrast across all semantic & neutral tokens without
 *   globally shifting the app's dark background).
 */
import type { ForgeSemanticKind } from "../../store/forge-review.ts";

export interface ForgeThemeTokens {
  readonly pageBg: string;
  readonly headerBg: string;
  readonly filterStripBg: string;
  readonly cardBg: string;
  readonly cardGlowTop: string;
  readonly cardGlowBottom: string;
  readonly cardBorder: string;
  readonly cardTopHighlight: string | null;
  readonly cardShadowColor: string;
  readonly cardShadowOpacity: number;
  readonly rowDivider: string;
  readonly hairline: string;
  readonly vDivider: string;
  readonly text: string;
  readonly textSecondary: string;
  readonly textTertiary: string;
  readonly brand: string;
  readonly brandSoft: string;
  readonly brandBorder: string;
  readonly purple: string;
  readonly green: string;
  readonly greenText: string;
  readonly greenBg: string;
  readonly greenBorder: string;
  readonly greenGlow: string;
  readonly red: string;
  readonly redText: string;
  readonly redBg: string;
  readonly redBorder: string;
  readonly redGlow: string;
  readonly amber: string;
  readonly amberText: string;
  readonly amberBg: string;
  readonly amberBorder: string;
  readonly amberGlow: string;
  readonly draftDot: string;
  readonly draftGlow: string;
  readonly draftBg: string;
  readonly draftBorder: string;
  readonly mergedDot: string;
  readonly mergedGlow: string;
  readonly mergedText: string;
  readonly mergedBg: string;
  readonly mergedBorder: string;
  readonly softSurface: string;
  readonly pillBg: string;
  readonly pillBorder: string;
  readonly ringTrack: string;
  readonly pressRow: string;
  readonly pressFoot: string;
  readonly skelBase: string;
  readonly skelHighlight: string;
}

export const FORGE_THEMES: Readonly<Record<"light" | "dark", ForgeThemeTokens>> = {
  light: {
    pageBg: "#FFFFFF",
    headerBg: "#F8F9FB",
    filterStripBg: "#F7F8FA",
    cardBg: "#FFFFFF",
    cardGlowTop: "rgba(59, 102, 245, 0.045)",
    cardGlowBottom: "rgba(255, 255, 255, 0)",
    cardBorder: "rgba(15, 23, 42, 0.08)",
    cardTopHighlight: null,
    cardShadowColor: "#0F172A",
    cardShadowOpacity: 0.09,
    rowDivider: "rgba(15, 23, 42, 0.06)",
    hairline: "#E9EBEF",
    vDivider: "rgba(15, 23, 42, 0.10)",
    text: "#111827",
    textSecondary: "#64748B",
    textTertiary: "#94A3B8",
    brand: "#3B66F5",
    brandSoft: "rgba(59, 102, 245, 0.10)",
    brandBorder: "rgba(59, 102, 245, 0.24)",
    purple: "#7C3AED",
    green: "#10B981",
    greenText: "#059669",
    greenBg: "rgba(16, 185, 129, 0.10)",
    greenBorder: "rgba(16, 185, 129, 0.25)",
    greenGlow: "rgba(16, 185, 129, 0.18)",
    red: "#EF4444",
    redText: "#DC2626",
    redBg: "rgba(239, 68, 68, 0.09)",
    redBorder: "rgba(239, 68, 68, 0.24)",
    redGlow: "rgba(239, 68, 68, 0.18)",
    amber: "#F59E0B",
    amberText: "#D97706",
    amberBg: "rgba(245, 158, 11, 0.10)",
    amberBorder: "rgba(245, 158, 11, 0.26)",
    amberGlow: "rgba(245, 158, 11, 0.18)",
    draftDot: "#94A3B8",
    draftGlow: "rgba(148, 163, 184, 0.22)",
    draftBg: "rgba(148, 163, 184, 0.12)",
    draftBorder: "rgba(148, 163, 184, 0.28)",
    mergedDot: "#7C3AED",
    mergedGlow: "rgba(124, 58, 237, 0.18)",
    mergedText: "#7C3AED",
    mergedBg: "rgba(124, 58, 237, 0.10)",
    mergedBorder: "rgba(124, 58, 237, 0.25)",
    softSurface: "#F3F5F8",
    pillBg: "#FFFFFF",
    pillBorder: "rgba(15, 23, 42, 0.09)",
    ringTrack: "rgba(15, 23, 42, 0.08)",
    pressRow: "rgba(15, 23, 42, 0.035)",
    pressFoot: "rgba(15, 23, 42, 0.045)",
    skelBase: "rgba(15, 23, 42, 0.06)",
    skelHighlight: "rgba(15, 23, 42, 0.11)",
  },
  dark: {
    pageBg: "#1B1D24",
    headerBg: "#20232B",
    filterStripBg: "#20232B",
    cardBg: "#232733",
    cardGlowTop: "rgba(110, 148, 255, 0.085)",
    cardGlowBottom: "rgba(35, 39, 51, 0)",
    cardBorder: "rgba(255, 255, 255, 0.085)",
    cardTopHighlight: "rgba(170, 187, 255, 0.14)",
    cardShadowColor: "#000000",
    cardShadowOpacity: 0.42,
    rowDivider: "rgba(255, 255, 255, 0.07)",
    hairline: "#31343D",
    vDivider: "rgba(255, 255, 255, 0.11)",
    text: "#F1F2F7",
    textSecondary: "#B7BDCE",
    textTertiary: "#949BAE",
    brand: "#7B9BFF",
    brandSoft: "rgba(123, 155, 255, 0.16)",
    brandBorder: "rgba(123, 155, 255, 0.34)",
    purple: "#C5B6FF",
    green: "#6ED5AD",
    greenText: "#6ED5AD",
    greenBg: "rgba(110, 213, 173, 0.13)",
    greenBorder: "rgba(110, 213, 173, 0.28)",
    greenGlow: "rgba(110, 213, 173, 0.22)",
    red: "#FF828A",
    redText: "#FF828A",
    redBg: "rgba(255, 130, 138, 0.13)",
    redBorder: "rgba(255, 130, 138, 0.28)",
    redGlow: "rgba(255, 130, 138, 0.22)",
    amber: "#FFC17A",
    amberText: "#FFC17A",
    amberBg: "rgba(255, 193, 122, 0.13)",
    amberBorder: "rgba(255, 193, 122, 0.28)",
    amberGlow: "rgba(255, 193, 122, 0.22)",
    draftDot: "#949BAE",
    draftGlow: "rgba(148, 155, 174, 0.22)",
    draftBg: "rgba(148, 155, 174, 0.14)",
    draftBorder: "rgba(148, 155, 174, 0.26)",
    mergedDot: "#C5B6FF",
    mergedGlow: "rgba(197, 182, 255, 0.22)",
    mergedText: "#C5B6FF",
    mergedBg: "rgba(197, 182, 255, 0.14)",
    mergedBorder: "rgba(197, 182, 255, 0.28)",
    softSurface: "#252832",
    pillBg: "#252832",
    pillBorder: "rgba(255, 255, 255, 0.10)",
    ringTrack: "rgba(255, 255, 255, 0.11)",
    pressRow: "rgba(255, 255, 255, 0.045)",
    pressFoot: "rgba(255, 255, 255, 0.06)",
    skelBase: "rgba(255, 255, 255, 0.06)",
    skelHighlight: "rgba(255, 255, 255, 0.12)",
  },
};

export function forgeTheme(scheme: "light" | "dark"): ForgeThemeTokens {
  return FORGE_THEMES[scheme];
}

export interface ForgeSemanticStyle {
  readonly dot: string;
  readonly glow: string;
  readonly text: string;
  readonly bg: string;
  readonly border: string;
}

export function forgeSemanticTokens(scheme: "light" | "dark", kind: ForgeSemanticKind): ForgeSemanticStyle {
  const t = FORGE_THEMES[scheme];
  switch (kind) {
    case "mergeable":
      return { dot: t.green, glow: t.greenGlow, text: t.greenText, bg: t.greenBg, border: t.greenBorder };
    case "failed":
      return { dot: t.red, glow: t.redGlow, text: t.redText, bg: t.redBg, border: t.redBorder };
    case "review":
      return { dot: t.amber, glow: t.amberGlow, text: t.amberText, bg: t.amberBg, border: t.amberBorder };
    case "merged":
      return { dot: t.mergedDot, glow: t.mergedGlow, text: t.mergedText, bg: t.mergedBg, border: t.mergedBorder };
    case "closed":
    case "draft":
    default:
      return { dot: t.draftDot, glow: t.draftGlow, text: t.textSecondary, bg: t.draftBg, border: t.draftBorder };
  }
}
