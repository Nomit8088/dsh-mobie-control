import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { OFFLINE_OUTBOX_LIMITS } from "../store/platform-outbox.ts";
import type { OfflinePlatformHistory, OfflinePlatformTruncationReason, SessionReader } from "../store/platform-recent.ts";
import type { PlatformScope } from "../store/platform-scope.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import { messageRunEdges } from "../chat/message-runs.ts";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { CodexComposer, ComposerIconButton } from "../ui/codex/Composer.tsx";
import { copyOrShareText } from "../ui/codex/copy-text.ts";
import { InfoIcon } from "../ui/codex/icons.tsx";
import { TopBarBackButton } from "../ui/codex/TopBar.tsx";
import { SessionConnectionDetails, SessionSync } from "./platform-chat/SessionSync.tsx";
import { OfflineOutboxBar } from "../ui/codex/OfflineOutboxBar.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { useKeyboardOpen, useLayoutFrame } from "../ui/hooks/useLayoutFrame.ts";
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
  const keyboardOpen = useKeyboardOpen();
  const frame = useLayoutFrame();
  const { reduceMotion } = useTheme();
  const [details, setDetails] = useState(false);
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
  const copyText = async (value: string) => {
    const copied = await copyOrShareText(value, { clipboard: pluginClipboard }) === "copied";
    if (mounted.current) showToast(copied ? "已复制到剪贴板" : "复制失败，请尝试选取较短的内容", copied ? "success" : "error");
    return copied;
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
    if (!offlineQueue || !platformOutbox || !scope || !sessionId || !value.trim()) return;
    const result = platformOutbox.enqueue(scope, sessionId, value, registrationEpoch);
    if (result.ok) {
      changeText("");
      showToast("已加入本机待发，仍需确认发送", "info");
    } else if (result.reason === "too-long") {
      showToast(`单条消息最多 ${OFFLINE_OUTBOX_LIMITS.maxTextChars} 字`, "warn");
    } else if (result.reason === "limit-reached") {
      showToast("离线待发队列已达上限，请先清理部分消息", "warn");
    } else if (result.reason === "unauthorized") {
      showToast("当前账号或绑定状态不支持离线暂存", "warn");
    }
  };
  const editQueued = (itemId: string, nextText: string) => {
    if (!platformOutbox || !scope || !sessionId) return false;
    const result = platformOutbox.update(scope, sessionId, itemId, nextText);
    if (!result.ok) {
      showToast(result.reason === "too-long" ? "内容超出长度限制" : "未能更新离线待发消息", "warn");
    }
    return result.ok;
  };
  const removeQueued = (itemId: string) => {
    if (!platformOutbox || !scope || !sessionId) return;
    platformOutbox.remove(scope, sessionId, itemId);
  };

  const connecting = status === "connecting" || status === "syncing";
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
        <TopBarBackButton label="返回会话列表" onPress={onBack} />
        <SessionAvatar status={status === "draft" ? "idle" : connecting ? "connecting" : "disconnected"} />
        <View style={{ flex: 1, minWidth: 0, paddingVertical: metrics.space.xs, justifyContent: "center" }}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
            {title}
          </Text>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>{sessionContext}</Text>
        </View>
        <ComposerIconButton label="查看连接详情" onPress={() => setDetails(true)}>
          <InfoIcon size={19} color={colors.text} />
        </ComposerIconButton>
      </View>
      <KeyboardViewport>
        <MessageColumn>
        <View style={{ flex: 1 }}>
          {history && messages?.length ? <>
            <SessionSync status={status} cached onRetry={onRetry} />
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
              ListFooterComponent={
                history.partial ? <Hint style={{ textAlign: "center" }}>仅显示部分记录，连接后可查看完整历史</Hint> : undefined
              }
              renderItem={({ item, index }) => <ChatMessageRow item={item} linksEnabled={false} onCopyText={copyText}
                truncationLabel={item.truncationLabel}
                runEdges={messageRunEdges(runRoles, index, true)} />}
            />
          </> : <SessionSync status={status} onDetails={() => setDetails(true)} onRetry={onRetry} />}
          {!!messages?.length && away && <ActionButton label="回到最新" style={{ position: "absolute", right: metrics.space.lg, bottom: metrics.space.sm }}
            onPress={() => { dragged.current = true; transcript.current?.scrollToOffset({ offset: 0, animated: !reduceMotion }); }} />}
        </View>
        {platformOutbox && scope && sessionId && <OfflineOutboxBar mode="offline" items={outboxItems} onEdit={editQueued} onRemove={removeQueued}
          keyboardOpen={keyboardOpen} short={frame.landscape}
          onMove={(id, target) => platformOutbox.move(scope, sessionId, id, target)} />}
        <CodexComposer
          value={value}
          onChange={changeText}
          onSend={queueMessage}
          inputLabel={offlineQueue ? "离线待发消息输入框" : "平台会话消息"}
          sendKind={offlineQueue ? "draft" : "editing"} sendLabel={offlineQueue ? "加入本机待发" : "恢复后手动发送"}
          placeholder={resumeDraft ? "可继续编辑…" : offlineQueue ? "可离线编辑…" : "暂不可编辑"}
          disabled={!offlineQueue && !resumeDraft}
          canSend={offlineQueue && value.trim().length > 0}
          sending={false}
          maxLength={resumeDraft && reader.draft ? reader.draft.limit : OFFLINE_OUTBOX_LIMITS.maxTextChars}
          bottomInset={insets.bottom}
          accessory={(resumeDraft || offlineQueue) && <Text style={text(fonts.tiny, { color: colors.textSecondary, textAlign: "center", paddingHorizontal: metrics.space.md })}>
            {status === "draft" ? "加入待发或清空输入后，返回实时会话" : resumeDraft && reader?.draft?.rich ? "仅可编辑正文，恢复后请核对完整草稿" :
              resumeDraft ? "临时保留在本机，恢复后由你确认发送" : "可先编辑，恢复后由你确认发送"}
          </Text>}
        />
        </MessageColumn>
      </KeyboardViewport>
      {details && <SessionConnectionDetails status={status} context={sessionContext} partial={history?.partial} onClose={() => setDetails(false)} />}
      <ToastHost bottomOffset={insets.bottom + 84} />
    </View>
  );
}
