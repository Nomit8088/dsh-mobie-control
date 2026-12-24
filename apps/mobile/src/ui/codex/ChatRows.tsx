import { measurePreviewSource } from "./preview-origin.ts";
import { ChatReveal } from "./ChatEffects.tsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, Text, View } from "react-native";
import { isDurableAttachmentId } from "@dsh-mobile/protocol";

import { decodeQuotes } from "../../chat/quote-cards.ts";
import { QuoteCards } from "./QuoteCards.tsx";
import { ParagraphActions } from "./ParagraphActions.tsx";
import { messageDate, type TranscriptRow, type TurnForkPoint } from "../../chat/transcript.ts";
import type { MessageRunEdges } from "../../chat/message-runs.ts";
import type { ChatAttachmentView, ChatItem, ChatToolItem } from "../../contracts/chat.ts";
import { SessionAvatar } from "../brand/SessionAvatar.tsx";
import { resolveAssistantDisplayName } from "../../theme/appearance-identity.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { CardIconTile, FileTypeBadge } from "./FileTypeBadge.tsx";
import { ChevronRightIcon, CopyIcon, FileIcon, ForkIcon, GalleryIcon, SlashIcon, ThinkIcon } from "./icons.tsx";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { PulseView, RotatingChevron } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { formatByteSize } from "./session-progress.ts";
import { ToolCallGroup } from "./ToolCallViews.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

type Message = Extract<ChatItem, { kind: "assistant" | "user" }>;
type QuoteText = (text: string, kind: Message["kind"]) => void;

export function MessageTime({ time }: { time: number }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const date = messageDate(time);
  if (!date) return null;
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return <Text style={text(fonts.micro, { color: colors.textTertiary, paddingHorizontal: 4 })}>{clock}</Text>;
}

function QuoteBubbleIcon() {
  const { textSecondary: ink } = useCodexColors();
  return <View style={{ width: 19, height: 19, alignItems: "center", paddingTop: 1 }}>
    <View style={{ width: 16, height: 13, borderRadius: 3, borderWidth: 1.4, borderColor: ink, alignItems: "center", justifyContent: "center" }}>
      <Text allowFontScaling={false} style={text(12, { color: ink, lineHeight: 10, weight: "700", includeFontPadding: false })}>“</Text>
    </View>
    <View style={{ position: "absolute", left: 4, top: 12, width: 5, height: 5,
      borderLeftWidth: 1.4, borderBottomWidth: 1.4, borderColor: ink, transform: [{ skewY: "-35deg" }] }} />
  </View>;
}

export function BubbleAction({ kind, accessibilityLabel, onPress }: {
  kind: "copy" | "quote" | "fork";
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}
    style={({ pressed }) => ({ width: 44, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 8,
      backgroundColor: pressed ? colors.bgRow : "transparent" })}>
    <View importantForAccessibility="no-hide-descendants">
      {kind === "copy" && <CopyIcon size={17} />}
      {kind === "fork" && <ForkIcon size={17} />}
      {kind === "quote" && <QuoteBubbleIcon />}
    </View>
  </Pressable>;
}

function UserBubble({ item, onCopyText, onQuoteMessage, onQuoteText, onOpenImageAttachment, truncationLabel }: {
  item: Extract<Message, { kind: "user" }>;
  onQuoteText?: QuoteText | undefined;
  onCopyText?: ((value: string) => void) | undefined;
  onQuoteMessage?: ((item: ChatItem) => void) | undefined;
  onOpenImageAttachment?: ((attachment: ChatAttachmentView) => void) | undefined;
  truncationLabel?: string | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { text: body, quotes } = decodeQuotes(item.text);
  const canCopy = Boolean(body.trim() && onCopyText);
  const canQuote = Boolean(body.trim() && onQuoteMessage);
  return <View style={{ alignSelf: "flex-end", alignItems: "flex-end", maxWidth: "86%", gap: metrics.space.xs }}>
    {item.attachments?.map((attachment, index) => {
      const canPreview = attachment.kind === "image" && isDurableAttachmentId(attachment.attachmentId) && onOpenImageAttachment !== undefined;
      const meta = [
        attachment.width && attachment.height ? `${attachment.width}×${attachment.height}` : "",
        attachment.bytes ? formatByteSize(attachment.bytes) : "",
      ].filter(Boolean).join(" · ");
      if (canPreview) {
        return <Pressable
          key={`${attachment.attachmentId ?? "img"}:${index}`}
          accessibilityRole="button"
          accessibilityLabel={`预览图片 ${attachment.name}${meta ? `，${meta}` : ""}`}
          onPressIn={measurePreviewSource} onPress={() => onOpenImageAttachment(attachment)}
          style={({ pressed }) => ({
            minHeight: 44,
            maxWidth: "100%",
            flexDirection: "row",
            alignItems: "center",
            gap: metrics.space.sm,
            paddingHorizontal: metrics.space.md,
            paddingVertical: metrics.space.sm,
            borderRadius: metrics.radius.card,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.bgPill : colors.bgRow,
          })}
        >
          <GalleryIcon size={16} color={colors.text} />
          <View style={{ flexShrink: 1, gap: 2 }}>
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "500" })}>{attachment.name}</Text>
            <Text style={text(fonts.micro, { color: colors.textSecondary })}>{meta ? `${meta} · 点击预览` : "点击预览"}</Text>
          </View>
          <ChevronRightIcon size={12} color={colors.textSecondary} />
        </Pressable>;
      }
      return <View
        key={`${attachment.attachmentId ?? "att"}:${index}`}
        style={{
          maxWidth: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.sm,
          paddingHorizontal: metrics.space.md,
          paddingVertical: metrics.space.sm,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.hairline,
          backgroundColor: colors.bgRow,
        }}
      >
        {attachment.kind === "image" ? <GalleryIcon size={15} color={colors.textSecondary} /> : <FileIcon size={15} color={colors.textSecondary} />}
        <View style={{ flexShrink: 1, gap: 2 }}>
          <Text numberOfLines={1} selectable style={text(fonts.small, { color: colors.textSecondary })}>{attachment.name}</Text>
          {meta ? <Text style={text(fonts.micro, { color: colors.textTertiary })}>{meta}</Text> : null}
        </View>
      </View>;
    })}
    {(body.trim() || quotes.length || item.truncated) ? <View style={{ maxWidth: "100%", paddingHorizontal: metrics.space.lg,
      paddingVertical: metrics.space.md, borderRadius: 22, borderBottomRightRadius: 6, backgroundColor: colors.accentSoft,
      gap: metrics.space.xs }}>
      {quotes.length > 0 && <QuoteCards quotes={quotes} />}
      {body.trim() ? <ParagraphActions plain text={body} onCopy={onCopyText} onQuote={onQuoteText && (value => onQuoteText(value, "user"))}>
        <Text selectable={!onCopyText && !onQuoteText} style={text(fonts.body, {
        color: colors.text, lineHeight: Math.round(fonts.body * 1.45),
      })}>{body}</Text></ParagraphActions> : null}
      {item.truncated && <Text style={text(fonts.tiny, { color: colors.warn })}>{truncationLabel ?? "内容过长 · 已截断"}</Text>}
    </View> : null}
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs }}>
      {canQuote && <BubbleAction kind="quote" accessibilityLabel="引用此消息" onPress={() => onQuoteMessage?.({ ...item, text: body })} />}
      {canCopy && <BubbleAction kind="copy" accessibilityLabel="复制此消息" onPress={() => onCopyText?.(body)} />}
      <MessageTime time={item.time} />
    </View>
  </View>;
}

function AssistantBubble({ content, reasoning, time, truncated, truncationLabel, streaming = false, linksEnabled = true, onOpenReasoning, onCopyText, onQuote, onFork,
  assistantIdentity, runEdges = SOLO_RUN, onQuoteText, fullAnswer }: {
  content: string;
  onQuoteText?: QuoteText | undefined;
  fullAnswer?: string | undefined;
  reasoning?: string | undefined;
  time?: number;
  truncated?: boolean | undefined;
  truncationLabel?: string | undefined;
  streaming?: boolean;
  linksEnabled?: boolean;
  onOpenReasoning?: (reasoning: string) => void;
  onCopyText?: ((value: string) => void) | undefined;
  onQuote?: (() => void) | undefined;
  onFork?: (() => void) | undefined;
  assistantIdentity?: { name: string; avatar: ReactNode } | undefined;
  runEdges?: MessageRunEdges;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { settings } = useTheme();
  const hasText = content.trim().length > 0;
  const hasReasoning = reasoning !== undefined && reasoning.trim().length > 0 && onOpenReasoning !== undefined;
  const canCopy = !streaming && hasText && onCopyText !== undefined;
  const canQuote = !streaming && hasText && onQuote !== undefined;
  const canFork = !streaming && hasText && onFork !== undefined;
  const hasActions = canCopy || canQuote || canFork;
  const showActions = (time !== undefined || hasActions) && (runEdges.last || !!fullAnswer || canFork);
  // The framed card separates replies from user bubbles and keeps long Markdown answers readable.
  const body = <View style={{ paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.md, borderRadius: 18, borderBottomLeftRadius: 4,
    backgroundColor: colors.bg, borderWidth: 1, borderColor: streaming ? colors.borderStrong : colors.border, gap: metrics.space.sm }}>
    {hasReasoning && <Pressable accessibilityRole="button" accessibilityLabel="查看思考过程"
      onPress={() => onOpenReasoning(reasoning)} style={({ pressed }) => ({ minHeight: 44, alignSelf: "flex-start", flexDirection: "row", alignItems: "center",
        gap: metrics.space.sm, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs,
        backgroundColor: colors.bgRow, borderRadius: 22, opacity: pressed ? 0.7 : 1 })}>
      <ThinkIcon size={15} color={colors.textSecondary} />
      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "500" })}>
        {streaming && !hasText ? "深度思考中 · 点击查看" : "深度思考 · 点击查看"}
      </Text>
      <ChevronRightIcon size={11} color={colors.textTertiary} />
    </Pressable>}
    {(hasText || (streaming && !hasReasoning)) && <ChatReveal signal={streaming ? hasText : undefined}>
    {hasText && <ParagraphActions text={content} onCopy={onCopyText} onQuote={onQuoteText && (value => onQuoteText(value, "assistant"))}>
      <MarkdownBlock source={content} linksEnabled={linksEnabled} onCopyCode={onCopyText} selectable={!onCopyText && !onQuoteText} />
    </ParagraphActions>}
    {streaming && !hasText && !hasReasoning && <Text style={text(fonts.body, { color: colors.textSecondary })}>正在组织回答…</Text>}
    </ChatReveal>}
    {streaming && (hasText || !hasReasoning) && (
      <PulseView active={streaming} minOpacity={0.2} duration={650} style={{ alignSelf: "flex-start" }}>
        <Text importantForAccessibility="no" style={text(fonts.small, { color: colors.warn })}>▍</Text>
      </PulseView>
    )}
    {truncated && <Text style={text(fonts.tiny, { color: colors.warn })}>{truncationLabel ?? "内容过长 · 已截断"}</Text>}
  </View>;
  return <View style={{ alignSelf: "flex-start", width: "100%", gap: metrics.space.xs, marginTop: runEdges.first ? 0 : -metrics.space.xs }}>
    {runEdges.first && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
      {assistantIdentity?.avatar ?? <SessionAvatar status="history" variant="reply" />}
      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600", flexShrink: 1 })}>
        {assistantIdentity?.name ?? resolveAssistantDisplayName(settings.assistantName)}
      </Text>
    </View>}
    {body}
    {showActions && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 2 }}>
      {canCopy && <BubbleAction kind="copy" accessibilityLabel={fullAnswer ? "复制本轮完整回答" : "复制助手回复"} onPress={() => onCopyText(fullAnswer ?? content)} />}
      {canQuote && <BubbleAction kind="quote" accessibilityLabel="引用助手回复" onPress={onQuote} />}
      {canFork && <BubbleAction kind="fork" accessibilityLabel="从此轮分叉" onPress={onFork} />}
      {time !== undefined && <MessageTime time={time} />}
    </View>}
  </View>;
}

const SOLO_RUN: MessageRunEdges = { first: true, last: true };

export function ChatMessageRow({ item, linksEnabled = true, onCopyText, onQuoteMessage, onQuoteText, fullAnswer, onOpenImageAttachment, onFork, assistantIdentity, runEdges, truncationLabel }: {
  item: Message;
  onQuoteText?: QuoteText | undefined;
  fullAnswer?: string | undefined;
  linksEnabled?: boolean;
  onCopyText?: ((value: string) => void) | undefined;
  onQuoteMessage?: ((item: ChatItem) => void) | undefined;
  onOpenImageAttachment?: ((attachment: ChatAttachmentView) => void) | undefined;
  onFork?: (() => void) | undefined;
  assistantIdentity?: { name: string; avatar: ReactNode } | undefined;
  /** Position inside a run of assistant replies; omitted rows render standalone. */
  runEdges?: MessageRunEdges | undefined;
  truncationLabel?: string | undefined;
}) {
  return item.kind === "user"
    ? <UserBubble item={item} onCopyText={onCopyText} onQuoteMessage={onQuoteMessage} onQuoteText={onQuoteText} onOpenImageAttachment={onOpenImageAttachment} truncationLabel={truncationLabel} />
    : <AssistantBubble content={item.text} time={item.time} truncated={item.truncated} truncationLabel={truncationLabel} linksEnabled={linksEnabled}
        onCopyText={onCopyText} onFork={onFork} assistantIdentity={assistantIdentity} runEdges={runEdges}
        onQuoteText={onQuoteText} fullAnswer={fullAnswer} onQuote={onQuoteMessage ? () => onQuoteMessage(item) : undefined} />;
}

function CompactionIcon() {
  const colors = useCodexColors();
  return <View importantForAccessibility="no-hide-descendants" style={{ width: 18, height: 19, flexShrink: 0 }}>
    {[8, 5].map((top) => <View key={top} style={{ position: "absolute", left: 4, top, width: 10, height: 10,
      borderRightWidth: 1.3, borderBottomWidth: 1.3, borderColor: colors.textSecondary,
      transform: [{ scaleY: 0.65 }, { rotate: "45deg" }] }} />)}
    <View style={{ position: "absolute", left: 4, top: 2, width: 10, height: 10, borderWidth: 1.3,
      borderColor: colors.textSecondary, transform: [{ scaleY: 0.65 }, { rotate: "45deg" }] }} />
  </View>;
}

const COMPACTING_LABEL = "正在压缩…";

function CompactingText() {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduceMotion) return;
    const sweep = Animated.loop(Animated.timing(progress, {
      toValue: 1, duration: 2_000, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    sweep.start();
    return () => sweep.stop();
  }, [progress, reduceMotion]);

  const baseStyle = text(fonts.small, { color: colors.textSecondary });
  if (reduceMotion) return <Text style={baseStyle}>{COMPACTING_LABEL}</Text>;
  return <View importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row" }}>
    {Array.from(COMPACTING_LABEL, (character, index) => {
      const center = (index + 1.5) / (COMPACTING_LABEL.length + 2);
      const opacity = progress.interpolate({ inputRange: [0, center - 0.15, center, center + 0.15, 1], outputRange: [0, 0, 1, 0, 0] });
      return <View key={index}>
        <Text style={baseStyle}>{character}</Text>
        <Animated.Text style={[baseStyle, { position: "absolute", left: 0, top: 0, color: colors.text, opacity }]}>{character}</Animated.Text>
      </View>;
    })}
  </View>;
}

export function CompactionStatusRow({ status, detail }: {
  status: "working" | "unknown" | "failed" | "success";
  detail?: string | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const label = status === "working" ? COMPACTING_LABEL : status === "unknown" ? "等待主机确认压缩结果"
    : status === "failed" ? "压缩失败" : "已执行";
  return <View accessible accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel={[`/compact · ${label}`, detail].filter(Boolean).join("。")}
    style={{ gap: metrics.space.xs }}>
    <View style={{ minHeight: 42, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm }}>
      <CompactionIcon />
      <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>/compact</Text>
      <Text style={text(fonts.small, { color: colors.textSecondary })}>·</Text>
      {status === "working" ? <CompactingText /> : <Text style={text(fonts.small, {
        color: status === "failed" ? colors.danger : colors.textSecondary, flexShrink: 1,
      })}>{label}</Text>}
    </View>
    {detail && <Text selectable style={text(fonts.small, { color: colors.textSecondary, marginLeft: 25 })}>{detail}</Text>}
  </View>;
}

function CompactionSummary({ item, onCopyText }: {
  item: Extract<ChatItem, { kind: "notice" }>;
  onCopyText?: ((value: string) => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
  const count = item.compaction?.recordCount;
  const tokens = item.compaction?.tokenCount;
  const tokenLabel = tokens === undefined ? "" : `约 ${tokens < 1_000 ? tokens : `${Math.round(tokens / 100) / 10}k`} tokens`;
  const meta = count === undefined ? tokenLabel : `${count} 条记录${tokenLabel ? `（${tokenLabel}）` : ""}`;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={meta ? `上下文已压缩，${meta}` : "上下文已压缩"} onPress={() => setExpanded(!expanded)}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, opacity: pressed ? 0.7 : 1 })}>
      <CompactionIcon />
      <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: metrics.space.sm }}>
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>上下文已压缩</Text>
        {meta ? <Text style={text(fonts.small, { color: colors.textSecondary })}>· {meta}</Text> : null}
      </View>
      <RotatingChevron expanded={expanded} collapsedDeg={0} expandedDeg={180} color={colors.textSecondary} />
    </Pressable>
    {expanded && <View style={{ marginLeft: 9, marginBottom: metrics.space.md, paddingLeft: metrics.space.md,
      borderLeftWidth: 1, borderLeftColor: colors.border, gap: metrics.space.xs }}>
      <MarkdownBlock source={item.text} onCopyCode={onCopyText} />
      {item.truncated && <Text style={text(fonts.tiny, { color: colors.warn })}>内容过长 · 已截断</Text>}
      <Pressable accessibilityRole="button" onPress={() => setExpanded(false)} style={{ minHeight: 44, alignSelf: "flex-start", justifyContent: "center" }}>
        <Text style={text(fonts.small, { color: colors.accent })}>收起压缩摘要</Text>
      </Pressable>
    </View>}
  </View>;
}

export function ChatRow({ row, expandedTools, onToggleTools, onOpenTool, onOpenReasoning, onOpenDeliverable, onOpenImageAttachment, onCopyText, onQuoteMessage, onQuoteText, fullAnswer, onForkTurn, compactionOutcomeUnknown, runEdges }: {
  row: TranscriptRow;
  onQuoteText?: QuoteText | undefined;
  fullAnswer?: string | undefined;
  runEdges?: MessageRunEdges | undefined;
  expandedTools: ReadonlySet<string>;
  onToggleTools: (items: readonly ChatToolItem[]) => void;
  onOpenTool: (item: ChatToolItem) => void;
  onOpenReasoning: (reasoning: string) => void;
  onOpenDeliverable?: (seq: number, index: number) => void;
  onOpenImageAttachment?: ((attachment: ChatAttachmentView) => void) | undefined;
  onCopyText?: ((value: string) => void) | undefined;
  onQuoteMessage?: ((item: ChatItem) => void) | undefined;
  onForkTurn?: ((point: TurnForkPoint) => void) | undefined;
  compactionOutcomeUnknown?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (row.kind === "streaming") return <AssistantBubble content={row.text} reasoning={row.reasoningText} streaming onOpenReasoning={onOpenReasoning}
    onCopyText={onCopyText} onQuoteText={onQuoteText} runEdges={runEdges} />;
  if (row.kind === "date") {
    const line = { flex: 1, height: 1, backgroundColor: colors.hairline };
    return <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.xs }}>
      <View style={line} />
      <Text accessibilityRole="header" style={text(fonts.tiny, { color: colors.textSecondary })}>{row.label}</Text>
      <View style={line} />
    </View>;
  }
  if (row.kind === "pending" || row.kind === "turnDiff") return null;
  const tools = (items: readonly ChatToolItem[]) => <ToolCallGroup items={items}
    expanded={items.some((item) => expandedTools.has(item.id))} onToggle={() => onToggleTools(items)} onOpen={onOpenTool} />;
  if (row.kind === "tool-group") return tools(row.items);

  const { item, forkPoint } = row;
  if (item.kind === "user" || item.kind === "assistant") {
    return <ChatMessageRow item={item} onCopyText={onCopyText} onQuoteMessage={onQuoteMessage} onOpenImageAttachment={onOpenImageAttachment}
      onQuoteText={onQuoteText} fullAnswer={fullAnswer}
      onFork={forkPoint && onForkTurn ? () => onForkTurn(forkPoint) : undefined} runEdges={runEdges} />;
  }
  if (item.kind === "tool") return tools([item]);
  const muted = text(fonts.small, { color: colors.textSecondary });
  if (item.kind === "notice") {
    if (item.compaction !== undefined) return <CompactionSummary item={item} onCopyText={onCopyText} />;
    return <Text style={muted}>{item.text}</Text>;
  }
  if (item.kind === "command" && item.name === "compact") {
    const status = item.status === "running" ? compactionOutcomeUnknown ? "unknown" : "working"
      : item.status === "error" ? "failed" : "success";
    return <CompactionStatusRow status={status} detail={item.text} />;
  }
  if (item.kind === "command") return <View style={{ alignSelf: "flex-start", maxWidth: "94%", padding: metrics.space.md,
    gap: metrics.space.xs, borderWidth: 1, borderRadius: metrics.radius.card, borderColor: colors.border, backgroundColor: colors.bgElevated }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
      <CardIconTile size={28} tone={item.status === "error" ? "red" : "neutral"}>
        <SlashIcon size={13} color={item.status === "error" ? colors.danger : colors.textSecondary} />
      </CardIconTile>
      <Text style={text(fonts.small, { color: item.status === "error" ? colors.danger : colors.text, weight: "600", flexShrink: 1 })}>
        {`/${item.name} · ${item.status === "running" ? "执行中" : item.status === "success" ? "已执行" : "执行失败"}`}
      </Text>
    </View>
    {item.text && <Text selectable style={muted}>{item.text}</Text>}
    <MessageTime time={item.time} />
  </View>;
  if (item.kind === "unknown") return <Text style={muted}>未识别事件 · {item.eventType}</Text>;
  return <View style={{ gap: metrics.space.xs }}>
    {item.files.map((file) => {
      const description = file.description?.trim();
      return <Pressable key={`${file.seq}:${file.index}`} accessibilityRole={onOpenDeliverable ? "button" : undefined}
        accessibilityLabel={`${onOpenDeliverable ? "打开交付文件" : "交付文件"} ${file.name}${description ? `，${description}` : ""}`}
        onPressIn={measurePreviewSource} disabled={!onOpenDeliverable} onPress={() => onOpenDeliverable?.(file.seq, file.index)}
        style={({ pressed }) => ({ minHeight: 58, flexDirection: "row", alignItems: "center", gap: metrics.space.md,
          paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.md, borderWidth: 1, borderRadius: metrics.radius.card,
          borderColor: colors.border, backgroundColor: pressed ? colors.bgRow : colors.bgElevated })}>
        <FileTypeBadge name={file.name} ext={file.ext} size={40} />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text numberOfLines={2} style={text(fonts.body, { color: colors.text, weight: "600" })}>{file.name}</Text>
          {description ? <Text numberOfLines={2} style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.4) })}>{description}</Text> : null}
        </View>
        {onOpenDeliverable && <ChevronRightIcon size={14} color={colors.textSecondary} />}
      </Pressable>;
    })}
  </View>;
}
