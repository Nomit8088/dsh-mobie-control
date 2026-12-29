import { Fragment, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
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
import { BotAvatar, BotPinBadge } from "./BotAvatar.tsx";
import { BotContextMenu } from "./BotContextMenu.tsx";
import { BotFolderMenu, type BotFolderMenuTarget } from "./BotFolderMenu.tsx";
import { BotGroupContextMenu } from "./BotGroupContextMenu.tsx";
import { BotGroupHomeSection, BotGroupPinnedTile } from "./BotGroupHomeSection.tsx";
import { botHomeBlocks, homeGroupEntries, homeGroupSectionRows, projectHomePins } from "./bot-home-view.ts";
import { formatRelativeTime } from "./home-sessions.ts";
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

  const rows = ownedRows.concat([...runtimeByKey.values()]);
  const active = snapshot.active;
  return active?.connectionState === "revoked" ? rows.filter(row => row.nodeId !== active.nodeId || row.botId !== active.botId) : rows;
}

export function homeBotStatus(row: DisplayBotRow, active: BotStoreSnapshot["active"]) {
  if (row.personalState && row.personalState !== "ready") {
    const presence = row.personalState === "preparing" || row.personalState === "deleting" ? "preparing"
      : row.personalState === "failed" ? "warn" : "muted";
    return { presence, label: personalBotStateLabel[row.personalState] } as const;
  }
  if (row.status === "online") return { presence: "online", label: "在线" } as const;
  if (active?.connectionState === "connected" && !active.offlineReadOnly && active.nodeId === row.nodeId && active.botId === row.botId) {
    return { presence: "online", label: "直连在线 · 网关未上报" } as const;
  }
  if (row.status === "cached" || row.status === "offline" && row.hasCache) return { presence: "muted", label: "离线缓存 · 只读" } as const;
  return { presence: "muted", label: row.status === "offline" ? "离线" : "状态未知" } as const;
}

export function homeBotUnread(row: DisplayBotRow, unread: BotHomeSectionProps["unread"], mutedTargets: BotHomeSectionProps["mutedTargets"]) {
  const targetKey = botTargetKey(row.nodeId, row.botId);
  const count = unread?.[targetKey]?.count ?? 0;
  const muted = mutedTargets?.[targetKey]?.muted === true;
  return { count, muted, label: `${count > 0 ? `，${count} 条未读` : ""}${muted ? "（已静音）" : ""}` };
}

export { botRowPreviewSubtitle };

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
      <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "700", flexShrink: 1 })}>{title}</Text>
      <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{count}</Text>
      <RotatingChevron expanded={expanded} size={11} color={colors.textTertiary} />
      {trailing ? <Text style={text(fonts.micro, { color: colors.textTertiary, marginLeft: "auto" })}>{trailing}</Text> : null}
    </Pressable>
  );
}

export interface BotHomeSectionProps {
  visible?: boolean;
  organizing?: boolean;
  snapshot: BotStoreSnapshot | null;
  botStore: BotStore;
  prefs: BotHomePrefsState;
  prefsStore: BotHomePrefsStore | null;
  /** True only when the current account also has DSH Workbench access. */
  hasWorkbench: boolean;
  onOpenBot: (nodeId: string, botId: string, initialSettings?: boolean) => void;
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

export function canOpenBotSettings(row: DisplayBotRow, snapshot: BotStoreSnapshot | null) {
  return !row.personalItem || (snapshot?.personal.scope != null &&
    (row.personalState === "ready" || row.personalState === "failed" || row.personalState === "disabled"));
}

export function useBotHomeToast(visible: boolean, notify: BotHomeSectionProps["onToast"]) {
  const active = useRef(visible);
  useEffect(() => {
    active.current = visible;
    return () => { active.current = false; };
  }, [visible]);
  return (message: string, tone: "info" | "success" | "warn" | "error" = "info") => {
    if (active.current) notify?.(message, tone);
  };
}

/** Both orientations share one mixed pin stage above groups and the personal and authorized directories. */
export function BotHomeSection({
  visible = true,
  organizing = false,
  snapshot,
  botStore,
  prefs,
  prefsStore,
  hasWorkbench,
  onOpenBot,
  onCreateBot,
  onOpenDrawer,
  onRefresh,
  onToast: notify,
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
  const onToast = useBotHomeToast(visible, notify);
  const status = snapshot?.directoryStatus ?? "idle";
  const personal = snapshot?.personal;
  const refreshing = snapshot?.refreshingDirectory === true || personal?.refreshing === true;
  const unsupported = status === "unsupported";

  const [botsCollapsed, setBotsCollapsed] = useState(false);
  const [authorizedCollapsed, setAuthorizedCollapsed] = useState(false);
  const [groupsCollapsed, setGroupsCollapsed] = useState(false);
  const [collapsedSearch, setCollapsedSearch] = useState<string | null>(null);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [folderMenu, setFolderMenu] = useState<BotFolderMenuTarget | null>(null);
  const [settingsState, setSettingsState] = useState<{
    key: string;
    scope: number;
    initialPage: "identity" | "delete";
  } | null>(null);

  const allRows = resolveDisplayBots(snapshot, prefs);
  const pinnedSet = new Set(prefs.pinnedKeys);
  const menuRow = allRows.find(row => row.key === menuKey);
  const menuTarget = menuRow ? { ...menuRow, pinned: pinnedSet.has(menuRow.key), shownInWorkbench: prefs.workbenchKeys.includes(menuRow.key) } : null;
  const settingsRow = settingsState && settingsState.scope === personal?.scope
    ? allRows.find(row => row.key === settingsState.key) : undefined;
  const settingsItem = settingsRow && canOpenBotSettings(settingsRow, snapshot) &&
    (settingsState?.initialPage === "delete" || settingsRow.personalState === "ready") ? settingsRow.personalItem : undefined;
  const projected = projectBotFolders(allRows, prefs.pinnedKeys, prefs.folders);
  const folderMode = projected.mode === "folders";

  const pinnedRows = projected.pinned;
  const needle = searchQuery.trim().toLowerCase();
  const searching = needle.length > 0;
  const searchResults = searching ? allRows.filter(row => row.displayName.toLowerCase().includes(needle)) : [];
  const myBots = folderMode ? [] : projected.ungrouped.filter(row => row.personalItem);
  const authorizedBots = folderMode ? [] : projected.ungrouped.filter(row => !row.personalItem);
  const groupEntries = groups ? homeGroupEntries(groups) : [];
  const groupMenu = groupEntries.find(entry => entry.key === groupKey) ?? null;
  useEffect(() => {
    if (!visible || !menuRow) setMenuKey(null);
    if (!visible || !groupMenu) setGroupKey(null);
    if (!visible || !settingsItem) setSettingsState(null);
    if (!visible) setFolderMenu(null);
  }, [visible, menuKey, menuRow?.key, groupKey, groupMenu?.key, settingsState, settingsItem?.botId]);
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
  const openGroup = (target: BotGroupTarget) => {
    if (organizing) setGroupKey(groupEntries.find(entry => entry.target === target)?.key ?? null);
    else onOpenGroup?.(target);
  };
  // Exactly one visible avatar carries the idle motion. Prefer the pinned
  // stage, fall back to the first visible row, and keep every other avatar
  // still so a long list never turns into a chorus of synchronised blinks.
  const visibleRows = searching ? searchResults : folderMode ? [
    ...pinnedRows,
    ...projected.folders.flatMap(group => group.folder.collapsed ? [] : group.rows),
    ...(prefs.ungroupedCollapsed ? [] : projected.ungrouped),
  ] : [
    ...pinnedRows,
    ...(botsCollapsed ? [] : myBots),
    ...(authorizedCollapsed ? [] : authorizedBots),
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
    snapshot?.directoryError
      ? failureLabel(snapshot.directoryError, "读取 Bot 目录")
      : null;

  const showEmpty =
    !searching && groupEntries.length === 0 && !groups?.refreshing && !groups?.refreshingShared && !groups?.directoryError && !groups?.sharedError &&
    allRows.length === 0 &&
    !createIntent &&
    !personalNotice && !errorText &&
    (status === "ready" || unsupported) &&
    !personal?.refreshing;

  const openMenuFor = (row: DisplayBotRow) => setMenuKey(row.key);
  const openPersonalSettings = (initialPage: "identity" | "delete") => {
    setMenuKey(null);
    if (!menuTarget || personal?.scope == null) return;
    const latest = botStore.findPersonalBot(menuTarget.nodeId, menuTarget.botId);
    if (!latest || botStore.getSnapshot().personal.scope !== personal.scope ||
      !(latest.state === "ready" || (initialPage === "delete" && (latest.state === "failed" || latest.state === "disabled")))) return;
    setSettingsState({ key: menuTarget.key, scope: personal.scope, initialPage });
  };

  const saveFolderFailed = () => onToast("分组设置未保存，请重试", "error");
  const togglePin = (key: string, title: string) => {
    setMenuKey(null);
    setGroupKey(null);
    fold();
    void prefsStore?.togglePinned(key, !pinnedSet.has(key)).then(pinned => {
      if (!pinned) {
        if (groupEntries.some(entry => entry.key === key)) setGroupsCollapsed(false);
        else if (allRows.find(row => row.key === key)?.personalItem) setBotsCollapsed(false);
        else setAuthorizedCollapsed(false);
      }
      onToast(pinned ? `已将「${title}」置顶` : `已取消置顶「${title}」`);
    }, error => onToast(error instanceof RangeError ? "置顶已满，请先取消一项置顶" : "置顶设置未保存，请重试", "error"));
  };

  const renderRow = (row: DisplayBotRow, index: number) => {
    const { presence, label } = homeBotStatus(row, snapshot?.active ?? null);
    const timeText = formatRelativeTime(row.lastMessageAt, Date.now());
    const subtitle = botRowPreviewSubtitle(presence === "online" ? { ...row, status: "online" } : row);
    const notice = homeBotUnread(row, unread, mutedTargets);
    const pinned = pinnedSet.has(row.key);

    return (
      <Pressable
        key={row.key}
        accessibilityRole="button"
        accessibilityLabel={`${row.displayName}，${pinned ? "已置顶，" : ""}${label}，${subtitle}${notice.label}`}
        accessibilityHint={organizing ? "点按整理 Bot" : "点按打开对话，长按打开 Bot 操作菜单"}
        accessibilityActions={[{ name: "longpress", label: "打开 Bot 操作菜单" }]}
        onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === "longpress") openMenuFor(row);
        }}
        onPress={() => organizing ? openMenuFor(row) : onOpenBot(row.nodeId, row.botId)}
        onLongPress={() => openMenuFor(row)}
        delayLongPress={320}
        style={({ pressed }) => [
          styles.botRow,
          compact && styles.compactRow,
          {
            backgroundColor: pressed ? colors.v2Soft : "transparent",
          },
        ]}
      >
        <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={compact ? 38 : 48} presence={presence}
          unreadCount={notice.count} muted={notice.muted}
          motion={row.key === livelyRowKey ? { idle: true } : undefined} />
        <View style={[styles.rowBody, { paddingVertical: compact ? metrics.space.xs : metrics.space.md,
          borderTopWidth: index ? StyleSheet.hairlineWidth : 0, borderTopColor: colors.hairline }]}>
          <View style={styles.rowTop}>
            <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flexGrow: 1, flexShrink: 1, minWidth: "36%" })}>
              {row.displayName}
            </Text>
            {pinned && <BotPinBadge name={row.displayName} />}
            {label !== "在线" && <Badge label={label} tone={presence === "warn" ? "warn" : "muted"} />}
            {timeText ? <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{timeText}</Text> : null}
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
      return <BotGroupPinnedTile key={item.key} entry={item.entry} unread={unread} mutedTargets={mutedTargets} onOpen={openGroup}
        onUnpin={prefsStore ? () => togglePin(item.key, item.entry.title) : undefined} onMenu={entry => setGroupKey(entry.key)} />;
    }
    const row = item.row;
    const { presence, label } = homeBotStatus(row, snapshot?.active ?? null);
    const notice = homeBotUnread(row, unread, mutedTargets);
    const unpin = prefsStore ? () => togglePin(row.key, row.displayName) : undefined;
    return (
      <Pressable
        key={row.key}
        accessibilityRole="button"
        accessibilityLabel={`置顶 Bot ${row.displayName}，${label}${notice.label}`}
        accessibilityHint={organizing ? "点按整理 Bot" : "点按打开对话，长按打开 Bot 操作菜单"}
        accessibilityActions={[{ name: "longpress", label: "打开 Bot 操作菜单" }, ...(unpin ? [{ name: "unpin", label: "取消置顶" }] : [])]}
        onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === "longpress") openMenuFor(row);
          if (event.nativeEvent.actionName === "unpin") unpin?.();
        }}
        onPress={() => organizing ? openMenuFor(row) : onOpenBot(row.nodeId, row.botId)}
        onLongPress={() => openMenuFor(row)}
        delayLongPress={320}
        style={({ pressed }) => [
          styles.pinnedTile,
          {
            backgroundColor: pressed ? colors.v2Soft : "transparent",
          },
        ]}
      >
        <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={74} presence={presence}
          unreadCount={notice.count} muted={notice.muted} motion={row.key === livelyRowKey ? { idle: true } : undefined} />
        <View style={{ flexDirection: "row", alignItems: "center", minHeight: 44, paddingLeft: 12 }}>
          <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "700", maxWidth: "70%" })}>{row.displayName}</Text>
          <BotPinBadge name={row.displayName} onUnpin={unpin} />
        </View>
        <Text style={text(fonts.tiny, { color: presence === "online" ? colors.online : presence === "warn" ? colors.warn : colors.textSecondary,
          marginTop: -6, textAlign: "center" })}>{label}</Text>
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
            {allRows.length > 0 ? <Hint>{snapshot?.cachedBots.length && !snapshot.bots.length
              ? "有缓存的 Bot 可点击查看离线历史。" : "当前展示上次读取的 Bot 列表。"}</Hint> : null}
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
      {(groups?.directoryError || groups?.sharedError) && onRefresh && !errorText && !personalNotice ? (
        <View style={styles.noticePad}>
          <ActionButton label="重新加载群聊" size="sm" onPress={onRefresh} disabled={groups.refreshing || groups.refreshingShared} style={{ alignSelf: "flex-start" }} />
        </View>
      ) : null}
    </>
  );

  return (
    <View style={styles.wrap}>
      {organizing && <Hint style={styles.noticePad}>点按 Bot 或群聊可整理置顶和分组。</Hint>}
      {/* Pending idempotent createIntent recovery bar */}
      {createIntent ? (
        <View style={[styles.intentBar, { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>
              {createIntent.target ? "Bot 已创建，继续保存设置" : "有 1 个个人 Bot 创建请求待确认"}
            </Text>
            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
              {createIntent.displayName}
            </Text>
          </View>
          <ActionButton label={createIntent.target ? "继续保存" : "继续创建"} size="sm" variant="primary" onPress={onCreateBot} />
        </View>
      ) : null}

      {blocks.map(block => {
        switch (block.kind) {
          case "pinned":
            return <Fragment key="pins">
              <View accessible accessibilityRole="header" accessibilityLabel={`置顶，${pinnedItems.length} 个`} style={styles.groupHeader}>
                <Text style={text(fonts.title, { color: colors.text, weight: "700" })}>置顶</Text>
                <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{pinnedItems.length}</Text>
              </View>
              <View key="pinned" style={styles.pinnedStage}>{pinnedTiles}</View>
            </Fragment>;
          case "groups":
            return (
              <BotGroupHomeSection
                key="groups"
                organizing={organizing}
                flat={searching}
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
                onMenu={entry => setGroupKey(entry.key)}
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
                  onToggle={() => { fold(); void prefsStore?.setFolderCollapsed(group.folder.id, expanded).catch(saveFolderFailed); }}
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
                  onToggle={() => { fold(); void prefsStore?.setUngroupedCollapsed(!prefs.ungroupedCollapsed).catch(saveFolderFailed); }}
                />
                {!prefs.ungroupedCollapsed ? projected.ungrouped.map(renderRow) : null}
              </View>
            );
          case "bots":
            return (
              <Fragment key="bots">
                {myBots.length > 0 && <View style={styles.groupBlock}>
                  <BotListSectionHeader title="我的 Bot" count={myBots.length} expanded={!botsCollapsed}
                    accessibilityLabel={`我的 Bot，${myBots.length} 个${quotaLabel ? `，${quotaLabel}` : ""}`}
                    trailing={quotaLabel} onToggle={() => { fold(); setBotsCollapsed(value => !value); }} />
                  {!botsCollapsed && myBots.map(renderRow)}
                </View>}
                {authorizedBots.length > 0 && <View style={styles.groupBlock}>
                  <BotListSectionHeader title="已授权 Bot" count={authorizedBots.length} expanded={!authorizedCollapsed}
                    accessibilityLabel={`已授权 Bot，${authorizedBots.length} 个`}
                    trailing={myBots.length ? undefined : quotaLabel} onToggle={() => { fold(); setAuthorizedCollapsed(value => !value); }} />
                  {!authorizedCollapsed && authorizedBots.map(renderRow)}
                </View>}
              </Fragment>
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

      {visible && <>
      <BotContextMenu
        visible={menuTarget !== null}
        target={menuTarget}
        onClose={() => setMenuKey(null)}
        folderMove={botFolderMoveAction(prefs, prefsStore, menuTarget, () => setMenuKey(null), onToast)}
        onTogglePin={menuTarget && prefsStore ? () => togglePin(menuTarget.key, menuTarget.displayName) : undefined}
        onToggleWorkbench={hasWorkbench && prefsStore && menuTarget ? () => {
          setMenuKey(null);
          void prefsStore.toggleWorkbench(menuTarget.key, !menuTarget.shownInWorkbench).then(shown => {
            onToast(shown ? `已将「${menuTarget.displayName}」添加到工作台` : `已从工作台移除「${menuTarget.displayName}」`);
          }, error => onToast(error instanceof RangeError ? "常用 Bot 已满，请先移除一项" : "常用 Bot 设置未保存，请重试", "error"));
        } : undefined}
        onOpenSettings={menuTarget && canOpenBotSettings(menuTarget, snapshot) ? () => {
          setMenuKey(null);
          onOpenBot(menuTarget.nodeId, menuTarget.botId, true);
        } : undefined}
        onEditIdentity={menuTarget?.personalState === "ready" && personal?.scope != null ? () => openPersonalSettings("identity") : undefined}
        onDelete={menuTarget?.personalItem && canOpenBotSettings(menuTarget, snapshot) ? () => openPersonalSettings("delete") : undefined}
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
            if (!result.ok) onToast(folderNameErrorLabel(result.error), "warn");
            else onToast(`已重命名为「${name}」`);
          }, saveFolderFailed);
        }}
        onMove={direction => {
          const target = folderMenu;
          if (!target || !prefsStore) return;
          setFolderMenu(null);
          void prefsStore.moveFolder(target.id, direction).catch(saveFolderFailed);
        }}
        onDelete={() => {
          const target = folderMenu;
          if (!target || !prefsStore) return;
          setFolderMenu(null);
          void prefsStore.deleteFolder(target.id).then(() => {
            onToast(`已删除分组「${target.name}」`);
          }, saveFolderFailed);
        }}
      />

      <BotGroupContextMenu
        target={groupMenu}
        pinned={groupMenu !== null && pinnedSet.has(groupMenu.key)}
        onClose={() => setGroupKey(null)}
        onTogglePin={() => {
          if (groupMenu) togglePin(groupMenu.key, groupMenu.title);
        }}
      />

      {settingsState && settingsItem ? (
        <PersonalBotSettings
          visible
          item={settingsItem}
          scope={settingsState.scope}
          store={botStore}
          prefsStore={prefsStore}
          savedAccessory={botAppearancePreference(prefs, settingsState.key)?.accessory ?? null}
          instructionsAvailable={false}
          initialPage={settingsState.initialPage}
          onDeleted={() => { void prefsStore?.removeKey(settingsState.key); }}
          onClose={() => setSettingsState(null)}
        />
      ) : null}
      </>}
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
    width: "100%",
    maxWidth: 364,
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    marginVertical: 10,
    rowGap: metrics.space.md,
  },
  pinnedTile: {
    width: "50%",
    alignItems: "center",
    paddingVertical: metrics.space.xs,
    borderRadius: metrics.radius.card,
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
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
  },
  compactRow: {
    minHeight: 52,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTop: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: metrics.space.sm,
    rowGap: metrics.space.xs,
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
