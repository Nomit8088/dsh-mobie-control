import { Pressable, Text, View } from "react-native";

import type { ChatToolItem } from "../../contracts/chat.ts";
import { clampText } from "../../store/logic.ts";
import { CardIconTile, ToolKindIcon } from "./FileTypeBadge.tsx";
import { ChevronRightIcon, GearIcon } from "./icons.tsx";
import { PulseView, RotatingChevron } from "./Motion.tsx";
import { Badge, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { summarizeToolArgs, toolGroupSummary } from "./tool-presentation.ts";

const MAX_TOOL_RESULT_CHARS = 4_000;

const statuses = {
  running: { label: "执行中", tone: "running" },
  done: { label: "完成", tone: "idle" },
  error: { label: "失败", tone: "alert" },
} as const;

export function ToolCallPill({ item, onOpen }: { item: ChatToolItem; onOpen: (item: ChatToolItem) => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const status = statuses[item.status];
  const name = item.toolName || "工具";
  const summary = summarizeToolArgs(item.argsText);
  const borderColor = item.status === "error" ? colors.danger : colors.border;
  const iconColor = item.status === "error" ? colors.danger : item.status === "running" ? colors.online : colors.textSecondary;
  return <Pressable accessibilityRole="button" accessibilityLabel={`工具调用 ${name}，${status.label}，查看详情`}
    onPress={() => onOpen(item)} style={({ pressed }) => ({ minHeight: 46, paddingHorizontal: metrics.space.md,
      paddingVertical: metrics.space.xs, borderRadius: 12, backgroundColor: colors.bgElevated, borderWidth: 1, borderColor,
      flexDirection: "row", alignItems: "center", gap: metrics.space.sm, opacity: pressed ? 0.75 : 1 })}>
    <ToolKindIcon toolName={item.toolName} size={15} color={iconColor} />
    <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.small, {
      color: colors.text, mono: true, weight: "600", flexShrink: 1, maxWidth: summary ? "42%" : undefined,
    })}>{name}</Text>
    {summary ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textTertiary, mono: true, flex: 1 })}>{summary}</Text>
      : <View style={{ flex: 1 }} />}
    {item.view && <Text style={text(fonts.micro, { color: colors.textTertiary })}>卡片</Text>}
    {item.truncated && <Text style={text(fonts.micro, { color: colors.warn })}>截断</Text>}
    <PulseView active={item.status === "running"} minOpacity={0.55} duration={850}>
      <Badge label={status.label} tone={status.tone} />
    </PulseView>
    <ChevronRightIcon size={11} color={colors.textTertiary} />
  </Pressable>;
}

export function ToolCallGroup({ items, expanded, onToggle, onOpen }: {
  items: readonly ChatToolItem[];
  expanded: boolean;
  onToggle: () => void;
  onOpen: (item: ChatToolItem) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const summary = toolGroupSummary(items);
  const tone = summary.errors > 0 ? colors.danger : summary.running > 0 ? colors.online : colors.textSecondary;
  const tileTone = summary.errors > 0 ? "red" : summary.running > 0 ? "green" : "neutral";
  return <View style={{ borderRadius: 12, borderWidth: 1, borderColor: summary.errors > 0 ? colors.danger : colors.border,
    backgroundColor: colors.bgElevated, overflow: "hidden" }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={`工具调用 ${items.length} 次，${summary.status}，${expanded ? "收起" : "展开"}`}
      onPress={onToggle} style={({ pressed }) => ({ minHeight: 48, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm,
        flexDirection: "row", alignItems: "center", gap: metrics.space.sm, opacity: pressed ? 0.75 : 1 })}>
      <CardIconTile size={26} tone={tileTone}>
        <GearIcon size={13} color={tone} />
      </CardIconTile>
      <Text style={text(fonts.small, { flex: 1, color: summary.errors > 0 ? colors.danger : colors.text, weight: "500" })}>
        {`${items.length} 次工具调用${summary.errors ? ` · ${summary.errors} 项失败` : ""}${summary.running ? ` · ${summary.running} 项执行中` : ""}`}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{expanded ? "收起" : "展开"}</Text>
        <RotatingChevron expanded={expanded} collapsedDeg={-90} expandedDeg={0} size={11} color={colors.textTertiary} />
      </View>
    </Pressable>
    {expanded && <View style={{ borderTopWidth: 1, borderTopColor: colors.border, padding: metrics.space.sm, gap: metrics.space.xs }}>
      {items.map((item) => <ToolCallPill key={item.id} item={item} onOpen={onOpen} />)}
    </View>}
  </View>;
}

function ToolResultCard({ view }: { view: NonNullable<ChatToolItem["view"]> }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const body = text(fonts.small, { color: colors.text });
  return <View style={{ gap: metrics.space.sm, padding: metrics.space.md, borderRadius: 8, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.bgRow }}>
    <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{view.attribution}</Text>
    {view.blocks.map((block, index) => {
      if (block.type === "kv") return <View key={index} style={{ gap: 4 }}>
        {block.items.map(({ label, value }, rowIndex) => <Text key={rowIndex} selectable style={body}>{label}：{value}</Text>)}
      </View>;
      if (block.type === "list") return <View key={index} style={{ gap: 4 }}>
        {block.items.map((item, rowIndex) => <Text key={rowIndex} selectable style={body}>• {item}</Text>)}
      </View>;
      const color = block.type === "status" && block.tone === "error" ? colors.danger
        : block.type === "status" && block.tone === "warn" ? colors.warn : colors.text;
      return <Text key={index} selectable style={[body, { color }]}>{block.text}</Text>;
    })}
  </View>;
}

export function ToolCallDetail({ item }: { item: ChatToolItem }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const status = statuses[item.status];
  const result = item.resultText ?? "";
  const truncated = item.truncated === true || result.length > MAX_TOOL_RESULT_CHARS;
  const sectionLabel = text(fonts.small, { color: colors.textSecondary, weight: "600" });
  const payload = text(fonts.small, { color: colors.text, mono: true, lineHeight: Math.round(fonts.small * 1.4),
    padding: metrics.space.md, borderRadius: 8, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border });
  return <View style={{ gap: metrics.space.md }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
      <Text selectable style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>{item.toolName || "工具"}</Text>
      <Badge label={status.label} tone={status.tone} />
    </View>
    <View style={{ gap: metrics.space.xs }}>
      <Text style={sectionLabel}>调用参数</Text>
      <Text selectable style={payload}>{item.argsText?.trim() ? item.argsText : "（无参数）"}</Text>
    </View>
    {item.view && <ToolResultCard view={item.view} />}
    <View style={{ gap: metrics.space.xs }}>
      <Text style={sectionLabel}>执行输出</Text>
      <Text selectable style={[payload, item.status === "error" && { color: colors.danger, borderColor: colors.danger }]}>
        {result ? clampText(result, MAX_TOOL_RESULT_CHARS) : item.status === "running" ? "（正在执行中，等待结果…）" : "（无输出内容）"}
      </Text>
      {truncated && <Text style={text(fonts.tiny, { color: colors.warn })}>输出已截断，完整结果可在电脑端查看。</Text>}
    </View>
  </View>;
}
