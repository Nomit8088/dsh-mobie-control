/**
 * Pure presentation math for the session context chip and its detail sheet.
 *
 * Kept free of React Native so `node --test` can cover the display rules that
 * the design preview and the device must share:
 * - occupancy is `projectedTokens ?? pressureTokens` over `contextWindow`, the
 *   same pair DSH's own ContextMeter uses (mirrors
 *   `dsh-client-ui-conversation/lib/client.js` `contextOccupancy`);
 * - `contextBreakdown` is a heuristic composition and is never summed into the
 *   occupancy figure or presented as a total;
 * - unknown figures stay `—` instead of being guessed from the loaded window.
 */
import type { SessionMetrics } from "../../contracts/chat.ts";
import { unwrapSessionProjections } from "./session-metrics.ts";

/** Bounded display occupancy: what the ring/pill shows and what the sheet states. */
export interface ContextOccupancy {
  /** Whole percent, clamped to 0..100 for display only. */
  percent: number;
  usedTokens: number;
  contextWindow: number;
}

/**
 * Display occupancy from already-normalized metrics.
 *
 * Returns null until *both* the numerator and the capacity are known, matching
 * DSH: a percentage without a capacity would be an invented figure.
 */
export function contextOccupancy(metrics: SessionMetrics | null | undefined): ContextOccupancy | null {
  if (metrics === null || metrics === undefined) return null;
  const usedTokens = metrics.contextTokens;
  const contextWindow = metrics.contextLimit;
  if (typeof usedTokens !== "number" || typeof contextWindow !== "number") return null;
  if (!Number.isFinite(usedTokens) || !Number.isFinite(contextWindow)) return null;
  if (usedTokens < 0 || contextWindow <= 0) return null;
  return {
    percent: Math.min(100, Math.round((usedTokens / contextWindow) * 100)),
    usedTokens,
    contextWindow,
  };
}

/** Heuristic composition of the next request (three disjoint buckets). */
export interface ContextBreakdownView {
  systemTokens: number;
  toolsTokens: number;
  messageTokens: number;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Read the `contextBreakdown` projection defensively.
 *
 * All three buckets are required: a partial object would silently render the
 * missing share as zero and make the bar lie about composition.
 */
export function normalizeContextBreakdown(value: unknown): ContextBreakdownView | undefined {
  const projections = unwrapSessionProjections(value);
  const raw = projections?.["contextBreakdown"];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const systemTokens = nonNegative(record.systemTokens);
  const toolsTokens = nonNegative(record.toolsTokens);
  const messageTokens = nonNegative(record.messageTokens);
  if (systemTokens === undefined || toolsTokens === undefined || messageTokens === undefined) return undefined;
  const total = systemTokens + toolsTokens + messageTokens;
  if (total <= 0) return undefined;
  return { systemTokens, toolsTokens, messageTokens };
}

export type ContextBreakdownKey = "system" | "tools" | "messages" | "total";

/** One bar segment, expressed as a share of the full occupancy track. */
export interface ContextBarSegment {
  key: ContextBreakdownKey;
  /** Width in percent of the whole track (0..100). */
  width: number;
}

/**
 * Split the occupancy track into composition segments.
 *
 * The breakdown is a *heuristic* of the same prompt, so each bucket is scaled
 * onto the authoritative occupancy percentage instead of being added up as a
 * second total. Without a usable breakdown there is one neutral segment.
 */
export function buildContextBarSegments(
  percent: number,
  breakdown: ContextBreakdownView | undefined,
): ContextBarSegment[] {
  if (percent <= 0) return [];
  if (breakdown === undefined) return [{ key: "total", width: percent }];
  const total = breakdown.systemTokens + breakdown.toolsTokens + breakdown.messageTokens;
  if (total <= 0) return [{ key: "total", width: percent }];
  const rows: Array<[ContextBreakdownKey, number]> = [
    ["system", breakdown.systemTokens],
    ["tools", breakdown.toolsTokens],
    ["messages", breakdown.messageTokens],
  ];
  return rows
    .map(([key, tokens]): ContextBarSegment => ({ key, width: (percent * tokens) / total }))
    .filter((segment) => segment.width > 0);
}

/**
 * Compact token count the way DSH's meter prints it: exact below 1K, then K/M
 * with one decimal until the scaled value reaches 100 (`~292K`, `~1M`, `~4.7M`).
 */
export function formatCompactTokens(value: number | undefined | null): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return String(Math.round(value));
  const scaled = (candidate: number): string =>
    candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10);
  if (value < 1_000_000) return `${scaled(value / 1000)}K`;
  return `${scaled(value / 1_000_000)}M`;
}

/** Plain number with at most `fractionDigits` decimals; `—` when unknown. */
export function formatMetricNumber(value: number | null | undefined, fractionDigits = 2): string {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value.toLocaleString(undefined, { maximumFractionDigits: fractionDigits })
    : "—";
}

/** Integer token/turn/step count; `—` when unknown. */
export function formatMetricCount(value: number | null | undefined): string {
  return formatMetricNumber(value, 0);
}

/**
 * Cache-hit percentage. `cacheRead / (uncached + read + write)` can land just
 * under 100 while rounding to `100.00`, which would read as a perfect hit rate;
 * that case is shown as `<100%` instead.
 */
export function formatCacheHitPercent(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return "—";
  if (value < 100 && value.toFixed(2) === "100.00") return "<100%";
  return `${formatMetricNumber(value)}%`;
}

/**
 * Generation speed label; `—` when the host has not reported decode timings.
 *
 * Deliberately *not* locale-grouped: a rate is a single reading, so `225000`
 * must not render as `225,000` (that reads like a token total). Two decimals,
 * matching the chip's peer figure in the DSH status bar.
 */
export function formatTokenRate(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  const rounded = Math.round(value * 100) / 100;
  return `${String(rounded)} tok/s`;
}

export interface SessionInfoInput {
  metrics: SessionMetrics | null | undefined;
  /** Raw projection map from the reducer (`chat.projections`). */
  projections?: Record<string, unknown> | undefined;
  workspaceLabel?: string | null;
  presetLabel?: string | null;
}

export interface SessionInfoRows {
  occupancy: ContextOccupancy | null;
  breakdown: ContextBreakdownView | undefined;
  segments: ContextBarSegment[];
  /** Title-bar reading: `2 轮 130 步 · 226 tok/s` (parts drop out when unknown). */
  headline: string;
  /** Occupancy reading on the chip's second line: `21%`, or `—` while unknown. */
  contextLabel: string;
  /** Authoritative whole-session figures. */
  sessionRows: Array<[string, string]>;
}

/**
 * Trim one host-supplied label, falling back when it is absent or unusable.
 *
 * The types say `string`, but the values come from `control/catalog` and
 * `workspace/list`, which the client casts rather than deep-validates. Calling
 * `.trim()` on a non-string throws, and a throw here happens during the chat
 * screen's render — the root ErrorBoundary would then replace the whole
 * navigator with a screen that has no way back to the home surface. A label is
 * never worth that, so a malformed one degrades to the fallback instead.
 */
function labelOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value.trim() || fallback : fallback;
}

/** Legend rows of the heuristic composition, in bar-segment order. */
export const CONTEXT_BREAKDOWN_ROWS: ReadonlyArray<{
  key: Exclude<ContextBreakdownKey, "total">;
  label: string;
  /** `contextBreakdown` field name this row reads. */
  field: "systemTokens" | "toolsTokens" | "messageTokens";
}> = [
  { key: "system", label: "系统提示词", field: "systemTokens" },
  { key: "tools", label: "工具定义", field: "toolsTokens" },
  { key: "messages", label: "对话消息", field: "messageTokens" },
];

/**
 * Everything the info sheet renders, computed once.
 *
 * `sessionRows` uses only authoritative projections; the composition figures stay
 * separate because they are a heuristic (see {@link CONTEXT_BREAKDOWN_ROWS}).
 */
export function buildSessionInfoRows(input: SessionInfoInput): SessionInfoRows {
  const metrics = input.metrics ?? null;
  const occupancy = contextOccupancy(metrics);
  const breakdown = normalizeContextBreakdown(input.projections);
  const segments = buildContextBarSegments(occupancy?.percent ?? 0, breakdown);

  const sessionRows: Array<[string, string]> = [
    ["Agent 预设", labelOr(input.presetLabel, "未提供")],
    ["工作区", labelOr(input.workspaceLabel, "—")],
    ["轮数", formatMetricCount(metrics?.turns)],
    ["步数", formatMetricCount(metrics?.steps)],
    ["生成速度", formatTokenRate(metrics?.tokensPerSecond)],
    ["缓存命中率", formatCacheHitPercent(metrics?.cacheHitPercent)],
    ["输入 Token", formatMetricCount(metrics?.inputTokens)],
    ["输出 Token", formatMetricCount(metrics?.outputTokens)],
    ["缓存 Token", formatMetricCount(metrics?.cachedTokens)],
  ];
  if (metrics?.cost !== undefined && metrics.cost !== null) {
    sessionRows.push(["费用", formatMetricNumber(metrics.cost, 6)]);
  }

  const stepsLabel = `步 ${formatMetricCount(metrics?.steps)}`;
  const turnsLabel = `轮 ${formatMetricCount(metrics?.turns)}`;
  const rateLabel = formatTokenRate(metrics?.tokensPerSecond);
  /**
   * The reference screenshot reads `2 轮 130 步 · 226 tok/s`: turns first, then
   * steps, then the rate. Unknown parts are dropped whole — `步 3 · —` reads as a
   * broken control, while `轮 1 步 3` is honestly partial. The rate is dropped
   * rather than printed as a dangling separator when the host reports no decode
   * timings.
   */
  const counts: string[] = [];
  if (metrics?.turns !== undefined) counts.push(turnsLabel);
  if (metrics?.steps !== undefined) counts.push(stepsLabel);
  if (counts.length === 0) counts.push(stepsLabel);
  const headline = rateLabel === "—" ? counts.join(" ") : `${counts.join(" ")} · ${rateLabel}`;
  const contextLabel = occupancy === null ? "—" : `${String(occupancy.percent)}%`;

  return { occupancy, breakdown, segments, headline, contextLabel, sessionRows };
}
