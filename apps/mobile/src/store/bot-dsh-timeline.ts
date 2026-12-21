interface DshTimelineSummary {
  readonly title: string; readonly status: "pending" | "active" | "paused" | "blocked" | "done" | "unknown";
  readonly completedUnits: number; readonly totalUnits: number; readonly weightedProgress?: number;
  readonly activeItems: readonly string[]; readonly blockedItems: readonly string[];
  readonly freshness: "fresh" | "stale" | "unknown" | "revoked"; readonly truncated: boolean;
}
interface DshHumanInteraction { readonly status: "pending" | "resolved" | "expired" | "revoked"; }

export interface BotDshTimelineCard {
  readonly title: string;
  readonly status: DshTimelineSummary["status"];
  readonly progressText: string;
  readonly freshnessText: string;
  readonly blocked: boolean;
  readonly inputRequired: boolean;
  readonly unverified: boolean;
  readonly activeItems: readonly string[];
  readonly blockedItems: readonly string[];
}

export function botDshTimelineCard(summary: DshTimelineSummary, interactions: readonly DshHumanInteraction[] = []): BotDshTimelineCard {
  const inputRequired = interactions.some(item => item.status === "pending");
  const freshnessText = summary.freshness === "fresh" ? "刚刚核实" : summary.freshness === "stale" ? "记录可能过期" : summary.freshness === "revoked" ? "授权已撤销" : "当前无法核实";
  const progressText = summary.weightedProgress === undefined
    ? `${summary.completedUnits}/${summary.totalUnits} 项`
    : `${(summary.weightedProgress / 100).toFixed(1)}% · ${summary.completedUnits}/${summary.totalUnits} 项`;
  return {
    title: summary.title, status: summary.status, progressText, freshnessText,
    blocked: summary.status === "blocked" || summary.blockedItems.length > 0,
    inputRequired, unverified: summary.freshness !== "fresh" || summary.truncated,
    activeItems: summary.activeItems, blockedItems: summary.blockedItems,
  };
}
