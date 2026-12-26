import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotGroupBotView } from "@dsh-mobile/protocol";
import { extractBotPreviewText } from "../../store/bot-cache.ts";
import type { BotGroupTarget } from "../../store/bot-group-store.ts";
import { groupTargetKey, type MutedTargetRule, type UnreadEntry } from "../../store/notification-prefs.ts";
import { BotAvatar, BotPinBadge } from "./BotAvatar.tsx";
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
    {active.slice(0, 3).map((member, index) => <View key={member.botId} style={{ marginLeft: index === 0 ? 0 : -8 }}>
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
export function BotGroupHomeSection({ rows, expanded, directoryError, sharedError, compact = false, unread, mutedTargets, onToggle, onOpen, onMenu }: {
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
    {rows.length > 0 ? <Pressable
      accessibilityRole="button"
      accessibilityLabel={`群聊，${rows.length} 个`}
      accessibilityState={{ expanded }}
      onPress={onToggle}
      style={({ pressed }) => [styles.header, { opacity: pressed ? 0.72 : 1 }]}
    >
      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>群聊</Text>
      <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{rows.length}</Text>
      <RotatingChevron expanded={expanded} size={11} color={colors.textTertiary} />
    </Pressable> : null}
    {expanded ? rows.map((entry, index) => {
      const running = entry.kind === "personal" && entry.summary.running;
      const kindLabel = entry.kind === "shared" ? "协作群" : "个人群";
      const preview = groupPreview(entry);
      const time = entry.kind === "personal" ? formatRelativeTime(entry.summary.latestMessage?.createdAt, Date.now()) : undefined;
      const targetKey = groupTargetKey(entry.target.nodeId, entry.target.groupId, entry.kind === "shared");
      const unreadCount = unread?.[targetKey]?.count ?? 0;
      const muted = mutedTargets?.[targetKey]?.muted === true;
      const unreadLabel = unreadCount > 99 ? "99+" : String(unreadCount);
      const unreadA11y = unreadCount > 0 ? `${unreadCount} 条未读${muted ? "（已静音）" : ""}` : null;
      return <Pressable key={entry.key} accessibilityRole="button"
        accessibilityLabel={[entry.title, kindLabel, running ? "正在回复" : null, unreadA11y, time, preview].filter(Boolean).join("，")}
        accessibilityHint={MENU_HINT}
        accessibilityActions={MENU_ACTION}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") onMenu(entry); }}
        onPress={() => onOpen(entry.target)}
        onLongPress={() => onMenu(entry)}
        delayLongPress={320}
        style={({ pressed }) => [styles.row, compact && styles.compactRow, { backgroundColor: pressed ? colors.v2Soft : "transparent" }]}>
        <GroupAvatarStack members={entry.members} size={compact ? 28 : 32} />
        <View style={[styles.rowBody, { paddingVertical: compact ? metrics.space.xs : metrics.space.md,
          borderTopWidth: index ? StyleSheet.hairlineWidth : 0, borderTopColor: colors.hairline }]}>
          <View style={styles.rowTitle}>
            <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flexShrink: 1 })}>{entry.title}</Text>
            <Badge label={kindLabel} tone="muted" />
            {running ? <Badge label="回复中" tone="online" /> : null}
            {time && <Text style={text(fonts.tiny, { color: colors.textTertiary, marginLeft: "auto" })}>{time}</Text>}
            {unreadCount > 0 ? (
              <View style={[styles.unreadBadge, !time && { marginLeft: "auto" }, muted
                ? { backgroundColor: colors.bgPill, borderWidth: 1, borderColor: colors.borderStrong }
                : { backgroundColor: colors.danger }]}>
                <Text style={text(fonts.micro, { color: muted ? colors.textTertiary : colors.invert, weight: "700" })}>
                  {unreadLabel}
                </Text>
              </View>
            ) : null}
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
export function BotGroupPinnedTile({ entry, unread, mutedTargets, onOpen, onMenu }: {
  entry: HomeGroupEntry;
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
  const unreadLabel = unreadCount > 99 ? "99+" : String(unreadCount);
  const unreadA11y = unreadCount > 0 ? `，${unreadCount} 条未读${muted ? "（已静音）" : ""}` : "";
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={`置顶${entry.kind === "shared" ? "协作群" : "个人群"} ${entry.title}${unreadA11y}`}
    accessibilityHint={MENU_HINT}
    accessibilityActions={MENU_ACTION}
    onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") onMenu(entry); }}
    onPress={() => onOpen(entry.target)}
    onLongPress={() => onMenu(entry)}
    delayLongPress={320}
    style={({ pressed }) => [styles.pinnedTile, { backgroundColor: pressed ? colors.v2Soft : "transparent" }]}
  >
    <View style={[styles.pinnedStack, { backgroundColor: colors.v2Soft, borderColor: colors.hairline }]}>
      <GroupAvatarStack members={entry.members} size={28} showCount={false} />
      <BotPinBadge size={74} />
      {unreadCount > 0 ? (
        <View style={[styles.unreadBadge, styles.pinnedUnread, muted
          ? { backgroundColor: colors.bgPill, borderWidth: 1, borderColor: colors.borderStrong }
          : { backgroundColor: colors.danger }]}>
          <Text style={text(fonts.micro, { color: muted ? colors.textTertiary : colors.invert, weight: "700" })}>
            {unreadLabel}
          </Text>
        </View>
      ) : null}
    </View>
    <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", maxWidth: 92, textAlign: "center" })}>
      {entry.title}
    </Text>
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
  pinnedTile: { width: "50%", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.xs, borderRadius: metrics.radius.card },
  pinnedStack: { width: 74, height: 74, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center", position: "relative" },
  unreadBadge: { minWidth: 18, minHeight: 18, borderRadius: 18, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  pinnedUnread: { position: "absolute", top: -2, right: -3 },
});
