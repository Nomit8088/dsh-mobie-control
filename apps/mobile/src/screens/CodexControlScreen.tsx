/**
 * CodexControlScreen: the home surface of the remote-control app.
 *
 * Layout follows the ChatGPT mobile app (see docs/app/ui-style.md):
 * app bar (menu / "Codex" + chevron / search), the horizontal device-chip rail,
 * a plain hairline-separated list, and the floating composer capsule.
 *
 * This is a *control* surface, not a chat surface: it shows connection state,
 * pending approvals/questions, and the sessions that can be controlled.
 *
 * Session organisation (docs/archive/handoff/2026-10-21-session-organization.md §4):
 * the top bar carries the chip rail *only*; workspace switching lives on each
 * group's title row, the section header carries the archive filter, and every
 * card has a grip that opens the action sheet on tap and reorders on hold.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native";

import type { ArchivedFilter, SessionSummary } from "@dsh-mobile/protocol";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import {
  formatRelativeTime,
  isPendingRespondable,
  phaseLabel,
  sessionTitle,
  sortPendingCards,
} from "../store/logic.ts";
import { useNow } from "../ui/hooks/useNow.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { avatarStateFor } from "../ui/brand/avatar-state.ts";
import { BrandLockup } from "../ui/brand/BrandLockup.tsx";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { CodexAppBar, CodexChipRail, CodexSearchBar, type DeviceChip } from "../ui/codex/AppBar.tsx";
import { AttachmentDock, AttachmentTray } from "../ui/codex/AttachmentDock.tsx";
import { sendNewThreadCommand } from "../ui/codex/control-actions.ts";
import { DshSessionConfig } from "../ui/codex/DshControlPanel.tsx";
import { DshSelectionSheet } from "../ui/codex/DshControls.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { useAttachmentDraft } from "../ui/codex/useAttachmentDraft.ts";
import {
  ArchiveIcon,
  ChevronRightIcon,
  GearIcon,
  InfoIcon,
  LaptopIcon,
  MailIcon,
  PlusIcon,
  PowerIcon,
  RefreshIcon,
  StopIcon,
} from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, Hint, SectionHeader, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, DrawerSectionLabel, SheetRow } from "../ui/codex/Sheet.tsx";
import {
  SessionGroupHeader,
  groupWorkspaceOptions,
  type GroupWorkspaceOption,
} from "../ui/codex/SessionGroupHeader.tsx";
import { WorkspaceActivityBadges, WorkspaceStrip } from "../ui/codex/WorkspaceRail.tsx";
import { SessionRow, type SessionDragSession } from "../ui/codex/SessionRow.tsx";
import {
  ArchivedFilterSheet,
  ArchiveRunningConfirmSheet,
  RenameSessionSheet,
  SessionActionSheet,
} from "../ui/codex/SessionSheets.tsx";
import {
  applyArchivedFilter,
  applyArchivedSet,
  archivedFilterLabel,
  canArchiveSession,
  canPinSession,
  canReorderGroup,
  dropBeforeSessionId,
  sessionDropTarget,
  showArchivedFilterButton,
} from "../ui/codex/session-organization.ts";
import { COMPOSER_CLEARANCE, metrics, useCodexColors } from "../ui/codex/tokens.ts";
import {
  buildDeviceChips,
  composerPlaceholder,
  emptySessionCopy,
  sessionCountLabel,
  filterSessions,
  connectionHoldAction,
  hostConnectionCard,
  runningSummary,
  shortDir,
  workspaceActivityBadges,
} from "../ui/codex/view-model.ts";
import {
  UNGROUPED_KEY,
  filterSessionsByWorkspace,
  groupSessionsByWorkspace,
  groupStartsCollapsed,
  resolveCurrentWorkspace,
  workspaceActivity,
  workspaceRailOptions,
} from "../store/workspaces.ts";
import { APP_VERSION_FALLBACK } from "../version.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;
const BOTTOM_INSET = 12;

/** Rough row pitch for the drag preview; the real value comes from `onLayout`. */
const ROW_STEP_FALLBACK = 76;

interface ActiveListDrag extends SessionDragSession {
  scopeKey: string;
  groupKey: string;
  orderedIds: string[];
  heights: number[];
  startOffset: number;
  pointerDelta: number;
  pageY?: number;
}
interface PendingSessionOrder { scopeKey: string; groupKey: string; orderedIds: string[] }

export function CodexControlScreen() {
  const now = useNow(15_000);
  const store = useAppStoreApi();
  const colors = useCodexColors();

  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const sessions = useAppStore((state) => state.sessions);
  const sessionsLoading = useAppStore((state) => state.sessionsLoading);
  const sessionsError = useAppStore((state) => state.sessionsError);
  const workspaces = useAppStore((state) => state.workspaces);
  const workspacesLoading = useAppStore((state) => state.workspacesLoading);
  const workspacesError = useAppStore((state) => state.workspacesError);
  const workspaceFilter = useAppStore((state) => state.workspaceFilter);
  const createWorkspaceId = useAppStore((state) => state.createWorkspaceId);
  const archivedFilter = useAppStore((state) => state.archivedFilter);
  const archiveCapability = useAppStore((state) => state.archiveCapability);
  const pinCapability = useAppStore((state) => state.pinCapability);
  const reorderCapability = useAppStore((state) => state.reorderCapability);
  const pendingLoading = useAppStore((state) => state.pendingLoading);
  const sessionsLoadingMore = useAppStore((state) => state.sessionsLoadingMore);
  const sessionsHasMore = useAppStore((state) => state.sessionsHasMore);
  const sessionsTotal = useAppStore((state) => state.sessionsTotal);
  const pending = useAppStore((state) => state.pending);
  const creatingSession = useAppStore((state) => state.creatingSession);
  const sending = useAppStore((state) => state.sending);
  const appVersion = useAppStore((state) => state.appVersion);

  const selectHost = useAppStore((state) => state.selectHost);
  const refreshSessions = useAppStore((state) => state.refreshSessions);
  const loadMoreSessions = useAppStore((state) => state.loadMoreSessions);
  const searchSessions = useAppStore((state) => state.searchSessions);
  const refreshPending = useAppStore((state) => state.refreshPending);
  const refreshHosts = useAppStore((state) => state.refreshHosts);
  const refreshWorkspaces = useAppStore((state) => state.refreshWorkspaces);
  const connectCurrentHost = useAppStore((state) => state.connectCurrentHost);
  const createSession = useAppStore((state) => state.createSession);
  const openSession = useAppStore((state) => state.openSession);
  const sendChatMessage = useAppStore((state) => state.sendChatMessage);
  const respondApproval = useAppStore((state) => state.respondApproval);
  const respondQuestion = useAppStore((state) => state.respondQuestion);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);
  const navigate = useAppStore((state) => state.navigate);
  const platformAccount = useAppStore((state) => state.deps.platformAccount);
  const showToast = useAppStore((state) => state.showToast);
  const disconnect = useAppStore((state) => state.disconnect);
  const stopCurrentSession = useAppStore((state) => state.stopCurrentSession);
  const activeSessionId = useAppStore((state) => state.activeSessionId);
  const renameSession = useAppStore((state) => state.renameSession);
  const selectWorkspace = useAppStore((state) => state.selectWorkspace);
  const setArchivedFilter = useAppStore((state) => state.setArchivedFilter);
  const archiveSession = useAppStore((state) => state.archiveSession);
  const unarchiveSession = useAppStore((state) => state.unarchiveSession);
  const pinSession = useAppStore((state) => state.pinSession);
  const unpinSession = useAppStore((state) => state.unpinSession);
  const reorderSession = useAppStore((state) => state.reorderSession);
  const forkSession = useAppStore((state) => state.forkSession);

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** Debounced host-side search term; the store owns the authoritative one. */
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [micOpen, setMicOpen] = useState(false);
  const [command, setCommand] = useState("");
  const [composerHeight, setComposerHeight] = useState(COMPOSER_CLEARANCE);
  const [filterOpen, setFilterOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [archiveConfirmTarget, setArchiveConfirmTarget] = useState<SessionSummary | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  /**
   * Optimistic pin state per session. `session.pinned` only arrives with a list
   * refresh; the sheet and the badge update immediately from here and the
   * server's value wins as soon as the refresh lands.
   */
  const [pinOverrides, setPinOverrides] = useState<Record<string, boolean>>({});
  const [dragSession, setDragSession] = useState<SessionDragSession | null>(null);
  const dragY = useRef(new Animated.Value(0)).current;
  const scrollOffset = useRef(0);
  const scrollView = useRef<ScrollViewInstance | null>(null);
  const activeDrag = useRef<ActiveListDrag | null>(null);
  const rowHeights = useRef(new Map<string, number>());
  const autoScroll = useRef<ReturnType<typeof setInterval> | null>(null);
  const viewport = useRef({ top: 0, height: 0, contentHeight: 0 });
  const pendingSave = useRef<object | null>(null);
  const [pendingOrder, setPendingOrder] = useState<PendingSessionOrder | null>(null);
  const bindingId = hosts.find((row) => row.binding.hostId === currentHostId)?.binding.bindingId;
  function currentListScope(): string {
    const state = store.getState();
    return JSON.stringify([state.currentHostId, state.hosts.find((row) => row.binding.hostId === state.currentHostId)?.binding.bindingId,
      state.phase.kind, state.phase.kind === "ready" ? state.phase.generation : null,
      state.createWorkspaceId, state.workspaceFilter, state.archivedFilter, state.workspaces?.pinnedSessionIds, query]);
  }
  const listScope = currentListScope();
  const liveScope = useRef(listScope);
  liveScope.current = listScope;

  const attachmentCapability = useAppStore((state) => state.attachmentCapability);
  const attachmentLimits = useAppStore((state) => state.attachmentLimits);
  const attachmentUploads = useAppStore((state) => state.attachmentUploads);
  const draft = useAttachmentDraft({
    capability: attachmentCapability,
    limits: attachmentLimits,
    maxCount: attachmentLimits.maxCount,
    uploads: attachmentUploads,
    onError: (message) => showToast(message, "warn"),
  });
  // Staged attachment ids are host-scoped (protocol §5.10): switching computers
  // must never carry a draft (and its uploadId) to the new host.
  useEffect(() => {
    draft.clear();
    draft.close();
  }, [currentHostId]);

  // Nothing organisational outlives the host it described.
  useEffect(() => {
    setPinOverrides({});
    setCollapsedGroups({});
    setDragSession(null);
    setMenuSessionId(null);
    setRenameTarget(null);
    setArchiveConfirmTarget(null);
    setFilterOpen(false);
    setSwitcherOpen(false);
  }, [currentHostId]);

  const activeHost = hosts.find((row) => row.binding.hostId === currentHostId);
  const visibleHosts = useMemo(() => hosts.filter((row) => row.binding.hidden !== true), [hosts]);
  const online = activeHost !== undefined && !activeHost.revoked && phase.kind === "ready";
  const connectionCard = activeHost === undefined ? null : hostConnectionCard(phase, {
    hostName: activeHost.binding.hostName,
    revoked: activeHost.revoked,
    revokedReason: activeHost.revokedReason,
  });
  const connectionHold = activeHost === undefined ? null : connectionHoldAction(phase, activeHost.revoked);

  const chips: DeviceChip[] = useMemo(
    () =>
      buildDeviceChips(
        visibleHosts.map((row) => ({
          hostId: row.binding.hostId,
          hostName: row.binding.hostName,
          revoked: row.revoked,
          online: row.online,
        })),
        { currentHostId, phase },
      ),
    [visibleHosts, currentHostId, phase],
  );

  const cards = useMemo(() => sortPendingCards(Object.values(pending)), [pending]);
  const actionable = useMemo(
    () => cards.filter((card) => card.status === "pending" || card.status === "submitting" || isPendingRespondable(card)),
    [cards],
  );

  // The search is authoritative on the host (protocol §5.8.5): a local filter
  // would only ever see the loaded page, so a match on page 3 would be
  // invisible. The debounce keeps typing responsive without a request per
  // keystroke, and the local pass still narrows what the host returned.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (debouncedQuery === query.trim()) return;
      setDebouncedQuery(query.trim());
      void searchSessions(query.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [query, debouncedQuery, searchSessions]);

  const searchedSessions = useMemo(() => filterSessions(sessions, debouncedQuery), [sessions, debouncedQuery]);
  /**
   * Re-apply the archived-row visibility the store requested. The bridge already
   * filters (§5.8.2), so on a healthy read this removes nothing; it exists for
   * the case that produced the reported symptom — a failed refresh leaves the
   * previous mode's rows on screen, archived ones included, and the filter looks
   * broken. The host's own archived set (workspace/list) outranks the per-row
   * flag, so a row the host archived stops being an ordinary session even when
   * its own flag is stale.
   */
  const archivedSessions = useMemo(
    () => applyArchivedSet(searchedSessions, archivedFilter, workspaces?.archivedSessionIds),
    [searchedSessions, archivedFilter, workspaces],
  );
  const visibleSessions = useMemo(
    () => filterSessionsByWorkspace(archivedSessions, workspaceFilter, workspaces),
    [archivedSessions, workspaceFilter, workspaces],
  );
  const displayedSessions = useMemo(() => {
    if (pendingOrder === null || pendingOrder.scopeKey !== listScope) return visibleSessions;
    const rank = new Map(pendingOrder.orderedIds.map((id, index) => [id, index]));
    const group = visibleSessions.filter((item) => rank.has(item.sessionId)).sort((a, b) => rank.get(a.sessionId)! - rank.get(b.sessionId)!);
    let index = 0;
    return visibleSessions.map((item) => rank.has(item.sessionId) ? group[index++]! : item);
  }, [visibleSessions, pendingOrder, listScope]);
  const groups = useMemo(() => groupSessionsByWorkspace(displayedSessions, workspaces), [displayedSessions, workspaces]);
  const grouped = workspaces !== null && workspaces.items.length > 0;
  const searching = query.trim().length > 0;
  const currentWorkspaceKey = resolveCurrentWorkspace(createWorkspaceId, workspaces);
  const reorderable = online && !sessionsLoading && !sessionsLoadingMore && pendingOrder === null && canReorderGroup({ reorderCapability, searching });
  useEffect(() => {
    stopDrag();
    pendingSave.current = null;
    setPendingOrder(null);
  }, [listScope, bindingId]);
  useEffect(() => () => {
    if (autoScroll.current !== null) clearInterval(autoScroll.current);
    autoScroll.current = null;
    activeDrag.current = null;
    pendingSave.current = null;
  }, []);

  const menuSession = useMemo(
    () => sessions.find((session) => session.sessionId === menuSessionId) ?? null,
    [sessions, menuSessionId],
  );
  const pinnedIds = workspaces?.pinnedSessionIds;
  function isPinned(session: SessionSummary): boolean {
    const override = pinOverrides[session.sessionId];
    if (override !== undefined) return override;
    if (pinnedIds !== undefined) return pinnedIds.includes(session.sessionId);
    return session.pinned === true;
  }

  const switcherOptions: GroupWorkspaceOption[] = useMemo(() => {
    const hasUngrouped = sessions.some(
      (session) => !(workspaces?.items ?? []).some((workspace) => workspace.workspaceId === session.workspaceId),
    );
    return groupWorkspaceOptions(workspaces, currentWorkspaceKey, hasUngrouped);
  }, [workspaces, currentWorkspaceKey, sessions]);

  const railOptions = useMemo(
    () => workspaceRailOptions(workspaces, currentWorkspaceKey),
    [workspaces, currentWorkspaceKey],
  );

  /**
   * What each workspace is doing, for the strip and the picker.
   *
   * `actionable` is the same card set the 待处理 section renders, so the counts
   * on a workspace row can never contradict the approvals actually listed. The
   * running half comes from the host (`workspace/list.runningCount`), because the
   * loaded `sessions` page only ever describes the current workspace.
   */
  const activity = useMemo(
    () => workspaceActivity(sessions, actionable, workspaces, currentWorkspaceKey),
    [sessions, actionable, workspaces, currentWorkspaceKey],
  );

  function isGroupCollapsed(key: string, memberCount: number): boolean {
    const explicit = collapsedGroups[key];
    if (explicit !== undefined) return explicit;
    return groupStartsCollapsed({ key, title: "", sessions: new Array(memberCount) }, 30);
  }

  function toggleGroup(key: string, memberCount: number): void {
    const current = isGroupCollapsed(key, memberCount);
    setCollapsedGroups((previous) => ({ ...previous, [key]: !current }));
  }

  async function refreshAll(): Promise<void> {
    await Promise.all([refreshHosts(), refreshSessions(), refreshPending()]);
  }

  /** Home and drawer chips only select or reconnect; details live in computer management. */
  async function pickScope(next: DeviceChip): Promise<void> {
    if (next.id !== currentHostId) {
      setCommand("");
      await selectHost(next.id);
    } else if (!online && phase.kind !== "connecting" && phase.kind !== "handshaking") await connectCurrentHost();
  }

  function switchWorkspace(key: string | undefined): void {
    selectWorkspace(key);
    setSwitcherOpen(false);
    // The rows on screen belong to the PREVIOUS scope, so without this the list
    // filtered to the new workspace renders empty until something else happens
    // to refresh. `refreshSessions` paints the cached page for the new scope
    // synchronously when one exists, so the common case has no visible loading
    // gap at all; the re-read behind it keeps the page correct.
    void refreshSessions();
    if (key === UNGROUPED_KEY) showToast("已切换到「未分组」会话", "info");
  }

  // ── Drag to reorder: freeze the source list, never drag across pins/groups. ──
  function stopDrag(): void {
    if (autoScroll.current !== null) clearInterval(autoScroll.current);
    autoScroll.current = null;
    activeDrag.current = null;
    setDragSession(null);
    dragY.setValue(0);
  }
  function dragTarget(deltaY: number): number {
    const held = activeDrag.current;
    return held === null ? 0 : sessionDropTarget(held.heights, held.anchorIndex, deltaY + scrollOffset.current - held.startOffset);
  }
  function paintDrag(held: ActiveListDrag): void {
    held.deltaY = held.pointerDelta + scrollOffset.current - held.startOffset;
    held.targetIndex = sessionDropTarget(held.heights, held.anchorIndex, held.deltaY);
    dragY.setValue(held.deltaY);
    setDragSession({ ...held });
  }
  function handleDragStart(sessionId: string, anchorIndex: number, rowStep: number, pageY?: number): void {
    if (!reorderable || pendingSave.current !== null || currentListScope() !== listScope) return;
    const group = groups.find((item) => item.sessions.some((row) => row.sessionId === sessionId));
    const members = group?.sessions.filter((item) => !isPinned(item)) ?? [];
    if (group === undefined || members[anchorIndex]?.sessionId !== sessionId || members.length < 2) return;
    const heights = members.map((item) => rowHeights.current.get(item.sessionId) ?? ROW_STEP_FALLBACK);
    const held: ActiveListDrag = { sessionId, anchorIndex, targetIndex: anchorIndex,
      rowStep: heights[anchorIndex] ?? rowStep, deltaY: 0, pointerDelta: 0, pageY,
      groupKey: group.key, scopeKey: listScope, orderedIds: members.map((item) => item.sessionId), heights, startOffset: scrollOffset.current };
    activeDrag.current = held;
    paintDrag(held);
    scrollView.current?.measureInWindow((_x, y, _width, height) => {
      if (activeDrag.current === held) viewport.current = { ...viewport.current, top: y, height };
    });
    autoScroll.current = setInterval(() => {
      if (activeDrag.current !== held || currentListScope() !== held.scopeKey) { stopDrag(); return; }
      if (held.pageY === undefined || viewport.current.height <= 0) return;
      const { top, height, contentHeight } = viewport.current;
      const bottom = top + height - composerHeight;
      const distance = held.pageY < top + 56 ? held.pageY - top - 56 : held.pageY > bottom - 56 ? held.pageY - bottom + 56 : 0;
      if (distance === 0) return;
      const step = Math.sign(distance) * Math.min(18, Math.max(4, Math.abs(distance) / 4));
      const next = Math.max(0, Math.min(Math.max(0, contentHeight - height), scrollOffset.current + step));
      if (next === scrollOffset.current) return;
      scrollOffset.current = next;
      scrollView.current?.scrollTo({ y: next, animated: false });
      paintDrag(held);
    }, 32);
  }
  function handleDragMove(deltaY: number, _targetIndex: number, pageY?: number): void {
    const held = activeDrag.current;
    if (held === null) return;
    if (currentListScope() !== held.scopeKey) { stopDrag(); return; }
    held.pointerDelta = deltaY;
    held.pageY = pageY;
    paintDrag(held);
  }
  async function saveDrop(held: ActiveListDrag, targetIndex: number): Promise<void> {
    const token = {};
    pendingSave.current = token;
    const current = (): boolean => pendingSave.current === token && liveScope.current === held.scopeKey && currentListScope() === held.scopeKey;
    const ordered = [...held.orderedIds];
    ordered.splice(held.anchorIndex, 1);
    ordered.splice(targetIndex, 0, held.sessionId);
    setPendingOrder({ scopeKey: held.scopeKey, groupKey: held.groupKey, orderedIds: ordered });
    try {
      let beforeId = dropBeforeSessionId(held.orderedIds, held.sessionId, targetIndex);
      // A loaded page's tail is not the whole workspace's tail. Read the next
      // same-group row as an insertion anchor instead of sending undefined.
      while (beforeId === undefined && store.getState().sessionsHasMore) {
        const previous = store.getState().sessions.length;
        await loadMoreSessions();
        if (!current()) return;
        const state = store.getState();
        const group = groupSessionsByWorkspace(state.sessions, state.workspaces).find((item) => item.key === held.groupKey);
        beforeId = group?.sessions.find((item) => !isPinned(item) && !held.orderedIds.includes(item.sessionId))?.sessionId;
        if (beforeId === undefined && state.sessions.length <= previous) throw new Error("未能加载后续会话，顺序未保存，请重试");
      }
      if (!current()) return;
      const state = store.getState();
      const source = groupSessionsByWorkspace(state.sessions, state.workspaces).find((item) => item.key === held.groupKey);
      const stillOrdered = source?.sessions.filter((item) => held.orderedIds.includes(item.sessionId)).map((item) => item.sessionId) ?? [];
      if (JSON.stringify(stillOrdered) !== JSON.stringify(held.orderedIds)) throw new Error("会话列表已变化，请重新拖动排序");
      await reorderSession(held.sessionId, beforeId);
    } catch (error) {
      if (current()) showToast(error instanceof Error ? error.message : "排序保存失败，请重试", "error");
    } finally {
      if (pendingSave.current === token) { pendingSave.current = null; setPendingOrder(null); }
    }
  }
  function handleDragEnd(targetIndex: number, anchorIndex: number): void {
    const held = activeDrag.current;
    stopDrag();
    if (held === null || targetIndex === anchorIndex || currentListScope() !== held.scopeKey) return;
    void saveDrop(held, targetIndex);
  }
  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void {
    scrollOffset.current = event.nativeEvent.contentOffset.y;
    viewport.current.contentHeight = event.nativeEvent.contentSize.height;
    viewport.current.height = event.nativeEvent.layoutMeasurement.height;
    const held = activeDrag.current;
    if (held !== null) paintDrag(held);
  }

  async function runCommand(): Promise<void> {
    const result = await sendNewThreadCommand(command, {
      getState: () => {
        const state = store.getState();
        return { ...state, routeName: state.routes.at(-1)?.name ?? "hosts" };
      },
      createSession,
      sendChatMessage,
    }, draft.effectiveAttachments);
    if (result === "sent") {
      setCommand("");
      draft.clear();
      draft.close();
      showToast("指令已投递到电脑", "success");
    } else if (result === "offline") {
      showToast("电脑未连接，无法发送指令", "warn");
    } else if (result === "open_failed") {
      showToast("新建或打开会话失败，指令未发送", "error");
    } else if (result === "send_failed") {
      // Keep text and drafts on purpose; the user can retry from the session.
      showToast("指令发送失败，请在会话中重试", "error");
    }
  }

  async function stopTurn(): Promise<void> {
    if (activeSessionId === null) {
      showToast("请先选中一个运行中的会话", "warn");
      return;
    }
    await stopCurrentSession();
  }

  async function togglePin(session: SessionSummary): Promise<void> {
    const pinned = isPinned(session);
    const next = !pinned;
    setPinOverrides((previous) => ({ ...previous, [session.sessionId]: next }));
    const ok = pinned ? await unpinSession(session.sessionId) : await pinSession(session.sessionId);
    if (!ok) {
      // The store already toasted; drop the optimistic value so the card does
      // not keep claiming a state the host rejected.
      setPinOverrides((previous) => {
        const nextOverrides = { ...previous };
        delete nextOverrides[session.sessionId];
        return nextOverrides;
      });
    }
  }

  function requestArchive(session: SessionSummary): void {
    if (session.archived === true) {
      void unarchiveSession(session.sessionId);
      return;
    }
    // Archiving a running session stops its turn and background jobs first, so
    // it gets an explicit confirmation step.
    if (session.running === true) setArchiveConfirmTarget(session);
    else void archiveSession(session.sessionId);
  }

  const runningLabel = runningSummary(sessions);
  const showFilter = showArchivedFilterButton({ workspacesAvailable: workspaces !== null });

  /**
   * Live avatar state for the app bar.
   *
   * The home surface has no single active chat, so it summarises the whole
   * phone: offline wins, then anything waiting on the user, then whether any
   * session is still running. It never claims "working" from a stale fetch —
   * `session.running` is a host projection, not an inference from this screen.
   */
  const appBarAvatar = useMemo(() => {
    const kinds = actionable
      .map((card) =>
        card.kind === "approval" ? ("approval" as const) : card.kind === "question" ? ("question" as const) : null,
      )
      .filter((kind): kind is "approval" | "question" => kind !== null);
    return avatarStateFor({
      online: phase.kind === "ready",
      pendingKinds: kinds,
      streaming: sessions.some((session) => session.running === true),
    });
  }, [actionable, phase.kind, sessions]);

  function renderSessionRow(session: SessionSummary, members: readonly SessionSummary[]) {
    const orderedIds = members.filter((item) => !isPinned(item)).map((item) => item.sessionId);
    const index = orderedIds.indexOf(session.sessionId);
    const rowCount = orderedIds.length;
    const groupDrag = dragSession !== null && orderedIds.includes(dragSession.sessionId) ? dragSession : null;
    return (
      <SessionRow
        key={session.sessionId}
        session={session}
        now={now}
        active={session.sessionId === activeSessionId}
        onPress={() => void openSession(session.sessionId, sessionTitle(session))}
        onMenu={() => setMenuSessionId(session.sessionId)}
        draggable={reorderable && index >= 0 && rowCount > 1}
        scopeKey={`${listScope}:${orderedIds.join(",")}`}
        dragHint={isPinned(session) ? "点击打开菜单；取消置顶后可长按拖动排序" : undefined}
        resolveTarget={dragTarget}
        onRowFrame={(id, frame) => { if (frame.height > 0) rowHeights.current.set(id, frame.height); }}
        drag={groupDrag}
        dragY={dragY}
        index={index}
        rowCount={rowCount}
        isPinned={isPinned(session)}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <CodexAppBar
        title="DSH"
        avatar={appBarAvatar}
        onMenu={() => setDrawerOpen(true)}
        onSearch={() => setSearchOpen((prev) => !prev)}
      />
      {searchOpen ? (
        <CodexSearchBar
          value={query}
          onChange={setQuery}
          onClose={() => {
            setQuery("");
            setSearchOpen(false);
          }}
        />
      ) : null}
      <CodexChipRail chips={chips} onSelect={(chip) => void pickScope(chip)} onAdd={platformAccount ? undefined : () => startPairingFlow()} />
      {hosts.length > 0 && (visibleHosts.length === 0 || activeHost?.binding.hidden === true) ? (
        <View style={{ paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, gap: metrics.space.xs }}>
          {visibleHosts.length === 0 ? <Text style={text(metrics.font.small, { color: colors.textSecondary })}>尚未选择显示的电脑</Text> : null}
          {activeHost?.binding.hidden === true ? (
            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>
              当前电脑：{activeHost.binding.hostName} · {phaseLabel(phase)}（已从快捷列表隐藏）
            </Text>
          ) : null}
          <ActionButton label="管理电脑" size="sm" variant="secondary" onPress={() => navigate({ name: "host_settings" })} />
        </View>
      ) : null}
      {hosts.length > 0 && online ? (
        <WorkspaceStrip
          options={railOptions}
          currentKey={currentWorkspaceKey}
          activity={activity.total}
          loading={workspacesLoading}
          error={workspacesError}
          online={online}
          onPress={() => {
            setSwitcherOpen(true);
            void refreshWorkspaces();
          }}
        />
      ) : null}

      <KeyboardViewport>
      <ScrollView
        ref={scrollView}
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        // A reorder owns the gesture: the list must not scroll under the finger.
        scrollEnabled={dragSession === null}
        onScroll={onScroll}
        onContentSizeChange={(_width, height) => { viewport.current.contentHeight = height; }}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: composerHeight, paddingTop: metrics.space.md }}
        refreshControl={
          <RefreshControl enabled={dragSession === null && pendingOrder === null} refreshing={sessionsLoading || pendingLoading} onRefresh={() => void refreshAll()} tintColor={colors.text} colors={[colors.text]} progressBackgroundColor={colors.bgElevated} />
        }
      >
        {/* No paired computer at all */}
        {hosts.length === 0 ? (
          <View style={{ paddingTop: metrics.space.lg }}>
            <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
              <Card style={{ alignItems: "center", gap: metrics.space.md }}>
                <LaptopIcon size={34} color={colors.textTertiary} />
                <Text style={text(metrics.font.title, { weight: "600", textAlign: "center", color: colors.text })}>
                  {platformAccount ? "平台实例" : "尚未配对电脑"}
                </Text>
                <Hint style={{ textAlign: "center" }}>{platformAccount ? "在设置中查看手机登记、已授权实例和平台会话。" : "在电脑上打开 DSH Mobile bridge，生成二维码后用手机扫描即可配对。"}</Hint>
                <ActionButton label={platformAccount ? "查看平台账号与实例" : "扫码添加电脑"} variant="primary" onPress={() => platformAccount ? navigate({ name: "settings" }) : startPairingFlow("scan")} />
              </Card>
            </View>
          </View>
        ) : null}

        {/* Connected: remote-control feed */}
        {hosts.length > 0 && online ? (
          <>
            {actionable.length > 0 ? (
              <View style={{ paddingTop: metrics.space.md }}>
                <SectionHeader title={`待处理 · ${String(actionable.length)}`} tone="alert" />
                <View style={{ paddingHorizontal: metrics.space.lg, gap: metrics.space.md }}>
                  {actionable.map((card) => (
                    <PendingCardView
                      key={card.pendingId}
                      card={card}
                      compact
                      onApprove={(value) => void respondApproval(card.pendingId, value)}
                      onAnswer={(answers) => void respondQuestion(card.pendingId, answers)}
                      onOpenSession={() => void openSession(card.sessionId, card.sessionTitle ?? "会话")}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {/*
              A failed session refresh keeps the previous rows on screen, so the
              list can silently show stale data — most visibly an archived row that
              the new filter mode should have removed. Surface the reason with an
              explicit retry instead of leaving the user guessing (T5-F2).
            */}
            {sessionsError === undefined ? null : (
              <View
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={{
                  marginHorizontal: metrics.space.lg,
                  marginTop: metrics.space.md,
                  padding: metrics.space.md,
                  borderRadius: 12,
                  backgroundColor: colors.bgRow,
                  borderWidth: 1,
                  borderColor: colors.danger,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: metrics.space.md,
                }}
              >
                <Text style={text(metrics.font.small, { color: colors.danger, weight: "500", flex: 1 })} numberOfLines={3}>
                  {sessionsError}
                </Text>
                <ActionButton
                  label={sessionsLoading ? "重试中…" : "重试"}
                  size="sm"
                  accessibilityLabel="重新加载会话列表"
                  disabled={sessionsLoading}
                  onPress={() => void refreshSessions()}
                />
              </View>
            )}

            <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.sm }}>
              <Hint>{pendingOrder !== null ? "正在保存顺序…" : searching ? "搜索结果不能排序，清空搜索后长按左侧小点拖动" : !reorderCapability ? "电脑端暂不支持拖拽排序，请更新 bridge 后重连" : "按住左侧小点后上下拖动，松手保存顺序；置顶会话固定在前"}</Hint>
            </View>
            <SectionHeader
              title={sessionCountLabel(visibleSessions.length, sessionsTotal)}
              trailing={
                <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                  {runningLabel === undefined ? null : <Badge label={runningLabel} tone="running" />}
                  {showFilter ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`筛选会话，当前${archivedFilterLabel(archivedFilter)}`}
                      accessibilityState={{ selected: archivedFilter !== "hide" }}
                      hitSlop={4}
                      onPress={() => setFilterOpen(true)}
                      style={({ pressed }) => ({
                        width: 44,
                        height: 44,
                        alignItems: "center",
                        justifyContent: "center",
                        opacity: pressed ? 0.7 : 1,
                      })}
                    >
                      <ArchiveIcon size={18} color={archivedFilter === "hide" ? colors.textSecondary : colors.text} />
                      {archivedFilter === "hide" ? null : (
                        <View
                          style={{
                            position: "absolute",
                            top: 9,
                            right: 9,
                            width: 4,
                            height: 4,
                            borderRadius: 2,
                            backgroundColor: colors.accent,
                          }}
                        />
                      )}
                    </Pressable>
                  ) : null}
                  <ActionButton
                    label={creatingSession ? "创建中…" : "+ 新建"}
                    size="sm"
                    onPress={() => void createSession()}
                    disabled={creatingSession}
                  />
                </View>
              }
            />

            {visibleSessions.length === 0 ? (
              <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.md }}>
                {/* An empty list is only "empty" once the host has answered. While
                    a scope read is in flight, say so — otherwise switching to a
                    workspace that was never visited reads as "this workspace has
                    no sessions", which is a different (and wrong) claim. */}
                <Hint>
                  {sessionsLoading
                    ? "正在加载这个工作区的会话…"
                    : query.trim().length > 0
                      ? "没有匹配的会话。"
                      : emptySessionCopy(activeHost?.binding.hostName)}
                </Hint>
              </View>
            ) : grouped ? (
              groups.map((group) =>
                group.sessions.length === 0 ? null : (
          <View key={group.key}>
                    <SessionGroupHeader
                      group={group}
                      collapsed={isGroupCollapsed(group.key, group.sessions.length)}
                      pathLabel={group.path === undefined ? undefined : shortDir(group.path)}
                      onToggle={() => toggleGroup(group.key, group.sessions.length)}
                    />
                    {isGroupCollapsed(group.key, group.sessions.length)
                      ? null
                      : group.sessions.map((session) => renderSessionRow(session, group.sessions))}
                  </View>
                ),
              )
            ) : (
              displayedSessions.map((session) => renderSessionRow(session, displayedSessions))
            )}

            {sessionsHasMore ? (
              <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.md }}>
                <ActionButton
                  label={sessionsLoadingMore ? "加载中…" : `加载更多（已显示 ${String(visibleSessions.length)} / ${String(sessionsTotal)}）`}
                  variant="secondary"
                  disabled={sessionsLoadingMore}
                  onPress={() => void loadMoreSessions()}
                />
              </View>
            ) : null}

          </>
        ) : null}

        {hosts.length > 0 && !online ? (
          <View style={{ padding: metrics.space.lg, gap: metrics.space.md }}>
            {activeHost !== undefined && connectionCard !== null ? (
              <Card style={{ gap: metrics.space.md }}>
                <View
                  accessibilityLiveRegion="polite"
                  style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}
                >
                  {connectionCard.busy ? (
                    <ActivityIndicator size="small" color={colors.textSecondary} />
                  ) : (
                    <LaptopIcon size={22} color={colors.textSecondary} />
                  )}
                  <View style={{ flex: 1, gap: metrics.space.sm }}>
                    <Text style={text(metrics.font.header, { weight: "500", color: colors.text })}>
                      {connectionCard.title}
                    </Text>
                    <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 22 })}>
                      {connectionCard.description}
                    </Text>
                  </View>
                </View>
                {connectionCard.actionLabel === undefined || (connectionHold !== null && phase.kind !== "reconnecting") ? null : (
                  <ActionButton
                    label={connectionCard.actionLabel}
                    onPress={() => activeHost.revoked || phase.kind === "revoked" ? startPairingFlow() : void connectCurrentHost()}
                  />
                )}
              </Card>
            ) : (
              <Card style={{ gap: metrics.space.sm }}>
                <Text style={text(metrics.font.header, { weight: "500", color: colors.text })}>选择一台电脑</Text>
                <Hint>{visibleHosts.length === 0 ? "在电脑管理中选择要显示的电脑，或从管理页连接。" : "点击上方电脑名称，连接后查看该电脑的会话。"}</Hint>
              </Card>
            )}
            {connectionHold === null ? null : (
              <ActionButton
                label={connectionHold === "stop" ? "终止连接" : "重新连接"}
                variant={connectionHold === "stop" ? "secondary" : "primary"}
                onPress={() => void (connectionHold === "stop" ? disconnect() : connectCurrentHost())}
              />
            )}
            <Hint>请确认电脑上的 DSH 与桥接插件已启动，且手机内嵌 Tailscale 已连接到电脑所在网络。</Hint>
          </View>
        ) : null}
      </ScrollView>

      <CodexComposer
        value={command}
        onChange={setCommand}
        onSend={() => void runCommand()}
        onPlus={() => {
          // Offline and "host lacks attachment support" are different answers.
          if (!online) {
            showToast("电脑未连接，无法添加附件", "warn");
            return;
          }
          draft.toggle();
          if (!draft.open) Keyboard.dismiss();
        }}
        onAction={() => setMicOpen(true)}
        actionKind="controls"
        actionLabel="打开快捷控制"
        placeholder={composerPlaceholder(phase)}
        accessory={draft.open ? undefined : <DshSessionConfig mode="new" />}
        plusExpanded={draft.open}
        attachmentPanel={<AttachmentDock busy={draft.busy} onPick={(source) => void draft.pick(source)} />}
        attachmentTray={
          <AttachmentTray
            attachments={draft.attachments}
            uploads={attachmentUploads}
            maxCount={attachmentLimits.maxCount}
            onRemove={draft.remove}
          />
        }
        hasAttachments={draft.attachments.length > 0}
        canSend={command.trim().length > 0 || draft.attachments.length > 0}
        attachmentsBusy={draft.busy}
        onHeightChange={setComposerHeight}
        sending={sending || creatingSession}
        disabled={!online || creatingSession || sending}
        bottomInset={BOTTOM_INSET}
      />
      </KeyboardViewport>

      {/* Archive visibility filter (requirement 3) */}
      <ArchivedFilterSheet
        visible={filterOpen}
        mode={archivedFilter}
        onSelect={(mode) => {
          setFilterOpen(false);
          if (mode !== archivedFilter) void setArchivedFilter(mode);
        }}
        onClose={() => setFilterOpen(false)}
        bottomInset={BOTTOM_INSET}
      />

      {/* Workspace picker, opened from the workspace strip above the list */}
      <DshSelectionSheet
        visible={switcherOpen}
        title="选择工作区"
        subtitle="会话列表与接下来新建的会话都跟随当前工作区。"
        busy={false}
        error={workspacesError ?? (workspaces === null ? "电脑未提供工作区列表，新会话将使用电脑默认目录。" : undefined)}
        options={switcherOptions.map((option) => {
          // Every row reports its own workspace, so a workspace the user is not
          // looking at can still say "2 运行中 / 1 待审批".
          const rowActivity = activity.byKey.get(option.key);
          const labels = rowActivity === undefined ? [] : workspaceActivityBadges(rowActivity);
          return {
            id: option.key,
            label: option.title,
            description: option.path === undefined ? `${String(option.sessionCount)} 个会话` : `${option.path} · ${String(option.sessionCount)} 个会话`,
            selected: option.current,
            ...(labels.length === 0
              ? {}
              : { badges: <WorkspaceActivityBadges activity={rowActivity} />, badgesLabel: labels.join("，") }),
          };
        })}
        onSelect={(id) => switchWorkspace(id)}
        onClose={() => setSwitcherOpen(false)}
        footer={<ActionButton label="刷新工作区" onPress={() => void refreshWorkspaces()} />}
      />

      {/* Session action sheet, opened from the card grip */}
      <SessionActionSheet
        session={menuSession}
        visible={menuSession !== null}
        pinned={menuSession === null ? false : isPinned(menuSession)}
        pinCapability={canPinSession({ pinCapability })}
        archiveCapability={canArchiveSession({ archiveCapability })}
        onPin={() => {
          const target = menuSession;
          setMenuSessionId(null);
          if (target !== null) void togglePin(target);
        }}
        onRename={() => {
          setRenameTarget(menuSession);
          setMenuSessionId(null);
        }}
        onFork={() => {
          const target = menuSession;
          setMenuSessionId(null);
          if (target !== null) void forkSession(target.sessionId);
        }}
        onArchive={() => {
          const target = menuSession;
          setMenuSessionId(null);
          if (target !== null) requestArchive(target);
        }}
        onClose={() => setMenuSessionId(null)}
        bottomInset={BOTTOM_INSET}
      />

      <RenameSessionSheet
        session={renameTarget}
        visible={renameTarget !== null}
        onSubmit={(title) => {
          const target = renameTarget;
          setRenameTarget(null);
          if (target !== null) void renameSession(target.sessionId, title);
        }}
        onClose={() => setRenameTarget(null)}
        bottomInset={BOTTOM_INSET}
      />

      <ArchiveRunningConfirmSheet
        session={archiveConfirmTarget}
        visible={archiveConfirmTarget !== null}
        busy={archiveBusy}
        onConfirm={() => {
          const target = archiveConfirmTarget;
          if (target === null) return;
          setArchiveBusy(true);
          void archiveSession(target.sessionId, { stopActivity: true }).then(() => {
            setArchiveBusy(false);
            setArchiveConfirmTarget(null);
          });
        }}
        onClose={() => setArchiveConfirmTarget(null)}
        bottomInset={BOTTOM_INSET}
      />

      {/* Drawer */}
      <Drawer
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        brand={<BrandLockup size={17} />}
        title="DSH 控制台"
        subtitle="DeepSeek Harness 远程控制"
        footer={<Text style={text(metrics.font.micro, { color: colors.textFaint, textAlign: "center" })}>Cetus · v{appVersion ?? APP_VERSION_FALLBACK}</Text>}
      >
        <DrawerSectionLabel>已配对电脑</DrawerSectionLabel>
        {visibleHosts.map((row) => {
          const isCurrent = row.binding.hostId === currentHostId;
          return (
            <SheetRow
              key={row.binding.hostId}
              icon={<LaptopIcon size={17} color={colors.textSecondary} />}
              title={row.binding.hostName}
              note={row.revoked ? "授权已吊销" : isCurrent ? phaseLabel(phase) : row.online ? "已连接" : "未连接"}
              selected={isCurrent}
              onPress={() => {
                setDrawerOpen(false);
                void pickScope({ id: row.binding.hostId, label: row.binding.hostName, scope: "host", selected: true, state: "offline" });
              }}
            />
          );
        })}
        {visibleHosts.length === 0 && hosts.length > 0 ? <Text style={text(metrics.font.small, { color: colors.textTertiary, paddingHorizontal: metrics.space.lg })}>尚未选择显示的电脑</Text> : null}
        <SheetRow icon={<LaptopIcon size={17} color={colors.textSecondary} />} title={platformAccount ? "独立电脑管理" : "电脑管理"} note="排序、显示与电脑详情" onPress={() => { setDrawerOpen(false); navigate({ name: "host_settings" }); }} />
        {!platformAccount && <SheetRow icon={<PlusIcon size={16} color={colors.textSecondary} />} title="扫码配对新电脑" onPress={() => { setDrawerOpen(false); startPairingFlow("scan"); }} />}

        <DrawerSectionLabel>控制</DrawerSectionLabel>
        <SheetRow
          icon={<MailIcon size={17} />}
          title="审批与提问中心"
          note={actionable.length > 0 ? `${String(actionable.length)} 个待处理` : undefined}
          onPress={() => { setDrawerOpen(false); navigate({ name: "pending" }); }}
        />
        <SheetRow icon={<RefreshIcon size={17} />} title="定时计划" note="规则、投递记录与管理" onPress={() => { setDrawerOpen(false); navigate({ name: "schedules" }); }} />
        <SheetRow icon={<InfoIcon size={17} />} title="本机助手" note="离线技能与云端模型" onPress={() => { setDrawerOpen(false); navigate({ name: "local_assistant" }); }} />
        <SheetRow icon={<GearIcon size={17} />} title="设置" onPress={() => { setDrawerOpen(false); navigate({ name: "settings" }); }} />
        <SheetRow icon={<RefreshIcon size={17} />} title="刷新全部状态" onPress={() => { setDrawerOpen(false); void refreshAll(); }} />
        {online ? (
          <SheetRow icon={<PowerIcon size={17} />} title="断开当前电脑" danger onPress={() => { setDrawerOpen(false); void disconnect(); }} />
        ) : null}
      </Drawer>

      {/* Preset commands (mic) */}
      <CodexSheet visible={micOpen} onClose={() => setMicOpen(false)} title="快捷控制" subtitle={online ? "直接对当前会话生效" : "电脑离线时不可用"} bottomInset={BOTTOM_INSET}>
        <SheetRow icon={<StopIcon size={15} />} title="停止当前回合" note="紧急打断 Agent 正在执行的任务" danger onPress={() => { setMicOpen(false); void stopTurn(); }} />
        <SheetRow icon={<PlusIcon size={16} color={colors.textSecondary} />} title="新建会话" onPress={() => { setMicOpen(false); void createSession(); }} />
        <SheetRow icon={<RefreshIcon size={17} />} title="刷新会话与待处理项" onPress={() => { setMicOpen(false); void refreshAll(); }} />
        <SheetRow
          icon={<InfoIcon size={17} />}
          title="查看连接状态"
          note={phaseLabel(phase)}
          onPress={() => {
            setMicOpen(false);
            showToast(`${activeHost?.binding.hostName ?? "未选择电脑"} · ${phaseLabel(phase)}`, "info");
          }}
        />
      </CodexSheet>

      <ToastHost />
    </View>
  );
}
