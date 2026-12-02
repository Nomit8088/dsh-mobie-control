/**
 * Landscape layout sizes agreed in the review preview.
 * Trigger is the window itself: width greater than height. A manual toggle is not part of this.
 * Wide is only large enough to keep a session list beside the open chat.
 */

export const LAYOUT = {
  messageMaxWidth: 640,
  detailWidth: 300,
  sessionListWidth: 260,
  railPhone: 200,
  railWide: 240,
  wideMinWidth: 1080,
  columnsMinWidth: 720,
} as const;

const LANDSCAPE_DETAIL_SHEETS = [
  "session",
  "more",
  "plan",
  "queue",
  "activity",
  "fork",
  "job-output",
  "subagent-history",
  "plugins",
  "files",
  "tool",
  "reasoning",
] as const;

export type LandscapeDetailSheet = (typeof LANDSCAPE_DETAIL_SHEETS)[number];

const LANDSCAPE_DETAIL_SHEET_SET: ReadonlySet<string> = new Set(LANDSCAPE_DETAIL_SHEETS);

export interface LayoutFrame {
  readonly landscape: boolean;
  readonly wide: boolean;
  readonly twoColumns: boolean;
  readonly railWidth: number;
  readonly messageMaxWidth: number;
  readonly detailWidth: number;
  readonly sessionListWidth: number;
}

export function resolveLayoutFrame(width: number, height: number): LayoutFrame {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 0;
  const landscape = safeWidth > safeHeight && safeHeight > 0;
  return {
    landscape,
    wide: landscape && safeWidth >= LAYOUT.wideMinWidth,
    twoColumns: landscape && safeWidth >= LAYOUT.columnsMinWidth,
    railWidth: landscape && safeWidth >= LAYOUT.wideMinWidth ? LAYOUT.railWide : LAYOUT.railPhone,
    messageMaxWidth: LAYOUT.messageMaxWidth,
    detailWidth: LAYOUT.detailWidth,
    sessionListWidth: LAYOUT.sessionListWidth,
  };
}

/** Session detail, plan, and activity stay in the trailing panel. Pickers and full-screen previews do not. */
export function isLandscapeDetailSheet(sheet: string): sheet is LandscapeDetailSheet {
  return LANDSCAPE_DETAIL_SHEET_SET.has(sheet);
}
