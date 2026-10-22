/**
 * CodexControlScreen: the home surface of the remote-control app.
 *
 * Layout follows the ChatGPT mobile app (see docs/mobile-ui-chatgpt-style.md):
 * app bar (menu / "Codex" + chevron / search), the horizontal device-chip rail,
 * a plain hairline-separated list, and the floating composer capsule.
 *
 * This is a *control* surface, not a chat surface: it shows connection state,
 * pending approvals/questions, and the sessions that can be controlled.
 *
 * Session organisation (docs/handoff/2026-10-21-session-organization.md §4):
 * the top bar carries the chip rail *only*; workspace switching lives on each
 * group's title row, the section header carries the archive filter, and every
 * card has a grip that opens the action sheet on tap and reorders on hold.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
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
import type { ConnectionPhase } from "../contracts/host.ts";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import {
  formatRelativeTime,
  isPendingRespondable,
  phaseLabel,
  sessionTitle,
  sortPendingCards,
} from "../store/logic.ts";
import { useNow } from "../ui/hooks/useNow.ts";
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
  DotIcon,
  GearIcon,
  InfoIcon,
  LaptopIcon,
  MailIcon,
  PlusIcon,
  PowerIcon,
  RefreshIcon,
  StopIcon,
} from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, Hint, ListRow, SectionHeader, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, DrawerSectionLabel, SheetRow } from "../ui/codex/Sheet.tsx";
import {
  SessionGroupHeader,
  groupWorkspaceOptions,
  type GroupWorkspaceOption,
} from "../ui/codex/SessionGroupHeader.tsx";
import { WorkspaceStrip } from "../ui/codex/WorkspaceRail.tsx";
import { SessionRow, type SessionDragSession } from "../ui/codex/SessionRow.tsx";
import {
  ArchivedFilterSheet,
  ArchiveRunningConfirmSheet,
  RenameSessionSheet,
  SessionActionSheet,
} from "../ui/codex/SessionSheets.tsx";
import {
  applyArchivedFilter,
  archivedFilterLabel,
  canArchiveSession,
  canPinSession,
  canReorderGroup,
  dropBeforeSessionId,
  dropTargetIndex,
  showArchivedFilterButton,
} from "../ui/codex/session-organization.ts";
import { COMPOSER_CLEARANCE, metrics, useCodexColors } from "../ui/codex/tokens.ts";
import {
  buildDeviceChips,
  composerPlaceholder,
  emptySessionCopy,
  filterSessions,
  runningSummary,
  shortDir,
} from "../ui/codex/view-model.ts";
import {
  UNGROUPED_KEY,
  filterSessionsByWorkspace,
  groupSessionsByWorkspace,
  groupStartsCollapsed,
  resolveCurrentWorkspace,
  workspaceStripOptions,
} from "../store/workspaces.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;
const BOTTOM_INSET = 12;

/** Rough row pitch for the drag preview; the real value comes from `onLayout`. */
const ROW_STEP_FALLBACK = 76;

type Scope = "all" | string;

function AuthenticatingPhaseView({ phase }: { phase: ConnectionPhase }) {
  const colors = useCodexColors();
  const isHandshaking = phase.kind === "handshaking";
  const pulseAnim = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 750,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0.4,
          duration: 750,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    pulse.start();
    return () => pulse.stop();
  }, [pulseAnim]);

  const activeColor = isHandshaking ? colors.accent : colors.warn;
  const label = phaseLabel(phase);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <ActivityIndicator size="small" color={activeColor} style={{ transform: [{ scale: 0.75 }] }} />
      <Animated.View style={{ opacity: pulseAnim }}>
        <Text style={text(metrics.font.small, { color: activeColor, weight: "500" })}>
          {label}…
        </Text>
      </Animated.View>
    </View>
  );
}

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
  const pending = useAppStore((state) => state.pending);
  const creatingSession = useAppStore((state) => state.creatingSession);
  const sending = useAppStore((state) => state.sending);
  const appVersion = useAppStore((state) => state.appVersion);

  const selectHost = useAppStore((state) => state.selectHost);
  const refreshSessions = useAppStore((state) => state.refreshSessions);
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

  const [scope, setScope] = useState<Scope>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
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

  const effectiveHostId = scope === "all" ? currentHostId : scope;
  const activeHost = hosts.find((row) => row.binding.hostId === effectiveHostId);
  const online = phase.kind === "ready";

  const chips: DeviceChip[] = useMemo(
    () =>
      buildDeviceChips(
        hosts.map((row) => ({
          hostId: row.binding.hostId,
          hostName: row.binding.hostName,
          revoked: row.revoked,
          online: row.online,
        })),
        { scope, currentHostId, phase },
      ),
    [hosts, scope, currentHostId, phase],
  );

  const cards = useMemo(() => sortPendingCards(Object.values(pending)), [pending]);
  const actionable = useMemo(
    () => cards.filter((card) => card.status === "pending" || card.status === "submitting" || isPendingRespondable(card)),
    [cards],
  );

  const searchedSessions = useMemo(() => filterSessions(sessions, query), [sessions, query]);
  /**
   * Re-apply the archived-row visibility the store requested. The bridge already
   * filters (§5.8.2), so on a healthy read this removes nothing; it exists for
   * the case that produced the reported symptom — a failed refresh leaves the
   * previous mode's rows on screen, archived ones included, and the filter looks
   * broken. `archived` is the host's own per-row flag, so this can only drop
   * rows the host already labelled archived.
   */
  const archivedSessions = useMemo(
    () => applyArchivedFilter(searchedSessions, archivedFilter),
    [searchedSessions, archivedFilter],
  );
  const visibleSessions = useMemo(
    () => filterSessionsByWorkspace(archivedSessions, workspaceFilter, workspaces),
    [archivedSessions, workspaceFilter, workspaces],
  );
  const groups = useMemo(() => groupSessionsByWorkspace(visibleSessions, workspaces), [visibleSessions, workspaces]);
  const grouped = workspaces !== null && workspaces.items.length > 0;
  const searching = query.trim().length > 0;
  const currentWorkspaceKey = resolveCurrentWorkspace(createWorkspaceId, workspaces);
  const reorderable = canReorderGroup({ reorderCapability, searching });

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
    () => workspaceStripOptions(sessions, workspaces, currentWorkspaceKey),
    [sessions, workspaces, currentWorkspaceKey],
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

  /**
   * Device-chip behaviour (§4.1).
   *
   * Tapping the already-selected *online* chip opens its connection settings
   * (the home screen no longer has a "… · 已连接 ›" row); tapping it while
   * offline still reconnects. Switching to a different computer is unchanged.
   */
  async function pickScope(next: DeviceChip): Promise<void> {
    setScope(next.scope === "all" ? "all" : next.id);
    if (next.scope === "host") {
      setCommand("");
      if (next.id !== currentHostId) await selectHost(next.id);
      else if (online && next.selected) navigate({ name: "host_settings" });
      else if (!online) await connectCurrentHost();
    }
  }

  function switchWorkspace(key: string | undefined): void {
    selectWorkspace(key);
    setSwitcherOpen(false);
    if (key === UNGROUPED_KEY) showToast("已切换到「未分组」会话", "info");
  }

  // ── Drag to reorder (§4.4) ────────────────────────────────────────────────
  function handleDragStart(sessionId: string, anchorIndex: number, rowStep: number): void {
    dragY.setValue(0);
    setDragSession({ sessionId, anchorIndex, targetIndex: anchorIndex, rowStep, deltaY: 0 });
  }

  function handleDragMove(deltaY: number, targetIndex: number): void {
    dragY.setValue(deltaY);
    setDragSession((previous) =>
      previous === null ? previous : { ...previous, deltaY, targetIndex },
    );
    // Near either edge of the viewport, pull the list along so a row can be
    // dropped outside the currently visible window.
    const step = Math.max(1, dragSession?.rowStep ?? ROW_STEP_FALLBACK);
    if (deltaY < -step * 2) scrollView.current?.scrollTo({ y: Math.max(0, scrollOffset.current - step / 2), animated: false });
    else if (deltaY > step * 2) scrollView.current?.scrollTo({ y: scrollOffset.current + step / 2, animated: false });
  }

  function handleDragEnd(targetIndex: number, anchorIndex: number): void {
    const dragged = dragSession;
    setDragSession(null);
    dragY.setValue(0);
    if (dragged === null || targetIndex === anchorIndex) return;
    const group = groups.find((candidate) =>
      candidate.sessions.some((session) => session.sessionId === dragged.sessionId),
    );
    if (group === undefined) return;
    const ordered = group.sessions.map((session) => session.sessionId);
    // Drag stays inside one group, so this can never move a row across containers.
    void reorderSession(dragged.sessionId, dropBeforeSessionId(ordered, dragged.sessionId, targetIndex));
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void {
    scrollOffset.current = event.nativeEvent.contentOffset.y;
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

  function renderSessionRow(session: SessionSummary, index: number, rowCount: number) {
    return (
      <SessionRow
        key={session.sessionId}
        session={session}
        now={now}
        active={session.sessionId === activeSessionId}
        onPress={() => void openSession(session.sessionId, sessionTitle(session))}
        onMenu={() => setMenuSessionId(session.sessionId)}
        draggable={reorderable}
        drag={dragSession}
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
      <CodexChipRail chips={chips} onSelect={(chip) => void pickScope(chip)} onAdd={() => startPairingFlow()} />
      {hosts.length > 0 && online ? (
        <WorkspaceStrip
          options={railOptions}
          currentKey={currentWorkspaceKey}
          loading={workspacesLoading}
          error={workspacesError}
          online={online}
          onPress={() => {
            setSwitcherOpen(true);
            void refreshWorkspaces();
          }}
        />
      ) : null}

      <ScrollView
        ref={scrollView}
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        // A reorder owns the gesture: the list must not scroll under the finger.
        scrollEnabled={dragSession === null}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: composerHeight, paddingTop: metrics.space.md }}
        refreshControl={
          <RefreshControl refreshing={sessionsLoading || pendingLoading} onRefresh={() => void refreshAll()} tintColor={colors.text} colors={[colors.text]} progressBackgroundColor={colors.bgElevated} />
        }
      >
        {phase.kind === "reconnecting" || phase.kind === "connecting" || phase.kind === "handshaking" ? (
          <View
            style={{
              marginHorizontal: metrics.space.lg,
              marginTop: metrics.space.md,
              padding: metrics.space.md,
              borderRadius: 12,
              backgroundColor: colors.bgRow,
              borderWidth: 1,
              borderColor: colors.border,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: metrics.space.md,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, flex: 1 }}>
              <ActivityIndicator
                size="small"
                color={phase.kind === "handshaking" ? colors.accent : colors.warn}
                style={{ transform: [{ scale: 0.8 }] }}
              />
              <Text
                style={text(metrics.font.small, {
                  color: phase.kind === "handshaking" ? colors.accent : colors.warn,
                  weight: "500",
                })}
                numberOfLines={2}
              >
                正在连接电脑 · {phaseLabel(phase)}…
              </Text>
            </View>
            <ActionButton label="立即重连" size="sm" variant="primary" onPress={() => connectCurrentHost()} />
          </View>
        ) : null}

        {/* No paired computer at all */}
        {hosts.length === 0 ? (
          <View style={{ paddingTop: metrics.space.lg }}>
            <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.xl }}>
              <Hint>连接到你的电脑，以加载最近的会话并远程控制 Agent。</Hint>
            </View>
            <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
              <Card style={{ alignItems: "center", gap: metrics.space.md }}>
                <LaptopIcon size={34} color={colors.textTertiary} />
                <Text style={text(metrics.font.title, { weight: "600", textAlign: "center", color: colors.text })}>
                  尚未配对电脑
                </Text>
                <Hint style={{ textAlign: "center" }}>在电脑上打开 DSH Mobile bridge，生成二维码后用手机扫描即可配对。</Hint>
                <ActionButton label="扫码添加电脑" variant="primary" onPress={() => startPairingFlow("scan")} />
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

            <SectionHeader
              title={`会话 · ${String(visibleSessions.length)}`}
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
                <Hint>{query.trim().length > 0 ? "没有匹配的会话。" : emptySessionCopy(activeHost?.binding.hostName)}</Hint>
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
                      : group.sessions.map((session, index) => renderSessionRow(session, index, group.sessions.length))}
                  </View>
                ),
              )
            ) : (
              visibleSessions.map((session, index) => renderSessionRow(session, index, visibleSessions.length))
            )}

          </>
        ) : null}

        {/* Paired but offline: exactly the reference screenshot's copy */}
        {hosts.length > 0 && !online ? (
          <View style={{ paddingTop: metrics.space.lg }}>
            <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.lg }}>
              <Hint>连接到你的电脑，以加载最近的对话串。</Hint>
            </View>
            {hosts.filter((row) => scope === "all" || row.binding.hostId === scope).map((row) => {
              const isCurrent = row.binding.hostId === currentHostId;
              const isPendingPhase = isCurrent && (phase.kind === "handshaking" || phase.kind === "connecting" || phase.kind === "reconnecting");
              return (
                <ListRow
                  key={row.binding.hostId}
                  accessibilityLabel={`${row.online ? "在线" : "无法连接"} · ${row.binding.hostName}，点击连接`}
                  onPress={() => {
                    if (row.revoked) startPairingFlow();
                    else if (!isCurrent) void selectHost(row.binding.hostId);
                    else void connectCurrentHost();
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.md }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={text(metrics.font.header, { weight: "500", color: colors.text })} numberOfLines={1}>
                        {row.revoked ? "已吊销 · " : row.online ? "在线 · " : "无法连接 · "}
                        {row.binding.hostName.toUpperCase()}
                      </Text>
                      {row.revoked ? (
                        <Text style={text(metrics.font.small, { color: colors.danger })} numberOfLines={1}>
                          {row.revokedReason ?? "需要重新配对"}
                        </Text>
                      ) : isPendingPhase ? (
                        <AuthenticatingPhaseView phase={phase} />
                      ) : (
                        <Text style={text(metrics.font.small, { color: colors.textTertiary })} numberOfLines={1}>
                          {isCurrent
                            ? phaseLabel(phase)
                            : row.online
                              ? "网关在线，点击连接"
                              : "离线"}
                        </Text>
                      )}
                    </View>
                    <ActionButton
                      label={row.revoked ? "重新配对" : isCurrent ? "重试" : row.online ? "连接" : "重试"}
                      size="sm"
                      onPress={() => (row.revoked ? startPairingFlow() : isCurrent ? connectCurrentHost() : void selectHost(row.binding.hostId))}
                    />
                  </View>
                </ListRow>
              );
            })}
            <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.lg }}>
              <Card style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                {phase.kind === "handshaking" ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : phase.kind === "connecting" || phase.kind === "reconnecting" ? (
                  <ActivityIndicator size="small" color={colors.warn} />
                ) : (
                  <InfoIcon size={16} color={colors.textSecondary} />
                )}
                <Text style={text(14, { color: colors.textSecondary, flex: 1, lineHeight: 22 })}>
                  {phase.kind === "handshaking"
                    ? "正在与电脑进行安全认证… 认证通过后将自动加载对话。（已支持公网远程及局域网连接）"
                    : phase.kind === "connecting" || phase.kind === "reconnecting"
                      ? "正在连接电脑… 连接成功后将自动加载对话。（已支持公网远程及局域网连接）"
                      : "电脑不在线？确认电脑端 DSH 与 bridge 已启动，并保持网络通畅（已支持局域网与公网远程连接）。"}
                </Text>
              </Card>
            </View>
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
        onMic={() => setMicOpen(true)}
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
        options={switcherOptions.map((option) => ({
          id: option.key,
          label: option.title,
          description: option.path === undefined ? `${String(option.sessionCount)} 个会话` : `${option.path} · ${String(option.sessionCount)} 个会话`,
          selected: option.current,
        }))}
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
        footer={<Text style={text(metrics.font.micro, { color: colors.textFaint, textAlign: "center" })}>DSH Mobile · v{appVersion ?? "0.2.1"}</Text>}
      >
        <DrawerSectionLabel>已配对电脑</DrawerSectionLabel>
        {hosts.map((row) => {
          const isCurrent = row.binding.hostId === currentHostId;
          return (
            <SheetRow
              key={row.binding.hostId}
              icon={<LaptopIcon size={17} color={colors.textSecondary} />}
              title={row.binding.hostName}
              note={isCurrent && online ? "已连接" : row.revoked ? "授权已吊销" : row.online ? "在线（网关）" : "无法连接"}
              selected={isCurrent}
              onPress={() => {
                setDrawerOpen(false);
                void pickScope({ id: row.binding.hostId, label: row.binding.hostName, scope: "host", selected: true, state: "offline" });
              }}
            />
          );
        })}
        <SheetRow icon={<PlusIcon size={16} color={colors.textSecondary} />} title="扫码配对新电脑" onPress={() => { setDrawerOpen(false); startPairingFlow("scan"); }} />

        <DrawerSectionLabel>控制</DrawerSectionLabel>
        <SheetRow
          icon={<MailIcon size={17} />}
          title="审批与提问中心"
          note={actionable.length > 0 ? `${String(actionable.length)} 个待处理` : undefined}
          onPress={() => { setDrawerOpen(false); navigate({ name: "pending" }); }}
        />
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
