/**
 * Display rules for the chat header's context chip and its detail sheet.
 *
 * These assertions protect the semantics documented in
 * docs/archive/design/mobile-dsh-controls.md: occupancy comes from `contextPressure` only, the
 * `contextBreakdown` composition is heuristic and never a second total, and an
 * unknown figure is `—` rather than an inferred number.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  CONTEXT_BREAKDOWN_ROWS,
  buildContextBarSegments,
  buildSessionInfoRows,
  contextOccupancy,
  formatCacheHitPercent,
  formatCompactTokens,
  formatMetricCount,
  formatTokenRate,
  normalizeContextBreakdown,
} from "../src/ui/codex/session-info.ts";

test("occupancy needs both a numerator and a capacity", () => {
  assert.equal(contextOccupancy(null), null);
  assert.equal(contextOccupancy({}), null);
  assert.equal(contextOccupancy({ contextTokens: 1000 }), null);
  assert.equal(contextOccupancy({ contextLimit: 128000 }), null);
  // A capacity of zero cannot yield a percentage; never divide by it.
  assert.equal(contextOccupancy({ contextTokens: 10, contextLimit: 0 }), null);
  assert.deepEqual(contextOccupancy({ contextTokens: 19000, contextLimit: 128000 }), {
    percent: 15,
    usedTokens: 19000,
    contextWindow: 128000,
  });
});

test("occupancy clamps the display percentage but keeps the true token figures", () => {
  const occupancy = contextOccupancy({ contextTokens: 200, contextLimit: 100 });
  assert.equal(occupancy.percent, 100);
  assert.equal(occupancy.usedTokens, 200);
  assert.equal(occupancy.contextWindow, 100);
});

test("composition requires all three buckets and is separate from occupancy", () => {
  assert.equal(normalizeContextBreakdown(undefined), undefined);
  assert.equal(normalizeContextBreakdown({}), undefined);
  assert.equal(normalizeContextBreakdown({ contextBreakdown: { systemTokens: 1, toolsTokens: 2 } }), undefined);
  assert.equal(
    normalizeContextBreakdown({ contextBreakdown: { systemTokens: 0, toolsTokens: 0, messageTokens: 0 } }),
    undefined,
    "an all-zero composition has nothing to draw",
  );
  assert.deepEqual(normalizeContextBreakdown({ contextBreakdown: { systemTokens: 1, toolsTokens: 2, messageTokens: 3 } }), {
    systemTokens: 1,
    toolsTokens: 2,
    messageTokens: 3,
  });
  // Sequenced envelope from session/projections is unwrapped the same way metrics are.
  assert.deepEqual(
    normalizeContextBreakdown({ kind: "sequenced", asOfSeq: 5, values: { contextBreakdown: { systemTokens: 10, toolsTokens: 20, messageTokens: 30 } } }),
    { systemTokens: 10, toolsTokens: 20, messageTokens: 30 },
  );
});

test("{buildContextBarSegments} scales composition onto the occupancy track, never summing it as a total", () => {
  // 25% occupied, composition 10/20/70 -> shares scaled to 25%, not to 100%.
  const segments = buildContextBarSegments(25, { systemTokens: 10, toolsTokens: 20, messageTokens: 70 });
  assert.deepEqual(segments.map((segment) => segment.key), ["system", "tools", "messages"]);
  assert.equal(Math.round(segments.reduce((sum, segment) => sum + segment.width, 0) * 100) / 100, 25);
  assert.deepEqual(segments.map((segment) => Math.round(segment.width * 10) / 10), [2.5, 5, 17.5]);
});

test("bar segments fall back to one neutral fill and drop empty slices", () => {
  assert.deepEqual(buildContextBarSegments(0, { systemTokens: 1, toolsTokens: 1, messageTokens: 1 }), []);
  assert.deepEqual(buildContextBarSegments(40, undefined), [{ key: "total", width: 40 }]);
  // A zero bucket must not add a 0-width slice.
  const segments = buildContextBarSegments(50, { systemTokens: 0, toolsTokens: 1, messageTokens: 1 });
  assert.deepEqual(segments.map((segment) => segment.key), ["tools", "messages"]);
  assert.ok(segments.every((segment) => segment.width > 0));
});

test("compact token formatting mirrors the DSH meter", () => {
  assert.equal(formatCompactTokens(0), "0");
  assert.equal(formatCompactTokens(999), "999");
  assert.equal(formatCompactTokens(1000), "1K");
  assert.equal(formatCompactTokens(2200), "2.2K");
  assert.equal(formatCompactTokens(292_000), "292K");
  assert.equal(formatCompactTokens(1_000_000), "1M");
  assert.equal(formatCompactTokens(4_700_000), "4.7M");
  assert.equal(formatCompactTokens(undefined), "—");
  assert.equal(formatCompactTokens(Number.NaN), "—");
});

test("unknown metrics render as an em dash instead of a zero", () => {
  assert.equal(formatMetricCount(undefined), "—");
  assert.equal(formatMetricCount(null), "—");
  assert.equal(formatMetricCount(0), "0");
  assert.equal(formatTokenRate(undefined), "—");
  assert.equal(formatTokenRate(0), "0 tok/s");
  assert.equal(formatTokenRate(225.089), "225.09 tok/s");
  // A rate is one reading, never locale-grouped like a token total.
  assert.equal(formatTokenRate(225000), "225000 tok/s");
  assert.equal(formatCacheHitPercent(undefined), "—");
  assert.equal(formatCacheHitPercent(97.32), "97.32%");
  // 99.999% would round to 100.00 and read as a perfect cache hit.
  assert.equal(formatCacheHitPercent(99.999), "<100%");
  assert.equal(formatCacheHitPercent(100), "100%");
  assert.equal(formatCacheHitPercent(120), "—");
});

test("info rows keep authoritative figures and composition apart", () => {
  const info = buildSessionInfoRows({
    metrics: {
      turns: 1, steps: 26, tokensPerSecond: 225.089, cacheHitPercent: 97.32,
      contextTokens: 138_564, contextLimit: 1_000_000,
      inputTokens: 56_320, outputTokens: 6_420, cachedTokens: 47_140,
    },
    projections: { contextBreakdown: { systemTokens: 2200, toolsTokens: 153_000, messageTokens: 74_200 } },
    workspaceLabel: "dsh_mobie",
    presetLabel: "standard",
  });
  // Reference reading: turns, then steps, then the rate (screenshot 2 轮 130 步 · 226 tok/s).
  assert.equal(info.headline, "轮 1 步 26 · 225.09 tok/s");
  assert.equal(info.contextLabel, "14%");
  assert.deepEqual(info.occupancy, { percent: 14, usedTokens: 138_564, contextWindow: 1_000_000 });

  const rows = new Map(info.sessionRows);
  assert.equal(rows.get("Agent 预设"), "standard");
  assert.equal(rows.get("工作区"), "dsh_mobie");
  assert.equal(rows.get("轮数"), "1");
  assert.equal(rows.get("步数"), "26");
  assert.equal(rows.get("缓存命中率"), "97.32%");
  // Counts keep locale grouping (the row is a full-figure panel, unlike the chip).
  assert.equal(rows.get("输入 Token"), (56_320).toLocaleString(undefined, { maximumFractionDigits: 0 }));
  // Composition tokens must never leak into the session rows as a total.
  assert.ok(!info.sessionRows.some(([, value]) => value.includes("153")));
});

test("a host without context figures shows an unknown reading instead of a false zero", () => {
  const info = buildSessionInfoRows({ metrics: { steps: 3 }, projections: undefined, presetLabel: null });
  assert.equal(info.occupancy, null);
  assert.equal(info.contextLabel, "—");
  // No turns reported, so only the step count; and no dangling separator when
  // the rate is unknown.
  assert.equal(info.headline, "步 3");
  assert.deepEqual(info.segments, []);
  assert.equal(new Map(info.sessionRows).get("Agent 预设"), "未提供");
  assert.equal(new Map(info.sessionRows).get("工作区"), "—");
  assert.equal(new Map(info.sessionRows).get("轮数"), "—");
});

test("the reading drops only the parts the host did not report", () => {
  // Turns known, steps unknown: keep the turn count and do not print 步 —.
  assert.equal(buildSessionInfoRows({ metrics: { turns: 2, tokensPerSecond: 226 } }).headline, "轮 2 · 226 tok/s");
  // Steps known, turns unknown: the step count still carries the reading.
  assert.equal(buildSessionInfoRows({ metrics: { steps: 130, tokensPerSecond: 226 } }).headline, "步 130 · 226 tok/s");
  // Nothing at all: a single honest placeholder rather than an empty control.
  assert.equal(buildSessionInfoRows({ metrics: null }).headline, "步 —");
});

test("composition legend covers exactly the three projection buckets", () => {
  assert.deepEqual(CONTEXT_BREAKDOWN_ROWS.map((row) => row.field), ["systemTokens", "toolsTokens", "messageTokens"]);
  assert.deepEqual(CONTEXT_BREAKDOWN_ROWS.map((row) => row.key), ["system", "tools", "messages"]);
});

/*
 * 需求2 (会话过程中无法返回首页) regression: the chat header must never be the
 * thing that throws.
 *
 * `control/catalog` and `workspace/list` are cast by the client, not
 * deep-validated, so a malformed host can hand us a non-string label. The sheet
 * used to call `.trim()` on it directly; that throws during ChatScreen's render,
 * and the root ErrorBoundary (App.tsx) then replaces the WHOLE navigator with a
 * "界面渲染出错" screen that has no back affordance — i.e. the user cannot get
 * home. A label is never worth that, so a bad one must degrade, not throw.
 */
test("a malformed host label degrades to the placeholder instead of throwing", () => {
  for (const bad of [123, {}, [], true, null, undefined]) {
    const rows = buildSessionInfoRows({ presetLabel: bad, workspaceLabel: bad });
    assert.equal(rows.sessionRows[0][1], "未提供", `preset label ${JSON.stringify(bad)} must not throw or leak`);
    assert.equal(rows.sessionRows[1][1], "—", `workspace label ${JSON.stringify(bad)} must not throw or leak`);
  }
  // Valid labels keep their exact previous behaviour (trimmed, blank -> fallback).
  assert.equal(buildSessionInfoRows({ presetLabel: "  padded  " }).sessionRows[0][1], "padded");
  assert.equal(buildSessionInfoRows({ presetLabel: "   " }).sessionRows[0][1], "未提供");
  assert.equal(buildSessionInfoRows({ workspaceLabel: "   " }).sessionRows[1][1], "—");
  assert.equal(buildSessionInfoRows({ workspaceLabel: "dsh" }).sessionRows[1][1], "dsh");
});
