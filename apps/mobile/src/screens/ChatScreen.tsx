/**
 * ChatScreen: optimized mobile session viewer and interaction surface.
 *
 * Implements the mobile screen optimization requirements:
 * 1. Compact Process: Tools and thinking are collapsed into 1-2 line pills.
 * 2. Bottom Sheet Drill-down: Tapping tool pills or thinking pills opens CodexSheet.
 * 3. Clamped Code & Output: Code blocks have vertical height clamping and horizontal scroll.
 * 4. FlatList inverted pagination: Smooth pull-older-history on scroll to top.
 * 5. ChatGPT / Codex visual style: Neutral monochrome, flat, hairline accents.
 */
import { useMemo, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StatusBar, Text, View } from "react-native";

import type { ChatItem, ChatToolItem } from "../contracts/chat.ts";
import { buildChatRows, type ChatRowModel } from "../chat/reducer.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { isPendingRespondable, phaseLabel, type PendingCard } from "../store/logic.ts";
import {
  AssistantBubble,
  NoticeBubble,
  StreamingBubble,
  ThinkingDetailSheet,
  ToolCallPill,
  ToolDetailSheet,
  UserBubble,
} from "../ui/codex/ChatMessageViews.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { ChevronLeftIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { COMPOSER_CLEARANCE, metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";

const TOP_INSET = StatusBar.currentHeight ?? 24;
const BOTTOM_INSET = 12;

export function ChatScreen() {
  const colors = useCodexColors();

  const phase = useAppStore((state) => state.phase);
  const activeSessionId = useAppStore((state) => state.activeSessionId);
  const title = useAppStore((state) => state.activeSessionTitle);
  const chat = useAppStore((state) => state.chat);
  const pending = useAppStore((state) => state.pending);
  const sending = useAppStore((state) => state.sending);
  const stopping = useAppStore((state) => state.stopping);
  const loadingHistory = useAppStore((state) => state.loadingHistory);

  const back = useAppStore((state) => state.back);
  const closeSession = useAppStore((state) => state.closeSession);
  const loadOlderHistory = useAppStore((state) => state.loadOlderHistory);
  const sendChatMessage = useAppStore((state) => state.sendChatMessage);
  const stopCurrentSession = useAppStore((state) => state.stopCurrentSession);
  const respondApproval = useAppStore((state) => state.respondApproval);
  const respondQuestion = useAppStore((state) => state.respondQuestion);
  const showToast = useAppStore((state) => state.showToast);

  const [command, setCommand] = useState("");
  const [selectedTool, setSelectedTool] = useState<ChatToolItem | null>(null);
  const [selectedReasoning, setSelectedReasoning] = useState<string | null>(null);
  const [steerSheetOpen, setSteerSheetOpen] = useState(false);

  // Filter pending approvals or questions relevant to this active session
  const activePending = useMemo(
    () =>
      Object.values(pending).filter(
        (card) =>
          card.sessionId === activeSessionId &&
          (card.status === "pending" || card.status === "submitting" || isPendingRespondable(card)),
      ),
    [pending, activeSessionId],
  );

  // Build inverted chat rows (streaming -> pending -> items in reverse)
  const rows = useMemo(() => buildChatRows(chat, activePending), [chat, activePending]);

  const isGenerating = chat?.streaming !== undefined;
  const hasMore = chat?.hasMore ?? false;

  async function handleBack(): Promise<void> {
    await closeSession();
    back();
  }

  async function handleSend(mode: "queue" | "steer" = "queue"): Promise<void> {
    const trimmed = command.trim();
    if (trimmed.length === 0) return;
    if (phase.kind !== "ready") {
      showToast("电脑未连接，无法发送", "warn");
      return;
    }

    const ok = await sendChatMessage(trimmed, mode);
    if (ok) {
      setCommand("");
      setSteerSheetOpen(false);
      showToast(mode === "steer" ? "已打断并发送指令" : "指令已发送", "success");
    } else {
      showToast("发送失败，请重试", "error");
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      {/* Navigation Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.sm,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
          gap: metrics.space.md,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回会话列表"
          onPress={() => void handleBack()}
          hitSlop={10}
          style={{ padding: metrics.space.xs }}
        >
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>

        <View style={{ flex: 1, gap: 1 }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })} numberOfLines={1}>
            {title ?? "会话"}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>
              {phaseLabel(phase)}
            </Text>
            {isGenerating ? <Badge label="生成中…" tone="running" /> : null}
          </View>
        </View>

        {hasMore ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="拉取更早历史"
            onPress={() => void loadOlderHistory()}
            hitSlop={8}
            style={{ padding: metrics.space.xs }}
          >
            <RefreshIcon size={16} color={colors.textSecondary} />
          </Pressable>
        ) : null}
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <FlatList<ChatRowModel<PendingCard>>
          inverted
          data={rows}
          keyExtractor={(row) => row.key}
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingHorizontal: metrics.space.lg,
            paddingTop: metrics.space.md,
            paddingBottom: COMPOSER_CLEARANCE,
          }}
          onEndReachedThreshold={0.25}
          onEndReached={() => {
            if (hasMore && !loadingHistory) void loadOlderHistory();
          }}
          ListEmptyComponent={
            <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center" }}>
              <Text style={text(metrics.font.small, { color: colors.textTertiary, textAlign: "center" })}>
                还没有消息。在下方输入框发送指令开始。
              </Text>
            </View>
          }
          ListFooterComponent={
            <View style={{ paddingVertical: metrics.space.md, alignItems: "center" }}>
              {loadingHistory ? (
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
                  正在加载更早的历史消息…
                </Text>
              ) : hasMore ? (
                <Pressable onPress={() => void loadOlderHistory()} hitSlop={8}>
                  <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>
                    ↑ 点击加载更早历史
                  </Text>
                </Pressable>
              ) : (
                <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>
                  已是最早的消息
                </Text>
              )}
            </View>
          }
          renderItem={({ item: row }) => {
            if (row.kind === "streaming") {
              return (
                <StreamingBubble
                  text={row.text}
                  reasoningText={row.reasoningText}
                  stopping={stopping}
                  onStop={() => void stopCurrentSession()}
                  onOpenReasoning={(r) => setSelectedReasoning(r)}
                />
              );
            }

            if (row.kind === "pending") {
              return (
                <View style={{ marginVertical: metrics.space.xs }}>
                  <PendingCardView
                    card={row.card}
                    compact
                    onApprove={(val) => void respondApproval(row.card.pendingId, val)}
                    onAnswer={(answers) => void respondQuestion(row.card.pendingId, answers)}
                  />
                </View>
              );
            }

            return <ChatItemView item={row.item} onOpenTool={setSelectedTool} />;
          }}
        />

        {/* Floating Composer */}
        <CodexComposer
          value={command}
          onChange={setCommand}
          onSend={() => void handleSend("queue")}
          onPlus={() => setSteerSheetOpen(true)}
          onMic={() => void handleSend("steer")}
          placeholder={isGenerating ? "追加指令（排队执行）…" : "发送消息…"}
          sending={sending}
          bottomInset={BOTTOM_INSET}
        />
      </KeyboardAvoidingView>

      {/* Tool Call Inspection Sheet */}
      <ToolDetailSheet
        item={selectedTool}
        visible={selectedTool !== null}
        onClose={() => setSelectedTool(null)}
        bottomInset={BOTTOM_INSET}
      />

      {/* Thinking Chain Inspection Sheet */}
      <ThinkingDetailSheet
        content={selectedReasoning ?? ""}
        visible={selectedReasoning !== null}
        onClose={() => setSelectedReasoning(null)}
        bottomInset={BOTTOM_INSET}
      />

      {/* Steer / Mode Sheet */}
      <CodexSheet
        visible={steerSheetOpen}
        onClose={() => setSteerSheetOpen(false)}
        title="发送模式"
        subtitle="选择如何投递这条指令"
        bottomInset={BOTTOM_INSET}
        scroll={false}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <View style={{ gap: 4 }}>
            <Text style={text(metrics.font.body, { weight: "600", color: colors.text })}>
              打断并引导 (Steer)
            </Text>
            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>
              立即打断电脑端当前正在执行的回合，优先处理你刚才输入的内容。
            </Text>
          </View>
          <ActionButton
            label="立即打断并发送"
            variant="primary"
            disabled={command.trim().length === 0}
            onPress={() => void handleSend("steer")}
          />
          <ActionButton
            label="取消"
            variant="secondary"
            onPress={() => setSteerSheetOpen(false)}
          />
        </View>
      </CodexSheet>
    </View>
  );
}

function ChatItemView({
  item,
  onOpenTool,
}: {
  item: ChatItem;
  onOpenTool: (tool: ChatToolItem) => void;
}) {
  const colors = useCodexColors();
  switch (item.kind) {
    case "user":
      return <UserBubble text={item.text} time={item.time} truncated={item.truncated} />;
    case "assistant":
      return <AssistantBubble text={item.text} time={item.time} truncated={item.truncated} />;
    case "tool":
      return <ToolCallPill item={item as ChatToolItem} onPress={onOpenTool} />;
    case "notice":
      return <NoticeBubble content={item.text} />;
    case "unknown":
    default:
      return (
        <View style={{ alignSelf: "flex-start", maxWidth: "88%", marginVertical: 4 }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, mono: true })}>
            [系统事件 · {item.kind === "unknown" ? item.eventType : "unknown"}]
          </Text>
        </View>
      );
  }
}
