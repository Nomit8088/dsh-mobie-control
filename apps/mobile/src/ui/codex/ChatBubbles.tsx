/**
 * IM-style message bubbles for Bot chats: the Bot speaks from the left with its
 * avatar, the user from the right in a filled bubble. Consecutive messages from
 * one side share a run (avatar and bubble tail on the first, time on the last).
 * Copy and other actions sit behind a long press, like a messenger.
 */
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { splitMentionText, type MentionCandidate } from "../../chat/group-mentions.ts";
import type { MessageRunEdges } from "../../chat/message-runs.ts";
import { BubbleAction, MessageTime, SELF_BUBBLE } from "./ChatRows.tsx";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { ParagraphActions } from "./ParagraphActions.tsx";
import { QuoteCards } from "./QuoteCards.tsx";
import { decodeQuotes } from "../../chat/quote-cards.ts";
import { extractInlineAttachmentMarkers } from "../../chat/private-attachments.ts";
import { MessageAttachmentGroup, type MessageAttachmentItem } from "./MessageAttachments.tsx";
import type { ThumbnailSourceReader } from "../../attachments/image-thumbnail-cache.ts";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export const BUBBLE_AVATAR_SIZE = 34;
/** Left inset that aligns cards under a Bot message with its bubble. */
export const BUBBLE_INDENT = BUBBLE_AVATAR_SIZE + metrics.space.sm;
const TAIL_RADIUS = 6;
const RADIUS = 18;
const SOLO: MessageRunEdges = { first: true, last: true };

/** Avatar column plus the left-hand bubble. Also used for the streaming reply. */
export function PeerBubbleFrame({ avatar, name, runEdges = SOLO, header, footer, children, onLongPress, longPressLabel, tone = "bot",
  onAvatarLongPress, avatarLongPressLabel, stretchBody = false }: {
  avatar: ReactNode;
  /** Markdown needs the column width before Yoga measures nested lists and scroll views. */
  stretchBody?: boolean;
  /** Group chats: long-press the avatar to @ that Bot. */
  onAvatarLongPress?: (() => void) | undefined;
  avatarLongPressLabel?: string | undefined;
  /** `member` tints another person's bubble in a group so people and Bots read apart. */
  tone?: "bot" | "member";
  /** Full-width content above the bubble, e.g. live tool progress or a computer preview. */
  header?: ReactNode;
  /** Sender name above the first bubble; omit in one-to-one chats where the title bar names the Bot. */
  name?: string | undefined;
  runEdges?: MessageRunEdges;
  footer?: ReactNode;
  children: ReactNode;
  onLongPress?: (() => void) | undefined;
  longPressLabel?: string | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const bodyLayout = stretchBody ? { alignSelf: "stretch" as const } : { maxWidth: "100%" as const };
  const bubble = <View style={{ backgroundColor: tone === "member" ? colors.bubbleMember : colors.bubblePeer, borderRadius: RADIUS,
    borderTopLeftRadius: runEdges.first ? TAIL_RADIUS : RADIUS,
    paddingHorizontal: metrics.space.md + 2, paddingVertical: metrics.space.sm + 2, gap: metrics.space.sm }}>
    {children}
  </View>;
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: metrics.space.sm,
    marginTop: runEdges.first ? 0 : -metrics.space.sm }}>
    {runEdges.first && onAvatarLongPress ? <Pressable onLongPress={onAvatarLongPress} delayLongPress={320}
      accessibilityRole="button" accessibilityLabel={avatarLongPressLabel ?? "@ 这个 Bot"}
      accessibilityActions={[{ name: "longpress", label: avatarLongPressLabel ?? "@ 这个 Bot" }]}
      onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "longpress") onAvatarLongPress(); }}
      hitSlop={6} style={({ pressed }) => ({ width: BUBBLE_AVATAR_SIZE, alignItems: "center", opacity: pressed ? 0.7 : 1 })}>
      {avatar}
    </Pressable> : <View style={{ width: BUBBLE_AVATAR_SIZE, alignItems: "center" }}>{runEdges.first ? avatar : null}</View>}
    <View style={{ flex: 1, minWidth: 0, alignItems: "flex-start", gap: metrics.space.xs, paddingRight: metrics.space.xl }}>
      {runEdges.first && name ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textTertiary, weight: "600" })}>{name}</Text> : null}
      {header ? <View style={{ alignSelf: "stretch", gap: metrics.space.sm }}>{header}</View> : null}
      {onLongPress ? <Pressable onLongPress={onLongPress} delayLongPress={320} accessibilityHint={longPressLabel}
        accessibilityActions={[{ name: "longpress", label: longPressLabel ?? "显示操作" }]}
        onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "longpress") onLongPress(); }}
        style={({ pressed }) => ({ ...bodyLayout, opacity: pressed ? 0.82 : 1 })}>
        {bubble}
      </Pressable> : <View style={bodyLayout}>{bubble}</View>}
      {footer}
    </View>
  </View>;
}

function MessageMeta({ align, time, showTime, revealed, actions }: {
  align: "flex-start" | "flex-end";
  time: number;
  showTime: boolean;
  revealed: boolean;
  actions: ReactNode;
}) {
  if (!showTime && !revealed) return null;
  return <View style={{ flexDirection: "row", alignItems: "center", alignSelf: align, gap: 2, minHeight: revealed ? 44 : undefined }}>
    {revealed ? actions : null}
    {showTime ? <MessageTime time={time} /> : null}
  </View>;
}

/** Plain text with `@Name` tokens highlighted. `self` is the user's own filled bubble. */
function MentionText({ content, mentions, self, compact }: { content: string; mentions: readonly MentionCandidate[] | undefined; self: boolean; compact?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const style = text(compact ? fonts.body : fonts.title, { color: self ? colors.bubbleSelfInk : colors.text,
    lineHeight: Math.round(compact ? fonts.body * 1.58 : fonts.title * 1.65) });
  const mention = text(fonts.title, { color: self ? colors.bubbleSelfMention : colors.mentionInk, weight: "600" });
  if (!mentions?.length) return <Text style={style}>{content}</Text>;
  return <Text style={style}>
    {splitMentionText(content, mentions).map((part, index) => part.mention ? <Text key={index} style={mention}>{part.text}</Text> : part.text)}
  </Text>;
}

export function ChatBubbleRow({ role, content, time, truncated, avatar, name, runEdges = SOLO, linksEnabled = true, onCopyText, plain = false, lead,
  tone, selfAvatar, mentions, onAvatarLongPress, avatarLongPressLabel, privateChat, onQuote, privateWidth, files,
  attachments, attachmentThumbnailReader, onPressAttachment, canPreviewAttachment, onSelectionChange }: {
  role: "user" | "assistant";
  privateChat?: boolean;
  onQuote?: ((value: string, start?: number) => void) | undefined;
  privateWidth?: "85%" | undefined;
  files?: ReactNode;
  attachments?: readonly MessageAttachmentItem[] | undefined;
  attachmentThumbnailReader?: ThumbnailSourceReader | undefined;
  onPressAttachment?: ((item: MessageAttachmentItem) => void) | undefined;
  canPreviewAttachment?: ((attachmentId: string) => boolean) | undefined;
  onSelectionChange?: ((open: boolean) => void) | undefined;
  onAvatarLongPress?: (() => void) | undefined;
  avatarLongPressLabel?: string | undefined;
  tone?: "bot" | "member";
  /** Group chats show the user's own avatar right of their bubbles. */
  selfAvatar?: ReactNode;
  /** Names highlighted as `@Name` inside plain text. */
  mentions?: readonly MentionCandidate[] | undefined;
  content: string;
  /** Plain text instead of Markdown, for messages written by people. */
  plain?: boolean;
  /** Short line above the text inside the bubble, e.g. the Bots a group message @-mentions. */
  lead?: string | undefined;
  time: number;
  truncated?: boolean | undefined;
  avatar: ReactNode;
  name?: string | undefined;
  runEdges?: MessageRunEdges | undefined;
  linksEnabled?: boolean;
  onCopyText?: ((value: string) => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [revealed, setRevealed] = useState(false);
  const hasText = content.trim().length > 0;
  const canCopy = hasText && onCopyText !== undefined;
  const toggle = !privateChat && canCopy ? () => setRevealed((value) => !value) : undefined;
  const label = revealed ? "收起操作" : "显示复制等操作";
  const meta = <MessageMeta align={role === "user" ? "flex-end" : "flex-start"} time={time} showTime={runEdges.last} revealed={revealed}
    actions={canCopy ? <BubbleAction kind="copy" accessibilityLabel={truncated ? "复制已加载部分" : role === "user" ? "复制此消息" : "复制 Bot 回复"}
      onPress={() => { onCopyText(content); setRevealed(false); }} /> : null} />;

  if (role === "assistant") {
    if (!hasText && !lead && !truncated) return null;
    const markdown = <MarkdownBlock source={content} linksEnabled={linksEnabled} onCopyCode={onCopyText} selectable={false} />;
    const footer = privateChat && canCopy ? <View style={{ flexDirection: "row", alignItems: "center" }}>
      <BubbleAction kind="copy" accessibilityLabel={truncated ? "复制本轮已加载部分" : "复制本轮完整回答"} onPress={() => onCopyText(content)} />{meta}
    </View> : meta;
    return <PeerBubbleFrame avatar={avatar} name={name} runEdges={runEdges} footer={footer} onLongPress={toggle} longPressLabel={label} tone={tone}
      onAvatarLongPress={onAvatarLongPress} avatarLongPressLabel={avatarLongPressLabel} stretchBody={hasText && !plain}>
      {lead ? <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>{lead}</Text> : null}
      {!hasText ? null : plain
        ? <MentionText content={content} mentions={mentions} self={false} />
        : privateChat ? <ParagraphActions text={content} onQuote={onQuote} onCopy={onCopyText}>{markdown}</ParagraphActions> : markdown}
      {truncated ? <Text style={text(fonts.tiny, { color: colors.warn })}>内容过长 · 已截断</Text> : null}
    </PeerBubbleFrame>;
  }
  const sent = privateChat ? decodeQuotes(content) : undefined;
  const parsedAttachments = privateChat && sent ? extractInlineAttachmentMarkers(sent.text) : undefined;
  const cleanUserText = parsedAttachments ? parsedAttachments.cleanText : sent?.text ?? content;
  const resolvedAttachments: readonly MessageAttachmentItem[] = attachments?.length
    ? attachments
    : !files
      ? parsedAttachments?.inlineAttachments.map(att => ({
        key: att.attachmentId,
        kind: att.isImage ? "image" : "file",
        name: att.fileName,
        attachmentId: att.attachmentId,
        mimeType: att.mimeType,
        bytes: att.bytes,
        canPreview: att.isImage && Boolean(onPressAttachment && (canPreviewAttachment ? canPreviewAttachment(att.attachmentId) : Boolean(attachmentThumbnailReader))),
      })) ?? []
      : [];
  const hasBodyText = sent ? cleanUserText.length > 0 : hasText;
  const showTextBubble = Boolean(lead || sent?.quotes.length || hasBodyText || truncated || files);
  const bubble = showTextBubble ? <View style={{ ...SELF_BUBBLE, backgroundColor: colors.bubbleSelf,
    ...(sent?.quotes.length && { alignSelf: "stretch" as const }),
    ...(privateWidth ? { borderRadius: 17, borderBottomRightRadius: 6 } : !runEdges.first && { borderBottomRightRadius: SELF_BUBBLE.borderRadius }) }}>
    {lead ? <Text style={text(fonts.small, { color: colors.bubbleSelfInk, weight: "600", opacity: 0.72 })}>{lead}</Text> : null}
    {sent?.quotes.length ? <QuoteCards compact={!!privateWidth} quotes={sent.quotes} /> : null}
    {files}
    {sent ? (cleanUserText ? <ParagraphActions plain sourceOffsets={!!privateWidth} text={cleanUserText} onCopy={onCopyText} onQuote={onQuote}
      onSelectionChange={onSelectionChange}>
      <MentionText content={cleanUserText} mentions={mentions} self compact={!!privateWidth} />
    </ParagraphActions> : null) : hasText ? <MentionText content={content} mentions={mentions} self /> : null}
    {truncated ? <Text style={text(fonts.tiny, { color: colors.bubbleSelfInk, opacity: 0.72 })}>内容过长 · 已截断</Text> : null}
  </View> : null;
  const width = privateWidth ?? "86%";
  const column = <View style={{ alignSelf: "flex-end", alignItems: "flex-end", maxWidth: selfAvatar ? "100%" : width, flexShrink: 1,
    ...(sent?.quotes.length && { width }),
    gap: metrics.space.xs, marginTop: privateWidth ? 16 - metrics.space.md : runEdges.first || selfAvatar ? 0 : -metrics.space.sm }}>
    {resolvedAttachments.length > 0 ? (
      <MessageAttachmentGroup
        items={resolvedAttachments}
        align="end"
        thumbnailReader={attachmentThumbnailReader}
        onPressItem={onPressAttachment}
      />
    ) : null}
    {bubble ? (toggle ? <Pressable onLongPress={toggle} delayLongPress={320} accessibilityHint={label}
      accessibilityActions={[{ name: "longpress", label }]}
      onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "longpress") toggle(); }}
      style={({ pressed }) => ({ maxWidth: "100%", opacity: pressed ? 0.82 : 1 })}>
      {bubble}
    </Pressable> : bubble) : null}
    {!privateWidth && meta}
  </View>;
  if (!selfAvatar) return column;
  return <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "flex-start", gap: metrics.space.sm,
    paddingLeft: metrics.space.xl + BUBBLE_AVATAR_SIZE, marginTop: runEdges.first ? 0 : -metrics.space.sm }}>
    {column}
    <View style={{ width: BUBBLE_AVATAR_SIZE, alignItems: "center" }}>{runEdges.first ? selfAvatar : null}</View>
  </View>;
}

/** Round initial for people in group chats, sized like a Bot avatar in the bubble column. */
export function InitialAvatar({ name, size = BUBBLE_AVATAR_SIZE }: { name: string; size?: number }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, borderRadius: size / 2,
    alignItems: "center", justifyContent: "center", backgroundColor: colors.bgPill }}>
    <Text style={text(fonts.small, { color: colors.text, weight: "700" })}>{Array.from(name.trim())[0] ?? "?"}</Text>
  </View>;
}
