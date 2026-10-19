/**
 * ChatScreen: durable messages + transient assistant stream + tool cards +
 * inline approval/question cards + queue / steer / stop composer +
 * pull-older-history pagination.
 *
 * Protocol rules reflected here:
 * - the streaming row is transient (never a durable message); stop keeps it
 *   until the computer confirms (no local optimistic delete);
 * - rows are produced by `buildChatRows` so the streaming row only exists while
 *   `isStreamingVisible` holds (a settled row must not render twice, §5.3);
 * - the single stop entry point lives in the top bar and is driven by
 *   `chatTurnActive`, so it survives a reconnect mid-tool (A10);
 * - "queue" and "steer" are separate actions with different copy; steer is not
 *   cancel (protocol §5.3);
 * - truncated content is marked, unknown event types get a placeholder;
 * - older history is loaded with session/history(beforeSeq) on scroll-to-top.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, StatusBar, Text, View } from "react-native";

import { buildChatRows, chatTurnActive, type ChatRowModel } from "../chat/index.ts";
import type { ChatItem, ChatToolItem } from "../contracts/chat.ts";
import {
  formatClock,
  pendingCardTitle,
  phaseLabel,
  type PendingCard,
} from "../store/logic.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { prepareOutgoingText } from "../store/store.ts";
import { monoTextStyle, surfaceStyle, textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuButton, NeuIconButton } from "../ui/neu/buttons.tsx";
import { NeuInput } from "../ui/neu/NeuInput.tsx";
import { NeuSheet } from "../ui/neu/NeuSheet.tsx";
import { NeuStreamingBubble, NeuBubble } from "../ui/neu/NeuBubble.tsx";
import { NeuBadge, NeuCard, NeuHintText } from "../ui/neu/primitives.tsx";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { ScreenScaffold } from "../ui/components/ScreenScaffold.tsx";
import { ToolCard } from "../ui/components/ToolCard.tsx";
import { useNow } from "../ui/hooks/useNow.ts";

type ChatRow = ChatRowModel<PendingCard>;

const RECENT_CLOSED_MS = 5 * 60_000;

export function ChatScreen() {
  const { tokens } = useTheme();
  // safe-area-context removed for the P2 Windows build; approximate insets.
  const topInset = StatusBar.currentHeight ?? 0;
  const bottomInset = 12;
  const now = useNow(15_000);
  const phase = useAppStore((state) => state.phase);
  const activeSessionId = useAppStore((state) => state.activeSessionId);
  const title = useAppStore((state) => state.activeSessionTitle);
  const chat = useAppStore((state) => state.chat);
  const pending = useAppStore((state) => state.pending);
  const sending = useAppStore((state) => state.sending);
  const sendError = useAppStore((state) => state.sendError);
  const sendHint = useAppStore((state) => state.sendHint);
  const stopping = useAppStore((state) => state.stopping);
  const loadingHistory = useAppStore((state) => state.loadingHistory);
  const lastSendAttempt = useAppStore((state) => state.lastSendAttempt);
  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const closeSession = useAppStore((state) => state.closeSession);
  const loadOlderHistory = useAppStore((state) => state.loadOlderHistory);
  const sendChatMessage = useAppStore((state) => state.sendChatMessage);
  const retryLastSend = useAppStore((state) => state.retryLastSend);
  const stopCurrentSession = useAppStore((state) => state.stopCurrentSession);
  const clearStopping = useAppStore((state) => state.clearStopping);
  const respondApproval = useAppStore((state) => state.respondApproval);
  const respondQuestion = useAppStore((state) => state.respondQuestion);
  const [text, setText] = useState("");
  const [localError, setLocalError] = useState<string | undefined>(undefined);
  const [steerVisible, setSteerVisible] = useState(false);
  const listRef = useRef<FlatList<ChatRow> | null>(null);

  const activePending = useMemo(
    () =>
      Object.values(pending).filter(
        (card) =>
          card.sessionId === activeSessionId &&
          (card.status === "pending" ||
            card.status === "submitting" ||
            card.status === "submitted" ||
            (card.closedAt !== undefined && now - card.closedAt < RECENT_CLOSED_MS)),
      ),
    [pending, activeSessionId, now],
  );

  // The stop affordance must not depend on the streaming row being visible:
  // after a reconnect/reopen the turn is only visible as a running tool card,
  // and a settled-but-retained stream row is hidden by the display rules (A10).
  const turnActive = chatTurnActive(chat);

  useEffect(() => {
    if (stopping && !turnActive) clearStopping();
  }, [stopping, turnActive, clearStopping]);

  // Rows come from the reducer's display rules so a settled assistant row is
  // never rendered twice (protocol §5.3): the streaming row exists only while
  // `isStreamingVisible` is true.
  const rows = useMemo<ChatRow[]>(() => buildChatRows(chat, activePending), [chat, activePending]);

  const hasMore = chat?.hasMore ?? false;
  const pendingTotal = activePending.filter(
    (card) => card.status === "pending" || card.status === "submitting",
  ).length;

  function handleBack(): void {
    void closeSession();
    back();
  }

  async function handleSend(mode: "queue" | "steer"): Promise<void> {
    const prepared = prepareOutgoingText(text);
    if (!prepared.ok) {
      setLocalError(prepared.reason);
      return;
    }
    setLocalError(undefined);
    const ok = await sendChatMessage(prepared.text, mode);
    if (ok) {
      setText("");
      setSteerVisible(false);
    }
  }

  return (
    <ScreenScaffold
      title={title ?? "会话"}
      subtitle={`${phaseLabel(phase)}${turnActive ? " · 生成中" : ""}`}
      onBack={handleBack}
      backLabel="返回会话列表"
      right={
        <>
          {/* Single stop entry point (A10): independent of the streaming row so
              the round stays cancellable while a tool runs after a reconnect. */}
          {turnActive ? (
            <NeuButton
              variant="danger"
              size="sm"
              loading={stopping}
              disabled={stopping}
              onPress={() => void stopCurrentSession()}
              accessibilityLabel="停止当前回合"
              accessibilityHint="只取消当前回合，不会本地删除消息，等待电脑确认"
            >
              {stopping ? "停止中…" : "停止"}
            </NeuButton>
          ) : null}
          <NeuIconButton
            glyph="✉"
            accessibilityLabel={pendingTotal > 0 ? `审批与提问中心，${String(pendingTotal)} 个待处理` : "审批与提问中心"}
            onPress={() => navigate({ name: "pending" })}
          />
        </>
      }
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={topInset + 64}
      >
        <View style={{ flex: 1, gap: tokens.space.x3 }}>
          {activeSessionId === null ? (
            <NeuCard style={{ gap: tokens.space.x2 }}>
              <NeuHintText>会话已关闭或连接已断开。</NeuHintText>
              <NeuButton variant="secondary" size="sm" onPress={handleBack} accessibilityLabel="返回会话列表">
                返回会话列表
              </NeuButton>
            </NeuCard>
          ) : null}
          <FlatList
            ref={listRef}
            style={{ flex: 1 }}
            inverted
            data={rows}
            keyExtractor={(row) => row.key}
            contentContainerStyle={{ gap: tokens.space.x2, paddingVertical: tokens.space.x2 }}
            onEndReachedThreshold={0.25}
            onEndReached={() => {
              if (hasMore && !loadingHistory) void loadOlderHistory();
            }}
            ListEmptyComponent={
              <View style={{ paddingVertical: tokens.space.x6 }}>
                <Text style={[textStyle(tokens, "sm", { color: tokens.colors.textMuted, textAlign: "center" })]}>
                  还没有消息。发送第一条消息开始对话。
                </Text>
              </View>
            }
            ListFooterComponent={
              <View style={{ paddingVertical: tokens.space.x3, alignItems: "center" }}>
                {loadingHistory ? (
                  <NeuHintText>正在加载更早的历史…</NeuHintText>
                ) : hasMore ? (
                  <NeuButton variant="ghost" size="sm" onPress={() => void loadOlderHistory()} accessibilityLabel="加载更早的历史消息">
                    加载更早的历史
                  </NeuButton>
                ) : (
                  <NeuHintText>已经是最早的消息</NeuHintText>
                )}
              </View>
            }
            renderItem={({ item: row }) => {
              if (row.kind === "streaming") {
                // Text comes from streamingDisplayText via buildChatRows; the
                // reasoning lane is not rendered by the P2 contract.
                return <NeuStreamingBubble text={row.text} />;
              }
              if (row.kind === "pending") {
                return (
                  <PendingCardView
                    card={row.card}
                    compact
                    onApprove={(value) => void respondApproval(row.card.pendingId, value)}
                    onAnswer={(answers) => void respondQuestion(row.card.pendingId, answers)}
                  />
                );
              }
              return <ChatItemRow item={row.item} />;
            }}
          />

          <View
            style={[
              {
                borderRadius: tokens.radius.lg,
                padding: tokens.space.x3,
                paddingBottom: Math.max(tokens.space.x3, bottomInset),
                gap: tokens.space.x2,
                backgroundColor: tokens.colors.bg,
              },
              surfaceStyle(tokens, "raised-lg"),
            ]}
          >
            {sendError !== undefined || localError !== undefined ? (
              <View
                style={[
                  { borderRadius: tokens.radius.sm, padding: tokens.space.x2, gap: tokens.space.x2 },
                  surfaceStyle(tokens, "inset-sm"),
                ]}
              >
                <Text style={textStyle(tokens, "xs", { color: tokens.colors.danger })}>{localError ?? sendError}</Text>
                {lastSendAttempt !== undefined ? (
                  <NeuButton
                    variant="secondary"
                    size="sm"
                    loading={sending}
                    onPress={() => void retryLastSend()}
                    accessibilityLabel="使用同一请求 ID 重试发送"
                    accessibilityHint="协议允许用同一 requestId 和相同内容安全重试"
                  >
                    用同一请求 ID 重试
                  </NeuButton>
                ) : null}
              </View>
            ) : null}
            {sendHint !== undefined && sendError === undefined ? (
              <NeuHintText tone="success">{sendHint}</NeuHintText>
            ) : null}
            <NeuInput
              multiline
              minHeight={56}
              value={text}
              onChangeText={setText}
              placeholder={phase.kind === "ready" ? "给电脑上的 DSH 发消息…" : "连接断开，恢复后可发送"}
              editable={!sending}
              accessibilityLabel="消息输入框"
            />
            <View style={{ flexDirection: "row", gap: tokens.space.x2 }}>
              <NeuButton
                variant="primary"
                style={{ flex: 1 }}
                loading={sending}
                disabled={text.trim().length === 0}
                onPress={() => void handleSend("queue")}
                accessibilityLabel="排队发送"
                accessibilityHint="消息加入当前回合队列，不打断正在执行的任务"
              >
                排队发送
              </NeuButton>
              <NeuButton
                variant="secondary"
                disabled={text.trim().length === 0 || sending}
                onPress={() => setSteerVisible(true)}
                accessibilityLabel="打断并引导"
                accessibilityHint="打断当前回合并立即处理这条消息；不会停止任务"
              >
                打断并引导
              </NeuButton>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>

      <NeuSheet
        visible={steerVisible}
        onClose={() => setSteerVisible(false)}
        title="打断并引导？"
        scroll={false}
      >
        <NeuHintText>
          「打断并引导」（steer）会让电脑端中断当前正在执行的回合，立即处理你这条消息。它 ≠ 停止任务：
          若你只想取消当前回合，请使用顶部的「停止」按钮。
        </NeuHintText>
        <View style={{ flexDirection: "row", gap: tokens.space.x3, marginTop: tokens.space.x3 }}>
          <NeuButton variant="primary" style={{ flex: 1 }} onPress={() => void handleSend("steer")} accessibilityLabel="确认打断并引导">
            确认打断并引导
          </NeuButton>
          <NeuButton variant="secondary" onPress={() => setSteerVisible(false)} accessibilityLabel="取消">
            取消
          </NeuButton>
        </View>
      </NeuSheet>
    </ScreenScaffold>
  );
}

function ChatItemRow({ item }: { item: ChatItem }) {
  const { tokens } = useTheme();
  switch (item.kind) {
    case "user":
      return (
        <NeuBubble variant="user" meta={formatClock(item.time)} truncated={item.truncated === true}>
          {item.text}
        </NeuBubble>
      );
    case "assistant":
      return (
        <NeuBubble variant="assistant" meta={formatClock(item.time)} truncated={item.truncated === true}>
          {item.text}
        </NeuBubble>
      );
    case "tool": {
      const tool = item as ChatToolItem;
      return <ToolCard item={tool} />;
    }
    case "notice":
      return <NeuBubble variant="notice">{item.text}</NeuBubble>;
    case "unknown":
    default:
      return (
        <View style={{ alignSelf: "flex-start", maxWidth: "92%", gap: tokens.space.x1 }}>
          <NeuBubble variant="unknown">
            <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
              <NeuBadge tone="muted">未知事件</NeuBadge>
              <Text style={monoTextStyle(tokens, "xs")}>{item.kind === "unknown" ? item.eventType : "unknown"}</Text>
            </View>
            <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
              电脑端发送了本版本尚不支持的会话事件，已保留占位（不会破坏消息顺序）。
            </Text>
          </NeuBubble>
        </View>
      );
  }
}

/** Small helper used by tests/screens: sort pending cards for the chat list. */
export function sortChatPendingCards(cards: PendingCard[]): PendingCard[] {
  return [...cards].sort((left, right) => left.createdAt - right.createdAt);
}

/** Visible card title for a11y (re-exported to keep single source). */
export function chatPendingTitle(card: PendingCard): string {
  return pendingCardTitle(card);
}
