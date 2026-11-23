import { Pressable, Text, View } from "react-native";

import { messageDate, type TranscriptRow } from "../../chat/transcript.ts";
import type { ChatItem, ChatToolItem } from "../../contracts/chat.ts";
import { SessionAvatar } from "../brand/SessionAvatar.tsx";
import { ChevronRightIcon, FileIcon } from "./icons.tsx";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { text } from "./Primitives.tsx";
import { ToolCallGroup } from "./ToolCallViews.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

type Message = Extract<ChatItem, { kind: "assistant" | "user" }>;

function MessageTime({ time }: { time: number }) {
  const colors = useCodexColors();
  const date = messageDate(time);
  if (!date) return null;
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

function AssistantBubble({ content, reasoning, time, truncated, streaming = false, linksEnabled = true, onOpenReasoning }: {
  content: string;
  reasoning?: string | undefined;
  time?: number;
  truncated?: boolean | undefined;
  streaming?: boolean;
  linksEnabled?: boolean;
  onOpenReasoning?: (reasoning: string) => void;
}) {
  const colors = useCodexColors();
  const hasText = content.trim().length > 0;
  const hasReasoning = reasoning !== undefined && reasoning.trim().length > 0 && onOpenReasoning !== undefined;
  return <View style={{ alignSelf: "flex-start", width: "94%", gap: metrics.space.xs }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
      <SessionAvatar status="history" variant="reply" />
      <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "600", flexShrink: 1 })}>DeepSeek Harness</Text>
    </View>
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
      {hasText && <MarkdownBlock source={content} linksEnabled={linksEnabled} />}
      {streaming && !hasText && !hasReasoning && <Text style={text(metrics.font.body, { color: colors.textSecondary })}>正在组织回答…</Text>}
      {streaming && (hasText || !hasReasoning) && <Text importantForAccessibility="no" style={text(metrics.font.small, { color: colors.warn })}>▍</Text>}
      {truncated && <Text style={text(metrics.font.tiny, { color: colors.warn })}>内容过长 · 已截断</Text>}
    </View>
    {time !== undefined && <MessageTime time={time} />}
  </View>;
}

export function ChatMessageRow({ item, linksEnabled = true }: { item: Message; linksEnabled?: boolean }) {
  return item.kind === "user" ? <UserBubble item={item} />
    : <AssistantBubble content={item.text} time={item.time} truncated={item.truncated} linksEnabled={linksEnabled} />;
}

export function ChatRow({ row, expandedTools, onToggleTools, onOpenTool, onOpenReasoning, onOpenDeliverable }: {
  row: TranscriptRow;
  expandedTools: ReadonlySet<string>;
  onToggleTools: (items: readonly ChatToolItem[]) => void;
  onOpenTool: (item: ChatToolItem) => void;
  onOpenReasoning: (reasoning: string) => void;
  onOpenDeliverable?: (seq: number, index: number) => void;
}) {
  const colors = useCodexColors();
  if (row.kind === "streaming") return <AssistantBubble content={row.text} reasoning={row.reasoningText} streaming onOpenReasoning={onOpenReasoning} />;
  if (row.kind === "date") {
    const line = { flex: 1, height: 1, backgroundColor: colors.hairline };
    return <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.xs }}>
      <View style={line} />
      <Text accessibilityRole="header" style={text(metrics.font.tiny, { color: colors.textSecondary })}>{row.label}</Text>
      <View style={line} />
    </View>;
  }
  if (row.kind === "pending") return null;
  const tools = (items: readonly ChatToolItem[]) => <ToolCallGroup items={items}
    expanded={items.some((item) => expandedTools.has(item.id))} onToggle={() => onToggleTools(items)} onOpen={onOpenTool} />;
  if (row.kind === "tool-group") return tools(row.items);

  const { item } = row;
  if (item.kind === "user" || item.kind === "assistant") return <ChatMessageRow item={item} />;
  if (item.kind === "tool") return tools([item]);
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  if (item.kind === "notice") {
    if (item.compaction !== undefined) {
      const count = item.compaction.recordCount;
      const label = count === undefined ? "上下文已压缩" : `上下文已压缩 · ${count} 条记录`;
      return <View style={{ alignSelf: "stretch", gap: metrics.space.xs, padding: metrics.space.md,
        borderRadius: metrics.radius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgElevated }}>
        <Text style={text(metrics.font.tiny, { color: colors.textSecondary, weight: "600" })}>{label}</Text>
        <MarkdownBlock source={item.text} />
        {item.truncated && <Text style={text(metrics.font.tiny, { color: colors.warn })}>内容过长 · 已截断</Text>}
      </View>;
    }
    return <Text style={muted}>{item.text}</Text>;
  }
  if (item.kind === "command") return <View style={{ alignSelf: "flex-start", maxWidth: "94%", padding: metrics.space.md,
    gap: metrics.space.xs, borderWidth: 1, borderRadius: metrics.radius.card, borderColor: colors.border, backgroundColor: colors.bgElevated }}>
    <Text style={text(metrics.font.small, { color: item.status === "error" ? colors.danger : colors.text, weight: "500" })}>
      {`/${item.name} · ${item.status === "running" ? "执行中" : item.status === "success" ? "已执行" : "执行失败"}`}
    </Text>
    {item.text && <Text selectable style={muted}>{item.text}</Text>}
    <MessageTime time={item.time} />
  </View>;
  if (item.kind === "unknown") return <Text style={muted}>未识别事件 · {item.eventType}</Text>;
  return <View style={{ gap: metrics.space.xs }}>
    {item.files.map((file) => <Pressable key={`${file.seq}:${file.index}`} accessibilityRole={onOpenDeliverable ? "button" : undefined}
      accessibilityLabel={`${onOpenDeliverable ? "打开交付文件" : "交付文件"} ${file.name}`}
      disabled={!onOpenDeliverable} onPress={() => onOpenDeliverable?.(file.seq, file.index)}
      style={({ pressed }) => ({ minHeight: 48, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
        paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, borderWidth: 1, borderRadius: metrics.radius.card,
        borderColor: colors.border, backgroundColor: pressed ? colors.bgRow : colors.bgElevated })}>
      <FileIcon color={colors.textSecondary} />
      <Text numberOfLines={2} style={text(metrics.font.small, { flex: 1, color: colors.text, weight: "500" })}>{file.name}</Text>
      {onOpenDeliverable && <ChevronRightIcon color={colors.textSecondary} />}
    </Pressable>)}
  </View>;
}
