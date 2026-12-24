import { Fragment, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BOT_PERSONAL_DEFAULT_AVATAR, type AppBotDirectoryItem, type BotCapabilityPack, type BotPersonalItem } from "@dsh-mobile/protocol";
import { botAppearancePreference, botPrefKey, DEFAULT_BOT_HOME_PREFS, type BotHomePrefsState, type BotHomePrefsStore } from "../../store/bot-home-prefs.ts";
import { botTargetKey, type MutedTargetRule, type UnreadEntry } from "../../store/notification-prefs.ts";
import { folderNameErrorLabel, projectBotFolders } from "../../store/bot-folders.ts";
import { resolveBotAppearance, type BotAppearance } from "../../theme/bot-appearance.ts";
import { canCreatePersonalBot, type BotMessagePreview, type BotStore, type BotStoreSnapshot } from "../../store/bot-store.ts";
import type { CachedBotSummary } from "../../store/bot-cache.ts";
import type { BotGroupsSnapshot, BotGroupTarget } from "../../store/bot-group-store.ts";
import { PersonalBotSettings } from "../../screens/PersonalBotSettings.tsx";
import { botFolderMoveAction } from "./bot-folder-actions.ts";
import { botRowPreviewSubtitle } from "./bot-ui-helpers.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { BotContextMenu, type BotContextMenuTarget } from "./BotContextMenu.tsx";
import { BotFolderMenu, type BotFolderMenuTarget } from "./BotFolderMenu.tsx";
import { BotGroupContextMenu } from "./BotGroupContextMenu.tsx";
import { BotGroupHomeSection, BotGroupPinnedTile } from "./BotGroupHomeSection.tsx";
import { botHomeBlocks, homeGroupEntries, homeGroupSectionRows, projectHomePins, type HomeGroupEntry } from "./bot-home-view.ts";
import { HomeLoading, useHomeFold } from "./HomeFeedback.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { ActionButton, Badge, Card, Hint, text } from "./Primitives.tsx";
import { personalBotError, personalBotStateLabel } from "./personal-bot-view.ts";
import { failureLabel } from "./platform-account-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface DisplayBotRow extends BotAppearance {
  readonly key: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly nodeDisplayName: string;
  readonly description: string;
  readonly packs: readonly BotCapabilityPack[];
  readonly personalItem?: BotPersonalItem;
  readonly personalState?: BotPersonalItem["state"];
  readonly status: "online" | "offline" | "unknown" | "cached";
  readonly hasCache: boolean;
  readonly updatedAt?: number;
  readonly lastMessagePreview?: string;
  readonly lastMessageAt?: number;
}

function resolveRowPreview(
  recent: BotMessagePreview | undefined,
  cached: CachedBotSummary | undefined,
): { readonly lastMessagePreview?: string; readonly lastMessageAt?: number } {
  if (recent && cached?.lastMessagePreview && cached.lastMessageAt !== undefined) {
    if (cached.lastMessageAt > recent.at) {
      return { lastMessagePreview: cached.lastMessagePreview, lastMessageAt: cached.lastMessageAt };
    }
    return { lastMessagePreview: recent.text, lastMessageAt: recent.at };
  }
  if (recent) {
    return { lastMessagePreview: recent.text, lastMessageAt: recent.at };
  }
  if (cached?.lastMessagePreview) {
    return {
      lastMessagePreview: cached.lastMessagePreview,
      ...(cached.lastMessageAt !== undefined ? { lastMessageAt: cached.lastMessageAt } : {}),
    };
  }
  return {};
}

function mergeRuntimeBots(
  live: readonly AppBotDirectoryItem[],
  cached: readonly CachedBotSummary[],
  recentPreviews: Readonly<Record<string, BotMessagePreview>> | undefined,
  prefs: BotHomePrefsState,
): DisplayBotRow[] {
  const cacheMap = new Map(cached.map(item => [botPrefKey(item.nodeId, item.botId), item]));
  if (live.length > 0) {
    return live.map(item => {
      const key = botPrefKey(item.nodeId, item.bot.botId);
      const cachedRow = cacheMap.get(key);
      const preview = resolveRowPreview(recentPreviews?.[key], cachedRow);
      return {
        key,
        nodeId: item.nodeId,
        botId: item.bot.botId,
        displayName: item.bot.displayName,
        ...resolveBotAppearance(item.bot.avatar, botAppearancePreference(prefs, key)),
        nodeDisplayName: item.nodeDisplayName,
        description: item.bot.description ?? "",
        packs: item.bot.capabilityPacks,
        status: item.presence,
        hasCache: cachedRow !== undefined,
        ...(cachedRow ? { updatedAt: cachedRow.updatedAt } : {}),
        ...preview,
      };
    });
  }
  return cached.map(bot => {
    const key = botPrefKey(bot.nodeId, bot.botId);
    const preview = resolveRowPreview(recentPreviews?.[key], bot);
    return {
      key,
      nodeId: bot.nodeId,
      botId: bot.botId,
      displayName: bot.displayName,
      ...resolveBotAppearance(bot.avatar, botAppearancePreference(prefs, key)),
      nodeDisplayName: bot.nodeDisplayName,
      description: bot.description,
      packs: bot.capabilityPacks,
      status: "cached",
      hasCache: true,
      updatedAt: bot.updatedAt,
      ...preview,
    };
  });
}

/** Merge user-created Bots with live presence and encrypted offline cache into one ordered list. */
export function resolveDisplayBots(snapshot: BotStoreSnapshot | null, prefs = DEFAULT_BOT_HOME_PREFS): DisplayBotRow[] {
  if (!snapshot) return [];
  const unsupported = snapshot.directoryStatus === "unsupported";
  const runtimeRows = unsupported
    ? []
    : mergeRuntimeBots(snapshot.bots ?? [], snapshot.cachedBots ?? [], snapshot.recentPreviews, prefs);
  const personalBots = snapshot.personal?.directory?.bots ?? [];
  const runtimeByKey = new Map(runtimeRows.map(row => [row.key, row]));

  const ownedRows = personalBots.flatMap((item): DisplayBotRow[] => {
    const key = botPrefKey(item.nodeId, item.botId);
    const match = runtimeByKey.get(key);
    runtimeByKey.delete(key);
    if (item.state === "deleted") return [];
    const fallbackPreview = !match ? resolveRowPreview(snapshot.recentPreviews?.[key], undefined) : {};
    return [
      {
        key,
        nodeId: item.nodeId,
        botId: item.botId,
        displayName: item.displayName,
        avatar: item.avatar,
        accessory: botAppearancePreference(prefs, key)?.accessory ?? null,
        nodeDisplayName: match?.nodeDisplayName ?? "我的 Bot",
        description: match?.description ?? "",
        packs: match?.packs ?? [],
        personalItem: item,
        personalState: item.state,
        status: match?.status ?? "unknown",
        hasCache: match?.hasCache ?? false,
        ...(match?.updatedAt !== undefined ? { updatedAt: match.updatedAt } : {}),
        ...(match?.lastMessagePreview !== undefined
          ? { lastMessagePreview: match.lastMessagePreview }
          : fallbackPreview.lastMessagePreview !== undefined
            ? { lastMessagePreview: fallbackPreview.lastMessagePreview }
            : {}),
        ...(match?.lastMessageAt !== undefined
          ? { lastMessageAt: match.lastMessageAt }
          : fallbackPreview.lastMessageAt !== undefined
            ? { lastMessageAt: fallbackPreview.lastMessageAt }
            : {}),
      },
    ];
  });

  return ownedRows.concat([...runtimeByKey.values()]);
}

export function botPresenceKind(row: DisplayBotRow): "online" | "warn" | "preparing" | "muted" {
  if (row.personalState === "preparing" || row.personalState === "deleting") return "preparing";
  if (row.personalState === "failed" || row.status === "offline") return "warn";
  if (row.status === "online") return "online";
  return "muted";
}

export { botRowPreviewSubtitle };

function formatCompactTime(epochMs?: number): string | null {
  if (epochMs === undefined || !Number.isFinite(epochMs)) return null;
  const diff = Math.max(0, Date.now() - epochMs);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const date = new Date(epochMs);
  const now = new Date();
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function BotListSectionHeader({
  title,
  count,
  expanded,
  accessibilityLabel,
  trailing,
  onToggle,
  onLongPress,
}: {
  title: string;
  count: number;
  expanded: boolean;
  accessibilityLabel: string;
  trailing?: string | undefined;
  onToggle: () => void;
  onLongPress?: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ expanded }}
      accessibilityHint={onLongPress ? "长按管理分组" : undefined}
      accessibilityActions={onLongPress ? [{ name: "longpress", label: "管理分组" }] : undefined}
      onAccessibilityAction={event => {
        if (event.nativeEvent.actionName === "longpress") onLongPress?.();
      }}
      onPress={onToggle}
      onLongPress={onLongPress}
      delayLongPress={320}
      style={({ pressed }) => [styles.groupHeader, { opacity: pressed ? 0.72 : 1 }]}
    >
      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "500" })}>{title}</Text>
      <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{count}</Text>
      <RotatingChevron expanded={expanded} size={11} color={colors.textTertiary} />
      {trailing ? <Text style={text(fonts.micro, { color: colors.textTertiary, marginLeft: "auto" })}>{trailing}</Text> : null}
    </Pressable>
  );
}

export interface BotHomeSectionProps {
  visible?: boolean;
  snapshot: BotStoreSnapshot | null;
  botStore: BotStore;
  prefs: BotHomePrefsState;
  prefsStore: BotHomePrefsStore | null;
  /** True only when the current account also has DSH Workbench access. */
  hasWorkbench: boolean;
  onOpenBot: (nodeId: string, botId: string) => void;
  onCreateBot: () => void;
  onOpenDrawer?: () => void;
  onRefresh?: () => void;
  onToast?: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
  searchQuery?: string;
  compact?: boolean;
  /** Group chats for the 「群聊」 section and pinned group tiles; omitted when groups are unavailable. */
  groups?: BotGroupsSnapshot;
  unread?: Readonly<Record<string, UnreadEntry>> | undefined;
  mutedTargets?: Readonly<Record<string, MutedTargetRule>> | undefined;
  onOpenGroup?: (target: BotGroupTarget) => void;
}

/**
 * Grok-inspired airy pure-Bot list, in `botHomeBlocks` order:
 *  - Top pinned big-avatar stage (local per-account pin), Bots and group chats mixed in pin order
 *  - 「群聊」: unpinned group chats under a collapsible header
 *  - Collapsible Bot sections. With no custom folder: "我的 Bot".
 *    After the first folder: user folders, then the residual "未分组" bucket.
 *  - Borderless full-bleed chat rows (NO Local Assistant card — Drawer-only)
 *  - Long-press context popover menu for Pin / Move / Workbench toggle / Personal settings / Delete;
 *    groups get a pin-only popover
 */
export function BotHomeSection({
  visible = true,
  snapshot,
  botStore,
  prefs,
  prefsStore,
  hasWorkbench,
  onOpenBot,
  onCreateBot,
  onOpenDrawer,
  onRefresh,
  onToast,
  searchQuery = "",
  compact = false,
  groups,
  unread,
  mutedTargets,
  onOpenGroup,
}: BotHomeSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const fold = useHomeFold();
  const status = snapshot?.directoryStatus ?? "idle";
  const personal = snapshot?.personal;
  const refreshing = snapshot?.refreshingDirectory === true || personal?.refreshing === true;
  const unsupported = status === "unsupported";

  const [botsCollapsed, setBotsCollapsed] = useState(false);
  const [groupsCollapsed, setGroupsCollapsed] = useState(false);
  const [collapsedSearch, setCollapsedSearch] = useState<string | null>(null);
  const [groupMenu, setGroupMenu] = useState<HomeGroupEntry | null>(null);
  const [menuTarget, setMenuTarget] = useState<BotContextMenuTarget | null>(null);
  const [folderMenu, setFolderMenu] = useState<BotFolderMenuTarget | null>(null);
  const [settingsState, setSettingsState] = useState<{
    item: BotPersonalItem;
    initialPage: "identity" | "delete";
  } | null>(null);

  const allRows = resolveDisplayBots(snapshot, prefs);
  const pinnedSet = new Set(prefs.pinnedKeys);
  const workbenchSet = new Set(prefs.workbenchKeys);
  const projected = projectBotFolders(allRows, prefs.pinnedKeys, prefs.folders);
  const folderMode = projected.mode === "folders";

  const pinnedRows = projected.pinned;
  const needle = searchQuery.trim().toLowerCase();
  const searching = needle.length > 0;
  const searchResults = searching ? allRows.filter(row => row.displayName.toLowerCase().includes(needle)) : [];
  const unpinnedBots = folderMode ? [] : projected.ungrouped;
  const groupEntries = groups ? homeGroupEntries(groups) : [];
  const pinnedItems = searching ? [] : projectHomePins(prefs.pinnedKeys, pinnedRows, groupEntries);
  const groupRows = homeGroupSectionRows(groupEntries, prefs.pinnedKeys, searchQuery);
  const blocks = botHomeBlocks({
    searching,
    pinnedCount: pinnedItems.length,
    groupRowCount: groupRows.length,
    groupError: Boolean(groups?.directoryError || groups?.sharedError),
    botCount: allRows.length,
    folderMode,
    folderCount: projected.folders.length,
    ungroupedCount: projected.ungrouped.length,
  });
  const openGroup = (target: BotGroupTarget) => onOpenGroup?.(target);
  // Exactly one visible avatar carries the idle motion. Prefer the pinned
  // stage, fall back to the first visible row, and keep every other avatar
  // still so a long list never turns into a chorus of synchronised blinks.
  const visibleRows = searching ? searchResults : folderMode ? [
    ...pinnedRows,
    ...projected.folders.flatMap(group => group.folder.collapsed ? [] : group.rows),
    ...(prefs.ungroupedCollapsed ? [] : projected.ungrouped),
  ] : [
    ...pinnedRows,
    ...(botsCollapsed ? [] : unpinnedBots),
  ];
  const livelyRowKey = visible && visibleRows.find(row => row.status === "online" && (row.personalState === undefined || row.personalState === "ready"))?.key;

  const createIntent = personal?.createIntent ?? null;
  const canCreate = Boolean(personal && canCreatePersonalBot(personal));
  const creation = personal?.directory?.creation;
  const remainingQuota = creation ? Math.max(0, creation.limit - creation.used) : 0;
  const quotaLabel =
    creation && creation.limit > 0
      ? remainingQuota > 0
        ? `剩 ${remainingQuota}/${creation.limit} 名额`
        : "名额已满"
      : undefined;

  const personalNotice = personal?.journalError
    ? "暂时无法读取本机的个人 Bot 创建记录。"
    : personal?.error
      ? personalBotError(personal.error)
      : null;
  const errorText =
    status === "error" && snapshot?.directoryError
      ? failureLabel(snapshot.directoryError, "读取 Bot 目录")
      : null;

  const showEmpty =
    !searching && groupEntries.length === 0 && !groups?.refreshing && !groups?.refreshingShared && !groups?.directoryError && !groups?.sharedError &&
    allRows.length === 0 &&
    !createIntent &&
    !personal?.error &&
    (status === "ready" || unsupported) &&
    !personal?.refreshing;

  const openMenuFor = (row: DisplayBotRow) => {
    const canEdit = Boolean(row.personalItem && row.personalState === "ready");
    const canDelete = Boolean(
      row.personalItem &&
        row.personalState !== "preparing" &&
        row.personalState !== "deleting",
    );
    setMenuTarget({
      key: row.key,
      nodeId: row.nodeId,
      botId: row.botId,
      displayName: row.displayName,
      avatar: row.avatar,
      accessory: row.accessory,
      canEditPersonal: canEdit,
      canDeletePersonal: canDelete,
      pinned: pinnedSet.has(row.key),
      shownInWorkbench: workbenchSet.has(row.key),
    });
  };

  const openPersonalSettings = (target: BotContextMenuTarget, initialPage: "identity" | "delete") => {
    const latest = botStore.findPersonalBot(target.nodeId, target.botId);
    setMenuTarget(null);
    if (!latest) {
      onOpenBot(target.nodeId, target.botId);
      return;
    }
    setSettingsState({ item: latest, initialPage });
  };

  const renderRow = (row: DisplayBotRow) => {
    const presence = botPresenceKind(row);
    const timeText = formatCompactTime(row.lastMessageAt);
    const subtitle = botRowPreviewSubtitle(row);
    const directGatewayOffline =
      row.status === "offline" &&
      snapshot?.active?.connectionState === "connected" &&
      !snapshot.active.offlineReadOnly &&
      snapshot.active.nodeId === row.nodeId &&
      snapshot.active.botId === row.botId;
    const isMuted = (row.status === "offline" && !directGatewayOffline) || row.personalState === "deleting";
    const targetKey = botTargetKey(row.nodeId, row.botId);
    const unreadCount = unread?.[targetKey]?.count ?? 0;
    const isNotificationMuted = mutedTargets?.[targetKey]?.muted === true;
    const unreadLabel = unreadCount > 99 ? "99+" : String(unreadCount);
    const unreadA11y = unreadCount > 0 ? `，${unreadCount} 条未读${isNotificationMuted ? "（已静音）" : ""}` : "";
    const statusBadge =
      row.personalState && row.personalState !== "ready"
        ? {
            label: personalBotStateLabel[row.personalState],
            tone: row.personalState === "failed" ? ("warn" as const) : ("muted" as const),
          }
        : directGatewayOffline
          ? { label: "直连 · 网关未上报", tone: "warn" as const }
          : row.status === "offline"
            ? { label: row.hasCache ? "缓存" : "离线", tone: "warn" as const }
            : row.status === "cached"
              ? { label: "只读", tone: "muted" as const }
              : null;

    return (
      <Pressable
        key={row.key}
        accessibilityRole="button"
        accessibilityLabel={`${row.displayName}，${subtitle}${unreadA11y}`}
        accessibilityHint="点按打开对话，长按打开 Bot 操作菜单"
        accessibilityActions={[{ name: "longpress", label: "打开 Bot 操作菜单" }]}
        onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === "longpress") openMenuFor(row);
        }}
        onPress={() => onOpenBot(row.nodeId, row.botId)}
        onLongPress={() => openMenuFor(row)}
        delayLongPress={320}
        style={({ pressed }) => [
          styles.botRow,
          compact && styles.compactRow,
          {
            backgroundColor: pressed ? colors.bgRow : "transparent",
            opacity: isMuted ? 0.8 : 1,
          },
        ]}
      >
        <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={compact ? 38 : 46} presence={presence}
          motion={row.key === livelyRowKey ? { idle: true } : undefined} />
        <View style={styles.rowBody}>
          <View style={styles.rowTop}>
            <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flex: 1 })}>
              {row.displayName}
            </Text>
            {statusBadge ? <Badge label={statusBadge.label} tone={statusBadge.tone} /> : null}
            {timeText ? <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{timeText}</Text> : null}
            {unreadCount > 0 ? (
              <View style={[styles.unreadBadge, isNotificationMuted
                ? { backgroundColor: colors.bgPill, borderWidth: 1, borderColor: colors.borderStrong }
                : { backgroundColor: colors.danger }]}>
                <Text style={text(fonts.micro, { color: isNotificationMuted ? colors.textTertiary : colors.invert, weight: "700" })}>
                  {unreadLabel}
                </Text>
              </View>
            ) : null}
          </View>
          <Text numberOfLines={1} ellipsizeMode="tail" style={text(fonts.small, { color: colors.textSecondary })}>
            {subtitle}
          </Text>
        </View>
      </Pressable>
    );
  };

  const pinnedTiles = pinnedItems.map(item => {
    if (item.kind === "group") {
      return <BotGroupPinnedTile key={item.key} entry={item.entry} compact={compact} unread={unread} mutedTargets={mutedTargets} onOpen={openGroup} onMenu={setGroupMenu} />;
    }
    const row = item.row;
    const targetKey = botTargetKey(row.nodeId, row.botId);
    const unreadCount = unread?.[targetKey]?.count ?? 0;
    const isNotificationMuted = mutedTargets?.[targetKey]?.muted === true;
    const unreadLabel = unreadCount > 99 ? "99+" : String(unreadCount);
    const unreadA11y = unreadCount > 0 ? `，${unreadCount} 条未读${isNotificationMuted ? "（已静音）" : ""}` : "";
    return (
      <Pressable
        key={row.key}
        accessibilityRole="button"
        accessibilityLabel={`置顶 Bot ${row.displayName}${unreadA11y}`}
        accessibilityHint="点按打开对话，长按打开 Bot 操作菜单"
        accessibilityActions={[{ name: "longpress", label: "打开 Bot 操作菜单" }]}
        onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === "longpress") openMenuFor(row);
        }}
        onPress={() => onOpenBot(row.nodeId, row.botId)}
        onLongPress={() => openMenuFor(row)}
        delayLongPress={320}
        style={({ pressed }) => [
          compact ? [styles.pinnedChip, { borderColor: colors.hairline }] : styles.pinnedTile,
          {
            backgroundColor: pressed ? colors.bgRow : compact ? colors.bgElevated : "transparent",
            opacity: row.status === "offline" ? 0.8 : 1,
          },
        ]}
      >
        <View style={{ position: "relative" }}>
          <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={compact ? 36 : 74} pinBadge
            motion={row.key === livelyRowKey ? { idle: true } : undefined} />
          {unreadCount > 0 ? (
            <View style={[styles.unreadBadge, styles.pinnedUnread, isNotificationMuted
              ? { backgroundColor: colors.bgPill, borderWidth: 1, borderColor: colors.borderStrong }
              : { backgroundColor: colors.danger }]}>
              <Text style={text(fonts.micro, { color: isNotificationMuted ? colors.textTertiary : colors.invert, weight: "700" })}>
                {unreadLabel}
              </Text>
            </View>
          ) : null}
        </View>
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", maxWidth: compact ? 120 : 92,
          textAlign: compact ? "left" : "center" })}>
          {row.displayName}
        </Text>
      </Pressable>
    );
  });

  const botStatus = (
    <>
      {personalNotice ? (
        <View style={styles.noticePad}>
          <Card style={{ gap: metrics.space.sm }}>
            <Hint accessibilityLiveRegion="polite">{personalNotice}</Hint>
            {onRefresh ? (
              <ActionButton
                label="刷新状态"
                size="sm"
                disabled={refreshing}
                onPress={onRefresh}
                style={{ alignSelf: "flex-start" }}
              />
            ) : null}
          </Card>
        </View>
      ) : null}

      {!unsupported && status === "loading" && allRows.length === 0 ? (
        <HomeLoading label="正在加载 Bots…" />
      ) : null}

      {!unsupported && errorText ? (
        <View style={styles.noticePad}>
          <Card style={{ gap: metrics.space.sm }}>
            <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>{errorText}</Text>
            {allRows.length > 0 ? <Hint>当前展示本机加密缓存的 Bot 列表，可点击查看离线历史。</Hint> : null}
            {onRefresh ? (
              <ActionButton
                label={refreshing ? "正在刷新…" : "重新加载"}
                size="sm"
                disabled={refreshing}
                onPress={onRefresh}
                style={{ alignSelf: "flex-start" }}
              />
            ) : null}
          </Card>
        </View>
      ) : null}
    </>
  );

  return (
    <View style={styles.wrap}>
      {/* Pending idempotent createIntent recovery bar */}
      {createIntent ? (
        <View style={[styles.intentBar, { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>有 1 个个人 Bot 创建请求待确认</Text>
            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
              {createIntent.displayName}
            </Text>
          </View>
          <ActionButton label="继续创建" size="sm" variant="primary" onPress={onCreateBot} />
        </View>
      ) : null}

      {blocks.map(block => {
        switch (block.kind) {
          case "pinned":
            return compact ? (
              <ScrollView key="pinned" horizontal keyboardShouldPersistTaps="handled" fadingEdgeLength={16} contentContainerStyle={styles.pinnedStrip}>
                {pinnedTiles}
              </ScrollView>
            ) : <View key="pinned" style={styles.pinnedStage}>{pinnedTiles}</View>;
          case "groups":
            return (
              <BotGroupHomeSection
                key="groups"
                rows={groupRows}
                expanded={searching ? collapsedSearch !== needle : !groupsCollapsed}
                directoryError={groups?.directoryError ?? null}
                sharedError={groups?.sharedError ?? null}
                compact={compact}
                unread={unread}
                mutedTargets={mutedTargets}
                onToggle={() => {
                  fold();
                  if (searching) setCollapsedSearch(value => value === needle ? null : needle);
                  else setGroupsCollapsed(value => !value);
                }}
                onOpen={openGroup}
                onMenu={setGroupMenu}
              />
            );
          case "botStatus":
            return <Fragment key="botStatus">{botStatus}</Fragment>;
          case "search":
            return searchResults.length > 0
              ? <View key="search">{searchResults.map(renderRow)}</View>
              : null;
          case "folder": {
            const group = projected.folders[block.index]!;
            const index = block.index;
            const expanded = !group.folder.collapsed;
            return (
              <View key={group.folder.id} style={styles.groupBlock}>
                <BotListSectionHeader
                  title={group.folder.name}
                  count={group.rows.length}
                  expanded={expanded}
                  accessibilityLabel={`分组 ${group.folder.name}，${group.rows.length} 个 Bot`}
                  trailing={index === 0 ? quotaLabel : undefined}
                  onToggle={() => { fold(); void prefsStore?.setFolderCollapsed(group.folder.id, expanded); }}
                  onLongPress={() => setFolderMenu({
                    id: group.folder.id,
                    name: group.folder.name,
                    index,
                    total: projected.folders.length,
                    memberCount: group.rows.length + group.pinnedHidden,
                  })}
                />
                {expanded ? (
                  group.rows.length > 0
                    ? group.rows.map(renderRow)
                    : <Text style={[styles.folderHint, text(fonts.small, { color: colors.textTertiary })]}>
                        {group.pinnedHidden > 0 ? "都已置顶，显示在上方" : "此分组还没有 Bot"}
                      </Text>
                ) : null}
              </View>
            );
          }
          case "ungrouped":
            return (
              <View key="ungrouped" style={styles.groupBlock}>
                <BotListSectionHeader
                  title="未分组"
                  count={projected.ungrouped.length}
                  expanded={!prefs.ungroupedCollapsed}
                  accessibilityLabel={`未分组，${projected.ungrouped.length} 个 Bot`}
                  onToggle={() => { fold(); void prefsStore?.setUngroupedCollapsed(!prefs.ungroupedCollapsed); }}
                />
                {!prefs.ungroupedCollapsed ? projected.ungrouped.map(renderRow) : null}
              </View>
            );
          case "bots":
            return (
              <View key="bots" style={styles.groupBlock}>
                <BotListSectionHeader title="我的 Bot" count={unpinnedBots.length} expanded={!botsCollapsed}
                  accessibilityLabel={`我的 Bot，${unpinnedBots.length} 个${quotaLabel ? `，${quotaLabel}` : ""}`}
                  trailing={quotaLabel} onToggle={() => { fold(); setBotsCollapsed(value => !value); }} />
                {!botsCollapsed ? unpinnedBots.map(renderRow) : null}
              </View>
            );
        }
      })}

      {/* Gentle Empty State */}
      {searching && !searchResults.length && !groupRows.length && !refreshing && !groups?.refreshing && !groups?.refreshingShared &&
        !groups?.directoryError && !groups?.sharedError && !errorText && !personalNotice && (status === "ready" || unsupported) ?
        <Hint style={styles.noticePad}>没有匹配的 Bot 或群聊，试试更短的关键词。</Hint> : null}
      {showEmpty ? (
        <View style={styles.emptyStage}>
          <BotAvatar avatar={BOT_PERSONAL_DEFAULT_AVATAR} name="Bot" size={compact ? 56 : 88} motion={{ idle: visible }} />
          <Text accessibilityRole="header" style={text(fonts.large, { color: colors.text, weight: "700", textAlign: "center" })}>
            {canCreate ? "创建你的第一个 Bot" : "暂无可用远端 Bot"}
          </Text>
          <Hint style={{ textAlign: "center" }}>
            {canCreate
              ? "先选一个形象，取个名字。创建后还可以设置记忆和定时例程。"
              : creation && !creation.available
                ? "当前 Bot 数量已达上限或托管节点暂不可用，请稍后刷新。"
                : "请联系管理员开通 Bot 权限，或从侧边栏使用本机助手。"}
          </Hint>
          <View style={styles.emptyActions}>
            {canCreate ? (
              <ActionButton label="创建 Bot" variant="primary" onPress={onCreateBot} />
            ) : onOpenDrawer ? (
              <ActionButton label="打开侧边栏" onPress={onOpenDrawer} />
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Long-Press Floating Context Menu */}
      <BotContextMenu
        visible={menuTarget !== null}
        target={menuTarget}
        allowWorkbenchToggle={hasWorkbench}
        onClose={() => setMenuTarget(null)}
        folderMove={botFolderMoveAction(prefs, prefsStore, menuTarget, () => setMenuTarget(null), onToast)}
        onTogglePin={() => {
          if (!menuTarget || !prefsStore) return;
          const target = menuTarget;
          setMenuTarget(null);
          void prefsStore.togglePinned(target.key).then(pinned => {
            onToast?.(pinned ? `已将「${target.displayName}」置顶` : `已取消置顶「${target.displayName}」`, "info");
          });
        }}
        onToggleWorkbench={
          hasWorkbench && prefsStore
            ? () => {
                if (!menuTarget) return;
                const target = menuTarget;
                setMenuTarget(null);
                void prefsStore.toggleWorkbench(target.key).then(shown => {
                  onToast?.(
                    shown ? `已在工作台显示「${target.displayName}」` : `已从工作台移除「${target.displayName}」`,
                    "info",
                  );
                });
              }
            : undefined
        }
        onEditIdentity={menuTarget?.canEditPersonal ? () => openPersonalSettings(menuTarget, "identity") : undefined}
        onDelete={menuTarget?.canDeletePersonal ? () => openPersonalSettings(menuTarget, "delete") : undefined}
      />
      <BotFolderMenu
        visible={folderMenu !== null}
        target={folderMenu}
        folders={prefs.folders}
        onClose={() => setFolderMenu(null)}
        onRename={name => {
          const target = folderMenu;
          if (!target || !prefsStore) return;
          setFolderMenu(null);
          void prefsStore.renameFolder(target.id, name).then(result => {
            if (!result.ok) onToast?.(folderNameErrorLabel(result.error), "warn");
            else onToast?.(`已重命名为「${name}」`, "info");
          });
        }}
        onMove={direction => {
          const target = folderMenu;
          if (!target || !prefsStore) return;
          setFolderMenu(null);
          void prefsStore.moveFolder(target.id, direction);
        }}
        onDelete={() => {
          const target = folderMenu;
          if (!target || !prefsStore) return;
          setFolderMenu(null);
          void prefsStore.deleteFolder(target.id).then(() => {
            onToast?.(`已删除分组「${target.name}」`, "info");
          });
        }}
      />

      <BotGroupContextMenu
        target={groupMenu}
        pinned={groupMenu !== null && pinnedSet.has(groupMenu.key)}
        onClose={() => setGroupMenu(null)}
        onTogglePin={() => {
          const target = groupMenu;
          if (!target || !prefsStore) return;
          setGroupMenu(null);
          void prefsStore.togglePinned(target.key).then(pinned => {
            onToast?.(pinned ? `已将「${target.title}」置顶` : `已取消置顶「${target.title}」`, "info");
          });
        }}
      />

      {settingsState && personal?.scope != null ? (
        <PersonalBotSettings
          visible
          item={botStore.findPersonalBot(settingsState.item.nodeId, settingsState.item.botId) ?? settingsState.item}
          scope={personal.scope}
          store={botStore}
          prefsStore={prefsStore}
          savedAccessory={botAppearancePreference(prefs, botPrefKey(settingsState.item.nodeId, settingsState.item.botId))?.accessory ?? null}
          instructionsAvailable={false}
          initialPage={settingsState.initialPage}
          onDeleted={() => {
            const key = botPrefKey(settingsState.item.nodeId, settingsState.item.botId);
            void prefsStore?.removeKey(key);
          }}
          onClose={() => setSettingsState(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingTop: metrics.space.xs,
    paddingBottom: metrics.space.xl,
  },
  intentBar: {
    marginHorizontal: metrics.space.lg,
    marginBottom: metrics.space.md,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm + 2,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  pinnedStage: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    paddingHorizontal: metrics.space.lg,
    paddingTop: metrics.space.sm,
    paddingBottom: metrics.space.md,
    gap: metrics.space.lg,
  },
  pinnedStrip: {
    paddingHorizontal: metrics.space.xl,
    paddingVertical: metrics.space.xs,
    gap: metrics.space.sm,
  },
  pinnedChip: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: metrics.space.sm,
    gap: metrics.space.sm,
    borderWidth: 1,
    borderRadius: metrics.radius.card,
  },
  pinnedTile: {
    width: 96,
    alignItems: "center",
    gap: metrics.space.sm,
    paddingVertical: metrics.space.xs,
    borderRadius: metrics.radius.card,
  },
  unreadBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  pinnedUnread: {
    position: "absolute",
    top: -2,
    right: -4,
  },
  noticePad: {
    paddingHorizontal: metrics.space.lg,
    paddingVertical: metrics.space.xs,
  },
  groupBlock: {
    marginTop: metrics.space.xs,
  },
  groupHeader: {
    minHeight: 44,
    paddingHorizontal: metrics.space.xl,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs + 2,
  },
  folderHint: {
    paddingHorizontal: metrics.space.xl,
    paddingBottom: metrics.space.sm,
  },
  botRow: {
    minHeight: 68,
    paddingHorizontal: metrics.space.xl,
    paddingVertical: metrics.space.sm + 2,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
  },
  compactRow: {
    minHeight: 52,
    paddingVertical: metrics.space.xs,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  emptyStage: {
    paddingHorizontal: metrics.space.xxl,
    paddingVertical: metrics.space.xxl,
    alignItems: "center",
    gap: metrics.space.md,
  },
  emptyActions: {
    marginTop: metrics.space.xs,
    flexDirection: "row",
    gap: metrics.space.sm,
  },
});
