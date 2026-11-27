import { useState, type ReactNode } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import type { RecentPlatformHost } from "../../store/platform-recent.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import { HomePinnedBadge, HomeSessionHeading, HomeSessionRow, HomeWorkspacePicker, HomeWorkspaceSheet, WorkspaceIcon } from "./HomeSessionList.tsx";
import { cachedHomeRows, formatRelativeTime } from "./home-sessions.ts";
import { ChevronRightIcon } from "./icons.tsx";
import { Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function CachedHomeSessions({ host, status, visible, onSelectWorkspace, onOpen }: {
  host: RecentPlatformHost;
  status?: ReactNode;
  visible: boolean;
  onSelectWorkspace: (id: string | null) => void;
  onOpen: (sessionId: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const [picker, setPicker] = useState(false);
  const [otherExpanded, setOtherExpanded] = useState(false);
  const { workspace, counts, rows, total } = cachedHomeRows(host, otherExpanded);
  const now = Date.now();
  const select = (id: string | null) => {
    setOtherExpanded(false);
    onSelectWorkspace(id);
    setPicker(false);
  };
  return <>
    {!!host.workspaces?.length && <HomeWorkspacePicker title={workspace ? workspace.title || workspace.workspaceId : "全部工作区"}
      detail={`${host.workspaces.length} 个工作区`} onPress={() => setPicker(true)} />}
    <FlatList data={rows} keyExtractor={row => row.key} style={{ flex: 1 }}
      contentContainerStyle={{ paddingBottom: metrics.space.xxl + insets.bottom }}
      ListHeaderComponent={<HomeSessionHeading title={`${host.sessionList === null ? "最近打开" : "会话"} · ${total}`}
        trailing={<View style={styles.status}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>本机缓存</Text>
          {status}
        </View>} />}
      ListEmptyComponent={<Hint style={styles.hint}>{workspace ? "这个工作区没有已缓存的会话" : "没有已缓存的会话"}</Hint>}
      ListFooterComponent={host.listPartial ? <Hint style={styles.hint}>当前显示部分会话，连接后可查看完整列表。</Hint> : undefined}
      renderItem={({ item }) => {
        if (item.kind === "group") {
          const workspaceId = item.workspaceId;
          const open = workspaceId === null && otherExpanded;
          return <Pressable accessibilityRole="button" accessibilityState={workspaceId === null ? { expanded: open } : undefined}
            accessibilityLabel={`${item.title}，${item.count} 个已缓存会话`}
            onPress={workspaceId === null ? () => setOtherExpanded(!open) : () => select(workspaceId)}
            style={({ pressed }) => [styles.group, {
              backgroundColor: pressed || open ? colors.bgRow : colors.bgElevated,
              borderColor: colors.border,
            }]}>
            <CardIconTile size={32} tone="neutral">
              <WorkspaceIcon color={colors.textSecondary} />
            </CardIconTile>
            <Text numberOfLines={1} style={text(fonts.small, { flex: 1, color: colors.text, weight: "600" })}>{item.title}</Text>
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{item.count}</Text>
            <View style={open && styles.expanded}><ChevronRightIcon size={16} color={colors.textSecondary} /></View>
          </Pressable>;
        }
        const { session } = item;
        return <HomeSessionRow title={session.title || session.sessionId} timeLabel={formatRelativeTime(session.updatedAt, now)}
          stateKind={session.pinned ? "pinned" : "idle"}
          context={session.pinned ? "置顶" : ""} onPress={() => onOpen(session.sessionId)}>
          {session.pinned && <HomePinnedBadge />}
        </HomeSessionRow>;
      }} />
    <HomeWorkspaceSheet visible={visible && picker} workspaces={host.workspaces} workspaceId={workspace?.workspaceId ?? null}
      bottomInset={insets.bottom} onClose={() => setPicker(false)} onSelect={select}
      countLabel={row => `${counts.get(row.workspaceId) ?? 0} 个已缓存会话`} />
  </>;
}

const styles = StyleSheet.create({
  status: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm },
  group: { minHeight: 52, marginHorizontal: metrics.space.lg, marginBottom: metrics.space.sm,
    paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, borderRadius: metrics.radius.card,
    borderWidth: 1, flexDirection: "row", alignItems: "center", gap: metrics.space.md },
  expanded: { transform: [{ rotate: "90deg" }] },
  hint: { paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm },
});
