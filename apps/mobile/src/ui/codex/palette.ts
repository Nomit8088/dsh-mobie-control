/** Neutral colour and spacing tokens for the Codex-style remote-control UI.
 * Pure data shared by native screens and the HTML design preview.
 */
export const metrics = {
  radius: { chip: 18, card: 16, sheet: 26, capsule: 28 },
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
  /** Shared action, surface and status colours for chat and management. */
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
  /** Inline `@name` tokens inside peer bubbles and the user's own bubble. */
  mentionInk: string;
  bubbleSelfMention: string;
}

export const CODEX_COLORS: Record<"dark" | "light", CodexColors> = {
  dark: {
    bg: "#1B1D24",
    bgHeader: "#20232B",
    bgSection: "#252832",
    bgElevated: "#252832",
    bgSheet: "#1B1D24",
    bgRow: "#252832",
    bgPill: "#303440",
    bgPillIdle: "#1B1D24",
    border: "#353946",
    borderStrong: "#505665",
    hairline: "#31343D",
    text: "#F1F2F7",
    textSecondary: "#B7BDCE",
    textTertiary: "#A1A9BA",
    textFaint: "#949BAE",
    invert: "#1B1D24",
    accent: "#F1F2F7",
    accentInk: "#1B1D24",
    accentSoft: "#303440",
    replyActionInk: "#AABBFF",
    replyActionTint: "#283455",
    v2Action: "#465FC5",
    v2ActionInk: "#FFFFFF",
    v2Soft: "#252832",
    v2Tint: "#283455",
    v2Sand: "#3C2F24",
    v2Mint: "#153C31",
    v2Green: "#6ED5AD",
    v2Amber: "#FFC17A",
    online: "#6ED5AD",
    onlineSoft: "#153C31",
    warn: "#FFC17A",
    danger: "#FF828A",
    dangerSoft: "#42232B",
    overlay: "rgba(4, 6, 13, 0.58)",
    capsule: "#252832",
    capsuleBorder: "#31343D",
    bubbleSelf: "#2A3759",
    bubbleSelfInk: "#F1F2F7",
    bubblePeer: "#252832",
    bubbleMember: "#16273D",
    mentionInk: "#AABBFF",
    bubbleSelfMention: "#BCCCFF",
  },
  light: {
    bg: "#FFFFFF",
    bgHeader: "#F8F9FB",
    bgSection: "#F5F6F8",
    bgElevated: "#F5F6F8",
    bgSheet: "#FFFFFF",
    bgRow: "#F5F6F8",
    bgPill: "#EFF1F5",
    bgPillIdle: "#FFFFFF",
    border: "#E3E6EC",
    borderStrong: "#CDD2DC",
    hairline: "#E9EBEF",
    text: "#171A24",
    textSecondary: "#5E6777",
    textTertiary: "#656E7E",
    textFaint: "#6C7482",
    invert: "#FFFFFF",
    accent: "#171A24",
    accentInk: "#FFFFFF",
    accentSoft: "#EFF1F5",
    replyActionInk: "#405CC5",
    replyActionTint: "#EDF1FF",
    v2Action: "#405CC5",
    v2ActionInk: "#FFFFFF",
    v2Soft: "#F5F6F8",
    v2Tint: "#EDF1FF",
    v2Sand: "#FFF4E4",
    v2Mint: "#E7F6EE",
    v2Green: "#117655",
    v2Amber: "#995317",
    online: "#117655",
    onlineSoft: "#E7F6EE",
    warn: "#995317",
    danger: "#B33140",
    dangerSoft: "#FFEBEE",
    overlay: "rgba(14, 22, 62, 0.31)",
    capsule: "#F5F6F8",
    capsuleBorder: "#E9EBEF",
    bubbleSelf: "#E9EFFF",
    bubbleSelfInk: "#171A24",
    bubblePeer: "#F5F6F8",
    bubbleMember: "#E6F0FF",
    mentionInk: "#405CC5",
    bubbleSelfMention: "#354DB1",
  },
};

export function codexColors(scheme: "dark" | "light"): CodexColors {
  return CODEX_COLORS[scheme];
}
