import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { BotHomePrefsState, BotHomePrefsStore } from "../../store/bot-home-prefs.ts";
import type { BotStoreSnapshot } from "../../store/bot-store.ts";
import { botFolderMoveAction } from "./bot-folder-actions.ts";
import { BotAvatar, BotPinBadge } from "./BotAvatar.tsx";
import { BotContextMenu } from "./BotContextMenu.tsx";
import { homeBotStatus, homeBotUnread, canOpenBotSettings, resolveDisplayBots, useBotHomeToast, type BotHomeSectionProps, type DisplayBotRow } from "./BotHomeSection.tsx";
import { useHomeFold } from "./HomeFeedback.tsx";
import { ChevronRightIcon } from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface WorkbenchBotsSectionProps {
  visible?: boolean;
  snapshot: BotStoreSnapshot | null;
  prefs: BotHomePrefsState;
  prefsStore: BotHomePrefsStore | null;
  unread?: BotHomeSectionProps["unread"];
  mutedTargets?: BotHomeSectionProps["mutedTargets"];
  onOpenBot: BotHomeSectionProps["onOpenBot"];
  onShowAll?: () => void;
  onToast?: BotHomeSectionProps["onToast"];
}

/** Workbench shows only opted-in Bots still present in the account's directory. */
export function WorkbenchBotsSection({
  visible = true,
  snapshot,
  prefs,
  prefsStore,
  unread,
  mutedTargets,
  onOpenBot,
  onShowAll,
  onToast: notify,
}: WorkbenchBotsSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, fontScale = 1 } = useWindowDimensions();
  const narrow = width <= 360;
  const previewCount = narrow && fonts.title * fontScale > 18 ? 3 : 4;
  const fold = useHomeFold();
  const onToast = useBotHomeToast(visible, notify);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const collapsed = prefs.workbenchBotsCollapsed;
  const rows = prefs.workbenchKeys.length ? resolveDisplayBots(snapshot, prefs) : [];
  const rowByKey = new Map(rows.map(row => [row.key, row]));
  const optedRows = prefs.workbenchKeys.map(key => rowByKey.get(key)).filter((row): row is DisplayBotRow => !!row);
  const selected = optedRows.find(row => row.key === menuKey);
  const target = selected ? { ...selected, pinned: prefs.pinnedKeys.includes(selected.key), shownInWorkbench: true } : null;
  const close = () => setMenuKey(null);
  useEffect(() => {
    if (!visible || !selected || collapsed) setMenuKey(null);
  }, [visible, selected?.key, collapsed]);
  if (optedRows.length === 0) return null;

  return (
    <View style={{ marginHorizontal: narrow ? metrics.space.lg : metrics.space.xl, marginTop: metrics.space.sm,
      marginBottom: collapsed ? 2 : 7, borderBottomWidth: collapsed ? StyleSheet.hairlineWidth : 0, borderBottomColor: colors.hairline }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`常用 Bot，${optedRows.length} 个，${collapsed ? "展开" : "收起"}`}
          accessibilityState={{ expanded: !collapsed }}
          onPress={() => {
            fold();
            void prefsStore?.setWorkbenchBotsCollapsed(!collapsed).catch(() => onToast("常用 Bot 折叠状态未保存，请重试", "error"));
          }}
          style={({ pressed }) => [styles.toggleBtn, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Text style={text(fonts.title, { color: colors.text, weight: "700" })}>常用 Bot</Text>
          <RotatingChevron expanded={!collapsed} size={14} color={colors.textSecondary} />
          {collapsed && <View importantForAccessibility="no-hide-descendants" style={[styles.previews, { gap: narrow ? 1 : 4, marginLeft: narrow ? 4 : 7 }]}>
            {optedRows.slice(0, previewCount).map(row => <View key={row.key} style={{ borderRadius: 12, backgroundColor: colors.v2Soft }}>
              <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={narrow ? 20 : 24} />
            </View>)}
          </View>}
        </Pressable>
        {onShowAll && <Pressable accessibilityRole="button" accessibilityLabel="查看全部 Bot" onPress={onShowAll}
          style={({ pressed }) => [styles.all, { opacity: pressed ? 0.65 : 1 }]}>
          <Text style={text(fonts.small, { color: colors.textSecondary })}>全部</Text>
          <ChevronRightIcon size={14} color={colors.textSecondary} />
        </Pressable>}
      </View>
      {!collapsed && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        style={{ flexGrow: 0 }} contentContainerStyle={[styles.list, { gap: narrow ? 2 : 6 }]}>
        {optedRows.map(row => {
          const { presence, label } = homeBotStatus(row, snapshot?.active ?? null);
          const notice = homeBotUnread(row, unread, mutedTargets);
          const pinned = prefs.pinnedKeys.includes(row.key);
          return <Pressable
            key={row.key}
            accessibilityRole="button"
            accessibilityLabel={[row.displayName, pinned && "已置顶", label + notice.label, row.description, "打开 Bot 对话"].filter(Boolean).join("，")}
            accessibilityHint="点按打开对话，长按打开 Bot 操作菜单"
            accessibilityActions={[{ name: "longpress", label: "打开 Bot 操作菜单" }]}
            onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") setMenuKey(row.key); }}
            onPress={() => onOpenBot(row.nodeId, row.botId)}
            onLongPress={() => setMenuKey(row.key)}
            delayLongPress={320}
            style={({ pressed }) => [styles.botTile, { backgroundColor: pressed ? colors.v2Soft : "transparent" }]}
          >
            <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={42} presence={presence}
              unreadCount={notice.count} muted={notice.muted} />
            <View style={styles.name}>
              <Text numberOfLines={1} ellipsizeMode="tail" style={text(fonts.small, { color: colors.text, weight: "500", flexShrink: 1 })}>{row.displayName}</Text>
              {pinned && <BotPinBadge name={row.displayName} />}
            </View>
          </Pressable>;
        })}
      </ScrollView>}
      {visible && !collapsed && <BotContextMenu
        visible={target !== null}
        target={target}
        onClose={close}
        folderMove={botFolderMoveAction(prefs, prefsStore, target, close, onToast)}
        onTogglePin={target && prefsStore ? () => {
          close();
          void prefsStore.togglePinned(target.key, !target.pinned).then(pinned => {
            onToast(pinned ? `已在 Bot 列表置顶「${target.displayName}」` : `已取消置顶「${target.displayName}」`);
          }, error => onToast(error instanceof RangeError ? "置顶已满，请先取消一项置顶" : "置顶设置未保存，请重试", "error"));
        } : undefined}
        onToggleWorkbench={target && prefsStore ? () => {
          close();
          void prefsStore.toggleWorkbench(target.key, false).then(() => {
            onToast(`已从工作台移除「${target.displayName}」`);
          }, () => onToast("未能从工作台移除，请重试", "error"));
        } : undefined}
        onOpenSettings={target && canOpenBotSettings(target, snapshot) ? () => {
          close();
          onOpenBot(target.nodeId, target.botId, true);
        } : undefined}
      />}
    </View>
  );
}

const styles = StyleSheet.create({
  toggleBtn: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  previews: { flexDirection: "row", flexShrink: 1, overflow: "hidden" },
  all: { minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 },
  list: {
    flexGrow: 1,
    flexDirection: "row",
    justifyContent: "space-around",
    paddingTop: 5,
  },
  botTile: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 60,
    minWidth: 60,
    maxWidth: "26%",
    minHeight: 44,
    borderRadius: 12,
    paddingBottom: metrics.space.xs,
    alignItems: "center",
    gap: 3,
  },
  name: { maxWidth: "100%", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3 },
});
