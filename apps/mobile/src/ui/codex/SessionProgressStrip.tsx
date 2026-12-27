import { useLayoutEffect, useState } from "react";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { Animated, Text, View } from "react-native";

import type { TodoItemView } from "../../contracts/chat.ts";
import { ClockIcon, QuestionCircleIcon, SuccessIcon, SyncIcon } from "./icons.tsx";
import { Badge, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function SessionProgressStrip({ todos: items }: { todos: readonly TodoItemView[] }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (items.length === 0) return null;
  const completed = items.filter((item) => item.status === "completed").length;
  return <View style={{ gap: metrics.space.xs }}>
    <Text accessibilityRole="header" style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
      {`待办 · ${completed}/${items.length} 已完成`}
    </Text>
    <TodoMeter completed={completed} total={items.length} />
    <Card style={{ padding: 0, gap: 0 }}>
      {items.map((item, index) => {
        const done = item.status === "completed";
        const running = item.status === "in_progress";
        const Icon = done ? SuccessIcon : running ? SyncIcon : item.status === "pending" ? ClockIcon : QuestionCircleIcon;
        return <View key={`${index}:${item.content}`} style={{ flexDirection: "row", alignItems: "center", minHeight: 44,
          paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs, gap: metrics.space.sm,
          borderTopWidth: index > 0 ? 1 : 0, borderTopColor: colors.hairline }}>
          <Icon size={16} color={done ? colors.v2Green : running ? colors.replyActionInk : colors.textSecondary} />
          <Text style={text(fonts.small, { flex: 1, minWidth: 0, color: colors.text, weight: running ? "600" : "400" })}>{item.content}</Text>
          <Badge label={done ? "已完成" : running ? "进行中" : item.status === "pending" ? "待处理" : "状态未知"}
            tone={done ? "success" : running ? "running" : "idle"} />
        </View>;
      })}
    </Card>
  </View>;
}

export function TodoMeter({ completed, total }: { completed: number; total: number }) {
  const colors = useCodexColors();
  const { reduceMotion } = useTheme();
  const fraction = total > 0 ? completed / total : 0;
  const [value] = useState(() => new Animated.Value(fraction));
  useLayoutEffect(() => {
    if (reduceMotion) { value.setValue(fraction); return; }
    const motion = Animated.timing(value, { toValue: fraction, duration: 180, useNativeDriver: false, isInteraction: false });
    motion.start();
    return () => motion.stop();
  }, [fraction, reduceMotion, value]);
  if (!total) return null;
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="待办完成进度" accessibilityValue={{ min: 0, max: total, now: completed }}
    style={{ height: 3, borderRadius: 2, overflow: "hidden", backgroundColor: colors.hairline }}>
    <Animated.View style={{ height: 3, backgroundColor: completed === total ? colors.online : colors.accent,
      width: value.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }} />
  </View>;
}
