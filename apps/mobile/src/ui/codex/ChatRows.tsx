import { Pressable, Text, View } from "react-native";

import type { ChatRowModel } from "../../chat/index.ts";
import type { ChatItem, ChatToolItem } from "../../contracts/chat.ts";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { text } from "./Primitives.tsx";
import { ToolCallGroup, ToolCallPill } from "./ToolCallViews.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

type Message = Extract<ChatItem, { kind: "assistant" | "user" }>;

function MessageTime({ time }: { time: number }) {
  const colors = useCodexColors();
  const date = new Date(time);
  if (time <= 0 || !Number.isFinite(date.getTime())) return null;
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return <Text style={text(metrics.font.micro, { color: colors.textTertiary, paddingHorizontal: 4 })}>{clock}</Text>;
}

function UserBubble({ item }: { item: Extract<Message, { kind: "user" }> }) {
  const colors = useCodexColors();
  return <View style={{ alignSelf: "flex-end", alignItems: "flex-end", maxWidth: "86%", gap: metrics.space.xs }}>
    {item.attachments?.map((attachment, index) => <Text key={index} selectable style={text(metrics.font.small, {
      color: colors.textSecondary, backgroundColor: colors.bgRow, borderRadius: 8, padding: metrics.space.sm,
    })}>{attachment.name}</Text>)}
    {(item.text.trim() || item.truncated) ? <View style={{ maxWidth: "100%", paddingHorizontal: metrics.space.lg,
      paddingVertical: metrics.space.md, borderRadius: 22, borderBottomRightRadius: 6, backgroundColor: colors.accentSoft,
      borderWidth: 1, borderColor: colors.border, gap: metrics.space.xs }}>
      {item.text.trim() ? <Text selectable style={text(metrics.font.body, {
        color: colors.text, lineHeight: Math.round(metrics.font.body * 1.45),
      })}>{item.text}</Text> : null}
      {item.truncated && <Text style={text(metrics.font.tiny, { color: colors.warn })}>内容过长 · 已截断</Text>}
    </View> : null}
    <MessageTime time={item.time} />
  </View>;
}

function AssistantBubble({ content, reasoning, time, truncated, streaming = false, onOpenReasoning }: {
  content: string;
  reasoning?: string | undefined;
  time?: number;
  truncated?: boolean | undefined;
  streaming?: boolean;
  onOpenReasoning?: (reasoning: string) => void;
}) {
  const colors = useCodexColors();
  const hasText = content.trim().length > 0;
  const hasReasoning = reasoning !== undefined && reasoning.trim().length > 0 && onOpenReasoning !== undefined;
  return <View style={{ alignSelf: "flex-start", width: "94%", gap: metrics.space.xs }}>
    <View style={{ paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.md, borderRadius: 18, borderBottomLeftRadius: 4,
      backgroundColor: colors.bg, borderWidth: 1, borderColor: streaming ? colors.borderStrong : colors.border, gap: metrics.space.sm }}>
      {hasReasoning && <Pressable accessibilityRole="button" accessibilityLabel="查看思考过程"
        onPress={() => onOpenReasoning(reasoning)} style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center",
          gap: metrics.space.sm, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs,
          backgroundColor: colors.bgElevated, borderRadius: 8, borderWidth: 1, borderColor: colors.border, opacity: pressed ? 0.7 : 1 })}>
        <Text style={text(metrics.font.small, { color: colors.text })}>🧠</Text>
        <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "500", flex: 1 })}>深度思考中 · 点击查看</Text>
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>▸</Text>
      </Pressable>}
      {hasText && <MarkdownBlock source={content} />}
      {streaming && !hasText && !hasReasoning && <Text style={text(metrics.font.body, { color: colors.textSecondary })}>正在组织回答…</Text>}
      {streaming && (hasText || !hasReasoning) && <Text importantForAccessibility="no" style={text(metrics.font.small, { color: colors.warn })}>▍</Text>}
      {truncated && <Text style={text(metrics.font.tiny, { color: colors.warn })}>内容过长 · 已截断</Text>}
    </View>
    {time !== undefined && <MessageTime time={time} />}
  </View>;
}

export function ChatRow({ row, expandedTools, onToggleTools, onOpenTool, onOpenReasoning, onOpenDeliverable }: {
  row: ChatRowModel;
  expandedTools: ReadonlySet<string>;
  onToggleTools: (items: readonly ChatToolItem[]) => void;
  onOpenTool: (item: ChatToolItem) => void;
  onOpenReasoning: (reasoning: string) => void;
  onOpenDeliverable?: (seq: number, index: number) => void;
}) {
  const colors = useCodexColors();
  if (row.kind === "streaming") return <AssistantBubble content={row.text} reasoning={row.reasoningText} streaming onOpenReasoning={onOpenReasoning} />;
  if (row.kind === "tool-group") return <ToolCallGroup items={row.items}
    expanded={row.items.some((item) => expandedTools.has(item.id))} onToggle={() => onToggleTools(row.items)} onOpen={onOpenTool} />;
  if (row.kind === "pending") return null;

  const { item } = row;
  if (item.kind === "user") return <UserBubble item={item} />;
  if (item.kind === "assistant") return <AssistantBubble content={item.text} time={item.time} truncated={item.truncated} />;
  if (item.kind === "tool") return <ToolCallPill item={item} onOpen={onOpenTool} />;
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  if (item.kind === "notice") return <Text style={muted}>{item.text}</Text>;
  if (item.kind === "command") return <Text style={muted}>指令 · {item.name}</Text>;
  if (item.kind === "unknown") return <Text style={muted}>未识别事件 · {item.eventType}</Text>;
  return <View style={{ gap: 2 }}>
    {item.files.map((file) => <Pressable key={`${file.seq}:${file.index}`} accessibilityRole="button"
      accessibilityLabel={`打开交付物 ${file.name}`} onPress={() => onOpenDeliverable?.(file.seq, file.index)}>
      <Text style={muted}>交付物 · {file.name}</Text>
    </Pressable>)}
  </View>;
}
