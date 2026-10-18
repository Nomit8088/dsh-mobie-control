/**
 * SessionsScreen: sessions of the current host.
 * - pull-to-refresh (RefreshControl);
 * - create session (contract AppClient.createSession): failures are shown and
 *   NEVER auto-retried (protocol §4.4), the user can press create again;
 * - running badge, updatedAt, per-session pending count;
 * - connection banner from the shared scaffold.
 */
import { useMemo, useState } from "react";
import { FlatList, RefreshControl, Text, View } from "react-native";

import { formatRelativeTime, phaseLabel, sessionTitle } from "../store/logic.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { SessionSummary } from "@dsh-mobile/protocol";
import { monoTextStyle, textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuButton, NeuFab, NeuIconButton } from "../ui/neu/buttons.tsx";
import { NeuBadge, NeuCard, NeuHintText } from "../ui/neu/primitives.tsx";
import { EmptyState } from "../ui/components/EmptyState.tsx";
import { ScreenScaffold } from "../ui/components/ScreenScaffold.tsx";
import { useNow } from "../ui/hooks/useNow.ts";

export function SessionsScreen() {
  const { tokens } = useTheme();
  const now = useNow(30_000);
  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const sessions = useAppStore((state) => state.sessions);
  const sessionsLoading = useAppStore((state) => state.sessionsLoading);
  const sessionsError = useAppStore((state) => state.sessionsError);
  const creatingSession = useAppStore((state) => state.creatingSession);
  const pending = useAppStore((state) => state.pending);
  const navigate = useAppStore((state) => state.navigate);
  const back = useAppStore((state) => state.back);
  const refreshSessions = useAppStore((state) => state.refreshSessions);
  const createSession = useAppStore((state) => state.createSession);
  const openSession = useAppStore((state) => state.openSession);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const currentHost = hosts.find((row) => row.binding.hostId === currentHostId);
  const pendingBySession = useMemo(() => {
    const map: Record<string, number> = {};
    for (const card of Object.values(pending)) {
      if (card.status !== "pending" && card.status !== "submitting") continue;
      map[card.sessionId] = (map[card.sessionId] ?? 0) + 1;
    }
    return map;
  }, [pending]);
  const pendingTotal = useMemo(
    () =>
      Object.values(pending).filter((card) => card.status === "pending" || card.status === "submitting").length,
    [pending],
  );

  async function handleOpen(session: SessionSummary): Promise<void> {
    setOpeningId(session.sessionId);
    try {
      await openSession(session.sessionId, sessionTitle(session));
    } finally {
      setOpeningId(null);
    }
  }

  return (
    <ScreenScaffold
      title={currentHost === undefined ? "会话" : currentHost.binding.hostName}
      subtitle={`${phaseLabel(phase)} · ${String(sessions.length)} 个会话`}
      onBack={back}
      backLabel="返回我的电脑"
      right={
        <>
          <NeuIconButton
            glyph="✉"
            accessibilityLabel={pendingTotal > 0 ? `审批与提问中心，${String(pendingTotal)} 个待处理` : "审批与提问中心"}
            onPress={() => navigate({ name: "pending" })}
          />
          <NeuIconButton glyph="↻" accessibilityLabel="刷新会话列表" onPress={() => void refreshSessions()} />
        </>
      }
    >
      <View style={{ flex: 1, gap: tokens.space.x3 }}>
        {sessionsError !== undefined ? (
          <NeuCard spec="inset-sm" style={{ gap: tokens.space.x2 }}>
            <NeuBadge tone="danger">加载/操作失败</NeuBadge>
            <Text style={textStyle(tokens, "sm")}>{sessionsError}</Text>
            <View style={{ flexDirection: "row", gap: tokens.space.x2 }}>
              <NeuButton variant="secondary" size="sm" onPress={() => void refreshSessions()} accessibilityLabel="重试加载会话列表">
                重试刷新
              </NeuButton>
              <NeuButton variant="ghost" size="sm" onPress={() => void createSession()} accessibilityLabel="再次尝试新建会话">
                再次尝试新建
              </NeuButton>
            </View>
            <NeuHintText>新建会话失败不会自动重试；请确认电脑端在线后再手动尝试。</NeuHintText>
          </NeuCard>
        ) : null}

        {currentHost === undefined ? (
          <EmptyState
            glyph="▣"
            title="还没有可用的电脑"
            description="请先在「我的电脑」中添加并连接一台电脑。"
            actionLabel="去添加电脑"
            onAction={() => navigate({ name: "hosts" })}
          />
        ) : (
          <>
            <NeuButton
              variant="primary"
              fullWidth
              loading={creatingSession}
              onPress={() => void createSession()}
              accessibilityLabel="新建会话"
              accessibilityHint="在电脑端当前工作目录创建一个新会话；失败不会自动重试"
            >
              新建会话
            </NeuButton>
            <FlatList
              data={sessions}
              keyExtractor={(item) => item.sessionId}
              contentContainerStyle={{ gap: tokens.space.x2, paddingBottom: 88 }}
              refreshControl={
                <RefreshControl
                  refreshing={sessionsLoading}
                  onRefresh={() => void refreshSessions()}
                  tintColor={tokens.colors.accent}
                  colors={[tokens.colors.accent]}
                  progressBackgroundColor={tokens.colors.bgSoft}
                />
              }
              ListEmptyComponent={
                sessionsLoading ? (
                  <NeuHintText>正在加载会话…</NeuHintText>
                ) : (
                  <EmptyState
                    glyph="▤"
                    title="还没有会话"
                    description="点击「新建会话」开始，或在电脑端 DSH 中创建会话后下拉刷新。"
                  />
                )
              }
              renderItem={({ item }) => {
                const count = pendingBySession[item.sessionId] ?? 0;
                return (
                  <NeuCard
                    onPress={() => void handleOpen(item)}
                    disabled={openingId !== null}
                    accessibilityLabel={`${sessionTitle(item)}${item.running === true ? "，运行中" : ""}`}
                    accessibilityHint="打开会话，查看消息与流式输出"
                    style={{ gap: tokens.space.x2 }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: tokens.space.x2 }}>
                      <Text
                        numberOfLines={2}
                        style={textStyle(tokens, "base", { fontWeight: tokens.font.weightMedium, flex: 1 })}
                      >
                        {sessionTitle(item)}
                      </Text>
                      <View style={{ flexDirection: "row", gap: tokens.space.x2, alignItems: "center" }}>
                        {count > 0 ? <NeuBadge tone="accent" accessibilityLabel={`${String(count)} 个待处理`}>{`待处理 ${String(count)}`}</NeuBadge> : null}
                        {item.running === true ? <NeuBadge tone="success">运行中</NeuBadge> : null}
                        {openingId === item.sessionId ? <NeuBadge tone="muted">打开中…</NeuBadge> : null}
                      </View>
                    </View>
                    <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })} numberOfLines={1}>
                      {formatRelativeTime(now, item.updatedAt)}
                      {item.cwd === undefined ? "" : " · "}
                      {item.cwd === undefined ? "" : item.cwd}
                    </Text>
                    <Text numberOfLines={1} style={monoTextStyle(tokens, "xs", { opacity: 0.7 })}>
                      {item.sessionId}
                    </Text>
                  </NeuCard>
                );
              }}
            />
            <View style={{ position: "absolute", right: tokens.space.x2, bottom: tokens.space.x4 }}>
              <NeuFab
                glyph="+"
                accessibilityLabel="新建会话"
                disabled={creatingSession}
                onPress={() => void createSession()}
              />
            </View>
          </>
        )}
      </View>
    </ScreenScaffold>
  );
}
