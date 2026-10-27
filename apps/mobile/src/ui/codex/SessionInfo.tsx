/**
 * Session context surface: the compact chip in the chat title bar and the
 * detail sheet it opens.
 *
 * Why this exists (docs/app/ui-style.md §2.1):
 * - The chat header used to carry two icon buttons whose purpose was unclear
 *   (a refresh that duplicated the list footer, and a "⋯" that only renamed).
 *   They are replaced by one readable control that states the things a phone
 *   user actually asks mid-turn: how far the agent got, how fast it generates,
 *   and how full the context is.
 * - Everything else lives in the sheet, mirroring DSH's own composer meter
 *   (ring + percent, click-open panel with the heuristic system/tools/messages
 *   composition). Renaming moved into this sheet so no capability was lost.
 *
 * Colours come from the palette only; the composition bar is a grayscale ramp
 * because the control surface has no accent fills.
 */
import { Pressable, Text, View } from "react-native";

import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import {
  CONTEXT_BREAKDOWN_ROWS,
  formatCompactTokens,
  type ContextBarSegment,
  type SessionInfoRows,
} from "./session-info.ts";
import { metrics, useCodexColors, type CodexColors } from "./tokens.ts";

function segmentColor(key: ContextBarSegment["key"], colors: CodexColors): string {
  switch (key) {
    case "system":
      return colors.textFaint;
    case "tools":
      return colors.text;
    case "messages":
      return colors.textSecondary;
    case "total":
    default:
      return colors.textSecondary;
  }
}

/** Segmented occupancy track: composition shares, or one neutral fill. */
function ContextBar({
  segments,
  height,
  trackColor,
}: {
  segments: readonly ContextBarSegment[];
  height: number;
  trackColor: string;
}) {
  const colors = useCodexColors();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", gap: 1, height, borderRadius: height / 2, backgroundColor: trackColor, overflow: "hidden" }}
    >
      {segments.map((segment) => (
        <View
          key={segment.key}
          style={{ width: `${String(segment.width)}%`, height: "100%", backgroundColor: segmentColor(segment.key, colors) }}
        />
      ))}
    </View>
  );
}

/**
 * Title-bar control: a small gauge ring (context occupancy) beside a two-line
 * reading — `2 轮 130 步 · 226 tok/s` over `21%`.
 *
 * Layout follows the reference screenshot the user supplied: an icon-sized ring
 * on the left, statistics stacked on the right, all in the same recessive grey as
 * the rest of the title bar. It stays a single 44dp-tall tap target that opens
 * {@link SessionInfoSheet}, so no capability is lost by dropping the old
 * two-row-with-track chip.
 *
 * It never fabricates a number: without both the numerator and the capacity the
 * ring is an empty track and the percentage reads `—`.
 */
export function SessionContextChip({
  info,
  onPress,
}: {
  info: SessionInfoRows;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const { occupancy } = info;
  const contextSummary = occupancy === null ? "上下文占用未知" : `上下文已用 ${String(occupancy.percent)}%`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`会话信息，${info.headline}，${contextSummary}，点击查看详情`}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 7,
        minHeight: 44,
        maxWidth: 176,
        paddingHorizontal: metrics.space.sm,
        paddingVertical: metrics.space.xs,
        borderRadius: 12,
        backgroundColor: pressed ? colors.bgRow : "transparent",
      })}
    >
      <ContextRing percent={occupancy?.percent ?? null} size={18} />
      <View style={{ gap: 2, flexShrink: 1 }}>
        <Text numberOfLines={1} style={text(metrics.font.micro, { color: colors.textTertiary })}>
          {info.headline}
        </Text>
        <Text
          numberOfLines={1}
          style={text(metrics.font.micro, { color: occupancy === null ? colors.textFaint : colors.textSecondary, weight: "600" })}
        >
          {occupancy === null ? "—" : `${String(occupancy.percent)}%`}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * Context occupancy as a ring gauge, the way DSH's own ContextMeter draws it.
 *
 * React Native here ships no SVG dependency (every icon in `icons.tsx` is plain
 * Views), so the arc is built from `TICKS` short segments laid around a circle:
 * the leading `percent%` of them take the ink colour, the rest stay on the track
 * colour. A segmented ring reads as a gauge at 18dp where a masked border would
 * alias, and it needs no transform-origin tricks on either platform.
 *
 * Unknown occupancy draws the empty track only — never a made-up fill.
 */
const TICKS = 40;

function ContextRing({ percent, size }: { percent: number | null; size: number }) {
  const colors = useCodexColors();
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const lit = Math.round((clamped / 100) * TICKS);
  const thickness = Math.max(2, size * 0.14);
  // Each segment sits at the top of a rotated full-size container, so it lands on
  // the circle's edge; the arc starts at 12 o'clock and runs clockwise. The gap
  // is kept below a pixel so 40 segments read as one continuous ring.
  const segmentLength = (2 * Math.PI * (size - thickness)) / TICKS - 0.25;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
    >
      {Array.from({ length: TICKS }, (_, index) => (
        <View
          key={index}
          style={{
            position: "absolute",
            width: size,
            height: size,
            alignItems: "center",
            transform: [{ rotate: `${String((index * 360) / TICKS)}deg` }],
          }}
        >
          <View
            style={{
              width: thickness,
              height: Math.max(1.2, segmentLength),
              borderRadius: thickness,
              backgroundColor: index < lit ? colors.textSecondary : colors.bgPill,
            }}
          />
        </View>
      ))}
    </View>
  );
}

/** Full-width context-occupancy header of the sheet (DSH's panel layout). */
function OccupancyHeader({ info }: { info: SessionInfoRows }) {
  const colors = useCodexColors();
  const { occupancy, breakdown } = info;
  return (
    <View style={{ gap: metrics.space.md }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: metrics.space.sm }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 4 }}>
          <Text style={text(metrics.font.small, { color: colors.textSecondary })}>上下文已用</Text>
          <Text style={text(metrics.font.title, { color: colors.text, weight: "600" })}>
            {occupancy === null ? "—" : `${String(occupancy.percent)}%`}
          </Text>
        </View>
        <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>
          {occupancy === null
            ? "— / —"
            : `~${formatCompactTokens(occupancy.usedTokens)} / ${formatCompactTokens(occupancy.contextWindow)}`}
        </Text>
      </View>
      <ContextBar segments={info.segments} height={8} trackColor={colors.bgPill} />
      {breakdown === undefined ? (
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary, lineHeight: 19 })}>
          这台电脑未提供上下文的组成估算（系统提示词 / 工具 / 对话）。占用比例仍然来自电脑上报的实际用量。
        </Text>
      ) : (
        <View style={{ gap: 6 }}>
          {/*
            Explicit heading: the three figures are an independent heuristic of the
            same prompt, so their sum can exceed the provider-anchored total above
            (the estimator underprices CJK text and JSON schemas). Without this
            label a user reads the larger number as a contradiction.
          */}
          <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>
            组成估算（启发式，与上方占用独立）
          </Text>
          {CONTEXT_BREAKDOWN_ROWS.map((row) => (
            <View key={row.key} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: segmentColor(row.key, colors) }} />
              <Text style={text(metrics.font.small, { color: colors.textSecondary, flex: 1 })}>{row.label}</Text>
              <Text style={text(metrics.font.small, { color: colors.text })}>
                ~{formatCompactTokens(breakdown[row.field])}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/**
 * Detail sheet opened from {@link SessionContextChip}.
 *
 * The occupancy header is authoritative; the composition rows are explicitly
 * labelled heuristic. Everything unknown renders `—` (docs/archive/design/mobile-dsh-controls.md).
 */
export function SessionInfoSheet({
  visible,
  onClose,
  info,
  presetDescription,
  bottomInset,
  onRename,
}: {
  visible: boolean;
  onClose: () => void;
  info: SessionInfoRows;
  presetDescription?: string | undefined;
  bottomInset: number;
  /** Rename entry relocated here: the title bar no longer has a "⋯" menu. */
  onRename: () => void;
}) {
  const colors = useCodexColors();
  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title="会话信息"
      subtitle="上下文占用与会话指标；数值来自电脑上报的投影，未知项显示 —"
      bottomInset={bottomInset}
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.lg }}>
        <OccupancyHeader info={info} />

        <View style={{ height: 1, backgroundColor: colors.hairline }} />

        <View style={{ gap: metrics.space.sm }}>
          {info.sessionRows.map(([label, value]) => (
            <View key={label} style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: metrics.space.md }}>
              <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{label}</Text>
              <Text selectable style={text(metrics.font.small, { color: colors.text, flexShrink: 1, textAlign: "right" })}>
                {value}
              </Text>
            </View>
          ))}
        </View>

        {presetDescription === undefined || presetDescription.trim().length === 0 ? null : (
          <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>{presetDescription}</Text>
        )}

        <Text style={text(metrics.font.tiny, { color: colors.textTertiary, lineHeight: 19 })}>
          速率为生成 Token ÷ 解码时间（不含首 Token 等待与工具时间）；缓存命中只统计输入侧；上下文是下一次请求的估计占用。组成估算为启发式，与前一行占用总数不相等属正常。
        </Text>

        <ActionButton label="重命名会话" variant="secondary" onPress={onRename} />
      </View>
    </CodexSheet>
  );
}
