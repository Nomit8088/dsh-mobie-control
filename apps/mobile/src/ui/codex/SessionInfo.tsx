/**
 * Session context surface: the compact chip in the chat title bar and the
 * detail sheet it opens.
 *
 * Why this exists (docs/mobile-ui-chatgpt-style.md §2.1):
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
 * Title-bar control: "步 N · R tok/s" over "上下文 P%" with a mini track.
 *
 * It never fabricates a percentage: without both the numerator and the capacity
 * the context line renders `—` and the track stays empty.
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
        alignItems: "flex-end",
        justifyContent: "center",
        minHeight: 44,
        minWidth: 104,
        maxWidth: 148,
        gap: 4,
        paddingHorizontal: metrics.space.sm,
        paddingVertical: metrics.space.xs,
        borderRadius: 12,
        backgroundColor: pressed ? colors.bgRow : "transparent",
      })}
    >
      <Text numberOfLines={1} style={text(metrics.font.micro, { color: colors.textTertiary })}>
        {info.headline}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "stretch" }}>
        {occupancy === null ? null : (
          <View style={{ flex: 1, minWidth: 32 }}>
            <ContextBar segments={info.segments} height={4} trackColor={colors.bgPill} />
          </View>
        )}
        <Text numberOfLines={1} style={text(metrics.font.micro, { color: colors.textSecondary, weight: "600" })}>
          {info.contextLabel}
        </Text>
      </View>
    </Pressable>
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
 * labelled heuristic. Everything unknown renders `—` (docs/mobile-dsh-controls.md).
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
