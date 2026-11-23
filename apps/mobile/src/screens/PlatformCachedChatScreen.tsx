import { useMemo } from "react";
import { ActivityIndicator, FlatList, StatusBar, Text, View } from "react-native";
import type { OfflinePlatformHistory } from "../store/platform-recent.ts";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { ComposerIconButton } from "../ui/codex/Composer.tsx";
import { ChevronLeftIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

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
  const connecting = status === "connecting";
  const statusLabel = connecting ? `正在连接到 ${computer}…` : status === "offline" ? `${computer} 离线` : "暂时无法恢复会话";
  const messages = useMemo(() => history?.messages.map((message, index) => ({
    id: String(index), seq: index, kind: message.role, text: message.text, time: message.time ?? 0,
    ...(message.truncated && { truncated: true }),
  })).reverse(), [history]);
  return <View style={{ flex: 1, paddingTop: StatusBar.currentHeight ?? 24, backgroundColor: colors.bg }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.sm,
      paddingVertical: metrics.space.xs, backgroundColor: colors.bgHeader, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <ComposerIconButton label="返回会话列表" onPress={onBack}><ChevronLeftIcon size={18} color={colors.text} /></ComposerIconButton>
      <SessionAvatar status={connecting ? "connecting" : "disconnected"} />
      <View style={{ flex: 1, minWidth: 0, paddingVertical: metrics.space.xs }}>
        <Text accessibilityRole="header" numberOfLines={1} style={text(metrics.font.header, { color: colors.text, weight: "600" })}>{title}</Text>
        <Text numberOfLines={1} style={text(metrics.font.small, { color: colors.textSecondary })}>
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
        contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}
        ListEmptyComponent={<Hint>本机没有可显示的消息</Hint>}
        ListFooterComponent={history.partial ? <Hint>这里显示最近缓存的文字消息。连接后可读取完整历史。</Hint> : undefined}
        renderItem={({ item }) => <ChatMessageRow item={item} linksEnabled={false} />} />
    </> : <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xxl, gap: metrics.space.md }}>
      {connecting && <ActivityIndicator size="large" color={colors.warn} />}
      <Text accessibilityLiveRegion="polite" style={text(metrics.font.body, { color: colors.text, weight: "500", textAlign: "center" })}>{statusLabel}</Text>
      {!connecting && <>
        <Hint>此会话的历史尚未缓存</Hint>
        <ActionButton label="重新连接" variant="secondary" onPress={onRetry} />
      </>}
    </View>}
  </View>;
}
