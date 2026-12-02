import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, FlatList, Share, Text, TextInput, View } from "react-native";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { OFFLINE_OUTBOX_LIMITS } from "../store/platform-outbox.ts";
import type { OfflinePlatformHistory } from "../store/platform-recent.ts";
import type { PlatformScope } from "../store/platform-scope.ts";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { ComposerIconButton } from "../ui/codex/Composer.tsx";
import { copyOrShareText } from "../ui/codex/copy-text.ts";
import { ChevronLeftIcon } from "../ui/codex/icons.tsx";
import { OfflineOutboxBar } from "../ui/codex/OfflineOutboxBar.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

export type SessionRecoveryStatus = "connecting" | "offline" | "failed";

const noOutboxSub = () => () => {};
const EMPTY_OUTBOX_SNAPSHOT = { revision: 0, totalItems: 0 } as const;
const emptyOutboxSnap = () => EMPTY_OUTBOX_SNAPSHOT;

export function PlatformCachedChatScreen({
  sessionId,
  scope,
  registrationEpoch,
  title,
  computer,
  workspace,
  history,
  status,
  onBack,
  onRetry,
}: {
  sessionId?: string | undefined;
  scope?: PlatformScope | null | undefined;
  registrationEpoch?: number | undefined;
  title: string;
  computer: string;
  workspace?: string | undefined;
  history: OfflinePlatformHistory | null;
  status: SessionRecoveryStatus;
  onBack: () => void;
  onRetry: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const showToast = useAppStore((state) => state.showToast);
  const pluginClipboard = useAppStore((state) => state.deps.pluginClipboard);
  const platformOutbox = useAppStore((state) => state.deps.platformOutbox);
  const outboxSnap = useSyncExternalStore(
    platformOutbox?.subscribe ?? noOutboxSub,
    platformOutbox?.getSnapshot ?? emptyOutboxSnap,
  );
  const [draftText, setDraftText] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pluginClipboard?.retire();
    };
  }, [pluginClipboard]);
  const copyText = (value: string) => {
    void copyOrShareText(value, {
      clipboard: pluginClipboard,
      share: (message) => Share.share({ message }),
    }).then((outcome) => {
      if (!mounted.current) return;
      if (outcome === "copied") showToast("已复制到剪贴板", "success");
      else if (outcome === "failed") showToast("复制失败", "error");
    });
  };
  const outboxItems = useMemo(
    () => (platformOutbox && scope && sessionId ? platformOutbox.getItems(scope, sessionId) : []),
    [outboxSnap.revision, platformOutbox, scope, sessionId],
  );
  const canQueue = Boolean(platformOutbox && scope && sessionId);
  const queueMessage = () => {
    if (!platformOutbox || !scope || !sessionId) return;
    const result = platformOutbox.enqueue(scope, sessionId, draftText, registrationEpoch);
    if (result.ok) {
      setDraftText("");
      showToast("已加入本机离线待发，联网后需确认发送", "success");
    } else if (result.reason === "too-long") {
      showToast(`单条消息最多 ${OFFLINE_OUTBOX_LIMITS.maxTextChars} 字`, "warn");
    } else if (result.reason === "limit-reached") {
      showToast("离线待发队列已达上限，请先清理部分消息", "warn");
    } else if (result.reason === "unauthorized") {
      showToast("当前账号或绑定状态不支持离线暂存", "warn");
    }
  };
  const editQueued = (itemId: string, nextText: string) => {
    if (!platformOutbox || !scope || !sessionId) return;
    const result = platformOutbox.update(scope, sessionId, itemId, nextText);
    if (!result.ok) {
      showToast(result.reason === "too-long" ? "内容超出长度限制" : "未能更新离线待发消息", "warn");
    }
  };
  const removeQueued = (itemId: string) => {
    if (!platformOutbox || !scope || !sessionId) return;
    platformOutbox.remove(scope, sessionId, itemId);
  };

  const connecting = status === "connecting";
  const statusLabel = connecting ? `正在连接到 ${computer}…` : status === "offline" ? `${computer} 离线` : "暂时无法恢复会话";
  const messages = useMemo(
    () =>
      history?.messages
        .map((message, index) => ({
          id: String(index),
          seq: index,
          kind: message.role,
          text: message.text,
          time: message.time ?? 0,
          ...(message.truncated && { truncated: true }),
        }))
        .reverse(),
    [history],
  );
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.sm,
          paddingHorizontal: metrics.space.sm,
          paddingVertical: metrics.space.xs,
          backgroundColor: colors.bgHeader,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <ComposerIconButton label="返回会话列表" onPress={onBack}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </ComposerIconButton>
        <SessionAvatar status={connecting ? "connecting" : "disconnected"} />
        <View style={{ flex: 1, minWidth: 0, paddingVertical: metrics.space.xs }}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
            {title}
          </Text>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>
            {[computer, workspace, history && "本机缓存"].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </View>
      <KeyboardViewport>
        <MessageColumn>
        <View style={{ flex: 1 }}>
          {history ? (
            <>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: metrics.space.sm,
                  paddingHorizontal: metrics.space.lg,
                  paddingVertical: metrics.space.sm,
                }}
              >
                {connecting && <ActivityIndicator size="small" color={colors.warn} />}
                <Hint accessibilityLiveRegion="polite" style={{ flex: 1 }}>
                  {statusLabel}
                </Hint>
                {!connecting && <ActionButton label="重试" variant="secondary" onPress={onRetry} />}
              </View>
              <FlatList
                inverted
                data={messages}
                keyExtractor={(item) => item.id}
                style={{ flex: 1 }}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{
                  paddingHorizontal: metrics.space.lg,
                  paddingTop: metrics.space.lg,
                  paddingBottom: metrics.space.lg,
                  gap: metrics.space.md,
                }}
                ListEmptyComponent={<Hint>本机没有可显示的消息</Hint>}
                ListFooterComponent={
                  history.partial ? <Hint>这里显示最近缓存的文字消息。连接后可读取完整历史。</Hint> : undefined
                }
                renderItem={({ item }) => <ChatMessageRow item={item} linksEnabled={false} onCopyText={copyText} />}
              />
            </>
          ) : (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xxl, gap: metrics.space.md }}>
              {connecting && <ActivityIndicator size="large" color={colors.warn} />}
              <Text accessibilityLiveRegion="polite" style={text(fonts.body, { color: colors.text, weight: "500", textAlign: "center" })}>
                {statusLabel}
              </Text>
              {!connecting && (
                <>
                  <Hint>此会话的历史尚未缓存</Hint>
                  <ActionButton label="重新连接" variant="secondary" onPress={onRetry} />
                </>
              )}
            </View>
          )}
        </View>
        {canQueue && (
          <>
            <OfflineOutboxBar mode="offline" items={outboxItems} onEdit={editQueued} onRemove={removeQueued} />
            <View
              style={{
                borderTopWidth: 1,
                borderTopColor: colors.border,
                backgroundColor: colors.bgHeader,
                paddingHorizontal: metrics.space.lg,
                paddingTop: metrics.space.sm,
                paddingBottom: insets.bottom + metrics.space.sm,
                gap: metrics.space.xs,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "flex-end", gap: metrics.space.sm }}>
                <TextInput
                  accessibilityLabel="离线待发消息输入框"
                  multiline
                  maxLength={OFFLINE_OUTBOX_LIMITS.maxTextChars}
                  value={draftText}
                  onChangeText={setDraftText}
                  placeholder="离线编辑消息，联网后确认发送…"
                  placeholderTextColor={colors.textTertiary}
                  style={{
                    flex: 1,
                    color: colors.text,
                    fontSize: fonts.body,
                    borderColor: colors.border,
                    borderWidth: 1,
                    borderRadius: 12,
                    backgroundColor: colors.bgRow,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: metrics.space.sm,
                    minHeight: 42,
                    maxHeight: 112,
                  }}
                />
                <ActionButton
                  label="加入待发"
                  size="sm"
                  variant="primary"
                  disabled={draftText.trim().length === 0}
                  onPress={queueMessage}
                />
              </View>
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                离线暂存仅保存在本机加密存储中，恢复连接后需手动确认发送，绝不会自动发送。
              </Text>
            </View>
          </>
        )}
        </MessageColumn>
      </KeyboardViewport>
      <ToastHost bottomOffset={insets.bottom + 84} />
    </View>
  );
}
