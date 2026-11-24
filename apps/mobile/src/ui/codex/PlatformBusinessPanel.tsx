import { CAP_WORKSPACE_LIST, type PendingItem, type QuestionItem } from "@dsh-mobile/protocol";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivityIndicator, AppState, FlatList, Keyboard, Pressable, RefreshControl, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { visiblePlatformSessions, type PlatformBusinessSession, type PlatformBusinessStore } from "../../store/platform-business.ts";
import type { NewSessionDraftTarget } from "../../chat/new-session-draft.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ActionButton, Badge, Card, Hint, ListRow, Pill, SectionHeader, text } from "./Primitives.tsx";
import { ScheduleDetailSheet } from "./ScheduleDetailSheet.tsx";
import { SCHEDULE_STATUS_LABELS, formatScheduleRule, scheduleFailureLabel } from "./schedule-format.ts";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { formatRelativeTime, recentTurnLabels } from "./home-sessions.ts";
import { ArchiveIcon, ChevronRightIcon, CloseIcon, DotIcon, PlusIcon, RefreshIcon, SearchIcon, SlidersIcon } from "./icons.tsx";
import {
  ARCHIVED_FILTER_OPTIONS,
  archivedFilterLabel,
  canReorderGroup,
  isArchivedSession,
  isDefaultArchivedFilter,
  sessionReorderTargets,
  showArchivedFilterButton,
} from "./session-organization.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function PlatformBusinessPanel({ business, visible, computerTitle, renderHeader, initialSessionFallback, preferredWorkspaceId,
  onWorkspaceChange, onNewSession, onToast }: {
  business: PlatformBusinessStore;
  visible: boolean;
  computerTitle?: string | undefined;
  renderHeader: (onSearch?: () => void) => ReactNode;
  initialSessionFallback?: ReactNode;
  preferredWorkspaceId: string | null;
  onWorkspaceChange: (id: string | null) => void;
  onNewSession: (target: NewSessionDraftTarget) => void;
  onToast?: ((text: string, tone?: "info" | "success" | "warn" | "error") => void) | undefined;
}) {
  const state = useSyncExternalStore(business.subscribe, business.getSnapshot);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const { width, fontScale } = useWindowDimensions();
  const compactWorkspace = width - 2 * metrics.space.lg < 368 * fontScale;
  const owner = useRef(state.active).current;
  const current = () => owner !== null && business.getSnapshot().active === owner;
  const inFlight = useRef<Promise<void> | null>(null);
  const rowRefresh = useRef<Promise<void> | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [initialListComplete, setInitialListComplete] = useState(false);
  const [notice, setNotice] = useState("");
  const [sheet, setSheet] = useState<"workspaces" | "filter" | "schedules" | "schedule-detail" | "session" | null>(null);
  const [selectedScheduleKey, setSelectedScheduleKey] = useState<{ sessionId: string; id: string } | null>(null);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; ids: string[]; nextCursor?: string } | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [rename, setRename] = useState("");
  const [recentClock, setRecentClock] = useState(Date.now);
  const searchField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const initialized = useRef(false);
  const restoreWorkspace = useRef(preferredWorkspaceId);
  restoreWorkspace.current = preferredWorkspaceId;
  const wasVisible = useRef(visible);
  const homeVisible = useRef(visible);
  homeVisible.current = visible;

  function run(action: () => Promise<string | void>, fallback = "暂时无法读取会话数据") {
    if (inFlight.current || !current()) return;
    setBusy(true);
    setNotice("");
    inFlight.current = (async () => {
      try {
        if (rowRefresh.current) {
          await rowRefresh.current;
          if (!homeVisible.current || AppState.currentState !== "active") return;
        }
        if (!current()) return;
        const result = await action();
        if (result && current()) {
          if (onToast) onToast(result, result.includes("未知") ? "warn" : "success");
          else setNotice(result);
        }
      } catch (error) {
        if (current()) setNotice(failureLabel(error, fallback));
      }
    })().finally(() => {
      inFlight.current = null;
      if (current()) setBusy(false);
    });
  }

  async function refresh() {
    setRefreshing(true);
    try {
      await business.loadCapabilities();
      if (current() && homeVisible.current) await business.listSessions();
      if (current() && homeVisible.current) {
        const workspaceId = restoreWorkspace.current;
        const snapshot = business.getSnapshot();
        if (!snapshot.sessionId && workspaceId && snapshot.workspaces?.some(row => row.workspaceId === workspaceId)) {
          business.selectWorkspace(workspaceId);
        }
        setInitialListComplete(true);
        await Promise.all([business.refreshPending(), business.subscribeNotifications()]);
      }
    } finally {
      if (!homeVisible.current) initialized.current = false;
      if (current()) setRefreshing(false);
    }
  }

  useEffect(() => {
    if (!visible || initialized.current) return;
    initialized.current = true;
    run(refresh);
  }, [business, visible]);

  useEffect(() => {
    const returnedHome = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (!visible || owner === null) return;
    let disposed = false;

    async function refreshRows() {
      while (inFlight.current && !disposed) await inFlight.current;
      if (disposed || rowRefresh.current || AppState.currentState !== "active") return;
      const snapshot = business.getSnapshot();
      if (snapshot.active !== owner || snapshot.sessionId !== null || !snapshot.caps.includes("session/list")) return;
      rowRefresh.current = business.listSessions().catch(() => {
        // Preserve the displayed rows. Pull-to-refresh can report connection errors.
      }).finally(() => { rowRefresh.current = null; });
    }

    if (returnedHome) void refreshRows();
    const appState = AppState.addEventListener("change", phase => {
      if (phase !== "active") return;
      setRecentClock(Date.now());
      void refreshRows();
    });
    return () => { disposed = true; appState.remove(); };
  }, [business, owner, visible]);

  const { caps } = state;
  const canOpen = caps.includes("session/history") || caps.includes("session/subscribe");
  const canDraft = canOpen && caps.includes("session/list") && caps.includes("session/send");
  const canCreate = state.canCreate && (!caps.includes(CAP_WORKSPACE_LIST) || state.workspaces !== null);
  const sessionById = new Map(state.sessions?.map(row => [row.sessionId, row]));
  const workspaceSessions = visiblePlatformSessions(state);
  const rows = found ? found.ids.flatMap(id => {
    const session = sessionById.get(id);
    return session ? [session] : [];
  }) : workspaceSessions;
  const workspace = state.workspaces?.find(row => row.workspaceId === state.workspaceId);
  const workspaceTitle = workspace ? workspace.title || workspace.workspaceId : "全部工作区";
  const workspaceCount = state.workspaces === null ? "" : [
    `${state.workspaces.length} 个工作区`,
    workspaceSessions === null ? "" : `${workspaceSessions.length} 个会话`,
  ].filter(Boolean).join(" · ");
  const workspaceById = new Map(state.workspaces?.map(row => [row.workspaceId, row]));
  const pendingLabelsBySession = new Map<string, Set<string>>();
  for (const item of state.pending) {
    const labels = pendingLabelsBySession.get(item.sessionId) ?? new Set<string>();
    labels.add(pendingLabel(item));
    pendingLabelsBySession.set(item.sessionId, labels);
  }
  const recentSessionIds = new Set(search ? undefined : rows?.filter(row => !row.running && !pendingLabelsBySession.has(row.sessionId))
    .map(row => row.sessionId));
  const { labels: recentLabels, tones: recentTones, expiresAt: recentLabelsExpireAt } = recentTurnLabels(state.recentTurns, recentSessionIds, recentClock);
  useEffect(() => {
    if (visible) setRecentClock(Date.now());
  }, [state.recentTurns, visible]);
  useEffect(() => {
    if (!visible || recentLabelsExpireAt === undefined) return;
    const timer = setTimeout(() => setRecentClock(Date.now()), Math.max(1, recentLabelsExpireAt - Date.now()));
    return () => clearTimeout(timer);
  }, [recentClock, recentLabelsExpireAt, visible]);

  const selectedRow = menuId === null ? undefined : sessionById.get(menuId);
  const reorderTargets = selectedRow && found === null && canReorderGroup({ reorderCapability: caps.includes("session/reorder"), searching: false })
    ? sessionReorderTargets(rows ?? [], selectedRow.sessionId)
    : null;
  const muted = text(fonts.small, { color: colors.textSecondary });
  const field = [text(fonts.body, { color: colors.text }), {
    backgroundColor: colors.bgRow, borderRadius: metrics.radius.card, paddingHorizontal: metrics.space.md,
  }];

  function searchSessions(append = false) {
    const requested = query.trim();
    const previous = append && found?.query === requested ? found : null;
    if (!requested || (append && !previous?.nextCursor)) return;
    Keyboard.dismiss();
    run(async () => {
      const page = await business.searchSessions(requested, previous?.nextCursor);
      if (current()) setFound({ query: requested, ids: [...new Set([...(previous?.ids ?? []), ...page.items.map(row => row.sessionId)])],
        ...(page.hasMore && page.nextCursor ? { nextCursor: page.nextCursor } : {}) });
    }, "搜索没有完成");
  }

  function selectWorkspace(workspaceId: string | null) {
    run(async () => {
      business.selectWorkspace(workspaceId);
      onWorkspaceChange(workspaceId);
      setFound(null);
      setQuery("");
      setSearch(false);
      setSheet(null);
    });
  }

  function createSession() {
    if (canDraft) {
      const target = business.newSessionTarget();
      if (target) {
        business.closeSelection();
        onNewSession(target);
      }
      return;
    }
    run(async () => {
      const sessionId = await business.createSession();
      if (current()) await business.listSessions();
      if (current() && canOpen && visiblePlatformSessions(business.getSnapshot())?.some(row => row.sessionId === sessionId)) {
        await business.openHistory(sessionId);
      }
      return "会话已创建";
    }, "未能确认创建结果。请先刷新会话，核对是否已经创建。");
  }

  function openSession(open: () => Promise<void>, fallback: string) {
    Keyboard.dismiss();
    run(async () => {
      try { await open(); }
      catch (error) {
        // The chat screen displays a history error once its selection is open.
        if (business.getSnapshot().sessionId === null) throw error;
      }
    }, fallback);
  }

  function manage(row: PlatformBusinessSession) {
    Keyboard.dismiss();
    setMenuId(row.sessionId);
    setRename(row.title ?? "");
    setSheet("session");
  }

  const canManage = ["session/rename", "session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder"].some(cap => caps.includes(cap));
  const selectedSchedule = selectedScheduleKey && state.schedules
    ? state.schedules.find(item => item.id === selectedScheduleKey.id && item.sessionId === selectedScheduleKey.sessionId)
    : undefined;
  const closeSheet = () => {
    setSheet(null);
    setSelectedScheduleKey(null);
  };
  if (initialSessionFallback && state.sessions === null && !initialListComplete) return <>
    {renderHeader()}
    {notice ? <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
      <Hint>{notice}</Hint>
      <ActionButton label="重新读取会话" style={{ alignSelf: "flex-start" }} disabled={busy} onPress={() => run(refresh)} />
    </View> : <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm }}>
      <ActivityIndicator size="small" color={colors.warn} /><Hint accessibilityLiveRegion="polite">正在同步工作区与会话…</Hint>
    </View>}
    {initialSessionFallback}
  </>;
  return <>
    {renderHeader(caps.includes("session/search") ? () => {
      if (search) searchField.current?.focus();
      else setSearch(true);
    } : undefined)}
    {state.workspaces && <Pressable accessibilityRole="button" accessibilityLabel={`选择工作区，${workspaceTitle}，${workspaceCount}`}
      accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => { Keyboard.dismiss(); setSheet("workspaces"); }}
      style={({ pressed }) => [styles.workspacePicker, { borderColor: colors.border, backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle }]}>
      <WorkspaceIcon color={colors.textSecondary} />
      <View style={[styles.workspaceLabels, compactWorkspace && styles.workspaceLabelsCompact]}>
        <View style={styles.workspaceName}>
          <Text style={muted}>工作区</Text>
          <Text numberOfLines={1} style={text(fonts.body, { flexShrink: 1, color: colors.text, weight: "600" })}>{workspaceTitle}</Text>
        </View>
        <Text style={muted}>{workspaceCount}</Text>
      </View>
      <ChevronRightIcon color={colors.textSecondary} />
    </Pressable>}
    {search && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, padding: metrics.space.lg }}>
      <TextInput ref={searchField} autoFocus accessibilityLabel="搜索会话" placeholder="搜索会话" placeholderTextColor={colors.textTertiary}
        editable={!busy} maxLength={200} returnKeyType="search" value={query} onChangeText={setQuery}
        onSubmitEditing={() => searchSessions()} style={[field, { flex: 1, minHeight: 44 }]} />
      <IconAction label="执行搜索" disabled={busy || !query.trim()} onPress={() => searchSessions()}><SearchIcon color={colors.text} /></IconAction>
      <IconAction label="关闭搜索" disabled={busy} onPress={() => {
        Keyboard.dismiss();
        setSearch(false);
        setQuery("");
        setFound(null);
      }}><CloseIcon color={colors.text} /></IconAction>
    </View>}
    {state.accessLost && <Text accessibilityLiveRegion="polite" style={[muted, { color: colors.warn, paddingHorizontal: metrics.space.xl }]}>此会话的访问权限已失效</Text>}
    {(notice || (busy && !refreshing)) && sheet === null ? <Text accessibilityLiveRegion="polite" style={[muted, { paddingHorizontal: metrics.space.xl }]}>{notice || "操作提交中…"}</Text> : null}
    <FlatList<PlatformBusinessSession>
      data={rows ?? []}
      extraData={[pendingLabelsBySession, recentClock, recentLabels, state.archivedFilter, state.pending, busy, canManage, canOpen]}
      keyExtractor={(row) => row.sessionId}
      style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: metrics.space.xxl + insets.bottom }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => run(refresh)} colors={[colors.text]} tintColor={colors.text} />}
      ListHeaderComponent={<>
        {!search && state.pending.length > 0 && <>
          <SectionHeader title={`待处理 · ${state.pending.length}`} tone="alert" />
          {state.pending.map(item => {
            const session = sessionById.get(item.sessionId);
            const workspaceId = session?.workspaceId ?? item.workspaceId;
            return <PendingHomeRow key={`${item.kind}:${item.pendingId}`} item={item}
              sessionTitle={session?.title || item.sessionId} workspaceTitle={workspaceId ? workspaceById.get(workspaceId)?.title : undefined}
              onPress={busy || !canOpen ? undefined : () => openSession(() => business.openPending(item), "暂时无法打开待处理事项")} />;
          })}
        </>}
        <SectionHeader title={found ? `搜索结果 · ${rows?.length ?? 0}` : rows ? `会话 · ${rows.length}` : "会话"}
          trailing={<View style={styles.sessionActions}>
            {!search && showArchivedFilterButton({ workspacesAvailable: state.workspaces !== null }) && (
              <View style={{ position: "relative" }}>
                <IconAction label={`筛选会话，当前：${archivedFilterLabel(state.archivedFilter)}`} disabled={busy}
                  onPress={() => { Keyboard.dismiss(); setSheet("filter"); }}>
                  <ArchiveIcon color={!isDefaultArchivedFilter(state.archivedFilter) ? colors.text : colors.textSecondary} />
                </IconAction>
                {!isDefaultArchivedFilter(state.archivedFilter) && (
                  <View pointerEvents="none" style={{ position: "absolute", top: 9, right: 9, width: 7, height: 7, borderRadius: 3.5, backgroundColor: colors.warn }} />
                )}
              </View>
            )}
            {!search && caps.includes("schedule/read") && <Pressable accessibilityLabel="查看定时计划" accessibilityRole="button"
              accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => {
                setSheet("schedules");
                run(async () => { await business.loadSchedules(); }, "无法读取定时计划");
              }} style={({ pressed }) => [styles.scheduleEntry, { borderColor: colors.border, backgroundColor: pressed ? colors.bgRow : "transparent",
                opacity: busy ? 0.45 : 1 }]}>
              <ScheduleIcon color={colors.textSecondary} /><Text style={muted}>定时计划</Text>
            </Pressable>}
            <IconAction label="刷新会话" disabled={busy} onPress={() => run(refresh)}><RefreshIcon color={colors.textSecondary} /></IconAction>
            {canCreate && <Pill onPress={() => { if (!busy) createSession(); }} accessibilityLabel="新建会话" style={{ minHeight: 44 }}>
              <PlusIcon size={16} color={colors.text} /><Text style={text(fonts.small, { color: colors.text, weight: "600" })}>新建</Text>
            </Pill>}
          </View>} />
        {!search && !isDefaultArchivedFilter(state.archivedFilter) && (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.sm, gap: metrics.space.sm }}>
            <Badge label={archivedFilterLabel(state.archivedFilter)} tone="idle" />
            <Pressable accessibilityRole="button" accessibilityLabel="恢复隐藏已归档" disabled={busy}
              onPress={() => run(async () => { await business.setArchivedFilter("hide"); }, "无法切换筛选")}
              style={({ pressed }) => ({ minHeight: 34, paddingHorizontal: metrics.space.sm, justifyContent: "center", opacity: busy ? 0.45 : pressed ? 0.7 : 1 })}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>恢复默认</Text>
            </Pressable>
          </View>
        )}
      </>}
      ListEmptyComponent={rows === null
        ? <Hint style={{ padding: metrics.space.xl }}>{refreshing ? "正在读取会话…" : "暂无可显示的会话"}</Hint>
        : <Hint style={{ padding: metrics.space.xl }}>
            {found ? "没有匹配的会话" : state.archivedFilter === "only" ? "没有已归档的会话" : "这个工作区还没有可见会话"}
          </Hint>}
      ListFooterComponent={found?.nextCursor
        ? <ActionButton label="更多搜索结果" disabled={busy || found.query !== query.trim()} onPress={() => searchSessions(true)}
            style={{ alignSelf: "center", marginTop: metrics.space.lg }} />
        : undefined}
      renderItem={({ item: row }) => {
        const title = row.title || row.sessionId;
        const archived = isArchivedSession(row);
        const showWorkspace = state.workspaceId === null || search;
        const workspaceLabel = showWorkspace && row.workspaceId ? workspaceById.get(row.workspaceId)?.title : undefined;
        const pendingLabels = pendingLabelsBySession.get(row.sessionId);
        const recentLabel = recentLabels.get(row.sessionId);
        const recentTone = recentTones.get(row.sessionId) ?? "muted";
        const timeLabel = formatRelativeTime(row.updatedAt, recentClock);
        const accessibilitySummary = [...(pendingLabels ?? []), row.running && "运行中", recentLabel, row.pinned && "置顶",
          archived && "已归档", workspaceLabel, timeLabel].filter(Boolean).join(" · ");
        const hasMeta = Boolean(pendingLabels?.size || row.running || recentLabel || row.pinned || archived || workspaceLabel);
        const dotColor = pendingLabels ? colors.warn : row.running ? colors.online : colors.textTertiary;
        return <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.hairline, paddingRight: metrics.space.lg }}>
          <Pressable accessibilityRole="button" accessibilityLabel={accessibilitySummary ? `${title}，${accessibilitySummary}` : title}
            accessibilityState={{ disabled: busy || !canOpen }} disabled={busy || !canOpen} onLongPress={canManage ? () => manage(row) : undefined}
            onPress={() => openSession(() => business.openHistory(row.sessionId), "暂时无法打开会话")}
            style={({ pressed }) => ({ flex: 1, minHeight: 62, paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.md,
              flexDirection: "row", alignItems: "center", gap: metrics.space.md, backgroundColor: pressed ? colors.bgRow : "transparent" })}>
            <DotIcon size={7} color={dotColor} />
            <View style={{ flex: 1, gap: metrics.space.xs }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                <Text numberOfLines={2} style={text(fonts.body, { color: archived ? colors.textSecondary : colors.text, weight: "600", flex: 1 })}>{title}</Text>
                {timeLabel ? <Text style={text(fonts.micro, { color: colors.textTertiary })}>{timeLabel}</Text> : null}
              </View>
              {hasMeta && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.xs }}>
                {pendingLabels ? [...pendingLabels].map((label) => (
                  <Badge key={label} label={label} tone={label === "待审批" ? "warn" : "idle"} />
                )) : null}
                {row.running ? <Badge label="运行中" tone="running" /> : null}
                {recentLabel ? <Badge label={recentLabel} tone={recentTone} /> : null}
                {row.pinned ? <Badge label="置顶" tone="idle" /> : null}
                {archived ? <Badge label="已归档" tone="muted" /> : null}
                {workspaceLabel ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textTertiary, flexShrink: 1 })}>{workspaceLabel}</Text> : null}
              </View>}
            </View>
          </Pressable>
          {canManage && <IconAction label={`管理会话 ${title}`} disabled={busy} onPress={() => manage(row)}><SlidersIcon color={colors.textSecondary} /></IconAction>}
        </View>;
      }}
    />
    <CodexSheet visible={visible && sheet === "workspaces"} title="工作区" bottomInset={insets.bottom} onClose={closeSheet}>
      <SheetRow title="全部工作区" selected={state.workspaceId === null} onPress={() => selectWorkspace(null)} />
      {state.workspaces?.map(row => <SheetRow key={row.workspaceId} title={row.title || row.workspaceId}
        note={`${row.sessionCount} 个可见会话`} selected={state.workspaceId === row.workspaceId} onPress={() => selectWorkspace(row.workspaceId)} />)}
    </CodexSheet>
    <CodexSheet visible={visible && sheet === "filter"} title="筛选会话" bottomInset={insets.bottom} onClose={closeSheet}>
      {ARCHIVED_FILTER_OPTIONS.map((option) => (
        <SheetRow key={option.mode} title={option.title} selected={state.archivedFilter === option.mode}
          onPress={() => run(async () => {
            await business.setArchivedFilter(option.mode);
            if (current()) setSheet(null);
            return `已切换为${option.label}`;
          }, "无法切换筛选")} />
      ))}
    </CodexSheet>
    <CodexSheet visible={visible && sheet === "session" && selectedRow !== undefined} title="管理会话" subtitle={selectedRow?.title} bottomInset={insets.bottom} onClose={closeSheet} avoidKeyboard>
      {selectedRow && <>
        {caps.includes("session/rename") && <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm, marginBottom: metrics.space.sm }}>
          <TextInput accessibilityLabel="会话标题" placeholder="会话标题" placeholderTextColor={colors.textTertiary} editable={!busy} maxLength={200}
            value={rename} onChangeText={setRename} style={[field, { minHeight: 44 }]} />
          <ActionButton label="重命名" disabled={busy || !rename.trim()} onPress={() => sessionAction(() => business.renameSession(selectedRow.sessionId, rename), "标题已更新")} />
        </View>}
        {selectedRow.archived && caps.includes("session/unarchive") && <SheetRow title="取消归档" onPress={() => sessionAction(() => business.unarchiveSession(selectedRow.sessionId), "已取消归档")} />}
        {!selectedRow.archived && caps.includes("session/archive") && <SheetRow title="归档" onPress={() => sessionAction(() => business.archiveSession(selectedRow.sessionId), "已归档")} />}
        {selectedRow.pinned && caps.includes("session/unpin") && <SheetRow title="取消置顶" onPress={() => sessionAction(() => business.unpinSession(selectedRow.sessionId), "已取消置顶")} />}
        {!selectedRow.pinned && caps.includes("session/pin") && <SheetRow title="置顶" onPress={() => sessionAction(() => business.pinSession(selectedRow.sessionId), "已置顶")} />}
        {reorderTargets?.moveUp && <SheetRow title="上移一位" onPress={() => sessionAction(() => business.reorderSession(selectedRow.sessionId, reorderTargets.moveUp!.beforeSessionId), "顺序已更新")} />}
        {reorderTargets?.moveDown && <SheetRow title="下移一位" onPress={() => sessionAction(() => business.reorderSession(selectedRow.sessionId, reorderTargets.moveDown!.beforeSessionId), "顺序已更新")} />}
        {reorderTargets?.moveToTop && <SheetRow title="移到顶部" onPress={() => sessionAction(() => business.reorderSession(selectedRow.sessionId, reorderTargets.moveToTop!.beforeSessionId), "顺序已更新")} />}
        {reorderTargets?.moveToBottom && <SheetRow title="移到列表末尾" onPress={() => sessionAction(() => business.reorderSession(selectedRow.sessionId), "顺序已更新")} />}
      </>}
      {(busy || notice) && <Hint style={{ paddingHorizontal: metrics.space.xl }}>{busy ? "操作提交中…" : notice}</Hint>}
    </CodexSheet>
    <CodexSheet visible={visible && sheet === "schedules"} title="定时计划"
      subtitle={[computerTitle ?? state.hostLabel ?? state.active?.hostId, state.schedules && `${state.schedules.length} 项`].filter(Boolean).join(" · ")}
      bottomInset={insets.bottom} onClose={closeSheet}>
      <SheetRow icon={<RefreshIcon />} title="刷新定时计划" onPress={() => run(async () => { await business.loadSchedules(); }, "无法读取定时计划")} />
      {state.schedules?.length === 0 && <Hint style={{ paddingHorizontal: metrics.space.xl }}>暂无定时计划</Hint>}
      {state.schedules && state.schedules.length > 0 && (
        <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.sm, gap: metrics.space.md }}>
          {state.schedules.map(item => {
            const ownerSession = sessionById.get(item.sessionId);
            const tone = item.status === "active" ? "running" : item.status === "paused" ? "warn" : "muted";
            return (
              <Card key={`${item.sessionId}:${item.id}`}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                  <Text style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>{item.title}</Text>
                  <Badge label={SCHEDULE_STATUS_LABELS[item.status]} tone={tone} />
                </View>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>{formatScheduleRule(item)}</Text>
                <Text style={text(fonts.tiny, { color: colors.textTertiary })}>
                  {`${formatScheduledAt(item.scheduledAt)} · ${ownerSession?.title || item.sessionId}`}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  <ActionButton label="详情 / 历史" size="sm" variant="primary" disabled={busy} onPress={() => {
                    setNotice("");
                    setSelectedScheduleKey({ sessionId: item.sessionId, id: item.id });
                    setSheet("schedule-detail");
                  }} />
                  {item.status === "active" && caps.includes("schedule/pause") && <ActionButton label="暂停" size="sm" disabled={busy} onPress={() => run(async () => { await business.pauseSchedule(item); return "已暂停"; })} />}
                  {item.status === "paused" && caps.includes("schedule/resume") && <ActionButton label="继续" size="sm" disabled={busy} onPress={() => run(async () => { await business.resumeSchedule(item); return "已继续"; })} />}
                  {caps.includes("schedule/run") && item.status !== "inactive" && <ActionButton label="运行一次" size="sm" disabled={busy} onPress={() => run(async () => {
                    const outcome = await business.runSchedule(item);
                    return outcome === "unknown" ? "运行结果未知，请勿重复提交" : "已请求运行一次";
                  })} />}
                </View>
              </Card>
            );
          })}
        </View>
      )}
      {(busy || notice) && <Hint style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.sm }}>{busy ? "操作提交中…" : notice}</Hint>}
    </CodexSheet>
    <ScheduleDetailSheet
      visible={visible && sheet === "schedule-detail"}
      entry={selectedSchedule}
      sessionTitle={selectedSchedule ? sessionById.get(selectedSchedule.sessionId)?.title : undefined}
      computerTitle={computerTitle ?? state.hostLabel ?? state.active?.hostId}
      canUpdate={caps.includes("schedule/update")}
      canHistory={caps.includes("schedule/history")}
      canPause={caps.includes("schedule/pause")}
      canResume={caps.includes("schedule/resume")}
      canRun={caps.includes("schedule/run")}
      canDelete={caps.includes("schedule/delete")}
      canOpenSession={Boolean(canOpen && selectedSchedule && sessionById.has(selectedSchedule.sessionId))}
      busy={busy}
      bottomInset={insets.bottom}
      onBack={() => setSheet("schedules")}
      onClose={closeSheet}
      onRefresh={(item) => business.getSchedule(item.sessionId, item.id)}
      onUpdate={(item, patch) => business.updateSchedule(item, patch)}
      onLoadHistory={(item, opts) => business.loadScheduleHistory(item.sessionId, item.id, opts)}
      onPause={(item) => business.pauseSchedule(item)}
      onResume={(item) => business.resumeSchedule(item)}
      onRun={(item) => business.runSchedule(item)}
      onDelete={(item) => business.deleteSchedule(item)}
      onOpenSession={(sessionId) => {
        closeSheet();
        openSession(() => business.openHistory(sessionId), "暂时无法打开所属会话");
      }}
    />
  </>;

  function sessionAction(action: () => Promise<void>, message: string) {
    run(async () => {
      await action();
      if (current()) setSheet(null);
      return message;
    }, "未能确认会话操作结果");
  }
}

function pendingLabel(item: PendingItem) {
  return item.kind === "approval" ? "待审批" : "待回答";
}

function PendingHomeRow({ item, sessionTitle, workspaceTitle, onPress }: {
  item: PendingItem;
  sessionTitle: string;
  workspaceTitle: string | undefined;
  onPress: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const label = pendingLabel(item);
  const question = item.kind === "question" ? (item.questions[0] as QuestionItem | undefined) : undefined;
  const subject = item.kind === "approval" ? item.toolName.trim() : question?.header?.trim() || question?.question.trim();
  const context = [sessionTitle, workspaceTitle, !item.answerable && "仅查看"].filter(Boolean).join(" · ");
  return <ListRow onPress={onPress} accessibilityLabel={[label, subject, context].filter(Boolean).join("，")}
    style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.md }}>
    <Badge label={label} tone={item.kind === "approval" ? "warn" : "idle"} />
    <View style={{ flex: 1, gap: metrics.space.xs }}>
      <Text numberOfLines={2} style={text(fonts.body, { color: colors.text, weight: "600" })}>{subject || sessionTitle}</Text>
      {(subject || workspaceTitle || !item.answerable) && <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>{context}</Text>}
    </View>
    {onPress && <ChevronRightIcon color={colors.textSecondary} />}
  </ListRow>;
}

const scheduledAtFormat = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function formatScheduledAt(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? scheduledAtFormat.format(date) : value;
}

function WorkspaceIcon({ color }: { color: string }) {
  return <View style={styles.workspaceIcon}>
    <View style={[styles.workspaceIconTab, { borderColor: color }]} />
    <View style={[styles.workspaceIconBody, { borderColor: color }]} />
  </View>;
}

function ScheduleIcon({ color }: { color: string }) {
  return <View style={[styles.scheduleIcon, { borderColor: color }]}>
    <View style={[styles.scheduleIconHands, { borderColor: color }]} />
  </View>;
}

function IconAction({ label, children, onPress, disabled = false }: {
  label: string;
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
      backgroundColor: pressed ? colors.bgRow : "transparent", opacity: disabled ? 0.45 : 1 })}>
    {children}
  </Pressable>;
}

const styles = StyleSheet.create({
  workspacePicker: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, marginHorizontal: metrics.space.lg,
    marginTop: metrics.space.sm, minHeight: 48, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm,
    borderRadius: metrics.radius.card, borderWidth: 1 },
  workspaceLabels: { flex: 1, flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  workspaceLabelsCompact: { flexDirection: "column", alignItems: "stretch", gap: metrics.space.xs },
  workspaceName: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  workspaceIcon: { width: 18, height: 16 },
  workspaceIconTab: { position: "absolute", left: 1, top: 1, width: 8, height: 5, borderWidth: 1.5,
    borderBottomWidth: 0, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  workspaceIconBody: { position: "absolute", left: 1, right: 1, top: 5, bottom: 0, borderWidth: 1.5, borderRadius: 2 },
  sessionActions: { maxWidth: "100%", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.xs },
  scheduleEntry: { minHeight: 44, minWidth: 44, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: metrics.space.xs,
    paddingHorizontal: metrics.space.sm, borderRadius: metrics.radius.chip, borderWidth: 1 },
  scheduleIcon: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5 },
  scheduleIconHands: { width: 4, height: 5, position: "absolute", top: 2, left: 5, borderLeftWidth: 1.5, borderBottomWidth: 1.5 },
});

function failureLabel(error: unknown, fallback: string): string {
  return scheduleFailureLabel(error, fallback);
}
