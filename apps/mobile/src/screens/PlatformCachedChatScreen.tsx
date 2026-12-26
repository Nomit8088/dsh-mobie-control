import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Share, StyleSheet, Text, View } from "react-native";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { OFFLINE_OUTBOX_LIMITS } from "../store/platform-outbox.ts";
import type { OfflinePlatformHistory, OfflinePlatformTruncationReason, SessionReader } from "../store/platform-recent.ts";
import type { PlatformScope } from "../store/platform-scope.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import { sessionAvatarRing } from "../ui/brand/session-avatar-status.ts";
import { messageRunEdges } from "../chat/message-runs.ts";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { CodexComposer, ComposerIconButton } from "../ui/codex/Composer.tsx";
import { copyOrShareText } from "../ui/codex/copy-text.ts";
import { RefreshIcon } from "../ui/codex/icons.tsx";
import { TopBarBackButton } from "../ui/codex/TopBar.tsx";
import { IndeterminateBar, PulseView } from "../ui/codex/Motion.tsx";
import { OfflineOutboxBar } from "../ui/codex/OfflineOutboxBar.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

export type SessionRecoveryStatus = "connecting" | "syncing" | "refreshing" | "offline" | "phoneOffline" | "failed" | "draft";

const noOutboxSub = () => () => {};
const EMPTY_OUTBOX_SNAPSHOT = { revision: 0, totalItems: 0 } as const;
const emptyOutboxSnap = () => EMPTY_OUTBOX_SNAPSHOT;

function offlineTruncationLabel(truncated?: boolean, truncatedBy?: OfflinePlatformTruncationReason): string | undefined {
  if (!truncated) return undefined;
  if (truncatedBy === "cache") return "本机缓存容量有限，已保存部分 · 连接后可查看完整正文";
  if (truncatedBy === "source") return "源消息过长 · 已截断，请在电脑端查看全文";
  return "内容已截断 · 连接后可核对完整正文";
}

export function PlatformCachedChatScreen({
  sessionId,
  scope,
  registrationEpoch,
  title,
  computer,
  workspace,
  history,
  reader,
  status,
  draftText,
  setDraftText,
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
  reader?: SessionReader | undefined;
  status: SessionRecoveryStatus;
  draftText: string;
  setDraftText: (text: string) => void;
  onBack: () => void;
  onRetry: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const { resolvedScheme, reduceMotion } = useTheme();
  const showToast = useAppStore((state) => state.showToast);
  const pluginClipboard = useAppStore((state) => state.deps.pluginClipboard);
  const platformOutbox = useAppStore((state) => state.deps.platformOutbox);
  const outboxSnap = useSyncExternalStore(
    platformOutbox?.subscribe ?? noOutboxSub,
    platformOutbox?.getSnapshot ?? emptyOutboxSnap,
  );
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
  const [editing, setEditing] = useState(() => reader?.draft?.text);
  const resumeDraft = editing !== undefined && reader?.draft !== undefined && status !== "draft";
  const canQueue = Boolean(platformOutbox && scope && sessionId);
  const offlineQueue = canQueue && !(resumeDraft && reader?.draft?.rich);
  const value = resumeDraft ? editing : offlineQueue ? draftText : "";
  const changeText = (text: string) => {
    if (resumeDraft && reader?.draft) { reader.draft.text = text; setEditing(text); }
    else setDraftText(text);
  };
  const queueMessage = () => {
    if (!offlineQueue || !platformOutbox || !scope || !sessionId) return;
    const result = platformOutbox.enqueue(scope, sessionId, value, registrationEpoch);
    if (result.ok) {
      changeText("");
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

  const connecting = status === "connecting" || status === "syncing";
  // The cached reader mirrors the live chat page: same title bar, transcript and composer.
  // Connecting only adds the avatar ring, a sweeping hairline and the header status text.
  const statusLabel = status === "phoneOffline" ? "等待手机网络恢复" : status === "refreshing" ? "电脑正在恢复平台连接" : status === "draft" ? "已连接 · 正在编辑离线草稿"
    : status === "syncing" ? "已连接 · 正在同步消息" : connecting ? "正在重新连接…" : status === "offline" ? "电脑离线" : "暂时无法恢复会话";
  const sessionContext = [computer, workspace].filter(Boolean).join(" / ");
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
          truncationLabel: offlineTruncationLabel(message.truncated, message.truncatedBy),
        }))
        .reverse(),
    [history],
  );
  const transcript = useRef<FlatList<NonNullable<typeof messages>[number]>>(null);
  const restoring = useRef(reader?.offset ?? 0);
  const dragged = useRef(false);
  const [away, setAway] = useState(false);
  const runRoles = useMemo(() => messages?.map((message) => message.kind) ?? [], [messages]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.xs,
          paddingHorizontal: metrics.space.sm,
          paddingVertical: metrics.space.xs,
          backgroundColor: colors.bg,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
          zIndex: 1,
        }}
      >
        <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom: -1 }}>
          <IndeterminateBar active={connecting} color={sessionAvatarRing("connecting", resolvedScheme)} />
        </View>
        <TopBarBackButton label="返回会话列表" onPress={onBack} />
        <SessionAvatar status={connecting ? "connecting" : "disconnected"} />
        <View style={{ flex: 1, minWidth: 0, paddingVertical: metrics.space.xs, justifyContent: "center" }}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
            {title}
          </Text>
          <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", columnGap: metrics.space.xs }}>
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>{sessionContext}</Text>
            <PulseView active={connecting} minOpacity={0.4} duration={800}>
              <Text style={text(fonts.tiny, { color: connecting ? colors.textSecondary : colors.warn })}>{`· ${statusLabel}`}</Text>
            </PulseView>
          </View>
        </View>
        {connecting || status === "draft" ? (
          // Keeps the title width identical to the live page so nothing shifts once the session opens.
          <ComposerIconButton label="会话详情，连接后可用" disabled onPress={() => {}}>
            <Text style={text(fonts.large, { color: colors.textSecondary, weight: "600" })}>⋯</Text>
          </ComposerIconButton>
        ) : (
          <ComposerIconButton label="重新连接" onPress={onRetry}>
            <RefreshIcon size={18} color={colors.textSecondary} />
          </ComposerIconButton>
        )}
      </View>
      <KeyboardViewport>
        <MessageColumn>
        <View style={{ flex: 1 }}>
          {history ? (
            <FlatList ref={transcript} onScroll={({ nativeEvent }) => {
              const offset = Math.max(0, nativeEvent.contentOffset.y);
              setAway(offset > 112);
              if (reader && dragged.current) { reader.offset = offset; delete reader.anchor; }
            }} scrollEventThrottle={64}
              onScrollBeginDrag={() => { dragged.current = true; }}
              onContentSizeChange={(_, height) => {
                if (dragged.current || !restoring.current || !height) return;
                transcript.current?.scrollToOffset({ offset: restoring.current, animated: false });
                restoring.current = 0;
              }}
              inverted
              data={messages}
              keyExtractor={(item) => item.id}
              style={{ flex: 1 }}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                paddingHorizontal: metrics.space.lg,
                paddingVertical: metrics.space.sm,
                gap: metrics.space.md,
              }}
              ListEmptyComponent={<Hint>本机没有可显示的消息</Hint>}
              ListFooterComponent={
                history.partial ? <Hint style={{ textAlign: "center" }}>这里显示最近缓存的文字消息（最多 60 条，单条约 32KB），连接后可读取完整历史</Hint> : undefined
              }
              renderItem={({ item, index }) => <ChatMessageRow item={item} linksEnabled={false} onCopyText={copyText}
                truncationLabel={item.truncationLabel}
                runEdges={messageRunEdges(runRoles, index, true)} />}
            />
          ) : (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xxl, gap: metrics.space.md }}>
              <Text accessibilityLiveRegion="polite" style={text(fonts.body, { color: colors.textSecondary, textAlign: "center" })}>
                {status === "syncing" ? "正在同步会话消息…" : connecting ? `正在连接到 ${computer}…` : "此会话的历史尚未缓存"}
              </Text>
              {!connecting && status !== "draft" && <ActionButton label="重新连接" variant="secondary" onPress={onRetry} />}
            </View>
          )}
          {history && away && <ActionButton label="回到最新" style={{ position: "absolute", right: metrics.space.lg, bottom: metrics.space.sm }}
            onPress={() => { dragged.current = true; transcript.current?.scrollToOffset({ offset: 0, animated: !reduceMotion }); }} />}
        </View>
        {canQueue && <OfflineOutboxBar mode="offline" items={outboxItems} onEdit={editQueued} onRemove={removeQueued} />}
        <CodexComposer
          value={value}
          onChange={changeText}
          onSend={queueMessage}
          inputLabel={offlineQueue ? "离线待发消息输入框" : "平台会话消息"}
          sendLabel={offlineQueue ? "加入离线待发" : "发送消息"}
          placeholder={resumeDraft ? "可继续编辑，恢复后发送…" : offlineQueue ? "离线编辑，联网后确认发送…" : `${computer} 离线`}
          disabled={!offlineQueue && !resumeDraft}
          canSend={offlineQueue && value.trim().length > 0}
          sending={false}
          maxLength={resumeDraft && reader.draft ? reader.draft.limit : OFFLINE_OUTBOX_LIMITS.maxTextChars}
          bottomInset={insets.bottom}
          accessory={resumeDraft ? <Text style={text(fonts.micro, { color: colors.textTertiary, paddingHorizontal: metrics.space.md })}>
            {reader?.draft?.rich ? "暂时只编辑正文，连接恢复后请核对完整草稿" : "临时保留在手机内存中，恢复后需手动发送"}
          </Text> : offlineQueue ? (
            <Text style={text(fonts.micro, { color: colors.textTertiary, paddingHorizontal: metrics.space.md })}>
              {status === "draft" ? "加入离线待发或清空输入后返回实时会话，消息仍需确认发送" : "仅加密保存在本机，恢复连接后需手动确认发送"}
            </Text>
          ) : undefined}
        />
        </MessageColumn>
      </KeyboardViewport>
      <ToastHost bottomOffset={insets.bottom + 84} />
    </View>
  );
}
