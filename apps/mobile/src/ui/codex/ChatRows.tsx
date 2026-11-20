import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import type { ChatItem, ChatToolItem } from "../../contracts/chat.ts";
import type { ChatRowModel } from "../../chat/index.ts";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** Oldest-first transcript rows. Callers reverse `buildChatRows` (newest-first). */
export function ChatRows({ rows, onOpenDeliverable, renderPending }: {
  rows: readonly ChatRowModel[];
  onOpenDeliverable?: (seq: number, index: number) => void;
  renderPending?: (pendingId: string) => ReactNode;
}) {
  const colors = useCodexColors();
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  return <View style={{ gap: metrics.space.sm }}>
    {rows.map((row) => {
      if (row.kind === "streaming") {
        return <View key={row.key} style={{ gap: metrics.space.xs }}>
          <Text style={muted}>助手 · 生成中</Text>
          {row.reasoningText ? <Text style={muted}>{row.reasoningText}</Text> : null}
          {row.text ? <MarkdownBlock source={row.text} /> : null}
        </View>;
      }
      if (row.kind === "tool-group") {
        return <View key={row.key} style={{ gap: metrics.space.xs }}>
          {row.items.map((item) => <ToolLine key={item.id} item={item} />)}
        </View>;
      }
      if (row.kind === "pending") return <View key={row.key}>{renderPending?.(row.card.pendingId) ?? null}</View>;
      return <ItemLine key={row.key} item={row.item} mutedColor={colors.textSecondary} onOpenDeliverable={onOpenDeliverable} />;
    })}
  </View>;
}

function ToolLine({ item }: { item: ChatToolItem }) {
  const colors = useCodexColors();
  const status = item.status === "running" ? "进行中" : item.status === "error" ? "失败" : "完成";
  return <View style={{ gap: 2 }}>
    <Text style={text(metrics.font.small, { color: colors.textSecondary })}>工具 · {item.toolName} · {status}</Text>
    {item.resultText ? <Text selectable style={text(metrics.font.small, { color: colors.text })}>{item.resultText}</Text> : null}
  </View>;
}

function ItemLine({ item, mutedColor, onOpenDeliverable }: {
  item: ChatItem;
  mutedColor: string;
  onOpenDeliverable?: (seq: number, index: number) => void;
}) {
  const muted = text(metrics.font.small, { color: mutedColor });
  if (item.kind === "user" || item.kind === "assistant") {
    return <View style={{ gap: metrics.space.xs }}>
      <Text style={muted}>{item.kind === "user" ? "你" : "助手"}{item.truncated ? " · 已截断" : ""}</Text>
      {item.text ? <MarkdownBlock source={item.text} /> : null}
    </View>;
  }
  if (item.kind === "tool") return <ToolLine item={item} />;
  if (item.kind === "notice") return <Text style={muted}>{item.text}</Text>;
  if (item.kind === "command") return <Text style={muted}>指令 · {item.name}</Text>;
  if (item.kind === "unknown") return <Text style={muted}>未识别事件 · {item.eventType}</Text>;
  return <View style={{ gap: 2 }}>
    {item.files.map((file) => <Pressable key={`${file.seq}:${file.index}`} accessibilityRole="button"
      accessibilityLabel={`打开交付物 ${file.name}`}
      onPress={() => onOpenDeliverable?.(file.seq, file.index)}>
      <Text style={muted}>交付物 · {file.name}</Text>
    </Pressable>)}
  </View>;
}
