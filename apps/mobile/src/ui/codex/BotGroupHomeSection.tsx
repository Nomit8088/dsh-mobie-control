import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotGroupBotView } from "@dsh-mobile/protocol";
import { extractBotPreviewText } from "../../store/bot-cache.ts";
import type { BotGroupTarget } from "../../store/bot-group-store.ts";
import { groupTargetKey, type MutedTargetRule, type UnreadEntry } from "../../store/notification-prefs.ts";
import { BotAvatar, BotPinBadge, BotUnreadBadge } from "./BotAvatar.tsx";
import type { HomeGroupEntry } from "./bot-home-view.ts";
import { formatRelativeTime } from "./home-sessions.ts";
import { RotatingChevron } from "./Motion.tsx";
import { Badge, Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function GroupAvatarStack({ members, size = 32, showCount = true }: { members: readonly BotGroupBotView[]; size?: number; showCount?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const active = members.filter(member => member.status === "active");
  return <View importantForAccessibility="no-hide-descendants" style={styles.avatars}>
    {active.length === 0 && <Text style={text(fonts.title, { color: colors.textSecondary, weight: "600", minWidth: size, textAlign: "center" })}>群</Text>}
    {active.slice(0, 3).map((member, index) => <View key={member.botId} style={{
      marginLeft: index === 0 ? 0 : showCount ? -8 : -Math.round(size * 0.48),
      marginTop: showCount ? 0 : index * 11,
    }}>
      <BotAvatar name={member.displayName} avatar={member.avatar} size={size} />
    </View>)}
    {showCount && active.length > 3 ? <Text style={text(fonts.tiny, { color: colors.textSecondary, marginLeft: 2 })}>+{active.length - 3}</Text> : null}
  </View>;
}

const MENU_HINT = "点按打开群聊，长按置顶或取消置顶";
const MENU_ACTION = [{ name: "longpress", label: "打开群聊操作菜单" }] as const;

function groupPreview(entry: HomeGroupEntry): string {
  if (entry.kind === "shared") return `${entry.shared.members.length} 位成员 · ${entry.members.length} 位 Bot`;
  const latest = entry.summary.latestMessage;
  if (latest) return `${latest.senderName} · ${extractBotPreviewText(latest.text) || "消息"}`;
  const count = entry.members.filter(member => member.status === "active").length;
  return count > 0 ? `${count} 位 Bot` : "暂无可用 Bot";
}

/**
 * The 「群聊」 section between the pin stage and the Bot sections. Same collapsible header as 「我的 Bot」;
 * creating and joining live behind the home "+".
 */
export function BotGroupHomeSection({ rows, expanded, directoryError, sharedError, compact = false, flat, organizing, unread, mutedTargets, onToggle, onOpen, onMenu }: {
  flat?: boolean;
  organizing?: boolean;
  rows: readonly HomeGroupEntry[];
  expanded: boolean;
  directoryError: string | null;
  sharedError: string | null;
  compact?: boolean;
  unread?: Readonly<Record<string, UnreadEntry>>;
  mutedTargets?: Readonly<Record<string, MutedTargetRule>>;
  onToggle: () => void;
  onOpen: (target: BotGroupTarget) => void;
  onMenu: (entry: HomeGroupEntry) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={styles.section}>
    {!flat && rows.length > 0 ? <Pressable
      accessibilityRole="button"
      accessibilityLabel={`群聊，${rows.length} 个`}
      accessibilityState={{ expanded }}
      onPress={onToggle}
      style={({ pressed }) => [styles.header, { opacity: pressed ? 0.72 : 1 }]}
    >
      <Text style={text(fonts.title, { color: colors.text, weight: "700" })}>群聊</Text>
      <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{rows.length}</Text>
      <RotatingChevron expanded={expanded} size={11} color={colors.textTertiary} />
    </Pressable> : null}
    {flat || expanded ? rows.map((entry, index) => {
      const running = entry.kind === "personal" && entry.summary.running;
      const kindLabel = entry.kind === "shared" ? "协作群" : "个人群";
      const preview = groupPreview(entry);
      const time = entry.kind === "personal" ? formatRelativeTime(entry.summary.latestMessage?.createdAt, Date.now()) : undefined;
      const targetKey = groupTargetKey(entry.target.nodeId, entry.target.groupId, entry.kind === "shared");
      const unreadCount = unread?.[targetKey]?.count ?? 0;
      const muted = mutedTargets?.[targetKey]?.muted === true;
      const unreadA11y = unreadCount > 0 ? `${unreadCount} 条未读${muted ? "（已静音）" : ""}` : null;
      return <Pressable key={entry.key} accessibilityRole="button"
        accessibilityLabel={[entry.title, kindLabel, running ? "正在回复" : null, unreadA11y, time, preview].filter(Boolean).join("，")}
        accessibilityHint={organizing ? "点按整理群聊" : MENU_HINT}
        accessibilityActions={MENU_ACTION}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") onMenu(entry); }}
        onPress={() => onOpen(entry.target)}
        onLongPress={() => onMenu(entry)}
        delayLongPress={320}
        style={({ pressed }) => [styles.row, compact && styles.compactRow, { backgroundColor: pressed ? colors.v2Soft : "transparent" }]}>
        <View>
          <GroupAvatarStack members={entry.members} size={compact ? 28 : 32} />
          <BotUnreadBadge count={unreadCount} muted={muted} />
        </View>
        <View style={[styles.rowBody, { paddingVertical: compact ? metrics.space.xs : metrics.space.md,
          borderTopWidth: index ? StyleSheet.hairlineWidth : 0, borderTopColor: colors.hairline }]}>
          <View style={styles.rowTitle}>
            <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flexShrink: 1 })}>{entry.title}</Text>
            <Badge label={kindLabel} tone="muted" />
            {running ? <Badge label="回复中" tone="online" /> : null}
            {time && <Text style={text(fonts.tiny, { color: colors.textTertiary, marginLeft: "auto" })}>{time}</Text>}
          </View>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>{preview}</Text>
        </View>
      </Pressable>;
    }) : null}
    {directoryError ? <Hint accessibilityLiveRegion="polite" style={styles.hint}>{directoryError}</Hint> : null}
    {sharedError ? <Hint accessibilityLiveRegion="polite" style={styles.hint}>{sharedError}</Hint> : null}
  </View>;
}

/** Pin-stage tile for a group: avatar stack, title and the same star badge as pinned Bots. */
export function BotGroupPinnedTile({ entry, unread, mutedTargets, onOpen, onMenu, onUnpin }: {
  entry: HomeGroupEntry;
  onUnpin?: (() => void) | undefined;
  unread?: Readonly<Record<string, UnreadEntry>>;
  mutedTargets?: Readonly<Record<string, MutedTargetRule>>;
  onOpen: (target: BotGroupTarget) => void;
  onMenu: (entry: HomeGroupEntry) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const targetKey = groupTargetKey(entry.target.nodeId, entry.target.groupId, entry.kind === "shared");
  const unreadCount = unread?.[targetKey]?.count ?? 0;
  const muted = mutedTargets?.[targetKey]?.muted === true;
  const botCount = entry.members.filter(member => member.status === "active").length;
  const detail = entry.kind === "shared" ? `${entry.shared.members.length} 位成员 · ${botCount} 位 Bot`
    : `${botCount} 位 Bot${entry.summary.running ? " · 回复中" : ""}`;
  const unreadA11y = unreadCount > 0 ? `，${unreadCount} 条未读${muted ? "（已静音）" : ""}` : "";
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={`置顶${entry.kind === "shared" ? "协作群" : "个人群"} ${entry.title}${unreadA11y}，${detail}`}
    accessibilityHint={MENU_HINT}
    accessibilityActions={onUnpin ? [...MENU_ACTION, { name: "unpin", label: "取消置顶" }] : MENU_ACTION}
    onAccessibilityAction={event => {
      if (event.nativeEvent.actionName === "longpress") onMenu(entry);
      if (event.nativeEvent.actionName === "unpin") onUnpin?.();
    }}
    onPress={() => onOpen(entry.target)}
    onLongPress={() => onMenu(entry)}
    delayLongPress={320}
    style={({ pressed }) => [styles.pinnedTile, { backgroundColor: pressed ? colors.v2Soft : "transparent" }]}
  >
    <View style={styles.pinnedStack}>
      <GroupAvatarStack members={entry.members} size={botCount > 2 ? 48 : 54} showCount={false} />
      <BotUnreadBadge count={unreadCount} muted={muted} />
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 44, paddingLeft: 12 }}>
      <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "700", maxWidth: "70%" })}>{entry.title}</Text>
      <BotPinBadge name={entry.title} onUnpin={onUnpin} />
    </View>
    <Text style={text(fonts.tiny, { color: colors.textSecondary, marginTop: -6, textAlign: "center" })}>{detail}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  section: { marginTop: metrics.space.xs },
  header: { minHeight: 44, paddingHorizontal: metrics.space.xl, flexDirection: "row", alignItems: "center", gap: metrics.space.xs + 2 },
  avatars: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  row: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: metrics.space.md, paddingHorizontal: metrics.space.xl },
  compactRow: { minHeight: 52 },
  rowBody: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.xs },
  hint: { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.xs },
  pinnedTile: { width: "50%", alignItems: "center", paddingVertical: metrics.space.xs, borderRadius: metrics.radius.card },
  pinnedStack: { minWidth: 74, height: 74, alignItems: "center", justifyContent: "center" },
});
