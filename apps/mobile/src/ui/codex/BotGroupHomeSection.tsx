import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotGroupBotView } from "@dsh-mobile/protocol";
import { extractBotPreviewText } from "../../store/bot-cache.ts";
import type { BotGroupsSnapshot, BotGroupTarget } from "../../store/bot-group-store.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { ActionButton, Badge, Hint, text } from "./Primitives.tsx";
import { ChevronRightIcon } from "./icons.tsx";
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

export function BotGroupHomeSection({ snapshot, query, onOpen, onCreate }: {
  snapshot: BotGroupsSnapshot;
  query: string;
  onOpen: (target: BotGroupTarget) => void;
  onCreate: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const search = query.trim().toLocaleLowerCase();
  const rows = snapshot.groups.filter(({ group, members, latestMessage }) => !search
    || [group.title, latestMessage?.senderName, ...members.map(member => member.displayName)]
      .some(value => value?.toLocaleLowerCase().includes(search)));
  const eligible = !search && snapshot.nodes.some(node => node.candidates.length >= 2);
  if (rows.length === 0 && !eligible && !snapshot.directoryError) return null;
  return <View style={[styles.section, { borderBottomColor: colors.hairline }]}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "700", flex: 1 })}>群聊</Text>
      {eligible ? <ActionButton label="创建群聊" size="sm" onPress={onCreate} /> : null}
    </View>
    {rows.map(({ group, members, latestMessage, running }) => {
      const preview = latestMessage ? `${latestMessage.senderName} · ${extractBotPreviewText(latestMessage.text) || "消息"}`
        : `${members.filter(member => member.status === "active").length} 位 Bot`;
      return <Pressable key={`${group.nodeId}:${group.groupId}`} accessibilityRole="button"
        accessibilityLabel={[group.title, running ? "正在回复" : null, preview].filter(Boolean).join("，")}
        onPress={() => onOpen(group)} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
        <GroupAvatarStack members={members} />
        <View style={styles.rowBody}>
          <View style={styles.rowTitle}>
            <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flexShrink: 1 })}>{group.title}</Text>
            {running ? <Badge label="回复中" tone="online" /> : null}
          </View>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>{preview}</Text>
        </View>
        <ChevronRightIcon color={colors.textTertiary} />
      </Pressable>;
    })}
    {snapshot.directoryError ? <Hint accessibilityLiveRegion="polite">{snapshot.directoryError}</Hint> : null}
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
