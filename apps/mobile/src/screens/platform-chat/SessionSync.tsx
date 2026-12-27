import { Pressable, ScrollView, Text, View } from "react-native";
import { AlertCircleIcon, ChatBubbleIcon, DraftIcon, InfoIcon, LaptopIcon, OfflineIcon, PlusIcon, RefreshIcon, SparkIcon, SyncIcon } from "../../ui/codex/icons.tsx";
import { BusyIndicator, IndeterminateBar } from "../../ui/codex/Motion.tsx";
import { ActionButton, text } from "../../ui/codex/Primitives.tsx";
import { CodexSheet } from "../../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../../ui/codex/tokens.ts";
import type { SessionRecoveryStatus } from "../PlatformCachedChatScreen.tsx";

type Status = SessionRecoveryStatus | "disconnected" | "empty" | "unloaded";

const states = {
  connecting: { title: "正在重新连接…", summary: "正在重连，以下是本机记录", detail: "正在尝试连接电脑，草稿会保留在本机。", icon: SyncIcon },
  syncing: { title: "正在同步消息…", summary: "正在同步，以下是本机记录", detail: "已连接电脑，正在读取会话消息。", icon: SyncIcon },
  refreshing: { title: "等待电脑恢复连接", summary: "电脑正在恢复连接，以下是本机记录", detail: "电脑正在恢复平台连接，请稍后再试。", icon: RefreshIcon },
  offline: { title: "电脑已离线", summary: "电脑已离线，正在阅读本机记录", detail: "电脑恢复连接后，可查看最新消息。", icon: OfflineIcon },
  phoneOffline: { title: "手机未联网", summary: "手机未联网，正在阅读本机记录", detail: "请检查手机网络，联网后可查看最新消息。", icon: OfflineIcon },
  failed: { title: "同步失败", summary: "同步失败，仍可阅读本机记录", detail: "未能读取会话，请检查连接后重试。", icon: AlertCircleIcon },
  disconnected: { title: "实时更新已断开", summary: "实时更新已断开，以下是上次同步的记录", detail: "请重新同步，核对本轮的最新进度。", icon: OfflineIcon },
  unloaded: { title: "尚未加载消息", summary: "尚未同步，以下是本机记录", detail: "重新读取会话，查看最新消息。", icon: RefreshIcon },
  draft: { title: "已连接电脑", summary: "已连接，正在查看本机记录", detail: "将文字加入待发或清空输入，即可返回实时会话。", icon: DraftIcon },
  empty: { title: "还没有消息", summary: "", detail: "发出第一条消息，开始这个会话。", icon: PlusIcon },
} as const;

/** A loaded list stays mounted, with only the banner indicating the in-progress read. */
export function SessionSync({ status, cached = false, onRetry, onDetails, readOnly = false }: {
  status: Status;
  cached?: boolean;
  onRetry?: (() => void) | undefined;
  onDetails?: (() => void) | undefined;
  readOnly?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { title, summary, detail, icon: Icon } = states[status];
  const waiting = status === "connecting" || status === "syncing";
  const retry = !waiting && status !== "empty" && status !== "draft" && status !== "refreshing" && onRetry;
  const warning = status === "failed" || status === "unloaded" || status === "disconnected" || status === "offline" || status === "phoneOffline";
  const ink = warning ? colors.v2Amber : colors.replyActionInk;
  const detailLink = onDetails && <Pressable accessibilityRole="button" accessibilityLabel="查看连接详情" onPress={onDetails}
    style={({ pressed }) => ({ flexDirection: "row", minHeight: 44, alignItems: "center", gap: metrics.space.xs, opacity: pressed ? 0.7 : 1 })}>
    <InfoIcon size={16} color={colors.replyActionInk} />
    <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>连接详情</Text>
  </Pressable>;
  if (cached) return <View style={{ backgroundColor: warning ? colors.v2Sand : colors.v2Tint }}>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 40, gap: metrics.space.sm, paddingHorizontal: metrics.space.md }}>
      <Icon size={17} color={ink} />
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: ink, flex: 1, paddingVertical: metrics.space.sm })}>{summary}</Text>
      {retry && <Pressable accessibilityRole="button" accessibilityLabel="重试同步" onPress={retry}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", minHeight: 44, gap: metrics.space.xs, opacity: pressed ? 0.7 : 1 })}>
        <RefreshIcon size={15} color={colors.replyActionInk} />
        <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>重试</Text>
      </Pressable>}
    </View>
    {waiting && <IndeterminateBar color={colors.replyActionInk} />}
  </View>;

  const Art = status === "offline" ? LaptopIcon : ChatBubbleIcon;
  const failed = status === "failed";
  const description = status === "empty" && readOnly ? "这段历史没有可显示的消息。" : detail;
  return <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1,
    alignItems: "center", justifyContent: "center", gap: metrics.space.md, padding: metrics.space.xl }}>
    <View importantForAccessibility="no-hide-descendants" style={{ width: 96, height: 96, borderRadius: 48, alignItems: "center", justifyContent: "center",
      backgroundColor: failed ? colors.dangerSoft : colors.v2Tint, marginBottom: metrics.space.md }}>
      <Art size={46} color={failed ? colors.danger : colors.replyActionInk} />
      <SparkIcon size={15} color={colors.replyActionInk} style={{ position: "absolute", top: 17, left: -6 }} />
      <SparkIcon size={18} color={colors.replyActionInk} style={{ position: "absolute", top: 0, right: -3 }} />
      <View style={{ position: "absolute", bottom: 4, right: 0, width: 40, height: 40, borderRadius: 20, borderWidth: 3, borderColor: colors.bg,
        backgroundColor: failed ? colors.danger : colors.v2Action, justifyContent: "center", alignItems: "center" }}>
        {waiting ? <BusyIndicator sync size={22} color={colors.v2ActionInk} /> : <Icon size={20} color={failed ? colors.invert : colors.v2ActionInk} />}
      </View>
    </View>
    <Text accessibilityLiveRegion="polite" accessibilityState={{ busy: waiting }} style={text(fonts.header, { color: colors.text, weight: "700", textAlign: "center" })}>{title}</Text>
    <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: "center", lineHeight: Math.round(fonts.small * 1.55), maxWidth: 320 })}>
      {description}{status !== "empty" && status !== "draft" ? "本机暂无可读记录。" : ""}
    </Text>
    {retry ? <ActionButton label={status === "offline" || status === "phoneOffline" ? "重新连接" : "重试同步"} variant="primary" onPress={retry} /> : detailLink}
  </ScrollView>;
}

export function SessionConnectionDetails({ status, context, partial, onClose }: {
  status: Status;
  context: string;
  partial?: boolean | undefined;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <CodexSheet visible onClose={onClose} title="连接详情" subtitle={context} bottomInset={0}>
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{states[status].title}</Text>
      <Text style={text(fonts.small, { color: colors.textSecondary })}>{states[status].detail}</Text>
      {partial && <Text style={text(fonts.small, { color: colors.textSecondary })}>本机最多缓存 60 条文字消息。每条最多 32,768 个字符，编码后不超过 48 KB。连接后可读取完整历史。</Text>}
      <Text style={text(fonts.small, { color: colors.textSecondary })}>本机待发只保存文字。恢复连接后，请逐条核对并确认发送。</Text>
    </View>
  </CodexSheet>;
}
