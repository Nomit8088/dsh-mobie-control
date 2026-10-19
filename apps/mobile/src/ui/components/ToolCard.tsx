/**
 * ToolCard: a tool call rendered as an inset surface ("the machine is working
 * inside"), collapsed by default; tap to reveal args/result. Long payloads are
 * clamped for layout and explicitly marked truncated (never shown as complete).
 */
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { ChatToolItem } from "../../contracts/chat.ts";
import { clampText } from "../../store/logic.ts";
import { monoTextStyle, surfaceStyle, textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuBadge, NeuHintText } from "../neu/primitives.tsx";

const MAX_DISPLAY_CHARS = 4000;

export interface ToolCardProps {
  item: ChatToolItem;
}

export function ToolCard({ item }: ToolCardProps) {
  const { tokens } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const statusTone = item.status === "running" ? "warn" : item.status === "error" ? "danger" : "success";
  const statusLabel = item.status === "running" ? "执行中" : item.status === "error" ? "失败" : "完成";
  // A result that arrives before its `tool/call` (page boundary) has no tool
  // name yet; show a neutral label instead of an empty header (A14).
  const toolName = item.toolName.trim().length > 0 ? item.toolName : "工具调用";
  const args = item.argsText === undefined ? "" : clampText(item.argsText, MAX_DISPLAY_CHARS);
  const result = item.resultText === undefined ? "" : clampText(item.resultText, MAX_DISPLAY_CHARS);
  const showArgs = args.length > 0;
  const showResult = result.length > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`工具调用 ${toolName}，${statusLabel}，${expanded ? "点击折叠" : "点击展开参数和结果"}`}
      accessibilityState={{ expanded }}
      onPress={() => setExpanded((value) => !value)}
      style={[
        {
          alignSelf: "stretch",
          borderRadius: tokens.radius.md,
          paddingHorizontal: tokens.space.x3,
          paddingVertical: tokens.space.x2 + 2,
          gap: tokens.space.x2,
        },
        surfaceStyle(tokens, expanded ? "raised-sm" : "inset-sm"),
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
        <Text style={{ color: tokens.colors.textMuted, fontSize: tokens.font.size.sm }}>⚙</Text>
        <Text numberOfLines={1} style={monoTextStyle(tokens, "sm")}>
          {toolName}
        </Text>
        <View style={{ flex: 1 }} />
        <NeuBadge tone={statusTone}>{statusLabel}</NeuBadge>
        <Text style={{ color: tokens.colors.textMuted, fontSize: tokens.font.size.sm }}>{expanded ? "▾" : "▸"}</Text>
      </View>
      {item.truncated === true ? <NeuHintText tone="warn">工具输出过长，已截断显示</NeuHintText> : null}
      {expanded ? (
        <View style={{ gap: tokens.space.x2 }}>
          <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted, fontWeight: tokens.font.weightSemibold })}>
            参数
          </Text>
          <Text selectable style={monoTextStyle(tokens, "xs")}>
            {showArgs ? args : "（无参数）"}
          </Text>
          <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted, fontWeight: tokens.font.weightSemibold })}>
            结果
          </Text>
          <Text selectable style={monoTextStyle(tokens, "xs")}>
            {showResult ? result : item.status === "running" ? "（执行中，等待结果）" : "（无输出）"}
          </Text>
          {item.truncated === true ? <NeuHintText tone="warn">完整内容尚未提供，请稍后刷新查看。</NeuHintText> : null}
        </View>
      ) : showArgs ? (
        <Text numberOfLines={1} style={monoTextStyle(tokens, "xs")}>
          {args}
        </Text>
      ) : null}
    </Pressable>
  );
}
