/** Collapsible compact bar surfacing session `todos` and `goal` projections above the chat timeline. */
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import type { GoalProgressView, TodoItemView } from "../../contracts/chat.ts";
import { ChevronDownIcon } from "./icons.tsx";
import { ActionButton, Badge, text } from "./Primitives.tsx";
import { summarizeSessionProgress } from "./session-progress.ts";
import { metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors, useCodexFonts } from "./tokens.ts";

export function SessionProgressStrip({
  todos,
  goal,
  onOpenActivity,
}: {
  todos?: readonly TodoItemView[] | null | undefined;
  goal?: GoalProgressView | null | undefined;
  onOpenActivity?: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);

  const summary = summarizeSessionProgress(todos, goal);
  if (summary === null) return null;

  const badgeLabel = summary.todoTotal > 0
    ? `任务 ${summary.todoCompleted}/${summary.todoTotal}`
    : summary.goalPhaseLabel ?? "目标";
  const badgeTone = summary.todoTotal > 0
    ? (summary.allTodosDone ? "success" : "idle")
    : summary.goalTone;
  const todoItems = Array.isArray(todos) ? todos.filter((item) => item.content.trim().length > 0) : [];

  return (
    <View
      style={{
        marginHorizontal: SECTION_CARD_INSET,
        marginTop: SECTION_CARD_GAP,
        backgroundColor: colors.bgSection,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.border,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${badgeLabel}，${summary.headline}，${expanded ? "收起详情" : "展开详情"}`}
        onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => ({
          minHeight: 44,
          paddingHorizontal: metrics.space.md,
          paddingVertical: metrics.space.xs,
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.sm,
          backgroundColor: pressed ? colors.bgRow : "transparent",
        })}
      >
        <Badge label={badgeLabel} tone={badgeTone} />
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "500", flex: 1 })}>
          {summary.headline}
        </Text>
        {summary.todoTotal > 0 ? (
          <View style={{ width: 42, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, overflow: "hidden" }}>
            <View
              style={{
                width: `${summary.todoPercent}%`,
                height: "100%",
                backgroundColor: summary.allTodosDone ? colors.online : colors.accent,
              }}
            />
          </View>
        ) : null}
        <View style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}>
          <ChevronDownIcon size={12} color={colors.textSecondary} />
        </View>
      </Pressable>
      {expanded ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.hairline,
            paddingHorizontal: metrics.space.md,
            paddingVertical: metrics.space.sm,
            gap: metrics.space.sm,
          }}
        >
          <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }} contentContainerStyle={{ gap: metrics.space.sm }}>
            {summary.goalObjective || summary.goalPhaseLabel ? (
              <View style={{ gap: metrics.space.xs }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap", flex: 1 }}>
                    {summary.goalPhaseLabel ? <Badge label={`目标 · ${summary.goalPhaseLabel}`} tone={summary.goalTone} /> : null}
                    {summary.goalRoundsLabel ? (
                      <Text style={text(fonts.micro, { color: colors.textTertiary })}>{summary.goalRoundsLabel}</Text>
                    ) : null}
                  </View>
                  {onOpenActivity ? (
                    <ActionButton label="管理目标" size="sm" onPress={onOpenActivity} />
                  ) : null}
                </View>
                {summary.goalObjective ? (
                  <Text style={text(fonts.small, { color: colors.text, lineHeight: Math.round(fonts.small * 1.45) })}>
                    {summary.goalObjective}
                  </Text>
                ) : null}
                {summary.goalBlockedMessage ? (
                  <Text style={text(fonts.tiny, { color: colors.warn, lineHeight: Math.round(fonts.tiny * 1.4) })}>
                    {summary.goalBlockedMessage}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {todoItems.length > 0 ? (
              <View style={{ gap: metrics.space.xs }}>
                {todoItems.map((item, index) => {
                  const done = item.status === "completed";
                  const running = item.status === "in_progress";
                  const marker = done ? "✓" : running ? "●" : "○";
                  const markerColor = done ? colors.online : running ? colors.accent : colors.textTertiary;
                  return (
                    <View key={`${index}:${item.content}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: metrics.space.sm }}>
                      <Text style={text(fonts.small, { color: markerColor, weight: "600", width: 14, textAlign: "center" })}>
                        {marker}
                      </Text>
                      <Text
                        style={text(fonts.small, {
                          color: done ? colors.textTertiary : colors.text,
                          weight: running ? "600" : "400",
                          lineHeight: Math.round(fonts.small * 1.4),
                          flex: 1,
                        })}
                      >
                        {item.content}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}
