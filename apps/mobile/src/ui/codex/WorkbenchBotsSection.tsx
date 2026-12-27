import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotHomePrefsState, BotHomePrefsStore } from "../../store/bot-home-prefs.ts";
import type { BotStoreSnapshot } from "../../store/bot-store.ts";
import { botFolderMoveAction } from "./bot-folder-actions.ts";
import { BotAvatar, BotPinBadge } from "./BotAvatar.tsx";
import { BotContextMenu } from "./BotContextMenu.tsx";
import { homeBotStatus, homeBotUnread, canOpenBotSettings, resolveDisplayBots, useBotHomeToast, type BotHomeSectionProps, type DisplayBotRow } from "./BotHomeSection.tsx";
import { useHomeFold } from "./HomeFeedback.tsx";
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
  onToast: notify,
}: WorkbenchBotsSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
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
    <View style={[styles.wrap, { borderBottomColor: colors.hairline }]}>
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
        <RotatingChevron expanded={!collapsed} size={11} color={colors.textTertiary} />
        <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>常用 Bot</Text>
        <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{optedRows.length}</Text>
      </Pressable>
      {!collapsed && <View style={styles.list}>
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
            style={({ pressed }) => [styles.botRow, { backgroundColor: pressed ? colors.v2Soft : "transparent" }]}
          >
            <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={38} presence={presence}
              unreadCount={notice.count} muted={notice.muted} />
            <View style={{ flexShrink: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>{row.displayName}</Text>
                {pinned && <BotPinBadge name={row.displayName} />}
              </View>
              <Text style={text(fonts.tiny, { color: presence === "online" ? colors.online : colors.textSecondary })}>{label}</Text>
            </View>
          </Pressable>;
        })}
      </View>}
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
  wrap: {
    paddingHorizontal: metrics.space.xl,
    paddingTop: metrics.space.xs,
    paddingBottom: metrics.space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toggleBtn: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs + 2,
  },
  list: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 5,
    columnGap: 18,
  },
  botRow: {
    minHeight: 44,
    maxWidth: 128,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
});
