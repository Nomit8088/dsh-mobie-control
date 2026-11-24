import { useEffect, useMemo, useRef } from "react";
import { ActivityIndicator, FlatList, Share, Text, View } from "react-native";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { OfflinePlatformHistory } from "../store/platform-recent.ts";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { ComposerIconButton } from "../ui/codex/Composer.tsx";
import { copyOrShareText } from "../ui/codex/copy-text.ts";
import { ChevronLeftIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

export type SessionRecoveryStatus = "connecting" | "offline" | "failed";

export function PlatformCachedChatScreen({ title, computer, workspace, history, status, onBack, onRetry }: {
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
  const connecting = status === "connecting";
  const statusLabel = connecting ? `正在连接到 ${computer}…` : status === "offline" ? `${computer} 离线` : "暂时无法恢复会话";
  const messages = useMemo(() => history?.messages.map((message, index) => ({
    id: String(index), seq: index, kind: message.role, text: message.text, time: message.time ?? 0,
    ...(message.truncated && { truncated: true }),
  })).reverse(), [history]);
  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: colors.bg }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.sm,
      paddingVertical: metrics.space.xs, backgroundColor: colors.bgHeader, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <ComposerIconButton label="返回会话列表" onPress={onBack}><ChevronLeftIcon size={18} color={colors.text} /></ComposerIconButton>
      <SessionAvatar status={connecting ? "connecting" : "disconnected"} />
      <View style={{ flex: 1, minWidth: 0, paddingVertical: metrics.space.xs }}>
        <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>{title}</Text>
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>
          {[computer, workspace, history && "本机缓存 · 只读"].filter(Boolean).join(" · ")}
        </Text>
      </View>
    </View>
    {history ? <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm }}>
        {connecting && <ActivityIndicator size="small" color={colors.warn} />}
        <Hint accessibilityLiveRegion="polite" style={{ flex: 1 }}>{statusLabel}</Hint>
        {!connecting && <ActionButton label="重试" variant="secondary" onPress={onRetry} />}
      </View>
      <FlatList inverted data={messages} keyExtractor={item => item.id} style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.lg, paddingBottom: metrics.space.lg + insets.bottom, gap: metrics.space.md }}
        ListEmptyComponent={<Hint>本机没有可显示的消息</Hint>}
        ListFooterComponent={history.partial ? <Hint>这里显示最近缓存的文字消息。连接后可读取完整历史。</Hint> : undefined}
        renderItem={({ item }) => <ChatMessageRow item={item} linksEnabled={false} onCopyText={copyText} />} />
    </> : <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xxl, gap: metrics.space.md }}>
      {connecting && <ActivityIndicator size="large" color={colors.warn} />}
      <Text accessibilityLiveRegion="polite" style={text(fonts.body, { color: colors.text, weight: "500", textAlign: "center" })}>{statusLabel}</Text>
      {!connecting && <>
        <Hint>此会话的历史尚未缓存</Hint>
        <ActionButton label="重新连接" variant="secondary" onPress={onRetry} />
      </>}
    </View>}
    <ToastHost bottomOffset={insets.bottom + 24} />
  </View>;
}
