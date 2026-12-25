/** Neutral colour and spacing tokens for the Codex-style remote-control UI.
 * Pure data shared by native screens and the HTML design preview.
 */
export const metrics = {
  radius: { chip: 18, card: 16, sheet: 24, capsule: 28 },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 },
  font: { micro: 11, tiny: 12, small: 13, body: 15, title: 16, header: 18, large: 20 },
} as const;

export type CodexFontSizes = {
  readonly micro: number;
  readonly tiny: number;
  readonly small: number;
  readonly body: number;
  readonly title: number;
  readonly header: number;
  readonly large: number;
};

/** Scale every font step by the user-chosen factor, rounded to half-points. */
export function scaledCodexFonts(factor: number): CodexFontSizes {
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const scale = (value: number): number => Math.round(value * safeFactor * 2) / 2;
  return {
    micro: scale(metrics.font.micro),
    tiny: scale(metrics.font.tiny),
    small: scale(metrics.font.small),
    body: scale(metrics.font.body),
    title: scale(metrics.font.title),
    header: scale(metrics.font.header),
    large: scale(metrics.font.large),
  };
}

export const COMPOSER_CLEARANCE = 128;

/**
 * Horizontal inset of the session cards on a detail page (task progress, session
 * activity). Shared by the chat screen and the cards themselves so their edges
 * line up and the conversation canvas below reads as a full-bleed layer.
 */
export const SECTION_CARD_INSET = 12;
/** Gap between stacked session cards. */
export const SECTION_CARD_GAP = 6;

export interface CodexColors {
  bg: string;
  /**
   * Chrome band of modal and preview screens (diff, deliverable, computer view).
   * Chat title bars (workbench, Bot, local assistant) use {@link CodexColors.bg} so they continue the
   * status bar; keep this one step away from the canvas and from
   * {@link CodexColors.bgSection}.
   */
  bgHeader: string;
  /**
   * Inset session cards above the conversation canvas (task progress, session
   * activity). Deliberately distinct from {@link CodexColors.bg} so the cards do
   * not dissolve into the message list.
   */
  bgSection: string;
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
  accent: string;
  accentInk: string;
  accentSoft: string;
  replyActionInk: string;
  replyActionTint: string;
  /** V2 private chat semantic colors aligned with Cetus-Chat-V2 prototype. */
  v2Action: string;
  v2ActionInk: string;
  v2Soft: string;
  v2Tint: string;
  v2Sand: string;
  v2Mint: string;
  v2Green: string;
  v2Amber: string;
  online: string;
  onlineSoft: string;
  warn: string;
  danger: string;
  dangerSoft: string;
  overlay: string;
  capsule: string;
  capsuleBorder: string;
  /** IM-style Bot chat: the user's own bubble (right) and its ink. */
  bubbleSelf: string;
  bubbleSelfInk: string;
  /** IM-style Bot chat: the Bot's bubble (left). */
  bubblePeer: string;
  /** Group chats: another person's bubble (left), tinted so people and Bots read apart. */
  bubbleMember: string;
  /** Inline `@name` tokens inside peer bubbles, and inside the user's own filled bubble. */
  mentionInk: string;
  bubbleSelfMention: string;
}

export const CODEX_COLORS: Record<"dark" | "light", CodexColors> = {
  dark: {
    bg: "#000000",
    bgHeader: "#101013",
    bgSection: "#24242B",
    bgElevated: "#121214",
    bgSheet: "#141416",
    bgRow: "#1C1C1F",
    bgPill: "#27272A",
    bgPillIdle: "#121214",
    border: "#27272A",
    borderStrong: "#3F3F46",
    hairline: "#18181B",
    text: "#FFFFFF",
    textSecondary: "#A1A1AA",
    textTertiary: "#91919A",
    textFaint: "#81818B",
    invert: "#000000",
    accent: "#FFFFFF",
    accentInk: "#000000",
    accentSoft: "#27272A",
    replyActionInk: "#B9C0FF",
    replyActionTint: "#313553",
    v2Action: "#5763C6",
    v2ActionInk: "#FFFFFF",
    v2Soft: "#252836",
    v2Tint: "#313553",
    v2Sand: "#3E3021",
    v2Mint: "#173B36",
    v2Green: "#75DBC1",
    v2Amber: "#FFCD83",
    online: "#4ADE80",
    onlineSoft: "#052E16",
    warn: "#FBBF24",
    danger: "#F87171",
    dangerSoft: "#2B0B0B",
    overlay: "rgba(0, 0, 0, 0.72)",
    capsule: "#1E1E20",
    capsuleBorder: "#2E2E31",
    bubbleSelf: "#3A3A42",
    bubbleSelfInk: "#FFFFFF",
    bubblePeer: "#1C1C1F",
    bubbleMember: "#16273D",
    mentionInk: "#7CB4FF",
    bubbleSelfMention: "#A9CBFF",
  },
  light: {
    bg: "#FFFFFF",
    bgHeader: "#F1F1F3",
    bgSection: "#E4E4E9",
    bgElevated: "#F7F7F8",
    bgSheet: "#FFFFFF",
    bgRow: "#F4F4F5",
    bgPill: "#EDEDEE",
    bgPillIdle: "#FFFFFF",
    border: "#E4E4E7",
    borderStrong: "#D4D4D8",
    hairline: "#F0F0F1",
    text: "#0D0D0D",
    textSecondary: "#52525B",
    textTertiary: "#6B6B74",
    textFaint: "#71717A",
    invert: "#FFFFFF",
    accent: "#0D0D0D",
    accentInk: "#FFFFFF",
    accentSoft: "#EDEDEE",
    replyActionInk: "#4856BE",
    replyActionTint: "#EEF0FF",
    v2Action: "#505EC6",
    v2ActionInk: "#FFFFFF",
    v2Soft: "#F4F5FA",
    v2Tint: "#EEF0FF",
    v2Sand: "#FFF3DE",
    v2Mint: "#E8F6EF",
    v2Green: "#127960",
    v2Amber: "#9A540B",
    online: "#15803D",
    onlineSoft: "#DCFCE7",
    warn: "#92400E",
    danger: "#B91C1C",
    dangerSoft: "#FEE2E2",
    overlay: "rgba(0, 0, 0, 0.32)",
    capsule: "#F4F4F5",
    capsuleBorder: "#E4E4E7",
    bubbleSelf: "#18181B",
    bubbleSelfInk: "#FFFFFF",
    bubblePeer: "#F2F2F4",
    bubbleMember: "#E6F0FF",
    mentionInk: "#2563EB",
    bubbleSelfMention: "#A9CBFF",
  },
};

export function codexColors(scheme: "dark" | "light"): CodexColors {
  return CODEX_COLORS[scheme];
}
