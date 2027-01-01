import { CAP_WORKSPACE_LIST, type ArchivedFilter, type ForgeSessionBindingItem } from "@dsh-mobile/protocol";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { AppState, FlatList, Keyboard, Pressable, RefreshControl, StyleSheet, Text, TextInput, View, type FlatListProps } from "react-native";
import { pickPrimaryForgeBinding, type ForgeSemanticKind } from "../../store/forge-review.ts";
import { visiblePlatformSessions, type PlatformBusinessSession, type PlatformBusinessStore } from "../../store/platform-business.ts";
import { ForgeStatusPrIcon, MonoPlatformIcon } from "./ForgeIcons.tsx";
import { taskPercent, type HomeTask } from "../../store/home-tasks.ts";
import type { RecentPlatformHost } from "../../store/platform-recent.ts";
import { hostTargetKey, type MutedTargetRule, type UnreadEntry } from "../../store/notification-prefs.ts";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import type { NewSessionDraftTarget } from "../../chat/new-session-draft.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ActionButton, Badge, Card, Hint, text } from "./Primitives.tsx";
import { HomeSessionMenu } from "./HomeSessionMenu.tsx";
import { ScheduleDetailSheet } from "./ScheduleDetailSheet.tsx";
import { SCHEDULE_STATUS_LABELS, formatScheduleRule, scheduleFailureLabel } from "./schedule-format.ts";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { copyOrShareText } from "./copy-text.ts";
import { HomeSessionCell, HomeSessionDragContext, HomeSessionGrip, useHomeSessionDrag } from "./HomeSessionDrag.tsx";
import { HomePinnedBadge, HomeSessionHeading, HomeSessionRow, HomeWorkspaceGroupHeader, HomeWorkspacePicker } from "./HomeSessionList.tsx";
import { WorkspaceManagementSheet } from "./WorkspaceManagementSheet.tsx";
import { formatRelativeTime, recentTurnLabels } from "./home-sessions.ts";
import { areAllGroupsExpanded, buildWorkspaceGroups, flattenWorkspaceTree, type WorkspaceTreeItem } from "./home-workspace-tree.ts";
import { ArchiveIcon, ArrowUpIcon, CloseIcon, CopyIcon, DotIcon, ForkIcon, PinIcon, PlusIcon, RefreshIcon, SearchIcon } from "./icons.tsx";
import { HomeEmpty, HomeLoading, useHomeFold } from "./HomeFeedback.tsx";
import { homeSessionOrder } from "./home-priority.ts";
import { BusyIndicator, ScalePressable, useHaptics } from "./Motion.tsx";
import {
  archivedFilterLabel,
  canMoveSessionBeside,
  canReorderGroup,
  isArchivedSession,
  isDefaultArchivedFilter,
  moveSessionInList,
  showArchivedFilterButton,
} from "./session-organization.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface WorkbenchListReader {
  workspaceId: string | null;
  archivedFilter: ArchivedFilter;
  search: boolean;
  query: string;
  found?: { query: string; ids: string[] };
  byUpdate: boolean;
  groupOverrides: Record<string, boolean>;
  offset: number;
  anchor?: { key: string; delta: number };
}

export function PlatformBusinessPanel({ business, visible, computerTitle, renderHeader, renderTopSection, renderCachedSessions,
  recentHosts, onSelectRecentWorkspace, onPickComputer, listReaders, onRefreshTasks, taskItems = [],
  forgeBindingsBySession, forgeEligible = false, onOpenForgeDetail,
  unread, mutedTargets, outboxCount, readPreferredWorkspace, onWorkspaceChange, onNewSession, onToast, searchBridge, onSearchAvailable }: {
  business: PlatformBusinessStore;
  visible: boolean;
  computerTitle?: string | undefined;
  renderHeader: (onSearch?: () => void) => ReactNode;
  renderTopSection?: (() => ReactNode) | undefined;
  recentHosts?: readonly RecentPlatformHost[];
  onPickComputer?: (() => void) | undefined;
  onSelectRecentWorkspace?: (hostId: string, workspaceId: string) => void;
  listReaders?: Map<string, WorkbenchListReader>;
  onRefreshTasks?: () => void;
  taskItems: readonly HomeTask[];
  forgeBindingsBySession?: ReadonlyMap<string, readonly ForgeSessionBindingItem[]> | undefined;
  forgeEligible?: boolean | undefined;
  onOpenForgeDetail?: ((url: string) => void) | undefined;
  renderCachedSessions?: ((status: ReactNode) => ReactNode) | undefined;
  unread?: Readonly<Record<string, UnreadEntry>> | undefined;
  mutedTargets?: Readonly<Record<string, MutedTargetRule>> | undefined;
  outboxCount?: (id: string) => number;
  readPreferredWorkspace: () => string | null;
  onWorkspaceChange: (id: string | null) => void;
  onNewSession: (target: NewSessionDraftTarget) => void;
  onToast?: ((text: string, tone?: "info" | "success" | "warn" | "error") => void) | undefined;
  /** Landscape home draws the search button outside this panel and calls the latest opener. */
  searchBridge?: { current: (() => void) | undefined };
  onSearchAvailable?: ((available: boolean) => void) | undefined;
}) {
  const state = useSyncExternalStore(business.subscribe, business.getSnapshot);
  const clipboard = useAppStore(app => app.deps.pluginClipboard);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const owner = useRef(state.active).current;
  const [saved] = useState(() => {
    const entry = owner && listReaders?.get(owner.bindingId);
    return entry && entry.workspaceId === readPreferredWorkspace() ? entry : undefined;
  });
  const current = () => owner !== null && business.getSnapshot().active === owner;
  const inFlight = useRef<Promise<void> | null>(null);
  const rowRefresh = useRef<Promise<void> | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [initialListComplete, setInitialListComplete] = useState(false);
  const [notice, setNotice] = useState("");
  const [sheet, setSheet] = useState<"workspaces" | "schedules" | "schedule-detail" | "session" | null>(null);
  const [selectedScheduleKey, setSelectedScheduleKey] = useState<{ sessionId: string; id: string } | null>(null);
  const [search, setSearch] = useState(saved?.search ?? false);
  const restoringSearch = useRef(saved?.search ?? false);
  if (!search) restoringSearch.current = false;
  const [query, setQuery] = useState(saved?.query ?? "");
  const [found, setFound] = useState<{ query: string; ids: string[]; nextCursor?: string } | null>(saved?.found ?? null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [rename, setRename] = useState("");
  const [confirmFork, setConfirmFork] = useState(false);
  const [showCopyId, setShowCopyId] = useState(false);
  const [recentClock, setRecentClock] = useState(Date.now);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>(saved?.groupOverrides ?? {});
  const [byUpdate, setByUpdate] = useState(saved?.byUpdate ?? false);
  const reading = useListReading(saved);
  const fold = useHomeFold();
  const haptic = useHaptics();
  const searchField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const initialized = useRef(false);
  const wasVisible = useRef(visible);
  const homeVisible = useRef(visible);
  homeVisible.current = visible;

  useEffect(() => {
    if (!owner || !listReaders || !visible || !initialListComplete || state.active !== owner || state.sessionId !== null) return;
    const reader: WorkbenchListReader = { workspaceId: state.workspaceId, archivedFilter: state.archivedFilter, search, query,
      found: found ? { query: found.query, ids: found.ids } : undefined, groupOverrides, byUpdate, offset: reading.offset,
      anchor: reading.anchor };
    reading.entry = reader;
    listReaders.set(owner.bindingId, reader);
    reading.restore();
  }, [owner, listReaders, visible, initialListComplete, state.active, state.sessionId, state.workspaceId, state.archivedFilter,
    search, query, found, groupOverrides, byUpdate, reading]);

  function run(action: () => Promise<string | { message: string; tone: "info" | "warn" } | void>, fallback = "暂时无法读取会话数据") {
    if (inFlight.current || drag.isDragging() || !current()) return;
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
          const feedback = typeof result === "string" ? { message: result, tone: "success" as const } : result;
          if (onToast) onToast(feedback.message, feedback.tone);
          else setNotice(feedback.message);
        }
      } catch (error) {
        if (current()) setNotice(failureLabel(error, fallback));
      }
    })().finally(() => {
      inFlight.current = null;
      if (current()) setBusy(false);
    });
    return inFlight.current;
  }

  function refresh() {
    if (inFlight.current || drag.isDragging() || !current()) return;
    if (rowRefresh.current) return rowRefresh.current;
    if (initialListComplete) onRefreshTasks?.();
    setNotice("");
    // Directory reads serialize with edits and reordering, but never take the tap lock.
    rowRefresh.current = refreshDirectory().catch(error => {
      if (current() && homeVisible.current) setNotice(failureLabel(error, "暂时无法读取会话数据"));
    }).finally(() => { rowRefresh.current = null; });
    return rowRefresh.current;
  }

  async function refreshDirectory() {
    setRefreshing(true);
    try {
      await business.loadCapabilities();
      if (current() && homeVisible.current && business.getSnapshot().sessionId === null) {
        const snapshot = business.getSnapshot();
        if (!initialListComplete && saved && saved.archivedFilter !== snapshot.archivedFilter && snapshot.caps.includes(CAP_WORKSPACE_LIST)) {
          await business.setArchivedFilter(saved.archivedFilter);
        } else await business.listSessions(true);
      }
      if (current() && homeVisible.current) {
        const workspaceId = initialListComplete ? null : readPreferredWorkspace();
        const snapshot = business.getSnapshot();
        if (!snapshot.caps.includes("session/search") || (workspaceId && !snapshot.workspaces?.some(row => row.workspaceId === workspaceId))) {
          setSearch(false);
          setQuery("");
          setFound(null);
        }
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
    void refresh();
  }, [business, visible]);

  useEffect(() => {
    const returnedHome = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (!visible || owner === null) return;
    let disposed = false;

    async function refreshRows() {
      while (inFlight.current && !disposed) await inFlight.current;
      if (disposed || rowRefresh.current || drag.isDragging() || AppState.currentState !== "active") return;
      const snapshot = business.getSnapshot();
      if (snapshot.active !== owner || snapshot.sessionId !== null || !snapshot.caps.includes("session/list")) return;
      rowRefresh.current = business.listSessions(true).catch(() => {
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
  const searchAvailable = caps.includes("session/search");
  const openSearch = useCallback(() => {
    if (search) searchField.current?.focus();
    else setSearch(true);
  }, [search]);
  useEffect(() => {
    if (!searchBridge) return;
    searchBridge.current = searchAvailable ? openSearch : undefined;
    return () => {
      if (searchBridge.current === openSearch) searchBridge.current = undefined;
    };
  }, [openSearch, searchAvailable, searchBridge]);
  useEffect(() => { onSearchAvailable?.(searchAvailable); }, [onSearchAvailable, searchAvailable]);
  const canOpen = caps.includes("session/history") || caps.includes("session/subscribe");
  const canDraft = canOpen && caps.includes("session/list") && caps.includes("session/send");
  const canCreate = state.canCreate && (!caps.includes(CAP_WORKSPACE_LIST) || state.workspaces !== null);
  const revision = state.sessions;
  const sessionById = new Map(revision?.map(row => [row.sessionId, row]));
  const workspaceSessions = visiblePlatformSessions(state);
  const rows = found ? found.ids.flatMap(id => {
    const session = sessionById.get(id);
    return session ? [session] : [];
  }) : homeSessionOrder(workspaceSessions, byUpdate && !search);
  const groupedMode = state.workspaceId === null && !search && found === null && state.workspaces !== null && state.workspaces.length > 0 && rows !== null;
  const canReorder = !byUpdate && !groupedMode && canReorderGroup({ reorderCapability: caps.includes("session/reorder"), searching: search || found !== null });
  const drag = useHomeSessionDrag({ rows, revision, enabled: canReorder && visible && sheet === null && !busy,
    canStart: () => !inFlight.current && !rowRefresh.current && current() && homeVisible.current && AppState.currentState === "active",
    onNoTarget: manage,
    onDrop: (sessionId, beforeSessionId, settled) => {
      const task = run(async () => {
        await business.reorderSession(sessionId, beforeSessionId);
        if (current() && homeVisible.current) haptic("success");
        return "顺序已更新";
      }, "未能确认排序结果，请刷新会话后核对");
      if (task) void task.finally(settled);
      else settled();
    },
  });
  const reorderActions = new Map<string, { up: boolean; down: boolean }>();
  let reserveGrip = false;
  if (canReorder && rows) {
    const lastInGroup = new Map<string, string>();
    for (const row of rows) {
      if (row.pinned) continue;
      const group = JSON.stringify([row.workspaceId, Boolean(row.archived)]);
      const previous = lastInGroup.get(group);
      if (previous !== undefined) {
        reorderActions.get(previous)!.down = true;
        reserveGrip = true;
      }
      reorderActions.set(row.sessionId, { up: previous !== undefined, down: false });
      lastInGroup.set(group, row.sessionId);
    }
  }
  const workspace = state.workspaces?.find(row => row.workspaceId === state.workspaceId);
  const workspaceTitle = workspace ? workspace.title.trim() || workspace.workspaceId : "全部工作区";
  const workspaceCount = workspace ? `${workspace.sessionCount} 个可见会话` : `${state.workspaces?.length ?? 0} 个工作区`;
  const workspaceById = new Map(state.workspaces?.map(row => [row.workspaceId, row]));
  const pendingBySession = new Map<string, { labels: Set<string>; count: number }>();
  const activityBySession = new Map<string, string>();
  const progressBySession = new Map<string, number>();
  function notePending(sessionId: string, kind: HomeTask["todoKind"]) {
    const entry = pendingBySession.get(sessionId) ?? { labels: new Set<string>(), count: 0 };
    entry.labels.add(kind === "approval" ? "待审批" : kind === "question" ? "待回答" : "待核实");
    entry.count += 1;
    pendingBySession.set(sessionId, entry);
  }
  for (const task of taskItems) {
    const { origin } = task;
    if (origin.kind !== "host" || !owner || origin.hostId !== owner.hostId || origin.expectedBindingId !== owner.bindingId
      || origin.policyRevision !== state.policyRevision || !sessionById.has(origin.sessionId)) continue;
    if (task.bucket === "todo" && origin.pending) notePending(origin.sessionId, task.todoKind);
    if (task.bucket === "paused" || task.bucket === "waiting") activityBySession.set(origin.sessionId, task.state);
    if (task.bucket === "running") {
      activityBySession.set(origin.sessionId, "运行中");
      const percent = taskPercent(task);
      if (percent !== undefined) progressBySession.set(origin.sessionId, percent);
    }
  }
  const recentSessionIds = new Set(search ? undefined : rows?.filter(row => !row.running && !pendingBySession.has(row.sessionId) && !activityBySession.has(row.sessionId))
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
  const selectedMoves = selectedRow && reorderActions.get(selectedRow.sessionId);
  const showingFork = confirmFork && state.canFork;
  useEffect(() => {
    if (sheet === "session" && !selectedRow) setSheet(null);
    if (!state.canFork) setConfirmFork(false);
  }, [sheet, selectedRow, state.canFork]);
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
    if (!current() || !homeVisible.current || drag.isDragging() || AppState.currentState !== "active") return;
    if (canDraft) {
      const target = business.newSessionTarget();
      if (target) {
        business.closeSelection();
        onNewSession(target);
      }
      return;
    }
    // A create-only host has no first-message editor to ask for a workspace.
    if (!workspace && state.workspaces?.length) {
      Keyboard.dismiss();
      setSheet("workspaces");
      return;
    }
    run(async () => {
      if (business.getSnapshot().workspaceId !== state.workspaceId) return { message: "工作区已变化，请核对后再新建", tone: "warn" };
      const sessionId = await business.createSession();
      if (current()) await business.listSessions();
      if (current() && canOpen && visiblePlatformSessions(business.getSnapshot())?.some(row => row.sessionId === sessionId)) {
        await business.openHistory(sessionId);
      }
      return "会话已创建";
    }, "未能确认创建结果。请先刷新会话，核对是否已经创建。");
  }

  function openSession(open: () => Promise<void>, fallback: string) {
    if (inFlight.current || drag.isDragging() || !homeVisible.current || !current() || AppState.currentState !== "active") return;
    Keyboard.dismiss();
    // Selection is synchronous. A row refresh or a previous read must not own the next tap.
    const opening = open();
    const selected = business.getSnapshot().sessionId;
    void opening.catch((error) => {
      if (!selected && current() && homeVisible.current && business.getSnapshot().sessionId === null) setNotice(failureLabel(error, fallback));
    });
  }

  function manage(sessionId: string) {
    if (inFlight.current || drag.isDragging() || !homeVisible.current || !current() || AppState.currentState !== "active") return;
    const row = business.getSnapshot().sessions?.find(session => session.sessionId === sessionId);
    if (!row) return;
    Keyboard.dismiss();
    setMenuId(row.sessionId);
    setRename(row.title ?? "");
    setConfirmFork(false);
    setShowCopyId(false);
    setSheet("session");
  }

  function moveSelected(direction: -1 | 1) {
    if (!selectedRow || !canReorder || !rows || !current() || !homeVisible.current || AppState.currentState !== "active") return;
    if (business.getSnapshot().sessions !== revision || rowRefresh.current) {
      setNotice("列表正在更新，请稍后重新选择会话");
      return;
    }
    const peers = rows.filter(row => canMoveSessionBeside(selectedRow, row));
    const index = peers.findIndex(row => row.sessionId === selectedRow.sessionId);
    const target = index >= 0 && peers[index + direction];
    const move = target && moveSessionInList(rows, selectedRow, target.sessionId);
    if (move) sessionAction(() => business.reorderSession(selectedRow.sessionId, move.beforeSessionId), "顺序已更新");
  }

  const selectedSchedule = selectedScheduleKey && state.schedules
    ? state.schedules.find(item => item.id === selectedScheduleKey.id && item.sessionId === selectedScheduleKey.sessionId)
    : undefined;
  const closeSheet = () => {
    setSheet(null);
    setSelectedScheduleKey(null);
    setConfirmFork(false);
    setShowCopyId(false);
  };
  if (renderCachedSessions && !initialListComplete) return <>
    {renderHeader()}
    {notice ? <View style={{ paddingHorizontal: metrics.space.lg, gap: metrics.space.sm }}>
      <Hint accessibilityLiveRegion="polite">{notice}</Hint>
      <ActionButton label="重试同步" size="sm" style={{ alignSelf: "flex-start" }} disabled={busy} onPress={refresh} />
    </View> : null}
    {renderCachedSessions(notice ? null : <View style={styles.syncStatus}>
      <BusyIndicator size="small" color={colors.textSecondary} /><Text accessibilityLiveRegion="polite" style={muted}>同步中</Text>
    </View>)}
  </>;
  const pendingSessionIds = new Set(pendingBySession.keys());
  const workspaceGroups = groupedMode && rows
    ? buildWorkspaceGroups({ sessions: rows, workspaces: state.workspaces ?? [], pendingSessionIds })
    : [];
  const treeItems = groupedMode ? flattenWorkspaceTree(workspaceGroups, groupOverrides) : [];
  const allGroupsExpanded = groupedMode ? areAllGroupsExpanded(workspaceGroups, groupOverrides) : false;

  function toggleWorkspaceGroup(groupId: string, expanded: boolean) {
    fold();
    setGroupOverrides(prev => ({ ...prev, [groupId]: !expanded }));
  }

  function toggleAllWorkspaceGroups() {
    fold();
    const nextExpanded = !allGroupsExpanded;
    const next: Record<string, boolean> = {};
    for (const group of workspaceGroups) {
      if (group.sessions.length > 0) next[group.id] = nextExpanded;
    }
    setGroupOverrides(next);
  }

  function renderSessionRow(
    row: PlatformBusinessSession,
    options?: {
      treeLine?: { isFirst: boolean; isLast: boolean };
      showWorkspaceBadge?: boolean;
    },
  ) {
    const title = row.title || row.sessionId;
    const archived = isArchivedSession(row);
    const showWorkspace = options?.showWorkspaceBadge ?? (state.workspaceId === null || search);
    const workspaceLabel = showWorkspace && row.workspaceId ? workspaceById.get(row.workspaceId)?.title.trim() || row.workspaceId : undefined;
    const pendingEntry = pendingBySession.get(row.sessionId);
    const pendingLabels = pendingEntry?.labels;
    const pendingCount = pendingEntry?.count ?? 0;
    const hostKey = state.active ? hostTargetKey(state.active.hostId) : null;
    const hostUnread = hostKey ? unread?.[hostKey] : undefined;
    const hostMuted = hostKey ? mutedTargets?.[hostKey]?.muted === true : false;
    const hasRecentUnread = state.recentTurns.some(t => t.sessionId === row.sessionId && t.at > (hostUnread?.lastReadAt ?? 0));
    const showSessionUnread = Boolean(hostUnread && hostUnread.count > 0 && (pendingCount > 0 || hasRecentUnread));
    const recentLabel = recentLabels.get(row.sessionId);
    const recentTone = recentTones.get(row.sessionId) ?? "muted";
    const localCount = outboxCount?.(row.sessionId);
    const waiting = localCount ? `本机待发 · ${localCount}` : undefined;
    const timeLabel = formatRelativeTime(row.updatedAt, recentClock);
    const activity = activityBySession.get(row.sessionId) ?? (row.running ? "运行中" : undefined);
    const percent = progressBySession.get(row.sessionId);
    const boundCrs = forgeEligible ? forgeBindingsBySession?.get(row.sessionId) : undefined;
    const primaryCr = boundCrs && boundCrs.length > 0 ? pickPrimaryForgeBinding(boundCrs) : null;
    const firstCr = primaryCr?.item;
    const firstCrKind: ForgeSemanticKind | null = primaryCr?.status.kind ?? null;
    const isDarkSurface = colors.bg === "#1B1D24";
    const firstCrColor = firstCrKind === "mergeable"
      ? (isDarkSurface ? "#6ED5AD" : "#059669")
      : firstCrKind === "failed"
        ? (isDarkSurface ? "#FF828A" : "#DC2626")
        : firstCrKind === "review"
          ? (isDarkSurface ? "#FFC17A" : "#D97706")
          : firstCrKind === "merged"
            ? (isDarkSurface ? "#C5B6FF" : "#7C3AED")
            : colors.textSecondary;
    const context = [...(pendingLabels ?? []), activity, percent !== undefined && `加权进度 ${percent}%`, waiting, recentLabel, row.pinned && "置顶",
      pendingCount > 0 && `${pendingCount} 项待处理`, showSessionUnread && "有未读消息", showSessionUnread && hostMuted && "已静音",
      archived && "已归档", workspaceLabel, firstCr && `${firstCr.prefix}${firstCr.key.number}`].filter(Boolean).join(" · ");
    const reorder = reorderActions.get(row.sessionId);
    const grip = reorder && (reorder.up || reorder.down)
      ? <HomeSessionGrip row={row} label={title} disabled={busy || refreshing} canMoveUp={reorder.up} canMoveDown={reorder.down} />
      : undefined;
    const stateKind = pendingLabels ? pendingLabels.has("待审批") || pendingLabels.has("待核实") ? "pending" : "question"
      : row.pinned ? "pinned" : activity === "运行中" ? "running" : waiting ? "draft" : archived ? "archived"
      : recentTone === "success" ? "success" : recentTone === "danger" ? "failed" : "idle";
    return <HomeSessionRow title={title} grip={grip} reserveGrip={reserveGrip} context={context} timeLabel={timeLabel} muted={archived}
      stateKind={stateKind}
      treeLine={options?.treeLine}
      disabled={busy || !canOpen || drag.activeId !== null} manageDisabled={busy || drag.activeId !== null} onManage={() => manage(row.sessionId)}
      onPress={() => openSession(() => business.openHistory(row.sessionId), "暂时无法打开会话")}>
      {pendingLabels && [...pendingLabels].map(label => <Text key={label} style={text(fonts.small, {
        color: label === "待回答" ? colors.replyActionInk : colors.v2Amber,
      })}>{label}</Text>)}
      {pendingCount > 1 && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{pendingCount} 项</Text>}
      {showSessionUnread && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: hostMuted ? colors.textTertiary : colors.danger }} />}
      {waiting && <Text style={muted}>{waiting}</Text>}
      {activity === "运行中" ? <View style={styles.running}>
        <DotIcon size={6} color={colors.v2Green} />
        <Text style={text(fonts.small, { color: colors.v2Green })}>运行中</Text>
        {percent !== undefined && <>
          <View style={{ height: 4, width: 44, borderRadius: 2, backgroundColor: colors.v2Mint }}>
            <View style={{ height: 4, width: `${percent}%`, borderRadius: 2, backgroundColor: colors.v2Green }} />
          </View>
          <Text style={text(fonts.small, { color: colors.v2Green })}>{`${percent}%`}</Text>
        </>}
      </View> : activity && <Text style={muted}>{activity}</Text>}
      {recentLabel && <Text style={text(fonts.small, {
        color: recentTone === "success" ? colors.v2Green : recentTone === "danger" ? colors.danger : colors.textSecondary,
      })}>{recentLabel}</Text>}
      {row.pinned && <HomePinnedBadge />}
      {archived && <Text style={muted}>已归档</Text>}
      {workspaceLabel && <Text numberOfLines={1} ellipsizeMode="middle" style={[muted, { maxWidth: "100%" }]}>{workspaceLabel}</Text>}
      {firstCr && firstCrKind && (
        onOpenForgeDetail ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`查看关联变更请求 ${firstCr.shortRepo} ${firstCr.prefix}${firstCr.key.number}，${primaryCr?.status.label ?? ""}`}
            hitSlop={6}
            onPress={(event) => {
              event.stopPropagation?.();
              onOpenForgeDetail(firstCr.key.url);
            }}
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 3.5, opacity: pressed ? 0.65 : 1 })}
          >
            <ForgeStatusPrIcon kind={firstCrKind} size={12.5} color={firstCrColor} />
            <MonoPlatformIcon forge={firstCr.key.forge} size={11} color={firstCrColor} />
            <Text style={text(fonts.micro + 0.5, { mono: true, color: firstCrColor, weight: "600", fontVariant: ["tabular-nums"] })}>
              {`${firstCr.prefix}${firstCr.key.number}`}
            </Text>
            {boundCrs && boundCrs.length > 1 ? (
              <Text style={text(fonts.micro, { color: colors.textTertiary, fontVariant: ["tabular-nums"] })}>
                {`+${boundCrs.length - 1}`}
              </Text>
            ) : null}
          </Pressable>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3.5 }}>
            <ForgeStatusPrIcon kind={firstCrKind} size={12.5} color={firstCrColor} />
            <MonoPlatformIcon forge={firstCr.key.forge} size={11} color={firstCrColor} />
            <Text style={text(fonts.micro + 0.5, { mono: true, color: firstCrColor, weight: "600", fontVariant: ["tabular-nums"] })}>
              {`${firstCr.prefix}${firstCr.key.number}`}
            </Text>
            {boundCrs && boundCrs.length > 1 ? (
              <Text style={text(fonts.micro, { color: colors.textTertiary, fontVariant: ["tabular-nums"] })}>
                {`+${boundCrs.length - 1}`}
              </Text>
            ) : null}
          </View>
        )
      )}
    </HomeSessionRow>;
  }

  const listHeader = <>
    {!search && renderTopSection?.()}
    <HomeSessionHeading title={found ? "搜索结果" : "会话"} count={found ? rows?.length ?? 0 : rows?.length}
      trailing={<View style={styles.sessionActions}>
        {!search && byUpdate && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>最近更新</Text>}
        {!search && visible && <HomeSessionMenu insets={insets} disabled={busy || drag.activeId !== null}
          byUpdate={byUpdate} onSort={value => { fold(); setByUpdate(value); }}
          filter={showArchivedFilterButton({ workspacesAvailable: state.workspaces !== null }) ? state.archivedFilter : null}
          onFilter={option => run(async () => {
            await business.setArchivedFilter(option.mode);
            return `已切换为${option.label}`;
          }, "无法切换筛选")}
          expanded={groupedMode && workspaceGroups.some(group => group.sessions.length > 0) ? allGroupsExpanded : null}
          onToggleGroups={toggleAllWorkspaceGroups}
          onSchedules={caps.includes("schedule/read") ? () => {
            setSheet("schedules");
            run(async () => { await business.loadSchedules(); }, "无法读取定时计划");
          } : null}
          onRefresh={refresh} />}
        {search && <IconAction label="刷新会话" disabled={busy} onPress={refresh}><RefreshIcon size={18} color={colors.textSecondary} /></IconAction>}
        {canCreate && <ScalePressable accessibilityRole="button" accessibilityLabel="新建会话" accessibilityState={{ disabled: busy }}
          disabled={busy} onPress={createSession} containerStyle={styles.createButton} hitSlop={{ top: 4, bottom: 4 }}
          style={({ pressed }) => ({
            minHeight: 44,
            paddingHorizontal: 15,
            borderRadius: metrics.radius.capsule,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            backgroundColor: colors.text,
            opacity: busy ? 0.45 : pressed ? 0.84 : 1,
          })}>
          <PlusIcon size={15} color={colors.invert} />
          <Text style={text(fonts.body, { color: colors.invert, weight: "600" })}>新建</Text>
        </ScalePressable>}
      </View>} />
    {!search && !isDefaultArchivedFilter(state.archivedFilter) && (
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.sm, gap: metrics.space.sm }}>
        <Badge label={archivedFilterLabel(state.archivedFilter)} tone="idle" />
        <Pressable accessibilityRole="button" accessibilityLabel="恢复隐藏已归档" disabled={busy}
          onPress={() => run(async () => { await business.setArchivedFilter("hide"); }, "无法切换筛选")}
          style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: metrics.space.sm, justifyContent: "center", opacity: busy ? 0.45 : pressed ? 0.7 : 1 })}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>恢复默认</Text>
        </Pressable>
      </View>
    )}
  </>;

  const listEmpty = rows === null && !notice && (refreshing || !initialListComplete)
    ? <HomeLoading label="正在读取会话…" />
    : <HomeEmpty title={found ? "没有匹配的会话" : rows === null ? "暂无可显示的会话"
        : state.archivedFilter === "only" ? "没有已归档的会话" : "这个工作区还没有可见会话"}>
        {found ? <Hint>试试更短的关键词。</Hint> : canCreate && state.archivedFilter !== "only" ? <Hint>点「新建」开始一次对话。</Hint> : null}
      </HomeEmpty>;

  const listFooter = found?.nextCursor
    ? <ActionButton label="更多搜索结果" disabled={busy || found.query !== query.trim()} onPress={() => searchSessions(true)}
        style={{ alignSelf: "center", marginTop: metrics.space.lg }} />
    : undefined;

  const listRefreshControl = <RefreshControl enabled={drag.activeId === null && sheet === null} refreshing={refreshing && rows !== null} onRefresh={refresh} colors={[colors.text]} tintColor={colors.text} />;

  return <>
    {renderHeader(caps.includes("session/search") ? () => {
      if (search) searchField.current?.focus();
      else setSearch(true);
    } : undefined)}
    {state.workspaces && <HomeWorkspacePicker title={workspaceTitle} detail={workspaceCount} disabled={busy || drag.activeId !== null}
      onPress={() => { Keyboard.dismiss(); setSheet("workspaces"); }} />}
    {search && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, padding: metrics.space.lg }}>
      <TextInput ref={searchField} autoFocus={!restoringSearch.current} accessibilityLabel="搜索会话" placeholder="搜索会话" placeholderTextColor={colors.textTertiary}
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
    {(notice || (busy && !refreshing && !drag.saving)) && sheet === null ? <Text accessibilityLiveRegion="polite" style={[muted, { paddingHorizontal: metrics.space.xl }]}>{notice || "操作提交中…"}</Text> : null}
    {groupedMode ? (
      <FlatList<WorkspaceTreeItem<PlatformBusinessSession>>
        ref={reading.attach}
        CellRendererComponent={reading.TreeCell}
        onScroll={event => reading.scroll(event.nativeEvent.contentOffset.y)}
        onScrollBeginDrag={reading.cancel}
        onContentSizeChange={reading.restore}
        scrollEventThrottle={16}
        maintainVisibleContentPosition={{ minIndexForVisible: 1, autoscrollToTopThreshold: 1 }}
        data={treeItems}
        extraData={[pendingBySession, activityBySession, recentClock, recentLabels, state.archivedFilter, busy, canOpen, groupOverrides, unread, mutedTargets, forgeBindingsBySession, forgeEligible]}
        keyExtractor={(item) => item.key}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: metrics.space.xxl + insets.bottom }}
        refreshControl={listRefreshControl}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        renderItem={({ item }) => {
          if (item.kind === "group") {
            const { group, expanded } = item;
            return (
              <HomeWorkspaceGroupHeader
                title={group.title}
                count={group.sessionCount}
                kind={group.kind}
                expanded={expanded}
                expandable={group.sessions.length > 0}
                pendingCount={group.pendingCount}
                runningCount={group.runningCount}
                disabled={busy}
                onToggle={() => toggleWorkspaceGroup(group.id, expanded)}
                onFocus={group.workspaceId !== null && workspaceById.has(group.workspaceId) ? () => selectWorkspace(group.workspaceId) : undefined}
              />
            );
          }
          return renderSessionRow(item.session, {
            treeLine: { isFirst: item.isFirst, isLast: item.isLast },
            showWorkspaceBadge: item.groupId === "__pinned__",
          });
        }}
      />
    ) : (
      <HomeSessionDragContext.Provider value={drag}>
      <FlatList<PlatformBusinessSession>
        data={drag.rows}
        ref={reading.attach}
        CellRendererComponent={reading.SessionCell}
        onScrollBeginDrag={reading.cancel}
        onContentSizeChange={reading.restore}
        maintainVisibleContentPosition={{ minIndexForVisible: 1, autoscrollToTopThreshold: 1 }}
        scrollEnabled={!drag.activeId}
        removeClippedSubviews={false}
        onLayout={event => drag.onViewport(event.nativeEvent.layout.height)}
        onScroll={event => { drag.onScroll(event.nativeEvent.contentOffset.y); reading.scroll(event.nativeEvent.contentOffset.y); }}
        scrollEventThrottle={16}
        extraData={[pendingBySession, activityBySession, recentClock, recentLabels, state.archivedFilter, busy, canReorder, canOpen, unread, mutedTargets, forgeBindingsBySession, forgeEligible]}
        keyExtractor={(row) => row.sessionId}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: metrics.space.xxl + insets.bottom }}
        refreshControl={listRefreshControl}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        renderItem={({ item: row }) => renderSessionRow(row)}
      />
      </HomeSessionDragContext.Provider>
    )}
    <WorkspaceManagementSheet visible={visible && current() && sheet === "workspaces" && state.workspaces !== null}
      business={business} state={state} computerTitle={computerTitle} recentHosts={recentHosts}
      onSelectRecent={onSelectRecentWorkspace} onPickComputer={onPickComputer} onRefreshTasks={onRefreshTasks}
      bottomInset={insets.bottom} onClose={closeSheet} onSelect={selectWorkspace} />
    <CodexSheet visible={visible && sheet === "session" && selectedRow !== undefined}
      title={showingFork ? "分叉会话" : "管理会话"} subtitle={selectedRow?.title}
      bottomInset={insets.bottom} onBack={showingFork ? () => setConfirmFork(false) : undefined} onClose={closeSheet} avoidKeyboard>
      {selectedRow && (showingFork ? <View style={styles.forkConfirm}>
        <Hint>{state.mode === "shared" ? "分叉会新建一个私有会话并复制源会话历史。即使以后失去源会话的访问权限，复制的历史仍会保留。"
          : "分叉会新建一个会话，并复制源会话历史。"}</Hint>
        <View style={styles.forkActions}>
          <ActionButton label="取消" size="sm" disabled={busy} onPress={() => setConfirmFork(false)} />
          <ActionButton label="确认分叉" size="sm" variant="primary" disabled={busy} onPress={() => forkSession(selectedRow.sessionId)} />
        </View>
      </View> : <>
        {caps.includes("session/rename") && <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm, marginBottom: metrics.space.sm }}>
          <TextInput accessibilityLabel="会话标题" placeholder="会话标题" placeholderTextColor={colors.textTertiary} editable={!busy} maxLength={200}
            value={rename} onChangeText={setRename} style={[field, { minHeight: 44 }]} />
          <ActionButton label="重命名" disabled={busy || !rename.trim()} onPress={() => sessionAction(() => business.renameSession(selectedRow.sessionId, rename), "标题已更新")} />
        </View>}
        {selectedRow.pinned && caps.includes("session/unpin") && <SheetRow icon={<PinIcon />} title="取消置顶"
          onPress={() => sessionAction(() => business.unpinSession(selectedRow.sessionId), "已取消置顶")} />}
        {!selectedRow.pinned && !selectedRow.archived && caps.includes("session/pin") && <SheetRow icon={<PinIcon />} title="置顶"
          onPress={() => sessionAction(() => business.pinSession(selectedRow.sessionId), "已置顶")} />}
        {selectedMoves && (selectedMoves.up || selectedMoves.down) && <>
          <SheetRow icon={<ArrowUpIcon color={colors.textSecondary} />} title="向上移动" disabled={busy || !selectedMoves.up} onPress={() => moveSelected(-1)} />
          <SheetRow icon={<ArrowUpIcon color={colors.textSecondary} style={{ transform: [{ rotate: "180deg" }] }} />} title="向下移动" disabled={busy || !selectedMoves.down} onPress={() => moveSelected(1)} />
        </>}
        {state.canFork && <SheetRow icon={<ForkIcon />} title="分叉会话" onPress={() => { if (!busy) setConfirmFork(true); }} />}
        <SheetRow icon={<CopyIcon />} title="复制 Session ID" onPress={() => copySessionId(selectedRow.sessionId)} />
        {showCopyId && <Text selectable style={[muted, { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm }]}>{selectedRow.sessionId}</Text>}
        {selectedRow.archived && caps.includes("session/unarchive") && <SheetRow icon={<ArchiveIcon />} title="取消归档"
          onPress={() => sessionAction(() => business.unarchiveSession(selectedRow.sessionId), "已取消归档")} />}
        {!selectedRow.archived && caps.includes("session/archive") && <SheetRow icon={<ArchiveIcon />} title="归档"
          onPress={() => sessionAction(() => business.archiveSession(selectedRow.sessionId), "已归档")} />}
      </>)}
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
                    return outcome === "unknown" ? { message: "运行结果未知，请勿重复提交", tone: "warn" } : { message: "已请求运行一次", tone: "info" };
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

  function forkSession(sessionId: string) {
    run(async () => {
      setConfirmFork(false);
      const id = await business.forkSession(sessionId, "list");
      if (!current()) return;
      closeSheet();
      try {
        if (business.getSnapshot().archivedFilter === "only") await business.setArchivedFilter("hide");
        else await business.listSessions();
        if (current() && homeVisible.current && AppState.currentState === "active" && canOpen
          && business.getSnapshot().sessions?.some(row => row.sessionId === id)) await business.openHistory(id);
      } catch {
        return { message: "会话已分叉，列表或历史暂时无法读取", tone: "warn" };
      }
    }, "未能确认分叉结果，请刷新会话后核对");
  }

  function copySessionId(sessionId: string) {
    run(async () => {
      if (!business.getSnapshot().sessions?.some(row => row.sessionId === sessionId)) return;
      const result = await copyOrShareText(sessionId, { clipboard });
      if (!current()) return;
      if (result === "copied") {
        closeSheet();
        return "已复制 Session ID";
      }
      setShowCopyId(true);
      setNotice("暂时无法复制，可长按选择 Session ID");
    });
  }

  function sessionAction(action: () => Promise<void>, message: string) {
    run(async () => {
      await action();
      if (current()) {
        if (homeVisible.current) haptic("success");
        closeSheet();
      }
      return message;
    }, "未能确认会话操作结果");
  }
}

// Large text and refreshed task headers can move an anchor during a cross-host round trip.
function useListReading(saved?: WorkbenchListReader) {
  type Cell<T> = ComponentProps<NonNullable<FlatListProps<T>["CellRendererComponent"]>>;
  type Tree = WorkspaceTreeItem<PlatformBusinessSession>;
  const [reader] = useState(() => {
    const frames = new Map<string, { y: number; height: number }>();
    let list: Pick<FlatList, "scrollToOffset"> | null = null;
    let restoring = saved;
    let fallbackUsed = false;
    function useMeasure(key: string) {
      useEffect(() => () => { frames.delete(key); }, [key]);
      return (frame: { y: number; height: number }) => {
        frames.set(key, frame);
        if (restoring?.anchor?.key === key) result.restore();
      };
    }
    const result = {
      entry: undefined as WorkbenchListReader | undefined,
      offset: saved?.offset ?? 0,
      anchor: saved?.anchor,
      attach(value: typeof list) { list = value; },
      cancel() { restoring = undefined; },
      restore() {
        if (!restoring || !result.entry || !list) return;
        if (restoring.workspaceId !== result.entry.workspaceId) { restoring = undefined; return; }
        const { anchor, offset } = restoring;
        const frame = anchor && frames.get(anchor.key);
        // A missing row may be virtualized or revoked. Seek once, then wait for its own layout.
        if (!frame && fallbackUsed) return;
        fallbackUsed = true;
        const y = frame && anchor ? frame.y + anchor.delta : offset;
        if (!anchor || frame) restoring = undefined;
        if (y > 0) list.scrollToOffset({ offset: y, animated: false });
      },
      scroll(offset: number) {
        if (!result.entry || restoring) return;
        result.entry.offset = result.offset = Math.max(0, offset);
        let anchor: WorkbenchListReader["anchor"];
        for (const [key, frame] of frames) {
          if (frame.y <= offset && offset < frame.y + frame.height) { anchor = { key, delta: offset - frame.y }; break; }
        }
        result.entry.anchor = result.anchor = anchor;
      },
      SessionCell(props: Cell<PlatformBusinessSession>) {
        const record = useMeasure(props.item.sessionId);
        return <HomeSessionCell {...props} onLayout={event => { record(event.nativeEvent.layout); props.onLayout?.(event); }} />;
      },
      TreeCell({ item, onLayout, children, style, onFocusCapture }: Cell<Tree>) {
        const record = useMeasure(item.key);
        return <View style={style} onFocusCapture={onFocusCapture}
          onLayout={event => { record(event.nativeEvent.layout); onLayout?.(event); }}>{children}</View>;
      },
    };
    return result;
  });
  return reader;
}

const scheduledAtFormat = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function formatScheduledAt(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? scheduledAtFormat.format(date) : value;
}

function IconAction({ label, children, onPress, disabled = false }: {
  label: string;
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center",
      backgroundColor: pressed ? colors.bgRow : "transparent", opacity: disabled ? 0.45 : 1 })}>
    {children}
  </Pressable>;
}

const styles = StyleSheet.create({
  running: { flexDirection: "row", alignItems: "center", gap: 6 },
  forkConfirm: { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm, gap: metrics.space.lg },
  forkActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: metrics.space.sm },
  sessionActions: { maxWidth: "100%", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 },
  createButton: { minHeight: 44, justifyContent: "center", marginLeft: metrics.space.xs },
  syncStatus: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs },
});

function failureLabel(error: unknown, fallback: string): string {
  return scheduleFailureLabel(error, fallback);
}
