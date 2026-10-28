/** Read-only task progress from the host's todos projection. */
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import type { GoalProgressView, TodoItemView } from "../../contracts/chat.ts";
import { ChevronDownIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "./tokens.ts";

export function SessionProgressCard({ todos, goal }: {
  todos: readonly TodoItemView[] | null;
  goal: GoalProgressView | null;
}) {
  const colors = useCodexColors();
  const [expanded, setExpanded] = useState(true);
  const items = todos ?? [];
  if (items.length === 0 && goal === null) return null;

  const done = items.filter((item) => item.status === "completed").length;
  const active = items.filter((item) => item.status === "in_progress").length;
  const pending = items.filter((item) => item.status === "pending").length;
  const unknown = items.length - done - active - pending;
  const summary = [
    done > 0 ? `${String(done)} 已完成` : "",
    active > 0 ? `${String(active)} 进行中` : "",
    pending > 0 ? `${String(pending)} 待处理` : "",
    unknown > 0 ? `${String(unknown)} 状态未知` : "",
  ].filter(Boolean).join(" · ");
  const title = items.length > 0 ? "任务" : "目标";

  return (
    <View style={{
      marginHorizontal: SECTION_CARD_INSET,
      marginTop: SECTION_CARD_GAP,
      borderRadius: metrics.radius.card,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.bgSection,
      overflow: "hidden",
    }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}${summary ? `，${summary}` : ""}，${expanded ? "收起" : "展开"}`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => ({
          minHeight: 44,
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.sm,
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.sm,
          backgroundColor: pressed ? colors.bgRow : "transparent",
        })}
      >
        <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: 16, gap: 4 }}>
          {[0, 1].map((index) => (
            <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <View style={{ width: 4, height: 4, borderRadius: 2, borderWidth: 1, borderColor: colors.textTertiary }} />
              <View style={{ width: 8, height: 1, borderRadius: 1, backgroundColor: colors.textTertiary }} />
            </View>
          ))}
        </View>
        <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>{title}</Text>
        <Text style={text(metrics.font.small, { color: colors.textTertiary, flex: 1, lineHeight: 19 })}>{summary}</Text>
        <View style={{ transform: [{ rotate: expanded ? "0deg" : "-90deg" }] }}>
          <ChevronDownIcon size={10} color={colors.textTertiary} />
        </View>
      </Pressable>
      {expanded ? (
        <ScrollView
          style={{ maxHeight: 240 }}
          contentContainerStyle={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.md, gap: metrics.space.sm }}
          nestedScrollEnabled
          showsVerticalScrollIndicator
        >
          {goal?.objective !== undefined || items.length === 0 ? (
            <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>
              {goal?.objective ?? "目标进行中"}
            </Text>
          ) : null}
          {items.map((item, index) => {
            const completed = item.status === "completed";
            const running = item.status === "in_progress";
            const label = completed ? "已完成" : running ? "进行中" : item.status === "pending" ? "待处理" : "状态未知";
            return (
              <View key={String(index)} accessible accessibilityRole="text" accessibilityLabel={`${label}：${item.content}`}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: metrics.space.md }}>
                <View accessible={false} importantForAccessibility="no" style={{
                  width: 6, height: 6, marginTop: 7, marginHorizontal: 5, borderRadius: 3,
                  backgroundColor: completed ? colors.online : running ? colors.warn : "transparent",
                  borderWidth: completed || running ? 0 : 1,
                  borderColor: colors.textTertiary,
                }} />
                <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21, flex: 1, minWidth: 0 })}>
                  {item.content}
                </Text>
              </View>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}
