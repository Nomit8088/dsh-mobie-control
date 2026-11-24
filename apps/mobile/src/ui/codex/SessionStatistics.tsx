import { Text, View } from "react-native";

import type { SessionMetrics } from "../../contracts/chat.ts";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const counts = new Intl.NumberFormat("zh-CN");
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function SessionStatistics({ value }: { value: SessionMetrics }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { turns, steps, tokensPerSecond, inputTokens, outputTokens, cacheHitPercent, contextTokens, contextLimit } = value;
  const execution = [
    turns !== undefined && `${counts.format(turns)} 轮`,
    steps !== undefined && `${counts.format(steps)} 步`,
    tokensPerSecond !== undefined && `${counts.format(Math.round(tokensPerSecond))} tok/s`,
  ].filter(Boolean).join(" · ");
  const total = inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined;
  const usage = [
    total !== undefined && Number.isFinite(total) && total > 0 && `${compact.format(total)} tok`,
    cacheHitPercent !== undefined && `缓存命中 ${Math.round(cacheHitPercent)}%`,
  ].filter(Boolean).join(" · ");
  const occupancy = contextTokens !== undefined && contextLimit !== undefined && contextLimit > 0
    ? Math.min(100, Math.round(contextTokens / contextLimit * 100)) : undefined;
  if (!execution && !usage && occupancy === undefined) return null;

  const occupancyColor = occupancy === undefined ? colors.textSecondary
    : occupancy >= 90 ? colors.danger
    : occupancy >= 75 ? colors.warn
    : colors.textSecondary;
  const label = text(fonts.tiny, { color: colors.textSecondary });
  const amount = text(fonts.small, { color: colors.text, weight: "500", textAlign: "right", flexShrink: 1 });
  const rowStyle = { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: metrics.space.sm } as const;
  return <View style={{ padding: metrics.space.md, gap: metrics.space.sm, backgroundColor: colors.bgElevated,
    borderColor: colors.border, borderWidth: 1, borderRadius: metrics.radius.card }}>
    <Text accessibilityRole="header" style={text(fonts.small, { color: colors.text, weight: "600" })}>运行统计</Text>
    {execution ? <View style={rowStyle}>
      <Text style={label}>执行记录</Text>
      <Text style={amount}>{execution}</Text>
    </View> : null}
    {usage ? <View style={rowStyle}>
      <Text style={label}>用量</Text>
      <Text style={amount}>{usage}</Text>
    </View> : null}
    {occupancy !== undefined && <View style={rowStyle} accessible accessibilityRole="progressbar"
      accessibilityLabel="预计上下文占用" accessibilityValue={{ min: 0, max: 100, now: occupancy }}>
      <Text style={label}>上下文占用</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <View style={{ width: 56, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, overflow: "hidden" }}>
          <View style={{ width: `${occupancy}%`, height: "100%", backgroundColor: occupancyColor }} />
        </View>
        <Text style={text(fonts.small, { color: occupancyColor === colors.textSecondary ? colors.text : occupancyColor, weight: "500", textAlign: "right", flexShrink: 1 })}>{occupancy}%</Text>
      </View>
    </View>}
  </View>;
}
