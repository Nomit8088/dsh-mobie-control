import { useState, type ReactNode } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import type { OfflinePlatformSession, RecentPlatformHost } from "../../store/platform-recent.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { HomePinnedBadge, HomeSessionHeading, HomeSessionRow, HomeWorkspaceGroupHeader, HomeWorkspacePicker, HomeWorkspaceSheet } from "./HomeSessionList.tsx";
import { HomeEmpty, useHomeFold } from "./HomeFeedback.tsx";
import { cachedHomeRows, formatRelativeTime } from "./home-sessions.ts";
import { areAllGroupsExpanded, buildWorkspaceGroups, flattenWorkspaceTree, type WorkspaceTreeItem } from "./home-workspace-tree.ts";
import { Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function CachedHomeSessions({ host, status, topSection, visible, onSelectWorkspace, onOpen, outboxCount }: {
  host: RecentPlatformHost;
  outboxCount?: (id: string) => number;
  status?: ReactNode;
  topSection?: ReactNode;
  visible: boolean;
  onSelectWorkspace: (id: string | null) => void;
  onOpen: (sessionId: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const fold = useHomeFold();
  const [picker, setPicker] = useState(false);
  const [otherExpanded, setOtherExpanded] = useState(false);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  const { workspace, counts, rows, total } = cachedHomeRows(host, otherExpanded);
  const groupedMode = !workspace && (host.workspaces?.length ?? 0) > 0;
  const cachedOrdered = new Map<string, OfflinePlatformSession>(host.sessionList?.map(row => [row.sessionId, row]));
  for (const session of host.sessions) if (!cachedOrdered.has(session.sessionId)) cachedOrdered.set(session.sessionId, session);
  const workspaceGroups = groupedMode
    ? buildWorkspaceGroups({
      sessions: [...cachedOrdered.values()],
      workspaces: host.workspaces ?? [],
      unassignedTitle: "其他会话",
    })
    : [];
  const treeItems = groupedMode
    ? flattenWorkspaceTree(workspaceGroups, groupOverrides, { collapseWorkspacesByDefault: true })
    : [];
  const allExpanded = groupedMode
    ? areAllGroupsExpanded(workspaceGroups, groupOverrides, { collapseWorkspacesByDefault: true })
    : false;
  const now = Date.now();
  const select = (id: string | null) => {
    setOtherExpanded(false);
    setGroupOverrides({});
    onSelectWorkspace(id);
    setPicker(false);
  };
  const toggleAllGroups = () => {
    fold();
    const nextExpanded = !allExpanded;
    const next: Record<string, boolean> = {};
    for (const group of workspaceGroups) {
      if (group.sessions.length > 0) next[group.id] = nextExpanded;
    }
    setGroupOverrides(next);
  };
  const header = <>{topSection}<HomeSessionHeading title={host.sessionList === null ? "最近打开" : "会话"} count={total}
    trailing={<View style={styles.status}>
      {groupedMode && workspaceGroups.some(group => group.sessions.length > 0) && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={allExpanded ? "收起全部工作区分组" : "展开全部工作区分组"}
          onPress={toggleAllGroups}
          style={({ pressed }) => [styles.expandAllBtn, { backgroundColor: colors.bgRow, opacity: pressed ? 0.72 : 1 }]}
        >
          <Text style={text(fonts.micro, { color: colors.textSecondary, weight: "600" })}>
            {allExpanded ? "全部收起" : "全部展开"}
          </Text>
        </Pressable>
      )}
      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>本机缓存</Text>
      {status}
    </View>} /></>;
  const empty = <HomeEmpty title={workspace ? "这个工作区没有已缓存的会话" : "没有已缓存的会话"} />;
  const footer = host.listPartial ? <Hint style={styles.hint}>当前显示部分会话，连接后可查看完整列表。</Hint> : undefined;
  const renderSession = (session: OfflinePlatformSession, treeLine?: { isFirst: boolean; isLast: boolean }) => {
    const workspaceLabel = treeLine && session.pinned && session.workspaceId
      ? host.workspaces?.find(row => row.workspaceId === session.workspaceId)?.title.trim() || session.workspaceId : undefined;
    const count = outboxCount?.(session.sessionId);
    const waiting = count ? `本机待发 · ${count}` : undefined;
    return <HomeSessionRow title={session.title || session.sessionId} timeLabel={formatRelativeTime(session.updatedAt, now)}
      stateKind={waiting ? "draft" : session.pinned ? "pinned" : "idle"} treeLine={treeLine}
      context={[session.pinned && "置顶", waiting, workspaceLabel].filter(Boolean).join(" · ")} onPress={() => onOpen(session.sessionId)}>
      {session.pinned && <HomePinnedBadge />}
      {waiting && <Text style={text(fonts.small, { color: colors.textSecondary })}>{waiting}</Text>}
      {workspaceLabel && <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.small, { color: colors.textSecondary, maxWidth: "100%" })}>{workspaceLabel}</Text>}
    </HomeSessionRow>;
  };
  return <>
    {!!host.workspaces?.length && <HomeWorkspacePicker title={workspace ? workspace.title.trim() || workspace.workspaceId : "全部工作区"}
      detail={workspace ? `${total} 个已缓存会话` : `${host.workspaces.length} 个工作区`} onPress={() => setPicker(true)} />}
    {groupedMode ? (
      <FlatList<WorkspaceTreeItem<OfflinePlatformSession>>
        data={treeItems}
        keyExtractor={item => item.key}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: metrics.space.xxl + insets.bottom }}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        renderItem={({ item }) => {
          if (item.kind === "group") {
            const { group, expanded } = item;
            return (
              <HomeWorkspaceGroupHeader
                title={group.title}
                count={group.sessionCount}
                kind={group.kind}
                expanded={expanded}
                expandable={group.sessions.length > 0}
                onToggle={() => { fold(); setGroupOverrides(prev => ({ ...prev, [group.id]: !expanded })); }}
                onFocus={group.workspaceId !== null && counts.has(group.workspaceId) ? () => select(group.workspaceId) : undefined}
              />
            );
          }
          return renderSession(item.session, { isFirst: item.isFirst, isLast: item.isLast });
        }}
      />
    ) : (
      <FlatList data={rows} keyExtractor={row => row.key} style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: metrics.space.xxl + insets.bottom }}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        renderItem={({ item }) => {
          if (item.kind !== "session") return null;
          return renderSession(item.session);
        }} />
    )}
    {visible && picker && !!host.workspaces?.length && <HomeWorkspaceSheet host={host} workspaceId={workspace?.workspaceId ?? null}
      bottomInset={insets.bottom} onClose={() => setPicker(false)} onSelect={select}
      countLabel={row => `${counts.get(row.workspaceId) ?? 0} 个已缓存会话`} />}
  </>;
}

const styles = StyleSheet.create({
  status: { maxWidth: "100%", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm },
  expandAllBtn: { minHeight: 44, minWidth: 44, paddingHorizontal: 10, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  hint: { paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm },
});
