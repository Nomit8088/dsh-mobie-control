/** Authoritative whole-session projection normalization; independent of RN. */
import type { SessionMetrics } from "../../contracts/chat.ts";

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function integer(value: unknown): number | undefined {
  const number = count(value);
  return number !== undefined && Number.isSafeInteger(number) ? number : undefined;
}

/**
 * Accept direct projection maps for older bridges, the canonical snapshot
 * {asOfSeq, values}, and the session/projections sequenced/migration envelopes.
 * Cached listing watermarks and unknown envelope kinds are not live authority.
 */
export function unwrapSessionProjections(value: unknown): Record<string, unknown> | undefined {
  const outer = record(value);
  if (outer === undefined) return undefined;
  if (Object.hasOwn(outer, "values")) {
    if (outer.kind !== undefined && outer.kind !== "sequenced" && outer.kind !== "migration-required") return undefined;
    return record(outer.values);
  }
  if (outer.kind !== undefined) return undefined;
  return outer;
}

/** Only sequenced/snapshot watermarks share the active session sequence space. */
export function sessionProjectionAsOfSeq(value: unknown): number | undefined {
  const outer = record(value);
  if (outer === undefined || !Object.hasOwn(outer, "values") || outer.kind === "migration-required") return undefined;
  if (outer.kind !== undefined && outer.kind !== "sequenced") return undefined;
  return outer.asOfSeq === -1 ? -1 : integer(outer.asOfSeq);
}

/**
 * DSH StatsPills semantics, verified against the installed session-stats and
 * token-meter packages. Counts come only from sessionStats, never the loaded
 * chat window. Decode speed excludes TTFT. Cache-hit denominator is all three
 * disjoint prompt-side buckets (uncached + read + write); output is excluded.
 * ContextBreakdown is heuristic composition and must not be summed as occupancy.
 * Unknown/invalid fields remain absent, and no cost is fabricated from tokens.
 */
export function normalizeSessionMetrics(value: unknown): SessionMetrics | null {
  if (record(value)?.kind === "migration-required") return null;
  const projections = unwrapSessionProjections(value);
  if (projections === undefined) return null;
  const stats = record(projections.sessionStats);
  const usage = record(projections.tokenUsage);
  const pressure = record(projections.contextPressure);
  const out: SessionMetrics = {};
  const turns = integer(stats?.turns);
  const steps = integer(stats?.steps);
  if (turns !== undefined) out.turns = turns;
  if (steps !== undefined) out.steps = steps;
  const decodeTokens = count(stats?.decodeTokens);
  const decodeMs = count(stats?.decodeMs);
  if (decodeTokens !== undefined && decodeMs !== undefined && decodeMs > 0) {
    const speed = decodeTokens / (decodeMs / 1000);
    if (Number.isFinite(speed)) out.tokensPerSecond = speed;
  }

  const uncached = count(usage?.uncachedInputTokens);
  const cached = count(usage?.cacheReadTokens);
  const written = count(usage?.cacheWriteTokens);
  const output = count(usage?.outputTokens);
  if (output !== undefined) out.outputTokens = output;
  if (cached !== undefined) out.cachedTokens = cached;
  if (uncached !== undefined && cached !== undefined && written !== undefined) {
    const input = uncached + cached + written;
    if (Number.isFinite(input)) {
      out.inputTokens = input;
      if (input > 0) out.cacheHitPercent = cached / input * 100;
    }
  }
  const contextTokens = count(pressure?.projectedTokens) ?? count(pressure?.pressureTokens);
  const contextLimit = count(pressure?.contextWindow);
  if (contextTokens !== undefined) out.contextTokens = contextTokens;
  if (contextLimit !== undefined && contextLimit > 0) out.contextLimit = contextLimit;
  return Object.keys(out).length === 0 ? null : out;
}
