import { useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { BOT_PERSONAL_DEFAULT_AVATAR, type AppBotDirectoryItem, type BotCapabilityPack, type BotPersonalItem } from "@dsh-mobile/protocol";
import { botAppearancePreference, botPrefKey, DEFAULT_BOT_HOME_PREFS, type BotHomePrefsState, type BotHomePrefsStore } from "../../store/bot-home-prefs.ts";
import { resolveBotAppearance, type BotAppearance } from "../../theme/bot-appearance.ts";
import { ManagedBotAppearanceSheet } from "../../screens/ManagedBotAppearanceSheet.tsx";
import { canCreatePersonalBot, type BotStore, type BotStoreSnapshot } from "../../store/bot-store.ts";
import type { CachedBotSummary } from "../../store/bot-cache.ts";
import { PersonalBotSettings, type PersonalBotSettingsPage } from "../../screens/PersonalBotSettings.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { BotContextMenu, type BotContextMenuTarget } from "./BotContextMenu.tsx";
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
  readonly isPersonal: boolean;
  readonly personalItem?: BotPersonalItem;
  readonly personalState?: BotPersonalItem["state"];
  readonly status: "online" | "offline" | "unknown" | "cached";
  readonly hasCache: boolean;
  readonly updatedAt?: number;
}

function mergeManagedBots(
  live: readonly AppBotDirectoryItem[],
  cached: readonly CachedBotSummary[],
  prefs: BotHomePrefsState,
): DisplayBotRow[] {
  const cacheMap = new Map(cached.map(item => [botPrefKey(item.nodeId, item.botId), item]));
  if (live.length > 0) {
    return live.map(item => {
      const key = botPrefKey(item.nodeId, item.bot.botId);
      const cachedRow = cacheMap.get(key);
      return {
        key,
        nodeId: item.nodeId,
        botId: item.bot.botId,
        displayName: item.bot.displayName,
        ...resolveBotAppearance(item.bot.avatar, botAppearancePreference(prefs, key)),
        nodeDisplayName: item.nodeDisplayName,
        description: item.bot.description ?? "",
        packs: item.bot.capabilityPacks,
        isPersonal: false,
        status: item.presence,
        hasCache: cachedRow !== undefined,
        ...(cachedRow ? { updatedAt: cachedRow.updatedAt } : {}),
      };
    });
  }
  return cached.map(bot => ({
    key: botPrefKey(bot.nodeId, bot.botId),
    nodeId: bot.nodeId,
    botId: bot.botId,
    displayName: bot.displayName,
    ...resolveBotAppearance(bot.avatar, botAppearancePreference(prefs, botPrefKey(bot.nodeId, bot.botId))),
    nodeDisplayName: bot.nodeDisplayName,
    description: bot.description,
    packs: bot.capabilityPacks,
    isPersonal: false,
    status: "cached",
    hasCache: true,
    updatedAt: bot.updatedAt,
  }));
}

/** Merge personal Bots and managed authorized Bots into one de-duplicated ordered list. */
export function resolveDisplayBots(snapshot: BotStoreSnapshot | null, prefs = DEFAULT_BOT_HOME_PREFS): DisplayBotRow[] {
  if (!snapshot) return [];
  const unsupported = snapshot.directoryStatus === "unsupported";
  const managed = unsupported ? [] : mergeManagedBots(snapshot.bots ?? [], snapshot.cachedBots ?? [], prefs);
  const personalBots = snapshot.personal?.directory?.bots ?? [];
  const managedByKey = new Map(managed.map(row => [row.key, row]));

  const personalRows = personalBots.flatMap((item): DisplayBotRow[] => {
    const key = botPrefKey(item.nodeId, item.botId);
    const match = managedByKey.get(key);
    managedByKey.delete(key);
    if (item.state === "deleted") return [];
    return [
      {
        key,
        nodeId: item.nodeId,
        botId: item.botId,
        displayName: item.displayName,
        avatar: item.avatar,
        accessory: botAppearancePreference(prefs, key)?.accessory ?? null,
        nodeDisplayName: "个人 Bot",
        description: match?.description ?? "",
        packs: match?.packs ?? [],
        isPersonal: true,
        personalItem: item,
        personalState: item.state,
        status: match?.status ?? "unknown",
        hasCache: match?.hasCache ?? false,
        ...(match?.updatedAt !== undefined ? { updatedAt: match.updatedAt } : {}),
      },
    ];
  });

  return personalRows.concat([...managedByKey.values()]);
}

export function botPresenceKind(row: DisplayBotRow): "online" | "warn" | "preparing" | "muted" {
  if (row.personalState === "preparing" || row.personalState === "deleting") return "preparing";
  if (row.personalState === "failed" || row.status === "offline") return "warn";
  if (row.status === "online") return "online";
  return "muted";
}

function previewSubtitle(row: DisplayBotRow): string {
  if (row.personalState === "preparing") return "正在准备个人 Bot 服务，就绪后自动可聊…";
  if (row.personalState === "deleting") return "正在清理个人 Bot 数据…";
  if (row.personalState === "failed") return "上次准备未能完成，可点击刷新或长按删除";
  if (row.personalState === "disabled") return "此个人 Bot 已停用";
  if (row.status === "offline") return row.hasCache ? "节点暂不可达 · 点击查看离线缓存" : "节点暂不可达";
  if (row.status === "cached") return "离线只读 · 本机加密缓存";
  if (row.description.trim()) return row.description.trim();
  return row.isPersonal ? "个人专属 Bot · 长按可管理设置" : "已授权 Bot · 点击开始对话";
}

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

export interface BotHomeSectionProps {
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
  /** Landscape moves pinned Bots into a leading column and scrolls the groups beside it. */
  rail?: { width: number; refreshing: boolean; onRefresh: () => void } | undefined;
}

/**
 * Grok-inspired airy pure-Bot list:
 *  - Top pinned big-avatar stage (local per-account pin)
 *  - Collapsible minimal section headers ("我的个人 Bot" / "已授权 Bot")
 *  - Borderless full-bleed chat rows (NO Local Assistant card — Drawer-only)
 *  - Long-press context popover menu for Pin / Workbench toggle / Personal settings / Delete
 */
export function BotHomeSection({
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
  rail,
}: BotHomeSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const status = snapshot?.directoryStatus ?? "idle";
  const personal = snapshot?.personal;
  const refreshing = snapshot?.refreshingDirectory === true || personal?.refreshing === true;
  const unsupported = status === "unsupported";
  const keysetUpgrade = status === "keyset-upgrade-required";

  const [personalCollapsed, setPersonalCollapsed] = useState(false);
  const [managedCollapsed, setManagedCollapsed] = useState(false);
  const [menuTarget, setMenuTarget] = useState<BotContextMenuTarget | null>(null);
  const [settingsState, setSettingsState] = useState<{
    item: BotPersonalItem;
    initialPage: PersonalBotSettingsPage;
  } | null>(null);

  const [managedAppearanceKey, setManagedAppearanceKey] = useState<string | null>(null);
  const allRows = resolveDisplayBots(snapshot, prefs);
  const pinnedSet = new Set(prefs.pinnedKeys);
  const workbenchSet = new Set(prefs.workbenchKeys);

  // Preserve user pin order for top big-avatar stage.
  const rowByKey = new Map(allRows.map(row => [row.key, row]));
  const managedAppearanceRow = managedAppearanceKey ? rowByKey.get(managedAppearanceKey) : undefined;
  const pinnedRows = prefs.pinnedKeys
    .map(key => rowByKey.get(key))
    .filter((row): row is DisplayBotRow => row !== undefined);
  const needle = searchQuery.trim().toLowerCase();
  const searching = needle.length > 0;
  const searchResults = searching ? allRows.filter(row => row.displayName.toLowerCase().includes(needle)) : [];
  const unpinnedPersonal = allRows.filter(row => row.isPersonal && !pinnedSet.has(row.key));
  const unpinnedManaged = allRows.filter(row => !row.isPersonal && !pinnedSet.has(row.key));
  // Exactly one visible avatar carries the idle motion. Prefer the pinned
  // stage, fall back to the first visible row, and keep every other avatar
  // still so a long list never turns into a chorus of synchronised blinks.
  const visibleRows = searching ? searchResults : [
    ...pinnedRows,
    ...(personalCollapsed ? [] : unpinnedPersonal),
    ...(managedCollapsed ? [] : unpinnedManaged),
  ];
  const livelyRowKey = visibleRows.find(row => row.status === "online" && (row.personalState === undefined || row.personalState === "ready"))?.key;

  const createIntent = personal?.createIntent ?? null;
  const canCreate = Boolean(personal && canCreatePersonalBot(personal) && !keysetUpgrade);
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
    allRows.length === 0 &&
    !createIntent &&
    !personal?.error &&
    !keysetUpgrade &&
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
      isPersonal: row.isPersonal,
      canEditPersonal: canEdit,
      canDeletePersonal: canDelete,
      pinned: pinnedSet.has(row.key),
      shownInWorkbench: workbenchSet.has(row.key),
    });
  };

  const openPersonalSettings = (target: BotContextMenuTarget, initialPage: PersonalBotSettingsPage) => {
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
    const timeText = formatCompactTime(row.updatedAt);
    const isMuted = row.status === "offline" || row.personalState === "deleting";
    const statusBadge =
      row.personalState && row.personalState !== "ready"
        ? {
            label: personalBotStateLabel[row.personalState],
            tone: row.personalState === "failed" ? ("warn" as const) : ("muted" as const),
          }
        : row.status === "offline"
          ? { label: row.hasCache ? "缓存" : "离线", tone: "warn" as const }
          : row.status === "cached"
            ? { label: "只读", tone: "muted" as const }
            : null;

    return (
      <Pressable
        key={row.key}
        accessibilityRole="button"
        accessibilityLabel={`${row.displayName}，${previewSubtitle(row)}`}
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
          {
            backgroundColor: pressed ? colors.bgRow : "transparent",
            opacity: isMuted ? 0.8 : 1,
          },
        ]}
      >
        <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={46} presence={presence}
          motion={row.key === livelyRowKey ? { idle: true } : undefined} />
        <View style={styles.rowBody}>
          <View style={styles.rowTop}>
            <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flex: 1 })}>
              {row.displayName}
            </Text>
            {statusBadge ? <Badge label={statusBadge.label} tone={statusBadge.tone} /> : null}
            {timeText ? <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{timeText}</Text> : null}
          </View>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>
            {previewSubtitle(row)}
          </Text>
        </View>
      </Pressable>
    );
  };

  const list = (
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

      {/* Top Pinned Big-Avatar Stage (Grok-style). Landscape uses the leading rail instead. */}
      {!searching && !rail && pinnedRows.length > 0 ? (
        <View style={styles.pinnedStage}>
          {pinnedRows.map(row => (
            <Pressable
              key={row.key}
              accessibilityRole="button"
              accessibilityLabel={`置顶 Bot ${row.displayName}`}
              accessibilityHint="点按打开对话，长按打开 Bot 操作菜单"
              accessibilityActions={[{ name: "longpress", label: "打开 Bot 操作菜单" }]}
              onAccessibilityAction={event => {
                if (event.nativeEvent.actionName === "longpress") openMenuFor(row);
              }}
              onPress={() => onOpenBot(row.nodeId, row.botId)}
              onLongPress={() => openMenuFor(row)}
              delayLongPress={320}
              style={({ pressed }) => [
                styles.pinnedTile,
                {
                  backgroundColor: pressed ? colors.bgRow : "transparent",
                  opacity: row.status === "offline" ? 0.8 : 1,
                },
              ]}
            >
              <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={74} pinBadge
                motion={row.key === livelyRowKey ? { idle: true } : undefined} />
              <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", textAlign: "center", maxWidth: 92 })}>
                {row.displayName}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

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

      {keysetUpgrade ? (
        <View style={styles.noticePad}>
          <Card style={{ gap: metrics.space.xs }}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>远端 Bot 需要新版安装包</Text>
            <Hint>请更新 Cetus 安装包后再访问远端 Bot。</Hint>
          </Card>
        </View>
      ) : null}

      {!unsupported && !keysetUpgrade && status === "loading" && allRows.length === 0 ? (
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
          <Hint>正在加载 Bots…</Hint>
        </View>
      ) : null}

      {!unsupported && !keysetUpgrade && errorText ? (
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

      {searching && allRows.length > 0 ? (
        searchResults.length > 0 ? searchResults.map(renderRow) : <Hint style={styles.noticePad}>没有匹配的 Bot。</Hint>
      ) : null}

      {/* Personal Bots Collapsible Group */}
      {!searching && unpinnedPersonal.length > 0 ? (
        <View style={styles.groupBlock}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !personalCollapsed }}
            onPress={() => setPersonalCollapsed(value => !value)}
            style={({ pressed }) => [styles.groupHeader, { opacity: pressed ? 0.72 : 1 }]}
          >
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "500" })}>我的个人 Bot</Text>
            <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{unpinnedPersonal.length}</Text>
            <RotatingChevron expanded={!personalCollapsed} collapsedDeg={0} expandedDeg={90} size={11} color={colors.textTertiary} />
            {quotaLabel ? (
              <Text style={text(fonts.micro, { color: colors.textTertiary, marginLeft: "auto" })}>{quotaLabel}</Text>
            ) : null}
          </Pressable>
          {!personalCollapsed ? unpinnedPersonal.map(renderRow) : null}
        </View>
      ) : null}

      {/* Authorized Managed Bots Collapsible Group */}
      {!searching && unpinnedManaged.length > 0 ? (
        <View style={styles.groupBlock}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !managedCollapsed }}
            onPress={() => setManagedCollapsed(value => !value)}
            style={({ pressed }) => [styles.groupHeader, { opacity: pressed ? 0.72 : 1 }]}
          >
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "500" })}>已授权 Bot</Text>
            <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{unpinnedManaged.length}</Text>
            <RotatingChevron expanded={!managedCollapsed} collapsedDeg={0} expandedDeg={90} size={11} color={colors.textTertiary} />
          </Pressable>
          {!managedCollapsed ? unpinnedManaged.map(renderRow) : null}
        </View>
      ) : null}

      {/* Gentle Empty State */}
      {showEmpty ? (
        <View style={styles.emptyStage}>
          <BotAvatar avatar={BOT_PERSONAL_DEFAULT_AVATAR} name="Bot" size={76} motion={{ idle: true }} />
          <Text accessibilityRole="header" style={text(fonts.large, { color: colors.text, weight: "700", textAlign: "center" })}>
            {canCreate ? "创建你的第一个个人 Bot" : "暂无可用远端 Bot"}
          </Text>
          <Hint style={{ textAlign: "center" }}>
            {canCreate
              ? "仅你的账号专属，拥有独立记忆与定时例程；取个名字选个形象即可开始。"
              : creation && !creation.available
                ? "当前没有可用的个人 Bot 名额，获得授权后会自动出现在这里。"
                : "获得远端 Bot 授权后会自动出现在这里，也可从左上角菜单使用本机助手。"}
          </Hint>
          <View style={styles.emptyActions}>
            {canCreate ? (
              <ActionButton label="创建个人 Bot" variant="primary" onPress={onCreateBot} />
            ) : onOpenDrawer ? (
              <ActionButton label="打开侧边栏菜单" onPress={onOpenDrawer} />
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
        onEditAppearance={menuTarget && !menuTarget.isPersonal && prefsStore ? () => {
          setManagedAppearanceKey(menuTarget.key);
          setMenuTarget(null);
        } : undefined}
        onEditInstructions={
          menuTarget?.canEditPersonal
            ? () => {
                const target = menuTarget;
                setMenuTarget(null);
                onOpenBot(target.nodeId, target.botId);
                onToast?.("进入对话并连上后可在右上角 ⋯ 中编辑使用说明", "info");
              }
            : undefined
        }
        onRefresh={
          onRefresh
            ? () => {
                setMenuTarget(null);
                onRefresh();
                onToast?.("已刷新 Bot 状态", "info");
              }
            : undefined
        }
        onDelete={menuTarget?.canDeletePersonal ? () => openPersonalSettings(menuTarget, "delete") : undefined}
        onOpenMore={
          menuTarget
            ? () => {
                if (menuTarget.isPersonal) {
                  openPersonalSettings(menuTarget, "menu");
                } else {
                  const target = menuTarget;
                  setMenuTarget(null);
                  onOpenBot(target.nodeId, target.botId);
                }
              }
            : undefined
        }
      />

      {managedAppearanceRow && !managedAppearanceRow.isPersonal && prefsStore ? (
        <ManagedBotAppearanceSheet
          key={managedAppearanceRow.key}
          botKey={managedAppearanceRow.key}
          name={managedAppearanceRow.displayName}
          appearance={managedAppearanceRow}
          prefsStore={prefsStore}
          onClose={() => setManagedAppearanceKey(null)}
        />
      ) : null}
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
          workbenchToggle={
            hasWorkbench && prefsStore
              ? {
                  enabled: workbenchSet.has(botPrefKey(settingsState.item.nodeId, settingsState.item.botId)),
                  onToggle: () => {
                    const key = botPrefKey(settingsState.item.nodeId, settingsState.item.botId);
                    void prefsStore.toggleWorkbench(key);
                  },
                }
              : undefined
          }
          onDeleted={() => {
            const key = botPrefKey(settingsState.item.nodeId, settingsState.item.botId);
            void prefsStore?.removeKey(key);
          }}
          onClose={() => setSettingsState(null)}
        />
      ) : null}
    </View>
  );
  if (!rail) return list;
  return (
    <View style={{ flex: 1, flexDirection: "row" }}>
      {!searching ? <ScrollView style={{ width: rail.width, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.hairline }}
        contentContainerStyle={{ paddingTop: metrics.space.sm, paddingBottom: metrics.space.md, alignItems: "center", gap: metrics.space.md }}>
        <Text style={text(fonts.tiny, { color: colors.textTertiary, weight: "600" })}>置顶</Text>
        {pinnedRows.length === 0 ? <Hint style={{ textAlign: "center", paddingHorizontal: metrics.space.sm }}>长按 Bot 可置顶</Hint> : pinnedRows.map(row => (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            accessibilityLabel={`置顶 Bot ${row.displayName}`}
            accessibilityHint="点按打开对话，长按打开 Bot 操作菜单"
            accessibilityActions={[{ name: "longpress", label: "打开 Bot 操作菜单" }]}
            onAccessibilityAction={event => {
              if (event.nativeEvent.actionName === "longpress") openMenuFor(row);
            }}
            onPress={() => onOpenBot(row.nodeId, row.botId)}
            onLongPress={() => openMenuFor(row)}
            delayLongPress={320}
            style={({ pressed }) => [styles.pinnedTile, { backgroundColor: pressed ? colors.bgRow : "transparent", opacity: row.status === "offline" ? 0.8 : 1 }]}
          >
            <BotAvatar avatar={row.avatar} accessory={row.accessory} name={row.displayName} size={64} pinBadge
              motion={row.key === livelyRowKey ? { idle: true } : undefined} />
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", textAlign: "center", maxWidth: 92 })}>
              {row.displayName}
            </Text>
          </Pressable>
        ))}
      </ScrollView> : null}
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={rail.refreshing} onRefresh={rail.onRefresh} colors={[colors.text]} tintColor={colors.text} />}
        contentContainerStyle={{ paddingBottom: metrics.space.xl }}>
        {list}
      </ScrollView>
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
  pinnedTile: {
    width: 96,
    alignItems: "center",
    gap: metrics.space.sm,
    paddingVertical: metrics.space.xs,
    borderRadius: metrics.radius.card,
  },
  noticePad: {
    paddingHorizontal: metrics.space.lg,
    paddingVertical: metrics.space.xs,
  },
  loadingWrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: metrics.space.sm,
    paddingVertical: metrics.space.xxl,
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
  botRow: {
    minHeight: 68,
    paddingHorizontal: metrics.space.xl,
    paddingVertical: metrics.space.sm + 2,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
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
