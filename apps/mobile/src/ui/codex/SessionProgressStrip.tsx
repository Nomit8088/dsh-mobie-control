import { Text, View } from "react-native";

import type { TodoItemView } from "../../contracts/chat.ts";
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
    <Card style={{ padding: 0, gap: 0 }}>
      {items.map((item, index) => {
        const done = item.status === "completed";
        const running = item.status === "in_progress";
        return <View key={`${index}:${item.content}`} style={{ flexDirection: "row", alignItems: "center", minHeight: 44,
          paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs, gap: metrics.space.sm,
          borderTopWidth: index > 0 ? 1 : 0, borderTopColor: colors.hairline }}>
          <Text style={text(fonts.small, { flex: 1, minWidth: 0, color: colors.text, weight: running ? "600" : "400" })}>{item.content}</Text>
          <Badge label={done ? "已完成" : running ? "进行中" : item.status === "pending" ? "待处理" : "状态未知"}
            tone={done ? "success" : running ? "running" : "idle"} />
        </View>;
      })}
    </Card>
  </View>;
}
