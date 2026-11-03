/**
 * Chat message components tailored for mobile screens.
 *
 * Design goals:
 * 1. Compact Process: Tool calls and thinking are collapsed into 1-2 line pills
 *    instead of spilling huge raw JSON / output across the limited phone viewport.
 * 2. Bottom Sheet Drill-down: Tapping a tool pill or thinking pill reveals full
 *    arguments, outputs, and diffs inside a full-width bottom sheet (CodexSheet).
 * 3. Clamped Code & Output: Code blocks have vertical height limits (e.g. 240dp)
 *    and horizontal scroll; tool results are clamped with explicit truncation warnings.
 * 4. ChatGPT / Codex Visual Language: Monochrome, flat, hairline dividers, legible.
 */
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, ScrollView, Text, View } from "react-native";

import type { ChatAttachmentView, ChatDeliverableView, ChatItem, ChatToolItem } from "../../contracts/chat.ts";
import { MessageAttachments } from "./MessageAttachments.tsx";
import { clampText, formatClock } from "../../store/logic.ts";
import type { AvatarState } from "../brand/avatar-state.ts";
import { ReplySignature } from "../brand/WhaleAvatar.tsx";
import { summarizeToolArgs } from "./markdown.ts";
import { MarkdownContent } from "./MarkdownContent.tsx";
import { commandStatusLabel, compactionLabel, toolGroupSummary, type CompactionStats } from "./chat-presentation.ts";
import { CodexSheet } from "./Sheet.tsx";
import { ChevronRightIcon, GearIcon, StopIcon } from "./icons.tsx";
import { ActionButton, Badge, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

const MAX_TOOL_RESULT_CHARS = 4000;

// ---------------------------------------------------------------------------
// 1. User Message Bubble
// ---------------------------------------------------------------------------

export function UserBubble({
  text: content,
  time,
  truncated,
  attachments,
  loadImage,
  attachmentScope,
}: {
  text: string;
  time?: number;
  truncated?: boolean;
  /** Image/file references from the durable prompt (protocol §5.10). */
  attachments?: ChatAttachmentView[];
  loadImage?: (attachment: ChatAttachmentView, signal?: AbortSignal) => Promise<string>;
  attachmentScope?: string;
}) {
  const colors = useCodexColors();
  const hasText = content.trim().length > 0;
  return (
    <View
      style={{
        alignSelf: "flex-end",
        maxWidth: "86%",
        marginVertical: metrics.space.xs,
        alignItems: "flex-end",
        gap: metrics.space.xs,
      }}
    >
      {attachments === undefined || attachments.length === 0 ? null : <MessageAttachments attachments={attachments} loadImage={loadImage} attachmentScope={attachmentScope} />}
      {hasText || truncated === true ? <View
        style={{
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.md,
          borderRadius: 22,
          borderBottomRightRadius: 6,
          backgroundColor: colors.accentSoft,
          borderWidth: 1,
          borderColor: colors.border,
          gap: 4,
          maxWidth: "100%",
        }}
      >
        {hasText ? (
          <Text
            selectable
            style={text(metrics.font.body, {
              color: colors.text,
              lineHeight: Math.round(metrics.font.body * 1.45),
            })}
          >
            {content}
          </Text>
        ) : null}
        {truncated === true ? (
          <Text style={text(metrics.font.tiny, { color: colors.warn })}>内容过长 · 已截断</Text>
        ) : null}
      </View> : null}
      {time !== undefined ? (
        <Text
          style={[
            text(metrics.font.micro, { color: colors.textTertiary }),
            { marginTop: 4, marginRight: 4 },
          ]}
        >
          {formatClock(time)}
        </Text>
      ) : null}
    </View>
  );
}


// ---------------------------------------------------------------------------
// 2. Compact Tool Call Pill (1-2 lines on phone screen)
// ---------------------------------------------------------------------------

export function ToolCallPill({
  item,
  onPress,
}: {
  item: ChatToolItem;
  onPress: (item: ChatToolItem) => void;
}) {
  const colors = useCodexColors();
  const isRunning = item.status === "running";
  const isError = item.status === "error";

  const statusLabel = isRunning ? "执行中" : isError ? "失败" : "完成";
  const statusTone = isRunning ? "running" : isError ? "alert" : "idle";

  const summary = summarizeToolArgs(item.argsText);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`工具调用 ${item.toolName}，${statusLabel}，点击查看详情`}
      onPress={() => onPress(item)}
      style={({ pressed }) => [
        {
          alignSelf: "stretch",
          marginVertical: 3,
          paddingHorizontal: metrics.space.md,
          paddingVertical: metrics.space.sm,
          borderRadius: 10,
          backgroundColor: colors.bgElevated,
          borderWidth: 1,
          borderColor: isError ? colors.danger : colors.border,
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.sm,
        },
        pressed ? { opacity: 0.75 } : null,
      ]}
    >
      <GearIcon size={14} color={isError ? colors.danger : colors.textSecondary} />
      <Text numberOfLines={1} ellipsizeMode="middle" style={text(metrics.font.small, { color: colors.text, mono: true, weight: "600", flexShrink: 1, maxWidth: "42%" })}>
        {item.toolName || "工具"}
      </Text>

      {summary.length > 0 ? (
        <Text
          numberOfLines={1}
          style={[text(metrics.font.tiny, { color: colors.textTertiary, mono: true }), { flex: 1 }]}
        >
          {summary}
        </Text>
      ) : (
        <View style={{ flex: 1 }} />
      )}

      {item.view !== undefined ? (
        <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>卡片</Text>
      ) : null}
      {item.truncated === true ? (
        <Text style={text(metrics.font.micro, { color: colors.warn })}>截断</Text>
      ) : null}

      <Badge label={statusLabel} tone={statusTone} />
      <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>▸</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Consecutive calls share one collapsed header; each child still opens its sheet.
// ---------------------------------------------------------------------------

export function ToolCallGroup({ items, expanded, onToggle, onOpenTool }: {
  items: ChatToolItem[];
  expanded: boolean;
  onToggle: () => void;
  onOpenTool: (item: ChatToolItem) => void;
}) {
  const colors = useCodexColors();
  const summary = toolGroupSummary(items);
  const tone = summary.errors > 0 ? colors.danger : summary.running > 0 ? colors.accent : colors.textSecondary;
  return (
    <View style={{ marginVertical: 3, borderRadius: 10, borderWidth: 1, borderColor: summary.errors > 0 ? colors.danger : colors.border, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`工具调用 ${String(items.length)} 次，${summary.status}，${expanded ? "收起" : "展开"}`}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={({ pressed }) => ({ minHeight: 48, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, opacity: pressed ? 0.75 : 1 })}
      >
        <GearIcon size={14} color={tone} />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text numberOfLines={1} style={text(metrics.font.small, { color: colors.text, weight: "600" })}>
            工具调用 · {String(items.length)} 次
          </Text>
          <Text numberOfLines={1} style={text(metrics.font.micro, { color: colors.textTertiary, mono: true })}>{summary.names}</Text>
          <Text numberOfLines={2} style={text(metrics.font.micro, { color: tone })}>{summary.status}</Text>
        </View>
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{expanded ? "收起 ▾" : "展开 ▸"}</Text>
      </Pressable>
      {expanded ? (
        <View style={{ borderTopWidth: 1, borderTopColor: colors.border, padding: metrics.space.sm }}>
          {items.map((item) => <ToolCallPill key={item.id} item={item} onPress={onOpenTool} />)}
        </View>
      ) : null}
    </View>
  );
}

function PluginViewCard({ view }: { view: NonNullable<ChatToolItem["view"]> }) {
  const colors = useCodexColors();
  const toneColor = (tone: string) => tone === "error" ? colors.danger : tone === "warn" ? colors.warn : colors.text;
  return (
    <View style={{ gap: metrics.space.sm, padding: metrics.space.md, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgRow }}>
      <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{view.attribution}</Text>
      {view.blocks.map((block, index) => {
        if (block.type === "kv") {
          return (
            <View key={index} style={{ gap: 4 }}>
              {block.items.map((row) => (
                <Text key={row.label} selectable style={text(metrics.font.small, { color: colors.text })}>{row.label}：{row.value}</Text>
              ))}
            </View>
          );
        }
        if (block.type === "list") {
          return (
            <View key={index} style={{ gap: 4 }}>
              {block.items.map((row) => <Text key={row} selectable style={text(metrics.font.small, { color: colors.text })}>{"• " + row}</Text>)}
            </View>
          );
        }
        return (
          <Text key={index} selectable style={text(metrics.font.small, { color: block.type === "status" ? toneColor(block.tone) : colors.text })}>
            {block.text}
          </Text>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 3. Tool Detail Bottom Sheet (Drill-down inspection)
// ---------------------------------------------------------------------------

export function ToolDetailSheet({
  item,
  visible,
  onClose,
  bottomInset,
}: {
  item: ChatToolItem | null;
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
}) {
  const colors = useCodexColors();
  if (item === null) return null;

  const statusText = item.status === "running" ? "执行中…" : item.status === "error" ? "执行出错" : "已完成";
  const clampedResult = item.resultText ? clampText(item.resultText, MAX_TOOL_RESULT_CHARS) : "";
  const isResultTruncated = item.truncated === true || (item.resultText !== undefined && item.resultText.length > MAX_TOOL_RESULT_CHARS);

  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title={`工具 · ${item.toolName}`}
      subtitle={`${statusText} · seq ${String(item.seq)}`}
      bottomInset={bottomInset}
      scroll
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.lg }}>
        {/* Arguments section */}
        <View style={{ gap: metrics.space.xs }}>
          <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "600" })}>
            调用参数 (Arguments)
          </Text>
          <View
            style={{
              padding: metrics.space.md,
              borderRadius: 8,
              backgroundColor: colors.bgRow,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Text
              selectable
              style={text(metrics.font.small, {
                color: colors.text,
                mono: true,
                lineHeight: Math.round(metrics.font.small * 1.4),
              })}
            >
              {item.argsText && item.argsText.trim().length > 0 ? item.argsText : "（无参数）"}
            </Text>
          </View>
        </View>

        {item.view !== undefined ? <PluginViewCard view={item.view} /> : null}

        {/* Output result section */}
        <View style={{ gap: metrics.space.xs }}>
          <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "600" })}>
            执行输出 (Output)
          </Text>
          <View
            style={{
              padding: metrics.space.md,
              borderRadius: 8,
              backgroundColor: colors.bgRow,
              borderWidth: 1,
              borderColor: item.status === "error" ? colors.danger : colors.border,
              gap: metrics.space.sm,
            }}
          >
            <Text
              selectable
              style={text(metrics.font.small, {
                color: item.status === "error" ? colors.danger : colors.text,
                mono: true,
                lineHeight: Math.round(metrics.font.small * 1.4),
              })}
            >
              {clampedResult.length > 0
                ? clampedResult
                : item.status === "running"
                  ? "（正在执行中，等待结果…）"
                  : "（无输出内容）"}
            </Text>

            {isResultTruncated ? (
              <View
                style={{
                  marginTop: metrics.space.xs,
                  padding: metrics.space.sm,
                  borderRadius: 6,
                  backgroundColor: colors.bgElevated,
                  borderWidth: 1,
                  borderColor: colors.warn,
                }}
              >
                <Text style={text(metrics.font.tiny, { color: colors.warn })}>
                  ⚠️ 输出较长，已限制手机端展示；完整结果可至电脑端查看。
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        <ActionButton label="关闭" variant="secondary" onPress={onClose} />
      </View>
    </CodexSheet>
  );
}

// ---------------------------------------------------------------------------
// 4. Assistant Bubble with Clamped Code Blocks
// ---------------------------------------------------------------------------

export function AssistantBubble({
  text: rawText,
  time,
  truncated,
  signature,
}: {
  text: string;
  time?: number;
  truncated?: boolean;
  /**
   * Live agent state. When supplied, the bubble carries the whale signature
   * (avatar + product name + state) instead of an anonymous reply.
   */
  signature?: AvatarState;
}) {
  const colors = useCodexColors();

  return (
    <View
      style={{
        alignSelf: "flex-start",
        width: "94%",
        marginVertical: metrics.space.xs,
        alignItems: "flex-start",
      }}
    >
      <View
        style={{
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.md,
          borderRadius: 18,
          borderBottomLeftRadius: 4,
          backgroundColor: colors.bg,
          borderWidth: 1,
          borderColor: colors.border,
          gap: metrics.space.sm,
          width: "100%",
        }}
      >
        {signature === undefined ? null : <ReplySignature state={signature} size={20} style={{ marginBottom: 2 }} />}
        <MarkdownContent content={rawText} />

        {truncated === true ? (
          <Text style={text(metrics.font.tiny, { color: colors.warn })}>内容过长 · 已截断</Text>
        ) : null}
      </View>

      {time !== undefined ? (
        <Text
          style={[
            text(metrics.font.micro, { color: colors.textTertiary }),
            { marginTop: 4, marginLeft: 4 },
          ]}
        >
          {formatClock(time)}
        </Text>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 5. Streaming Bubble & Collapsible Thinking Pill
// ---------------------------------------------------------------------------

export function StreamingBubble({
  text: streamText,
  reasoningText,
  stopping,
  onStop,
  onOpenReasoning,
}: {
  text: string;
  reasoningText?: string;
  stopping?: boolean;
  onStop: () => void;
  onOpenReasoning?: (reasoning: string) => void;
}) {
  const colors = useCodexColors();
  const hasReasoning = reasoningText !== undefined && reasoningText.trim().length > 0;
  const hasText = streamText.trim().length > 0;

  return (
    <View
      style={{
        alignSelf: "flex-start",
        width: "94%",
        marginVertical: metrics.space.xs,
        paddingHorizontal: metrics.space.lg,
        paddingVertical: metrics.space.md,
        borderRadius: 18,
        borderBottomLeftRadius: 4,
        backgroundColor: colors.bg,
        borderWidth: 1,
        borderColor: colors.borderStrong,
        gap: metrics.space.sm,
      }}
    >
      {/* Collapsed thinking indicator pill */}
      {hasReasoning ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="查看思考过程"
          onPress={() => onOpenReasoning?.(reasoningText ?? "")}
          style={({ pressed }) => [
            {
              flexDirection: "row",
              alignItems: "center",
              gap: metrics.space.sm,
              paddingHorizontal: metrics.space.md,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: colors.bgElevated,
              borderWidth: 1,
              borderColor: colors.border,
            },
            pressed ? { opacity: 0.7 } : null,
          ]}
        >
          <Text style={{ fontSize: 13, color: colors.text }}>🧠</Text>
          <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "500" })}>
            深度思考中 · 点击查看
          </Text>
          <View style={{ flex: 1 }} />
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>▸</Text>
        </Pressable>
      ) : null}

      {/* Streaming body text */}
      {hasText ? (
        <View style={{ alignSelf: "stretch", minWidth: 0 }}>
          <MarkdownContent content={streamText} />
          <Text style={text(metrics.font.small, { color: colors.warn })}>▍</Text>
        </View>
      ) : !hasReasoning ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
          <Text style={text(metrics.font.body, { color: colors.textSecondary })}>正在组织回答…</Text>
          <Text style={{ color: colors.warn }}>▍</Text>
        </View>
      ) : null}

      {/* Stop turn action button */}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingTop: metrics.space.xs }}>
        <ActionButton
          label={stopping ? "停止中…" : "停止回合"}
          size="sm"
          variant="danger"
          onPress={onStop}
          disabled={stopping}
        />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// 6. Thinking Detail Sheet
// ---------------------------------------------------------------------------

export function ThinkingDetailSheet({
  content,
  visible,
  onClose,
  bottomInset,
}: {
  content: string;
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
}) {
  const colors = useCodexColors();
  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title="思考过程"
      subtitle="模型推理链预览"
      bottomInset={bottomInset}
      scroll
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View
          style={{
            padding: metrics.space.md,
            borderRadius: 8,
            backgroundColor: colors.bgRow,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Text
            selectable
            style={text(metrics.font.small, {
              color: colors.textSecondary,
              lineHeight: Math.round(metrics.font.small * 1.45),
            })}
          >
            {content.trim().length > 0 ? content : "（暂无思考记录）"}
          </Text>
        </View>
        <ActionButton label="关闭" variant="secondary" onPress={onClose} />
      </View>
    </CodexSheet>
  );
}

// ---------------------------------------------------------------------------
// 7. Notice Bubble (Compaction / Info)
// ---------------------------------------------------------------------------

export function CompactionNotice({ content, stats, truncated, expanded, onToggle }: {
  content: string;
  stats: CompactionStats;
  truncated?: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const colors = useCodexColors();
  const label = compactionLabel(stats);
  return (
    <View style={{ alignSelf: "stretch", marginVertical: metrics.space.sm, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}，${expanded ? "收起" : "展开"}详情`}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, opacity: pressed ? 0.75 : 1 })}
      >
        <Text style={text(metrics.font.small, { color: colors.textTertiary, mono: true })}>{expanded ? "⌄" : "›_"}</Text>
        <Text numberOfLines={1} style={text(metrics.font.tiny, { color: colors.textSecondary, flex: 1 })}>{label}</Text>
        <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>{expanded ? "收起" : "展开"}</Text>
      </Pressable>
      {expanded ? (
        <View style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
          <ScrollView nestedScrollEnabled style={{ maxHeight: 360 }} contentContainerStyle={{ padding: metrics.space.md, gap: metrics.space.sm }}>
            <Text selectable style={text(metrics.font.micro, { color: colors.textTertiary })}>{label}</Text>
            <MarkdownContent content={content} />
            {truncated ? <Text style={text(metrics.font.micro, { color: colors.warn })}>内容过长 · 已截断</Text> : null}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

export function CommandStatusRow({
  name,
  status,
  text: outcome,
}: {
  name: string;
  status: "running" | "success" | "error";
  text?: string;
}) {
  const colors = useCodexColors();
  const detail = commandStatusLabel({ name, status, ...(outcome === undefined ? {} : { text: outcome }) });
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (status !== "running") {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.4, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, status]);
  const detailColor = status === "error" ? colors.danger : colors.textSecondary;
  return (
    <View
      accessibilityRole="text"
      accessibilityLabel={`命令 ${name}，${detail}`}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, marginVertical: metrics.space.sm, minHeight: 28 }}
    >
      <Text style={text(metrics.font.small, { color: colors.textTertiary, mono: true })}>{">_"}</Text>
      <Text numberOfLines={1} style={text(metrics.font.small, { color: colors.text, weight: "600" })}>{name}</Text>
      <Text style={text(metrics.font.small, { color: colors.textTertiary })}>·</Text>
      <Animated.Text
        numberOfLines={1}
        style={[text(metrics.font.small, { color: detailColor, flex: 1 }), status === "running" ? { opacity: pulse } : null]}
      >
        {detail}
      </Animated.Text>
    </View>
  );
}

export function NoticeBubble({ content }: { content: string }) {
  const colors = useCodexColors();
  return (
    <View style={{ alignItems: "center", marginVertical: metrics.space.sm, paddingHorizontal: metrics.space.xl }}>
      <View
        style={{
          paddingHorizontal: metrics.space.md,
          paddingVertical: 5,
          borderRadius: 12,
          backgroundColor: colors.bgElevated,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        <Text style={text(metrics.font.micro, { color: colors.textTertiary, textAlign: "center" })}>
          {content}
        </Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// 8. Deliverable Card (protocol §5.11, S16)
// ---------------------------------------------------------------------------

/** Above this count a multi-file presentation collapses behind an expander. */
const COLLAPSED_PRESENTED_COUNT = 4;

function deliverableSubtitle(file: ChatDeliverableView): string {
  if (file.description !== undefined && file.description.trim().length > 0) return file.description;
  return file.ext.length > 0 ? file.ext.toUpperCase() : "文件";
}

function getExtBadgeTheme(ext: string): { bg: string; text: string } {
  const normalized = ext.toLowerCase();
  switch (normalized) {
    case "md":
    case "markdown":
      return { bg: "#2563EB", text: "#FFFFFF" };
    case "ts":
    case "tsx":
    case "js":
    case "jsx":
      return { bg: "#0284C7", text: "#FFFFFF" };
    case "json":
    case "yaml":
    case "yml":
    case "toml":
      return { bg: "#D97706", text: "#FFFFFF" };
    case "py":
    case "python":
      return { bg: "#059669", text: "#FFFFFF" };
    case "pdf":
      return { bg: "#DC2626", text: "#FFFFFF" };
    case "html":
    case "htm":
    case "css":
      return { bg: "#EA580C", text: "#FFFFFF" };
    case "png":
    case "jpg":
    case "jpeg":
    case "webp":
    case "svg":
    case "gif":
      return { bg: "#7C3AED", text: "#FFFFFF" };
    default:
      return { bg: "#4F46E5", text: "#FFFFFF" };
  }
}

/**
 * File type badge matching the official DSH Web card (protocol §5.11 / Web parity).
 * Renders a colored file icon badge with the uppercased extension text (e.g. "MD", "PDF", "TS").
 */
export function DeliverableTypeBadge({
  ext,
  enabled = true,
}: {
  ext: string;
  enabled?: boolean;
}) {
  const colors = useCodexColors();
  const theme = getExtBadgeTheme(ext);
  const displayExt = (ext.trim().length > 0 ? ext.trim().toUpperCase() : "DOC").slice(0, 4);
  const bgColor = enabled ? theme.bg : colors.bgRow;
  const textColor = enabled ? theme.text : colors.textTertiary;

  return (
    <View
      style={{
        width: 38,
        height: 44,
        borderRadius: 8,
        backgroundColor: bgColor,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 2,
        position: "relative",
        overflow: "hidden",
      }}
    >
      <View
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          width: 9,
          height: 9,
          borderBottomLeftRadius: 5,
          backgroundColor: enabled ? "rgba(255, 255, 255, 0.4)" : colors.border,
        }}
      />
      <Text
        numberOfLines={1}
        style={{
          color: textColor,
          fontSize: displayExt.length > 3 ? 9 : 11,
          fontWeight: "700",
          letterSpacing: 0.5,
        }}
      >
        {displayExt}
      </Text>
    </View>
  );
}

function DeliverableRow({
  file,
  enabled,
  onOpen,
}: {
  file: ChatDeliverableView;
  enabled: boolean;
  onOpen: (file: ChatDeliverableView) => void;
}) {
  const colors = useCodexColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`交付文件 ${file.name}，${deliverableSubtitle(file)}${enabled ? "，点击预览" : "，当前电脑不支持预览"}`}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      onPress={() => onOpen(file)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: metrics.space.md,
        minHeight: 56,
        paddingHorizontal: metrics.space.md,
        paddingVertical: metrics.space.sm,
        borderRadius: 10,
        backgroundColor: pressed && enabled ? colors.bgRow : "transparent",
      })}
    >
      <DeliverableTypeBadge ext={file.ext} enabled={enabled} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          numberOfLines={1}
          ellipsizeMode="middle"
          style={text(metrics.font.body, { weight: "600", color: enabled ? colors.text : colors.textTertiary })}
        >
          {file.name}
        </Text>
        <Text numberOfLines={1} ellipsizeMode="tail" style={text(metrics.font.tiny, { color: colors.textSecondary })}>
          {deliverableSubtitle(file)}
        </Text>
      </View>
      <ChevronRightIcon size={14} color={enabled ? colors.textSecondary : colors.textTertiary} />
    </Pressable>
  );
}

/**
 * Agent-declared deliverables from one `deliverables/presented` event. The
 * subtitle falls back to the UPPERCASED extension — the same rule the official
 * Web card uses ("MD" is the extension, never a size; there is no size in the
 * event). Coordinates ride on each file; the preview screen addresses the host
 * exclusively by `{sessionId, seq, index}`.
 */
export function DeliverableCard({
  files,
  enabled,
  onOpen,
}: {
  files: ChatDeliverableView[];
  enabled: boolean;
  onOpen: (file: ChatDeliverableView) => void;
}) {
  const colors = useCodexColors();
  const [expanded, setExpanded] = useState(false);
  if (files.length === 0) return null;
  const visible = expanded ? files : files.slice(0, COLLAPSED_PRESENTED_COUNT);
  const hidden = files.length - visible.length;
  return (
    <View style={{ alignSelf: "stretch", marginVertical: metrics.space.xs }}>
      <View
        style={{
          borderRadius: 12,
          backgroundColor: colors.bgElevated,
          borderWidth: 1,
          borderColor: colors.border,
          paddingVertical: metrics.space.xs,
          overflow: "hidden",
        }}
      >
        {visible.map((file) => (
          <DeliverableRow key={`${String(file.seq)}:${String(file.index)}`} file={file} enabled={enabled} onOpen={onOpen} />
        ))}
        {hidden > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`展开其余 ${String(hidden)} 个交付文件`}
            onPress={() => setExpanded(true)}
            style={{ minHeight: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>
              还有 {String(hidden)} 个文件 · 展开
            </Text>
          </Pressable>
        ) : null}
      </View>
      {enabled ? null : (
        <Text style={[text(metrics.font.micro, { color: colors.textTertiary }), { marginTop: 4, marginLeft: 4 }]}>
          这台电脑的 bridge 未提供文件预览能力，仅展示文件名
        </Text>
      )}
    </View>
  );
}
