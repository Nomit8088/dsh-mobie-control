/**
 * Terminal appearance themes, font sizes, and cursor styles (CET-085).
 *
 * Shared across Managed (`/mobile/v3`) and Personal Direct (`/personal/workbench/v1`)
 * terminals and configured in Settings → 外观与显示 → 终端样式.
 */
import type { ResolvedScheme } from "./types.ts";

export type TerminalThemeId =
  | "follow-app"
  | "oled-dark"
  | "tokyo-slate"
  | "warm-light"
  | "forest-ink";

export type TerminalFontSizeId = "compact" | "standard" | "comfortable";
export type TerminalCursorStyle = "bar" | "block" | "underline";

export interface TerminalPalette {
  readonly id: TerminalThemeId;
  readonly isDark: boolean;
  readonly background: string;
  readonly chromeBg: string;
  readonly chromeBorder: string;
  readonly foreground: string;
  readonly muted: string;
  readonly cursor: string;
  readonly cursorText: string;
  readonly selection: string;
  /** Standard 16 ANSI colors: 0-7 normal, 8-15 bright. */
  readonly ansi: readonly [
    string, string, string, string, string, string, string, string,
    string, string, string, string, string, string, string, string,
  ];
}

export interface TerminalThemeOption {
  readonly id: TerminalThemeId;
  readonly label: string;
  readonly subtitle: string;
  readonly swatchBg: string;
  readonly swatchFg: string;
  readonly swatchAccent: string;
  readonly swatchBorder: string;
}

export const DEFAULT_TERMINAL_THEME: TerminalThemeId = "follow-app";
export const DEFAULT_TERMINAL_FONT_SIZE: TerminalFontSizeId = "standard";
export const DEFAULT_TERMINAL_CURSOR_STYLE: TerminalCursorStyle = "bar";

export const TERMINAL_THEME_OPTIONS: readonly TerminalThemeOption[] = [
  {
    id: "follow-app",
    label: "跟随应用",
    subtitle: "随 Cetus 浅色 / 深色自动切换",
    swatchBg: "#111318",
    swatchFg: "#E6EAF2",
    swatchAccent: "#5B9DF9",
    swatchBorder: "#2A303D",
  },
  {
    id: "oled-dark",
    label: "深邃纯黑",
    subtitle: "低眩光纯黑画布，高对比字色",
    swatchBg: "#08090C",
    swatchFg: "#EDF1F8",
    swatchAccent: "#60A5FA",
    swatchBorder: "#1E222B",
  },
  {
    id: "tokyo-slate",
    label: "石板深灰",
    subtitle: "柔和蓝灰夜色调，久看舒适",
    swatchBg: "#1A1D26",
    swatchFg: "#D8DFEE",
    swatchAccent: "#7AA2F7",
    swatchBorder: "#2E3446",
  },
  {
    id: "warm-light",
    label: "暖纸浅色",
    subtitle: "柔和米白纸感，日光下清晰",
    swatchBg: "#F9F7F2",
    swatchFg: "#25231E",
    swatchAccent: "#2F67C8",
    swatchBorder: "#E5DFD3",
  },
  {
    id: "forest-ink",
    label: "墨绿护眼",
    subtitle: "深沉松墨底色，温润青绿高亮",
    swatchBg: "#101A17",
    swatchFg: "#D8ECE4",
    swatchAccent: "#5CD6A9",
    swatchBorder: "#21332D",
  },
] as const;

export const TERMINAL_FONT_SIZE_OPTIONS: ReadonlyArray<{
  value: TerminalFontSizeId;
  label: string;
  px: number;
  lineHeight: number;
}> = [
  { value: "compact", label: "紧凑", px: 12, lineHeight: 17 },
  { value: "standard", label: "标准", px: 13.5, lineHeight: 20 },
  { value: "comfortable", label: "舒适", px: 15, lineHeight: 22 },
];

export const TERMINAL_CURSOR_OPTIONS: ReadonlyArray<{
  value: TerminalCursorStyle;
  label: string;
}> = [
  { value: "bar", label: "竖线" },
  { value: "block", label: "方块" },
  { value: "underline", label: "下划线" },
];

const FOLLOW_LIGHT: TerminalPalette = {
  id: "follow-app",
  isDark: false,
  background: "#FFFFFF",
  chromeBg: "#F8F9FB",
  chromeBorder: "#E5E7EB",
  foreground: "#111827",
  muted: "#6B7280",
  cursor: "#2563EB",
  cursorText: "#FFFFFF",
  selection: "rgba(37, 99, 235, 0.18)",
  ansi: [
    "#1F2937", "#DC2626", "#16A34A", "#B45309", "#2563EB", "#7C3AED", "#0891B2", "#E5E7EB",
    "#6B7280", "#EF4444", "#22C55E", "#D97706", "#3B82F6", "#8B5CF6", "#06B6D4", "#111827",
  ],
};

const FOLLOW_DARK: TerminalPalette = {
  id: "follow-app",
  isDark: true,
  background: "#111318",
  chromeBg: "#171A21",
  chromeBorder: "#252A36",
  foreground: "#E6EAF2",
  muted: "#8B95A7",
  cursor: "#60A5FA",
  cursorText: "#0B0D12",
  selection: "rgba(96, 165, 250, 0.25)",
  ansi: [
    "#1E222B", "#F87171", "#4ADE80", "#FBBF24", "#60A5FA", "#C084FC", "#22D3EE", "#D1D5DB",
    "#6B7280", "#FCA5A5", "#86EFAC", "#FDE68A", "#93C5FD", "#D8B4FE", "#67E8F9", "#F9FAFB",
  ],
};

const OLED_DARK: TerminalPalette = {
  id: "oled-dark",
  isDark: true,
  background: "#08090C",
  chromeBg: "#0F1116",
  chromeBorder: "#1E222B",
  foreground: "#EDF1F8",
  muted: "#848E9F",
  cursor: "#5B9DF9",
  cursorText: "#08090C",
  selection: "rgba(91, 157, 249, 0.28)",
  ansi: [
    "#181B22", "#FF6B6B", "#51CF66", "#FCC419", "#5B9DF9", "#CC5DE8", "#22B8CF", "#DEE2E6",
    "#5C6675", "#FF8787", "#69DB7C", "#FFD43B", "#74C0FC", "#DA77F2", "#3BC9DB", "#FFFFFF",
  ],
};

const TOKYO_SLATE: TerminalPalette = {
  id: "tokyo-slate",
  isDark: true,
  background: "#1A1D26",
  chromeBg: "#202431",
  chromeBorder: "#2E3446",
  foreground: "#D8DFEE",
  muted: "#7E89A6",
  cursor: "#7AA2F7",
  cursorText: "#1A1D26",
  selection: "rgba(122, 162, 247, 0.25)",
  ansi: [
    "#24283B", "#F7768E", "#9ECE6A", "#E0AF68", "#7AA2F7", "#BB9AF7", "#7DCFFF", "#C0CAF5",
    "#565F89", "#FF899D", "#B9F27C", "#FF9E64", "#8DB0FF", "#C7A9FF", "#A4DAFF", "#F0F4FF",
  ],
};

const WARM_LIGHT: TerminalPalette = {
  id: "warm-light",
  isDark: false,
  background: "#F9F7F2",
  chromeBg: "#F1EDE4",
  chromeBorder: "#E2DACB",
  foreground: "#25231E",
  muted: "#766F63",
  cursor: "#2F67C8",
  cursorText: "#FFFFFF",
  selection: "rgba(47, 103, 200, 0.18)",
  ansi: [
    "#2E2B25", "#C43B3B", "#2E7D4F", "#A66A14", "#2F67C8", "#7D47B5", "#1C7C8C", "#D6CFC2",
    "#6B6459", "#DC5151", "#3D9A63", "#C27F1F", "#477EE0", "#9561CC", "#2A97A8", "#181613",
  ],
};

const FOREST_INK: TerminalPalette = {
  id: "forest-ink",
  isDark: true,
  background: "#101A17",
  chromeBg: "#15231F",
  chromeBorder: "#233630",
  foreground: "#D8ECE4",
  muted: "#7FA195",
  cursor: "#5CD6A9",
  cursorText: "#0E1714",
  selection: "rgba(92, 214, 169, 0.24)",
  ansi: [
    "#192924", "#F27983", "#5CD6A9", "#E6C17A", "#68B5E8", "#C29DF2", "#5FD4D4", "#CFE3DB",
    "#55756B", "#FF99A1", "#82E6C1", "#F2D59B", "#8CC9F2", "#D5B8FF", "#88E6E6", "#F0FBF6",
  ],
};

export function normalizeTerminalTheme(value: unknown): TerminalThemeId {
  if (
    value === "follow-app"
    || value === "oled-dark"
    || value === "tokyo-slate"
    || value === "warm-light"
    || value === "forest-ink"
  ) {
    return value;
  }
  return DEFAULT_TERMINAL_THEME;
}

export function normalizeTerminalFontSize(value: unknown): TerminalFontSizeId {
  if (value === "compact" || value === "standard" || value === "comfortable") {
    return value;
  }
  return DEFAULT_TERMINAL_FONT_SIZE;
}

export function normalizeTerminalCursorStyle(value: unknown): TerminalCursorStyle {
  if (value === "bar" || value === "block" || value === "underline") {
    return value;
  }
  return DEFAULT_TERMINAL_CURSOR_STYLE;
}

export function resolveTerminalPalette(themeId: TerminalThemeId, resolvedScheme: ResolvedScheme): TerminalPalette {
  switch (themeId) {
    case "oled-dark":
      return OLED_DARK;
    case "tokyo-slate":
      return TOKYO_SLATE;
    case "warm-light":
      return WARM_LIGHT;
    case "forest-ink":
      return FOREST_INK;
    case "follow-app":
    default:
      return resolvedScheme === "dark" ? FOLLOW_DARK : FOLLOW_LIGHT;
  }
}

export function resolveTerminalFontMetrics(sizeId: TerminalFontSizeId): { px: number; lineHeight: number } {
  const match = TERMINAL_FONT_SIZE_OPTIONS.find((item) => item.value === sizeId);
  return match ? { px: match.px, lineHeight: match.lineHeight } : { px: 13.5, lineHeight: 20 };
}
