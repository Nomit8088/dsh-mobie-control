/**
 * PendingCenterScreen: cross-session approval/question centre.
 * Merges `pending/list` results with pushed request frames (protocol §7.6) and
 * shows the answer state machine: 待处理 / 提交中 / 已提交 / 已结算 /
 * 结果未知 / 已失效. Closed cards stay read-only for a short history (§7.8).
 */
import { useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";

import { isPendingActive, isPendingRespondable, sortPendingCards } from "../store/logic.ts";
import { groupPendingByWorkspace, shortWorkspacePath } from "../store/workspaces.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { RefreshIcon } from "../ui/codex/icons.tsx";
import { NeuSegmented } from "../ui/neu/controls.tsx";
import { NeuBadge, NeuCard, NeuHintText } from "../ui/neu/primitives.tsx";
import { EmptyState } from "../ui/components/EmptyState.tsx";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { ScreenScaffold } from "../ui/components/ScreenScaffold.tsx";

type Filter = "active" | "all";

export function PendingCenterScreen() {
  const { tokens } = useTheme();
  const pending = useAppStore((state) => state.pending);
  const pendingRevision = useAppStore((state) => state.pendingRevision);
  const pendingLoading = useAppStore((state) => state.pendingLoading);
  const pendingError = useAppStore((state) => state.pendingError);
  const back = useAppStore((state) => state.back);
  const refreshPending = useAppStore((state) => state.refreshPending);
  const respondApproval = useAppStore((state) => state.respondApproval);
  const respondQuestion = useAppStore((state) => state.respondQuestion);
  const openPendingSession = useAppStore((state) => state.openPendingSession);
  const sessions = useAppStore((state) => state.sessions);
  const workspaces = useAppStore((state) => state.workspaces);
  const [filter, setFilter] = useState<Filter>("active");

  const allCards = useMemo(() => sortPendingCards(Object.values(pending)), [pending]);
  // A8: a card whose submit failed transiently stays answerable on the host and
  // can be retried, so it must not disappear from the default view.
  const activeCards = useMemo(() => allCards.filter(isPendingActive), [allCards]);
  const cards = filter === "active" ? activeCards : allCards;
  // Keep the header count honest: never-answered + retryable failures only.
  const actionableCount = allCards.filter(isPendingRespondable).length;
  // Grouping mirrors the session list (protocol §5.8/§7.6); when the host has no
  // workspace controller the single Ungrouped bucket renders exactly as before.
  const groups = useMemo(() => groupPendingByWorkspace(cards, workspaces), [cards, workspaces]);
  const grouped = workspaces !== null && workspaces.items.length > 0;

  function titleForSession(sessionId: string): string | undefined {
    return sessions.find((session) => session.sessionId === sessionId)?.title;
  }

  // Flattened rows so one FlatList keeps virtualization for both layouts.
  const rows = useMemo(() => {
    if (!grouped) return cards.map((card) => ({ kind: "card" as const, card }));
    const flattened: Array<
      | { kind: "header"; key: string; title: string; path?: string; count: number }
      | { kind: "card"; card: (typeof cards)[number] }
    > = [];
    for (const group of groups) {
      flattened.push({
        kind: "header",
        key: `h:${group.key}`,
        title: group.title,
        ...(group.path === undefined ? {} : { path: group.path }),
        count: group.cards.length,
      });
      for (const card of group.cards) flattened.push({ kind: "card", card });
    }
    return flattened;
  }, [cards, groups, grouped]);

  return (
    <ScreenScaffold
      title="审批与提问"
      subtitle={`${String(actionableCount)} 个待处理 · 共 ${String(allCards.length)} 条记录`}
      onBack={back}
      backLabel="返回"
      right={<RefreshButton onPress={() => void refreshPending()} />}
    >
      <View style={{ flex: 1, gap: tokens.space.x3 }}>
        <NeuSegmented
          value={filter}
          onChange={setFilter}
          accessibilityLabel="筛选待处理项"
          options={[
            { value: "active", label: `待处理 (${String(activeCards.length)})` },
            { value: "all", label: "全部记录" },
          ]}
        />
        {pendingError !== undefined ? (
          <NeuCard spec="inset-sm" style={{ gap: tokens.space.x2 }}>
            <NeuBadge tone="danger">加载失败</NeuBadge>
            <Text style={textStyle(tokens, "sm")}>{pendingError}</Text>
            <NeuHintText>审批与提问只以电脑端 pending/list 与推送帧为准。</NeuHintText>
          </NeuCard>
        ) : null}
        <FlatList
          data={rows}
          keyExtractor={(row) => (row.kind === "header" ? row.key : row.card.pendingId)}
          contentContainerStyle={{ gap: tokens.space.x3, paddingBottom: 48 }}
          refreshControl={
            <RefreshControl
              refreshing={pendingLoading}
              onRefresh={() => void refreshPending()}
              tintColor={tokens.colors.accent}
              colors={[tokens.colors.accent]}
              progressBackgroundColor={tokens.colors.bgSoft}
            />
          }
          ListEmptyComponent={
            <EmptyState
              glyph="✓"
              title={filter === "active" ? "没有待处理的审批或提问" : "暂无记录"}
              description="电脑端有新审批/提问时会自动出现在这里；也可以下拉刷新。"
            />
          }
          ListFooterComponent={
            <View style={{ paddingVertical: tokens.space.x3, alignItems: "center" }}>
              <NeuHintText>pending/list revision {String(pendingRevision)}</NeuHintText>
            </View>
          }
          renderItem={({ item: row }) => {
            if (row.kind === "header") {
              return (
                <View style={{ paddingTop: tokens.space.x2 }}>
                  <Text style={textStyle(tokens, "xs", { color: tokens.colors.text })} numberOfLines={1}>
                    {row.title} · {String(row.count)}
                  </Text>
                  {row.path === undefined ? null : (
                    <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })} numberOfLines={1}>
                      {shortWorkspacePath(row.path)}
                    </Text>
                  )}
                </View>
              );
            }
            const card = row.card;
            return (
              <View style={{ gap: tokens.space.x2 }}>
                <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })} numberOfLines={1}>
                  会话：{titleForSession(card.sessionId) ?? card.sessionId}
                </Text>
                <PendingCardView
                  card={card}
                  onApprove={(value) => void respondApproval(card.pendingId, value)}
                  onAnswer={(answers) => void respondQuestion(card.pendingId, answers)}
                  onOpenSession={() => void openPendingSession(card.pendingId)}
                />
              </View>
            );
          }}
        />
      </View>
    </ScreenScaffold>
  );
}

/** Header refresh action: flat icon button in the ChatGPT chrome. */
function RefreshButton({ onPress }: { onPress: () => void }) {
  const { tokens } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="刷新待处理项"
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [
        { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 20 },
        pressed ? { backgroundColor: tokens.colors.bgSecondary } : null,
      ]}
    >
      <RefreshIcon size={17} color={tokens.colors.text} />
    </Pressable>
  );
}
