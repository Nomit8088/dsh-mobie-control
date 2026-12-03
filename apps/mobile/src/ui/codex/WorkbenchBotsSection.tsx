import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotHomePrefsState, BotHomePrefsStore } from "../../store/bot-home-prefs.ts";
import { canCreatePersonalBot, type BotStoreSnapshot } from "../../store/bot-store.ts";
import { ManagedBotAppearanceSheet } from "../../screens/ManagedBotAppearanceSheet.tsx";
import { botFolderMoveAction } from "./bot-folder-actions.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { BotContextMenu, type BotContextMenuTarget } from "./BotContextMenu.tsx";
import { botPresenceKind, resolveDisplayBots, type DisplayBotRow } from "./BotHomeSection.tsx";
import { PlusIcon } from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { Badge, text } from "./Primitives.tsx";
import { personalBotStateLabel } from "./personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface WorkbenchBotsSectionProps {
  snapshot: BotStoreSnapshot | null;
  prefs: BotHomePrefsState;
  prefsStore: BotHomePrefsStore | null;
  onOpenBot: (nodeId: string, botId: string) => void;
  onCreateBot?: () => void;
  onToast?: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

/**
 * Orca-inspired collapsible `Bots` group rendered inside the Workbench `FlatList`
 * `ListHeaderComponent` (scrolls naturally with the workspace list; zero frozen chrome).
 *
 * Security & visibility invariants:
 *  - Renders ONLY Bots that are BOTH currently authorized in `snapshot` AND opted-in
 *    via `prefs.workbenchKeys`.
 *  - When 0 opted-in Bots remain (or revoked/deleted), renders `null` (0dp footprint).
 */
export function WorkbenchBotsSection({
  snapshot,
  prefs,
  prefsStore,
  onOpenBot,
  onCreateBot,
  onToast,
}: WorkbenchBotsSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [menuTarget, setMenuTarget] = useState<BotContextMenuTarget | null>(null);
  const [managedAppearanceKey, setManagedAppearanceKey] = useState<string | null>(null);

  if (prefs.workbenchKeys.length === 0) return null;

  const allRows = resolveDisplayBots(snapshot, prefs);
  const rowByKey = new Map(allRows.map(row => [row.key, row]));
  const optedRows = prefs.workbenchKeys
    .map(key => rowByKey.get(key))
    .filter((row): row is DisplayBotRow => row !== undefined);

  if (optedRows.length === 0) return null;

  const managedAppearanceRow = optedRows.find(row => row.key === managedAppearanceKey && !row.isPersonal);
  const collapsed = prefs.workbenchBotsCollapsed;
  const onlineRows = optedRows.filter(row => row.status !== "offline");
  const offlineRows = optedRows.filter(row => row.status === "offline");
  const pinnedSet = new Set(prefs.pinnedKeys);
  const personal = snapshot?.personal;
  const showCreate = Boolean(
    onCreateBot &&
      (personal?.createIntent || (personal && canCreatePersonalBot(personal))),
  );

  const openMenu = (row: DisplayBotRow) => {
    setMenuTarget({
      key: row.key,
      nodeId: row.nodeId,
      botId: row.botId,
      displayName: row.displayName,
      avatar: row.avatar,
      accessory: row.accessory,
      isPersonal: row.isPersonal,
      canEditPersonal: false,
      canDeletePersonal: false,
      pinned: pinnedSet.has(row.key),
      shownInWorkbench: true,
    });
  };

  return (
    <View style={[styles.wrap, { borderBottomColor: colors.hairline }]}>
      <View style={styles.headerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Bots，${optedRows.length} 个，${collapsed ? "展开" : "收起"}`}
          accessibilityState={{ expanded: !collapsed }}
          onPress={() => void prefsStore?.setWorkbenchBotsCollapsed(!collapsed)}
          style={({ pressed }) => [styles.toggleBtn, { opacity: pressed ? 0.7 : 1 }]}
        >
          <RotatingChevron expanded={!collapsed} collapsedDeg={0} expandedDeg={90} size={11} color={colors.textTertiary} />
          <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>Bots</Text>
          <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{optedRows.length}</Text>
        </Pressable>
        {showCreate && onCreateBot ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="创建个人 Bot"
            onPress={onCreateBot}
            style={({ pressed }) => [styles.plusBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
          >
            <PlusIcon size={16} color={colors.textSecondary} />
          </Pressable>
        ) : null}
      </View>

      {!collapsed ? (
        <View style={styles.list}>
          {onlineRows.map(row => {
            const stateBadge =
              row.personalState && row.personalState !== "ready"
                ? personalBotStateLabel[row.personalState]
                : null;
            return (
              <Pressable
                key={row.key}
                accessibilityRole="button"
                accessibilityLabel={`${row.displayName}，打开 Bot 对话`}
                accessibilityHint="点按打开对话，长按打开 Bot 操作菜单"
                onPress={() => onOpenBot(row.nodeId, row.botId)}
                onLongPress={() => openMenu(row)}
                delayLongPress={320}
                style={({ pressed }) => [
                  styles.botRow,
                  { backgroundColor: pressed ? colors.bgRow : "transparent" },
                ]}
              >
                <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={38} presence={botPresenceKind(row)} />
                <View style={styles.botBody}>
                  <View style={styles.botTop}>
                    <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
                      {row.displayName}
                    </Text>
                    {stateBadge ? <Badge label={stateBadge} tone="muted" /> : null}
                  </View>
                  <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
                    {row.description.trim() || (row.isPersonal ? "个人 Bot · 主聊天" : "已授权 Bot · 主聊天")}
                  </Text>
                </View>
              </Pressable>
            );
          })}

          {offlineRows.map(row => (
            <Pressable
              key={row.key}
              accessibilityRole="button"
              accessibilityLabel={`${row.displayName} 离线，点击查看离线缓存`}
              onPress={() => onOpenBot(row.nodeId, row.botId)}
              onLongPress={() => openMenu(row)}
              delayLongPress={320}
              style={({ pressed }) => [styles.offlineRow, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
            >
              <Text style={text(fonts.tiny, { color: colors.textTertiary, lineHeight: Math.round(fonts.tiny * 1.45) })}>
                {`暂时无法连接到「${row.displayName}」，恢复后可实时对话${row.hasCache ? "（点击查看离线缓存）" : ""}`}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <BotContextMenu
        visible={menuTarget !== null}
        target={menuTarget}
        allowWorkbenchToggle
        onClose={() => setMenuTarget(null)}
        folderMove={botFolderMoveAction(prefs, prefsStore, menuTarget, () => setMenuTarget(null), onToast)}
        onTogglePin={() => {
          if (!menuTarget || !prefsStore) return;
          const target = menuTarget;
          setMenuTarget(null);
          void prefsStore.togglePinned(target.key).then(pinned => {
            onToast?.(pinned ? `已在 Bot 列表置顶「${target.displayName}」` : `已取消置顶「${target.displayName}」`, "info");
          });
        }}
        onToggleWorkbench={() => {
          if (!menuTarget || !prefsStore) return;
          const target = menuTarget;
          setMenuTarget(null);
          void prefsStore.toggleWorkbench(target.key).then(() => {
            onToast?.(`已从工作台移除「${target.displayName}」`, "info");
          });
        }}
        onEditAppearance={menuTarget && !menuTarget.isPersonal && prefsStore ? () => {
          setManagedAppearanceKey(menuTarget.key);
          setMenuTarget(null);
        } : undefined}
        onOpenMore={() => {
          if (!menuTarget) return;
          const target = menuTarget;
          setMenuTarget(null);
          onOpenBot(target.nodeId, target.botId);
        }}
      />
      {managedAppearanceRow && prefsStore ? (
        <ManagedBotAppearanceSheet
          key={managedAppearanceRow.key}
          botKey={managedAppearanceRow.key}
          name={managedAppearanceRow.displayName}
          appearance={managedAppearanceRow}
          prefsStore={prefsStore}
          onClose={() => setManagedAppearanceKey(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: metrics.space.lg,
    paddingTop: metrics.space.xs,
    paddingBottom: metrics.space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  toggleBtn: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs + 2,
  },
  plusBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  list: {
    gap: 2,
  },
  botRow: {
    minHeight: 54,
    borderRadius: 12,
    paddingHorizontal: metrics.space.xs,
    paddingVertical: metrics.space.xs + 2,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm + 2,
  },
  botBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  botTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
  },
  offlineRow: {
    minHeight: 44,
    borderRadius: 10,
    paddingLeft: 48,
    paddingRight: metrics.space.sm,
    justifyContent: "center",
  },
});
