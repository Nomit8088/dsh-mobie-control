import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotGroupBotView } from "@dsh-mobile/protocol";
import { extractBotPreviewText } from "../../store/bot-cache.ts";
import type { BotGroupsSnapshot, BotGroupTarget } from "../../store/bot-group-store.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { ActionButton, Badge, Hint, text } from "./Primitives.tsx";
import { ChevronRightIcon } from "./icons.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function GroupAvatarStack({ members, size = 32 }: { members: readonly BotGroupBotView[]; size?: number }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const active = members.filter(member => member.status === "active");
  return <View importantForAccessibility="no-hide-descendants" style={styles.avatars}>
    {active.slice(0, 3).map((member, index) => <View key={member.botId} style={{ marginLeft: index === 0 ? 0 : -8 }}>
      <BotAvatar name={member.displayName} avatar={member.avatar} size={size} />
    </View>)}
    {active.length > 3 ? <Text style={text(fonts.tiny, { color: colors.textSecondary, marginLeft: 2 })}>+{active.length - 3}</Text> : null}
  </View>;
}

export function BotGroupHomeSection({ snapshot, query, onOpen, onCreate, onJoin }: {
  snapshot: BotGroupsSnapshot;
  query: string;
  onOpen: (target: BotGroupTarget) => void;
  onCreate: (shared?: true) => void;
  onJoin: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const [createOpen, setCreateOpen] = useState(false);
  const search = query.trim().toLocaleLowerCase();
  const rows = snapshot.groups.filter(({ group, members, latestMessage }) => !search
    || [group.title, latestMessage?.senderName, ...members.map(member => member.displayName)]
      .some(value => value?.toLocaleLowerCase().includes(search)));
  const sharedRows = snapshot.sharedGroups.filter(group => !search
    || [group.title, ...group.members.map(member => member.displayName), ...group.bots.map(bot => bot.displayName)]
      .some(value => value.toLocaleLowerCase().includes(search)));
  const canCreatePersonal = !search && snapshot.nodes.some(node => node.candidates.length >= 2);
  const canCreateShared = !search && snapshot.canCreateShared;
  const canJoin = !search && snapshot.canJoinShared;
  if (!rows.length && !sharedRows.length && !canCreatePersonal && !canCreateShared && !canJoin && !snapshot.directoryError && !snapshot.sharedError) return null;
  const openCreate = (shared?: true) => { setCreateOpen(false); onCreate(shared); };
  return <View style={[styles.section, { borderBottomColor: colors.hairline }]}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "700", flex: 1 })}>群聊</Text>
      {canJoin ? <ActionButton label="输入邀请码" size="sm" onPress={onJoin} /> : null}
      {canCreatePersonal || canCreateShared ? <ActionButton label="新建群聊" size="sm" onPress={() => {
        if (canCreatePersonal && canCreateShared) setCreateOpen(true);
        else openCreate(canCreateShared ? true : undefined);
      }} /> : null}
    </View>
    {rows.map(({ group, members, latestMessage, running }) => {
      const preview = latestMessage ? `${latestMessage.senderName} · ${extractBotPreviewText(latestMessage.text) || "消息"}`
        : `${members.filter(member => member.status === "active").length} 位 Bot`;
      return <Pressable key={`${group.nodeId}:${group.groupId}`} accessibilityRole="button"
        accessibilityLabel={[group.title, "个人群", running ? "正在回复" : null, preview].filter(Boolean).join("，")}
        onPress={() => onOpen(group)} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
        <GroupAvatarStack members={members} />
        <View style={styles.rowBody}>
          <View style={styles.rowTitle}>
            <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flexShrink: 1 })}>{group.title}</Text>
            <Badge label="个人群" tone="muted" />
            {running ? <Badge label="回复中" tone="online" /> : null}
          </View>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>{preview}</Text>
        </View>
        <ChevronRightIcon color={colors.textTertiary} />
      </Pressable>;
    })}
    {sharedRows.map(group => <Pressable key={`shared:${group.nodeId}:${group.groupId}`} accessibilityRole="button"
      accessibilityLabel={`${group.title}，协作群，${group.members.length} 位成员，${group.bots.length} 位 Bot`}
      onPress={() => onOpen({ nodeId: group.nodeId, groupId: group.groupId, shared: true })}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <GroupAvatarStack members={group.bots} />
      <View style={styles.rowBody}>
        <View style={styles.rowTitle}>
          <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flexShrink: 1 })}>{group.title}</Text>
          <Badge label="协作群" tone="muted" />
        </View>
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>{group.members.length} 位成员 · {group.bots.length} 位 Bot</Text>
      </View>
      <ChevronRightIcon color={colors.textTertiary} />
    </Pressable>)}
    {snapshot.directoryError ? <Hint accessibilityLiveRegion="polite">{snapshot.directoryError}</Hint> : null}
    {snapshot.sharedError ? <Hint accessibilityLiveRegion="polite">{snapshot.sharedError}</Hint> : null}
    <CodexSheet visible={createOpen && canCreatePersonal && canCreateShared} title="新建群聊" bottomInset={insets.bottom} onClose={() => setCreateOpen(false)}>
      <SheetRow title="个人群" note="和自己的多个 Bot 聊天" onPress={() => openCreate()} />
      <SheetRow title="协作群" note="邀请其他账号一起和 Bot 聊天" onPress={() => openCreate(true)} />
    </CodexSheet>
  </View>;
}

const styles = StyleSheet.create({
  section: { borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.sm },
  header: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, minHeight: 44 },
  avatars: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  row: { minHeight: 64, borderRadius: metrics.radius.card, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
    paddingHorizontal: metrics.space.sm, paddingVertical: metrics.space.xs },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs },
});
